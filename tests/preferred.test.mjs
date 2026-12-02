import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const sandbox = mkdtempSync(join(tmpdir(), "scaffold-preferred-"))
process.env.HOME = sandbox
process.env.USERPROFILE = sandbox

const { PREFERRED_REASONS, pickPreferredRow, uidFromAuthEntry, readPreferredUid } =
  await import("../src/preferred.mjs")

const UID = "9f86d081884c"
const UID_OTHER = "2c26b46b68ff"

const FAKE_TOKENS = Object.freeze({
  token: "fake-token-do-not-leak",
  access: "fake-access-do-not-leak",
  refresh: "fake-refresh-do-not-leak",
  key: "fake-key-do-not-leak",
  authorization: "fake-authorization-do-not-leak",
})

function row(overrides = {}) {
  return {
    id: "row-id",
    agent: "plugin:phanthycode",
    user: "user",
    home: "phanthycode",
    seen: "2026-11-09T00:00:00Z",
    on: true,
    auth: "auth-id",
    first: false,
    order: 0,
    ...overrides,
  }
}

function authEntry(overrides = {}) {
  return {
    ...FAKE_TOKENS,
    metadata: { userId: UID, accountScope: "scope-9f86d081" },
    accountId: "138****8000",
    ...overrides,
  }
}

function tempConfigDir() {
  return mkdtempSync(join(tmpdir(), "preferred-cfg-"))
}

function writeConfig(dir, { logins, auth } = {}) {
  if (logins !== undefined) {
    writeFileSync(join(dir, "logins.json"), typeof logins === "string" ? logins : JSON.stringify(logins))
  }
  if (auth !== undefined) {
    writeFileSync(join(dir, "plugin-auth.json"), typeof auth === "string" ? auth : JSON.stringify(auth))
  }
  return dir
}

function fixture({ home = "phanthycode#1", logins, auth } = {}) {
  const dir = tempConfigDir()
  return writeConfig(dir, {
    logins: logins ?? [row({ home, first: true, order: 1 })],
    auth: auth ?? { [home]: authEntry() },
  })
}

test("PREFERRED_REASONS：固定七个值，且被冻结（调用方不必猜字符串）", () => {
  assert.deepEqual(Object.values(PREFERRED_REASONS).sort(), [
    "bad_config",
    "no_auth_entry",
    "no_home",
    "no_logins",
    "no_row",
    "no_uid",
    "ok",
  ])
  assert.ok(Object.isFrozen(PREFERRED_REASONS))
  assert.equal(PREFERRED_REASONS.ok, "ok")
  assert.equal(PREFERRED_REASONS.noLogins, "no_logins")
  assert.equal(PREFERRED_REASONS.noRow, "no_row")
  assert.equal(PREFERRED_REASONS.noHome, "no_home")
  assert.equal(PREFERRED_REASONS.noAuthEntry, "no_auth_entry")
  assert.equal(PREFERRED_REASONS.noUid, "no_uid")
  assert.equal(PREFERRED_REASONS.badConfig, "bad_config")
})

test("pickPreferredRow：first === true 优先于 order（哪怕 order 更大）", () => {
  const rows = [
    row({ home: "phanthycode#1", order: 1 }),
    row({ home: "phanthycode#2", order: 2 }),
    row({ home: "phanthycode#3", order: 99, first: true }),
  ]
  const picked = pickPreferredRow(rows, "phanthycode")
  assert.equal(picked, rows[2], "应返回原始行（引用相等），不是复制出来的新对象")
  assert.equal(picked.home, "phanthycode#3")
})

test("pickPreferredRow：没有 first 时取最小正 order（数字比较，不是字典序）", () => {
  const rows = [
    row({ home: "order-10", order: "10" }),
    row({ home: "order-9", order: 9 }),
    row({ home: "order-2", order: "2" }),
    row({ home: "order-3", order: 3 }),
  ]
  assert.equal(pickPreferredRow(rows, "phanthycode").home, "order-2")
})

test("pickPreferredRow：order 非法 / 缺失 / 非正一律忽略，退到第一行", () => {
  const rows = [
    row({ home: "bad-string", order: "not-a-number" }),
    row({ home: "missing" }),
    row({ home: "nan", order: Number.NaN }),
    row({ home: "inf", order: Number.POSITIVE_INFINITY }),
    row({ home: "zero", order: 0 }),
    row({ home: "negative", order: -5 }),
    row({ home: "null", order: null }),
  ]
  assert.equal(pickPreferredRow(rows, "phanthycode").home, "bad-string")
})

