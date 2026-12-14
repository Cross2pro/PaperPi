use serde::Serialize;
use std::collections::VecDeque;
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_LOG_LINES: usize = 80;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Serialize)]
pub struct KernelBootStatus {
    pub state: String,
    pub port: Option<u16>,
    pub app_root: Option<String>,
    pub error: Option<String>,
    pub log_tail: Vec<String>,
}

impl Default for KernelBootStatus {
    fn default() -> Self {
        Self {
            state: "starting".to_string(),
            port: None,
            app_root: None,
            error: None,
            log_tail: Vec::new(),
        }
    }
}

struct KernelInner {
    child: Option<Child>,
    status: KernelBootStatus,
    log_lines: Arc<Mutex<VecDeque<String>>>,
}

impl Drop for KernelInner {
    fn drop(&mut self) {
        shutdown_child(&mut self.child);
    }
}

pub struct KernelManager {
    inner: Arc<Mutex<KernelInner>>,
}

impl KernelManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(KernelInner {
                child: None,
                status: KernelBootStatus::default(),
                log_lines: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES))),
            })),
        }
    }

    pub fn set_dev_mode(&self, port: u16, app_root: Option<PathBuf>) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.status = KernelBootStatus {
                state: "dev".to_string(),
                port: Some(port),
                app_root: app_root.map(|p| p.display().to_string()),
                error: None,
                log_tail: Vec::new(),
            };
        }
    }

    pub fn status_snapshot(&self) -> KernelBootStatus {
        let Ok(guard) = self.inner.lock() else {
            return KernelBootStatus {
                state: "error".to_string(),
                error: Some("Kernel state lock poisoned".to_string()),
                ..Default::default()
            };
        };
        let mut status = guard.status.clone();
        if let Ok(logs) = guard.log_lines.lock() {
            status.log_tail = logs.iter().cloned().collect();
        }
        status
    }

    pub fn boot(&self, resource_dir: Option<PathBuf>) -> Result<u16, String> {
        // Shut down any existing child first.
        self.shutdown();

        let log_lines = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Kernel lock poisoned".to_string())?;
            guard.status = KernelBootStatus {
                state: "starting".to_string(),
                port: None,
                app_root: None,
                error: None,
                log_tail: Vec::new(),
            };
            if let Ok(mut logs) = guard.log_lines.lock() {
                logs.clear();
            }
            Arc::clone(&guard.log_lines)
        };

        let result = spawn_and_wait(resource_dir.as_deref(), Arc::clone(&log_lines));

        match result {
            Ok((child, port, app_root)) => {
                if let Ok(mut guard) = self.inner.lock() {
                    guard.child = Some(child);
                    guard.status = KernelBootStatus {
                        state: "ready".to_string(),
                        port: Some(port),
                        app_root: Some(app_root.display().to_string()),
                        error: None,
                        log_tail: read_log_tail(&log_lines),
                    };
                }
                Ok(port)
            }
            Err(err) => {
                if let Ok(mut guard) = self.inner.lock() {
                    guard.child = None;
                    guard.status = KernelBootStatus {
                        state: "error".to_string(),
                        port: None,
                        app_root: None,
                        error: Some(err.clone()),
                        log_tail: read_log_tail(&log_lines),
                    };
                }
                Err(err)
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            shutdown_child(&mut guard.child);
        }
    }
}

fn read_log_tail(log_lines: &Arc<Mutex<VecDeque<String>>>) -> Vec<String> {
    log_lines
        .lock()
        .map(|q| q.iter().cloned().collect())
        .unwrap_or_default()
}

fn append_log_line(log_lines: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if let Ok(mut q) = log_lines.lock() {
        if q.len() >= MAX_LOG_LINES {
            q.pop_front();
        }
        q.push_back(line);
    }
}

fn allocate_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to allocate local port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read allocated port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn has_valid_runtime(dir: &Path) -> bool {
    dir.join("kernel").join("server.ts").is_file() && dir.join("node_modules").is_dir()
}

pub fn resolve_app_root(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(custom) = env::var("PAPERPI_APP_ROOT") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.join("kernel").join("server.ts").is_file() {
                return Ok(p);
            }
            candidates.push(p);
        }
    }

    if let Some(res_dir) = resource_dir {
        let bundled = res_dir.join("paperpi-runtime");
        if has_valid_runtime(&bundled) {
            return Ok(bundled);
        }
        candidates.push(bundled);
    }

    if let Some(home) = home_dir() {
        let current_release = home.join(".paperpi-releases").join("current");
        if has_valid_runtime(&current_release) {
            return Ok(current_release);
        }
        candidates.push(current_release);
    }

    if let Some(repo_root) = option_env!("PAPERPI_REPO_ROOT") {
        let repo_path = PathBuf::from(repo_root);
        if has_valid_runtime(&repo_path) {
            return Ok(repo_path);
        }
        candidates.push(repo_path);
    }

    let tried = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "Could not locate PaperPi runtime (kernel/server.ts + node_modules). Checked: {tried}"
    ))
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn build_augmented_path(node_bin: Option<&Path>) -> String {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(bin) = node_bin {
        if let Some(parent) = bin.parent() {
            dirs.push(parent.to_path_buf());
        }
    }

    for fixed in [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/Library/TeX/texbin",
    ] {
        dirs.push(PathBuf::from(fixed));
    }

    if let Some(home) = home_dir() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".volta").join("bin"));
        dirs.push(home.join(".fnm").join("current").join("bin"));
        dirs.push(home.join(".asdf").join("shims"));
    }

    if let Some(existing) = env::var_os("PATH") {
        for p in env::split_paths(&existing) {
            dirs.push(p);
        }
    }

    let mut deduped: Vec<PathBuf> = Vec::new();
    for d in dirs {
        if !d.as_os_str().is_empty() && !deduped.contains(&d) {
            deduped.push(d);
        }
    }

    env::join_paths(deduped)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|_| env::var("PATH").unwrap_or_default())
}

