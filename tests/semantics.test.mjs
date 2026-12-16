import test from "node:test"
import assert from "node:assert/strict"

import { priceOf, isUsable } from "../src/models.mjs"
import { ApiError, read } from "../src/api.mjs"
import { QuotaShapeError, toIso, usage, usageWindow } from "../src/quota.mjs"

const MULT_BASE = 3000

test("price: input_points > 0 → 有 rate，不设 free", () => {
  const p = priceOf({ inputPoints: 100 })
  assert.equal(p.known, true)
  assert.equal(p.free, false)
  assert.equal(p.rate, 100 / MULT_BASE)
})

test("price: input_points === 0 → free，且不给 rate", () => {
  const p = priceOf({ inputPoints: 0 })
  assert.deepEqual(p, { known: true, free: true, rate: 0 })
})

test("price: input_points 缺失 → 未知（不猜、不谎标免费）", () => {
  assert.equal(priceOf({}).known, false)
  assert.equal(priceOf(undefined).known, false)
  assert.equal(priceOf({ inputPoints: "" }).known, false)
  assert.equal(priceOf({ inputPoints: "abc" }).known, false)
})

test("models: VIP / 生图 / embedding 不列（选中必报错）", () => {
  assert.equal(isUsable({ id: "gpt-x" }), true)
  assert.equal(isUsable({ id: "gpt-x", tags: [{ value: "vip" }] }), false)
  assert.equal(isUsable({ id: "text-embedding-3" }), false)
  assert.equal(isUsable({ id: "flux-pro" }), false)
  assert.equal(isUsable({}), false)
})

test("api: read 原样保留非 2xx 状态码，不把 401/403/404/429/5xx 改写成别的状态", async () => {
  for (const status of [400, 401, 403, 404, 429, 500, 502, 503]) {
    const res = new Response(JSON.stringify({ error: { message: "upstream text" } }), { status })
    await assert.rejects(
      () => read(res, "https://x/y"),
      (err) => err instanceof ApiError && err.status === status && err.message === "upstream text",
    )
  }
})

test("api: read 对 401 + disabled_account 也保留上游 401 状态", async () => {
  const res = new Response(JSON.stringify({ error: { code: "disabled_account", message: "This account has been disabled." } }), { status: 401 })
  await assert.rejects(
    () => read(res),
    (err) => err instanceof ApiError && err.status === 401 && err.code === "account_disabled" && err.message === "This account has been disabled.",
  )
})

test("api: read 把非 2xx 变成异常（而不是返回一个空对象）", async () => {
  const res = new Response(JSON.stringify({ message: "bad" }), { status: 500 })
  await assert.rejects(() => read(res, "https://x/y"), (err) => err instanceof ApiError && err.status === 500)
})

test("api: read 把非 JSON 也变成异常（带原文片段，否则查不出是什么）", async () => {
  const res = new Response("<html>502 Bad Gateway</html>", { status: 200 })
  await assert.rejects(() => read(res), /不是 JSON/)
})

test("quota: 数量型没给 used → 自动按 amount/limit 算出（跨版本一致，不靠 magpie 推算）", () => {
  const w = usageWindow({ name: "积分", amount: 370, limit: 1000, unit: "积分" })
  assert.equal(w.used, 37)
  assert.equal(w.amount, 370)
  assert.equal(w.limit, 1000)
})

test("quota: amount 与 limit 必须成对，limit > 0", () => {
  assert.throws(() => usageWindow({ name: "积分", amount: 370 }), /必须成对/)
  assert.throws(() => usageWindow({ name: "积分", limit: 1000 }), /必须成对/)
  assert.throws(() => usageWindow({ name: "积分", amount: 5, limit: 0 }), /limit > 0/)
})

test("quota: 既没有 used 也没有 amount/limit、又没声明 textOnly → 抛（那是 text-only 窗口，路由不计入）", () => {
  assert.throws(() => usageWindow({ name: "5 小时", resetsAt: "2026-10-28T00:00:00Z" }), /used 必填/)
  assert.throws(() => usageWindow({ name: "5 小时", used: "37%" }), /used 必填/)
})

test("quota: text-only 窗口必须显式声明，且必须有 display", () => {
  const w = usageWindow({ name: "积分", textOnly: true, display: "1,234 剩余（上限未知）" })
  assert.equal(w.used, undefined)
  assert.equal(w.textOnly, undefined)
  assert.throws(() => usageWindow({ name: "积分", textOnly: true }), /必须有 display/)
  assert.throws(() => usageWindow({ name: "积分", textOnly: true, display: "x", used: 5 }), /不能再给/)
})

test("quota: aside 窗口不许给 amount/limit（分母是余额本身 ⇒ 永远剩余 100%）", () => {
  assert.throws(() => usageWindow({ name: "赠送", amount: 50, limit: 100, aside: true }), /假占比|剩余 100%/);
  const w = usageWindow({ name: "赠送", used: 0, aside: true, display: "5,500" })
  assert.equal(w.aside, true)
})

test("quota: 所有窗口都不参与路由 → 抛（这个号在路由里等于不存在）", () => {
  assert.throws(
    () => usage({ windows: [{ name: "赠送", used: 0, aside: true, display: "5,500" }] }),
    /所有窗口都不参与路由/,
  )
  assert.throws(
    () => usage({ windows: [{ name: "用量", textOnly: true, display: "1,234" }] }),
    /所有窗口都不参与路由/,
  )
  const u = usage({ windows: [{ name: "赠送", used: 0, aside: true, display: "5,500" }, { name: "5 小时", used: 37 }] })
  assert.equal(u.windows.length, 2)
})

