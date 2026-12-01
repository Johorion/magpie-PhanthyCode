#!/usr/bin/env node

import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"

const ROOT = process.cwd()
const CONTRACT = join(ROOT, "magpie-plugin-contract-full.txt")
const HOOKS = join(ROOT, "HOOKS.md")

if (!existsSync(CONTRACT)) {
  console.error(`\n没有 ${CONTRACT}\n  先跑：python extract-contract.py\n`)
  process.exit(1)
}
if (!existsSync(HOOKS)) {
  console.error(`\n没有 HOOKS.md —— 请在模板仓库根目录跑\n`)
  process.exit(1)
}

const contractAll = readFileSync(CONTRACT, "utf8")
const hooks = readFileSync(HOOKS, "utf8")

const START = "// ---- one provider's hooks"
const startAt = contractAll.indexOf(START)
const contract = startAt >= 0 ? contractAll.slice(startAt) : contractAll
if (startAt < 0) console.log("⚠ 没找到「one provider's hooks」这一段，退回全文扫描（噪声会很多）\n")

const contractFields = new Set()
for (const line of contract.split("\n")) {
  if (/^\s*\/\//.test(line)) continue
  const m = line.match(/^\s{1,6}([a-zA-Z][a-zA-Z0-9_]{2,30})\s*:/)
  if (m) contractFields.add(m[1])
}

const hooksMentioned = new Set()
for (const m of hooks.matchAll(/`([a-zA-Z][a-zA-Z0-9_]{2,30})`/g)) hooksMentioned.add(m[1])
const hooksText = hooks.toLowerCase()

const INTERNAL = new Set([
  "const",
  "let",
  "return",
  "typeof",
  "await",
  "async",
  "function",
  "export",
  "import",
  "undefined",
  "require",
  "module",
  "process",
  "window",
  "document",
  "console",
  "Promise",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Symbol",
])

const missing = [...contractFields]
  .filter((f) => !hooksMentioned.has(f) && !hooksText.includes(f.toLowerCase()))
  .filter((f) => !INTERNAL.has(f))
  .sort()

console.log(`\n契约字段 ${contractFields.size} 个 · HOOKS.md 提到 ${hooksMentioned.size} 个标识符`)
console.log(`→ 契约里有、HOOKS.md 一个字都没提的：${missing.length} 个\n`)

if (!missing.length) {
  console.log("  （空 —— 这一份没有落后于当前二进制）\n")
  process.exit(0)
}

for (const f of missing.slice(0, 40)) console.log(`  ${f}`)
if (missing.length > 40) console.log(`  … 还有 ${missing.length - 40} 个`)

console.log(`
下一步：从上面挑出「插件该写的字段」（模型条目 / provider 条目上的），补进
HOOKS.md 的「十一之三、模型条目上的全部字段」，并把发现的缺口补进 HOOKS.md 对应章节。
其余的（magpie 内部变量、GUI 字段）不用管 —— 这个脚本宁可多报，不要漏报。

⚠ 判断依据：这个字段**不写**会不会让某个能力悄悄关掉？
   会 → 必须写。不会（只是显示用）→ 可以不写。
`)
process.exit(2)
