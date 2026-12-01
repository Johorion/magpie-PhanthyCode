import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const CHECK = join(HERE, "..", "scripts", "check.mjs")

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, "")

function runCheckGate({ version, changelog }) {
  const dir = mkdtempSync(join(tmpdir(), "check-version-"))
  try {
    writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "fixture-plugin", version }, null, 2)}\n`)
    writeFileSync(join(dir, "CHANGELOG.md"), changelog)

    let out = ""
    try {
      out = execFileSync(process.execPath, [CHECK, dir], { encoding: "utf8" })
    } catch (error) {
      out = `${error.stdout ?? ""}${error.stderr ?? ""}`
    }

    const text = strip(out)
    const line = text.split("\n").find((l) => l.includes(`CHANGELOG 有 ${version} 这一段`)) ?? ""
    const mark = line.includes("✓") ? "pass" : line.includes("✗") ? "fail" : "missing"
    return { mark, text }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("真标题通过：有 `## 0.1.1` 这一节 —— 正文另写上 0.1.1763 也不影响", () => {
  const { mark } = runCheckGate({
    version: "0.1.1",
    changelog: ["# 更新记录", "", "## 0.1.1 — 2026-11-09", "", "- 修好了签到", "", "## 0.1.0 — 2026-11-09", "", "- 首个版本（magpie ≥ 0.1.1763）", ""].join("\n"),
  })
  assert.equal(mark, "pass")
})

test("正文子串不算：只有 `magpie ≥ 0.1.1763`、没有 0.1.1 标题 —— 必须失败（旧实现这里是假绿）", () => {
  const { mark, text } = runCheckGate({
    version: "0.1.1",
    changelog: ["# 更新记录", "", "## 0.1.0 — 2026-11-09", "", "- magpie ≥ 0.1.1763（稳定渠道 0.1.1327 亦可用）", ""].join("\n"),
  })
  assert.equal(mark, "fail")
  assert.match(text, /在 CHANGELOG 顶部加一节标题/)
})

test("前缀不能替版本：`## 0.1.10` 不给 0.1.1 过关", () => {
  const { mark } = runCheckGate({
    version: "0.1.1",
    changelog: ["# 更新记录", "", "## 0.1.10 — 2026-11-09", "", "- 另一个版本", ""].join("\n"),
  })
  assert.equal(mark, "fail")
})

test("版本号按字面量比对：`## 0.1x1` 不给 0.1.1 过关（点号必须转义）", () => {
  const { mark } = runCheckGate({
    version: "0.1.1",
    changelog: ["# 更新记录", "", "## 0.1x1 — 2026-11-09", "", "- 点号不转义时这里会被误判通过", ""].join("\n"),
  })
  assert.equal(mark, "fail")
})

test("带后缀的版本号：`## 0.1.1-rc.1` 只认它自己，不给 0.1.1 过关", () => {
  const rcOnly = runCheckGate({
    version: "0.1.1",
    changelog: ["# 更新记录", "", "## 0.1.1-rc.1 — 2026-11-09", ""].join("\n"),
  })
  assert.equal(rcOnly.mark, "fail")

  const exact = runCheckGate({
    version: "0.1.1-rc.1",
    changelog: ["# 更新记录", "", "## 0.1.1-rc.1 — 2026-11-09", ""].join("\n"),
  })
  assert.equal(exact.mark, "pass")
})
