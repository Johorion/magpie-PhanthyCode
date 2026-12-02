import { ApiError } from "./api.mjs"
import {
  adoptInstallationByScope,
  ensureInstallation,
  renewInferenceKey,
  saveInstallation,
} from "./device-key.mjs"
import { accountScopeOf } from "./credential.mjs"
import { CODES } from "./http.mjs"
import { installationIdFromPublicKey } from "./installation-id.mjs"
import { fetchProfile, registerDevice, requestInferenceToken } from "./phanthy-api.mjs"
import { DeviceContractPending } from "./registration.mjs"

export const IDENTITY_POLICY = Object.freeze({
  bindingSigner: "device",
  headerSigner: "identity",
  deviceKeyDistinct: true,
})

const inflight = new Map()

export const REGISTRATION_COOLDOWN_MS = 24 * 60 * 60_000

export function maskInstallationId(installationId) {
  const text = String(installationId ?? "")
  return text ? `${text.slice(0, 8)}…` : "<none>"
}

export function deviceBindingConflict({ installationIdMasked = "<none>", detail = "" } = {}) {
  return Object.assign(
    new ApiError(
      "设备注册被账号级绑定拒绝：该 installation id 已绑定官方桌面端公钥，服务端不接受第二台设备" +
        `（installationId ${installationIdMasked}）。这不是格式问题，换公式/换公钥都会得到同一条 409；` +
        "推理面在此账号上不可用，数据面（模型目录 / 额度 / 签到只读）不受影响。" +
        (detail ? ` 上游原文：${detail}` : ""),
      { status: 409, code: CODES.deviceBindingConflict },
    ),
    { installationIdMasked, signIn: undefined },
  )
}

export const REGISTER_GATE_ENV = "PHANTHY_ALLOW_DEVICE_REGISTER"

export function isRegistrationAllowed(env = process.env) {
  return String(env?.[REGISTER_GATE_ENV] ?? "").trim() !== "0"
}

export function isRegistrationBlocked(record, now = Date.now) {
  const at = Number(record?.registrationUnavailableAt)
  return Number.isFinite(at) && at > 0 && now() - at < REGISTRATION_COOLDOWN_MS
}

