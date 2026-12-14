function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function detectLangFromAcceptHeader(
  acceptLanguage: string | undefined,
): "zh" | "en" {
  if (!acceptLanguage) return "zh";
  return /\bzh\b|zh-cn|zh-hans|zh-hant/i.test(acceptLanguage) ? "zh" : "en";
}

export function renderAuthGateHtml(opts: {
  nextPath: string;
  errorMessage?: string;
  retryAfterSec?: number;
  lang?: "zh" | "en";
  prefillCode?: string;
}): string {
  const initialLang = opts.lang || "zh";
  const nextEscaped = escapeHtml(opts.nextPath || "/");
  const errorEscaped = opts.errorMessage ? escapeHtml(opts.errorMessage) : "";
  const prefillEscaped = opts.prefillCode ? escapeHtml(opts.prefillCode) : "";
  const retryAfter = Number.isFinite(opts.retryAfterSec)
    ? Math.max(0, Math.floor(opts.retryAfterSec!))
    : 0;

  return `<!doctype html>
<html lang="${initialLang === "zh" ? "zh-CN" : "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="referrer" content="no-referrer" />
  <title>PaperPi · Remote Authorization</title>
  <style>
    :root {
      --bg-chrome: #F9F8F6;
      --bg-rail: #F3F1EC;
      --bg-card: #FFFFFF;
      --border: #E7E5E0;
      --border-strong: #D6D3CC;
      --ink: #1A1A1A;
      --muted: #6B6862;
      --accent: #2B4C7E;
      --accent-hover: #223D66;
      --err-bg: #FDECEC;
      --err-border: #F5C2C0;
      --err-ink: #B42318;
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: var(--bg-chrome);
      color: var(--ink);
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: 0 4px 20px rgba(26, 26, 26, 0.05);
      overflow: hidden;
    }
    .card-head {
      padding: 18px 22px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: #FCFBF9;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .brand-pi {
      font-family: Georgia, "Times New Roman", serif;
      font-size: 20px;
      font-weight: 700;
      color: var(--accent);
      line-height: 1;
    }
    .brand-title {
      font-size: 14.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .lang-btn {
      border: 1px solid var(--border);
      background: #FFFFFF;
      color: var(--muted);
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .lang-btn:hover {
      background: var(--bg-rail);
      color: var(--ink);
    }
    .card-body {
      padding: 22px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 17px;
      font-weight: 600;
      color: var(--ink);
    }
    .subtitle {
      margin: 0 0 18px;
      font-size: 13px;
      line-height: 1.55;
      color: var(--muted);
    }
    .field-label {
      display: block;
      font-size: 12px;
      font-weight: 500;
      color: var(--ink);
      margin-bottom: 6px;
    }
    .code-input {
      width: 100%;
      padding: 12px 14px;
      border-radius: 8px;
      border: 1.5px solid var(--border-strong);
      background: #FFFFFF;
      color: var(--ink);
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-align: center;
      text-transform: uppercase;
      outline: none;
      transition: border-color 0.15s;
    }
    .code-input:focus {
      border-color: var(--accent);
    }
    .code-input::placeholder {
      color: #B8B4AC;
      letter-spacing: 0.12em;
    }
    .error-box {
      margin-top: 12px;
      padding: 9px 12px;
      border-radius: 8px;
      border: 1px solid var(--err-border);
      background: var(--err-bg);
      color: var(--err-ink);
      font-size: 12.5px;
      line-height: 1.45;
      display: none;
    }
    .error-box.visible {
      display: block;
    }
    .submit-btn {
      margin-top: 16px;
      width: 100%;
      padding: 10px 16px;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: #FFFFFF;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s, opacity 0.15s;
    }
    .submit-btn:hover {
      background: var(--accent-hover);
    }
    .submit-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .hint {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-size: 11.5px;
      line-height: 1.5;
      color: var(--muted);
      display: flex;
      align-items: flex-start;
      gap: 6px;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--accent);
      margin-top: 5px;
      flex-shrink: 0;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <main class="card">
      <div class="card-head">
        <div class="brand">
          <span class="brand-pi">π</span>
          <span class="brand-title">PaperPi Remote</span>
        </div>
        <button type="button" id="langToggle" class="lang-btn">EN</button>
      </div>
      <div class="card-body">
        <h1 id="heading"></h1>
        <p class="subtitle" id="subtitle"></p>

        <form id="authForm" method="POST" action="/__paperpi_auth/verify">
          <input type="hidden" name="next" id="nextInput" value="${nextEscaped}" />
          <label for="codeInput" class="field-label" id="codeLabel"></label>
          <input
            id="codeInput"
            name="code"
            type="text"
            class="code-input"
            value="${prefillEscaped}"
            placeholder="XXXX-XXXX"
            autocomplete="one-time-code"
            autocapitalize="characters"
            spellcheck="false"
            maxlength="16"
            required
            autofocus
          />

          <div id="errorBox" class="error-box${errorEscaped ? " visible" : ""}">${errorEscaped}</div>

          <button type="submit" id="submitBtn" class="submit-btn"></button>
        </form>

        <div class="hint">
          <span class="dot"></span>
          <span id="hintText"></span>
        </div>
      </div>
    </main>
  </div>

  <script>
    (function () {
      var COPY = {
        zh: {
          title: "PaperPi · 远程访问授权",
          toggle: "EN",
          heading: "需要授权码才能访问",
          subtitle: "当前 PaperPi 工作区正通过公网网关暴露。请输入主机端「远程访问」面板中的临时授权码。",
          codeLabel: "临时授权码",
          submit: "验证并进入工作区",
          submitting: "正在验证…",
          hint: "授权码默认 10 分钟内有效；验证成功后将签发安全 HttpOnly 会话凭证，仅限当前工作区访问。",
          emptyErr: "请输入授权码。",
          netErr: "网络异常，请重试。",
          rateErr: "尝试次数过多，请等待 {sec} 秒后再试。"
        },
        en: {
          title: "PaperPi · Remote Authorization",
          toggle: "中文",
          heading: "Authorization Required",
          subtitle: "This PaperPi workspace is shared via a public gateway. Enter the temporary authorization code from the host Remote panel.",
          codeLabel: "Authorization Code",
          submit: "Verify & Enter Workspace",
          submitting: "Verifying…",
          hint: "Codes expire after 10 minutes by default. Verification issues an HttpOnly session cookie scoped to this gateway.",
          emptyErr: "Please enter an authorization code.",
          netErr: "Network error. Please try again.",
          rateErr: "Too many failed attempts. Please wait {sec}s before retrying."
        }
      };

      var lang = ${JSON.stringify(initialLang)};
      var retrySec = ${retryAfter};
      var timer = null;

      var langToggle = document.getElementById("langToggle");
      var heading = document.getElementById("heading");
      var subtitle = document.getElementById("subtitle");
      var codeLabel = document.getElementById("codeLabel");
      var submitBtn = document.getElementById("submitBtn");
      var hintText = document.getElementById("hintText");
      var codeInput = document.getElementById("codeInput");
      var nextInput = document.getElementById("nextInput");
      var errorBox = document.getElementById("errorBox");
      var form = document.getElementById("authForm");

      function renderCopy() {
        var t = COPY[lang] || COPY.en;
        document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
        document.title = t.title;
        langToggle.textContent = t.toggle;
        heading.textContent = t.heading;
        subtitle.textContent = t.subtitle;
        codeLabel.textContent = t.codeLabel;
        if (!submitBtn.disabled) submitBtn.textContent = t.submit;
        hintText.textContent = t.hint;
      }

      function showError(msg) {
        if (!msg) {
          errorBox.classList.remove("visible");
          errorBox.textContent = "";
          return;
        }
        errorBox.textContent = msg;
        errorBox.classList.add("visible");
      }

      function startCooldown(sec) {
        if (timer) clearInterval(timer);
        retrySec = Math.max(0, Math.floor(sec || 0));
        if (retrySec <= 0) {
          submitBtn.disabled = false;
          renderCopy();
          return;
        }
        submitBtn.disabled = true;
        var tick = function () {
          var t = COPY[lang] || COPY.en;
          if (retrySec <= 0) {
            clearInterval(timer);
            timer = null;
            submitBtn.disabled = false;
            submitBtn.textContent = t.submit;
            return;
          }
          showError(t.rateErr.replace("{sec}", String(retrySec)));
          submitBtn.textContent = t.submit + " (" + retrySec + "s)";
          retrySec -= 1;
        };
        tick();
        timer = setInterval(tick, 1000);
      }

      langToggle.addEventListener("click", function () {
        lang = lang === "zh" ? "en" : "zh";
        renderCopy();
      });

      codeInput.addEventListener("input", function () {
        var raw = codeInput.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 12);
        codeInput.value = raw.length > 4 ? raw.slice(0, 4) + "-" + raw.slice(4) : raw;
      });

      form.addEventListener("submit", async function (e) {
        e.preventDefault();
        var t = COPY[lang] || COPY.en;
        var code = codeInput.value.trim();
        if (!code) {
          showError(t.emptyErr);
          codeInput.focus();
          return;
        }
        showError("");
        submitBtn.disabled = true;
        submitBtn.textContent = t.submitting;
        try {
          var res = await fetch("/__paperpi_auth/verify", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json"
            },
            body: JSON.stringify({ code: code, next: nextInput.value || "/" })
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok && data.ok) {
            window.location.assign(data.redirectTo || "/");
            return;
          }
          if (res.status === 429 && data.retryAfterSec) {
            startCooldown(data.retryAfterSec);
            return;
          }
          showError(data.error || t.netErr);
          submitBtn.disabled = false;
          submitBtn.textContent = t.submit;
          codeInput.select();
        } catch (err) {
          showError(t.netErr);
          submitBtn.disabled = false;
          submitBtn.textContent = t.submit;
        }
      });

      renderCopy();
      if (retrySec > 0) startCooldown(retrySec);
    })();
  </script>
</body>
</html>`;
}

