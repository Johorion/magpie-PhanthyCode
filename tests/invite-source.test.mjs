import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const sandbox = mkdtempSync(join(tmpdir(), "scaffold-invite-source-"))
process.env.HOME = sandbox
process.env.USERPROFILE = sandbox

const { createInviteSourceStore, parseInviteShareCode, preferredHome } = await import("../src/invite-source.mjs")
const { createInviteStore } = await import("../src/invite.mjs")

const CACHE = join(sandbox, ".cache", "magpie")
mkdirSync(CACHE, { recursive: true })

const CODE_A = "AAAAlo1ngCo2de3AAAABBBB"
const CODE_B = "BBBBlo1ngCo2de3BBBBBBBB"
const CODE_C = "CCCCLo1ngCo2de3CCCCCCCC"
const SHARE_A = `https://code.phanthy.com/r/${CODE_A}`

const textOf = (file) => readFileSync(file, "utf8")

test("parseInviteShareCode：完整官方链接 / /r/ 路径 / 裸长码，一律归一成白名单 code", () => {
  const cases = [
    [`https://code.phanthy.com/r/${CODE_A}`, CODE_A, "url"],
    [`  https://code.phanthy.com/r/${CODE_A}  `, CODE_A, "url"],
    ["https://code.phanthy.com/r/abc123", "abc123", "url"],
    ["https://code.phanthy.com/r/abc123?from=share", "abc123", "url"],
    ["https://code.phanthy.com/r/abc123#x", "abc123", "url"],
    ["/r/abc123", "abc123", "path"],
    ["/r/abc123?from=share", "abc123", "path"],
    ["r/abc123", "abc123", "path"],
    ["/r/abc123/", "abc123", "path"],
    ["abc123", "abc123", "bare"],
    ["A.B_c-1", "A.B_c-1", "bare"],
  ]
  for (const [input, code, form] of cases) {
    const v = parseInviteShareCode(input)
    assert.equal(v.ok, true, `应接受：${input}`)
    assert.equal(v.code, code, `code 归一错误：${input}`)
    assert.equal(v.form, form, `形态判定错误：${input}`)
    assert.equal(v.shareUrl, `https://code.phanthy.com/r/${code}`)
    assert.equal(v.reason, "")
  }
})

test("parseInviteShareCode：别的 origin / 非 https / 协议相对 / userinfo 一律拒绝", () => {
  const cases = [
    ["https://evil.example.com/r/abc123", "untrusted_origin"],
    ["https://code.phanthy.com.evil.example/r/abc123", "untrusted_origin"],
    ["https://evil.phanthy.com/r/abc123", "untrusted_origin"],
    ["https://code.phanthy.com:8443/r/abc123", "untrusted_origin"],
    ["//code.phanthy.com/r/abc123", "untrusted_origin"],
    ["https://user:user@code.phanthy.com/r/abc123", "untrusted_origin"],
    ["http://code.phanthy.com/r/abc123", "untrusted_scheme"],
    ["javascript:alert(1)", "untrusted_scheme"],
    ["data:text/html,r/abc123", "untrusted_scheme"],
  ]
  for (const [input, reason] of cases) {
    const v = parseInviteShareCode(input)
    assert.equal(v.ok, false, `应拒绝：${input}`)
    assert.equal(v.reason, reason, `拒绝原因错误：${input}`)
    assert.equal(v.code, "")
    assert.equal(v.shareUrl, "")
  }
})

