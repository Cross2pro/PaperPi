# PaperPi 插件设计哲学与开发指南（链式可插接 · 乐高积木架构）

PaperPi 采用 **微内核（Microkernel）+ Pi 扩展纯子集（Pi-Subset）+ 可组合插件链（Composable Plugin Chain）** 架构。

我们的核心设计哲学不是让插件围绕内核孤立存在，而是：**插件不是终点，而是链上的一环（Plugin as a Link, not a Leaf）**。

---

## 一、核心设计哲学（三大支柱）

1. **插件不是终点，而是链上的一环（Plugin as a Link, not a Leaf）**
   - 传统“中心辐射”的星型插件体系里，所有插件只从内核拿能力，彼此孤立。
   - 在 PaperPi 的链式架构中，**任何插件既是内核或上游插件的消费者，也是潜在下游插件的提供者**：
     - 阅读插件可以开放选区菜单、批注动作与侧栏插槽；
     - 挂载其上的“随心笔记”插件在消费阅读插件能力的同时，自己也开放卡片动作插槽、保存前管道与存储服务；
     - 后来的“闪卡 / 自动打标 / 双链”插件可以继续以随心笔记为上游，长出第 3 环、第 4 环生态。
   - 凡是值得复用的交互入口、处理流程与结构化数据能力，插件都应当主动向外留插口，而不是把自己写成封闭的终点。

2. **Dogfooding（自己吃自己的狗粮）**
   - 内置基础能力（如文献与阅读中心 `literature-hub`、主题系统 `theme-studio`、语言包 `locale-zh-cn`）与第三方插件遵循**完全同一套扩展原语**。
   - 内核只做“扩展点撮合者与生命周期管家”，不靠主壳硬编码去偏袒某一个内置插件，也不写死业务生态上限。

3. **数据独立、入口挂接（Data-Independent, Entry-Hooked）**
   - 在编排插件链时，**优先使用软增强（`enhances`），谨慎使用强依赖（`requires`）**。
   - 链条过长而全是强依赖会变脆；更好的模式是“**数据各自独立、入口彼此挂接**”：
     - 例如 `quick-notes` 将笔记独立持久化在 `.paperpi/notes/`；
     - 当上游 `literature-hub`（阅读能力）在场时，它自动挂进 PDF 选区菜单、高亮悬浮按钮和阅读侧栏，并借助 `"reader.library"` 服务联动论文元信息与页码跳转；
     - 当 `literature-hub` 被停用或替换时，用户原有的笔记数据、独立工作区入口、Pi 工具与向第 3 环开放的插槽依然完好可用，互不连坐。

---

## 二、动笔前自检清单（6 条铁律）

在写下第一行插件代码之前，请先对照以下 6 条做一次快速检查：

1. **单一职责 & 主动留接口（小积木与连接件原则）**
   - 每个插件只做好一件清晰的事（例如：编译器只管编译与日志解析，语言包只管主壳语言切换与排版工具）。
   - 如果你的插件产出了可被复用的数据、流程或 UI 区域，请顺手用 `defineSlot`、`runPipe`、`emitEvent` 或 `provideService` 为下一环留好插口。

2. **源码零耦合，能力契约可链式插接**
   - `plugins/` 或 `.paperpi/plugins/` 下的代码**严禁**导入 `../../kernel/` 或其他插件目录 `../<other-plugin>/`。
   - 允许的依赖边界只有：`paperpi/sdk`（内置插件为 `../../sdk/index.ts`）、`@earendil-works/pi-coding-agent`、`typebox`、Node 标准库与插件自身目录内的兄弟文件（如 `./i18n.ts`、`./store.ts`）。
   - 跨插件协作一律通过内核撮合的 **开放插槽（Slot）**、**开放管道（Pipe）**、**具名服务（Service）**、**EventBus 事件**、**`ctx.callPiTool(...)`** 或 **宿主 `postMessage` 桥**。

3. **删掉即无痕 & 只读打开不污染工作区**
   - 任何插件被禁用或删除后，PaperPi 主核和其他插件必须仍可正常启动和运行，主壳里不允许残留针对某插件 ID 的硬编码逻辑（少数历史遗留豁免集中登记在 `scripts/plugin-audit-lib.mjs` 的 `LEGACY_HOST_HARDCODE_ALLOWLIST` 中，由治理门禁禁止新增）。
   - 在只读浏览或首次打开论文文件夹时（如 `setup()` 与 `GET` 查询路由），**严禁**主动创建 `.paperpi/` 子目录或写入索引文件；仅在用户或 Agent 触发实际写入操作时才按需落盘。

4. **渐进扩展（Level 0 → Level 1A → Level 1B）**
   - 纯 CLI / Agent 工具优先写成 **Level 0 标准 Pi 扩展**，保证在终端 `pi` CLI 中也能直接跑。
   - 需要按钮、面板、钩子或设置页时，再在同一文件追加 `export const paperpi = definePaperPiSurface(...)`（**Level 1A 零删除增量升级**）。
   - 给第三方或上游插件加界面、加动作或加翻译时，**不要改原插件源码**，新建一个带 `enhances: "<targetId>"` 的 **Level 1B Sidecar / 增强插件**。

5. **声明式 UI 优先 & 主题与暖纸视觉**
   - **顶栏克制原则（严禁随意加指示灯）**：顶栏右侧的 `statusPills` 指示灯寸土寸金，**新插件不要注册 `statusPills`**。版本历史、语言、主题、远程访问等插件的指示灯已全部移除——它们的状态与入口都已能在「模块」标签、扩展页设置、快捷键或插件自身面板内查看，不需要常驻顶栏。
     - 默认做法：入口放 `workspaceBlocks`（模块菜单）、`settingsSchema`、命令/快捷键或开放插槽；状态展示放在插件自己的面板里。
     - 仅当状态同时满足「全局、高频变化、不可见就会出错或让用户困惑（如编译失败）」时才可考虑指示灯，且必须先征得用户/维护者明确同意；绝不为“好看”“显得有存在感”或展示静态值（当前主题名、当前语言、版本入口）而加。
   - 优先使用内置插槽或上游插件开放的 Slot（`reader.selection-actions`、`notes.card-actions`、`settingsSchema`），避免为简单按钮单独造整套页面。
   - 确需独立画布 / 侧栏 / 工作台时才用 `registerView` 挂载 iframe 积木；HTML 视图应引入 `/api/surface-theme.js` 并使用 CSS 变量（默认 fallback 保持暖纸极简风格：chrome `#F9F8F6`、rail `#F3F1EC`、card `#FFFFFF`、hairline `#E7E5E0`、accent `#2B4C7E`、ink `#1A1A1A`、muted `#6B6862`），以无缝适配明暗主题切换。

