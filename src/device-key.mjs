import { createPublicKey } from "node:crypto"
import { chmodSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

import { ApiError } from "./api.mjs"
import { PROVIDER } from "./context.mjs"
import { CODES } from "./http.mjs"
import { installationIdFromPublicKey } from "./installation-id.mjs"
import {
  generateEd25519KeyPair,
  importPrivateKey,
  importPublicKey,
  spkiB64Url,
} from "./proof.mjs"
import { fileOf, readJson, removeJson, writeJson } from "./store.mjs"

function cacheDirOf() {
  return join(homedir(), ".cache", "magpie")
}

const KIND = "device"

export const RECORD_SCHEMA_VERSION = 1

const recordCache = new Map()

function installationStamp(file) {
  try {
    const st = statSync(file)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return "missing"
  }
}

function requiredString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} 必须是非空字符串`)
  }
  return value
}

export function installationFile(account) {
  return fileOf(KIND, { siteId: PROVIDER, account: requiredString(String(account ?? ""), "installationFile: account") })
}

export function readInstallation(account) {
  if (!account) return null
  const file = installationFile(account)
  const stamp = installationStamp(file)
  const hit = recordCache.get(account)
  if (hit && hit.stamp === stamp) return hit.value
  const value = readJson(file, null)
  if (!value || typeof value !== "object") {
    recordCache.set(account, { stamp, value: null })
    return null
  }
  if (value.schemaVersion !== RECORD_SCHEMA_VERSION) {
    recordCache.set(account, { stamp, value: null })
    return null
  }
  if (!value.installationId || !value.publicKey || !value.privateKey) {
    recordCache.set(account, { stamp, value: null })
    return null
  }
  recordCache.set(account, { stamp, value })
  return value
}

export function findInstallationByScope(scope) {
  const wanted = String(scope ?? "").trim()
  if (!wanted) return null
  const hit = scanInstallations().find(({ value }) => matchesScope(value, wanted))
  return hit ? hit.value : null
}

function scanInstallations() {
  const dir = cacheDirOf()
  let names = []
  try {
    const sample = basename(fileOf(KIND, { siteId: PROVIDER, account: "__x__" }))
    const prefix = sample.slice(0, sample.indexOf("__"))
    names = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith(".json"))
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const file = join(dir, name)
    const value = readJson(file, null)
    if (!value || typeof value !== "object") continue
    out.push({ file, value })
  }
  return out
}

function matchesScope(value, scope) {
  return (
    String(value?.accountScope ?? "") === scope &&
    Boolean(value?.installationId) &&
    Boolean(value?.publicKey) &&
    Boolean(value?.privateKey)
  )
}

export function adoptInstallationByScope(account, scope) {
  const key = String(account ?? "").trim()
  const wanted = String(scope ?? "").trim()
  if (!key || !wanted) return null
  const target = installationFile(key)
  const candidates = scanInstallations().filter(
    ({ value }) =>
      matchesScope(value, wanted) && (Boolean(value.registeredAt) || Boolean(value.registrationUnavailableAt)),
  )
  if (candidates.length === 0) return null
  candidates.sort((a, b) => Number(Boolean(b.value.registeredAt)) - Number(Boolean(a.value.registeredAt)))
  const hit = candidates[0]
  const { record: normalized } = normalizedKeyMaterial({ ...hit.value, account: key })
  if (hit.file === target) {
    return ensureInstallation({ account: key }).record
  }
  const adopted = saveInstallation(key, normalized)
  const written = readJson(target, null)
  if (!written || written.installationId !== adopted.installationId || written.publicKey !== adopted.publicKey) {
    throw new ApiError(
      `设备记录迁移后没有落盘：${target}（原记录保留在 ${hit.file}，未被删除）`,
      { status: 502, code: CODES.internalError },
    )
  }
  try {
    removeJson(hit.file)
  } catch {
  }
  return adopted
}

export function removeInstallation(account) {
  if (!account) return false
  recordCache.delete(account)
  try {
    removeJson(installationFile(account))
    return true
  } catch {
    return false
  }
}

export function saveInstallation(account, record) {
  const file = installationFile(account)
  const value = { ...record, schemaVersion: RECORD_SCHEMA_VERSION }
  if (!writeJson(file, value)) {
    throw new ApiError(
      `安装记录写不进去：${file}（磁盘满 / 权限不足 / 路径不可写）。` +
        "本机设备身份没有保存成功，清理该目录后重试；本次没有把任何东西当成已保存。",
      { status: 502, code: CODES.internalError },
    )
  }
  try {
    chmodSync(file, 0o600)
  } catch {
  }
  recordCache.set(account, { stamp: installationStamp(file), value })
  return value
}

export function clearInstallation(account) {
  if (!account) return false
  recordCache.delete(account)
  return removeJson(installationFile(account))
}

function missingKeyMaterial(record) {
  const missing = []
  if (!record?.devicePublicKey || !record?.devicePrivateKey) missing.push("device")
  if (!record?.inferencePublicKey || !record?.inferencePrivateKey) missing.push("inference")
  return missing
}

export function createInstallation({ account, now = Date.now } = {}) {
  requiredString(String(account ?? ""), "createInstallation: account")
  const identity = generateEd25519KeyPair()
  const device = generateEd25519KeyPair()
  const inference = generateEd25519KeyPair()
  return {
    schemaVersion: RECORD_SCHEMA_VERSION,
    account,
    installationId: installationIdFromPublicKey(identity.publicKeyB64Url),
    installationIdSource: "public_key",
    publicKey: identity.publicKeyB64Url,
    privateKey: identity.privateKeyB64Url,
    devicePublicKey: device.publicKeyB64Url,
    devicePrivateKey: device.privateKeyB64Url,
    inferencePublicKey: inference.publicKeyB64Url,
    inferencePrivateKey: inference.privateKeyB64Url,
    publicKeyCreatedAt: now(),
    keyMaterialCreatedAt: now(),
    accountScope: "",
    inferenceToken: "",
    registeredAt: 0,
  }
}

function normalizedKeyMaterial(record, { now = Date.now } = {}) {
  if (!record || typeof record !== "object") return { record, changed: false }
  const patch = {}
  const missing = missingKeyMaterial(record)
  if (missing.includes("device")) {
    const pair = generateEd25519KeyPair()
    patch.devicePublicKey = pair.publicKeyB64Url
    patch.devicePrivateKey = pair.privateKeyB64Url
  }
  if (missing.includes("inference")) {
    const pair = generateEd25519KeyPair()
    patch.inferencePublicKey = pair.publicKeyB64Url
    patch.inferencePrivateKey = pair.privateKeyB64Url
  }
  if (missing.length > 0) patch.keyMaterialMigratedAt = now()
  const expectedId = installationIdFromPublicKey(record.publicKey)
  if (record.installationId !== expectedId) {
    patch.installationId = expectedId
    patch.installationIdSource = "public_key"
  }
  if (Object.keys(patch).length === 0) return { record, changed: false }
  return { record: { ...record, ...patch }, changed: true }
}

export function ensureKeyMaterial(account, record, { now = Date.now } = {}) {
  const { record: next, changed } = normalizedKeyMaterial(record, { now })
  return changed ? saveInstallation(account, next) : record
}

export function renewInferenceKey(account, record, { now = Date.now } = {}) {
  requiredString(String(account ?? ""), "renewInferenceKey: account")
  if (!record || typeof record !== "object") throw new TypeError("renewInferenceKey: record 必须是安装记录对象")
  const pair = generateEd25519KeyPair()
  return saveInstallation(account, {
    ...record,
    inferencePublicKey: pair.publicKeyB64Url,
    inferencePrivateKey: pair.privateKeyB64Url,
    inferenceKeyAt: now(),
  })
}

export function ensureInstallation({ account, now = Date.now } = {}) {
  const existing = readInstallation(account)
  if (existing) return { record: ensureKeyMaterial(account, existing, { now }), created: false }
  const record = createInstallation({ account, now })
  saveInstallation(account, record)
  return { record, created: true }
}

export function identityPrivateKey(record) {
  if (!record?.privateKey) throw new TypeError("identityPrivateKey: 安装记录没有私钥")
  return importPrivateKey(record.privateKey)
}

export function identityPublicKey(record) {
  if (!record?.publicKey) throw new TypeError("identityPublicKey: 安装记录没有公钥")
  return importPublicKey(record.publicKey)
}

export function devicePrivateKey(record) {
  if (!record?.devicePrivateKey) {
    throw new TypeError("devicePrivateKey: 安装记录没有 device 私钥（跑一次 ensureInstallation 补密钥）")
  }
  return importPrivateKey(record.devicePrivateKey)
}

export function devicePublicKey(record) {
  if (!record?.devicePublicKey) {
    throw new TypeError("devicePublicKey: 安装记录没有 device 公钥（跑一次 ensureInstallation 补密钥）")
  }
  return importPublicKey(record.devicePublicKey)
}

export function inferencePrivateKey(record) {
  if (!record?.inferencePrivateKey) {
    throw new TypeError("inferencePrivateKey: 安装记录没有 inference 私钥（跑一次 ensureInstallation 补密钥）")
  }
  return importPrivateKey(record.inferencePrivateKey)
}

export function inferencePublicKey(record) {
  if (!record?.inferencePublicKey) {
    throw new TypeError("inferencePublicKey: 安装记录没有 inference 公钥（跑一次 ensureInstallation 补密钥）")
  }
  return importPublicKey(record.inferencePublicKey)
}

export function publicKeyOfPrivate(privateKey) {
  return spkiB64Url(createPublicKey(privateKey))
}

export function matchesPrivateKey(record) {
  try {
    return publicKeyOfPrivate(identityPrivateKey(record)) === record.publicKey
  } catch {
    return false
  }
}

export function hasDistinctKeys(record) {
  const keys = [record?.publicKey, record?.devicePublicKey, record?.inferencePublicKey].filter(
    (value) => typeof value === "string" && value !== "",
  )
  return keys.length === 3 && new Set(keys).size === 3
}
