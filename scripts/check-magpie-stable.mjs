#!/usr/bin/env node

import { readFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join } from "node:path"

const ROOT = process.cwd()
const HOOKS = join(ROOT, "HOOKS.md")
const FEED = "https://usemagpie.ai/api/latest?channel=stable"

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

if (!existsSync(HOOKS)) {
  console.error(COLORS.red("✗ 没有 HOOKS.md —— 请在插件模板仓库根目录跑"))
  process.exit(1)
}

const hooks = readFileSync(HOOKS, "utf8").replace(/\r\n/g, "\n")
const baselineMatch = hooks.match(/当前基线：\**\s*`?(\d+\.\d+\.\d+)`?/)
if (!baselineMatch) {
  console.error(COLORS.red("✗ HOOKS.md 里找不到「当前基线：`x.y.z`」这一行"))
  console.error(COLORS.dim("  在文件顶部按这个形状加一行：**当前基线：`0.1.1327`（稳定渠道 / Stable）**"))
  process.exit(1)
}
const baseline = baselineMatch[1]

function stableVersion() {
  const out = execFileSync("curl", ["-sS", "--max-time", "30", FEED], { encoding: "utf8" })
  const feedPayload = JSON.parse(out)
  return { version: String(feedPayload.version || ""), channel: String(feedPayload.channel || ""), published: String(feedPayload.published || "") }
}

let feed
try {
  feed = stableVersion()
} catch (e) {
  console.error(COLORS.red(`✗ 查不到稳定渠道：${String(e.stderr || e.message).trim().slice(0, 160)}`))
  console.error(COLORS.dim(`  地址：${FEED}`))
  process.exit(1)
}

if (!feed.version) {
  console.error(COLORS.red("✗ feed 里没有 version 字段 —— 接口可能变了"))
  process.exit(1)
}

console.log(COLORS.bold("\n插件契约基线检查（稳定渠道）\n"))
console.log(`  基线（HOOKS.md）  ${baseline}`)
console.log(`  稳定版（feed）    ${feed.version}${feed.published ? COLORS.dim(`  ${feed.published.slice(0, 16)}`) : ""}`)
console.log()

function cmp(a, b) {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  return 0
}

const versionGap = cmp(baseline, feed.version)

if (versionGap === 0) {
  console.log(COLORS.green("  ✓ 基线就是当前稳定版 —— 不用动"))
  console.log(COLORS.dim("\n  每版本渠道不用管：它一晚能发四个，插件相关的字段却和稳定版一致。\n"))
  process.exit(0)
}

if (versionGap > 0) {
  console.log(COLORS.yellow(`  ! 基线（${baseline}）比稳定版还新 —— 可能基线写错，或者稳定版回滚了`))
  console.log(COLORS.dim(`\n  确认一下：curl -s "${FEED}"\n`))
  process.exit(2)
}

console.log(COLORS.yellow(`  稳定版已经走到 ${feed.version}，基线还是 ${baseline} —— 该重提取了\n`))
console.log(COLORS.bold("  三步：\n"))
console.log("    1. 下载稳定版并提取它的契约：")
console.log(COLORS.dim(`       curl -sL -o /tmp/magpie-${feed.version}.exe \\`))
console.log(COLORS.dim(`         https://github.com/yetone/magpie-releases/releases/download/v${feed.version}/magpie-windows-amd64.exe`))
console.log(`       python extract-contract.py /tmp/magpie-${feed.version}.exe`)
console.log()
console.log("    2. 看契约里有没有 HOOKS.md 没写的字段：")
console.log("       node scripts/contract-diff.mjs")
console.log()
console.log("    3. 把该补的补进 HOOKS.md 的「十一之三」，然后改顶部那行基线：")
console.log(COLORS.dim(`       **当前基线：\`${feed.version}\`（稳定渠道 / Stable）**`))
console.log()
console.log(COLORS.dim("  ⚠ 只补「不写会关掉某个能力」的字段。差集里剩下的多是 GUI / tools / 内部变量，不用管。\n"))
process.exit(2)