test("quota: 厂商原样时间 / 秒级时间戳 → 统一成 ISO", () => {
  assert.equal(usageWindow({ name: "a", used: 1, resetsAt: "2026-10-28 23:59:59" }).resetsAt, new Date(2026, 9, 28, 23, 59, 59).toISOString())
  assert.equal(usageWindow({ name: "a", used: 1, resetsAt: 1793000000 }).resetsAt, new Date(1793000000 * 1000).toISOString())
  assert.throws(() => usageWindow({ name: "a", used: 1, resetsAt: "昨天" }), /无法解析/)
})

test("quota: 显式 offset 让无 zone 日期得到确定 instant，负偏移也生效", () => {
  const input = "2026-10-28 23:59:59"
  assert.equal(toIso(input, "time", { offset: "+08:00" }), "2026-10-28T15:59:59.000Z")
  assert.equal(toIso(input, "time", { offset: "-05:30" }), "2026-10-29T05:29:59.000Z")
  assert.equal(toIso("2026/10/28T23:59", "time", { offset: "+08:00" }), "2026-10-28T15:59:00.000Z")
  assert.equal(toIso(input), new Date(2026, 9, 28, 23, 59, 59).toISOString())
})

test("quota: 自带 Z / offset 的 ISO 不被显式 offset 覆盖", () => {
  assert.equal(toIso("2026-10-28T23:59:59Z", "time", { offset: "+08:00" }), "2026-10-28T23:59:59.000Z")
  assert.equal(toIso("2026-10-28T23:59:59+09:30", "time", { offset: "-05:30" }), "2026-10-28T14:29:59.000Z")
  assert.equal(toIso("2026-10-28T23:59:59+0930", "time", { offset: "+08:00" }), "2026-10-28T14:29:59.000Z")
})

test("quota: 秒 / 毫秒时间戳不受 offset 影响", () => {
  const ms = 1793000000000
  assert.equal(toIso(ms / 1000, "time", { offset: "+08:00" }), new Date(ms).toISOString())
  assert.equal(toIso(ms, "time", { offset: "-05:30" }), new Date(ms).toISOString())
})

test("quota: 非法 offset / 日期 / 空串抛 QuotaShapeError，null 仍表示未提供", () => {
  for (const offset of ["+8:00", "08:00", "+24:00", "+08:60", "UTC", "", null]) {
    assert.throws(() => toIso("2026-10-28 23:59:59", "time", { offset }), QuotaShapeError)
  }
  for (const input of ["2026-02-30 12:00:00", "2026-13-01 12:00:00", "2026-10-28 24:00:00", "2026-10-28 23:60:00", "2026-10-28 23:59:60", "2026-10-28 23:59:59 junk"]) {
    assert.throws(() => toIso(input, "time", { offset: "+08:00" }), QuotaShapeError)
  }
  assert.throws(() => toIso("", "time", { offset: "+08:00" }), QuotaShapeError)
  assert.throws(() => toIso("   ", "time", { offset: "+08:00" }), QuotaShapeError)
  assert.equal(toIso(null, "time", { offset: "+08:00" }), undefined)
  assert.equal(toIso(undefined, "time", { offset: "+08:00" }), undefined)
})

test("quota: 钱包型（balance）不能再给 used / amount / limit", () => {
  assert.throws(() => usageWindow({ name: "积分", balance: 6291, used: 0, unit: "积分" }), /钱包型/)
  assert.throws(() => usageWindow({ name: "积分", balance: 6291, amount: 1, limit: 2 }), /钱包型/)
  const w = usageWindow({ name: "积分", balance: 6291, unit: "积分" })
  assert.equal(w.balance, 6291)
  assert.equal(w.used, undefined)
})

test("quota: span 不是正整数 → 抛；正常窗口原样通过", () => {
  assert.throws(() => usageWindow({ name: "a", used: 1, span: 0 }), /span/)
  assert.throws(() => usageWindow({ name: "a", used: 1, span: 1.5 }), /span/)
  const w = usageWindow({ name: "5 小时", used: 37, span: 18000, resetsAt: 1793000000 })
  assert.deepEqual(w, { name: "5 小时", used: 37, span: 18000, resetsAt: new Date(1793000000 * 1000).toISOString() })
})

test("quota: 只有 balance 钱包窗口不抛（钱包窗口是路由可见的，不能被误杀）", () => {
  const u = usage({
    windows: [{ name: "积分余额", balance: 6291, unit: "积分", display: "6,291" }],
  })
  assert.equal(u.windows.length, 1)
  assert.equal(u.windows[0].balance, 6291)
  assert.equal(u.windows[0].used, undefined)
})

test("quota: textOnly 仍受约束 —— 全是 text-only 窗口照样抛（不能借 textOnly 绕过路由要求）", () => {
  assert.throws(
    () => usage({ windows: [{ name: "用量", textOnly: true, display: "1,234 剩余（上限未知）" }] }),
    /所有窗口都不参与路由/,
  )
})

test("quota: usage() 逐个过一遍窗口，并且不改动其余字段", () => {
  const u = usage({
    plan: "Pro",
    windows: [{ name: "5 小时", used: 37, span: 18000 }, { name: "积分", balance: 100, unit: "积分" }],
  })
  assert.equal(u.plan, "Pro")
  assert.equal(u.windows.length, 2)
  assert.equal(u.windows[0].used, 37)
  assert.equal(u.windows[1].balance, 100)
})
