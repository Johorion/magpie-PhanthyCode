import { TIMEOUT } from "./api.mjs"
import { BASE } from "./context.mjs"
import { identityPrivateKey } from "./device-key.mjs"
import { INVITE_SHARE_PREFIX, referralShareUrl as deriveShareUrl } from "./invite.mjs"
import { installationIdFromPublicKey } from "./installation-id.mjs"
import { trustedUrlOf } from "./origin.mjs"
import { request } from "./phanthy-api.mjs"
import { randomNonce, signCanonical, timestampNow } from "./proof.mjs"
import { isRegistrationBlocked } from "./production-auth.mjs"

export const REFERRAL_ME_PATH = "/api/oauth/referrals/me"

export const REFERRAL_CODE_PATH = "/api/oauth/referrals/code"

export const REFERRAL_CODE_PREFIX = "referral-code"

export const REFERRAL_SHARE_PREFIX = INVITE_SHARE_PREFIX

export const REFERRAL_CODE_BODY = Object.freeze({})

export const REFERRAL_TIMEOUT_MS = TIMEOUT.short

const UPSTREAM_ERROR_CODES = new Set([
  "desktop_installation_required",
  "missing_login",
  "invalid_desktop_signature",
  "idempotency_key_required",
  "desktop_installation_conflict",
  "dependency_unavailable",
])

const INVITE_CODE_RE = /^[A-Za-z0-9._-]{1,64}$/

const REFERRAL_CODE_RE = /^[A-Za-z0-9._-]{1,200}$/

