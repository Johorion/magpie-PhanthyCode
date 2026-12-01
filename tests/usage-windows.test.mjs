import test from "node:test"
import assert from "node:assert/strict"

import { buildUsageReport } from "../src/usage-windows.mjs"
import { createUsageCache } from "../src/usage-cache.mjs"

const json = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

test("钱包 2min / 套餐 10min 缓存：各自过期才重取", async () => {
  let clock = 0
  const calls = { wallet: 0, summary: 0 }
  const fetchImpl = async (url) => {
    const pathname = new URL(String(url)).pathname
    if (pathname === "/api/oauth/usage/summary") {
      calls.summary += 1
      return json({ plan: { name: "体验版", expires_at: "2026-12-08T12:34:16.243Z" } })
    }
    if (pathname === "/api/work/rewards") {
      calls.wallet += 1
      return json({
        wallet: {
          availablePoints: 90,
          totalPoints: 100,
          reservedPoints: 0,
          expiringWithin30Days: 0,
          nextExpiry: null,
        },
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }

  const walletCache = createUsageCache({ ttlMs: 2 * 60_000, failTtlMs: 5_000, now: () => clock })
  const summaryCache = createUsageCache({ ttlMs: 10 * 60_000, failTtlMs: 5_000, now: () => clock })
  const opts = { auth: { access: "access-test" }, fetchImpl, key: "acct", walletCache, summaryCache }

  const first = await buildUsageReport(opts)
  assert.equal(first.plan, "体验版")
  assert.equal(first.until, "2026-12-08T12:34:16.243Z")
  assert.equal(first.windows.length, 1)
  assert.equal(first.windows[0].name, "积分余额")
  assert.equal(first.windows[0].used, 10)
  assert.deepEqual(calls, { wallet: 1, summary: 1 })

  clock = 61_000
  const second = await buildUsageReport(opts)
  assert.ok(Array.isArray(second.windows) && second.windows.length > 0)
  assert.deepEqual(calls, { wallet: 1, summary: 1 }, "61 秒时钱包与套餐都还在缓存里")

  clock = 121_000
  const third = await buildUsageReport(opts)
  assert.ok(Array.isArray(third.windows) && third.windows.length > 0)
  assert.deepEqual(calls, { wallet: 2, summary: 1 }, "钱包 2 分钟过期重取，套餐 10 分钟仍在缓存里")
})