fn resolve_node_binary() -> Result<PathBuf, String> {
    if let Ok(explicit) = env::var("PAPERPI_NODE_BIN") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Ok(p);
        }
    }

    let binary_name = if cfg!(windows) { "node.exe" } else { "node" };

    if let Some(existing_path) = env::var_os("PATH") {
        for dir in env::split_paths(&existing_path) {
            let candidate = dir.join(binary_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    let mut fixed_candidates: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
        PathBuf::from("/usr/bin/node"),
    ];
    if let Some(home) = home_dir() {
        fixed_candidates.push(home.join(".volta").join("bin").join(binary_name));
        fixed_candidates.push(home.join(".fnm").join("current").join("bin").join(binary_name));
        fixed_candidates.push(home.join(".asdf").join("shims").join(binary_name));
        // Scan nvm versions sorted descending so newest LTS wins.
        let nvm_versions = home.join(".nvm").join("versions").join("node");
        if let Ok(entries) = fs::read_dir(&nvm_versions) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.is_dir())
                .collect();
            dirs.sort();
            dirs.reverse();
            for d in dirs {
                fixed_candidates.push(d.join("bin").join(binary_name));
            }
        }
    }

    for candidate in fixed_candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    #[cfg(unix)]
    {
        for shell in ["/bin/zsh", "/bin/bash"] {
            if Path::new(shell).is_file() {
                if let Ok(out) = Command::new(shell)
                    .args(["-lc", "command -v node"])
                    .output()
                {
                    if out.status.success() {
                        let text = String::from_utf8_lossy(&out.stdout);
                        if let Some(line) = text.lines().last() {
                            let p = PathBuf::from(line.trim());
                            if p.is_file() {
                                return Ok(p);
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(build_node) = option_env!("PAPERPI_BUILD_NODE_BIN") {
        let p = PathBuf::from(build_node);
        if p.is_file() {
            return Ok(p);
        }
    }

    Err(
        "Node.js runtime not found. Install Node.js >= 20 (e.g. `brew install node`) or set PAPERPI_NODE_BIN."
            .to_string(),
    )
}

fn probe_health(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));

    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut resp = String::new();
    if stream.read_to_string(&mut resp).is_err() {
        return false;
    }

    let first_line = resp.lines().next().unwrap_or("");
    (first_line.contains(" 200 ") || first_line.ends_with(" 200")) && resp.contains("\"ok\":true")
}

fn spawn_pipe_reader<R: Read + Send + 'static>(
    reader: R,
    prefix: &'static str,
    log_lines: Arc<Mutex<VecDeque<String>>>,
) {
    thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines().map_while(Result::ok) {
            append_log_line(&log_lines, format!("{prefix}{line}"));
        }
    });
}

fn spawn_and_wait(
    resource_dir: Option<&Path>,
    log_lines: Arc<Mutex<VecDeque<String>>>,
) -> Result<(Child, u16, PathBuf), String> {
    let node_bin = resolve_node_binary()?;
    let app_root = resolve_app_root(resource_dir)?;
    let port = allocate_free_port()?;
    let server_entry = app_root.join("kernel").join("server.ts");
    let tsx_cli = app_root
        .join("node_modules")
        .join("tsx")
        .join("dist")
        .join("cli.mjs");

    let mut cmd = Command::new(&node_bin);
    if tsx_cli.is_file() {
        cmd.arg(&tsx_cli).arg(&server_entry);
    } else {
        cmd.arg(&server_entry);
    }

    let augmented_path = build_augmented_path(Some(&node_bin));
    cmd.current_dir(&app_root)
        .env("PORT", port.to_string())
        .env("PAPERPI_ENV", "release")
        .env("PAPERPI_DISABLE_VITE_PROXY", "1")
        .env("PAPERPI_DESKTOP", "1")
        .env("PATH", augmented_path)
        .env_remove("PAPERPI_VITE_PORT")
        .env_remove("PAPERPI_API_PORT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    append_log_line(
        &log_lines,
        format!(
            "[desktop] Launching kernel on 127.0.0.1:{port} (node={}, root={})",
            node_bin.display(),
            app_root.display()
        ),
    );

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn PaperPi kernel ({}): {e}", node_bin.display()))?;

    if let Some(stdout) = child.stdout.take() {
        spawn_pipe_reader(stdout, "", Arc::clone(&log_lines));
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_pipe_reader(stderr, "[stderr] ", Arc::clone(&log_lines));
    }

    let deadline = Instant::now() + HEALTH_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "PaperPi kernel exited prematurely with status {status}."
                ));
            }
            Ok(None) => {}
            Err(err) => {
                shutdown_child(&mut Some(child));
                return Err(format!("Failed while polling kernel process: {err}"));
            }
        }

        if probe_health(port) {
            return Ok((child, port, app_root));
        }

        if Instant::now() >= deadline {
            shutdown_child(&mut Some(child));
            return Err(format!(
                "Timed out waiting for PaperPi kernel health check on http://127.0.0.1:{port}/api/health."
            ));
        }

        thread::sleep(Duration::from_millis(100));
    }
}

fn shutdown_child(child_opt: &mut Option<Child>) {
    let Some(mut child) = child_opt.take() else {
        return;
    };

    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }

    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("kill").args(["-TERM", &pid]).status();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(50)),
                Err(_) => break,
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}
