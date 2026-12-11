import type { LocaleFragment } from "../../sdk/index.ts";

export const TEAM_HUB_ZH_CN: LocaleFragment = {
  textOverrides: {
    // Shell / manifest
    "Team Hub": "团队协作",
    "Team": "团队",
    "PaperPi · Team": "PaperPi · 团队协作",
    "Team collaboration across writing, reading, Q&A and remote access — with roles & permissions and open slots, pipes and services for other plugins.":
      "串联写作、阅读、提问与远程访问的团队协作插件：内置角色与权限，并向其他插件开放插槽、管道与服务。",
    "Members, roles, review threads, questions & activity": "成员、角色、评审讨论、提问与动态",

    // Contributed actions (reader / preview / notes)
    "Team comment": "团队批注",
    "Ask team": "向团队提问",
    "Ask your team about this…": "就此内容向团队提问…",
    "Leave a comment for your team…": "给团队留一条批注…",
    "Post this region as a question for your teammates": "将此区域作为问题发给队友",
    "Open a review thread on this region": "针对此区域发起评审讨论",
    "→ Team": "→ 团队",
    "Share this highlight as a team review thread": "将此高亮分享为团队评审讨论",
    "Team threads for the current paper": "当前论文的团队讨论",
    "Share to team": "分享给团队",
    "Open a team thread from this note": "基于此笔记发起团队讨论",

    // Header chips
    "Permissions enforced": "权限已强制",
    "Not enforced": "未强制",
    "Remote plugin off": "远程插件未启用",
    "Remote online": "远程在线",
    "Remote stopped": "远程未开启",

    // Tabs
    "Threads": "讨论",
    "Members": "成员",
    "Roles & permissions": "角色与权限",
    "Activity": "动态",

    // Onboarding
    "Team name": "团队名称",
    "Create a team for this workspace": "为此工作区创建团队",
    "Members collaborate through remote access with roles. Nothing is written to the workspace until you create the team.":
      "成员通过远程访问并按角色协作。创建团队之前不会向工作区写入任何文件。",
    "Enforce roles on remote visitors (non-team visitors become Viewers)":
      "对远程访客强制执行角色权限（非团队访客降为只读）",
    "Create team": "创建团队",
    "Only the host can create the team.": "只有主机端可以创建团队。",
    "Team created": "团队已创建",

    // Threads
    "Question": "提问",
    "Review": "评审",
    "Review comment": "评审批注",
    "open": "待处理",
    "answered": "已回答",
    "resolved": "已解决",
    "Open": "待处理",
    "Answered": "已回答",
    "Resolved": "已解决",
    "Any status": "全部状态",
    "All": "全部",
    "Questions": "提问",
    "Reviews": "评审",
    "Quick note": "随心笔记",
    "General": "通用",
    "Open in reader": "在阅读器中打开",
    "Unassigned": "未指派",
    "Assigned": "已指派",
    "AI draft": "AI 草稿",
    "Write a reply…": "写下回复…",
    "Reply": "回复",
    "Ask Pi for a draft": "让 Pi 起草回复",
    "Draft added": "草稿已添加",
    "Reopen": "重新打开",
    "Resolve": "标记解决",
    "Delete": "删除",
    "Delete this thread?": "删除此讨论？",
    "Ask the team or leave a review comment…": "向团队提问，或留下评审批注…",
    "file.tex (optional)": "file.tex（可选）",
    "line": "行号",
    "Post": "发布",
    "Posted": "已发布",
    "No threads yet. Ask a question or comment on a paragraph, PDF region or highlight.":
      "还没有讨论。可以针对段落、PDF 区域或高亮提问或批注。",

    // Members
    "Add member": "添加成员",
    "Member name": "成员名称",
    "Add": "添加",
    "Member added": "成员已添加",
    "Role updated": "角色已更新",
    "Disabled": "已停用",
    "Online": "在线",
    "Last seen": "最近在线",
    "Invite / re-invite": "邀请 / 重新邀请",
    "Enable": "启用",
    "Disable": "停用",
    "Remove": "移除",
    "Remove this member and revoke access?": "移除该成员并撤销其访问权限？",
    "Invite ready for": "邀请码已生成：",
    "Dismiss": "关闭",
    "Copy code": "复制邀请码",
    "Copy link": "复制链接",
    "Start Remote access to get a shareable link.": "先开启远程访问即可获得可分享的链接。",
    "Single-use code. Re-invite to add another device or after the session expires.":
      "邀请码仅可使用一次。更换设备或会话过期后请重新邀请。",
    "No members yet. Add a collaborator, then invite them through Remote access.":
      "还没有成员。先添加协作者，再通过远程访问邀请他们。",

    // Roles
    "Permission": "权限",
    "Team settings": "团队设置",
    "host only": "仅主机端",
    "Enforce roles on remote visitors": "对远程访客强制执行角色权限",
    "Visitors without a team invite get:": "未持团队邀请的访客获得：",
    "No access": "无权限",
    "Shared writing guidelines (added to every Pi chat)…": "共享写作规范（会附加到每次 Pi 对话）…",
    "Save": "保存",
    "Saved": "已保存",
    "New custom role": "新建自定义角色",
    "Role name": "角色名称",
    "Extra grants, comma-separated (e.g. plugin:vector-studio:*)":
      "额外授权，逗号分隔（如 plugin:vector-studio:*）",
    "Create role": "创建角色",
    "Role created": "角色已创建",
    "Role deleted": "角色已删除",
    "Custom roles": "自定义角色",

    // Activity / panels
    "No activity yet.": "暂无动态。",
    "Panel not available.": "面板不可用。",

    // Built-in roles
    "Owner": "所有者",
    "Editor": "编辑者",
    "Reviewer": "评审者",
    "Viewer": "只读成员",
    "Full access, including team and host administration.": "完全访问，包括团队与主机管理。",
    "Edit manuscript, compile, annotate, ask Pi and collaborate.":
      "可编辑稿件、编译、批注、向 Pi 提问并协作。",
    "Read, annotate, comment and ask questions — cannot change the manuscript.":
      "可阅读、批注、评论与提问，不能修改稿件。",
    "Read-only access.": "只读访问。",

    // Permission groups / labels
    "Read": "阅读",
    "Write": "写作",
    "Ask": "提问",
    "Notes": "笔记",
    "Advanced": "高级",
    "View workspace": "查看工作区",
    "Annotate papers": "批注文献",
    "Edit manuscript files": "编辑稿件文件",
    "Compile": "编译",
    "Inline rewrite with Pi": "Pi 行内改写",
    "Chat with Pi": "与 Pi 对话",
    "Write quick notes": "写随心笔记",
    "Run Pi tools & commands": "运行 Pi 工具与命令",
    "Comment & ask": "评论与提问",
    "Resolve & assign threads": "解决与指派讨论",
    "Manage members & roles": "管理成员与角色",
    "Host administration": "主机管理",
    "Open files, PDFs, papers and notes read-only.": "只读打开文件、PDF、文献与笔记。",
    "Create highlights and annotations in the reader.": "在阅读器中创建高亮与批注。",
    "Save changes to workspace files.": "保存对工作区文件的修改。",
    "Trigger LaTeX builds.": "触发 LaTeX 编译。",
    "Ask Pi to rewrite selected text.": "让 Pi 改写选中文本。",
    "Open Pi sessions and send chat messages.": "打开 Pi 会话并发送消息。",
    "Create, edit and delete quick notes.": "创建、编辑与删除随心笔记。",
    "Invoke Pi extension tools/commands directly.": "直接调用 Pi 扩展工具或命令。",
    "Open review threads, ask questions and reply.": "发起评审讨论、提问并回复。",
    "Resolve, reopen and assign review threads.": "解决、重开与指派评审讨论。",
    "Invite members, change roles and edit custom roles.": "邀请成员、调整角色并编辑自定义角色。",
    "Workspace switching, plugin management and config (owner only).":
      "切换工作区、管理插件与配置（仅所有者）。",
  },
  patternOverrides: [
    { pattern: "^Invite ready for (.+)$", replace: "已为 $1 生成邀请码" },
  ],
};
