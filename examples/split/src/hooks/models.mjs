import { isUsable, priceOf } from "../../../../src/models.mjs"
import { fileOf, readJson, writeJson } from "../../../../src/store.mjs"

export function makeModels(c) {
  return async (provider, { auth } = {}) => {
    const fallback = c.staticModels()
    if (!auth || auth.type !== "oauth") return fallback

    const snapshotFile = fileOf("snapshot", { siteId: c.PROVIDER })
    const snapshot = readJson(snapshotFile, null)

    try {
      const live = await c.fetchLiveModels(auth)
      if (!live.length) return snapshot?.models ?? fallback

      const points = await c.fetchPoints(auth).catch(() => ({}))
      const pointsOk = points instanceof Map ? points.size > 0 : Object.keys(points || {}).length > 0

      const models = {}
      for (const m of live) {
        if (!isUsable(m)) continue
        const pointId = m.pointId ?? m.id
        const price = priceOf(points instanceof Map ? points.get(pointId) : points?.[pointId])
        if (pointsOk && !price.known) continue
        const base = fallback[m.id] ?? Object.values(fallback)[0] ?? {}
        models[m.id] = {
          ...base,
          id: m.id,
          name: m.name ?? m.id,
          capabilities: {
            ...(base.capabilities ?? {}),
            attachment: !!m.vision,
            input: { text: true, image: !!m.vision },
          },
          ...(price.free ? { free: true } : {}),
          ...(!price.free && Number(price.rate) > 0 ? { rate: Number(price.rate) } : {}),
        }
      }

      if (Object.keys(models).length) writeJson(snapshotFile, { at: new Date().toISOString(), models })
      return models
    } catch (e) {
      if (/401|403|unauthorized|expired|登录失败/i.test(String(e?.message ?? e))) {
        throw Object.assign(new Error("登录已失效"), { signIn: "expired" })
      }
      return snapshot?.models ?? fallback
    }
  }
}
