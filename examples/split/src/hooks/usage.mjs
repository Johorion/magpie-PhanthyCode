export function makeUsage(c) {
  return async function usage(getAuth ) {
    const auth = await getAuth()
    if (!auth) return { error: "未登录", windows: [] }

    try {
      const u = await c.fetchUsage(auth)

      return {
        plan: u.plan,
        user: u.user,
        balance: u.balance,
        renew: "auto",
        until: u.until,

        windows: [
          {
            name: "积分",
            used: u.percentUsed,
            display: `${u.used} / ${u.total} 积分`,
            amount: u.used,
            limit: u.total,
            unit: "积分",
            resetsAt: u.resetsAt,
            aside: false,
          },
        ],

      }
    } catch (e) {
      return { error: String(e?.message ?? e), windows: [] }
    }
  }
}