test("pickPreferredRow：只看 agent === plugin:<provider> 且 home 非空的行", () => {
  const rows = [
    row({ agent: "plugin:other", home: "other#1", first: true, order: 1 }),
    row({ agent: "plugin:phanthycode#1", home: "phanthycode#1", first: true, order: 1 }),
    row({ home: "   ", first: true, order: 1 }),
    row({ home: "", order: 1 }),
    row({ home: null, order: 1 }),
    row({ home: "phanthycode#2", order: 2 }),
    row({ home: "phanthycode#3", order: 3 }),
  ]
  const picked = pickPreferredRow(rows, "phanthycode")
  assert.equal(picked, rows[5])
  assert.equal(picked.home, "phanthycode#2")
})

test("pickPreferredRow：home 长得像 phanthycode#1 也不按 home 反推 provider", () => {
  const rows = [
    row({ agent: "plugin:other", home: "phanthycode#1", first: true, order: 1 }),
    row({ agent: "plugin:phanthycode", home: "phanthycode#2", order: 2 }),
  ]
  assert.equal(pickPreferredRow(rows, "phanthycode").home, "phanthycode#2")
})

test("pickPreferredRow：没有匹配行 / 非数组 / provider 非法 → null（不抛）", () => {
  assert.equal(pickPreferredRow([], "phanthycode"), null)
  assert.equal(pickPreferredRow(null, "phanthycode"), null)
  assert.equal(pickPreferredRow(undefined, "phanthycode"), null)
  assert.equal(pickPreferredRow({ agent: "plugin:phanthycode", home: "x" }, "phanthycode"), null)
  assert.equal(pickPreferredRow([null, 1, "x", [], true], "phanthycode"), null)
  assert.equal(pickPreferredRow([row()], ""), null)
  assert.equal(pickPreferredRow([row()], "   "), null)
  assert.equal(pickPreferredRow([row()], null), null)
  assert.equal(pickPreferredRow([row()], 42), null)
  assert.equal(pickPreferredRow([row({ agent: "plugin:other" })], "phanthycode"), null)
  assert.equal(pickPreferredRow([row({ home: "" })], "phanthycode"), null)
  assert.equal(pickPreferredRow([row({ home: "  \t\n " })], "phanthycode"), null)
  assert.equal(pickPreferredRow([row({ agent: null })], "phanthycode"), null)
})

test("pickPreferredRow：纯函数 —— 不改输入数组、不重排、不动行对象", () => {
  const rows = [
    row({ home: "order-2", order: 2 }),
    row({ home: "order-1", order: 1 }),
    row({ home: "order-3", order: 3 }),
  ]
  const snapshot = rows.map((r) => ({ ...r }))
  const picked = pickPreferredRow(rows, "phanthycode")

  assert.equal(picked, rows[1])
  assert.deepEqual(rows, snapshot, "输入数组（含行对象）必须原样")
  assert.equal(rows[0].home, "order-2", "不许原地 sort")

  const frozen = Object.freeze([...rows])
  assert.equal(pickPreferredRow(frozen, "phanthycode").home, "order-1")
})

test("uidFromAuthEntry：只从 entry.metadata.userId 取（trim 后非空才要）", () => {
  assert.equal(uidFromAuthEntry({ metadata: { userId: UID } }), UID)
  assert.equal(uidFromAuthEntry({ metadata: { userId: `  ${UID}  ` } }), UID)
  assert.equal(uidFromAuthEntry({ metadata: { userId: UID, accountScope: "scope" } }), UID)
})

test("uidFromAuthEntry：metadata.userId 优先，其次顶层 uid（与 uidOf 同序）；org / accountId 不采纳", () => {
  assert.equal(uidFromAuthEntry({ uid: UID }), UID)
  assert.equal(uidFromAuthEntry({ metadata: { userId: UID }, uid: "other" }), UID)
  assert.equal(uidFromAuthEntry({ metadata: { userId: "" }, uid: UID }), UID)
  assert.equal(uidFromAuthEntry({ metadata: { userId: "   " }, uid: UID }), UID)
  assert.equal(uidFromAuthEntry({ metadata: {}, uid: UID }), UID)
  assert.equal(uidFromAuthEntry({ metadata: null, uid: UID }), UID)
  assert.equal(uidFromAuthEntry({ metadata: [UID], uid: UID }), UID)

  assert.equal(uidFromAuthEntry({ org: UID }), "")
  assert.equal(uidFromAuthEntry({ accountId: UID }), "")
  assert.equal(uidFromAuthEntry({ org: UID, accountId: UID }), "")
})

