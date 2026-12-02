import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const DEFAULT_CACHE_MS = 10 * 60_000
export const DEFAULT_LIBRARY_PATH = join(homedir(), ".cache", "magpie", "models.json")

function buildIndex(node, state) {
  if (Array.isArray(node)) {
    for (const value of node) buildIndex(value, state)
    return
  }
  if (!node || typeof node !== "object") return

  const id = typeof node.id === "string" ? node.id.trim() : ""
  const raw = node.limit?.context ?? node.context_length ?? node.context_window
  const context = Number(raw)
  if (id && Number.isFinite(context) && context > 0) {
    const key = id.toLowerCase()
    const prev = state.exact.get(key) ?? 0
    if (context > prev) state.exact.set(key, context)

    const tail = key.split("/").pop()
    if (tail) {
      const tailKey = `~${tail}`
      const prevTail = state.tails.get(tailKey) ?? 0
      if (context > prevTail) state.tails.set(tailKey, context)
    }
    const parts = key.split("/")
    for (let i = 1; i < parts.length; i += 1) {
      const suffix = parts.slice(i).join("/")
      const prevSuffix = state.suffixes.get(suffix) ?? 0
      if (context > prevSuffix) state.suffixes.set(suffix, context)
    }
  }

  for (const value of Object.values(node)) buildIndex(value, state)
}

export function createModelContext({
  libraryPath = DEFAULT_LIBRARY_PATH,
  cacheMs = DEFAULT_CACHE_MS,
  readFile = readFileSync,
  now = Date.now,
} = {}) {
  if (typeof readFile !== "function") throw new TypeError("createModelContext: readFile 必须是函数")
  if (typeof now !== "function") throw new TypeError("createModelContext: now 必须是函数")
  if (typeof cacheMs !== "number" || !Number.isFinite(cacheMs) || cacheMs < 0) {
    throw new TypeError(`createModelContext: cacheMs 必须是非负有限数字，收到 ${cacheMs}`)
  }

  let index = null
  let loadedAt = 0
  let stamp = null
  const canStat = readFile === readFileSync

  function load() {
    const at = now()
    if (index && at - loadedAt < cacheMs) return index

    let nextStamp = "unknown"
    if (canStat) {
      try {
        const st = statSync(libraryPath)
        nextStamp = `${st.size}:${st.mtimeMs}`
      } catch {
        nextStamp = "missing"
      }
      if (index && nextStamp === stamp) {
        loadedAt = at
        return index
      }
      stamp = nextStamp
    }

    const state = { exact: new Map(), tails: new Map(), suffixes: new Map() }
    let raw = null
    try {
      raw = readFile(libraryPath, "utf8")
    } catch {
      raw = null
    }
    if (raw != null) {
      try {
        buildIndex(JSON.parse(String(raw)), state)
      } catch {
        state.exact.clear()
        state.tails.clear()
        state.suffixes.clear()
      }
    }

    index = state
    loadedAt = at
    return index
  }

  function validFallback(value) {
    if (value == null || value === "") return undefined
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }

  return {
    contextOf(modelId, { fallback } = {}) {
      const fallbackValue = validFallback(fallback)
      const id = String(modelId ?? "")
        .trim()
        .toLowerCase()
      if (!id) return fallbackValue

      const idx = load()
      const exact = idx.exact.get(id)
      if (exact !== undefined) return exact

      const tail = id.split("/").pop()
      const tailHit = idx.tails.get(`~${tail}`)
      if (tailHit !== undefined) return tailHit

      const suffixHit = idx.suffixes.get(id)
      if (suffixHit !== undefined) return suffixHit
      return fallbackValue
    },

    clear() {
      index = null
      loadedAt = 0
    },

    get size() {
      return load().exact.size
    },
  }
}

let defaultContext = null

export function contextOf(modelId, opts = {}) {
  defaultContext ??= createModelContext()
  return defaultContext.contextOf(modelId, opts)
}

export function _resetDefaultContext() {
  defaultContext = null
}
