import {
  deviceCanonical,
  randomNonce,
  signCanonical,
  timestampNow,
  v1Canonical,
} from "./proof.mjs"
import { devicePrivateKey, identityPrivateKey } from "./device-key.mjs"
import { OFFICIAL_APP_VERSION } from "./http.mjs"

export const REGISTER_PATH = "/api/oauth/desktop-installations/register"

export const EDITION = "phanthy_work"

export function idempotencyKeyFor(installationId) {
  if (typeof installationId !== "string" || installationId.trim() === "") {
    throw new TypeError("idempotencyKeyFor: installationId 必须是非空字符串")
  }
  return `register:${installationId}`
}

export function accountScopeFromProfile(body) {
  const uuid = body?.account?.uuid
  if (typeof uuid !== "string" || uuid.trim() === "") {
    throw Object.assign(
      new Error(
        "账号档案里没有 account.uuid：accountScope 只能从这里取，" +
          "不能用 JWT sub / 邮箱 / edition 代替；先确认 GET /api/oauth/profile 的响应形状",
      ),
      { code: "internal_error", status: 502, reason: "account_scope_missing" },
    )
  }
  return uuid
}

export function platformName(platform = process.platform) {
  if (platform === "win32") return "windows"
  if (platform === "darwin") return "macos"
  return "linux"
}

export class DeviceContractPending extends Error {
  constructor(gaps) {
    super(
      `设备注册契约未确认：${gaps.join("；")}。` +
        `三项签名/密钥语义由 policy 显式给出（见 src/production-auth.mjs 的 IDENTITY_POLICY），` +
        `缺字段时插件不猜。`,
    )
    this.name = "DeviceContractPending"
    this.code = "device_contract_pending"
    this.gaps = gaps
  }
}

const SIGNERS = new Set(["identity", "device"])

export function normalizePolicy(policy) {
  if (!policy || typeof policy !== "object") {
    throw new DeviceContractPending([
      "device_signature 用哪把私钥签",
      "x-desktop-signature 用哪把私钥签",
      "device_public_key 是否必须与 public_key 不同",
    ])
  }
  const gaps = []
  if (!SIGNERS.has(policy.bindingSigner)) gaps.push("device_signature 用哪把私钥签")
  if (!SIGNERS.has(policy.headerSigner)) gaps.push("x-desktop-signature 用哪把私钥签")
  if (typeof policy.deviceKeyDistinct !== "boolean") gaps.push("device_public_key 是否必须与 public_key 不同")
  if (gaps.length > 0) throw new DeviceContractPending(gaps)
  return {
    bindingSigner: policy.bindingSigner,
    headerSigner: policy.headerSigner,
    deviceKeyDistinct: policy.deviceKeyDistinct,
  }
}

export function registrationBody({
  publicKey,
  devicePublicKey,
  deviceSignature,
  inferencePublicKey,
  edition = EDITION,
  platform = platformName(),
  version = OFFICIAL_APP_VERSION,
} = {}) {
  for (const [name, value] of Object.entries({ publicKey, devicePublicKey, deviceSignature, inferencePublicKey })) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`registrationBody: ${name} 必须是非空字符串`)
    }
  }
  return {
    public_key: publicKey,
    edition,
    platform,
    version,
    device_public_key: devicePublicKey,
    device_signature: deviceSignature,
    inference_public_key: inferencePublicKey,
  }
}

function signerFor(record, signer) {
  return signer === "device" ? devicePrivateKey(record) : identityPrivateKey(record)
}

export function buildRegistrationRequest({
  record,
  policy,
  sessionKeyPublicKey,
  accountScope,
  accessToken,
  now = Date.now,
  nonce,
  autoSign = true,
} = {}) {
  if (!record?.installationId || !record?.publicKey) {
    throw new TypeError("buildRegistrationRequest: record 缺少 installationId 或 publicKey")
  }
  if (typeof sessionKeyPublicKey !== "string" || sessionKeyPublicKey.trim() === "") {
    throw new TypeError("buildRegistrationRequest: sessionKeyPublicKey 必须是非空字符串（inference 会话公钥）")
  }
  const contract = normalizePolicy(policy)
  const scope = String(accountScope ?? record.accountScope ?? "").trim()
  if (!scope) {
    throw new DeviceContractPending(["accountScope：注册时用哪个作用域（本地无从推断，需服务端给出）"])
  }

  const devicePublicKey = contract.deviceKeyDistinct ? String(record.devicePublicKey ?? "").trim() : record.publicKey
  if (contract.deviceKeyDistinct && !devicePublicKey) {
    throw new DeviceContractPending([
      "device_public_key 需要一把与 public_key 不同的密钥，但安装记录里没有 device 密钥（先跑 ensureInstallation 的密钥迁移）",
    ])
  }

  const timestamp = timestampNow(now)
  const nonceValue = nonce ?? randomNonce()

  const canonical = deviceCanonical({
    accountScope: scope,
    installationId: record.installationId,
    publicKey: record.publicKey,
    sessionKeyPublicKey,
    timestamp,
    nonce: nonceValue,
  })

  const bindingKey = autoSign ? signerFor(record, contract.bindingSigner) : null
  const headerKey = autoSign ? signerFor(record, contract.headerSigner) : null
  const deviceSignature = autoSign ? signCanonical(bindingKey, canonical) : "SIGNATURE_PENDING"

  const body = registrationBody({
    publicKey: record.publicKey,
    devicePublicKey,
    deviceSignature,
    inferencePublicKey: sessionKeyPublicKey,
  })
  const bodyString = JSON.stringify(body)
  const idempotencyKey = idempotencyKeyFor(record.installationId)
  const headerCanonical = v1Canonical({
    method: "POST",
    upstreamPath: REGISTER_PATH,
    timestamp,
    nonce: nonceValue,
    body: bodyString,
    idempotencyKey,
  })
  const headerSignature = autoSign ? signCanonical(headerKey, headerCanonical) : "SIGNATURE_PENDING"

  return {
    body,
    bodyString,
    idempotencyKey,
    timestamp,
    nonce: nonceValue,
    canonical: { device: canonical, header: headerCanonical },
    signature: { device: deviceSignature, header: headerSignature },
    signers: { device: contract.bindingSigner, header: contract.headerSigner },
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${String(accessToken ?? "")}`,
      "x-desktop-installation-id": record.installationId,
      "x-desktop-timestamp": timestamp,
      "x-desktop-nonce": nonceValue,
      "x-desktop-signature": headerSignature,
      "idempotency-key": idempotencyKey,
    },
  }
}