test("uidFromAuthEntry：非字符串 / 非对象 / 退化输入 → 空串（不抛）", () => {
  for (const entry of [
    null,
    undefined,
    "",
    "uid",
    42,
    true,
    [],
    {},
    { metadata: { userId: 42 } },
    { metadata: { userId: null } },
    { metadata: { userId: { toString: () => UID } } },
    { metadata: { userId: [UID] } },
  ]) {
    let v
    assert.doesNotThrow(() => { v = uidFromAuthEntry(entry) }, `不该抛：${JSON.stringify(entry)}`)
    assert.equal(v, "", `应返回空串：${JSON.stringify(entry)}`)
    assert.equal(typeof v, "string")
  }
})

test("readPreferredUid：ok —— 返回 {uid, home, accountId, reason}，accountId 只做展示", () => {
  const dir = fixture({ home: "phanthycode#7" })
  const v = readPreferredUid("phanthycode", { configDir: dir })
  assert.deepEqual(v, {
    uid: UID,
    home: "phanthycode#7",
    accountId: "138****8000",
    reason: PREFERRED_REASONS.ok,
  })
  assert.deepEqual(Object.keys(v).sort(), ["accountId", "home", "reason", "uid"])
})

test("readPreferredUid：home 两端空白会被 trim 后再去 plugin-auth.json 找条目", () => {
  const dir = writeConfig(tempConfigDir(), {
    logins: [row({ home: "  phanthycode#8  ", first: true, order: 1 })],
    auth: { "phanthycode#8": authEntry({ accountId: "  显示名  " }) },
  })
  const v = readPreferredUid("phanthycode", { configDir: dir })
  assert.equal(v.reason, "ok")
  assert.equal(v.home, "phanthycode#8")
  assert.equal(v.accountId, "显示名")
})

test("readPreferredUid：accountId 缺失 / 非字符串时是空串（不影响 uid）", () => {
  for (const accountId of [undefined, null, 42, {}, [], true]) {
    const dir = writeConfig(tempConfigDir(), {
      logins: [row({ home: "home#1" })],
      auth: { "home#1": authEntry({ accountId }) },
    })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, "ok", `accountId=${JSON.stringify(accountId)}`)
    assert.equal(v.uid, UID)
    assert.equal(typeof v.accountId, "string")
  }
})

test("readPreferredUid：显式 loginsFile / authFile 优先于 configDir 拼出来的路径", () => {
  const dir = tempConfigDir()
  const loginsFile = join(dir, "custom-logins.json")
  const authFile = join(dir, "custom-auth.json")
  writeFileSync(loginsFile, JSON.stringify([row({ home: "home#custom", first: true })]))
  writeFileSync(authFile, JSON.stringify({ "home#custom": authEntry() }))

  const v = readPreferredUid("phanthycode", {
    configDir: join(dir, "no-such-dir"),
    loginsFile,
    authFile,
  })
  assert.equal(v.reason, "ok")
  assert.equal(v.home, "home#custom")
  assert.equal(v.uid, UID)
})

test("readPreferredUid：默认 configDir = ~/.config/magpie（HOME 已重定向到沙箱）", () => {
  const cfg = join(homedir(), ".config", "magpie")
  mkdirSync(cfg, { recursive: true })
  writeFileSync(join(cfg, "logins.json"), JSON.stringify([row({ home: "home#default", first: true, order: 1 })]))
  writeFileSync(join(cfg, "plugin-auth.json"), JSON.stringify({ "home#default": authEntry({ accountId: "默认账号" }) }))

  const v = readPreferredUid("phanthycode")
  assert.equal(v.reason, PREFERRED_REASONS.ok)
  assert.equal(v.uid, UID)
  assert.equal(v.home, "home#default")
  assert.equal(v.accountId, "默认账号")
})