test("parseInviteShareCode：短码不再按形状拒绝（形状只判一次）/ 凭据与 state 一律拒绝", () => {
  for (const code of ["abcd-efgh-jk23", "ABCD-EFGH-JK23", "AB-CD-EF"]) {
    const v = parseInviteShareCode(code)
    assert.equal(v.ok, true, `应当接受：${code}`)
    assert.equal(v.code, code)
    assert.equal(v.reason, "")
    assert.ok(v.shareUrl.endsWith(`/r/${code}`), "shareUrl 由 code 派生")
  }

  const cases = [
    ["rs1.AAAA.BBBB", "credential"],
    [["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "PLACEHOLDER-SIGNATURE"].join("."), "credential"],
    ["di_abcdefghijklmnopqrstuvwxyz", "credential"],
    ["Bearer abcdefghijklmnop", "credential"],
    ["sk-live-abcdefghijklmnop", "credential"],
  ]
  for (const [input, reason] of cases) {
    const v = parseInviteShareCode(input)
    assert.equal(v.ok, false, `应拒绝：${input}`)
    assert.equal(v.reason, reason, `拒绝原因错误：${input}`)
    assert.equal(v.code, "")
  }
})

test("parseInviteShareCode：路径 / 空白 / 超长 / 非白名单字符一律 invalid_code", () => {
  const cases = [
    ["", "empty"],
    [null, "empty"],
    [undefined, "empty"],
    [123, "empty"],
    ["   ", "empty"],
    ["abc def", "invalid_code"],
    ["abc/def", "invalid_code"],
    ["../etc/passwd", "invalid_code"],
    [".", "invalid_code"],
    ["-", "invalid_code"],
    ["...", "invalid_code"],
    ["a".repeat(201), "invalid_code"],
    ["https://code.phanthy.com/r/", "invalid_code"],
    ["https://code.phanthy.com/r/abc/def", "invalid_code"],
    ["https://code.phanthy.com/r/abc%2Fdef", "invalid_code"],
    ["https://code.phanthy.com/login?next=/r/abc", "invalid_code"],
    ["/login?referral_state=rs1.x", "invalid_code"],
  ]
  for (const [input, reason] of cases) {
    const v = parseInviteShareCode(input)
    assert.equal(v.ok, false, `应拒绝：${String(input)}`)
    assert.equal(v.reason, reason, `拒绝原因错误：${String(input)}`)
    assert.equal(v.code, "")
    assert.equal(v.shareUrl, "")
  }
})

test("noteAccount：firstSeenAt 只写一次，重登旧号不改它（否则自动源会被旧号抢走）", () => {
  const s = createInviteSourceStore("zzsrc-first-seen")
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "旧的显示名", at: 1_000 })
  s.noteAccount({ uid: "u2", accountScope: "scope-2", accountId: "新号", at: 2_000 })
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "改名后", at: 9_000 })

  const accounts = s.readAccounts()
  assert.equal(accounts.u1.firstSeenAt, 1_000)
  assert.equal(accounts.u1.lastSeenAt, 9_000)
  assert.equal(accounts.u1.accountId, "改名后")
  assert.equal(accounts.u1.accountScope, "scope-1")
  assert.equal(accounts.u2.firstSeenAt, 2_000)

  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })
  s.saveCode({ uid: "u2", code: CODE_B, at: 2_000 })
  assert.equal(s.resolve({ preferFirst: false }).uid, "u2")
})

test("noteAccount：空 uid 不写、不建账号（uid 必须是 metadata.userId 的稳定指纹）", () => {
  const s = createInviteSourceStore("zzsrc-blank-uid")
  assert.equal(s.noteAccount({ uid: "", accountScope: "s", accountId: "a" }), null)
  assert.equal(s.noteAccount({ uid: "   ", accountScope: "s", accountId: "a" }), null)
  assert.equal(s.noteAccount({ accountScope: "s", accountId: "a" }), null)
  assert.deepEqual(s.readAccounts(), {})
})

test("resolve：off = 最新首次见到的账号；它没码就退回上一个有码的账号", () => {
  const s = createInviteSourceStore("zzsrc-off")
  s.noteAccount({ uid: "older", accountScope: "scope-old", accountId: "旧号", at: 1_000 })
  s.saveCode({ uid: "older", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "newer", accountScope: "scope-new", accountId: "新号", at: 2_000 })

  const first = s.resolve({ preferFirst: false })
  assert.equal(first.kind, "latest")
  assert.equal(first.uid, "older")
  assert.equal(first.code, CODE_A)
  assert.equal(first.shareUrl, SHARE_A)
  assert.equal(first.accountScope, "scope-old")
  assert.equal(first.accountId, "旧号")
  assert.equal(first.reason, "")

  s.saveCode({ uid: "newer", code: CODE_B, at: 2_000 })
  const second = s.resolve({ preferFirst: false })
  assert.equal(second.kind, "latest")
  assert.equal(second.uid, "newer")
  assert.equal(second.code, CODE_B)
})

