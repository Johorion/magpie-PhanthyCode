export function billKey(item) {
  return String(item?.bill_id || item?.biz_id || `${item?.created_at ?? ''}:${item?.points ?? 0}:${item?.event_name ?? ''}`)
}

function positivePoints(value) {
  return Math.max(0, Math.floor(Number(value) || 0))
}

export function isPositiveGrant(item) {
  return positivePoints(item?.points) > 0
}

export function reconcileCheckin({
  before,
  after,
  keyOf = billKey,
  pointsOf = item => item?.points,
  extraCredit = 0,
  extraName = '额外奖励',
  hasRewardBill = item => String(item?.biz_type ?? '') === 'reward_grant'
}) {
  const extra = positivePoints(extraCredit)

  if (before == null) {
    if (extra > 0) {
      return {
        outcome: 'claimed',
        credit: extra,
        message: `${extraName} +${extra}`,
        names: [extraName]
      }
    }
    return { outcome: 'done', credit: 0, message: '今日已签到' }
  }

  const seen = new Set((Array.isArray(before) ? before : []).map(item => String(keyOf(item))))
  const names = []
  let credit = 0
  let hasNewRewardBill = false

  for (const item of Array.isArray(after) ? after : []) {
    const points = positivePoints(pointsOf(item))
    if (points <= 0) continue

    const key = String(keyOf(item))
    if (seen.has(key)) continue
    seen.add(key)

    credit += points
    if (hasRewardBill(item)) hasNewRewardBill = true

    const name = String(item?.event_name || '积分发放')
    if (!names.includes(name)) names.push(name)
  }

  if (extra > 0 && !hasNewRewardBill) {
    credit += extra
    if (!names.includes(extraName)) names.push(extraName)
  }

  if (credit <= 0) {
    return { outcome: 'done', credit: 0, message: '今日已签到' }
  }

  return {
    outcome: 'claimed',
    credit,
    message: `${names.join(' + ') || '今日积分'} +${credit}`,
    ...(names.length > 0 ? { names } : {}),
    ...(hasNewRewardBill ? { hasNewRewardBill: true } : {})
  }
}
