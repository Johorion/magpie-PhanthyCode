const DEFAULT_REPLAY_MS = 60_000

export function createRefreshLock({ replayMs = DEFAULT_REPLAY_MS } = {}) {
  if (typeof replayMs !== "number" || !Number.isFinite(replayMs) || replayMs < 0) {
    throw new TypeError(`createRefreshLock: replayMs 必须是非负有限数字，收到 ${replayMs}`)
  }

  const inflight = new Map()
  const replay = new Map()

  function assertKey(key) {
    if (typeof key !== "string" || key.trim() === "") {
      throw new TypeError(
        "refresh lock 的 key 必须是非空字符串 —— 键必须来自凭据身份（如 refresh_token），不能用 provider id，" +
          "否则同渠道的多个账号会共享同一次刷新结果",
      )
    }
  }

  function sweep() {
    const at = Date.now()
    let removed = 0
    for (const [key, entry] of replay) {
      if (entry.expiresAt <= at) {
        replay.delete(key)
        removed += 1
      }
    }
    return removed
  }

  return {
    run(key, fn) {
      assertKey(key)
      if (typeof fn !== "function") throw new TypeError("refresh lock 的 fn 必须是函数")

      sweep()

      const cached = replay.get(key)
      if (cached) {
        if (cached.expiresAt > Date.now()) return Promise.resolve(cached.value)
        replay.delete(key)
      }

      const pending = inflight.get(key)
      if (pending) return pending

      let task = Promise.resolve()
        .then(fn)
        .then((value) => {
          replay.set(key, { value, expiresAt: Date.now() + replayMs })
          return value
        })
      task = task.finally(() => {
        if (inflight.get(key) === task) inflight.delete(key)
      })
      inflight.set(key, task)
      return task
    },

    clear(key) {
      assertKey(key)
      replay.delete(key)
    },

    sweep,

    get size() {
      return replay.size
    },

    get pending() {
      return inflight.size
    },
  }
}