test("resolve：off 跳过 eligible===false 的账号（死号不参与），仍往前退", () => {
  const s = createInviteSourceStore("zzsrc-off-dead")
  s.noteAccount({ uid: "older", accountScope: "scope-old", accountId: "旧号", at: 1_000 })
  s.saveCode({ uid: "older", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "newer", accountScope: "scope-new", accountId: "新号", at: 2_000 })
  s.saveCode({ uid: "newer", code: CODE_B, at: 2_000 })

  s.markEligibility({ uid: "newer", eligible: false, reason: "desktop_required" })
  const v = s.resolve({ preferFirst: false })
  assert.equal(v.uid, "older")
  assert.equal(v.code, CODE_A)

  assert.equal(s.readCode("newer").code, CODE_B)
  s.markEligibility({ uid: "newer", eligible: true })
  assert.equal(s.resolve({ preferFirst: false }).uid, "newer")
})

test("resolve：on = 首选账号，即使它不是最新那个（首选优先）", () => {
  const s = createInviteSourceStore("zzsrc-on")
  s.noteAccount({ uid: "old", accountScope: "scope-old", accountId: "首选", at: 1_000 })
  s.saveCode({ uid: "old", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "new", accountScope: "scope-new", accountId: "最新", at: 2_000 })
  s.saveCode({ uid: "new", code: CODE_B, at: 2_000 })

  const v = s.resolve({ preferFirst: true, preferredUid: "old" })
  assert.equal(v.kind, "preferred")
  assert.equal(v.uid, "old")
  assert.equal(v.code, CODE_A)
  assert.equal(v.accountScope, "scope-old")
  assert.equal(v.accountId, "首选")
  assert.equal(v.reason, "")
})

test("resolve：首选没码 → 只回 reserved，绝不静默换别的账号", () => {
  const s = createInviteSourceStore("zzsrc-on-nocode")
  s.noteAccount({ uid: "old", accountScope: "scope-old", accountId: "有码的旧号", at: 1_000 })
  s.saveCode({ uid: "old", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "preferred", accountScope: "scope-p", accountId: "首选", at: 2_000 })

  const v = s.resolve({
    preferFirst: true,
    preferredUid: "preferred",
    reservedCode: SHARE_A.replace(CODE_A, CODE_C),
  })
  assert.equal(v.kind, "reserved")
  assert.equal(v.code, CODE_C)
  assert.equal(v.uid, "")
  assert.equal(v.accountScope, "")
  assert.equal(v.accountId, "")
  assert.equal(v.reason, "preferred_no_code")
  assert.notEqual(v.code, CODE_A)

  const none = s.resolve({ preferFirst: true, preferredUid: "preferred" })
  assert.equal(none.kind, "none")
  assert.equal(none.code, "")
  assert.equal(none.reason, "preferred_no_code")
})

test("resolve：首选被判死 / 首选 uid 未知 / 没给首选 → 都只回 reserved", () => {
  const s = createInviteSourceStore("zzsrc-on-blocked")
  s.noteAccount({ uid: "old", accountScope: "scope-old", accountId: "有码的旧号", at: 1_000 })
  s.saveCode({ uid: "old", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "dead", accountScope: "scope-d", accountId: "死号", at: 3_000 })
  s.saveCode({ uid: "dead", code: CODE_B, at: 3_000 })
  s.markEligibility({ uid: "dead", eligible: false, reason: "sign_in_expired" })

  const reserved = { reservedCode: CODE_C }

  const dead = s.resolve({ preferFirst: true, preferredUid: "dead", ...reserved })
  assert.equal(dead.kind, "reserved")
  assert.equal(dead.reason, "preferred_ineligible")

  const ghost = s.resolve({ preferFirst: true, preferredUid: "ghost", ...reserved })
  assert.equal(ghost.kind, "reserved")
  assert.equal(ghost.reason, "preferred_no_code")

  const missing = s.resolve({ preferFirst: true, ...reserved })
  assert.equal(missing.kind, "reserved")
  assert.equal(missing.reason, "preferred_missing")
  assert.equal(missing.code, CODE_C)
})

