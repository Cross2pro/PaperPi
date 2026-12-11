# PaperPi 开发与发版/测试分离工作流

开发版（Dev）与固定发版/测试应用（Release / Test App）在**代码目录、构建产物、端口、全局状态与远程网关**五个维度完全隔离，互不影响。

## 两个独立应用对照

| 维度 | 开发版 (Dev) | 测试 / 固定发版应用 (Release / Test App) |
| --- | --- | --- |
| 运行目录 | 当前 Git 仓库源码（热更新） | `~/.paperpi-releases/current`（不可变发版快照） |
| 浏览器访问 | `http://127.0.0.1:5173`（Vite HMR） | `http://127.0.0.1:3100`（单端口 API + 冻结静态前端） |
| 后端 API 端口 | `3001`（`PAPERPI_DEV_PORT`） | `3100`（`PAPERPI_TEST_PORT`） |
| Remote Access 默认网关 | `8791`（`PAPERPI_DEV_GATEWAY_PORT`） | `8790`（`PAPERPI_TEST_GATEWAY_PORT`，直接承接 Cloudflare Tunnel） |
| 全局状态目录 | `~/.paperpi-dev`（`PAPERPI_DEV_STATE_DIR`） | `~/.paperpi`（`PAPERPI_TEST_STATE_DIR`） |
| Vite 自动反代探测 | 开启（指向开发 Vite） | 强制禁用（`PAPERPI_DISABLE_VITE_PROXY=1`），永不串到开发版 |
| 页面顶栏 / 标题标识 | 琥珀色 `DEV` 徽标，`[DEV] PaperPi` | 翠绿色版本号徽标（如 `v0.1.0`），`PaperPi (v0.1.0)` |

## 日常工作流

### 1. 开发阶段（在开发版折腾，绝不影响测试版）
```bash
npm run dev
```
- 浏览器打开 `http://127.0.0.1:5173`（顶部会显示 `DEV` 徽标）。
- 随便改 `kernel/`、`plugins/`、`web/`，随便开关插件或折腾配置（写入 `~/.paperpi-dev`），**正在跑的测试版应用完全不受影响**。

### 2. 开发成功后发版并固定下来
```bash
npm run release
# 可选：自定义版本标签和备注
npm run release -- --label v0.1.1 --note "新增版本历史与协作中心"
# 应急跳过单测检查（默认会自动跑 typecheck + test）
npm run release -- --skip-checks
# 只打包固定快照，不立刻重启测试应用
npm run release -- --no-restart
```
`npm run release` 会依次完成：
1. 自动运行 `npm run typecheck` 和 `npm test`（确保开发成功）；
2. 将当前源码与独立编译的 `dist/web` + APFS 写时复制克隆的 `node_modules` 打包成**不可变快照**放到 `~/.paperpi-releases/releases/<releaseId>/`（不覆盖开发目录的 `dist/web`）；
3. 原子切换 `~/.paperpi-releases/current` 软链固定该版本；
4. 自动重启/拉起独立的测试应用（`http://127.0.0.1:3100`）。

### 3. 测试 / 固定版应用管理
```bash
npm run env:status         # 一屏查看 Dev 和 Release/Test 两个应用的运行状态
npm run test-app:start     # 启动当前固定发版（后台独立运行）
npm run test-app:stop      # 停止测试应用
npm run test-app:restart   # 重启测试应用
npm run test-app:logs      # 查看最近日志（追加 -- -f 可实时跟踪）
```

### 4. 版本列表、秒级回滚与清理
```bash
npm run release:list                      # 查看所有历史固定发版
npm run release:rollback                  # 秒级回滚到上一个版本并重启测试应用
npm run release:rollback -- <releaseId>   # 回滚到指定版本
npm run release:prune                     # 清理旧快照（默认保留最近 5 个 + current + 运行中版本）
```
