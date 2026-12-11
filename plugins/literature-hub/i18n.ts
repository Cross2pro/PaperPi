import type { LocaleFragment } from "../../sdk/index.ts";

export const LITERATURE_HUB_ZH_CN: LocaleFragment = {
  textOverrides: {
    "Literature Hub": "文献中心",
    "Multi-source academic search (arXiv / Semantic Scholar / Crossref), structured library notes, BibTeX sync & PDF reader bridge.":
      "多源学术检索（arXiv / Semantic Scholar / Crossref）、结构化文献笔记、BibTeX 同步与阅读器联动。",
    "Search literature or list workspace library papers":
      "检索在线文献或列出当前工作区文献库",
    "Literature": "文献库",
    "Comments & Annotations": "评论与批注",
    "PDF highlights, comments, replies, and resolved states":
      "PDF 高亮、评论、回复与已解决状态",
    "Search online papers, manage reading notes & tags, sync BibTeX":
      "在线检索论文、管理阅读笔记与标签并同步 BibTeX",
    "Ask Pi": "询问 Pi",
    "Explain Math": "推导公式",
    "Extract LaTeX": "提取 LaTeX",
    "Cite in Draft": "引用到正文",
    "PaperPi · Literature Hub": "PaperPi · 文献中心",
    "Quick Import": "快速导入",
    "arXiv ID (e.g. 2307.08691)": "arXiv 编号（如 2307.08691）",
    "+ arXiv": "+ 导入 arXiv",
    "Upload": "上传 PDF",
    "Upload PDF": "上传本地 PDF",
    "Reading Status": "阅读状态",
    "Tags": "标签筛选",
    "Search online papers (e.g. sparse attention routing) or filter local library…":
      "在线检索论文（如 sparse attention routing）或筛选本地文献库…",
    "Search Source": "检索数据源",
    "Auto (S2 + arXiv)": "自动（S2 + arXiv）",
    "Crossref (DOI)": "Crossref（DOI）",
    "Search Online": "在线检索",
    "Searching…": "检索中…",
    "Clear Results": "清空结果",
    "Online Search Results": "在线检索结果",
    "Synced with references.bib": "已与 references.bib 同步",
    "All Papers": "全部文献",
    "Unread": "未读",
    "Reading": "在读",
    "Cited in Draft": "已引用",
    "Key Baselines": "核心基线",
    "No tags yet": "暂无标签",
    "Save + PDF + Cite": "保存 + PDF + 引用",
    "Save BibTeX": "仅保存 BibTeX",
    "No matching papers. Search online above or import an arXiv ID.":
      "暂无匹配文献。可在上方在线检索或导入 arXiv 编号。",
    "PDF Ready": "PDF 就绪",
    "Cited": "已引用",
    "Baseline": "基线",
    "+ tag (Enter)": "+ 标签 (回车)",
    "Click to remove tag": "点击移除标签",
    "Add structured takeaways, gaps, or baseline notes…":
      "记录核心结论、局限性或基线对比笔记…",
    "Insert \\cite → Related Work": "插入 \\cite → 相关工作",
    "Open in Read →": "在阅读模式打开 →",
    "Remove": "移除",
    "Copied!": "已复制！",
  },
  patternOverrides: [
    {
      pattern: "^Online Search Results \\((\\d+)\\)$",
      replace: "在线检索结果 ($1)",
    },
    {
      pattern: "^Workspace Library \\((\\d+)\\)$",
      replace: "工作区文献库 ($1)",
    },
    { pattern: "^(\\d+) cites$", replace: "$1 次引用" },
    { pattern: "^Copy (\\\\cite\\{.+\\})$", replace: "复制 $1" },
    { pattern: '^Importing "(.+)"…$', replace: '正在导入“$1”…' },
    {
      pattern: "^Saved (.+) to library \\(PDF downloaded\\)\\.$",
      replace: "已保存 $1 至文献库（已下载 PDF）。",
    },
    {
      pattern: "^Saved (.+) to library\\.$",
      replace: "已保存 $1 至文献库。",
    },
    { pattern: "^Fetching arXiv:(.+)…$", replace: "正在获取 arXiv:$1…" },
    {
      pattern: "^Imported (.+) \\((\\\\cite\\{.+\\})\\)\\.$",
      replace: "已导入 $1（$2）。",
    },
    { pattern: "^Uploaded (.+)\\.$", replace: "已上传 $1。" },
  ],
};
