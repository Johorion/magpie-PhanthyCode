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
  test(`${status} + model_not_allowed 原样返回状态与正文，不改写`, async () => {
    const { res, body } = await respondWith(`acct-ent-${status}`, status, ENTITLEMENT)
    assert.equal(res.status, status)
    assert.equal(res.headers.get("x-magpie-sign-in"), status === 402 ? "kept" : null)
    assert.equal(res.headers.get("x-magpie-vendor-status"), null)
    assert.equal(await res.text(), JSON.stringify(body), "上游原文必须原样保留")
  })
}

test("402 + plan_required 保持 402 与 kept，不改写成 403", async () => {
  const body = { error: { code: "plan_required", message: "missing_or_expired_plan" } }
  const { res } = await respondWith("acct-plan", 402, body)
  assert.equal(res.status, 402)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  assert.equal(await res.text(), JSON.stringify(body))
})

test("402 + insufficient_credits 保持 402 并带 kept", async () => {
  const body = { error: { code: "insufficient_credits", message: "insufficient_credits" } }
  const { res } = await respondWith("acct-money", 402, body)
  assert.equal(res.status, 402)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  assert.equal(res.headers.get("x-magpie-vendor-status"), null)
})

test("403 + model_not_entitled 保持 403，不写登录头", async () => {
  const body = { error: { code: "model_not_entitled", message: "model_not_entitled" } }
  const { res } = await respondWith("acct-not-entitled", 403, body)
  assert.equal(res.status, 403)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
  assert.equal(await res.text(), JSON.stringify(body))
})

test("401 + disabled_account 保持 401，不写 kept 或 expired", async () => {
  const body = { error: { code: "disabled_account", message: "This account has been disabled." } }
  const { res } = await respondWith("acct-disabled", 401, body)
  assert.equal(res.status, 401)
  assert.equal(res.headers.get("x-magpie-sign-in"), null)
  assert.equal(await res.text(), JSON.stringify(body))
})

test("401 + 登录失效证据写 expired，状态与正文原样", async () => {
  const body = { error: { code: "session_expired", message: "invalid access token" } }
  const { res } = await respondWith("acct-expired", 401, body)
  assert.equal(res.status, 401)
  assert.equal(res.headers.get("x-magpie-sign-in"), "expired")
  assert.equal(await res.text(), JSON.stringify(body))
})

test("403/404/429/5xx 原样返回，429 保留 Retry-After", async () => {
  readyInstallation("acct-passthrough")
  for (const [status, headers] of [
    [403, { "content-type": "application/json" }],
    [404, { "content-type": "application/json" }],
    [429, { "content-type": "application/json", "retry-after": "12" }],
    [500, { "content-type": "text/plain" }],
    [502, { "content-type": "text/plain" }],
    [503, { "content-type": "text/plain" }],
  ]) {
    const text = `upstream ${status}`
    const fetchImpl = async () => new Response(text, { status, headers })
    const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
    const loader = await plugin.auth.loader(async () => ({ ...AUTH, uid: "acct-passthrough" }), { id: "phanthycode" })
    const res = await loader.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: "{}" })
    assert.equal(res.status, status)
    assert.equal(res.headers.get("x-magpie-sign-in"), null)
    assert.equal(res.headers.get("x-magpie-vendor-status"), null)
    if (status === 429) assert.equal(res.headers.get("retry-after"), "12")
    assert.equal(await res.text(), text)
  }
})

test("refresh：禁用账号原样抛回上游状态与文案；invalid_grant 标 expired 并保留原文", async () => {
  const json = (body, status = 400) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

  const disabled = await PhanthyCodeAuthPlugin(
    {},
    { fetch: async () => json({ error: { code: "disabled_account", message: "This account has been disabled." } }) },
  )
  await assert.rejects(
    () => disabled.auth.refresh({ refresh: "rt-disabled" }),
    (error) => {
      assert.equal(error.status, 400)
      assert.equal(error.code, "disabled_account")
      assert.equal(error.signIn, undefined, "不能带 signIn：重登永远恢复不了")
      assert.equal(error.message, "This account has been disabled.")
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
      assert.equal(error.message, "Refresh token is invalid or expired.")
      return true
    },
  )
})