6. **多语言自治与分层叠加（严禁中心化大词典）**
   - **每个插件管理自己的翻译**：通过 `api.registerUI({ i18n: { "zh-CN": ... } })` 声明自身词条。
   - **第三方插件的汉化用 Sidecar 补丁**：通过 `enhances` + `i18n` 外部叠加，不改上游代码、不塞进 `locale-zh-cn`。
   - 只有当主语言包激活对应语种时，各插件的 `i18n` 片段才会被内核自动合并；切回英文时，所有中文片段自动休眠。

---

## 三、链式可插接的 4 个核心原语

### 1. 依赖与增强声明（`requires` vs `enhances`）

在 `manifest` 或 `definePaperPiSurface` 中声明插件与其他插件的关系，内核会按**确定性拓扑序**（先按 ID 排序再 DFS）激活上游，再激活下游：

- **`enhances: "upstream-id"`（或 `string[]`）——软增强（推荐）**：
  - 上游存在且启用时，保证上游先完成 `setup()`，随后激活当前插件进行无缝挂接；
  - 上游不存在或被停用时，**当前插件依然保持启用并独立运行**。
- **`requires: ["upstream-id"]`——强依赖**：
  - 仅在没有上游绝对无法工作时使用；
  - 若上游缺失或被停用，当前插件会进入安全的 `waitingOn` 等待状态而不报错；当上游重新启用时，内核自动级联拉起等待中的下游插件；
  - 若运行期出现 `requires` 循环依赖，内核会拒绝激活成环插件并在 `error`（`runtimeErrors`）中报告环路径。

```ts
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "quick-notes",
    name: "Quick Notes",
    version: "0.1.0",
    description: "Independent notes that hook into Literature Hub when available.",
    // requires: ["some-hard-dep"], // 如需强依赖可在此声明
  },
  enhances: "literature-hub", // 软增强：阅读器在场则联动，不在场则独立运行
  setup(api, ctx) { /* ... */ },
});
```

### 2. 开放扩展点（`api.defineSlot` / `api.contribute`）

任何插件都可以像主壳一样向生态开放自己的 UI 动作槽或面板槽，无需修改任何内核代码：

```ts
// 上游插件：定义扩展点（支持前端调用 GET /api/slots/:slotId 动态渲染）
api.defineSlot("notes.card-actions", {
  description: "Contextual action buttons rendered on each Quick Note card",
});

// 下游插件：向任意开放插槽投递贡献（按 priority 升序排列）
api.contribute("notes.card-actions", {
  id: "make-flashcard",
  priority: 20,
  data: {
    label: "Make Flashcard",
    route: "/api/p/flashcard-ext/from-note",
    tooltip: "Convert this quick note into a spaced-repetition card",
  },
});
```

在前端或插件自建视图中，可通过 `GET /api/slots/:slotId`（或主壳已聚合的 `ui.slots[slotId]`）实时读取并渲染所有下游贡献项；停用或卸载下游插件时，贡献项自动清理。

### 3. 开放管道与事件（`api.pipe` / `ctx.runPipe` / `ctx.emitEvent`）

任何插件都可以把自己的关键生命周期开放为**可拦截、可加工的异步管道**：

```ts
// 上游插件：在落盘前运行开放管道，随后发出只读事件
const piped = await ctx.runPipe("notes:before-save", { draft });
const saved = await saveToDisk(piped.draft);
await ctx.emitEvent("notes:created", { note: saved });

// 下游插件：无需改动上游源码，即可在保存前自动打标/加工数据
// 可选 { priority } 按升序执行（默认 100；同优先级按注册顺序）
api.pipe<{ draft: { content: string; tags: string[] } }>(
  "notes:before-save",
  (payload) => {
    if (/theorem/i.test(payload.draft.content)) {
      payload.draft.tags = [...new Set([...payload.draft.tags, "auto:theorem"])];
    }
    return payload;
  },
  { priority: 50 },
);
```

- **普通管道 vs 安全鉴权管道**：普通数据变换管道默认容错跳过单个处理器异常；安全关键管道（如 `remote:authorize`、`team:authorize`、`team:resolve-actor`）传入 `{ failFast: true }`，任一处理器抛错都会直接向上抛出以触发 **Fail-Closed**。
- **重入保护**：`EventBus.emit` 与 `runPipe` 对同一钩子限制最大重入深度（`16`），防止事件/管道死循环。

### 4. 具名服务契约（`api.provideService` / `ctx.getService`）

当下游插件需要以强结构化方式读写上游能力（而不想走面向 LLM 的 `callPiTool` 或硬编码 HTTP 路径）时，通过具名服务桥接：

```ts
// 上游插件：注册具名服务（插件停用时由内核自动注销；跨插件同名冲突默认拒绝覆盖，除非显式传入 { override: true }）
api.provideService("notes.store", {
  listNotes: (filter) => listQuickNotes(ctx.workspaceRoot, filter),
  createNote: (input) => saveNoteWithPipe(input),
});

// 下游插件：⚠️ 禁止在 setup() 顶层长期缓存 getService() 返回值！
// 始终在路由、工具或事件回调触发时按需延迟获取，并做好 null 降级判断，避免上游热重载或停用后持有悬空引用。
api.registerRoute("GET", "/theorem-notes", async () => {
  const notesStore = ctx.getService<{
    listNotes(filter?: { tag?: string }): Promise<unknown[]>;
  }>("notes.store");

  if (!notesStore) return { notes: [] };
  return { notes: await notesStore.listNotes({ tag: "theorem" }) };
});
```

---

## 四、官方样板间：3 环可组合插件链

仓库内已提供一个完整的“**阅读插件 → 随心笔记 → 第 3 环扩展插件**”参考实现，建议编写新链式插件前直接对照阅读：

