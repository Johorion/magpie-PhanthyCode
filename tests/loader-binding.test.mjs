import test, { after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "pw-loader-bind-"))
process.env.USERPROFILE = home
process.env.HOME = home

const { PhanthyCodeAuthPlugin } = await import("../index.mjs")
const { _resetInflight } = await import("../src/production-auth.mjs")
const { clearInstallation } = await import("../src/device-key.mjs")
const { PROFILE_PATH } = await import("../src/phanthy-api.mjs")
const { REGISTER_PATH } = await import("../src/registration.mjs")

after(() => rmSync(home, { recursive: true, force: true }))
beforeEach(() => _resetInflight())

const AUTH = { type: "oauth", access: "access-test", uid: "acct-bind" }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function recorder(routes) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    const key = Object.keys(routes).find((k) => String(url).includes(k))
    const spec = key ? routes[key] : { status: 200, body: {} }
    const out = typeof spec === "function" ? spec(url, init) : spec
    return json(out.body ?? {}, out.status ?? 200)
  }
  return { calls, fetchImpl }
}

const BINDING_409 = {
  [PROFILE_PATH]: { status: 200, body: { account: { uuid: "8f14e45f-ceea-467a-9c1f-2b3d4e5f6a7b" } } },
  [REGISTER_PATH]: { status: 409, body: { error: { code: "desktop_installation_conflict", message: "identifier does not match its public key" } } },
}

test("默认**允许**注册（0.2.15 扭转语义）；显式设 0 才拒绝，且错误是 501 not_implemented", async () => {
  delete process.env.PHANTHY_ALLOW_DEVICE_REGISTER
  clearInstallation("acct-default")
  const { calls, fetchImpl } = recorder(BINDING_409)
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
  const loader = await plugin.auth.loader(async () => ({ ...AUTH, uid: "acct-default" }), { id: "phanthycode" })

  await assert.rejects(
    () => loader.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: "{}" }),
    (error) => {
      assert.notEqual(error.status, 501, "默认不能再是「未接通」")
      assert.notEqual(error.signIn, "expired", "不能因为注册失败就停用整个账号")
      return true
    },
  )
  assert.ok(calls.length > 0, "默认配置下必须真的尝试注册")
})

test("显式 PHANTHY_ALLOW_DEVICE_REGISTER=0 → 一条请求都不发，501 说明怎么解除", async () => {
  process.env.PHANTHY_ALLOW_DEVICE_REGISTER = "0"
  clearInstallation("acct-no-register")
  const { calls, fetchImpl } = recorder(BINDING_409)
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
  const loader = await plugin.auth.loader(async () => ({ ...AUTH, uid: "acct-no-register" }), { id: "phanthycode" })

  await assert.rejects(
    () => loader.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: "{}" }),
    (error) => {
      assert.equal(error.status, 501)
      assert.equal(error.code, "not_implemented")
      assert.equal(error.signIn, undefined, "不能带 signIn：那会停用整个账号")
      assert.match(error.message, /PHANTHY_ALLOW_DEVICE_REGISTER/, "文案必须说清怎么解除")
      assert.doesNotMatch(error.message, /已绑定官方桌面端公钥/, "不能断言没验证过的结论")
      return true
    },
  )
  assert.equal(calls.length, 0, "显式 opt-out 时不能有任何请求")
  delete process.env.PHANTHY_ALLOW_DEVICE_REGISTER
})

test("loader 遇到 409：抛 device_binding_conflict，且不带 signIn（不杀账号）", async () => {
  process.env.PHANTHY_ALLOW_DEVICE_REGISTER = "1"
  delete process.env.PHANTHY_ALLOW_DEVICE_REGISTER
  process.env.PHANTHY_ALLOW_DEVICE_REGISTER = "1"
  clearInstallation("acct-bind")
  const { fetchImpl } = recorder(BINDING_409)
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
  const loader = await plugin.auth.loader(async () => AUTH, { id: "phanthycode" })

  await assert.rejects(
    () => loader.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: JSON.stringify({ model: "x" }) }),
    (error) => {
      assert.equal(error.status, 409)
      assert.equal(error.code, "device_binding_conflict")
      assert.equal(error.signIn, undefined, "不能带 signIn: expired —— 那会停用整个账号")
      assert.match(error.message, /账号级绑定|不接受第二台/)
      assert.equal(error.message.includes("8f14e45f-ceea"), false, "错误里不能出现完整 installationId")
      return true
    },
  )
})

test("第二次调用：熔断生效，零请求直接抛同一条错误", async () => {
  process.env.PHANTHY_ALLOW_DEVICE_REGISTER = "1"
  clearInstallation("acct-bind-2")
  const auth = { ...AUTH, uid: "acct-bind-2" }
  const first = recorder(BINDING_409)
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: first.fetchImpl })
  const loader = await plugin.auth.loader(async () => auth, { id: "phanthycode" })
  await assert.rejects(() => loader.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: "{}" }))

  _resetInflight()
  const second = recorder(BINDING_409)
  const plugin2 = await PhanthyCodeAuthPlugin({}, { fetch: second.fetchImpl })
  const loader2 = await plugin2.auth.loader(async () => auth, { id: "phanthycode" })
  await assert.rejects(
    () => loader2.fetch("https://code.phanthy.com/v1/messages", { method: "POST", body: "{}" }),
    (error) => error.code === "device_binding_conflict",
  )
  assert.equal(second.calls.length, 0, "熔断期内不能再发任何请求")
})

test("数据面不受影响：模型目录照常可用", async () => {
  const { fetchImpl } = recorder({
    "/api/phanthy_code/models": {
      status: 200,
      body: {
        schema_version: 1,
        default_model: "phanthy-fast",
        models: [
          {
            id: "phanthy-fast",
            label: "Phanthy Fast",
            pricing: { input_credits_per_million_tokens: 0, output_credits_per_million_tokens: 0 },
          },
        ],
      },
    },
  })
  const plugin = await PhanthyCodeAuthPlugin({}, { fetch: fetchImpl })
  const models = await plugin.provider.models({}, { auth: { ...AUTH, uid: "acct-data" } })
  assert.deepEqual(Object.keys(models), ["phanthy-fast"])
})

test("loader.fetch：非可信 origin 在读新登录态/私钥前拒绝，零出站", async () => {
  let authCalls = 0
  let upstreamCalls = 0
  const plugin = await PhanthyCodeAuthPlugin({}, {
    fetch: async () => {
      upstreamCalls += 1
      throw new Error("非可信 URL 不应到达 fetch")
    },
  })
  const loader = await plugin.auth.loader(async () => {
    authCalls += 1
    return { ...AUTH, uid: "acct-untrusted" }
  }, { id: "phanthycode" })
  assert.equal(authCalls, 1, "loader 初始化只读一次登录态")

  const inputs = [
    "https://code.phanthy.com.evil.test/v1/messages",
    new URL("https://evil.test/v1/messages"),
    new Request("http://code.phanthy.com/v1/messages", { method: "POST", body: "{}" }),
  ]
  for (const input of inputs) {
    await assert.rejects(
      () => loader.fetch(input, { method: "POST", body: "{}" }),
      (error) => error?.status === 400 && error?.code === "invalid_request" && !error?.signIn,
    )
  }
  assert.equal(authCalls, 1, "被拒绝的 URL 不得再次读取登录态")
  assert.equal(upstreamCalls, 0, "被拒绝的 URL 不得发起任何请求")
})