test("readPreferredUid：no_logins —— logins.json 根本不存在", () => {
  const dir = writeConfig(tempConfigDir(), { auth: { "home#1": authEntry() } })
  const v = readPreferredUid("phanthycode", { configDir: dir })
  assert.equal(v.reason, PREFERRED_REASONS.noLogins)
  assert.deepEqual(v, { uid: "", home: "", accountId: "", reason: "no_logins" })
})

test("readPreferredUid：bad_config —— logins.json 坏 JSON / 非数组 / 空文件", () => {
  for (const logins of ["{ not json", "", "null", "42", '"array"', "{}", '{"agent":"plugin:phanthycode"}']) {
    const dir = writeConfig(tempConfigDir(), { logins, auth: {} })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, PREFERRED_REASONS.badConfig, `logins=${JSON.stringify(logins)}`)
    assert.equal(v.uid, "")
  }
})

test("readPreferredUid：no_row —— 文件是数组，但没有本 provider 的行", () => {
  const cases = [
    [],
    [row({ agent: "plugin:other" })],
    [row({ agent: "plugin:phanthycode#1", home: "phanthycode#1" })],
    [row({ agent: null }), row({ agent: 42 }), null, 1, "x"],
  ]
  for (const logins of cases) {
    const dir = writeConfig(tempConfigDir(), { logins, auth: {} })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, PREFERRED_REASONS.noRow, JSON.stringify(logins))
    assert.equal(v.home, "")
  }
})

test("readPreferredUid：no_home —— 本 provider 的行 home 全是空 / 空白 / 非字符串", () => {
  const logins = [
    row({ home: "" }),
    row({ home: "   " }),
    row({ home: "\t\n" }),
    row({ home: null }),
    row({ home: 42 }),
    row({ home: {} }),
  ]
  const dir = writeConfig(tempConfigDir(), { logins, auth: {} })
  const v = readPreferredUid("phanthycode", { configDir: dir })
  assert.equal(v.reason, PREFERRED_REASONS.noHome)
  assert.equal(v.home, "")
  assert.equal(v.uid, "")
})

test("readPreferredUid：no_auth_entry —— plugin-auth.json 缺失 / 没有这个 home / 条目不是对象", () => {
  const missing = writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })] })
  assert.equal(readPreferredUid("phanthycode", { configDir: missing }).reason, PREFERRED_REASONS.noAuthEntry)

  const absent = writeConfig(tempConfigDir(), {
    logins: [row({ home: "home#1" })],
    auth: { "home#2": authEntry() },
  })
  const absentResult = readPreferredUid("phanthycode", { configDir: absent })
  assert.equal(absentResult.reason, PREFERRED_REASONS.noAuthEntry)
  assert.equal(absentResult.home, "home#1", "失败时也回传已解析的 home，便于排查")

  for (const entry of ["uid", 42, null, [], true]) {
    const dir = writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth: { "home#1": entry } })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, PREFERRED_REASONS.noAuthEntry, `entry=${JSON.stringify(entry)}`)
    assert.equal(v.uid, "")
  }
})

test("readPreferredUid：no_uid —— 条目在，但既没有 metadata.userId 也没有顶层 uid", () => {
  const entries = [
    { org: UID, accountId: "138****8000" },
    { accountId: UID },
    { metadata: {} },
    { metadata: null },
    { metadata: { userId: "" } },
    { metadata: { userId: "   " } },
    { metadata: { userId: 42 } },
    { metadata: { userId: null } },
    { metadata: [UID] },
  ]
  for (const entry of entries) {
    const dir = writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth: { "home#1": entry } })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, PREFERRED_REASONS.noUid, JSON.stringify(entry))
    assert.equal(v.uid, "")
    assert.equal(v.home, "home#1")
  }

  const dir = writeConfig(tempConfigDir(), {
    logins: [row({ home: "home#1" })],
    auth: { "home#1": { uid: UID, metadata: { email: "138****8000" } } },
  })
  const ok = readPreferredUid("phanthycode", { configDir: dir })
  assert.equal(ok.reason, "ok")
  assert.equal(ok.uid, UID)
})

