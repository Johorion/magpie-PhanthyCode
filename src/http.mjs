import os from "node:os"

import { isAccountDisabled, isLoginExpiredText } from "./status.mjs"

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  auditBlocked: "audit_blocked",
  invalidRequest: "invalid_request",
  modelNotFound: "model_not_found",
  concurrencyConflict: "concurrency_conflict",
  deviceBindingConflict: "device_binding_conflict",
  quotaExhausted: "quota_exhausted",
  planRequired: "plan_required",
  accountDisabled: "account_disabled",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamError: "upstream_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
})

export const CODE_VALUES = Object.freeze(Object.values(CODES))

export const OFFICIAL_DATA_UA = "phanthy-code-cli/2.51.0"

export const OFFICIAL_INFERENCE_UA = "claude-cli/2.1.92 (external, cli)"

export const OFFICIAL_UA = OFFICIAL_DATA_UA

export const OFFICIAL_CLIENT_SOURCE = "desktop"

export const OFFICIAL_APP_VERSION = "2.51.0"

export function officialDeviceHeader({
  platform = process.platform,
  arch = process.arch,
  release = os.release(),
  interfaces = os.networkInterfaces(),
} = {}) {
  let ipCandidates = []
  try {
    ipCandidates = Object.values(interfaces ?? {})
      .flatMap((rows) => rows ?? [])
      .filter((row) => row?.family === "IPv4")
      .map((row) => row.address)
  } catch {
  }
  return Buffer.from(
    JSON.stringify({
      version: 1,
      platform: String(platform ?? ""),
      arch: String(arch ?? ""),
      osRelease: String(release ?? ""),
      cliVersion: OFFICIAL_APP_VERSION,
      ipCandidates,
    }),
    "utf8",
  ).toString("base64url")
}

let cachedDeviceHeader

export function defaultDeviceHeader() {
  cachedDeviceHeader ??= officialDeviceHeader()
  return cachedDeviceHeader
}

export function baseHeaders(extra = {}) {
  return {
    "user-agent": OFFICIAL_UA,
    "x-app": "cli",
    "x-phanthy-client-source": OFFICIAL_CLIENT_SOURCE,
    "x-phanthy-client-version": OFFICIAL_APP_VERSION,
    "x-phanthy-cli-device": defaultDeviceHeader(),
    accept: "application/json",
    ...extra,
  }
}

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

export function errorResponse(message, status, code, extra = {}) {
  const text = String(message ?? "").trim() || "上游没有返回内容"
  const { signIn, ...headers } = extra
  return jsonResponse(
    { error: { message: text, type: code, code, status } },
    status,
    signIn ? { "x-magpie-sign-in": signIn, ...headers } : headers,
  )
}

export function upstreamError(message, status = 0) {
  const error = new Error(String(message ?? ""))
  if (status) error.status = status
  return error
}

export async function readBody(response) {
  try {
    const text = await response.text()
    if (!text) return {}
    try {
      return JSON.parse(text)
    } catch {
      return { _text: text }
    }
  } catch {
    return {}
  }
}

export function errorText(body) {
  if (body == null) return ""
  if (typeof body === "string") return body.slice(0, 400)
  const parts = []
  for (const key of ["errmsg", "message", "msg", "error_description", "error", "detail", "code"]) {
    const v = body[key]
    if (v == null || v === "") continue
    parts.push(typeof v === "object" ? JSON.stringify(v) : String(v))
  }
  if (!parts.length && body._text) {
    parts.push(String(body._text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300))
  }
  return parts.join(" · ").slice(0, 400)
}

export async function readPrefix(res, limit = 65_536) {
  const max = Number(limit)
  if (!res?.body || !Number.isFinite(max) || max <= 0) return ""
  let reader
  try {
    reader = res.body.getReader()
  } catch {
    return ""
  }
  const chunks = []
  let total = 0
  try {
    while (total < max) {
      const { done, value } = await reader.read()
      if (done) break
      const buf = Buffer.from(value)
      const take = Math.min(buf.length, max - total)
      if (take > 0) chunks.push(buf.subarray(0, take))
      total += take
      if (take < buf.length) break
    }
  } catch {
  } finally {
    try {
      void reader.cancel().catch(() => {})
    } catch {}
  }
  return Buffer.concat(chunks).toString("utf8")
}

export function abortSignal(signal, timeoutMs) {
  if (signal) return signal
  return Number(timeoutMs) > 0 ? AbortSignal.timeout(timeoutMs) : undefined
}

export function retryAfter(response, attempt = 0, { now = Date.now } = {}) {
  const header = response?.headers?.get?.("retry-after")
  const seconds = header == null
    ? NaN
    : /^\d+$/.test(header.trim())
      ? Number(header)
      : (Date.parse(header) - now()) / 1000
  const fallback = [5000, 20_000][attempt] ?? 20_000
  return Math.min(60_000, Math.max(1000, Number.isFinite(seconds) ? seconds * 1000 : fallback))
}

export function isLoginBroken(status, body) {
  const code = Number(status)
  if (code !== 401 && code !== 403) return false
  const text = errorText(body)
  if (isAccountDisabled(text)) return false
  return isLoginExpiredText(text)
}