export function renderRemoteBlockedHtml(lang: "zh" | "en" = "zh"): string {
  const isZh = lang === "zh";
  const title = isZh
    ? "远程控制台仅限本机访问"
    : "Remote Controls Restricted to Host";
  const body = isZh
    ? "出于安全考虑，公网访客无法访问「远程访问」管理面板或修改授权码设置。请在运行 PaperPi 的本机桌面打开此标签页。"
    : "For security, public visitors cannot access the Remote Access control plane or manage authorization codes. Open this tab on the host machine running PaperPi.";
  const back = isZh ? "返回工作区" : "Return to Workspace";

  return `<!doctype html>
<html lang="${isZh ? "zh-CN" : "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no" />
  <meta name="robots" content="noindex, nofollow" />
  <title>PaperPi · ${escapeHtml(title)}</title>
  <style>
    body {
      margin: 0; padding: 24px; min-height: 100vh;
      display: flex; align-items: center; justify-content: center;
      background: #F9F8F6; color: #1A1A1A;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    }
    .card {
      max-width: 440px; width: 100%; background: #FFFFFF;
      border: 1px solid #E7E5E0; border-radius: 10px; padding: 24px;
      box-shadow: 0 2px 12px rgba(26,26,26,0.04);
    }
    .badge {
      display: inline-block; font-size: 11px; font-weight: 600;
      color: #9A5B13; background: #FEF6E7; border: 1px solid #F6DDA8;
      padding: 2px 8px; border-radius: 999px; margin-bottom: 10px;
    }
    h1 { font-size: 15.5px; margin: 0 0 8px; }
    p { font-size: 13px; color: #6B6862; line-height: 1.55; margin: 0 0 16px; }
    a {
      display: inline-block; text-decoration: none;
      background: #2B4C7E; color: #FFFFFF; font-size: 12.5px; font-weight: 500;
      padding: 7px 14px; border-radius: 6px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">403 · Host Only</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(body)}</p>
    <a href="/" target="_top">${escapeHtml(back)}</a>
  </div>
</body>
</html>`;
}
