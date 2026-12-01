import { fetchUsageSummary, fetchWallet } from "./phanthy-api.mjs"
import { toIso, usage as buildUsage, usageWindow } from "./quota.mjs"

export const PLAN_TZ_OFFSET = "+08:00"

export function formatPoints(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value ?? "")
  return n.toLocaleString("zh-CN")
}

function finiteOf(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function dayOf(iso) {
  try {
    return new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" })
  } catch {
    return String(iso ?? "")
  }
}

export async function buildUsageReport({
  auth,
  fetchImpl,
  key = "",
  walletCache = null,
  summaryCache = null,
} = {}) {
  const cacheKey = String(key ?? "")
  const walletTask =
    walletCache && cacheKey
      ? walletCache.readSWR(cacheKey, () => fetchWallet(auth, { fetchImpl }), { timeoutMs: 10_000 })
      : fetchWallet(auth, { fetchImpl })
  const summaryTask =
    summaryCache && cacheKey
      ? summaryCache.readSWR(cacheKey, () => fetchUsageSummary(auth, { fetchImpl }), { timeoutMs: 10_000 })
      : fetchUsageSummary(auth, { fetchImpl })

  const [walletResult, summaryResult] = await Promise.allSettled([walletTask, summaryTask])

  const allFailed = walletResult.status === "rejected" && summaryResult.status === "rejected"
  if (allFailed) throw walletResult.reason

  const walletBody = walletResult.status === "fulfilled" ? walletResult.value : null
  const summaryBody = summaryResult.status === "fulfilled" ? summaryResult.value : null

  const wallet = walletBody?.wallet ?? null
  const available = finiteOf(wallet?.availablePoints, wallet?.available_points)
  const total = finiteOf(wallet?.totalPoints, wallet?.total_points)
  const reserved = finiteOf(wallet?.reservedPoints, wallet?.reserved_points)

  const expiring = finiteOf(wallet?.expiringWithin30Days, wallet?.expiring_within_30_days)
  const nextExpiryRaw = wallet?.nextExpiry ?? wallet?.next_expiry
  const runsOutAt = nextExpiryRaw ? toIso(nextExpiryRaw, "runsOutAt", { offset: PLAN_TZ_OFFSET }) : undefined
  const hasExpiring = expiring !== undefined && expiring > 0 && Boolean(runsOutAt)

  const windows = []

  if (available !== undefined && total !== undefined && total > 0) {
    const notes = []
    if (reserved !== undefined && reserved > 0) notes.push(`任务预留 ${formatPoints(reserved)}`)
    if (hasExpiring) notes.push(`${formatPoints(expiring)} 将于 ${dayOf(runsOutAt)} 到期`)
    windows.push(
      usageWindow({
        name: "积分余额",
        amount: Math.max(0, total - available),
        limit: total,
        unit: "积分",
        display: [`${formatPoints(available)} / ${formatPoints(total)}`, ...notes].join(" · "),
        ...(hasExpiring ? { runsOutAt, runsOut: expiring } : {}),
      }),
    )
  } else if (available !== undefined) {
    windows.push(
      usageWindow({
        name: "积分余额",
        balance: available,
        unit: "积分",
        display: formatPoints(available),
        ...(hasExpiring ? { runsOutAt, runsOut: expiring } : {}),
      }),
    )
  }

  const planName = String(summaryBody?.plan?.name ?? "").trim()
  const planExpires = summaryBody?.plan?.expires_at

  if (windows.length === 0) {
    return { error: "额度接口没有返回可用的余额数据", windows: [] }
  }

  return buildUsage({
    plan: planName || undefined,
    until: planExpires ? toIso(planExpires, "until", { offset: PLAN_TZ_OFFSET }) : undefined,
    windows,
  })
}