```text
[第 1 环：plugins/literature-hub]  (Dogfooded 上游)
   ├─ defineSlot: "reader.selection-actions" / "reader.annotation-actions" / "reader.side-panels"
   ├─ contribute: 自带的 Ask Pi / Explain Math / Extract LaTeX / Cite in Draft 同样走自己的 Slot
   ├─ provideService: "reader.library"
   └─ runPipe & emitEvent: "reader:annotation:before-create" / "reader:annotation:created"
          │
          ▼  (enhances: "literature-hub" —— 数据独立、入口挂接)
[第 2 环：plugins/quick-notes]      (中游连接件：既是下游，又是新上游)
   ├─ 独立持久化: .paperpi/notes/notes.json + .paperpi/notes/assets/*.png
   ├─ 独立入口: 顶栏 Notes 模块标签 + Pi 工具 (list_quick_notes / create_quick_note / search_quick_notes)
   ├─ 挂接第 1 环: 向 reader.selection-actions / reader.annotation-actions / reader.side-panels 投递贡献
   ├─ 消费第 1 环服务: 软读取 "reader.library" 补全论文标题与引用键；未启用时优雅降级
   └─ 向上开放第 3 环接口:
        ├─ defineSlot: "notes.card-actions" / "notes.toolbar-actions"
        ├─ runPipe & emitEvent: "notes:before-save" / "notes:created"
        └─ provideService: "notes.store"
          │
          ▼  (enhances: "quick-notes")
[第 3 环：任意用户/第三方扩展]      (见 tests/plugin-chain.test.ts 中的 note-tagger-ext)
   ├─ pipe("notes:before-save") 自动分析文本并附加标签
   ├─ contribute("notes.card-actions") 在每张笔记卡片上动态长出新动作按钮
   └─ getService("notes.store") 结构化读取或同步笔记
```

你可以直接在 [plugins/literature-hub/index.ts](../plugins/literature-hub/index.ts)、[plugins/quick-notes/index.ts](../plugins/quick-notes/index.ts) 与 [tests/plugin-chain.test.ts](../tests/plugin-chain.test.ts) 中看到整条链的完整落地。

---

### 第二条官方样板链：写作、绘图与构建体检链

除了阅读生态链，PaperPi 的写作与编译链同样采用完全一致的链式哲学：

```text
[figures/*.svg 修改]
   │
   ▼  compile:before 管道
[vector-studio]  ──► 检测陈旧矢量图并自动导出 lossless PDF (figures:before-export)
   │
   ▼  LaTeX 编译
[tectonic-compiler]  ──► 开放 compiler.service / compile:before / compile:after
   │
   ├──► compile:done 事件 ──► [synctex-bridge] 重建语义映射 (synctex:semantic-map / synctex.bridge)
   │
   └──► compile:after 管道 ──► [citation-guard] 注入缺失 \cite{} 告警 + 开放 audit:run 体检管道
                                    │
                                    └──► audit:run 管道 ──► [locale-zh-cn] 补充中文标点排版检查
```

任意第三方插件只需几十行代码即可挂入这条写作链（例如往 `vector-studio` 贡献新模板，并在编译或体检时追加自定义规则）：

```ts
import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "lab-figure-kit",
    name: "Lab Figure & Check Kit",
    version: "0.1.0",
    description: "Adds custom SVG templates and build-time checks.",
  },
  enhances: ["vector-studio", "citation-guard"],
  setup(api) {
    // 1. 往 Vector Studio 贡献独立模板（无需修改 vector-studio）
    api.contribute("figures.templates", {
      id: "ablation-grid",
      priority: 50,
      data: {
        id: "ablation-grid",
        name: "Ablation Grid",
        description: "2x2 ablation study comparison template",
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 320" width="600" height="320"><rect id="artboard-bg" x="0" y="0" width="600" height="320" fill="#FFFFFF"/></svg>`,
      },
    });

    // 2. 挂入统一体检链 audit:run，追加一条团队规范检查
    api.pipe<{ issues: Array<{ pluginId: string; severity: string; file: string; line: number; message: string }> }>(
      "audit:run",
      (payload) => {
        payload.issues.push({
          pluginId: "lab-figure-kit",
          severity: "info",
          file: "main.tex",
          line: 1,
          message: "Checklist: remember to export vector figures before camera-ready.",
        });
        return payload;
      },
    );
  },
});
```

---

### 第三条官方样板链：团队协作、权限与远程访问

`team-hub` 把“写作 / 阅读 / 提问 / 远程访问”串成同一条协作链：它只是一个**链上的连接件**，对每个上游都是软增强（`enhances`），任何一环缺席，其余照常工作。

```text
[remote-access]  provideService "remote.access"  ·  pipe "remote:authorize"（仅限制）  ·  event "remote:session-opened"
   │   邀请码带标签 team:<memberId>  ──►  会话 ➜ 成员 ➜ 角色（无需新增任何 Cookie / 登录系统）
   ▼
[team-hub]  角色 + 权限（团队 UI 与网关共用同一张「路由 ➜ 权限」表）
   ├─ 写作  : file:saved / compile:done ➜ 动态流；开放的 audit:run ➜ 未解决的文件评审会出现在体检里；
   │          preview.element-actions ➜「团队批注 / 向团队提问」（锚定到 file:line）
   ├─ 阅读  : reader.selection-actions / annotation-actions / side-panels ➜ 评审讨论锚定到论文页码、高亮
   ├─ 提问  : 同一个 Thread 模型，kind = question | review；可「让 Pi 起草回复」（标注为 AI 草稿）；
   │          chat:before ➜ 把团队写作规范注入每次 Pi 对话；Level 0 Pi 工具 list/create/reply_team_thread
   ├─ 笔记  : notes.card-actions ➜「分享给团队」
   ├─ 版本  : version.participants ➜ 团队讨论随快照归档
   └─ 向外开放（第 4 环）:
        ├─ slot    : team.permissions · team.role-templates · team.panels · team.member-actions · team.thread-actions
        ├─ pipe    : team:authorize（可改判）· team:resolve-actor（SSO/API-Key 身份源）· team:before-thread · team:before-activity
        ├─ event   : team:thread-created / replied / status / assigned · team:member-* · team:role-changed · team:denied · team:activity
        └─ service : team.access · team.threads · team.feed
```

**数据与存储**：`.paperpi/team/team.json`（成员 / 自定义角色 / 是否强制执行）、`threads.json`、`activity.jsonl`。只读打开、`GET` 路由、`setup()` 都不会创建这些文件；创建团队前整个插件处于休眠。`team.json` 损坏时网关**拒绝（fail closed）**，不会悄悄放开权限。

**邀请流程**：Host 在「团队」页添加成员 ➜ 点「邀请」➜ `team-hub` 通过 `remote.access` 签发一次性授权码（标签 `team:<memberId>`）➜ 成员输入后，`x-paperpi-remote-session` 头（网关强制覆盖、客户端伪造无效）解析为成员身份。授权码与会话保存在 `remote-access` 内存中，重启后需要重新邀请。

**权限模型**：权限 id 形如 `write.edit`，角色持有「授权」，可含通配符（`read.*`、`plugin:*:read`、`*`）。内置角色 `owner / editor / reviewer / viewer`，另可自定义角色；**非 owner 不能授予超出自己持有的权限**。路由在网关（`remote-access`）与权限表（`team-hub`）入口均会先经 `normalizeRequestPathname` 严格规范化（解码、折叠 `//`、拒绝 `..` / `%2f` / `\` / 非法编码），随后按固定顺序解析：

