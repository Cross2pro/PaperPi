use std::path::PathBuf;
use std::process::Command;

fn detect_build_node() -> Option<PathBuf> {
    if let Ok(output) = Command::new("which").arg("node").output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Some(first_line) = text.lines().next() {
                let candidate = PathBuf::from(first_line.trim());
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for candidate in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

fn main() {
    if let Ok(manifest_dir) = std::env::var("CARGO_MANIFEST_DIR") {
        let manifest_path = PathBuf::from(manifest_dir);
        if let Some(repo_root) = manifest_path.parent() {
            println!(
                "cargo:rustc-env=PAPERPI_REPO_ROOT={}",
                repo_root.display()
            );
        }
    }
    if let Some(node_path) = detect_build_node() {
        println!(
            "cargo:rustc-env=PAPERPI_BUILD_NODE_BIN={}",
            node_path.display()
        );
    }
    println!("cargo:rerun-if-changed=splash/index.html");
    println!("cargo:rerun-if-changed=capabilities/default.json");
    tauri_build::build();
}
