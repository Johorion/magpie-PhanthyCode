import assert from "node:assert/strict"
import { startLoopback } from "../src/oauth-pkce.mjs"
import { RESUME_PATH, RESUME_CSP, openInProfile, renderResumePage } from "../src/resume-window.mjs"

const results = []
const ok = (name) => results.push(`PASS  ${name}`)

const pending = renderResumePage({ authorizeUrl: "https://code.phanthy.com/oauth/authorize?a=1&b=2" })
assert.match(pending, /继续授权/)
assert.match(pending, /href="https:\/\/code\.phanthy\.com\/oauth\/authorize\?a=1&amp;b=2"/, "href 必须转义 & ")
assert.doesNotMatch(pending, /<script|onclick=/i, "页面不能带脚本（CSP 也不允许）")
assert.match(
  pending,
  /http-equiv="refresh" content="25;url=https:\/\/code\.phanthy\.com\/oauth\/authorize\?a=1&amp;b=2"/,
  "待授权页要能在 25 秒后自己再试一次",
)
ok("待授权页：按钮 href 正确、& 已转义、无脚本、25 秒自动重试")

const done = renderResumePage({ authorizeUrl: "", done: true })
assert.match(done, /授权已完成/)
assert.doesNotMatch(done, /class="btn"/)
assert.doesNotMatch(done, /http-equiv="refresh"/)
ok("完成态页：无按钮、不自动跳")

const preparing = renderResumePage({ authorizeUrl: "" })
assert.match(preparing, /正在准备授权/)
ok("无 URL 时降级为「正在准备」")

const state = "test-state-123"
let authUrl = ""
const listener = await startLoopback({
  state,
  bridge: {
    path: RESUME_PATH,
    csp: RESUME_CSP,
    html: ({ done: d }) => renderResumePage({ authorizeUrl: authUrl, done: d }),
  },
  timeoutMs: 10_000,
})
authUrl = `https://code.phanthy.com/oauth/authorize?redirect_uri=${encodeURIComponent(listener.redirectUri)}&state=${state}`

assert.equal(listener.bridgeUri, `http://127.0.0.1:${listener.port}${RESUME_PATH}`)
ok("bridgeUri 与回调同端口：" + listener.bridgeUri)

const r1 = await fetch(listener.bridgeUri)
const body1 = await r1.text()
assert.equal(r1.status, 200)
assert.equal(r1.headers.get("content-security-policy"), RESUME_CSP)
assert.match(body1, /继续授权/)
assert.ok(
  body1.includes(encodeURIComponent(listener.redirectUri)),
  "页面里的授权 URL 必须是本次的（redirect_uri 已 URL 编码）",
)
ok("GET /oauth/resume → 200 + 正确 CSP + 页面里带本次授权 URL")

const bad = await fetch(`${listener.redirectUri}?code=x&state=wrong`)
assert.equal(bad.status, 400)
ok("错 state 回调 → 400（不 settle）")

const stillPending = await (await fetch(listener.bridgeUri)).text()
assert.match(stillPending, /继续授权/)
ok("错 state 之后 bridge 仍可用（互不干扰）")

const waitP = listener.wait()
const good = await fetch(`${listener.redirectUri}?code=the-code&state=${state}`)
assert.equal(good.status, 200)
const got = await waitP
assert.deepEqual({ code: got.code, state: got.state }, { code: "the-code", state })
ok("正确回调 → wait() 拿到 code/state")

let closed = false
try {
  await fetch(listener.bridgeUri)
} catch {
  closed = true
}
assert.equal(closed, true)
ok("回调后端口关闭：bridge 不再响应（页面提示用户回 magpie）")

listener.close()

const calls = []
const fakeSpawn = (path, args) => {
  calls.push({ path, args })
  return { pid: 4242, on() {} }
}
const r = openInProfile({
  browser: { path: "C:/msedge.exe" },
  userDataDir: "C:/Temp/phanthy-isolated-login-abc",
  url: "https://code.phanthy.com/oauth/authorize?x=1",
  spawn: fakeSpawn,
})
assert.equal(r.ok, true)
assert.equal(r.pid, 4242)
assert.deepEqual(calls[0].args, [
  "--user-data-dir=C:/Temp/phanthy-isolated-login-abc",
  "--new-window",
  "https://code.phanthy.com/oauth/authorize?x=1",
])
ok("openInProfile：同 profile + --new-window + 目标 URL")

assert.equal(openInProfile({ browser: { path: "x" }, userDataDir: "", url: "u" }).ok, false)
assert.equal(openInProfile({ browser: null, userDataDir: "d", url: "u" }).ok, false)
assert.equal(openInProfile({ browser: { path: "x" }, userDataDir: "d", url: "" }).ok, false)
ok("openInProfile：缺 userDataDir / browser / url 时拒绝")

console.log(results.join("\n"))
console.log(`\n全部通过（${results.length} 项）`)
