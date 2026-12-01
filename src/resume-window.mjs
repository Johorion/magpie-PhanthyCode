import { spawn as nodeSpawn } from "node:child_process"

export const RESUME_PATH = "/oauth/resume"

export const RESUME_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

const AUTO_RETRY_SECONDS = 25

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function renderResumePage({ authorizeUrl = "", done = false, error = "" } = {}) {
  const ready = typeof authorizeUrl === "string" && authorizeUrl !== ""
  const title = done ? "授权已完成" : ready ? "继续完成授权" : "正在准备授权…"

  const body = done
    ? `<p class="lead">magpie 已经拿到这个账号的授权，可以关闭这个窗口，回到 magpie 看账号列表。</p>`
    : ready
      ? `<p class="lead">如果登录后页面停在账号页、magpie 那边一直没反应，点下面的按钮把这一步补上 —— 它会带着刚才登录的会话再请求一次授权，magpie 立刻就能收到。</p>
     <p><a class="btn" href="${escapeHtml(authorizeUrl)}">继续授权</a></p>
     <p class="hint">本页会在 ${AUTO_RETRY_SECONDS} 秒后自动试一次，你也可以现在就点。<br>
        只对刚在这个窗口里登录的那个账号生效；换号请回到 magpie 重新点「+」。<br>
        点完不会回到这一页 —— 成功会直接显示「登录完成」。若浏览器提示无法访问此网站，说明这次登录已经结束（或已超时），回 magpie 重新点「+」。</p>`
      : `<p class="lead">${escapeHtml(error || "授权地址还没准备好，请回到 magpie 重新点一次「+」。")}</p>`

  const autoRetry =
    ready && !done
      ? `<meta http-equiv="refresh" content="${AUTO_RETRY_SECONDS};url=${escapeHtml(authorizeUrl)}">`
      : ""

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${autoRetry}
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
         background: #f6f7f9; color: #1c1f23; }
  main { width: min(38rem, calc(100vw - 3rem)); background: #fff; border: 1px solid #e3e6ea;
         border-radius: 14px; padding: 2rem 2rem 1.6rem; box-shadow: 0 8px 28px rgba(16, 24, 40, .06); }
  h1 { margin: 0 0 .75rem; font-size: 1.35rem; font-weight: 650; letter-spacing: -.01em; }
  .lead { margin: 0 0 1.1rem; line-height: 1.65; font-size: .95rem; color: #3d444d; }
  .btn { display: inline-block; padding: .7rem 1.4rem; border-radius: 10px; background: #1f6feb;
         color: #fff; text-decoration: none; font-weight: 600; font-size: .95rem; }
  .btn:hover { background: #1a5fd0; }
  .hint { margin: 1rem 0 0; font-size: .82rem; color: #6b7480; line-height: 1.6; }
  .badge { display: inline-block; margin-bottom: .9rem; padding: .18rem .55rem; border-radius: 999px;
           font-size: .75rem; letter-spacing: .04em; text-transform: uppercase;
           background: ${done ? "#e7f6ec" : "#eef2f7"}; color: ${done ? "#1a7f37" : "#57606a"}; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e8eaed; }
    main { background: #171a1f; border-color: #262b32; box-shadow: none; }
    .lead { color: #b6bcc4; }
    .hint { color: #8b939d; }
    .btn { background: #2f81f7; }
    .btn:hover { background: #4c93f8; }
    .badge { background: ${done ? "#12301f" : "#20252c"}; color: ${done ? "#4ac26b" : "#a3adba"}; }
  }
</style></head>
<body><main>
  <span class="badge">${done ? "done" : "pending"}</span>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</main></body></html>`
}

export function openInProfile({
  browser = null,
  userDataDir = "",
  url = "",
  spawn: spawnImpl = nodeSpawn,
} = {}) {
  const result = { ok: false, error: null, pid: null, args: [] }

  if (typeof url !== "string" || url.trim() === "") {
    result.error = "缺少要打开的 URL"
    return result
  }
  if (typeof userDataDir !== "string" || userDataDir === "") {
    result.error = "缺少 user-data-dir（只有隔离窗口才能复用会话）"
    return result
  }
  if (!browser || typeof browser.path !== "string" || browser.path === "") {
    result.error = "没有可用的 Chromium 浏览器路径"
    return result
  }

  const args = [`--user-data-dir=${userDataDir}`, "--new-window", url]
  result.args = args
  try {
    const child = spawnImpl(browser.path, args, { stdio: "ignore", windowsHide: false })
    child?.on?.("error", () => {})
    result.ok = true
    result.pid = child?.pid ?? null
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  return result
}

export const _internal = { escapeHtml }
