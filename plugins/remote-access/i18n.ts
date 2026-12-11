import type { LocaleFragment } from "../../sdk/index.ts";

export const REMOTE_ACCESS_ZH_CN: LocaleFragment = {
  textOverrides: {
    "Remote Web Access": "公网远程访问",
    "Expose PaperPi for public or LAN remote access with expiring authorization codes (10 min default) and tunnel management.":
      "为 PaperPi 提供带限时授权码（默认 10 分钟失效）的公网或局域网远程访问网关与隧道管理。",
    "Remote": "远程访问",
    "Public tunnel, 10-min authorization codes, QR pairing & live visitor sessions":
      "公网隧道穿透、10 分钟限时授权码、扫码接入与在线访客会话管理",
    "Remote · Off": "远程 · 未开启",
    "Remote · Starting…": "远程 · 启动中…",
    "Remote · Public": "远程 · 公网已开启",
    "Remote · LAN": "远程 · 局域网已开启",
    "Remote · Error": "远程 · 异常",
    "Public remote access is off (open Remote tab to start)":
      "公网远程访问尚未开启（点击「远程访问」标签页配置并启动）",
    "Configure the authenticated public gateway, default 10-minute authorization code TTL, and tunnel provider.":
      "配置带授权码校验的公网反向代理网关、默认 10 分钟失效时间与内网穿透方式。",
    "Tunnel Provider": "穿透通道",
    "Auto Public Tunnel (Recommended · Auto-Fallback)":
      "智能公网隧道（自动容灾 · 推荐）",
    "Smart": "智能",
    "Tries Cloudflare Quick Tunnel first; automatically falls back to localhost.run or Pinggy.io if Cloudflare returns 429":
      "优先尝试 Cloudflare 临时隧道；若遇到 429 限流则自动切换至 localhost.run 或 Pinggy.io",
    "Cloudflare Quick Tunnel": "Cloudflare 临时隧道",
    "Zero-config temporary *.trycloudflare.com HTTPS URL":
      "自动生成临时 *.trycloudflare.com HTTPS 公网域名，无需公网 IP 或账号",
    "localhost.run (Built-in SSH · Free HTTPS)":
      "localhost.run（内置 SSH · 免费 HTTPS）",
    "Instant *.lhr.life HTTPS tunnel via built-in OpenSSH (no account needed)":
      "通过系统内置 OpenSSH 即刻建立 *.lhr.life HTTPS 公网隧道（无需账号）",
    "Pinggy.io (Built-in SSH :443 · Free HTTPS)":
      "Pinggy.io（内置 SSH 443 端口 · 免费 HTTPS）",
    "60-minute *.pinggy-free.link HTTPS tunnel over port 443 via built-in OpenSSH":
      "通过 443 端口使用内置 OpenSSH 建立 60 分钟 *.pinggy-free.link HTTPS 隧道",
    "Requires OpenSSH (`ssh`) binary": "需要系统具备 OpenSSH (`ssh`) 命令",
    "Cloudflare Named Tunnel (Token)": "Cloudflare 命名隧道（固定域名）",
    "Connect a persistent Cloudflare Zero Trust tunnel using your Tunnel Token":
      "使用 Cloudflare Zero Trust Tunnel Token 绑定自有固定域名",
    "Custom Tunnel Command (frpc / ngrok / ssh)": "自定义隧道命令（frpc / ngrok / ssh）",
    "Run any local reverse-tunnel binary with {{port}} and {{url}} placeholders":
      "通过自定义命令行启动 frpc、ngrok、bore 或 SSH 隧道（支持 {{port}} 与 {{url}} 占位符）",
    "LAN / Direct Port (0.0.0.0)": "局域网直连模式（0.0.0.0）",
    "Expose authenticated gateway directly on your local Wi-Fi / LAN IP":
      "在同一局域网 / Wi-Fi 下直接通过内网 IP 访问（仍需输入授权码）",
    "Detected": "已检测到",
    "Not found": "未找到",
    "Custom Domain": "固定域名",
    "Flexible": "可扩展",
    "Local Network": "局域网",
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
    "Local authenticated proxy port before tunnel forwarding (default 8790).":
      "公网穿透前的本地鉴权网关端口（默认 8790，隧道模式下若被占用将自动切换）。",
    "Custom Public URL (Optional)": "自定义公网地址（可选）",
    "Used by Named Tunnel, Custom Command, or reverse proxy (e.g. https://paper.example.com).":
      "供固定域名隧道、自定义命令或外部反代显示和生成二维码（如 https://paper.example.com）。",
    "Custom Tunnel Command": "自定义隧道启动命令",
    "Shell command when provider is Custom Command, e.g. ngrok http {{port}} or frpc -c frpc.toml.":
      "当通道选择「自定义隧道命令」时执行的命令，例如 ngrok http {{port}} 或 frpc -c frpc.toml。",
    "Block host-level admin routes from public visitors (workspace switch, config, plugin settings)":
      "拦截公网访客调用主机级管理接口（切换目录、修改模型密钥、重载插件等）",
    "Issue 10-Min Test Code": "签发 10 分钟测试授权码",

    // UI Surface strings (plugins/remote-access/ui/index.html)
    "PaperPi · Remote Web Access": "PaperPi · 公网远程访问",
    "Public Gateway & Expiring Authorization": "公网访问网关与限时授权码",
    "Start Public Access": "开启公网访问",
    "Stop Access": "停止公网访问",
    "Starting…": "启动中…",
    "Stopping…": "停止中…",
    "Offline": "未开启",
    "Public Live": "公网在线",
    "LAN Live": "局域网在线",
    "Error": "异常",
    "Public Access URL": "公网访问地址",
    "LAN Addresses": "局域网地址",
    "Local Auth Gateway": "本地鉴权网关",
    "Copy": "复制",
    "Copied": "已复制",
    "Open": "打开",
    "Current Authorization Code": "当前有效授权码",
    "New Code": "刷新授权码",
    "Copy Code": "复制授权码",
    "Copy Magic Link": "复制免填链接",
    "Valid for": "剩余有效期",
    "Expires in": "失效倒计时",
    "Default 10 min TTL": "默认 10 分钟失效",
    "Scan to Authorize": "扫码直接接入",
    "Direct Auth QR": "直连免填码",
    "URL Only QR": "仅网址二维码",
    "Issue Custom Code": "签发自定义授权码",
    "TTL": "有效期",
    "Uses": "可用次数",
    "Unlimited": "不限次数",
    "Single use (1x)": "单次有效 (1 次)",
    "3 uses (3x)": "限用 3 次",
    "Note / Visitor label (optional)…": "备注访客用途（可选）…",
    "Issue": "生成",
    "Active & Recent Codes": "授权码列表",
    "No authorization codes issued yet.": "暂未生成授权码，开启公网访问后将自动签发 10 分钟有效授权码。",
    "Active": "有效",
    "Expired": "已失效",
    "Revoked": "已吊销",
    "Exhausted": "已用尽",
    "Revoke": "吊销",
    "Active Visitor Sessions": "在线访客会话",
    "Revoke All": "全部下线并作废",
    "No remote visitors connected right now.": "当前暂无公网访客会话。",
    "Kick": "踢出",
    "Gateway Settings": "网关安全配置",
    "Save Settings": "保存配置",
    "Saved": "已保存",
    "Tunnel Token": "隧道 Token",
    "Paste Cloudflare Tunnel Token…": "粘贴 Cloudflare Tunnel Token…",
    "Upstream Target": "代理上游服务",
    "Environment & Logs": "环境检测与隧道日志",
    "Show Logs": "查看日志",
    "Hide Logs": "收起日志",
    "No logs yet.": "暂无隧道输出日志。",
    "Ready to expose PaperPi safely": "安全开放 PaperPi 公网访问",
    "Launch an authenticated reverse-proxy gateway and public tunnel with one click. Visitors must enter an expiring authorization code (10 min default) before reaching your workspace.":
      "一键启动带鉴权闸门的本地反向代理与公网隧道。所有公网访客必须先通过限时授权码（默认 10 分钟失效）验证，才可访问工作区与 AI 助手。",
    "Cloudflared detected": "已检测到 cloudflared",
    "Cloudflared missing": "未检测到 cloudflared",
    "OpenSSH detected": "已检测到 OpenSSH",
    "OpenSSH missing": "未检测到 OpenSSH",
    "Host route guard ON": "主机管理路由已保护",
    "Host route guard OFF": "主机管理路由未拦截",
    "Auto mode tries Cloudflare Quick Tunnel first and falls back to localhost.run or Pinggy.io automatically if Cloudflare rate-limits (429).":
      "智能模式优先尝试 Cloudflare 临时隧道；若遇到 Cloudflare 429 限流，将自动无感切换至 localhost.run 或 Pinggy.io。",
    "Switch to Auto Fallback & Retry": "切换为智能容灾通道并重试",
    "via Cloudflare": "通道：Cloudflare",
    "via localhost.run": "通道：localhost.run",
    "via Pinggy": "通道：Pinggy.io",
    "via Cloudflare Named": "通道：Cloudflare 固定域名",
    "via Custom Tunnel": "通道：自定义隧道",
    "via LAN": "通道：局域网",
    "Confirm Revoke All": "确认作废全部授权码与会话",
  },
  patternOverrides: [
    {
      pattern: "^Remote · Public \\((\\d+)\\)$",
      replace: "远程 · 公网 ($1 人在线)",
    },
    {
      pattern: "^Remote · LAN \\((\\d+)\\)$",
      replace: "远程 · 局域网 ($1 人在线)",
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
      pattern: "^Public URL \\((.+)\\): (.+)$",
      replace: "公网地址（$1）：$2",
    },
  ],
};
