#!/usr/bin/env node

import { readFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, dirname, resolve } from "node:path"

const ROOT = process.cwd()
const VERBOSE = process.argv.includes("--verbose")

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

let pass = 0
const fails = []
const warns = []
const ok = (msg) => { pass++; if (VERBOSE) console.log(COLORS.green(`✓ ${msg}`)) }
const fail = (msg, detail) => { fails.push(detail ? `${msg}\n${indent(detail)}` : msg) }
const warn = (msg, detail) => { warns.push(detail ? `${msg}\n${indent(detail)}` : msg) }
const indent = (s) => String(s).split("\n").map((line) => "    " + line).join("\n")

const pkgPath = join(ROOT, "package.json")
if (!existsSync(pkgPath)) {
  console.error(COLORS.red("✗ 没有 package.json —— 请在仓库根目录跑"))
  process.exit(2)
}

function trackedFiles() {
  try {
    return execFileSync("git", ["ls-files"], { encoding: "utf8", cwd: ROOT })
      .split("\n").map((s) => s.trim()).filter(Boolean)
  } catch {
    console.error(COLORS.red("✗ 不是 git 仓库（或 git 不可用）—— 本脚本靠 git ls-files 定位文件"))
    process.exit(2)
  }
}

const FILES = trackedFiles().filter((f) => existsSync(join(ROOT, f)))
const read = (f) => readFileSync(join(ROOT, f), "utf8").replace(/\r\n/g, "\n")

;(() => {
  const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
  const parseCn = (s) => {
    if (/^\d+$/.test(s)) return Number(s)
    if (s.length === 1) return CN[s] ?? NaN
    if (s.startsWith("十")) return 10 + (CN[s[1]] ?? 0)
    if (s.includes("十")) {
      const [a, b] = s.split("十")
      return (CN[a] ?? NaN) * 10 + (b ? (CN[b] ?? 0) : 0)
    }
    return NaN
  }

  const bad = []
  for (const f of FILES.filter((x) => x.endsWith(".md"))) {
    const lines = read(f).split("\n")
    for (let i = 0; i < lines.length; i++) {
      const head = lines[i].match(/^#{1,4}\s+.*?([0-9]+|[零一二两三四五六七八九十]+)\s*条(?=$|[的会在，、。：；（）()\s])/)
      if (!head) continue
      const claimed = parseCn(head[1])
      if (!Number.isFinite(claimed) || claimed < 2) continue
      let rows = 0
      let seenHeader = false
      for (let j = i + 1; j < lines.length && j < i + 200; j++) {
        const line = lines[j]
        if (/^\s*$/.test(line)) { if (rows > 0) break; else continue }
        if (/^#{1,4}\s/.test(line)) break
        if (!/^\s*\|/.test(line)) { if (rows > 0) break; else continue }
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) { seenHeader = true; continue }
        if (!seenHeader) continue
        rows++
      }
      if (rows > 0 && rows !== claimed) {
        bad.push(`${f}:${i + 1}  标题写「${claimed} 条」，表内 ${rows} 行`)
      }
    }
  }
  if (bad.length === 0) ok("标题里的「N 条」与表内行数一致")
  else fail(`标题的条数与表格不符 —— 这是读者最容易被误导的地方`, bad.join("\n"))
})()

;(() => {
  const dead = []
  const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g
  const FILE_EXT = /\.(?:md|mjs|js|json|yml|yaml|py|sh)$/i

  for (const f of FILES.filter((x) => x.endsWith(".md"))) {
    const text = read(f)
    const baseDir = dirname(join(ROOT, f))
    linkRe.lastIndex = 0
    let m
    while ((m = linkRe.exec(text))) {
      const target = m[1].split("#")[0].split("?")[0]
      if (!target || /^[a-z]+:/i.test(target)) continue
      if (target.startsWith("/")) continue
      if (!FILE_EXT.test(target)) continue
      const abs = resolve(baseDir, target)
      if (!abs.startsWith(ROOT)) continue
      if (existsSync(abs)) continue
      const line = text.slice(0, m.index).split("\n").length
      dead.push(`${f}:${line}  → ${m[1]}`)
    }
  }
  if (dead.length === 0) ok("文档里的相对链接都指向存在的文件")
  else fail(`有 ${dead.length} 条相对链接指向不存在的文件`, dead.join("\n"))
})()

console.log()
if (VERBOSE) console.log(COLORS.dim(`—— ${FILES.length} 个被跟踪文件 ——`))
console.log(`${COLORS.bold("通过")} ${pass} · ${COLORS.yellow(`警告 ${warns.length}`)} · ${COLORS.red(`失败 ${fails.length}`)}`)
for (const w of warns) console.log(COLORS.yellow(`\n⚠ ${w}`))
for (const f of fails) console.log(COLORS.red(`\n✗ ${f}`))
if (fails.length > 0) {
  console.log(COLORS.dim("\n修法：标题条数要与表格行数一致；相对链接要指向仓库里存在的文件。"))
  process.exit(1)
}
console.log(COLORS.green("\n文档时新性检查全过"))
