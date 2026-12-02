import { homedir } from "node:os"
import { join } from "node:path"

import { BASE } from "./context.mjs"
import { OFFICIAL_UA } from "./http.mjs"
import { assertTrustedUrl, trustedUrlOf, UntrustedUrlError } from "./origin.mjs"
import { readJson, writeJson } from "./store.mjs"

function cacheDir() {
  return join(homedir(), ".cache", "magpie")
}

export function createInviteStore(prefix) {
  const file = join(cacheDir(), `${prefix}-invite.json`)

  function readPolicy() {
    const v = readJson(file, null)
    return v && typeof v === "object" ? v : null
  }

  function read() {
    const v = readPolicy()
    return typeof v?.code === "string" ? v.code.trim() : ""
  }

  function readExtra(key) {
    const v = readPolicy()
    return typeof v?.[key] === "string" ? v[key].trim() : ""
  }

  function write(code, { source = "", extra = {} } = {}) {
    const c = String(code ?? "").trim()
    if (!c) return
    const prev = readPolicy()
    const next = { code: c, source: String(source ?? ""), at: Date.now() }
    const given = extra && typeof extra === "object" ? extra : {}
    const extraKeys = new Set([...Object.keys(prev ?? {}), ...Object.keys(given)])
    for (const k of extraKeys) {
      if (k === "code" || k === "source" || k === "at") continue
      const provided = Object.prototype.hasOwnProperty.call(given, k)
      const s = String(provided ? (given[k] ?? "") : "").trim()
      if (s) next[k] = s
      else if (!provided && prev && prev.code === c && prev[k]) next[k] = prev[k]
    }
    writeJson(file, next)
  }

  return { file, read, readExtra, write }
}


export const INVITE_LOGIN_PATH = "/login"

export const INVITE_SHARE_PREFIX = "/r/"

export const INVITE_FETCH_TIMEOUT_MS = 10_000

const REFERRAL_STATE_RE = /^rs1\.[A-Za-z0-9._-]+$/

const REFERRAL_CODE_RE = /^[A-Za-z0-9._-]{1,200}$/

export class InvalidReferralCodeError extends Error {
  constructor() {
    super("邀请码不合法：只允许 [A-Za-z0-9._-]{1,200}")
    this.name = "InvalidReferralCodeError"
    this.code = "invalid_code"
  }
}

export function buildInviteLoginUrl({ base = BASE, authorizeUrl, referralState } = {}) {
  const target = String(authorizeUrl ?? "")
  const state = String(referralState ?? "").trim()
  if (!REFERRAL_STATE_RE.test(state)) return target

  try {
    assertTrustedUrl(target)
  } catch {
    return target
  }

  let login
  try {
    login = new URL(INVITE_LOGIN_PATH, String(base))
    trustedUrlOf(login.toString())
  } catch {
    return target
  }
  login.searchParams.set("next", target)
  login.searchParams.set("referral_state", state)
  return login.toString()
}

function decodeHtmlEntities(value) {
  return String(value ?? "").replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|quot|apos|#39);/gi, (m, hex, dec, name) => {
    if (hex) {
      const n = Number.parseInt(hex, 16)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ""
    }
    if (dec) {
      const n = Number.parseInt(dec, 10)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ""
    }
    switch (String(name).toLowerCase()) {
      case "amp":
        return "&"
      case "quot":
        return '"'
      case "apos":
      case "#39":
        return "'"
      default:
        return m
    }
  })
}

export function parseReferralState(html) {
  const source = typeof html === "string" ? html : ""
  if (!source) return ""

  const hrefRe = /(?:\s|^)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi
  let m
  while ((m = hrefRe.exec(source)) !== null) {
    const href = decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim()
    if (!/^\/(?:login|register)(?:[?#]|$)/i.test(href)) continue

    let url
    try {
      url = new URL(href, "https://referral.invalid")
    } catch {
      continue
    }
    for (const [key, value] of url.searchParams) {
      if (key.toLowerCase() !== "referral_state") continue
      if (REFERRAL_STATE_RE.test(value)) return value
    }
  }
  return ""
}

export function referralShareUrl(base = BASE, code) {
  const c = String(code ?? "").trim()
  if (!REFERRAL_CODE_RE.test(c)) throw new InvalidReferralCodeError()

  try {
    const share = new URL(`${INVITE_SHARE_PREFIX}${c}`, String(base))
    return trustedUrlOf(share.toString()).toString()
  } catch (err) {
    throw new UntrustedUrlError("分享页 URL 不在可信 origin 上", {
      reason: err?.reason || "origin",
    })
  }
}

export async function fetchReferralState({ base = BASE, code, fetchImpl = globalThis.fetch, signal } = {}) {
  const c = String(code ?? "").trim()
  if (!REFERRAL_CODE_RE.test(c)) return { state: "", reason: "invalid_code", status: 0 }

  let shareUrl
  try {
    shareUrl = referralShareUrl(base, c)
  } catch {
    return { state: "", reason: "untrusted_origin", status: 0 }
  }

  if (signal?.aborted) return { state: "", reason: "aborted", status: 0 }

  const controller = new AbortController()
  let timedOut = false
  let callerAborted = false

  const onAbort = () => {
    callerAborted = true
    try {
      controller.abort(signal.reason)
    } catch {
      controller.abort()
    }
  }
  if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true })

  let rejectTimeout
  const timeoutPromise = new Promise((_, reject) => {
    rejectTimeout = reject
  })
  const timer = setTimeout(() => {
    timedOut = true
    try {
      controller.abort(new Error("invite_timeout"))
    } catch {
      controller.abort()
    }
    rejectTimeout(new Error("invite_timeout"))
  }, INVITE_FETCH_TIMEOUT_MS)
  if (typeof timer?.unref === "function") timer.unref()

  try {
    const res = await Promise.race([
      fetchImpl(shareUrl, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": OFFICIAL_UA, accept: "text/html" },
        signal: controller.signal,
      }),
      timeoutPromise,
    ])

    const status = Number(res?.status ?? 0)
    if (status >= 300 && status < 400) return { state: "", reason: "redirect", status }
    if (!(status >= 200 && status < 300)) return { state: "", reason: "http_error", status }

    const html = await res.text()
    const state = parseReferralState(html)
    return state ? { state, reason: "", status } : { state: "", reason: "no_state", status }
  } catch {
    if (timedOut) return { state: "", reason: "timeout", status: 0 }
    if (callerAborted) return { state: "", reason: "aborted", status: 0 }
    return { state: "", reason: "network", status: 0 }
  } finally {
    clearTimeout(timer)
    if (signal?.removeEventListener) signal.removeEventListener("abort", onAbort)
  }
}

