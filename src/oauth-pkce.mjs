import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"

const DEFAULT_TIMEOUT_MS = 300_000
const MAX_CODE_LENGTH = 4096

export function generatePkce() {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge, method: "S256" }
}

export function randomState() {
  return randomBytes(32).toString("base64url")
}

function renderPage(title, body) {
  return (
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
    `<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem">` +
    `<h2>${title}</h2><p>${body}</p></body>`
  )
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  return new DOMException("The operation was aborted.", "AbortError")
}

function assertPositiveNumber(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} 必须是正数，收到 ${value}`)
  }
}

export async function startLoopback({
  state,
  path = "/oauth/callback",
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  successHtml,
  failureHtml,
  bridge = null,
} = {}) {
  if (typeof state !== "string" || state.trim() === "") {
    throw new TypeError("startLoopback: state 必须是非空字符串（先用 randomState() 生成）")
  }
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new TypeError(`startLoopback: path 必须以 / 开头，收到 ${path}`)
  }
  assertPositiveNumber(timeoutMs, "startLoopback: timeoutMs")

  const okPage =
    successHtml ?? renderPage("登录完成", "可以关闭这个窗口，回到 magpie。")
  const failPage =
    failureHtml ?? renderPage("登录未完成", "请回到 magpie 查看错误后重新登录。")

  const page = (value, ctx) => {
    if (typeof value === "function") return String(value(ctx))
    return String(value)
  }

  const bridgePath =
    bridge && typeof bridge.path === "string" && bridge.path.startsWith("/") && bridge.path !== path
      ? bridge.path
      : null
  const bridgePage = bridgePath && typeof bridge.html === "function" ? bridge.html : null
  const bridgeCsp = typeof bridge?.csp === "string" && bridge.csp !== "" ? bridge.csp : undefined

  let server
  let port = 0
  let timer = null
  let settled = null
  const waiters = []

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    signal?.removeEventListener("abort", onAbort)
    try {
      server?.close()
    } catch {}
    try {
      server?.closeIdleConnections?.()
    } catch {}
  }

  const settle = (ok, value) => {
    if (settled) return
    settled = { ok, value }
    cleanup()
    for (const waiter of waiters.splice(0)) {
      if (ok) waiter.resolve(value)
      else waiter.reject(value)
    }
  }

  const onAbort = () => settle(false, abortError(signal))

  server = createServer((req, res) => {
    const reply = (status, text, type = "text/html; charset=utf-8", csp = "default-src 'none'") => {
      if (res.writableEnded) return
      res.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": csp,
        connection: "close",
      })
      res.end(text)
    }

    try {
      if (req.method !== "GET") return reply(405, "Method not allowed", "text/plain; charset=utf-8")
      const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
      if (!allowedHosts.has(req.headers.host)) return reply(404, "Not found", "text/plain; charset=utf-8")

      const url = new URL(req.url ?? "/", "http://127.0.0.1")

      if (bridgePath && bridgePage && url.pathname === bridgePath) {
        try {
          return reply(200, bridgePage({ done: Boolean(settled?.ok) }), "text/html; charset=utf-8", bridgeCsp)
        } catch (error) {
          return reply(500, `继续授权页渲染失败：${error instanceof Error ? error.message : String(error)}`, "text/plain; charset=utf-8")
        }
      }

      if (url.pathname !== path) return reply(404, "Not found", "text/plain; charset=utf-8")

      const query = Object.fromEntries(url.searchParams)
      const states = url.searchParams.getAll("state")
      if (states.length !== 1 || states[0] !== state) {
        return reply(400, page(failPage, { error: "state_mismatch", query }))
      }

      const error = url.searchParams.get("error")
      if (error) {
        const message = `OAuth 返回错误：${error}${url.searchParams.get("error_description") ? `（${url.searchParams.get("error_description")}）` : ""}`
        reply(400, page(failPage, { error, query }))
        return settle(false, new Error(message))
      }

      const codes = url.searchParams.getAll("code")
      const code = codes[0] ?? ""
      if (codes.length !== 1 || code === "" || code.length > MAX_CODE_LENGTH) {
        reply(400, page(failPage, { error: "invalid_code", query }))
        return settle(false, new Error("OAuth 回调缺少有效 code"))
      }

      reply(200, page(okPage, { code, state: states[0], query }))
      settle(true, { code, state: states[0], query })
    } catch (e) {
      reply(500, page(failPage, { error: "internal_error" }))
      settle(false, e instanceof Error ? e : new Error(String(e)))
    }
  })

  await new Promise((resolve, reject) => {
    let listening = false
    server.on("error", (error) => {
      if (!listening) reject(error)
      else settle(false, error)
    })
    server.listen(0, "127.0.0.1", () => {
      listening = true
      resolve()
    })
  })

  port = server.address().port

  if (signal?.aborted) {
    settle(false, abortError(signal))
  } else {
    signal?.addEventListener("abort", onAbort, { once: true })
    timer = setTimeout(
      () => settle(false, new Error(`OAuth 登录超时（${Math.round(timeoutMs / 1000)} 秒）`)),
      timeoutMs,
    )
    timer.unref?.()
  }

  return {
    redirectUri: `http://127.0.0.1:${port}${path}`,
    bridgeUri: bridgePath ? `http://127.0.0.1:${port}${bridgePath}` : null,
    port,
    wait() {
      if (settled) {
        return settled.ok ? Promise.resolve(settled.value) : Promise.reject(settled.value)
      }
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
    },
    close() {
      if (settled) {
        try {
          server?.close()
        } catch {}
        return
      }
      settle(false, new Error("OAuth loopback 已关闭"))
    },
  }
}
