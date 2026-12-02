import { ApiError, TIMEOUT, headersFor, read } from "./api.mjs"
import { trustedUrlOf } from "./origin.mjs"
import {
  CATALOG_PATH,
  parseCatalog,
} from "./catalog.mjs"
import { randomNonce, signCanonical, timestampNow, v1Canonical } from "./proof.mjs"
import { identityPrivateKey, readInstallation } from "./device-key.mjs"
import { REGISTER_PATH, buildRegistrationRequest } from "./registration.mjs"

export const USAGE_PATH = "/api/oauth/usage"

export const USAGE_SUMMARY_PATH = "/api/oauth/usage/summary"

export const PROFILE_PATH = "/api/oauth/profile"

export const WALLET_PATH = "/api/work/rewards"

export const ACTIVITY_SUMMARY_PATH = "/api/oauth/activities/summary"

function urlOf(path) {
  return trustedUrlOf(path).href
}

export async function request({
  path,
  method = "GET",
  auth = {},
  body,
  headers = {},
  sign = null,
  timeout = TIMEOUT.short,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("request: fetchImpl 必须是函数")
  const url = urlOf(path)
  const bodyString = body === undefined ? "" : JSON.stringify(body)
  const extra = { ...headers }

  if (sign) {
    const installationId = String(sign.installationId ?? "").trim()
    if (!installationId) throw new TypeError("request: sign.installationId 必须是非空字符串")
    const timestamp = sign.timestamp ?? timestampNow()
    const nonce = sign.nonce ?? randomNonce()
    const idempotencyKey = String(sign.idempotencyKey ?? "")
    const canonical = v1Canonical({
      method,
      upstreamPath: new URL(url).pathname,
      timestamp,
      nonce,
      body: bodyString,
      idempotencyKey,
    })
    extra["x-desktop-installation-id"] = installationId
    extra["x-desktop-timestamp"] = timestamp
    extra["x-desktop-nonce"] = nonce
    extra["x-desktop-signature"] = sign.sign(canonical)
    if (idempotencyKey) extra["idempotency-key"] = idempotencyKey
  }

  const timeoutSignal = AbortSignal.timeout(timeout)
  const res = await fetchImpl(url, {
    method,
    headers: headersFor(auth, extra),
    body: bodyString === "" ? undefined : bodyString,
    redirect: "manual",
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
  })
  return read(res, url)
}

export async function fetchCatalog(auth, { fetchImpl, signal } = {}) {
  const body = await request({ path: CATALOG_PATH, auth, fetchImpl, signal, timeout: TIMEOUT.short })
  return parseCatalog(body)
}

export async function fetchProfile(auth, { fetchImpl, signal } = {}) {
  return request({ path: PROFILE_PATH, auth, fetchImpl, signal, timeout: TIMEOUT.short })
}

export async function fetchUsage(auth, { fetchImpl, signal } = {}) {
  return request({ path: USAGE_PATH, auth, fetchImpl, signal, timeout: TIMEOUT.short })
}

export async function fetchUsageSummary(auth, { fetchImpl, signal } = {}) {
  return request({ path: USAGE_SUMMARY_PATH, auth, fetchImpl, signal, timeout: TIMEOUT.short })
}

export async function fetchWallet(auth, { fetchImpl, signal, limit = 5 } = {}) {
  return request({ path: `${WALLET_PATH}?limit=${encodeURIComponent(limit)}`, auth, fetchImpl, signal })
}

export async function requestInferenceToken({
  auth,
  account,
  fetchImpl,
  signal,
  now = Date.now,
  nonce,
} = {}) {
  const record = readInstallation(account)
  if (!record) throw new ApiError("本机还没有设备安装记录，先完成设备注册", { status: 409, code: "not_implemented" })
  if (!record.accountScope) {
    throw new ApiError("安装记录缺少 accountScope（需要服务端在注册时给出）", {
      status: 409,
      code: "not_implemented",
    })
  }
  if (!record.inferencePublicKey) {
    throw new ApiError("安装记录缺少 inference 公钥（请先修复 / 迁移安装记录以补齐密钥）", {
      status: 409,
      code: "not_implemented",
    })
  }

  const body = { inference_public_key: record.inferencePublicKey }
  const privateKey = identityPrivateKey(record)
  const result = await request({
    path: ACTIVITY_SUMMARY_PATH,
    method: "POST",
    auth,
    body,
    timeout: TIMEOUT.long,
    fetchImpl,
    signal,
    sign: {
      installationId: record.installationId,
      idempotencyKey: "",
      timestamp: timestampNow(now),
      nonce: nonce ?? randomNonce(),
      sign: (canonical) => signWith(privateKey, canonical),
    },
  })
  const token = String(result?.desktop_inference_token ?? "").trim()
  if (!token) {
    throw new ApiError("活动汇总响应里没有 desktop_inference_token", {
      status: 502,
      code: "internal_error",
      body: result,
    })
  }
  return { token, serverTime: result?.server_time ?? "", body: result }
}

export async function registerDevice({
  auth,
  record,
  policy,
  sessionKeyPublicKey,
  accountScope,
  fetchImpl,
  signal,
  now = Date.now,
  nonce,
} = {}) {
  const built = buildRegistrationRequest({
    record,
    policy,
    sessionKeyPublicKey,
    accountScope,
    accessToken: String(auth?.access || auth?.token || auth?.key || "").trim(),
    now,
    nonce,
  })
  const res = await fetchImpl(urlOf(REGISTER_PATH), {
    method: "POST",
    headers: headersFor({}, built.headers),
    body: built.bodyString,
    redirect: "manual",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT.long)])
      : AbortSignal.timeout(TIMEOUT.long),
  })
  const body = await read(res, urlOf(REGISTER_PATH))
  return { request: built, response: body }
}

function signWith(privateKey, canonical) {
  return signCanonical(privateKey, canonical)
}
