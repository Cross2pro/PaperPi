import type { LocaleFragment } from "../../sdk/index.ts";

export const VECTOR_STUDIO_ZH_CN: LocaleFragment = {
  textOverrides: {
    "Send to Figure Studio": "发送到插图工作台",
    "Open Figure Studio with this figure's SVG (or reference PNG snapshot) linked for round-trip LaTeX update":
      "在插图工作台打开此图表的 SVG（或参考快照），支持改后原位更新源码",
    "Linked to manuscript": "已关联手稿",
    "Reference Snapshot": "论文参考快照",
    "Create Editable SVG": "创建可编辑 SVG",
    Unlink: "取消关联",
    "Update in Manuscript → Write": "原位更新源码 → 写作台",
    "No linked SVG found for this figure — reference snapshot loaded":
      "未找到对应 SVG 源文件，已加载论文参考快照",
    "Vector Figure Studio": "矢量插图工坊",
    "Edit & export vector figures": "编辑与导出矢量插图",
    "Interactive pure-vector SVG academic figure canvas with element-level AI editing and lossless PDF export for LaTeX.":
      "支持元素级 AI 编辑与无损矢量 PDF 导出的学术 SVG 插图画布。",
    "List workspace vector SVG figures": "列出当前工作区的矢量 SVG 插图",
    "Figures": "插图",
    "Design publication SVG figures, AI-edit nodes, export vector PDF":
      "绘制科研矢量 SVG 插图、AI 局部修改节点并导出无损 PDF",
    "PaperPi · Vector Figure Studio": "PaperPi · 矢量插图工坊",
    "Figures (figures/)": "插图列表 (figures/)",
    "+ New": "+ 新建",
    "Create SVG": "创建 SVG",
    "Semantic Layers": "语义图层",
    "· Unsaved": "· 未保存",
    "Canvas": "画布",
    "SVG Code": "SVG 源码",
    "Undo": "撤销",
    "Redo": "重做",
    "Save SVG": "保存 SVG",
    "Export Vector PDF": "导出矢量 PDF",
    "Insert \\includegraphics → Write": "插入 \\includegraphics → 写作",
    "Fill:": "填充：",
    "Stroke:": "描边：",
    "Edit node label text…": "编辑节点文本…",
    "Delete Node": "删除节点",
    "Deselect (Esc)": "取消选中 (Esc)",
    "Whole Figure": "整张插图",
    "Describe vector edit (e.g. 'Make this node wider and add a Softmax label' or 'Align boxes evenly')…":
      "描述矢量修改指令（如“加宽该模块并添加 Softmax 标签”或“均匀对齐所有方框”）…",
    "AI Edit": "AI 修改",
    "Editing…": "生成中…",
    "Revert AI": "撤销 AI 修改",
    "Academic Palette": "学术配色",
    "Align & Tidy": "对齐规整",
    "Add Legend": "添加图例",
    "Pure-vector SVG · Click node to select & drag":
      "纯矢量 SVG · 点击节点即可选中并拖拽",
    "Vector PDF exported": "已导出矢量 PDF",
    "Running Pi AI vector edit…": "正在调用 Pi AI 修改矢量图…",
    "No API key configured — open Extensions → Models to configure.":
      "尚未配置 API 密钥 — 请前往 扩展 → 模型 进行配置。",
    "Reverted last AI edit.": "已撤回上次 AI 修改。",
    "Architecture Diagram": "系统架构图",
    "Multi-stage neural architecture with semantic blocks & routing arrows":
      "包含语义模块与路由箭头的多阶段神经网络架构图",
    "Research Pipeline": "研究流程图",
    "Clean 4-step horizontal pipeline with skip connection":
      "带残差跳跃连接的清晰四步横向流程图",
    "Benchmark Bar Chart": "基线对比柱状图",
    "Clean vector bar chart comparing throughput & accuracy":
      "对比吞吐量与准确率的简洁矢量柱状图",
  },
  patternOverrides: [
    {
      pattern: "^Loaded linked figure: (.+) ← (.+) \\(L(\\d+)-(\\d+)\\)$",
      replace: "已加载关联插图：$1 ← $2（第 $3–$4 行）",
    },
    {
      pattern: "^Updated (.+) \\(L(\\d+)-(\\d+)\\) with (.+)$",
      replace: "已原位更新 $1（第 $2–$3 行）为 $4",
    },
    { pattern: "^Whole: (.+)$", replace: "整图：$1" },
    { pattern: "^Node: (#.+)$", replace: "节点：$1" },
    {
      pattern: "^Loaded (.+) · PDF ready at (.+)$",
      replace: "已加载 $1 · 矢量 PDF 位于 $2",
    },
    { pattern: "^Loaded (.+)$", replace: "已加载 $1" },
    { pattern: "^Saved (.+)$", replace: "已保存 $1" },
    {
      pattern: "^Exported pure-vector PDF \\((.+), (\\d+) bytes\\)$",
      replace: "已导出纯矢量 PDF（$1，$2 字节）",
    },
    {
      pattern: "^AI updated node (#.+)\\. Review & Save or Revert\\.$",
      replace: "AI 已更新节点 $1，请预览后保存或撤销。",
    },
    {
      pattern: "^AI updated (.+)\\. Review & Save or Revert\\.$",
      replace: "AI 已更新 $1，请预览后保存或撤销。",
    },
  ],
};