1. **Core 规则**（内核路由 + Team Hub 自身路由）——插件无法放宽（`team:authorize` 也不允许将 `host.admin` / `team.manage` 的拒绝改判为放行）；
2. **插件贡献**（slot `team.permissions` 里声明的 `routes`——强制归属校验，插件只能为 `/api/p/<自身 pluginId>/` 声明规则，且写方法不能绑定 `read.view`）；
3. **自动推导**：`/api/p/<id>/…` ➜ `plugin:<id>:read`（GET/HEAD/OPTIONS）或 `plugin:<id>:write`；
4. **未知的 `/api/**` 写操作** ➜ `host.admin`（默认拒绝）。

Host（本机无 `x-paperpi-remote-session` 头）永远是 owner，不会被锁在外面。网关侧 `remote:authorize` 与团队侧 `team:authorize` / `team:resolve-actor` 均启用 `{ failFast: true }`，策略处理器抛出异常时按 **503 Fail-Closed** 处理；其中 `remote:authorize` 为**仅限制**管道，插件只能追加 `denials`，不能放宽 `remote-access` 自己的检查。

#### 给你的插件接入权限（零耦合）

```ts
import { definePaperPiSurface, type TeamPermissionContribution } from "paperpi/sdk";

const isFreezeWindow = () => false; // 示例：替换为你的发布冻结判定逻辑

export const paperpi = definePaperPiSurface({
  manifest: { id: "stats-lab", name: "Stats Lab", version: "0.1.0", description: "Runs statistical checks." },
  enhances: "team-hub", // 软增强：team-hub 不在场时，下面的贡献只是休眠
  setup(api, ctx) {
    // 1. 声明权限与它保护的路由（只能声明 /api/p/stats-lab/*，没有 team-hub 时无副作用）
    api.contribute<TeamPermissionContribution>("team.permissions", {
      id: "run-stats",
      data: {
        id: "stats.run",
        label: "Run statistical checks",
        group: "Stats",
        routes: [{ method: "POST", pattern: "/api/p/stats-lab/runs/:id" }],
      },
    });
    // 2. 提供现成角色
    api.contribute("team.role-templates", {
      id: "statistician",
      data: { id: "statistician", label: "Statistician", permissions: ["read.*", "stats.*", "team.comment"] },
    });
    // 3. 往团队页加一个标签页 / 往成员行加按钮
    api.contribute("team.panels", {
      id: "stats-panel",
      data: { id: "stats-panel", label: "Stats", viewRoute: "/api/p/stats-lab/ui/index.html", requires: "stats.run" },
    });
    // 4. 在插件内部做细粒度判断（始终做好 null 降级）
    api.registerRoute("POST", "/runs/:id", async (req) => {
      const access = ctx.getService<import("paperpi/sdk").TeamAccessService>("team.access");
      const actor = await access?.resolveActor({ sessionId: req.rawRequest.headers.get("x-paperpi-remote-session") });
      if (access && actor && !(await access.can(actor, "stats.run", { kind: "dataset", id: req.params.id }))) {
        return { status: 403, body: { error: "Not allowed" } };
      }
      return { ok: true };
    });
    // 5. 加一条策略（例如发布冻结、按文档 ACL、时间窗）：`team:authorize` 可收紧或对非核心权限改判
    api.pipe("team:authorize", (p: import("paperpi/sdk").TeamAuthorizePayload) => {
      if (p.permission === "write.edit" && isFreezeWindow()) {
        p.decision = { allow: false, reason: "Release freeze", source: "stats-lab" };
      }
      return p;
    });
  },
});
```

> 身份源插件（SSO、API-Key、企业目录）监听 `team:resolve-actor`，把 `payload.actor` 填成自己的 `TeamActor` 即可替换默认的「邀请码 ➜ 成员」解析，Team Hub 与网关会自动使用新身份。

---

### 内置插件链式能力地图（Built-in Plugin Chain Map）

