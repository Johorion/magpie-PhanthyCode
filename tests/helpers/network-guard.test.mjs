import test from "node:test"
import assert from "node:assert/strict"

const guard = await import("./network-guard.mjs")

test("外部地址被拦截，并计入 blocked", () => {
  const before = guard.blockedCount()
  assert.throws(
    () => globalThis.fetch("https://code.phanthy.com/api/phanthy_code/models"),
    /测试禁止真实网络|测试环境禁止外部出站/,
  )
  assert.equal(guard.blockedCount(), before + 1)
  guard.resetBlocked()
})

test("回环地址放行（不计数）", async () => {
  const before = guard.blockedCount()
  const { createServer } = await import("node:http")
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  try {
    const res = await globalThis.fetch(`http://127.0.0.1:${port}/health`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
    assert.equal(guard.blockedCount(), before, "回环不应计为出站")
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test("插件在测试环境里不注入 fetch 也不会打到外部", async () => {
  const before = guard.blockedCount()
  const { PhanthyCodeAuthPlugin } = await import("../../index.mjs")
  const plugin = await PhanthyCodeAuthPlugin({}, {})
  const models = await plugin.provider.models({}, { auth: { type: "oauth", access: "fake", uid: "guard-test" } })
  assert.ok(Object.keys(models).length > 0, "降级成静态表，而不是空表")
  assert.equal(guard.blockedCount(), before, "插件路径上没有发生外部出站")
})
