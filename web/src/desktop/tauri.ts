export interface DesktopRuntimeInfo {
  isDesktop: boolean;
  platform: string;
  arch: string;
  version: string;
  kernelMode: string;
  kernelPort: number | null;
  appRoot: string | null;
}

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function pickFolderViaTauri(): Promise<{
  cancelled?: boolean;
  unsupported?: boolean;
  path?: string;
  error?: string;
} | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const chosen = await open({
      directory: true,
      multiple: false,
      title: "Select Paper Project Folder",
    });
    if (!chosen) return { cancelled: true };
    const selectedPath = Array.isArray(chosen) ? chosen[0] : chosen;
    if (!selectedPath) return { cancelled: true };
    return { cancelled: false, path: selectedPath };
  } catch (err) {
    return {
      cancelled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getDesktopRuntimeInfo(): Promise<DesktopRuntimeInfo | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<DesktopRuntimeInfo>("desktop_runtime_info");
  } catch {
    return null;
  }
}

export async function openExternalUrlViaTauri(url: string): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_external_url", { url });
    return true;
  } catch {
    return false;
  }
}

export async function revealInFileManagerViaTauri(filePath: string): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("reveal_in_file_manager", { path: filePath });
    return true;
  } catch {
    return false;
  }
}
