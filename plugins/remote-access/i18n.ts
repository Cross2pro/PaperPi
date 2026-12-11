import type { LocaleFragment } from "../../sdk/index.ts";

export const REMOTE_ACCESS_ZH_CN: LocaleFragment = {
  textOverrides: {
    "Remote Web Access": "公网远程访问",
    "Expose PaperPi via Cloudflare Tunnel with expiring authorization codes (10 min default).":
      "通过 Cloudflare 隧道安全开放 PaperPi 公网访问，支持限时授权码（默认 10 分钟失效）。",
    "Remote": "远程访问",
    "Cloudflare Tunnel, 10-min authorization codes, QR pairing & visitor sessions":
      "Cloudflare 隧道、10 分钟限时授权码、扫码接入与在线访客管理",
    "Remote · Off": "远程 · 未开启",
    "Remote · Starting…": "远程 · 启动中…",
    "Remote · Public": "远程 · 公网已开启",
    "Remote · Error": "远程 · 异常",
    "Public remote access is off (open Remote tab to start)":
      "公网远程访问尚未开启（点击「远程访问」标签页配置并启动）",
    "Configure Cloudflare Tunnel and the default 10-minute visitor authorization code.":
      "配置 Cloudflare 隧道与默认 10 分钟失效的公网访客授权码。",
    "Cloudflare Tunnel Mode": "Cloudflare 隧道模式",
    "Cloudflare Named Tunnel (Fixed Domain · Recommended)":
      "Cloudflare 命名隧道（固定域名 · 推荐）",
    "Persistent custom domain via your Cloudflare Zero Trust Tunnel Token":
      "使用 Cloudflare Zero Trust Tunnel Token 绑定自有固定域名，长期稳定可用",
    "Cloudflare Quick Tunnel (Temporary)":
      "Cloudflare 临时隧道（免账号 · 临时域名）",
    "Zero-config temporary *.trycloudflare.com HTTPS URL (may be rate-limited)":
      "自动生成临时 *.trycloudflare.com HTTPS 域名（免费通道偶尔可能触发限流）",
    "Detected": "已检测到",
    "Not found": "未找到",
    "Default Authorization Code TTL": "默认授权码有效期",
    "How long a newly generated visitor authorization code remains valid (default 10 minutes).":
      "新签发的公网访客授权码有效时长（默认 10 分钟自动失效）。",
    "5 minutes": "5 分钟",
    "10 minutes (Default)": "10 分钟（默认）",
    "15 minutes": "15 分钟",
    "30 minutes": "30 分钟",
    "60 minutes": "60 分钟",
    "Authorized Session Duration": "访客会话保持时长",
    "Lifetime of the HttpOnly session cookie issued after a visitor enters a valid code.":
      "访客通过授权码验证后签发的 HttpOnly 安全会话 Cookie 有效时长。",
    "2 hours (Default)": "2 小时（默认）",
    "8 hours": "8 小时",
    "24 hours": "24 小时",
    "Gateway Listen Port": "网关监听端口",
    "Local authenticated proxy port routed by Cloudflare Tunnel (default 8790).":
      "Cloudflare 隧道反代指向的本地鉴权网关端口（默认 8790）。",
    "Public Domain URL (Named Tunnel)": "公网访问域名（命名隧道）",
    "Your Cloudflare Public Hostname URL (e.g. https://paper.example.com) used for display and QR codes.":
      "你在 Cloudflare 绑定的公网域名（如 https://paper.example.com），用于界面展示和生成二维码。",
    "Block host-level admin routes from public visitors (workspace switch, config, plugin settings)":
      "拦截公网访客调用主机级管理接口（切换目录、修改模型密钥、重载插件等）",
    "Issue 10-Min Test Code": "签发 10 分钟测试授权码",

    // UI Surface strings (plugins/remote-access/ui/index.html)
    "PaperPi · Remote Web Access": "PaperPi · 公网远程访问",
    "Public Gateway & Expiring Authorization": "Cloudflare 公网网关与限时授权码",
    "Start Public Access": "开启公网访问",
    "Stop Access": "停止公网访问",
    "Starting…": "启动中…",
    "Stopping…": "停止中…",
    "Offline": "未开启",
    "Public Live": "公网在线",
    "Error": "异常",
    "Public Access URL": "公网访问地址",
    "Local Auth Gateway": "本地鉴权网关",
    "Copy": "复制",
    "Copied": "已复制",
    "Open": "打开",
    "Current Authorization Code": "当前有效授权码",
    "New Code": "刷新授权码",
    "Copy Code": "复制授权码",
    "Copy Magic Link": "复制免填链接",
    "Expires in": "失效倒计时",
    "Default 10 min TTL": "默认 10 分钟失效",
    "Scan to Authorize": "扫码直接接入",
    "Direct Auth QR": "直连免填码",
    "URL Only QR": "仅网址二维码",
    "Active & Recent Codes": "授权码列表",
    "Unlimited": "不限次数",
    "Single use (1x)": "单次有效 (1 次)",
    "3 uses (3x)": "限用 3 次",
    "Note / Visitor label (optional)…": "备注访客用途（可选）…",
    "Issue": "生成",
    "No authorization codes issued yet.":
      "暂未生成授权码，开启公网访问后将自动签发 10 分钟有效授权码。",
    "Active": "有效",
    "Expired": "已失效",
    "Revoked": "已吊销",
    "Exhausted": "已用尽",
    "Revoke": "吊销",
    "Active Visitor Sessions": "在线访客会话",
    "Revoke All": "全部下线并作废",
    "No remote visitors connected right now.": "当前暂无公网访客会话。",
    "Kick": "踢出",
    "Gateway Settings": "Cloudflare 网关配置",
    "Save Settings": "保存配置",
    "Saved": "已保存",
    "Not set": "未配置",
    "Clear": "清除",
    "Tunnel Token": "隧道 Token",
    "Paste Tunnel Token or cloudflared run command…":
      "粘贴 Tunnel Token 或完整 cloudflared run 命令…",
    "Token saved (leave blank to keep)": "已保存 Token（留空则保持不变）",
    "Supports pasting raw token or full cloudflared command. Saved globally across restarts.":
      "支持直接粘贴完整 cloudflared tunnel run --token … 命令；配置全局持久化保存。",
    "Tunnel Token saved": "隧道 Token 已保存",
    "Tunnel Token not set": "尚未配置隧道 Token",
    "Named Tunnel": "命名隧道",
    "Quick Tunnel": "临时隧道",
    "Set Public Domain URL in settings to display link":
      "请在右侧配置「公网访问域名」以显示链接",
    "Upstream Target": "代理上游服务",
    "Environment & Logs": "环境检测与隧道日志",
    "Show Logs": "查看日志",
    "Hide Logs": "收起日志",
    "No logs yet.": "暂无隧道输出日志。",
    "Ready to expose PaperPi via Cloudflare":
      "通过 Cloudflare 安全开放 PaperPi 公网访问",
    "Launch a local authenticated reverse-proxy gateway behind Cloudflare Tunnel. Public visitors must enter an expiring authorization code (10 min default) before reaching your workspace.":
      "一键启动带鉴权闸门的本地反向代理与 Cloudflare 隧道。所有公网访客必须先通过限时授权码（默认 10 分钟失效）验证，才可访问工作区与 AI 助手。",
    "Cloudflared detected": "已检测到 cloudflared",
    "Cloudflared missing": "未检测到 cloudflared",
    "Host route guard ON": "主机管理路由已保护",
    "Host route guard OFF": "主机管理路由未拦截",
    "Switch to Named Tunnel": "切换为 Cloudflare 命名隧道",
    "Confirm Revoke All": "确认作废全部授权码与会话",
  },
  patternOverrides: [
    {
      pattern: "^Remote · Public \\((\\d+)\\)$",
      replace: "远程 · 公网 ($1 人在线)",
    },
    {
      pattern: "^(\\d+) active$",
      replace: "$1 个在线",
    },
    {
      pattern: "^Used (\\d+) / (\\d+)$",
      replace: "已用 $1 / $2 次",
    },
    {
      pattern: "^Used (\\d+) times$",
      replace: "已使用 $1 次",
    },
    {
      pattern: "^Left: (.+)$",
      replace: "剩余：$1",
    },
    {
      pattern: "^IP: (.+)$",
      replace: "来源 IP：$1",
    },
    {
      pattern: "^Saved: (.+)$",
      replace: "已保存：$1",
    },
    {
      pattern: "^Point Cloudflare Public Hostname Service to (.+)$",
      replace: "在 Cloudflare 后台将 Public Hostname Service 指向 $1",
    },
    {
      pattern: "^Cloudflare Zero Trust Service URL: (.+)$",
      replace: "Cloudflare Zero Trust 后端 Service 指向：$1",
    },
  ],
};
