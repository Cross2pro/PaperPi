import type { LocaleFragment } from "../../sdk/index.ts";

export const QUICK_NOTES_ZH_CN: LocaleFragment = {
  textOverrides: {
    "Save quick note": "记一条快笔记",
    "Add a quick note (optional)...": "写下对这个元素的批注（可选）...",
    "Capture this PDF element snapshot and source location into Quick Notes":
      "将此 PDF 元素截图与源码定位保存到快笔记",
    "Quick Notes": "随心笔记",
    "Standalone & PDF-linked quick notes with captured screenshots":
      "包含框选截图的独立与文献关联随心笔记",
    "Notes": "笔记",
    "Standalone & PDF-linked quick notes with open extension slots":
      "数据独立、可挂接阅读器并向外开放插槽的随心笔记积木",
    "Independent quick notes that hook into Literature Hub reader slots and expose open card/toolbar slots, pipes, and services for downstream plugins.":
      "数据独立落盘的随心笔记插件：可无缝挂接阅读器选区与侧栏，并向上下文生态开放卡片插槽、保存管道与存储服务。",
    "Quick Note": "随心笔记",
    "Jot a quick note for this selection…": "针对此选区记一条随心笔记…",
    "Save this PDF region as an independent Quick Note":
      "将此 PDF 选区保存为独立的随心笔记",
    "+ Note": "+ 笔记",
    "Copy highlight into Quick Notes": "将此高亮转存为随心笔记",
    "Quick notes linked to the current paper": "查看与记录关联当前论文的随心笔记",
    "PaperPi · Quick Notes": "PaperPi · 随心笔记",
    "Create a quick note or list recent workspace notes":
      "创建一条随心笔记或列出工作区最近笔记",
    "Filter": "筛选视图",
    "All Notes": "全部笔记",
    "Paper-Linked": "关联文献",
    "Standalone": "独立随笔",
    "This Paper": "当前论文",
    "Tags": "标签",
    "No tags yet": "暂无标签",
    "Reader Linked": "已联动阅读器",
    "Standalone Mode": "独立运行模式",
    "Search notes…": "搜索笔记或标签…",
    "Jot down an insight, idea, or equation note… (supports #tags)":
      "随时记下灵感、批注或公式笔记…（支持 #标签）",
    "Tags (comma-separated, optional)": "标签（逗号分隔，可选）",
    "Save Note": "保存笔记",
    "Saving…": "保存中…",
    "No notes yet. Jot one above or capture from the PDF reader.":
      "暂无笔记。可在上方随手记录，或在 PDF 阅读器中框选后直接保存。",
    "Open in Read": "在阅读器中打开",
    "Jump to Page": "跳至该页",
    "Edit": "编辑",
    "Save": "保存",
    "Cancel": "取消",
    "Delete": "删除",
    "Copy": "复制",
    "Copied": "已复制",
    "Selected region": "选区截图",
  },
  patternOverrides: [
    { pattern: "^(\\d+) notes?$", replace: "$1 条笔记" },
    { pattern: "^p\\.(\\d+)$", replace: "第 $1 页" },
    { pattern: "^Linked to: (.+)$", replace: "关联文献：$1" },
  ],
};
