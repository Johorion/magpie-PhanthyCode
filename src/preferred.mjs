import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const PREFERRED_REASONS = Object.freeze({
  ok: "ok",
  noLogins: "no_logins",
  noRow: "no_row",
  noHome: "no_home",
  noAuthEntry: "no_auth_entry",
  noUid: "no_uid",
  badConfig: "bad_config",
})

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function textOf(value) {
  return typeof value === "string" ? value.trim() : ""
}

function failure(reason, home = "", accountId = "") {
  return { uid: "", home, accountId, reason }
}

function accountIdOf(entry) {
  if (typeof entry?.accountId === "string") return entry.accountId.trim()
  if (typeof entry?.accountId === "number" && Number.isFinite(entry.accountId)) return String(entry.accountId)
  return ""
}

function readJsonFile(file) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, "utf8")) }
  } catch (error) {
    const missing = error?.code === "ENOENT" || error?.code === "ENOTDIR"
    return { ok: false, missing }
  }
}

export function pickPreferredRow(loginsRows, provider) {
  const wanted = textOf(provider)
  if (!wanted) return null
  const rows = Array.isArray(loginsRows) ? loginsRows : []
  const agent = `plugin:${wanted}`

  const live = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    if (textOf(row.agent) !== agent) continue
    if (textOf(row.home) === "") continue
    live.push(row)
  }
  if (live.length === 0) return null

  const first = live.find((row) => row.first === true)
  if (first) return first

  let best = null
  let bestOrder = Number.POSITIVE_INFINITY
  for (const row of live) {
    const raw = row.order
    if (typeof raw !== "number" && typeof raw !== "string") continue
    const order = Number(raw)
    if (!Number.isFinite(order) || order <= 0) continue
    if (order < bestOrder) {
      best = row
      bestOrder = order
    }
  }
  if (best) return best

  return live[0]
}

export function uidFromAuthEntry(entry) {
  if (!isRecord(entry)) return ""
  if (isRecord(entry.metadata)) {
    const fromMetadata = textOf(entry.metadata.userId)
    if (fromMetadata) return fromMetadata
  }
  return textOf(entry.uid)
}

export function readPreferredUid(provider, options = {}) {
  try {
    const wanted = textOf(provider)
    if (!wanted) return failure(PREFERRED_REASONS.badConfig)
    if (!isRecord(options)) return failure(PREFERRED_REASONS.badConfig)

    const configDir = options.configDir === undefined
      ? join(homedir(), ".config", "magpie")
      : textOf(options.configDir)
    if (!configDir) return failure(PREFERRED_REASONS.badConfig)

    const loginsFile = options.loginsFile === undefined
      ? join(configDir, "logins.json")
      : textOf(options.loginsFile)
    if (!loginsFile) return failure(PREFERRED_REASONS.badConfig)

    const authFile = options.authFile === undefined
      ? join(configDir, "plugin-auth.json")
      : textOf(options.authFile)
    if (!authFile) return failure(PREFERRED_REASONS.badConfig)

    const loginsRead = readJsonFile(loginsFile)
    if (!loginsRead.ok) {
      return failure(loginsRead.missing ? PREFERRED_REASONS.noLogins : PREFERRED_REASONS.badConfig)
    }
    const loginsRows = loginsRead.value
    if (!Array.isArray(loginsRows)) return failure(PREFERRED_REASONS.badConfig)

    const agent = `plugin:${wanted}`
    const hasProviderRow = loginsRows.some((row) => isRecord(row) && textOf(row.agent) === agent)
    if (!hasProviderRow) return failure(PREFERRED_REASONS.noRow)

    const picked = pickPreferredRow(loginsRows, wanted)
    if (!picked) return failure(PREFERRED_REASONS.noHome)
    const home = textOf(picked.home)
    if (!home) return failure(PREFERRED_REASONS.noHome)

    const authRead = readJsonFile(authFile)
    if (!authRead.ok) {
      return failure(authRead.missing ? PREFERRED_REASONS.noAuthEntry : PREFERRED_REASONS.badConfig, home)
    }
    const auth = authRead.value
    if (!isRecord(auth)) return failure(PREFERRED_REASONS.badConfig, home)
    if (!Object.prototype.hasOwnProperty.call(auth, home)) return failure(PREFERRED_REASONS.noAuthEntry, home)

    const entry = auth[home]
    if (!isRecord(entry)) return failure(PREFERRED_REASONS.noAuthEntry, home)

    const accountId = accountIdOf(entry)
    const uid = uidFromAuthEntry(entry)
    if (!uid) return failure(PREFERRED_REASONS.noUid, home, accountId)

    return { uid, home, accountId, reason: PREFERRED_REASONS.ok }
  } catch {
    return failure(PREFERRED_REASONS.badConfig)
  }
}