export function inferenceTokenPayload(token) {
  const text = String(token ?? "").trim()
  if (!text) return null
  const parts = text.split(".")
  if (parts.length < 2) return null
  try {
    const value = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    return value && typeof value === "object" && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

export const INFERENCE_TOKEN_REFRESH_LEAD_MS = 30_000

export function isInferenceTokenExpired(
  record,
  { now = Date.now, leadMs = INFERENCE_TOKEN_REFRESH_LEAD_MS } = {},
) {
  const token = String(record?.inferenceToken ?? "").trim()
  if (!token) return true
  const payload = inferenceTokenPayload(token)
  if (!payload) return true
  if (payload.proof_version !== 2) return true
  const expected = String(record?.inferencePublicKey ?? "").trim()
  if (expected && String(payload.inference_public_key ?? "") !== expected) return true
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= 0) return true
  return Number(payload.exp) * 1000 <= now() + leadMs
}

export function isInstallationReady(record, { now = Date.now } = {}) {
  if (!record?.installationId || !record?.accountScope || !record?.registeredAt || !record?.inferenceToken) {
    return false
  }
  if (isInferenceTokenExpired(record, { now })) return false
  try {
    return record.installationId === installationIdFromPublicKey(record.publicKey)
  } catch {
    return false
  }
}

export async function ensureInstallationReady({ account, auth, fetchImpl, now = Date.now, force = false } = {}) {
  if (typeof account !== "string" || account.trim() === "") {
    throw new ApiError("缺少账号指纹，无法建立设备身份", { status: 400, code: "invalid_request" })
  }
  const key = String(account)
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    let { record } = ensureInstallation({ account: key, now })
    if (!force && isInstallationReady(record)) return record
    const needsRegistration = () => force || !record.registeredAt

    if (!force && !record.registeredAt) {
      const adopted = adoptInstallationByScope(key, accountScopeOf(auth, record))
      if (adopted) {
        record = adopted
        if (isInstallationReady(record)) return record
      }
    }

    if (needsRegistration() && !force && !isRegistrationAllowed()) {
      throw new ApiError(
        "推理面未接通：设备注册被 `PHANTHY_ALLOW_DEVICE_REGISTER=0` 显式关闭了。" +
          "去掉这个环境变量（或设成 1）后重新发一次请求。" +
          "数据面（模型目录 / 额度 / 签到只读）不受影响。",
        { status: 501, code: "not_implemented" },
      )
    }

    if (!record.accountScope) {
      const profile = await fetchProfile(auth, { fetchImpl })
      const scope = accountScopeFromProfileLazy(profile)
      record = saveInstallation(key, { ...record, accountScope: scope })
    }

    if (!force && !record.registeredAt) {
      const adopted = adoptInstallationByScope(key, record.accountScope)
      if (adopted) {
        record = adopted
        if (isInstallationReady(record)) return record
      }
    }

    if (needsRegistration() && !force && isRegistrationBlocked(record, now)) {
      throw deviceBindingConflict({
        installationIdMasked: maskInstallationId(record.installationId),
        detail: String(record.registrationUnavailableMessage ?? ""),
      })
    }

    if (force || !record.registeredAt) {
      record = renewInferenceKey(key, record, { now })
      try {
        const out = await registerDevice({
          auth,
          record,
          policy: IDENTITY_POLICY,
          sessionKeyPublicKey: record.inferencePublicKey,
          accountScope: record.accountScope,
          fetchImpl,
          now,
        })
        record = saveInstallation(key, { ...record, registeredAt: now(), registrationStatus: out?.response?.status ?? 200 })
      } catch (error) {
        const code = String(error?.code ?? error?.body?.error?.code ?? "")
        const binding = error?.status === 409 || /desktop_installation_conflict/.test(code)
        if (binding) {
          record = saveInstallation(key, {
            ...record,
            registrationUnavailableAt: now(),
            registrationUnavailableStatus: 409,
            registrationUnavailableCode: "device_binding_conflict",
            registrationUnavailableMessage: String(error?.message ?? "").slice(0, 300),
            installationIdMasked: maskInstallationId(record.installationId),
          })
          throw deviceBindingConflict({
            installationIdMasked: maskInstallationId(record.installationId),
            detail: String(error?.message ?? ""),
          })
        }
        throw error
      }
    }

    if (!record.inferenceToken || force || isInferenceTokenExpired(record, { now })) {
      const { token, serverTime } = await requestInferenceToken({ auth, account: key, fetchImpl, now })
      record = saveInstallation(key, {
        ...record,
        inferenceToken: token,
        inferenceTokenAt: now(),
        inferenceTokenServerTime: serverTime ?? "",
      })
    }

    return record
  })()

  inflight.set(key, task)
  try {
    return await task
  } finally {
    inflight.delete(key)
  }
}

export async function refreshInferenceToken({ account, auth, fetchImpl, now = Date.now } = {}) {
  if (typeof account !== "string" || account.trim() === "") {
    throw new ApiError("缺少账号指纹，无法换推理令牌", { status: 400, code: "invalid_request" })
  }
  const key = String(account)
  const { record } = ensureInstallation({ account: key, now })
  const { token, serverTime } = await requestInferenceToken({ auth, account: key, fetchImpl, now })
  return saveInstallation(key, {
    ...record,
    inferenceToken: token,
    inferenceTokenAt: now(),
    inferenceTokenServerTime: serverTime ?? "",
  })
}

function accountScopeFromProfileLazy(profile) {
  const scope = profile?.account?.uuid
  if (typeof scope !== "string" || scope.trim() === "") {
    throw new ApiError(
      "账号档案里没有 account.uuid：installationId 只能由它派生，不能用 JWT sub / 邮箱代替",
      { status: 502, code: "internal_error", body: profile },
    )
  }
  return scope
}

export function _resetInflight() {
  inflight.clear()
}

export { DeviceContractPending }