test("resolve：什么都没有 → 空（不抛、不造码），off 时才落到 reserved", () => {
  const s = createInviteSourceStore("zzsrc-empty")
  const empty = s.resolve({ preferFirst: false })
  assert.equal(empty.kind, "none")
  assert.equal(empty.code, "")
  assert.equal(empty.shareUrl, "")
  assert.equal(empty.reason, "no_account_code")

  const v = s.resolve({ preferFirst: false, reservedCode: `  ${SHARE_A}  ` })
  assert.equal(v.kind, "reserved")
  assert.equal(v.code, CODE_A)
  assert.equal(v.shareUrl, SHARE_A)
  assert.equal(v.uid, "")
})

test("resolve：短码可当预留源（形状只判一次）；别的 origin / 空格仍然 reserved_unusable", () => {
  const s = createInviteSourceStore("zzsrc-reserved-bad")
  const ok = s.resolve({ preferFirst: false, reservedCode: "abcd-efgh-jk23" })
  assert.equal(ok.kind, "reserved")
  assert.equal(ok.code, "abcd-efgh-jk23")

  for (const bad of ["https://evil.example.com/r/abc123", "abc def"]) {
    const v = s.resolve({ preferFirst: false, reservedCode: bad })
    assert.equal(v.kind, "none", `不许用：${bad}`)
    assert.equal(v.code, "")
    assert.equal(v.reason, "reserved_unusable")
  }
})

test("resolve：返回形状固定（调用方不必猜字段）", () => {
  const s = createInviteSourceStore("zzsrc-shape")
  const keys = ["accountId", "accountScope", "code", "kind", "reason", "shareUrl", "uid"]
  assert.deepEqual(Object.keys(s.resolve({})).sort(), keys)

  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })
  const v = s.resolve({ preferFirst: false })
  assert.deepEqual(Object.keys(v).sort(), keys)
  assert.equal(v.shareUrl, SHARE_A)
})

test("预留码不被自动派生覆盖：本模块只写 accounts / code，绝不碰 <prefix>-invite.json", () => {
  const prefix = "zzsrc-reserved"
  const reserved = createInviteStore(prefix)
  reserved.write("RESERVEDcodeA1", { source: "chosen" })
  const before = readFileSync(reserved.file)

  const s = createInviteSourceStore(prefix)
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })
  s.markEligibility({ uid: "u1", eligible: true, reason: "" })
  s.resolve({ preferFirst: true, preferredUid: "u1", reservedCode: "RESERVEDcodeA1" })
  s.resolve({ preferFirst: false })
  s.resolve({ preferFirst: false, reservedCode: "abcd-efgh-jk23" })

  assert.deepEqual(readFileSync(reserved.file), before)
  assert.equal(reserved.read(), "RESERVEDcodeA1")

  const mine = readdirSync(CACHE).filter((n) => n.startsWith(`${prefix}-`) && n !== `${prefix}-invite.json`)
  for (const name of mine) {
    assert.match(name, new RegExp(`^${prefix}-invite-(?:accounts|code-[A-Za-z0-9_-]{1,64})\\.json$`), name)
  }
})

