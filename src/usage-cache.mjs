const DEFAULT_TTL_MS = 60_000
const DEFAULT_FAIL_TTL_MS = 5_000

function assertNonNegative(name, value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`createUsageCache: ${name} 必须是非负有限数字，收到 ${value}`)
  }
}

function assertKey(key) {
  if (typeof key !== "string" || key.trim() === "") {
    throw new TypeError("usage cache 的 key 必须是非空字符串（用凭据身份，不要用 provider id）")
  }
}

export function createUsageCache({
  ttlMs = DEFAULT_TTL_MS,
  failTtlMs = DEFAULT_FAIL_TTL_MS,
  now = Date.now,
} = {}) {
  assertNonNegative("ttlMs", ttlMs)
  assertNonNegative("failTtlMs", failTtlMs)
  if (typeof now !== "function") throw new TypeError("createUsageCache: now 必须是函数")

  const entries = new Map()
  const failures = new Map()
  const inflight = new Map()

  function sweep() {
    const at = now()
    let removed = 0
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= at) {
        entries.delete(key)
        removed += 1
      }
    }
    for (const [key, failure] of failures) {
      if (failure.expiresAt <= at) {
        failures.delete(key)
        removed += 1
      }
    }
    return removed
  }

  function start(key, compute, { preserveStale = false } = {}) {
    const pending = inflight.get(key)
    if (pending) return pending

    let task = Promise.resolve()
      .then(compute)
      .then(
        (value) => {
          failures.delete(key)
          entries.set(key, { ok: true, value, expiresAt: now() + ttlMs })
          return value
        },
        (error) => {
          if (preserveStale) {
            failures.set(key, { error, expiresAt: now() + failTtlMs })
          } else {
            failures.delete(key)
            entries.set(key, { ok: false, error, expiresAt: now() + failTtlMs })
          }
          throw error
        },
      )
      .finally(() => {
        if (inflight.get(key) === task) inflight.delete(key)
      })
    inflight.set(key, task)
    return task
  }

  return {
    read(key, compute) {
      assertKey(key)
      if (typeof compute !== "function") throw new TypeError("usage cache 的 compute 必须是函数")

      sweep()
      const hit = entries.get(key)
      if (hit && hit.expiresAt > now()) {
        if (hit.ok) return Promise.resolve(hit.value)
        return Promise.reject(hit.error)
      }

      return start(key, compute)
    },

    readSWR(key, compute, { timeoutMs, signal } = {}) {
      assertKey(key)
      if (typeof compute !== "function") throw new TypeError("usage cache 的 compute 必须是函数")
      if (timeoutMs !== undefined) assertNonNegative("readSWR timeoutMs", timeoutMs)
      if (signal !== undefined && (
        typeof signal?.addEventListener !== "function" || typeof signal?.removeEventListener !== "function"
      )) {
        throw new TypeError("usage cache 的 signal 必须是 AbortSignal")
      }

      const hit = entries.get(key)
      if (hit && hit.expiresAt > now()) {
        if (hit.ok) return Promise.resolve(hit.value)
        return Promise.reject(hit.error)
      }

      const stale = hit?.ok ? hit : undefined
      if (!stale && signal?.aborted) {
        return Promise.reject(signal.reason ?? new Error("usage cache 读取已中止"))
      }

      if (stale) {
        const failure = failures.get(key)
        if (failure?.expiresAt > now()) return Promise.resolve(stale.value)
        if (failure) failures.delete(key)
      }

      const task = start(key, compute, { preserveStale: Boolean(stale) })
      if (stale) {
        void task.catch(() => {})
        return Promise.resolve(stale.value)
      }

      if (timeoutMs === undefined && signal === undefined) return task
      return new Promise((resolve, reject) => {
        let timer
        const cleanup = () => {
          if (timer !== undefined) clearTimeout(timer)
          signal?.removeEventListener("abort", onAbort)
        }
        const onAbort = () => {
          cleanup()
          reject(signal.reason ?? new Error("usage cache 读取已中止"))
        }
        signal?.addEventListener("abort", onAbort, { once: true })
        if (timeoutMs !== undefined) {
          timer = setTimeout(() => {
            cleanup()
            const error = new Error(`usage cache 读取超过 ${timeoutMs}ms`)
            error.name = "TimeoutError"
            reject(error)
          }, timeoutMs)
        }
        task.then(
          (value) => {
            cleanup()
            resolve(value)
          },
          (error) => {
            cleanup()
            reject(error)
          },
        )
      })
    },

    clear(key) {
      if (key === undefined) {
        entries.clear()
        failures.clear()
        return
      }
      assertKey(key)
      entries.delete(key)
      failures.delete(key)
    },

    sweep,

    get size() {
      return entries.size
    },

    get pending() {
      return inflight.size
    },
  }
}