| 插件 ID | 角色与 `enhances` | 向外开放的插槽（Slots） | 开放与消费的管道 / 事件（Pipes / Events / SSE） | 提供的服务（Services） |
| :--- | :--- | :--- | :--- | :--- |
| `literature-hub` | 阅读与文献上游（Dogfood） | `reader.selection-actions`<br>`reader.annotation-actions`<br>`reader.side-panels` | `reader:annotation:before-create` / `before-update`<br>`reader:annotation:before-delete` / `created` / `updated` / `deleted`<br>SSE: `reader:annotations:reloaded`<br>挂接 `version.participants` / `team.permissions` | `reader.library`<br>`version.participant.literature-annotations` |
| `quick-notes` | 数据独立笔记连接件<br>（`enhances: literature-hub, synctex-bridge`） | `notes.card-actions`<br>`notes.toolbar-actions` | `notes:before-save`<br>`notes:before-delete` / `created` / `updated` / `deleted`<br>SSE: `notes:changed`<br>挂接 `reader.*` / `preview.element-actions` / `version.participants` / `team.permissions` | `notes.store`<br>`version.participant.quick-notes` |
| `tectonic-compiler` | 编译与构建枢纽 | — | `compile:before` / `compile:after`<br>`compile:started` / `compile:done`<br>消费 `file:saved` · 挂接 `team.permissions` | `compiler.service` |
| `vector-studio` | 矢量插图工作台（Dogfood）<br>（`enhances: tectonic-compiler, synctex-bridge`） | `figures.templates`<br>`figures.toolbar-actions`<br>`figures.element-actions` | `figures:before-save` / `figures:before-export`<br>`figures:saved` / `exported` / `deleted`<br>SSE: `figures:changed`<br>消费 `compile:before` · 挂接 `preview.element-actions` / `team.permissions` | `figures.store` |
| `citation-guard` | 改写守卫与体检中心<br>（`enhances: tectonic-compiler, version-hub`） | — | `audit:run` / `audit:completed`<br>消费 `rewrite:after` / `compile:after` / `version:before-save` · 挂接 `team.permissions` | `citation.guard` |
| `synctex-bridge` | 源码↔PDF 语义定位桥<br>（`enhances: tectonic-compiler`） | `preview.element-actions` | `synctex:semantic-map`<br>`synctex:ready`<br>消费 `compile:done` | `synctex.bridge` |
| `theme-studio` | 主题引擎与调色盘（Dogfood） | `theme.presets` | `theme:before-apply`<br>`theme:changed`<br>消费 `plugin:activated` / `plugin:deactivated` · 挂接 `team.permissions` | `theme.controller` |
| `locale-zh-cn` | 简体中文语言包与排版工具<br>（`enhances: citation-guard`） | — | `locale:changed`<br>消费 `chat:before` / `audit:run` / `rewrite:after` · 挂接 `team.permissions` | `locale.controller` |
| `version-hub` | 免 Git 时光枢纽（Dogfood）<br>（`enhances: tectonic-compiler, quick-notes, literature-hub`） | `version.participants`<br>`version.snapshot-actions`<br>`version.compare-actions` | `version:before-save` / `version:after-save`<br>`version:saved` / `restored` / `item-recovered` · SSE: `version:changed` / `file:changed`<br>消费 `workspace:switched` / `file:saved` / `compile:done` / `rewrite:before` / `notes:before-delete` / `reader:annotation:before-delete` / `reader:annotation:before-update`<br>挂接 `notes.toolbar-actions` / `team.permissions` | `version.hub`<br>`version.participant.manuscript` |
| `translator` | 学术翻译工作台（Pi Harness 样板）<br>（`enhances: literature-hub, synctex-bridge`） | `translator.glossary-sources` | `translator:before-translate` / `translator:after-translate`<br>`translator:translated` / `translator:glossary-updated`<br>SSE: `translator:history` / `translator:config`<br>挂接 `reader.*` / `write.side-panels` / `preview.element-actions` / `team.permissions` | `translator.engine` |
| `remote-access` | 远程访问网关（对协作插件开放） | — | `remote:authorize`（**仅限制型 + `failFast: true`**，HTTP 与 WebSocket 升级都会经过）<br>`remote:session-opened` / `remote:session-revoked`<br>SSE: `remote-access:status` | `remote.access` |
| `team-hub` | 团队协作枢纽（Dogfood）<br>（`enhances: remote-access, literature-hub, quick-notes, tectonic-compiler, synctex-bridge, citation-guard, version-hub`） | `team.permissions`<br>`team.role-templates`<br>`team.panels`<br>`team.member-actions`<br>`team.thread-actions` | `team:authorize`（`failFast: true`） / `team:resolve-actor`（`failFast: true`）<br>`team:before-thread` / `team:before-activity`<br>`team:created` / `member-*` / `role-changed` / `thread-*` / `activity` / `denied`<br>SSE: `team:changed`<br>消费 `remote:authorize` / `file:saved` / `compile:done` / `audit:run` / `chat:before` / `reader:annotation:created` / `notes:created` / `remote:session-opened` | `team.access`<br>`team.threads`<br>`team.feed`<br>`version.participant.team-hub` |
| `magpie-providers` | **刻意保持极简叶子**：Level 1A Pi 供应商适配器（含最小 `i18n` 与 `GET /status`） | — | — | — |

> 注：`magpie-providers` 本质上是接在 Pi 原生 `registerProvider` 扩展点上的终端适配器，**该留插口的枢纽插件积极留口，该保持纯叶子的适配器刻意从简**，避免为了“链式”而引入无谓抽象。
>
> 移动端响应式布局由 Web 核心直接承担（移动端与桌面端共享完全一致的业务逻辑，仅 UI 随视口自适应）；核心同时对外开放 `mobile.nav` 插槽（`MobileNavItemContribution`），下游插件可通过 `api.contribute("mobile.nav", ...)` 向移动端底栏或「更多」菜单挂接快捷入口。

---

## 五、三层渐进扩展模型

### Level 0：纯上游 Pi 扩展（100% 子集）
将标准 `.ts` / `.js` Pi 扩展放入 `<workspace>/.pi/extensions/` 或 `<workspace>/.paperpi/extensions/`：

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "word_count",
    label: "Word Count",
    description: "Count words in a workspace .tex file.",
    parameters: Type.Object({ file: Type.String() }),
    async execute(_id, params, _sig, _upd, ctx) {
      return {
        content: [{ type: "text", text: `Checked ${params.file} in ${ctx.cwd}` }],
        details: {},
      };
    },
  });
}
```
它可以在 `pi` 终端 CLI 原生运行，同时自动出现在 PaperPi 的 Agent 会话与 **扩展 → 扩展插件** 列表中。

> 提示：通过 `ctx.callPiTool(name, args)` 调用 Level 0 工具时，内核优先返回工具结果中的 `details` 字段；仅当 `details === undefined` 时才尝试对 `content` 文本做 `JSON.parse`。

---

### 发现目录优先级、反覆盖保护与热重载

1. **扫描与发现顺序**（`PluginHost.scanPluginFiles`）：
   - `plugins/`（内置，`builtin: true`）
   - `~/.pi/agent/extensions`（全局用户 Pi 扩展）
   - `<workspace>/.pi/extensions`（工作区 Pi 扩展）
   - `<workspace>/.paperpi/extensions`（工作区扩展）
   - `<workspace>/.paperpi/plugins`（工作区 PaperPi 插件 / Sidecar）
   - 每个扫描目录下均支持单文件（`.ts` / `.js` / `.mts` / `.mjs`）或目录入口（`<dir>/index.ts` / `index.js`）；典型内置插件骨架为 `plugins/<id>/{index.ts, i18n.ts, ui/index.html}` 加 `tests/<id>.test.ts`。
2. **反覆盖保护（Anti-Shadowing）**：非内置目录中的插件不得使用与内置插件相同的 `manifest.id`（内核会保留内置插件并跳过冲突项）。
3. **热重载语义差异**：
   - `reloadPlugin(id)` 仅重跑内存中该插件及其 `requires` 下游的 `setup()`（或就地触发 `onSettingsChange`）；
   - 修改了磁盘 `.ts` 源码后，需通过扩展页重载按钮或 `POST /api/plugins/reload` 触发 `reloadAll()` 重新 `jiti.import` 模块。

---

### Level 1A：同文件零删除可视化升级（`export const paperpi`）
保留 `export default function (pi)` 完整不动，在同一文件末尾追加 `export const paperpi = definePaperPiSurface(...)`：

```ts
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { definePaperPiSurface } from "paperpi/sdk";

