import { PROVIDER, PROVIDER_NAME, BASE, SDK, ICON, REFRESH_LEAD_MS, staticModels } from "../../src/context.mjs"
import { catalogEntries } from "../../src/catalog.mjs"
import { fetchCatalog, fetchUsage as fetchCloudUsage, fetchWallet } from "../../src/phanthy-api.mjs"
import { makeConfig } from "./src/hooks/config.mjs"
import { makeModels } from "./src/hooks/models.mjs"
import { makeUsage } from "./src/hooks/usage.mjs"

function contextOf(options = {}) {
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : globalThis.fetch
  return {
    PROVIDER,
    PROVIDER_NAME,
    BASE,
    SDK,
    ICON,
    staticModels,

    async fetchLiveModels(auth) {
      const catalog = await fetchCatalog(auth, { fetchImpl })
      const { models } = catalogEntries(catalog)
      return Object.values(models).map((m) => ({
        id: m.id,
        name: m.name,
        vision: m.capabilities?.input?.image === true,
      }))
    },

    async fetchPoints(_auth) {
      return {}
    },

    async fetchUsage(auth) {
      const [usage, wallet] = await Promise.all([
        fetchCloudUsage(auth, { fetchImpl }),
        fetchWallet(auth, { fetchImpl }),
      ])
      const total = Number(wallet?.wallet?.total_points)
      const available = Number(wallet?.wallet?.available_points)
      const known = Number.isFinite(total) && Number.isFinite(available) && total > 0
      return {
        plan: String(usage?.plan?.name ?? ""),
        until: String(usage?.plan?.expires_at ?? ""),
        used: known ? Math.max(0, total - available) : 0,
        total: known ? total : 0,
        percentUsed: known ? Math.min(100, ((total - available) / total) * 100) : 0,
        resetsAt: "",
      }
    },
  }
}

export const PhanthyCodeAuthPlugin = async (_ctx, _options = {}) => {
  const c = contextOf(_options)

  return {
    config: makeConfig(c),

    auth: {
      provider: c.PROVIDER,
      icon: c.ICON,
      maxConcurrency: 4,
      refreshLead: REFRESH_LEAD_MS,

      usage: makeUsage(c),

    },

    provider: {
      id: c.PROVIDER,
      models: makeModels(c),
    },

  }
}
