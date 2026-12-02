import { createHash } from "node:crypto"

export function rawCredentialOf(auth) {
  if (!auth) return ""
  for (const candidate of [auth.access, auth.key, auth.token]) {
    const value = String(candidate || "").trim()
    if (value) return value
  }
  return ""
}

export function fingerprint(raw) {
  return createHash("sha256").update(String(raw || "")).digest("hex").slice(0, 12)
}

export function metadataOf(auth) {
  return auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {}
}

export function credentialKindOf(auth, cached, shapeDetector) {
  if (cached?.kind) return String(cached.kind)
  const metadataKind = metadataOf(auth).kind
  if (metadataKind) return String(metadataKind)
  if (typeof shapeDetector !== "function") return "unknown"
  const detected = shapeDetector(rawCredentialOf(auth))
  const kind = detected && typeof detected === "object" ? detected.kind : detected
  return kind ? String(kind) : "unknown"
}

export function uidOf(auth, record) {
  const refresh = String(auth?.refresh || "").trim()
  const raw = refresh || rawCredentialOf(auth)
  return String(record?.userId || metadataOf(auth).userId || auth?.uid || (raw ? fingerprint(raw) : ""))
}

export function metadataWithIdentity(auth, { accountId = "", uid = "", accountScope = "" } = {}) {
  const next = { ...metadataOf(auth) }
  const name = String(accountId ?? "").trim()
  const id = String(uid ?? "").trim()
  const scope = String(accountScope ?? "").trim()
  if (name) next.email = name
  if (id) next.userId = id
  if (scope) next.accountScope = scope
  return next
}

export function accountScopeOf(auth, record) {
  for (const candidate of [auth?.accountScope, metadataOf(auth).accountScope, record?.accountScope]) {
    const value = String(candidate ?? "").trim()
    if (value) return value
  }
  return ""
}
