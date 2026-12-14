mod kernel;

use kernel::{resolve_app_root, KernelBootStatus, KernelManager};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Manager, RunEvent, Url};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopRuntimeInfo {
    is_desktop: bool,
    platform: &'static str,
    arch: &'static str,
    version: String,
    kernel_mode: String,
    kernel_port: Option<u16>,
    app_root: Option<String>,
}

#[tauri::command]
fn desktop_runtime_info(app: AppHandle, state: tauri::State<'_, KernelManager>) -> DesktopRuntimeInfo {
    let boot = state.status_snapshot();
    DesktopRuntimeInfo {
        is_desktop: true,
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        version: app.package_info().version.to_string(),
        kernel_mode: boot.state,
        kernel_port: boot.port,
        app_root: boot.app_root,
    }
}

#[tauri::command]
fn get_kernel_boot_state(state: tauri::State<'_, KernelManager>) -> KernelBootStatus {
    state.status_snapshot()
}

#[tauri::command]
fn retry_kernel_boot(app: AppHandle) -> Result<(), String> {
    if tauri::is_dev() {
        return Ok(());
    }
    spawn_production_kernel(app);
    Ok(())
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only http:// and https:// URLs are supported.".to_string());
    }
    app.opener()
        .open_url(trimmed, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_in_file_manager(app: AppHandle, path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path is required.".to_string());
    }
    app.opener()
        .reveal_item_in_dir(Path::new(trimmed))
        .map_err(|e| e.to_string())
}

fn spawn_production_kernel(app: AppHandle) {
    let resource_dir = app.path().resource_dir().ok();
    std::thread::spawn(move || {
        let manager = app.state::<KernelManager>();
        if let Ok(port) = manager.boot(resource_dir) {
            let target_str = format!("http://127.0.0.1:{port}/");
            if let (Some(win), Ok(target_url)) =
                (app.get_webview_window("main"), Url::parse(&target_str))
            {
                let _ = win.navigate(target_url);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(KernelManager::new())
        .invoke_handler(tauri::generate_handler![
            desktop_runtime_info,
            get_kernel_boot_state,
            retry_kernel_boot,
            open_external_url,
            reveal_in_file_manager,
        ])
        .setup(|app| {
            if tauri::is_dev() {
                let dev_port = std::env::var("PAPERPI_DEV_PORT")
                    .or_else(|_| std::env::var("PAPERPI_API_PORT"))
                    .ok()
                    .and_then(|s| s.parse::<u16>().ok())
                    .unwrap_or(3001);
                let repo_root = resolve_app_root(None).ok();
                app.state::<KernelManager>()
                    .set_dev_mode(dev_port, repo_root);
            } else {
                spawn_production_kernel(app.handle().clone());
            }
            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building PaperPi Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let manager = app_handle.state::<KernelManager>();
            manager.shutdown();
        }
    });
}