export default function (pi: ExtensionAPI) {
  // 原有 Pi 扩展逻辑完全保留，不影响 Pi CLI
}

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "my-block",
    name: "My LEGO Block",
    version: "0.1.0",
    description: "Adds a visual canvas tab + PaperPi hooks without breaking Pi CLI.",
  },
  block: {
    id: "my-block",
    label: "My Block",
    icon: "blocks",
    defaultPinned: true,
  },
  setup(api) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.pipe("rewrite:after", (payload) => {
      payload.badges.push({ pluginId: "my-block", status: "ok", label: "Checked" });
      return payload;
    });
    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "My LEGO Block": "我的乐高积木",
            "My Block": "我的模块",
            "Checked": "已检查",
          },
        },
      },
    });
  },
});
```

---

### Level 1B：零侵入 Sidecar 升级（`enhances`）
想给第三方 Pi 扩展（如 `thirdparty-ext`）加上独立画布、路由、扩展槽贡献或语言翻译，但**不想改动原扩展任何一行代码**？在 `<workspace>/.paperpi/plugins/<name>-ui/index.ts` 创建 Sidecar（也可在界面点击 **`+ 升级可视化界面`** 一键生成）：

```ts
import path from "node:path";
import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "thirdparty-ui",
    name: "Third-Party UI",
    version: "0.1.0",
    description: "Visual surface",
  },
  enhances: "thirdparty-ext",
  block: { id: "thirdparty-ui", label: "My Tool", defaultPinned: true },
  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.registerRoute("POST", "/run", async (req) =>
      ctx.callPiTool("some_tool", req.body as Record<string, unknown>),
    );
  },
});
```

---

## 六、声明式 UI 积木插槽与生命周期

在 `setup(api, ctx)` 中调用 `api.registerUI(...)` 或 `api.contribute(...)` 即可按需挂接以下积木插槽：

- **`statusPills`**：顶栏右侧状态指示灯（目前仅保留编译器状态 `Tectonic` 与 `Pi` 就绪状态）。**⚠️ 新插件默认不要使用**，详见上文「顶栏克制原则」。支持 `actionRoute`、`clientAction` 与 `api.updateStatusPill(id, patch)`，仅限确有必要的全局、高频、需随时可见的状态。
- **开放阅读器插槽（由 `literature-hub` 开放并 Dogfood）**：
  - `reader.selection-actions`：PDF 区域框选后的浮动动作按钮（支持 `kind: "ask-pi"`、带可选快速输入浮层的 `kind: "route"`，以及打开右侧扩展面板的 `kind: "panel"`）。
  - `reader.annotation-actions`：已保存高亮条目的快捷动作按钮（同时出现在 PDF 高亮悬浮条与左侧高亮列表旁）。
  - `reader.side-panels` / `write.side-panels`：分别由阅读器（`literature-hub`）与写稿工作台宿主开放的右侧栏扩展插槽，与 Pi 并列挂载轻量面板标签页。
- **开放写稿预览插槽（由 `synctex-bridge` 开放并 Dogfood）**：
  - `preview.element-actions`：写作工作台右侧 PDF 预览中右键语义元素弹出的轻量积木上下文菜单（支持 `kind: "ask-pi"` / `"inline-rewrite"` / `"select-source"` / `"copy-latex"` / `"open-block"` / `"route"`，并按 `elementKinds` 过滤；内置由 `vector-studio` 贡献 `send-to-figure-studio`、`quick-notes` 贡献 `save-element-quick-note`，第三方表格/数据工作台插件亦可按相同契约零侵入接入）。
- **开放缩放接管插槽（主壳全局禁用浏览器缩放后的统一扩展点）**：
  - `ui.zoom-takeovers`：主壳已全局禁用浏览器级页面缩放（滚轮/触控板捏合、双指触摸捏合、Safari Gesture、`Cmd/Ctrl +/-/0`），并将缩放意图路由给上下文接管器（例如阅读器自动映射为 PDF 缩放，写稿预览与插图预览自动映射为对应画布缩放）。插件可通过 `api.contribute("ui.zoom-takeovers", { id, priority, data: ZoomTakeoverContribution })` 按模式或选择器声明接管规则（支持 `"pdf"` / `"surface"` / `"css-scale"` / `"event"` / `"block"`），亦可在 iframe 视图内引入 `/api/surface-zoom.js` 并调用 `window.PaperPiZoom.registerHandler(...)`（如 `vector-studio` 画布缩放）。
- **`editorActions`**：编辑器动作扩展声明。
- **`workspaceBlocks` / `surface.block`**：配合 `api.registerView({ dir })` 将静态前端目录挂载到 `/api/p/<pluginId>/ui/*`，并在顶栏提供可固定（Pin）的模块标签。
- **`settingsSchema`**：声明插件设置项（支持 `radio-cards`、`boolean`、`select`、`string` 与 `testAction`），由宿主自动在 **扩展** 页面渲染并持久化至 `.paperpi/config.json`。
- **生命周期清理**：使用 `api.on(...)` / `api.pipe(...)` / `api.contribute(...)` / `api.provideService(...)` 返回的取消函数或注册 `api.onDispose(fn)` 清理定时器与后台资源，保证停用与热重载干净无泄漏。

---

## 七、多语言积木指南（4 种典型场景）

PaperPi 将“**当前激活哪个主语言**（`localePacks`）”与“**某个插件贡献某语种词条**（`i18n` 片段）”完全解耦，由内核的 `composeLocalePack(...)` 自动合并为 `ui.resolvedLocale`：

- **合并优先级（后者覆盖前者）**：`主语言包 (0) < 内置插件 (10) < 用户插件 (20) < Sidecar 升级包 (30)`。
- **正则匹配顺序**：`patternOverrides` 按优先级从高到低依次匹配（先命中即返回）。
- **休眠规则**：当没有激活主语言包（例如切回 `EN` 或停用 `locale-zh-cn`）时，`resolvedLocale` 为 `null`，所有插件的 `i18n` 片段自动休眠，不会把界面拉回中文。

### 场景 1：新插件自带多语言（推荐）
直接在插件自己的 `setup(api)` 中挂接 `i18n` 片段，删掉插件时翻译随之带走，零残留：

```ts
api.registerUI({
  i18n: {
    "zh-CN": {
      textOverrides: {
        "Word Count": "字数统计",
      },
      patternOverrides: [
        { pattern: "^(\\d+) words$", replace: "$1 个词" },
      ],
    },
  },
});
```

### 场景 2：零侵入汉化第三方英文插件（10 行 Sidecar 补丁）
第三方插件 `foo` 只有英文文案？在 `.paperpi/plugins/foo-zh-cn.ts` 放一个极简 Sidecar，**不改 `foo`、也不改 `locale-zh-cn`**：

```ts
import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "foo-zh-cn",
    name: "Foo 简体中文补丁",
    version: "0.1.0",
    description: "为第三方插件 foo 提供简体中文界面词条。",
  },
  enhances: "foo",
  setup(api) {
    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "Run Foo": "运行 Foo",
          },
          patternOverrides: [
            { pattern: "^Processed (\\d+) files$", replace: "已处理 $1 个文件" },
          ],
        },
      },
    });
  },
});
```

### 场景 3：iframe 视图一行接入多语言、主题、缩放接管与 SSE 事件（`/api/surface-i18n.js` + `/api/surface-theme.js` + `/api/surface-zoom.js` + `/api/surface-events.js`）
通过 `api.registerView` 挂载的 HTML 视图，只需在 `<head>` 引入内核提供的三个基础脚本（需要实时监听服务端 SSE 事件时再按需引入 `/api/surface-events.js`），即可同步语言、明暗主题，禁用浏览器级页面缩放并复用宿主单路 SSE（`window.PaperPiEvents.subscribe(fn)`）：

```html
<!doctype html>
<html lang="en" data-i18n-title="My Plugin Surface">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no" />
  <script src="/api/surface-i18n.js"></script>
  <script src="/api/surface-theme.js"></script>
  <script src="/api/surface-zoom.js"></script>
</head>
<body>
  <button data-i18n="Run Tool" data-i18n-title="Click to run">Run Tool</button>
  <input data-i18n-placeholder="Enter query…" placeholder="Enter query…" />
  <div id="status"></div>
  <script>
    const tx = (s) => (window.PaperPiI18n ? window.PaperPiI18n.tx(s) : s);
    let lastStatus = "Ready";
    function renderStatus() {
      document.getElementById("status").textContent = tx(lastStatus);
    }
    window.PaperPiI18n?.onChange(renderStatus);
    window.PaperPiI18n?.ready();
    renderStatus();
  </script>
</body>
</html>
```

### 场景 4：新增独立主语言包（如日文、繁体中文）
主语言包负责提供核心壳子词典 `messages`（键集合对应 `web/src/i18n/en.ts` 的 `EN_MESSAGES`）并控制激活开关：
- 注册初始语言包：`api.registerUI({ localePacks: [{ locale: "ja-JP", label: "日本語", messages, mergePluginFragments: true }] })`。
- 运行时热切换或停用：`api.updateLocalePacks(nextPacks)`（传 `[]` 即可恢复原始英文）。

---

## 八、事件总线、管道钩子与 `postMessage` 桥接

### 事件与管道（`api.on` / `api.pipe` / `ctx.runPipe`）
- **内核事件（只读订阅）**：`file:saved`、`file:changed`、`workspace:switched`、`compile:started`、`compile:done`、`plugin:activated`、`plugin:deactivated`（插件亦可自由广播 `${string}:${string}` 自定义事件，如 `reader:annotation:created`、`notes:created`）。
- **内置管道钩子**：
  - `chat:before`：向 `payload.systemAddons` 追加提示词（如 `locale-zh-cn` 在激活时注入简体中文沟通指引）。
  - `rewrite:before`：向行内改写追加系统规则。**注意：不要在 `rewrite:before` 中强制更改稿件输出语种**，中文界面用户经常在撰写英文论文。
  - `rewrite:after`：校验改写结果并追加 `payload.badges` 徽章（如 `citation-guard`、中文标点提醒 `locale-zh-cn`）。
- **插件开放的生态管道与事件**：
  - **构建与诊断链**：`compile:before`、`compile:after`、`synctex:semantic-map`（事件 `synctex:ready`）、`audit:run`（事件 `audit:completed`）。
  - **插图创作链**：`figures:before-save`、`figures:before-export`（事件 `figures:saved`、`figures:exported`、`figures:deleted`）。
  - **阅读与笔记链**：`reader:annotation:before-create`（事件 `reader:annotation:created` / `deleted`）、`notes:before-save`（事件 `notes:created` / `updated` / `deleted`）。
  - **翻译与跨模型工作流链**：`translator:before-translate`、`translator:after-translate`（事件 `translator:translated`、`translator:glossary-updated`）。
  - **版本管理与跨插件归档链**：`version:before-save` / `version:after-save`（事件 `version:saved` / `restored` / `item-recovered`），并通过 `version.participants`、`version.snapshot-actions`、`version.compare-actions` 插槽与 `version.hub` 服务支持任意第三方数据域参与快照归档、差异摘要与单条找回。
  - **外观与本地化**：`theme:before-apply`（事件 `theme:changed`）、`locale:changed`。
  - **远程网关与团队协作链**：`remote:authorize`（仅限制，追加 `payload.denials`）、`remote:session-opened` / `remote:session-revoked`；`team:authorize`、`team:resolve-actor`、`team:before-thread`、`team:before-activity`（事件 `team:thread-created` / `thread-replied` / `thread-status` / `member-*` / `role-changed` / `denied` / `activity`）。
  - 任意 `${string}:${string}` 钩子名都可通过 `ctx.runPipe(hook, payload)` 发起，并由其他插件通过 `api.pipe(hook, handler)` 串联变换。

### Level 2：iframe `postMessage` 桥接协议
通过 `api.registerView` 挂载的页面（包括工作台模块与阅读器扩展侧栏 `reader.side-panels`）可与宿主壳双向通信；宿主在 `PluginSurfaceFrame` 与 `SidePanelIframe` 入口均会同时校验 `e.origin === window.location.origin` 与 `e.source === iframe.contentWindow`：
- **子页面 → 宿主**：
  - `{ type: "paperpi:insert-tex", file: "sections/03-method.tex", snippet: "...", navigateToWrite: true }`（宿主限制仅允许写入工作区内的稿件/文本后缀文件，如 `.tex/.bib/.md` 等，拒绝 `.paperpi/`、`.pi/` 与路径穿越）
  - `{ type: "paperpi:replace-tex", file, startLine, endLine, expectedSnippet?, newSnippet, elementKind?, fingerprint?, navigateToWrite? }` — 从积木工作台按语义区间原位回写替换原 `.tex` 源码（经 `relocateSemanticRange` 防偏移校正，同样受稿件白名单路径约束）并可跳转选中
  - `{ type: "paperpi:navigate", mode: "read", paperId: "..." }`
  - `{ type: "paperpi:jump-page", paperId?: "...", page: 3 }` — 在阅读器内跳转到指定文献与页码
  - `{ type: "paperpi:refresh" }`
  - `{ type: "paperpi:open-models" }`
  - `{ type: "paperpi:theme-preview", theme }` / `{ type: "paperpi:theme-preview-clear" }` — 主题预览临时覆盖与清除
  - `{ type: "paperpi:zoom-intent", intent }` — iframe 内未消费的缩放意图向上透传给宿主缩放接管器（由 `/api/surface-zoom.js` 自动发出）
  - `{ type: "paperpi:events-ready" }` — 通知宿主转发 SSE 事件（由 `/api/surface-events.js` 自动发出，宿主回发 `paperpi:events-ack` 与 `paperpi:sse-event`）
  - `{ type: "paperpi:locale-ready" }` / `{ type: "paperpi:theme-ready" }` / `{ type: "paperpi:reader-context-ready" }` / `{ type: "paperpi:handoff-ready" }`
- **宿主 → 子页面**：
  - `{ type: "paperpi:locale", locale, messages, textOverrides, patternOverrides }`
  - `{ type: "paperpi:theme", theme }`
  - `{ type: "paperpi:events-ack" }` / `{ type: "paperpi:sse-event", event }` — 宿主单路 SSE 复用推送（由 `/api/surface-events.js` 自动订阅并派发给 `window.PaperPiEvents.subscribe`）
  - `{ type: "paperpi:zoom-command", intent }` — 宿主将键盘或槽位缩放指令下发给当前激活的积木 iframe（由 `/api/surface-zoom.js` 路由至 `window.PaperPiZoom.registerHandler`）
  - `{ type: "paperpi:reader-context", paper }` — 当前阅读器正在阅读的论文上下文
  - `{ type: "paperpi:reader-selection", selection }` — 由 `kind: "panel"` 的阅读器选区或批注动作触发传入的选区上下文
  - `{ type: "paperpi:handoff", payload }` — 由写作预览上下文菜单 `kind: "open-block"` 触发传入的元素上下文（`file`、`page`、`element`、`latexSource`、`snapshotDataUrl`、`resolvedSvgPath`、`actionId`）

---

## 九、安全与信任模型、调试与路由契约

### 1. 安全与信任模型
- **进程内执行（无 VM 沙箱）**：插件与 PaperPi 内核运行在同一个 Node.js 进程中，拥有与当前桌面用户相同的本地文件与网络访问权限；`scripts/check-plugins.mjs` 与 `team.permissions` 分别是**架构治理门禁**与**远程协作访客权限边界**，而非不可信代码沙箱。仅在信任的工作区中启用第三方 `.paperpi/plugins` 或 `.pi/extensions`。
- **同源 iframe 视图与 XSS 防护**：`registerView` 挂载的 HTML 视图当前为同源受信任表面（无 `sandbox` 属性限制，以便使用 `fetch` 与脚本桥接），插件前端渲染用户/AI/外部文本时必须使用 `textContent` 或做严格转义，严禁直接拼接到 `innerHTML`。
- **多语言 `patternOverrides` 防 ReDoS**：`composeLocalePack` 与前端加载时会过滤超过 200 字符、含反向引用或嵌套/连续量词的危险正则。

### 2. 调试与可观测性
- **`GET /api/plugins`**：查看所有已发现与已激活插件的拓扑状态、暴露的 `tools` / `routes` / `hooks` / `provides` / `slotsDefined` / `slotsContributed`，以及导致未激活的 **`waitingOn`** 列表和 **`error`**（加载或 `requires` 环报错）。
- **`GET /api/slots` 与 `GET /api/slots/:slotId`**：查看全部已定义插槽及实时排序后的贡献项。
- **静态治理检查**：提交前可随时运行 `npm run check:plugins` 或 `npm run check:plugins:strict` 排查导入边界、只读写盘与孤立扩展点。

### 3. `registerRoute` 契约与运行环境差异
- **请求体与返回值**：`kernel/server.ts` 仅在非 `GET/HEAD` 且 `Content-Type` 包含 `application/json` 时自动解析 `req.body`；上传二进制或 `multipart/form-data` 请直接读取 `req.rawRequest`。路由处理器可返回原生 `Response`、`{ status, headers, body }`（`PluginRouteResponse`）或普通 JSON 对象（未捕获异常统一返回 `500 { error }`）。
- **路径安全**：插件内部拼接工作区文件路径请统一使用 `ctx.resolveWorkspacePath(rel)`（内置工作区越界检查）。
- **Tauri 桌面端与远程访问差异**：Tauri 桌面端（本地 `127.0.0.1`）与网页端共享同一 Node 运行时与插件体系；而在远程访问模式（`remote-access`）下，受 `isHostProtectedRoute` 与 `team.permissions` 保护，工作区切换、插件启停及未授权写路由会被网关拦截。

---

## 十、提交前验收清单

1. **零耦合检查**：确认插件目录下所有 `.ts` / `.js` 文件没有引入 `../../kernel/` 或 `../<other-plugin>/`。
2. **只读无污染检查**：确认插件初始化与只读查询接口不会在未写入时创建 `.paperpi/` 目录或文件。
3. **类型检查**：运行 `npm run typecheck`，确保服务端与前端零报错。
4. **测试验证**：运行 `npm test`（含 `tests/plugin-host.test.ts` 的架构边界检查、`tests/plugin-chain.test.ts` 的链式集成检查与 `tests/locale-zh-cn.test.ts` 的多语言检查）并为你新增的插件补充单元测试。
5. **生产构建**：如修改了 `web/` 前端代码，运行 `npm run build` 确认 Vite 构建无误。
6. **权限边界**（若你的插件暴露写操作路由）：在 `team.permissions` 里声明对应权限与路由（仅限 `/api/p/<自身 pluginId>/` 路径）；未声明时会按 `plugin:<id>:write` 自动保护，团队角色里只有 `editor` / `owner` 默认拥有。
7. **自动提交门禁（Pre-commit Hook）**：仓库已配置 `.githooks/pre-commit`（通过 `npm install` 的 `prepare` 或手动运行 `npm run hooks:install` 自动激活），每次 `git commit` 会依次对暂存区触发 `node scripts/check-styles.mjs --staged` 与 `node scripts/check-plugins.mjs --staged`；提交前也可手动运行 `npm run check:styles` 与 `npm run check:plugins`（或 `npm run check:plugins:strict` 将全部架构建议升级为严格校验）。
