import test, { after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "pw-plan-refusal-"))
process.env.USERPROFILE = home
process.env.HOME = home

const { PhanthyCodeAuthPlugin } = await import("../index.mjs")
const { _resetInflight } = await import("../src/production-auth.mjs")
const { saveInstallation } = await import("../src/device-key.mjs")
const { generateEd25519KeyPair } = await import("../src/proof.mjs")
const { installationIdFromPublicKey } = await import("../src/installation-id.mjs")
const { fakeInferenceToken } = await import("./helpers/inference-token.mjs")

after(() => rmSync(home, { recursive: true, force: true }))
beforeEach(() => _resetInflight())

const AUTH = { type: "oauth", access: "access-test" }

function readyInstallation(account) {
  const identity = generateEd25519KeyPair()
  const device = generateEd25519KeyPair()
  const inference = generateEd25519KeyPair()
  saveInstallation(account, {
    account,
    installationId: installationIdFromPublicKey(identity.publicKeyB64Url),
    installationIdSource: "public_key",
    accountScope: "scope-test",
    registeredAt: 1,
    registrationStatus: 200,
    publicKey: identity.publicKeyB64Url,
    privateKey: identity.privateKeyB64Url,
    devicePublicKey: device.publicKeyB64Url,
    devicePrivateKey: device.privateKeyB64Url,
    inferencePublicKey: inference.publicKeyB64Url,
    inferencePrivateKey: inference.privateKeyB64Url,
    inferenceToken: fakeInferenceToken({ inferencePublicKey: inference.publicKeyB64Url }),
    inferenceTokenAt: 1,
    sessionId: "session-test",
  })
}

async function respondWith(account, status, body) {
  readyInstallation(account)
  const fetchImpl = async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "content-length": "999" },
    })
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
  const loader = await plugin.auth.loader(async () => ({ ...AUTH, uid: account }), { id: "phanthycode" })
  const res = await loader.fetch("https://code.phanthy.com/v1/messages", {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.3", messages: [] }),
  })
  return { res, body }
}

const ENTITLEMENT = { error: { code: "model_not_allowed", message: "model not allowed for this plan" } }

for (const status of [400, 402, 403]) {
  test(`${status} + model_not_allowed → 404（只搁置这个模型，不判额度/账号）`, async () => {
    const { res, body } = await respondWith(`acct-ent-${status}`, status, ENTITLEMENT)
    assert.equal(res.status, 404)
    assert.equal(await res.text(), JSON.stringify(body), "上游原文必须保留（R7）")
  })
}

test("402 + plan_required → 403（套餐问题）且带 X-Magpie-Sign-In: kept", async () => {
  const body = { error: { code: "plan_required", message: "missing_or_expired_plan" } }
  const { res } = await respondWith("acct-plan", 402, body)
  assert.equal(res.status, 403)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept", "403 绝不能停用整个账号（R5）")
})

test("402 + insufficient_credits 保持 402（这才是真的积分用尽）", async () => {
  const body = { error: { code: "insufficient_credits", message: "insufficient_credits" } }
  const { res } = await respondWith("acct-money", 402, body)
  assert.equal(res.status, 402)
  assert.equal(res.headers.get("x-magpie-vendor-status"), null, "状态没变就不该重建响应")
})

test("403 + model_not_entitled → 404（模型级，不杀账号）", async () => {
  const body = { error: { code: "model_not_entitled", message: "model_not_entitled" } }
  const { res } = await respondWith("acct-not-entitled", 403, body)
  assert.equal(res.status, 404)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
})

test("401 + disabled_account → 403 + kept（账号禁用不是登录过期，重登无用）", async () => {
  const body = { error: { code: "disabled_account", message: "This account has been disabled." } }
  const { res } = await respondWith("acct-disabled", 401, body)
  assert.equal(res.status, 403)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept", "不能把账号摘掉再催用户重登")
  assert.equal(await res.text(), JSON.stringify(body), "上游原文必须保留（R7）")
})

test("refresh：禁用账号落 403 account_disabled；invalid_grant 文案写清两种可能", async () => {
  const json = (body, status = 400) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

  const disabled = await PhanthyCodeAuthPlugin(
    {},
    { fetch: async () => json({ error: { code: "disabled_account", message: "This account has been disabled." } }) },
  )
  await assert.rejects(
    () => disabled.auth.refresh({ refresh: "rt-disabled" }),
    (error) => {
      assert.equal(error.status, 403)
      assert.equal(error.code, "account_disabled")
      assert.equal(error.signIn, undefined, "不能带 signIn：重登永远恢复不了")
      assert.match(error.message, /禁用|此账户已被禁用/)
      return true
    },
  )

  const invalid = await PhanthyCodeAuthPlugin(
    {},
    { fetch: async () => json({ error: { code: "invalid_grant", message: "Refresh token is invalid or expired." } }) },
  )
  await assert.rejects(
    () => invalid.auth.refresh({ refresh: "rt-invalid" }),
    (error) => {
      assert.equal(error.signIn, "expired")
      assert.match(error.message, /此账户已被禁用/, "要告诉用户去网页确认是不是账号被禁用")
      assert.match(error.message, /重新登录/)
      return true
    },
  )
})
