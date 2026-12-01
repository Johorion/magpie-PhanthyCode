import { BASE } from "./context.mjs"
import { baseHeaders } from "./http.mjs"
import { trustedUrlOf } from "./origin.mjs"

export const CLIENT_ID = "phanthy-code-cli"

export const SCOPES = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload",
]

export const AUTHORIZE_PATH = "/oauth/authorize"

export const TOKEN_PATH = "/oauth/token"

export const CALLBACK_PATH = "/oauth/callback"

export const DEFAULT_EXPIRES_IN = 1800

export class OAuthError extends Error {
  constructor(message, { status = 0, code = "", body } = {}) {
    super(message)
    this.name = "OAuthError"
    this.status = status
    this.code = code
    this.body = body
  }
}

function trimmedBase(base) {
  const value = String(base ?? BASE).trim()
  return value.endsWith("/") ? value.slice(0, -1) : value
}

function requiredString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} 必须是非空字符串`)
  }
  return value
}

export function buildAuthorizeUrl({ base = BASE, redirectUri, state, codeChallenge, scope = SCOPES, extra = {} } = {}) {
  requiredString(redirectUri, "buildAuthorizeUrl: redirectUri")
  requiredString(state, "buildAuthorizeUrl: state")
  requiredString(codeChallenge, "buildAuthorizeUrl: codeChallenge")

  const url = trustedUrlOf(AUTHORIZE_PATH, { base: trimmedBase(base) })
  url.searchParams.set("response_type", "code")
  url.searchParams.set("client_id", CLIENT_ID)
  url.searchParams.set("redirect_uri", redirectUri)
  url.searchParams.set("scope", Array.isArray(scope) ? scope.join(" ") : String(scope))
  url.searchParams.set("state", state)
  url.searchParams.set("code_challenge", codeChallenge)
  url.searchParams.set("code_challenge_method", "S256")
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  return url.toString()
}

export function authorizationCodeForm({ code, state, codeVerifier, redirectUri } = {}) {
  const form = new URLSearchParams()
  form.set("grant_type", "authorization_code")
  form.set("client_id", CLIENT_ID)
  form.set("code", requiredString(code, "authorizationCodeForm: code"))
  form.set("state", requiredString(state, "authorizationCodeForm: state"))
  form.set("code_verifier", requiredString(codeVerifier, "authorizationCodeForm: codeVerifier"))
  form.set("redirect_uri", requiredString(redirectUri, "authorizationCodeForm: redirectUri"))
  return form
}

export function refreshForm({ refreshToken, scope = SCOPES } = {}) {
  const form = new URLSearchParams()
  form.set("grant_type", "refresh_token")
  form.set("client_id", CLIENT_ID)
  form.set("refresh_token", requiredString(refreshToken, "refreshForm: refreshToken"))
  form.set("scope", Array.isArray(scope) ? scope.join(" ") : String(scope))
  return form
}

export function parseTokenResponse(body) {
  const access = typeof body?.access_token === "string" ? body.access_token.trim() : ""
  if (!access) {
    throw new OAuthError("换票响应里没有 access_token", {
      status: 200,
      code: String(body?.error ?? "missing_access_token"),
      body,
    })
  }
  const refresh = typeof body?.refresh_token === "string" ? body.refresh_token.trim() : ""
  const expiresIn = Number(body?.expires_in)
  const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_EXPIRES_IN
  return {
    access,
    refresh,
    expires: Date.now() + ttl * 1000,
    expiresIn: ttl,
    scope: typeof body?.scope === "string" ? body.scope : "",
  }
}

export async function requestToken({
  base = BASE,
  form,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
  signal,
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("requestToken: fetchImpl 必须是函数")
  if (!(form instanceof URLSearchParams)) throw new TypeError("requestToken: form 必须是 URLSearchParams")

  const url = trustedUrlOf(TOKEN_PATH, { base: trimmedBase(base) }).toString()
  const timeout = AbortSignal.timeout(timeoutMs)
  const res = await fetchImpl(url, {
    method: "POST",
    headers: baseHeaders({ "content-type": "application/x-www-form-urlencoded" }),
    body: form.toString(),
    redirect: "manual",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })

  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new OAuthError(`换票端点返回的不是 JSON：${text.slice(0, 200)}`, {
      status: res.status,
      code: "upstream_error",
    })
  }

  if (!res.ok) {
    const nested = body?.error && typeof body.error === "object" ? body.error : null
    const code = String(nested?.code ?? body?.error ?? body?.code ?? `http_${res.status}`)
    const detail = String(nested?.message ?? body?.error_description ?? body?.message ?? "").trim()
    throw new OAuthError(detail || `换票失败（HTTP ${res.status}）`, { status: res.status, code, body })
  }

  return body
}

export async function exchangeAuthorizationCode({
  code,
  state,
  codeVerifier,
  redirectUri,
  base = BASE,
  fetchImpl,
  timeoutMs,
  signal,
} = {}) {
  const body = await requestToken({
    base,
    form: authorizationCodeForm({ code, state, codeVerifier, redirectUri }),
    fetchImpl,
    timeoutMs,
    signal,
  })
  return parseTokenResponse(body)
}

export async function refreshAccessToken({ refreshToken, base = BASE, fetchImpl, timeoutMs, signal } = {}) {
  const body = await requestToken({
    base,
    form: refreshForm({ refreshToken }),
    fetchImpl,
    timeoutMs,
    signal,
  })
  return parseTokenResponse(body)
}

export function isCredentialRejected(error) {
  if (!(error instanceof OAuthError)) return false
  const code = String(error.code ?? "").toLowerCase()
  if (code === "invalid_grant" || code === "invalid_client" || code === "unauthorized_client") return true
  if (error.status === 400 || error.status === 401) {
    return /invalid_grant|expired|revoked|invalid_token/i.test(`${code} ${error.message}`)
  }
  return false
}