test("readPreferredUid：bad_config —— plugin-auth.json 坏 JSON / 非对象 / 空文件", () => {
  for (const auth of ["{ nope", "", "[]", "null", "42", '"text"', "true"]) {
    const dir = writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth })
    const v = readPreferredUid("phanthycode", { configDir: dir })
    assert.equal(v.reason, PREFERRED_REASONS.badConfig, `auth=${JSON.stringify(auth)}`)
    assert.equal(v.home, "home#1", "已解析的 home 照常回传")
  }
})

test("readPreferredUid：bad_config —— provider / 选项形状不合法（不抛）", () => {
  const dir = tempConfigDir()
  const badProviders = ["", "   ", null, undefined, 42, true, {}, [], () => {}]
  for (const provider of badProviders) {
    let v
    assert.doesNotThrow(() => { v = readPreferredUid(provider, { configDir: dir }) })
    assert.equal(v.reason, PREFERRED_REASONS.badConfig, `provider=${String(provider)}`)
    assert.equal(v.uid, "")
  }

  const badOptions = [
    null,
    [],
    "options",
    42,
    () => {},
    { configDir: 42 },
    { configDir: "" },
    { loginsFile: "" },
    { loginsFile: null },
    { loginsFile: 42 },
    { authFile: "" },
    { authFile: [] },
    { authFile: {} },
  ]
  for (const options of badOptions) {
    let v
    assert.doesNotThrow(() => { v = readPreferredUid("phanthycode", options) })
    assert.equal(v.reason, PREFERRED_REASONS.badConfig, `options=${JSON.stringify(options)}`)
  }
})

test("readPreferredUid：任何输入都不抛，且返回形状固定（四个键都是字符串）", () => {
  const providers = [undefined, null, 0, "", "   ", "phanthycode", {}, [], Symbol("p")]
  const optionsList = [undefined, null, [], {}, { configDir: tempConfigDir() }, { loginsFile: Symbol("x") }]
  for (const provider of providers) {
    for (const options of optionsList) {
      let v
      assert.doesNotThrow(() => { v = readPreferredUid(provider, options) })
      assert.deepEqual(Object.keys(v).sort(), ["accountId", "home", "reason", "uid"])
      for (const key of ["uid", "home", "accountId", "reason"]) assert.equal(typeof v[key], "string", `${key} 必须是字符串`)
      assert.ok(Object.values(PREFERRED_REASONS).includes(v.reason), `reason 必须来自词表：${v.reason}`)
    }
  }
})

test("readPreferredUid：成功路径不含 token / access / refresh（连序列化都不含）", () => {
  const dir = fixture({ home: "home#token" })
  const v = readPreferredUid("phanthycode", { configDir: dir })

  assert.equal(v.reason, PREFERRED_REASONS.ok)
  for (const [key, value] of Object.entries(FAKE_TOKENS)) {
    assert.equal(Object.hasOwn(v, key), false, `结果里不该有 ${key}`)
    assert.equal(JSON.stringify(v).includes(value), false, `序列化结果不该含 ${key} 的值`)
  }
})

test("readPreferredUid：失败分支同样不泄露凭据（每条 reason 都过一遍）", () => {
  const cases = [
    writeConfig(tempConfigDir(), { auth: { "home#1": authEntry() } }),
    writeConfig(tempConfigDir(), { logins: "{ nope", auth: { "home#1": authEntry() } }),
    writeConfig(tempConfigDir(), { logins: [row({ agent: "plugin:other" })], auth: { "home#1": authEntry() } }),
    writeConfig(tempConfigDir(), { logins: [row({ home: "" })], auth: { "home#1": authEntry() } }),
    writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth: {} }),
    writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth: { "home#1": { ...FAKE_TOKENS } } }),
    writeConfig(tempConfigDir(), { logins: [row({ home: "home#1" })], auth: "{ nope" }),
  ]

  const reasons = new Set()
  for (const dir of cases) {
    const v = readPreferredUid("phanthycode", { configDir: dir })
    reasons.add(v.reason)
    for (const [key, value] of Object.entries(FAKE_TOKENS)) {
      assert.equal(Object.hasOwn(v, key), false, `结果里不该有 ${key}`)
      assert.equal(JSON.stringify(v).includes(value), false, `序列化结果不该含 ${key} 的值`)
    }
  }
  assert.deepEqual([...reasons].sort(), [
    "bad_config",
    "no_auth_entry",
    "no_home",
    "no_logins",
    "no_row",
    "no_uid",
  ])
})
