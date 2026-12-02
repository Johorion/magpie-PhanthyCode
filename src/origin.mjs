import { BASE } from "./context.mjs"

export const TRUSTED_BASE = BASE

export class UntrustedUrlError extends Error {
  constructor(message, { url = "", reason = "" } = {}) {
    super(message)
    this.name = "UntrustedUrlError"
    this.code = "untrusted_origin"
    this.url = url
    this.reason = reason
  }
}

function describe(input) {
  const text = String(input ?? "")
  return text.replace(/\/\/[^/@\s]*@/, "//***@").slice(0, 160)
}

function baseUrlOf(base) {
  try {
    return new URL(String(base))
  } catch {
    throw new UntrustedUrlError(`BASE 不是可解析的 URL：${describe(base)}`, {
      url: describe(base),
      reason: "base",
    })
  }
}

export function trustedOrigin(base = BASE) {
  return baseUrlOf(base).origin
}

export function assertTrustedUrl(input, { base = BASE } = {}) {
  const raw = input instanceof URL ? input.href : typeof input === "string" ? input : ""
  const shown = describe(raw)

  let url
  try {
    url = new URL(raw)
  } catch {
    throw new UntrustedUrlError(`不是可解析的绝对 URL（无协议或畸形）：${shown}`, {
      url: shown,
      reason: "not-absolute",
    })
  }

  if (url.protocol !== "https:") {
    throw new UntrustedUrlError(`出站 URL 必须是 https，实际是 ${url.protocol}：${shown}`, {
      url: shown,
      reason: "protocol",
    })
  }
  if (url.username || url.password) {
    throw new UntrustedUrlError(`出站 URL 不许带 userinfo（凭据只能走请求头）：${shown}`, {
      url: shown,
      reason: "userinfo",
    })
  }

  const expected = trustedOrigin(base)
  if (url.origin !== expected) {
    throw new UntrustedUrlError(`出站 URL 的 origin 是 ${url.origin}，只允许 ${expected}：${shown}`, {
      url: shown,
      reason: "origin",
    })
  }
  return url
}

export function pathUrl(path, { base = BASE } = {}) {
  const raw = typeof path === "string" ? path.trim() : ""
  if (!raw.startsWith("/")) {
    throw new UntrustedUrlError(`相对路径必须以 / 开头：${describe(raw)}`, { url: describe(raw), reason: "path" })
  }
  if (raw.startsWith("//")) {
    throw new UntrustedUrlError(`协议相对 URL（//host）不是相对路径：${describe(raw)}`, {
      url: describe(raw),
      reason: "protocol-relative",
    })
  }
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) {
    throw new UntrustedUrlError(`相对路径里不许有反斜杠或控制字符：${describe(raw)}`, {
      url: describe(raw),
      reason: "path",
    })
  }
  const trimmedBase = String(base).replace(/\/+$/, "")
  return assertTrustedUrl(`${trimmedBase}${raw}`, { base })
}

export function trustedUrlOf(input, { base = BASE } = {}) {
  if (input instanceof URL) return assertTrustedUrl(input, { base })
  const raw = typeof input === "string" ? input : ""
  return /^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? assertTrustedUrl(raw, { base }) : pathUrl(raw, { base })
}