test("saveCode / readCode：按 uid 隔离；同显示名不同 uid 也不撞", () => {
  const s = createInviteSourceStore("zzsrc-isolate")
  s.noteAccount({ uid: "uid-1", accountScope: "scope-1", accountId: "138****8000", at: 1_000 })
  s.noteAccount({ uid: "uid-2", accountScope: "scope-2", accountId: "138****8000", at: 2_000 })

  s.saveCode({ uid: "uid-1", code: CODE_A, at: 1_000 })
  s.saveCode({ uid: "uid-2", code: CODE_B, at: 2_000 })

  assert.equal(s.readCode("uid-1").code, CODE_A)
  assert.equal(s.readCode("uid-2").code, CODE_B)
  assert.equal(s.readCode("uid-1").shareUrl, SHARE_A)
  assert.notEqual(s.codeFile("uid-1"), s.codeFile("uid-2"))
  assert.equal(s.readCode("uid-3"), null)

  const index = textOf(s.indexFile)
  assert.ok(!index.includes(CODE_A))
  assert.ok(!index.includes(CODE_B))
  assert.ok(index.includes("uid-1"))
  assert.ok(index.includes("uid-2"))
})

test("文件名不承载 uid 的危险字符（不许路径穿越、不许落盘到缓存目录外）", () => {
  const s = createInviteSourceStore("zzsrc-safe-name")
  const weird = "../../etc/passwd"
  s.noteAccount({ uid: weird, accountScope: "scope-w", accountId: "怪 uid", at: 1_000 })
  s.saveCode({ uid: weird, code: CODE_A, at: 1_000 })

  const names = readdirSync(CACHE).filter((n) => n.startsWith("zzsrc-safe-name-invite-code-"))
  assert.equal(names.length, 1)
  assert.match(names[0], /^zzsrc-safe-name-invite-code-[A-Za-z0-9_-]{1,64}\.json$/)
  assert.equal(s.readCode(weird).code, CODE_A)
  assert.ok(!existsSync(join(sandbox, "etc")))
})

test("落盘只存白名单字段：token / referralState / authorization 一律不进文件", () => {
  const s = createInviteSourceStore("zzsrc-secrets")
  s.noteAccount({
    uid: "u1",
    accountScope: "scope-1",
    accountId: "a1",
    at: 1_000,
    token: "SECRET-TOKEN",
    access: "SECRET-TOKEN",
    referralState: "rs1.SECRET",
  })
  s.saveCode({
    uid: "u1",
    code: CODE_A,
    at: 1_000,
    token: "SECRET-TOKEN",
    access_token: "SECRET-TOKEN",
    referralState: "rs1.SECRET",
    authorization: "Bearer SECRET-TOKEN",
  })
  s.markEligibility({ uid: "u1", eligible: true, reason: "ok" })

  const index = textOf(s.indexFile)
  const code = textOf(s.codeFile("u1"))
  for (const text of [index, code]) {
    assert.ok(!text.includes("SECRET-TOKEN"), "不许把凭据写进缓存")
    assert.ok(!text.includes("rs1."), "不许把 referral_state 写进缓存")
    assert.doesNotMatch(text, /"(?:token|access|access_token|refresh|referralState|authorization)"/)
  }

  assert.deepEqual(Object.keys(JSON.parse(code)).sort(), ["at", "code", "shareUrl", "slot", "uid"])
  assert.deepEqual(
    Object.keys(JSON.parse(index).u1).sort(),
    ["accountId", "accountScope", "eligible", "firstSeenAt", "lastSeenAt", "reason"],
  )
})

test("saveCode：空码 / 非法码 / 短码绝不覆盖旧值（空值不写是硬规矩）", () => {
  const s = createInviteSourceStore("zzsrc-no-overwrite")
  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })

  assert.equal(s.saveCode({ uid: "u1", code: "", at: 2_000 }), null)
  assert.equal(s.saveCode({ uid: "u1", code: "   ", at: 3_000 }), null)
  assert.equal(s.saveCode({ uid: "u1", code: "abcd-efgh-jk23", at: 4_000 }).code, "abcd-efgh-jk23")
  s.saveCode({ uid: "u1", code: CODE_A, at: 4_500 })
  assert.equal(s.saveCode({ uid: "u1", code: "rs1.x", at: 5_000 }), null)

  assert.equal(s.readCode("u1").code, CODE_A)
})

