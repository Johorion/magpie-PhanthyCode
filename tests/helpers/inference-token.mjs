import { createHash } from "node:crypto"

export const DEFAULT_TTL_SECONDS = 3600

export function fakeInferenceToken({
  inferencePublicKey = "",
  installationId = "",
  exp = Math.floor(Date.now() / 1000) + DEFAULT_TTL_SECONDS,
  proofVersion = 2,
  scope = "scope-test",
} = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(
    JSON.stringify({
      scope,
      proof_version: proofVersion,
      inference_public_key: inferencePublicKey,
      installation_id: installationId,
      iss: "code.phanthy.com",
      aud: "desktop",
      sub: "test",
      iat: Math.floor(Date.now() / 1000),
      exp,
    }),
  ).toString("base64url")
  const signature = createHash("sha256").update(`${header}.${payload}`).digest("base64url")
  return `${header}.${payload}.${signature}`
}

export function expiredInferenceToken(options = {}) {
  return fakeInferenceToken({ ...options, exp: Math.floor(Date.now() / 1000) - 60 })
}
