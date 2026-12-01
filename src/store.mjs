import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const PREFIX = "phanthycode"

function cacheDir() {
  return join(homedir(), ".cache", "magpie")
}

function safePathPart(value) {
  const text = String(value ?? "")
  return /^[A-Za-z0-9_-]+$/.test(text) ? text : createHash("sha256").update(text).digest("hex").slice(0, 32)
}

export function fileOf(kind, { siteId, account } = {}) {
  const parts = [PREFIX, safePathPart(kind)]
  if (siteId) parts.push(safePathPart(siteId))
  const name = parts.join("-") + (account ? `__${safePathPart(account)}` : "") + ".json"
  return join(cacheDir(), name)
}

export function readJson(file, fallback = null) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"))
    return v ?? fallback
  } catch {
    return fallback
  }
}

export function writeJson(file, value) {
  let tmp = null
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" })
    renameSync(tmp, file)
    return true
  } catch {
    if (tmp) {
      try {
        rmSync(tmp, { force: true })
      } catch {
      }
    }
    return false
  }
}

export function calendar(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]))
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    hour: Number(parts.hour),
  }
}

export function removeJson(file) {
  try {
    rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}
