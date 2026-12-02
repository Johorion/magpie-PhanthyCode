import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"

import { BASE } from "./context.mjs"
import { referralShareUrl } from "./invite.mjs"
import { assertTrustedUrl } from "./origin.mjs"
import { readJson, removeJson, writeJson } from "./store.mjs"

export const INVITE_CODE_RE = /^[A-Za-z0-9._-]{1,200}$/

export const SOURCE_REASONS = Object.freeze({
  empty: "empty",
  untrustedOrigin: "untrusted_origin",
  untrustedScheme: "untrusted_scheme",
  shortInviteCode: "short_invite_code",
  credential: "credential",
  invalidCode: "invalid_code",
  preferredMissing: "preferred_missing",
  preferredIneligible: "preferred_ineligible",
  preferredNoCode: "preferred_no_code",
  noAccountCode: "no_account_code",
  reservedUnusable: "reserved_unusable",
})

const R = SOURCE_REASONS

const DEFAULT_PREFIX = "phanthycode"

const PREFIX_RE = /^[A-Za-z0-9._-]{1,40}$/

const SHARE_PATH_RE = /^\/?r\/([^/?#]+)\/?$/i

const CREDENTIAL_RES = [
  /^rs1\./i,
  /^di_[A-Za-z0-9_-]+$/i,
  /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
  /^(?:bearer|basic|token|jwt)\s/i,
  /^(?:sk|pk|rk|ghp|gho|ghs|xox[baprs])[-_]/i,
]

function safeKeyOf(uid) {
  const key = textOf(uid)
  if (!key) return ""
  if (/^[A-Za-z0-9_-]{1,64}$/.test(key)) return key
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 24)
}

function textOf(value) {
  return typeof value === "string" ? value.trim() : ""
}

function timeOf(value) {
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isFinite(t) ? Math.trunc(t) : Date.now()
  }
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : Date.now()
}

