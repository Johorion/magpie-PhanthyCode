import { CODE_VALUES, CODES, baseHeaders, isLoginBroken } from "./http.mjs"
import { trustedUrlOf } from "./origin.mjs"
import { isAccountDisabled } from "./status.mjs"

export class ApiError extends Error {
  constructor(message, { status = 0, code = "", url = "", body } = {}) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.url = url
    this.body = body
  }
}

export const TIMEOUT = { short: 10_000, long: 120_000, stream: 300_000 }

export function headersFor(auth = {}, extra = {}) {
  const headers = baseHeaders({ "content-type": "application/json" })
  const token = auth?.access || auth?.token || auth?.key
  if (token) headers.authorization = `Bearer ${token}`
  return Object.assign(headers, extra)
}

export async function read(res, url = "") {
  const text = await res.text()
  if (res.status >= 300 && res.status < 400) {
    const message = `上游返回 HTTP ${res.status} 重定向，已拒绝自动跟随`
    const body = { error: { code: CODES.upstreamUnavailable, message } }
    throw new ApiError(message, { status: 502, code: CODES.upstreamUnavailable, url, body })
  }
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new ApiError(`返回的不是 JSON：${text.slice(0, 200)}`, { status: res.status, url })
  }
  if (!res.ok) {
    const rawCode = body?.error?.code ?? body?.code
    const upstreamCode = typeof rawCode === "string" ? rawCode.trim() : ""
    const code = KNOWN_CODES.has(upstreamCode) ? upstreamCode : errorCodeFor(res.status, body)
    const message =
      String(body?.error?.message ?? body?.message ?? body?.detail ?? "").trim() || `HTTP ${res.status}`
    const status = code === CODES.accountDisabled ? 403 : res.status
    throw Object.assign(new ApiError(message, { status, code, url, body }), {
      upstreamCode,
      vendorStatus: res.status,
    })
  }
  return body
}

const KNOWN_CODES = new Set(CODE_VALUES)

export function errorCodeFor(status, body) {
  const text = `${body?.error?.code ?? ""} ${body?.error?.message ?? ""} ${body?.message ?? ""}`.toLowerCase()
  if (isAccountDisabled(text)) return CODES.accountDisabled
  switch (Number(status)) {
    case 400:
      return /audit|risk|content.?policy|违规|风控/.test(text) ? CODES.auditBlocked : CODES.invalidRequest
    case 401:
      return CODES.sessionExpired
    case 402:
      return CODES.quotaExhausted
    case 403:
      if (/missing_or_expired_plan|no active plan|not subscribed|subscription required|plan_required/.test(text)) {
        return CODES.planRequired
      }
      return CODES.upstreamError
    case 404:
      return CODES.modelNotFound
    case 409:
      return CODES.concurrencyConflict
    case 429:
      return CODES.rateLimited
    case 501:
      return CODES.notImplemented
    case 504:
      return CODES.upstreamTimeout
    default:
      if (Number(status) >= 500) return CODES.upstreamUnavailable
      return CODES.invalidRequest
  }
}

export async function get(path, auth, { timeout = TIMEOUT.short, method = "GET", body, headers, fetchImpl = globalThis.fetch, signal } = {}) {
  const url = trustedUrlOf(path).href
  const timeoutSignal = AbortSignal.timeout(timeout)
  const res = await fetchImpl(url, {
    method,
    headers: headersFor(auth, headers),
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
  })
  return read(res, url)
}

export function asModelError(e, modelId = "") {
  if (!(e instanceof ApiError)) return e
  const looksLikeModel = /model|模型|not found|不存在|no access|未开通/i.test(String(e.message))
  if (looksLikeModel) {
    return Object.assign(
      new ApiError(e.message, { status: 404, code: CODES.modelNotFound, url: e.url, body: e.body }),
      { modelId },
    )
  }
  return e
}

export function asSignInExpired(message = "登录已失效") {
  return Object.assign(new Error(message), { signIn: "expired" })
}

export function isAuthFailure(e) {
  return e instanceof ApiError && isLoginBroken(e.status, e.body ?? e.message)
}

export function isQuotaRefusal(e) {
  if (!(e instanceof ApiError)) return false
  if (e.status === 402) return true
  return e.code === CODES.planRequired || e.code === CODES.quotaExhausted
}
