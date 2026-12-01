import test from "node:test"
import assert from "node:assert/strict"

const { MODELS, staticModels } = await import("../src/context.mjs")

test("兜底表的 id 全部非空且唯一（写错 id = 用户选了报 404）", () => {
  const ids = MODELS.map(([id]) => id)
  assert.ok(ids.length > 0, "兜底表不能为空")
  assert.equal(new Set(ids).size, ids.length, "id 不能重复")
  for (const id of ids) {
    assert.equal(typeof id, "string")
    assert.ok(id.trim().length > 0, `空 id：${JSON.stringify(id)}`)
  }
})

test("兜底表必须包含官方默认模型 Phanthy-fast（大小写与目录一致）", () => {
  const ids = MODELS.map(([id]) => id)
  assert.ok(ids.includes("Phanthy-fast"), `缺少 Phanthy-fast，实际：${ids.join(", ")}`)
  assert.equal(ids.includes("phanthy-fast"), false, "不能再用全小写 id")
})

test("兜底表的每一行都有显示名（不能靠 id 兜底）", () => {
  for (const [id, name] of MODELS) {
    assert.equal(typeof name, "string", `${id} 缺显示名`)
    assert.ok(name.trim().length > 0, `${id} 的显示名为空`)
  }
})

test("静态表：模型库里有的 id 用库里的窗口，没有的不写 limit（不猜）", () => {
  const KNOWN = 1_000_000
  const models = staticModels({ contextOf: (id) => (id === "Phanthy-pro" ? KNOWN : undefined) })

  assert.equal(models["Phanthy-pro"].limit.context, KNOWN, "库里有就跟随实测值")
  assert.deepEqual(models["Phanthy-pro"].limit, { context: KNOWN })
  assert.equal("output" in models["Phanthy-pro"].limit, false, "limit.output 不许填常量")

  for (const [id] of MODELS) {
    if (id === "Phanthy-pro") continue
    assert.equal("limit" in models[id], false, `${id} 查不到窗口时不能编一个数字`)
  }
})

test("静态表：库本身读不到时全员不写 limit", () => {
  const models = staticModels({ contextOf: () => undefined })
  for (const [id, model] of Object.entries(models)) {
    assert.equal("limit" in model, false, `${id} 不能有 limit`)
  }
})

test("静态表：contextOf 返回脏值时不采信", () => {
  for (const dirty of [0, -1, Number.NaN, 0.5, "abc"]) {
    const models = staticModels({ contextOf: () => dirty })
    for (const [id, model] of Object.entries(models)) {
      assert.equal("limit" in model, false, `${id}：${JSON.stringify(dirty)} 不是合法窗口`)
    }
  }
})
