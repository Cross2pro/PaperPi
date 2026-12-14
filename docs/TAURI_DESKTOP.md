# PaperPi Tauri v2 Desktop App

PaperPi's desktop wrapper runs a **same-origin managed local kernel** inside a lightweight Tauri v2 window so all `/api/*` routes, `/api/events` SSE streams, and plugin `<iframe>` surfaces work identically to the web runtime while gaining native desktop capabilities (window frame, native folder picker, and file-manager reveal).

## Prerequisites

- **Node.js** `>= 20` (used both to build the frontend and to run the local Pi microkernel & `.paperpi/plugins/*.ts` hot-reloading)
- **Rust toolchain** (`stable`, minimal profile):
  ```bash
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
  ```
- **Platform prerequisites**:
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`

## Commands

```bash
# Development: launches Vite (:5173) + tsx kernel (:3001) inside Tauri window
npm run tauri:dev

# Verify Rust backend compilation without full bundling
npm run tauri:check

# Stage offline server runtime (dist/web + kernel/plugins/sdk + trimmed node_modules)
npm run tauri:prepare

# Build macOS .app bundle only
npm run tauri:build:app

# Build full desktop installer bundles (.app / .dmg / OS defaults)
npm run tauri:build

# Clean Rust target artifacts
npm run tauri:clean
```

## Architecture

1. **Dev mode (`npm run tauri:dev`)**: Tauri invokes `node scripts/dev.mjs` (`beforeDevCommand`) and loads `http://127.0.0.1:5173` directly. Rust does not spawn a second kernel.
2. **Release mode (`npm run tauri:build`)**:
   - `scripts/tauri-prepare.mjs` builds `dist/web/` and stages `kernel/`, `plugins/`, `sdk/`, `sample-paper/`, and only the production server `node_modules` dependency closure into `src-tauri/resources/paperpi-runtime/`.
   - At launch, the Rust host opens immediately onto the warm-paper splash screen ([splash/index.html](../src-tauri/splash/index.html)), spawns the bundled Node + `tsx` kernel on a free `127.0.0.1:<port>`, waits for `GET /api/health`, and navigates the main WebView to `http://127.0.0.1:<port>/`.
   - `src-tauri/capabilities/default.json` authorizes `http://127.0.0.1:*` / `http://localhost:*` so native Tauri IPC (`pickFolderViaTauri` via `@tauri-apps/plugin-dialog`, `opener`, and runtime metadata) stays available after navigation.
   - On exit (`RunEvent::Exit`), the Rust host sends `SIGTERM` to the child kernel (falling back to `SIGKILL` after 2s).

## Keeping Rust Build Artifacts Compact

`src-tauri/Cargo.toml` already trims Rust's `target/` size out of the box:
- `[profile.dev]` uses `debug = "line-tables-only"`
- `[profile.dev.package."*"]` sets `debug = false` and `opt-level = 2` (eliminates DWARF debug info across ~300+ crates)
- `[profile.release]` uses `lto = "thin"`, `opt-level = "s"`, `strip = true`

Optional extra disk savings:
- Share one cache across projects via `export CARGO_TARGET_DIR="$HOME/.cache/cargo-target"`
- Prune stale artifacts without deleting active caches using [`cargo-sweep`](https://github.com/holmgr/cargo-sweep) (`cargo sweep --time 14`)
