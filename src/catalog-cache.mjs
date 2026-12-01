import { fileOf, readJson as readJsonFile, writeJson as writeJsonFile } from "./store.mjs"

export function catalogFile(account, { siteId = "phanthycode" } = {}) {
  return fileOf("catalog", { siteId, account })
}

export function createCatalogCache({
  ttlMs = 10 * 60_000,
  failTtlMs = 30_000,
  now = Date.now,
  siteId = "phanthycode",
  readJson = readJsonFile,
  writeJson = writeJsonFile,
} = {}) {
  const memory = new Map()
  const inflight = new Map()

  const fresh = (entry) => {
    if (!entry) return false
    const age = now() - entry.at
    return entry.ok ? age < ttlMs : age < failTtlMs
  }

  return {
    async read(key, compute) {
      const id = String(key)
      const hit = memory.get(id)
      if (fresh(hit)) {
        if (hit.ok) return hit.value
        throw hit.error
      }
      const running = inflight.get(id)
      if (running) return running

      const task = (async () => {
        try {
          const value = await compute()
          memory.set(id, { ok: true, value, at: now() })
          writeJson(catalogFile(id, { siteId }), { schemaVersion: 1, savedAt: now(), models: value })
          return value
        } catch (error) {
          memory.set(id, { ok: false, error, at: now() })
          throw error
        } finally {
          inflight.delete(id)
        }
      })()
      inflight.set(id, task)
      return task
    },

    lastSnapshot(key) {
      const saved = readJson(catalogFile(String(key), { siteId }), null)
      const models = saved?.models
      return models && typeof models === "object" && Object.keys(models).length > 0 ? models : null
    },

    forget(key) {
      memory.delete(String(key))
    },

    size() {
      return memory.size
    },
  }
}