function numOf(value) {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function textOf(value) {
  return value === null || value === undefined ? "" : String(value)
}

function nowMs(now) {
  const raw = typeof now === "function" ? now() : now === undefined ? Date.now() : now
  const ms = Number(raw)
  if (!Number.isFinite(ms) || ms <= 0) throw new TypeError("referrals: now 必须是正数毫秒时间")
  return Math.trunc(ms)
}

function slotOf(value) {
  if (Number.isInteger(value) && value > 0) return value
  if (typeof value === "string" && /^\d{1,9}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isInteger(n) && n > 0 ? n : null
  }
  return null
}

function derivedShareUrlOf(code) {
  try {
    return deriveShareUrl(BASE, code)
  } catch {
    return ""
  }
}

function normalizeReferralCode(value) {
  const code = typeof value === "string" ? value.trim() : ""
  if (!REFERRAL_CODE_RE.test(code)) return ""
  return derivedShareUrlOf(code) ? code : ""
}

function normalizeInviteCode(value) {
  const text = typeof value === "string" ? value.trim() : ""
  return INVITE_CODE_RE.test(text) ? text : ""
}

export function trustedShareUrl(code, shareUrl = "") {
  const c = normalizeReferralCode(code)
  if (!c) return ""
  const derived = derivedShareUrlOf(c)
  if (!derived) return ""

  const candidate = textOf(shareUrl).trim()
  if (!candidate) return derived
  try {
    const url = trustedUrlOf(candidate)
    if (url.pathname === `${REFERRAL_SHARE_PREFIX}${c}`) return url.toString()
  } catch {
  }
  return derived
}

export function readReferralMe(body) {
  const value = body && typeof body === "object" && !Array.isArray(body) ? body : {}
  const referral = value.referral && typeof value.referral === "object" ? value.referral : {}
  return {
    schemaVersion: numOf(value.schema_version),
    programStatus: textOf(referral.program_status),
    eligible: referral.eligible_to_invite === true,
    eligibilityReason:
      referral.eligibility_reason === null || referral.eligibility_reason === undefined
        ? null
        : textOf(referral.eligibility_reason),
    rewardPoints: numOf(referral.reward_points),
    rewardTiers: Array.isArray(referral.reward_tiers)
      ? referral.reward_tiers.map((v) => numOf(v)).filter((v) => v !== null)
      : [],
    tierGrantedCount: numOf(referral.tier_granted_count),
    tierAllocatedCount: numOf(referral.tier_allocated_count),
    nextRewardPoints: numOf(referral.next_reward_points),
    dailyLimit: numOf(referral.daily_limit),
    totalLimit: numOf(referral.total_limit),
    remainingSlots: numOf(referral.remaining_slots),
  }
}

function readSlot(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null
  const slot = slotOf(entry.slot)
  if (slot === null) return null
  const code = normalizeReferralCode(entry.code)
  if (!code) return null
  return {
    slot,
    code,
    inviteCode: normalizeInviteCode(entry.invite_code),
    shareUrl: trustedShareUrl(code, entry.share_url),
  }
}

export function readReferralCode(body) {
  const value = body && typeof body === "object" && !Array.isArray(body) ? body : {}
  const code = normalizeReferralCode(value.code)
  const slots = []
  if (Array.isArray(value.codes)) {
    for (const raw of value.codes) {
      const slot = readSlot(raw)
      if (slot) slots.push(slot)
    }
  }
  return {
    schemaVersion: numOf(value.schema_version),
    code,
    inviteCode: normalizeInviteCode(value.invite_code),
    shareUrl: code ? trustedShareUrl(code, value.share_url) : "",
    slots,
  }
}

export function pickPrimarySlot(codes) {
  if (!Array.isArray(codes)) return null
  let best = null
  let bestSlot = Infinity
  for (const entry of codes) {
    if (!entry || typeof entry !== "object") continue
    const slot = slotOf(entry.slot)
    if (slot === null) continue
    if (!normalizeReferralCode(entry.code)) continue
    if (slot < bestSlot) {
      best = entry
      bestSlot = slot
    }
  }
  return best
}

export function referralCodeIdempotencyKey(installationId, now = Date.now) {
  const id = typeof installationId === "string" ? installationId.trim() : ""
  if (!id) throw new TypeError("referralCodeIdempotencyKey: installationId 必须是非空字符串")
  return `${REFERRAL_CODE_PREFIX}:${id}:${nowMs(now)}`
}

export function classifyReferralError({ status, body } = {}) {
  const rawStatus = Number(status)
  const s = Number.isFinite(rawStatus) ? Math.trunc(rawStatus) : 0
  const rawCode = body && typeof body === "object" ? body?.error?.code : ""
  const upstream = typeof rawCode === "string" && UPSTREAM_ERROR_CODES.has(rawCode.trim()) ? rawCode.trim() : ""

  if (s >= 200 && s < 300) return { failure: "invalid_response", status: s }

  switch (s) {
    case 0:
      return { failure: "network", status: 0 }
    case 400:
      return { failure: "invalid_request", status: s }
    case 401:
      if (upstream === "desktop_installation_required") return { failure: "device_required", status: s }
      if (upstream === "missing_login") return { failure: "missing_login", status: s }
      if (upstream === "invalid_desktop_signature") return { failure: "signature_invalid", status: s }
      if (upstream === "idempotency_key_required") return { failure: "idempotency_required", status: s }
      return { failure: "unauthorized", status: s }
    case 404:
      return { failure: "not_supported", status: s }
    case 409:
      return { failure: "conflict", status: s }
    case 429:
      return { failure: "rate_limited", status: s }
    case 503:
      return upstream === "dependency_unavailable"
        ? { failure: "idempotency_required", status: s }
        : { failure: "unavailable", status: s }
    default:
      return s >= 500 ? { failure: "unavailable", status: s } : { failure: "http_error", status: s }
  }
}

function failedResult(error) {
  const { failure, status } = classifyReferralError({ status: error?.status, body: error?.body })
  return { ok: false, reason: "failed", failure, status }
}

export function isDeviceRegistered(record) {
  if (!record || typeof record !== "object") return false
  if (!record.installationId || !record.accountScope || !record.registeredAt) return false
  try {
    return record.installationId === installationIdFromPublicKey(record.publicKey)
  } catch {
    return false
  }
}

export async function fetchReferralMe(auth, { fetchImpl, signal, timeout = REFERRAL_TIMEOUT_MS } = {}) {
  try {
    const body = await request({
      path: REFERRAL_ME_PATH,
      method: "GET",
      auth,
      fetchImpl,
      signal,
      timeout,
    })
    return { ok: true, me: readReferralMe(body) }
  } catch (error) {
    return failedResult(error)
  }
}

export async function fetchReferralCode(
  auth,
  { record, fetchImpl, signal, now, idempotencyAt, nonce, timeout = REFERRAL_TIMEOUT_MS, me: providedMe } = {},
) {
  if (!isDeviceRegistered(record)) return { ok: false, reason: "device_required" }

  let at
  try {
    at = nowMs(now)
  } catch {
    return { ok: false, reason: "failed", failure: "internal", status: 0 }
  }

  if (isRegistrationBlocked(record, () => at)) {
    return { ok: false, reason: "failed", failure: "conflict", status: 409 }
  }

  let me = providedMe
  if (!me) {
    const meResult = await fetchReferralMe(auth, { fetchImpl, signal, timeout })
    if (!meResult.ok) return meResult
    me = meResult.me
  }

  if (me.eligible !== true) {
    return { ok: false, reason: "ineligible", eligibilityReason: me.eligibilityReason, me }
  }

  let idempotencyKey
  let privateKey
  try {
    const keyAt = idempotencyAt === undefined ? at : nowMs(idempotencyAt)
    idempotencyKey = referralCodeIdempotencyKey(record.installationId, keyAt)
    privateKey = identityPrivateKey(record)
  } catch {
    return { ok: false, reason: "failed", failure: "internal", status: 0 }
  }

  let body
  try {
    body = await request({
      path: REFERRAL_CODE_PATH,
      method: "POST",
      auth,
      body: REFERRAL_CODE_BODY,
      timeout,
      fetchImpl,
      signal,
      sign: {
        installationId: record.installationId,
        idempotencyKey,
        timestamp: timestampNow(() => at),
        nonce: nonce ?? randomNonce(),
        sign: (canonical) => signCanonical(privateKey, canonical),
      },
    })
  } catch (error) {
    return failedResult(error)
  }

  const parsed = readReferralCode(body)
  const primary =
    pickPrimarySlot(parsed.slots) ??
    (parsed.code
      ? { slot: 1, code: parsed.code, inviteCode: parsed.inviteCode, shareUrl: parsed.shareUrl }
      : null)
  if (!primary) return { ok: false, reason: "failed", failure: "no_code", status: 200 }

  const sameAsTop = parsed.code === primary.code
  const shareUrl = (sameAsTop && parsed.shareUrl) || primary.shareUrl || trustedShareUrl(primary.code)

  return {
    ok: true,
    code: primary.code,
    inviteCode: primary.inviteCode || (sameAsTop ? parsed.inviteCode : ""),
    shareUrl,
    slot: primary.slot,
    slots: parsed.slots,
    me,
  }
}