test("saveCode：上游给的跨 origin share_url 绝不落盘，改用 code 派生", () => {
  const s = createInviteSourceStore("zzsrc-share-url")
  s.saveCode({ uid: "u1", code: CODE_A, shareUrl: `https://evil.example.com/r/${CODE_A}`, slot: 1, at: 1_000 })
  assert.equal(s.readCode("u1").shareUrl, SHARE_A)
  assert.ok(!textOf(s.codeFile("u1")).includes("evil.example.com"))

  s.saveCode({ uid: "u2", code: CODE_B, shareUrl: SHARE_A, slot: 2, at: 1_000 })
  const second = s.readCode("u2")
  assert.equal(second.code, CODE_B)
  assert.equal(second.shareUrl, `https://code.phanthy.com/r/${CODE_B}`)
  assert.equal(second.slot, 2)
})

test("readCode / readAccounts：坏 JSON、坏码、坏索引都当没有，不抛", () => {
  const s = createInviteSourceStore("zzsrc-corrupt")
  s.noteAccount({ uid: "u0", accountScope: "scope-0", accountId: "a0", at: 1_000 })

  writeFileSync(s.codeFile("u1"), "{not json")
  assert.equal(s.readCode("u1"), null)

  writeFileSync(s.codeFile("u2"), JSON.stringify({ code: "rs1.SECRET", at: 1 }))
  assert.equal(s.readCode("u2"), null)

  writeFileSync(s.indexFile, "[1,2,3]")
  assert.deepEqual(s.readAccounts(), {})
  assert.equal(s.resolve({ preferFirst: false }).kind, "none")
})

test("markEligibility：只给已经见过的账号记资格（不凭空造账号，也不改 firstSeenAt）", () => {
  const s = createInviteSourceStore("zzsrc-eligibility")
  assert.equal(s.markEligibility({ uid: "ghost", eligible: true }), null)
  assert.deepEqual(s.readAccounts(), {})

  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  const v = s.markEligibility({ uid: "u1", eligible: false, reason: "desktop_required", at: 9_000 })
  assert.equal(v.eligible, false)
  assert.equal(v.reason, "desktop_required")
  assert.equal(v.firstSeenAt, 1_000)
  assert.equal(v.lastSeenAt, 1_000)

  s.markEligibility({ uid: "u1", eligible: "yes" })
  assert.equal(s.readAccounts().u1.eligible, false)

  s.markEligibility({ uid: "u1", eligible: true, reason: "" })
  assert.equal(s.readAccounts().u1.eligible, true)
  assert.equal(s.readAccounts().u1.reason, undefined)
})

test("落盘：原子替换（无 .tmp 残留）、JSON 完整、POSIX 权限 0600", () => {
  const s = createInviteSourceStore("zzsrc-atomic")
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })

  assert.deepEqual(readdirSync(CACHE).filter((n) => n.endsWith(".tmp")), [])
  assert.doesNotThrow(() => JSON.parse(textOf(s.indexFile)))
  assert.doesNotThrow(() => JSON.parse(textOf(s.codeFile("u1"))))

  if (process.platform !== "win32") {
    assert.equal(statSync(s.indexFile).mode & 0o777, 0o600)
    assert.equal(statSync(s.codeFile("u1")).mode & 0o777, 0o600)
  }
})

test("createInviteSourceStore：只写 ~/.cache/magpie（不碰 ~/.config/magpie）", () => {
  const s = createInviteSourceStore("zzsrc-dir")
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  s.saveCode({ uid: "u1", code: CODE_A, at: 1_000 })

  assert.ok(s.indexFile.startsWith(CACHE))
  assert.ok(s.codeFile("u1").startsWith(CACHE))
  assert.deepEqual(readdirSync(sandbox), [".cache"])
})

