import { reconcileCheckin } from "./checkin.mjs"

export const DAILY_CLAIM_PATH = "/api/oauth/activities/daily-login/claim"

export const REWARDS_PATH = "/api/oauth/rewards"

export const REWARDS_DAILY_QUERY = "?type=daily_login"

export const CLAIM_BODY = {}

export const ACTIVITY_TZ_OFFSET_MINUTES = 480

export function dayKeyOf(now = Date.now(), offsetMinutes = ACTIVITY_TZ_OFFSET_MINUTES) {
  const shifted = new Date(Number(now) + Number(offsetMinutes) * 60_000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0")
  const d = String(shifted.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function claimIdempotencyKey(installationId, dayKey) {
  const id = String(installationId ?? "").trim()
  const day = String(dayKey ?? "").trim()
  if (!id) throw new TypeError("claimIdempotencyKey: installationId 必须是非空字符串")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new TypeError("claimIdempotencyKey: dayKey 必须是 YYYY-MM-DD")
  return `daily:${id}:${day}`
}

export function rewardsPath() {
  return `${REWARDS_PATH}${REWARDS_DAILY_QUERY}`
}

export function readRewards(body) {
  const value = body && typeof body === "object" ? body : {}
  const wallet = value.wallet && typeof value.wallet === "object" ? value.wallet : {}
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
  const campaigns = Array.isArray(value.campaigns) ? value.campaigns : []
  const campaignTotal = campaigns.reduce((sum, c) => sum + (num(c?.totalPoints) ?? 0), 0)
  const listed = Array.isArray(value.bills) ? value.bills : Array.isArray(value.items) ? value.items : Array.isArray(value.rewards) ? value.rewards : null
  const daily = value.daily && typeof value.daily === "object" ? value.daily : {}
  const serverDate = /^\d{4}-\d{2}-\d{2}$/.test(String(daily.server_date ?? "")) ? String(daily.server_date) : ""
  return {
    availablePoints: num(wallet.availablePoints),
    totalPoints: num(wallet.totalPoints),
    balancePoints: num(wallet.balancePoints),
    campaignTotal,
    bills: listed,
    serverDate,
    raw: value,
  }
}

export function dailyLoginReward(rewards, { now = Date.now, offsetMinutes = 480 } = {}) {
  const bills = Array.isArray(rewards) ? rewards : Array.isArray(rewards?.bills) ? rewards.bills : []
  if (bills.length === 0) return null
  const today = rewards?.serverDate || dayKeyOf(now(), offsetMinutes)
  for (const bill of bills) {
    if (!bill || typeof bill !== "object") continue
    const reason = String(bill.reasonCode ?? bill.reason_code ?? "")
    if (reason !== "daily_login") continue
    if (String(bill.status ?? "") !== "granted") continue
    const at = bill.grantedAt ?? bill.granted_at ?? ""
    if (!at) continue
    const ms = Date.parse(String(at))
    if (!Number.isFinite(ms)) continue
    if (dayKeyOf(ms, offsetMinutes) === today) return bill
  }
  return null
}

export function dailyLoginStreak(rewards, { now = Date.now, offsetMinutes = 480 } = {}) {
  const bills = Array.isArray(rewards) ? rewards : Array.isArray(rewards?.bills) ? rewards.bills : []
  if (bills.length === 0) return 0

  const days = new Set()
  for (const bill of bills) {
    if (!bill || typeof bill !== "object") continue
    if (String(bill.reasonCode ?? bill.reason_code ?? "") !== "daily_login") continue
    if (String(bill.status ?? "") !== "granted") continue
    const ms = Date.parse(String(bill.grantedAt ?? bill.granted_at ?? ""))
    if (!Number.isFinite(ms)) continue
    days.add(dayKeyOf(ms, offsetMinutes))
  }
  if (days.size === 0) return 0

  const DAY = 86_400_000
  const base = now()
  const from = days.has(dayKeyOf(base, offsetMinutes)) ? 0 : 1
  let streak = 0
  while (days.has(dayKeyOf(base - DAY * (from + streak), offsetMinutes))) streak++
  return streak
}

export function dailyLoginGranted(rewards, options) {
  return dailyLoginReward(rewards, options) !== null
}

export function classifyClaim({ status, body } = {}) {
  const code = String(body?.error?.code ?? body?.code ?? "")
  const message = String(body?.error?.message ?? body?.message ?? "")
  const s = Number(status)
  if (s === 200 || s === 201) return { outcome: "claimed", status: s, code, message }
  if (s === 409) return { outcome: "done", status: s, code, message }
  if (s === 401) return { outcome: "signIn", status: s, code, message }
  if (s === 402) return { outcome: "insufficient", status: s, code, message }
  if (s === 403) return { outcome: "forbidden", status: s, code, message }
  return { outcome: "failed", status: s, code, message }
}

export function createSingleFlight() {
  const inFlight = new Map()
  return {
    run(key, fn) {
      const k = String(key)
      if (inFlight.has(k)) return inFlight.get(k)
      const p = Promise.resolve()
        .then(fn)
        .finally(() => inFlight.delete(k))
      inFlight.set(k, p)
      return p
    },
    get size() {
      return inFlight.size
    },
  }
}

export function createDailyActivity({
  request,
  now = () => Date.now(),
  offsetMinutes = ACTIVITY_TZ_OFFSET_MINUTES,
  flight = createSingleFlight(),
} = {}) {
  if (typeof request !== "function") throw new TypeError("createDailyActivity: request 必须是函数")

  function signOf(installation, idempotencyKey) {
    if (!installation?.installationId) return null
    if (typeof installation.sign !== "function") return null
    return { installationId: String(installation.installationId), sign: installation.sign, idempotencyKey }
  }

  async function status(auth, installation) {
    const sign = signOf(installation, `status:${installation?.installationId ?? ""}:${dayKeyOf(now(), offsetMinutes)}`)
    if (!sign) return { outcome: "inactive", reason: "device_not_registered", rewards: null }
    try {
      const res = await request({ path: rewardsPath(), method: "GET", auth, sign })
      const rewards = readRewards(res.body)
      return { outcome: "ok", rewards, status: res.status }
    } catch (error) {
      return { outcome: "failed", reason: String(error?.code ?? error?.name ?? "error"), message: String(error?.message ?? "") }
    }
  }

  async function claim(auth, installation) {
    if (!installation?.installationId) return { outcome: "inactive", reason: "device_not_registered" }
    const localDayKey = dayKeyOf(now(), offsetMinutes)
    const localSign = signOf(installation, claimIdempotencyKey(installation.installationId, localDayKey))
    if (!localSign) return { outcome: "inactive", reason: "device_not_registered" }

    return flight.run(localSign.idempotencyKey, async () => {
      const before = await status(auth, installation)
      const dayKey = before?.rewards?.serverDate || localDayKey
      const sign = dayKey === localDayKey
        ? localSign
        : signOf(installation, claimIdempotencyKey(installation.installationId, dayKey))
      const res = await request({
        path: DAILY_CLAIM_PATH,
        method: "POST",
        auth,
        body: CLAIM_BODY,
        sign,
      }).catch((error) => ({ status: Number(error?.status ?? 0), body: { error: { code: error?.code, message: error?.message } } }))

      const verdict = classifyClaim(res)
      if (verdict.outcome === "signIn") return verdict
      if (verdict.outcome !== "claimed") return { ...verdict, dayKey }

      const after = await status(auth, installation)
      const beforeBills = before?.rewards?.bills ?? null
      const afterBills = after?.rewards?.bills ?? null
      let credit = 0
      let message = ""
      if (afterBills && beforeBills) {
        const diff = reconcileCheckin({ before: beforeBills, after: afterBills, pointsOf: (b) => b?.points ?? b?.amount })
        credit = diff.credit
        message = diff.message
      } else if (Number.isFinite(after?.rewards?.availablePoints) && Number.isFinite(before?.rewards?.availablePoints)) {
        credit = Math.max(0, after.rewards.availablePoints - before.rewards.availablePoints)
        message = credit > 0 ? `今日签到 +${credit}` : "已领取"
      } else {
        message = "已领取（上游未给可核对的账单）"
      }
      return { outcome: "claimed", dayKey, credit, message, status: verdict.status }
    })
  }

  return { status, claim, dayKey: () => dayKeyOf(now(), offsetMinutes) }
}