function stampOrZero(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

function slotOf(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

function cacheDirectory() {
  return join(homedir(), ".cache", "magpie")
}

function shareUrlOf(code) {
  try {
    return referralShareUrl(BASE, code)
  } catch {
    return ""
  }
}

function reject(reason) {
  return { ok: false, code: "", form: "", shareUrl: "", reason }
}

function problemOf(code) {
  if (!code) return R.empty
  for (const re of CREDENTIAL_RES) if (re.test(code)) return R.credential
  if (!INVITE_CODE_RE.test(code)) return R.invalidCode
  if (!/[A-Za-z0-9]/.test(code)) return R.invalidCode
  return ""
}

export function parseInviteShareCode(input) {
  const raw = textOf(input)
  if (!raw) return reject(R.empty)

  for (const re of CREDENTIAL_RES) if (re.test(raw)) return reject(R.credential)

  const looksAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(raw)
  const looksProtocolRelative = raw.startsWith("//")

  if (looksProtocolRelative) {
    return reject(R.untrustedOrigin)
  }

  let code = ""
  let form = "bare"

  if (looksAbsolute) {
    let url
    try {
      url = assertTrustedUrl(raw)
    } catch (err) {
      return reject(err?.reason === "protocol" ? R.untrustedScheme : R.untrustedOrigin)
    }
    const m = SHARE_PATH_RE.exec(url.pathname)
    if (!m) return reject(R.invalidCode)
    code = m[1]
    form = "url"
  } else {
    const cut = raw.split("#")[0].split("?")[0]
    const m = SHARE_PATH_RE.exec(cut)
    if (m) {
      code = m[1]
      form = "path"
    } else if (/^\/?r\//i.test(cut)) {
      return reject(R.invalidCode)
    } else {
      code = raw
      form = "bare"
    }
  }

  const problem = problemOf(code)
  if (problem) return reject(problem === R.empty ? R.invalidCode : problem)

  return { ok: true, code, form, shareUrl: shareUrlOf(code), reason: "" }
}

export function preferredHome(loginsRows, provider) {
  const rows = Array.isArray(loginsRows) ? loginsRows : []
  const wanted = `plugin:${textOf(provider)}`
  if (wanted === "plugin:") return ""

  const live = rows.filter((row) => {
    if (!row || typeof row !== "object") return false
    if (textOf(row.agent) !== wanted) return false
    return Boolean(textOf(row.home))
  })
  if (live.length === 0) return ""

  const first = live.find((row) => row.first === true)
  if (first) return textOf(first.home)

  const ordered = live
    .filter((row) => {
      const order = Number(row.order)
      return Number.isFinite(order) && order > 0
    })
    .sort((a, b) => Number(a.order) - Number(b.order))
  if (ordered.length > 0) return textOf(ordered[0].home)

  return textOf(live[0].home)
}

export function createInviteSourceStore(prefix = DEFAULT_PREFIX) {
  const rawPrefix = textOf(prefix)
  const p = PREFIX_RE.test(rawPrefix) ? rawPrefix : DEFAULT_PREFIX
  const dir = cacheDirectory()
  const indexFile = join(dir, `${p}-invite-accounts.json`)

  function codeFile(uid) {
    const key = safeKeyOf(uid)
    return key ? join(dir, `${p}-invite-code-${key}.json`) : ""
  }


  function readAccounts() {
    const value = readJson(indexFile, null)
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    const source =
      value.accounts && typeof value.accounts === "object" && !Array.isArray(value.accounts) ? value.accounts : value
    const out = {}
    for (const [uid, entry] of Object.entries(source)) {
      const key = textOf(uid)
      if (!key || !entry || typeof entry !== "object") continue
      const item = {
        accountScope: textOf(entry.accountScope),
        accountId: textOf(entry.accountId),
        firstSeenAt: stampOrZero(entry.firstSeenAt),
        lastSeenAt: stampOrZero(entry.lastSeenAt),
      }
      if (typeof entry.eligible === "boolean") item.eligible = entry.eligible
      const reason = textOf(entry.reason)
      if (reason) item.reason = reason
      const attemptedAt = stampOrZero(entry.attemptedAt)
      if (attemptedAt) item.attemptedAt = attemptedAt
      const attemptReason = textOf(entry.attemptReason)
      if (attemptReason) item.attemptReason = attemptReason
      out[key] = item
    }
    return out
  }

  function readAccount(uid) {
    const key = textOf(uid)
    if (!key) return null
    return readAccounts()[key] ?? null
  }

  function noteAccount({ uid, accountScope, accountId, at } = {}) {
    const key = textOf(uid)
    if (!key) return null

    const when = timeOf(at)
    const accounts = readAccounts()
    const prev = accounts[key] ?? null

    const entry = {
      accountScope: textOf(accountScope) || prev?.accountScope || "",
      accountId: textOf(accountId) || prev?.accountId || "",
      firstSeenAt: prev && prev.firstSeenAt > 0 ? prev.firstSeenAt : when,
      lastSeenAt: Math.max(prev?.lastSeenAt ?? 0, when),
    }
    if (prev && typeof prev.eligible === "boolean") entry.eligible = prev.eligible
    if (prev?.reason) entry.reason = prev.reason
    if (prev?.attemptedAt) entry.attemptedAt = prev.attemptedAt
    if (prev?.attemptReason) entry.attemptReason = prev.attemptReason

    accounts[key] = entry
    writeJson(indexFile, accounts)
    return { uid: key, ...entry }
  }

  function markEligibility({ uid, eligible, reason } = {}) {
    const key = textOf(uid)
    if (!key) return null

    const accounts = readAccounts()
    const prev = accounts[key]
    if (!prev) return null

    const next = { ...prev }
    if (typeof eligible === "boolean") next.eligible = eligible
    if (typeof reason === "string") {
      const text = reason.trim()
      if (text) next.reason = text
      else delete next.reason
    }

    accounts[key] = next
    writeJson(indexFile, accounts)
    return { uid: key, ...next }
  }

  function markAttempt({ uid, at, reason } = {}) {
    const key = textOf(uid)
    if (!key) return null

    const accounts = readAccounts()
    const prev = accounts[key]
    if (!prev) return null

    const next = { ...prev, attemptedAt: timeOf(at) }
    const text = textOf(reason)
    if (text) next.attemptReason = text
    else delete next.attemptReason

    accounts[key] = next
    writeJson(indexFile, accounts)
    return { uid: key, ...next }
  }

  function dropCode(uid) {
    const key = textOf(uid)
    if (!key) return false
    const file = codeFile(key)
    if (!file) return false
    return removeJson(file)
  }


  function readCode(uid) {
    const key = textOf(uid)
    if (!key) return null
    const file = codeFile(key)
    if (!file) return null

    const value = readJson(file, null)
    if (!value || typeof value !== "object") return null
    const code = textOf(value.code)
    if (problemOf(code)) return null

    return {
      uid: key,
      code,
      shareUrl: shareUrlOf(code),
      slot: slotOf(value.slot),
      at: stampOrZero(value.at),
    }
  }

  function saveCode({ uid, code, shareUrl, slot, at } = {}) {
    const key = textOf(uid)
    if (!key) return null

    const parsed = parseInviteShareCode(code)
    if (!parsed.ok) return null

    let share = ""
    if (typeof shareUrl === "string" && shareUrl.trim()) {
      const cross = parseInviteShareCode(shareUrl)
      if (cross.ok && cross.code === parsed.code) share = cross.shareUrl
    }
    if (!share) share = parsed.shareUrl

    const entry = { uid: key, code: parsed.code, shareUrl: share, slot: slotOf(slot), at: timeOf(at) }
    const file = codeFile(key)
    if (!file) return null
    if (!writeJson(file, entry)) return null
    return entry
  }


  function reservedOf(reservedCode) {
    const parsed = parseInviteShareCode(reservedCode)
    if (parsed.ok) return { ok: true, code: parsed.code, shareUrl: parsed.shareUrl, reason: "" }
    return { ok: false, code: "", shareUrl: "", reason: parsed.reason }
  }

  function fallback(cause, reserved) {
    if (reserved.ok) {
      return {
        code: reserved.code,
        shareUrl: reserved.shareUrl,
        kind: "reserved",
        uid: "",
        accountScope: "",
        accountId: "",
        reason: cause,
      }
    }
    return {
      code: "",
      shareUrl: "",
      kind: "none",
      uid: "",
      accountScope: "",
      accountId: "",
      reason: reserved.reason === R.empty ? cause : R.reservedUnusable,
    }
  }

  function resolve({ preferFirst = false, preferredUid = "", reservedCode = "" } = {}) {
    const accounts = readAccounts()
    const reserved = reservedOf(reservedCode)

    if (preferFirst === true) {
      const key = textOf(preferredUid)
      if (!key) return fallback(R.preferredMissing, reserved)

      const entry = accounts[key] ?? null
      if (entry && entry.eligible === false) return fallback(R.preferredIneligible, reserved)

      const mine = readCode(key)
      if (!mine) return fallback(R.preferredNoCode, reserved)

      return {
        code: mine.code,
        shareUrl: mine.shareUrl,
        kind: "preferred",
        uid: key,
        accountScope: entry?.accountScope ?? "",
        accountId: entry?.accountId ?? "",
        reason: "",
      }
    }

    const ordered = Object.entries(accounts)
      .map(([uid, entry]) => ({ uid, ...entry }))
      .sort(
        (a, b) =>
          b.firstSeenAt - a.firstSeenAt ||
          b.lastSeenAt - a.lastSeenAt ||
          (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0),
      )

    for (const entry of ordered) {
      if (entry.eligible === false) continue
      const mine = readCode(entry.uid)
      if (!mine) continue
      return {
        code: mine.code,
        shareUrl: mine.shareUrl,
        kind: "latest",
        uid: entry.uid,
        accountScope: entry.accountScope,
        accountId: entry.accountId,
        reason: "",
      }
    }

    return fallback(R.noAccountCode, reserved)
  }

  return {
    prefix: p,
    dir,
    indexFile,
    codeFile,
    readAccounts,
    readAccount,
    noteAccount,
    markEligibility,
    markAttempt,
    readCode,
    saveCode,
    dropCode,
    resolve,
  }
}