test("preferredHome：first:true → 最小正 order → 第一行，只看本 provider 且有 home 的行", () => {
  const rows = [
    { agent: "plugin:other", home: "other#1", first: true, order: 1 },
    { agent: "plugin:phanthycode", home: "phanthycode#2", order: 2 },
    { agent: "plugin:phanthycode", home: "   ", order: 0 },
    { agent: "plugin:phanthycode", home: "phanthycode#3", first: true, order: 3 },
  ]
  assert.equal(preferredHome(rows, "phanthycode"), "phanthycode#3")

  const noFirst = rows.map(({ first, ...row }) => row)
  assert.equal(preferredHome(noFirst, "phanthycode"), "phanthycode#2")

  const flat = [
    { agent: "plugin:phanthycode", home: "h0", order: 0 },
    { agent: "plugin:phanthycode", home: "h1", order: -1 },
    { agent: "plugin:phanthycode", home: "h2" },
  ]
  assert.equal(preferredHome(flat, "phanthycode"), "h0")

  assert.equal(preferredHome([], "phanthycode"), "")
  assert.equal(preferredHome(null, "phanthycode"), "")
  assert.equal(preferredHome(rows, "nope"), "")
  assert.equal(preferredHome(rows, ""), "")
})

test("preferredHome 的返回值可以直接喂给 resolve（home 只是入口，键仍是 uid）", () => {
  const rows = [
    { agent: "plugin:phanthycode", home: "phanthycode#1", order: 1, first: true },
    { agent: "plugin:phanthycode", home: "phanthycode#2", order: 2 },
  ]
  assert.equal(preferredHome(rows, "phanthycode"), "phanthycode#1")

  const s = createInviteSourceStore("zzsrc-home-to-uid")
  s.noteAccount({ uid: "uid-from-home", accountScope: "scope-1", accountId: "首选", at: 1_000 })
  s.saveCode({ uid: "uid-from-home", code: CODE_A, at: 1_000 })
  const v = s.resolve({ preferFirst: true, preferredUid: "uid-from-home" })
  assert.equal(v.kind, "preferred")
  assert.equal(v.code, CODE_A)
})

test("markAttempt：冷却时间落盘（重启进程也生效），readAccount 读得回", () => {
  const s = createInviteSourceStore("zzsrc-attempt")
  s.noteAccount({ uid: "u1", accountScope: "scope-1", accountId: "a1", at: 1_000 })
  assert.equal(s.readAccount("u1").attemptedAt, undefined, "没尝试过就不许有这个键")

  s.markAttempt({ uid: "u1", at: 5_000, reason: "timeout" })
  const v = s.readAccount("u1")
  assert.equal(v.attemptedAt, 5_000)
  assert.equal(v.attemptReason, "timeout")
  assert.equal(JSON.parse(textOf(s.indexFile)).u1.attemptedAt, 5_000)

  assert.equal(s.markAttempt({ uid: "ghost", at: 5_000 }), null)
})

test("dropCode：分享页 404 判死后删码，自动源退回上一个有码的账号（不无限重试死码）", () => {
  const s = createInviteSourceStore("zzsrc-drop")
  s.noteAccount({ uid: "old", accountScope: "s-old", accountId: "a-old", at: 1_000 })
  s.saveCode({ uid: "old", code: CODE_A, at: 1_000 })
  s.noteAccount({ uid: "new", accountScope: "s-new", accountId: "a-new", at: 2_000 })
  s.saveCode({ uid: "new", code: CODE_B, at: 2_000 })

  assert.equal(s.resolve({ preferFirst: false }).uid, "new")
  assert.equal(s.dropCode("new"), true)
  const v = s.resolve({ preferFirst: false })
  assert.equal(v.uid, "old")
  assert.equal(v.code, CODE_A)
  assert.doesNotThrow(() => s.dropCode("new"), "重复删不许抛")
  assert.equal(s.resolve({ preferFirst: false }).uid, "old", "死码不许复活")
})
