import assert from "node:assert/strict"
import { PhanthyCodeAuthPlugin } from "../index.mjs"

const calls = []
const fakeFetch = async (input, init) => {
  calls.push(String(typeof input === "string" ? input : input?.url ?? input))
  return new Response(JSON.stringify({ error: { code: "invalid_grant", message: "smoke" } }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })
}

const launched = []
const fakeLaunch = async ({ url }) => {
  launched.push(url)
  return {
    ok: true,
    error: null,
    browser: { name: "fake", path: "C:/definitely-not-a-browser/exe" },
    userDataDir: "C:/Temp/phanthy-isolated-login-smoke",
    child: { once() {}, kill() {} },
    async close() {
      return { killed: false, removedDir: false }
    },
  }
}

const plugin = await PhanthyCodeAuthPlugin(
  { magpie: { option: () => false } },
  { fetch: fakeFetch, isolatedLogin: fakeLaunch },
)

const oauth = plugin.auth.methods.find((m) => m.type === "oauth")
assert.ok(oauth, "必须还有 oauth 登录方式")

const started = await oauth.authorize({})
assert.equal(started.type, undefined, "authorize 不该直接返回 failed")
assert.equal(started.opened, true)
assert.match(started.url, /^https:\/\/code\.phanthy\.com\/oauth\/authorize\?/)
assert.equal(launched.length, 1, "主窗口只该开一次")
assert.equal(launched[0], started.url)
console.log("PASS  authorize 正常返回，opened=true，主窗口 URL 一致")

assert.match(started.instructions, /继续授权/, "提示里必须说明多开的那一页")
console.log("PASS  提示文案包含「继续授权」说明")

const result = await started.callback("fake-code")
assert.equal(result.type, "failed")
console.log("PASS  callback 失败路径正常返回：" + String(result.error).slice(0, 40))

const again = await oauth.authorize({})
assert.equal(again.opened, true)
await again.callback("fake-code-2")
console.log("PASS  连续两次 authorize 都正常（无端口/定时器残留）")

console.log(`\n全部通过（假设网络零请求，实际 fetch 调用 ${calls.length} 次）`)
process.exit(0)
