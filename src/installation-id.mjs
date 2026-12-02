import { createHash } from "node:crypto"

export const NAMESPACES = {
  dns: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  url: "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
  oid: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
}

export const INSTALLATION_ID_PREFIX = "di_"

export const ED25519_SPKI_HEADER = Buffer.from("302a300506032b6570032100", "hex")

const ED25519_RAW_KEY_BYTES = 32

export class InstallationIdRuleUnknown extends Error {
  constructor(rule) {
    super(
      rule
        ? `未知的 installationId 规则：${rule}`
        : "installationId 的派生规则尚未确认：官方算法是 di_ + base64url(sha256(裸公钥))，" +
          "先确认规则再注册，不要用注册次数试错",
    )
    this.name = "InstallationIdRuleUnknown"
    this.code = "internal_error"
    this.status = 502
    this.reason = "installation_id_rule_unknown"
  }
}

export function withPrefix(body) {
  const text = String(body ?? "")
  return text.startsWith(INSTALLATION_ID_PREFIX) ? text : `${INSTALLATION_ID_PREFIX}${text}`
}

export function stripPrefix(value) {
  const text = String(value ?? "")
  return text.startsWith(INSTALLATION_ID_PREFIX) ? text.slice(INSTALLATION_ID_PREFIX.length) : text
}

export function rawEd25519PublicKey(publicKeyB64Url) {
  if (typeof publicKeyB64Url !== "string" || publicKeyB64Url.trim() === "") {
    throw new TypeError("rawEd25519PublicKey: publicKey 必须是非空字符串")
  }
  const der = Buffer.from(publicKeyB64Url, "base64url")
  if (der.length !== ED25519_SPKI_HEADER.length + ED25519_RAW_KEY_BYTES) {
    throw new TypeError(
      `rawEd25519PublicKey: ed25519 的 SPKI/DER 必须是 ${
        ED25519_SPKI_HEADER.length + ED25519_RAW_KEY_BYTES
      } 字节，实际 ${der.length} 字节`,
    )
  }
  if (!der.subarray(0, ED25519_SPKI_HEADER.length).equals(ED25519_SPKI_HEADER)) {
    throw new TypeError(
      `rawEd25519PublicKey: SPKI 头不是 ed25519（期望 ${ED25519_SPKI_HEADER.toString("hex")}，` +
        `实际 ${der.subarray(0, ED25519_SPKI_HEADER.length).toString("hex")}）`,
    )
  }
  return der.subarray(ED25519_SPKI_HEADER.length)
}

export const PUBLIC_KEY_RULE = "sha256(raw32(spki-der))-base64url"

export function uuidV5(namespace, name) {
  const ns = Buffer.from(String(namespace).replace(/-/g, ""), "hex")
  if (ns.length !== 16) throw new TypeError("uuidV5: namespace 必须是 UUID")
  const nameBytes = Buffer.isBuffer(name) ? name : Buffer.from(String(name), "utf8")
  const digest = createHash("sha1").update(ns).update(nameBytes).digest()
  const b = Buffer.from(digest.subarray(0, 16))
  b[6] = (b[6] & 0x0f) | 0x50
  b[8] = (b[8] & 0x3f) | 0x80
  return formatUuid(b)
}

function formatUuid(bytes) {
  const hex = Buffer.from(bytes).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function uuidShaped(bytes) {
  const b = Buffer.from(bytes).subarray(0, 16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  return formatUuid(b)
}

function digest(text) {
  return createHash("sha256").update(text).digest()
}

function rawPublicKeyDigest(publicKeyB64Url) {
  return createHash("sha256").update(rawEd25519PublicKey(publicKeyB64Url)).digest("base64url")
}

export const RULES = Object.freeze({
  [PUBLIC_KEY_RULE]: (publicKeyB64Url) => rawPublicKeyDigest(publicKeyB64Url),
  "uuid-v4-shaped(sha256(spki-der))": (publicKeyB64Url) => uuidShaped(digest(Buffer.from(publicKeyB64Url, "base64url"))),
  "sha256(spki-der)-hex": (publicKeyB64Url) => digest(Buffer.from(publicKeyB64Url, "base64url")).toString("hex"),
  "sha256(spki-der)-base64url": (publicKeyB64Url) => digest(Buffer.from(publicKeyB64Url, "base64url")).toString("base64url"),
  "uuid-v4-shaped(sha256(spki-text))": (publicKeyB64Url) => uuidShaped(digest(Buffer.from(publicKeyB64Url, "utf8"))),
  "sha256(spki-text)-hex": (publicKeyB64Url) => digest(Buffer.from(publicKeyB64Url, "utf8")).toString("hex"),
  "sha256(spki-text)-base64url": (publicKeyB64Url) => digest(Buffer.from(publicKeyB64Url, "utf8")).toString("base64url"),
  "uuid-v5(dns, spki-base64url)": (publicKeyB64Url) => uuidV5(NAMESPACES.dns, publicKeyB64Url),
  "uuid-v5(url, spki-base64url)": (publicKeyB64Url) => uuidV5(NAMESPACES.url, publicKeyB64Url),
  "uuid-v5(dns, spki-der)": (publicKeyB64Url) => uuidV5(NAMESPACES.dns, Buffer.from(publicKeyB64Url, "base64url")),
  "spki-base64url(itself)": (publicKeyB64Url) => String(publicKeyB64Url),
})

export const OFFICIAL_RULE = PUBLIC_KEY_RULE

export function installationIdFromPublicKey(publicKeyB64Url) {
  return withPrefix(rawPublicKeyDigest(publicKeyB64Url))
}

export const SCOPE_RULE = "base64url(sha256(accountScope))"

export function installationIdFromScope(accountScope) {
  if (typeof accountScope !== "string" || accountScope.trim() === "") {
    throw new TypeError("installationIdFromScope: accountScope 必须是非空字符串")
  }
  return withPrefix(digest(accountScope).toString("base64url"))
}

export function candidatesFor(publicKeyB64Url) {
  return Object.entries(RULES).map(([rule, fn]) => ({ rule, id: withPrefix(fn(publicKeyB64Url)) }))
}

export function deriveInstallationId(publicKeyB64Url, rule) {
  if (typeof publicKeyB64Url !== "string" || publicKeyB64Url.trim() === "") {
    throw new TypeError("deriveInstallationId: publicKey 必须是非空字符串")
  }
  const fn = RULES[String(rule ?? "")]
  if (!fn) throw new InstallationIdRuleUnknown(rule)
  return withPrefix(fn(publicKeyB64Url))
}

export function matchRule(publicKeyB64Url, observedInstallationId) {
  const observed = stripPrefix(observedInstallationId)
  const hit = Object.entries(RULES)
    .map(([rule, fn]) => ({ rule, id: fn(publicKeyB64Url) }))
    .find((item) => item.id === observed)
  return hit ? hit.rule : null
}
