#!/usr/bin/env node

import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve, relative } from "node:path"

export const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

const SKIP_DIRS = new Set(["node_modules", ".git", "tests", "test", "dist", "coverage", ".github"])

const OWN_PRODUCT = /^(magpie|magpie-[\w.-]*|[\w.-]*magpie[\w.-]*)\//i
const RUNTIME_DEFAULT = /^(node|undici|deno|bun\/[\d.]+|go-http-client[\w./]*)$/i

export const OFFICIAL_UA_ALLOWLIST = new Set([
  "Bun/1.3.14",
  "phanthy-code-cli/2.51.0",
  "claude-cli/2.1.92 (external, cli)",
])

const UA_PATTERNS = [
  /["']user-agent["']\s*:\s*([`"'])([\s\S]*?)\1/gi,
  /\.set\(\s*["']user-agent["']\s*,\s*([`"'])([\s\S]*?)\1\s*\)/gi,
  /\.append\(\s*["']user-agent["']\s*,\s*([`"'])([\s\S]*?)\1\s*\)/gi,
  /\b(?:USER_AGENT|CLIENT_UA|UA)\s*=\s*([`"'])([\s\S]*?)\1/gi,
]

const UA_REFERENCE =
  /["']user-agent["']\s*:\s*([A-Za-z_$][\w$]*)|\.set\(\s*["']user-agent["']\s*,\s*([A-Za-z_$][\w$]*)\b\s*\)/gi

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out)
      continue
    }
    if (/\.(mjs|cjs|js|ts)$/.test(e.name) && !/\.test\.|\.spec\./.test(e.name)) out.push(join(dir, e.name))
  }
  return out
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1")
}

function lineOf(src, index) {
  return src.slice(0, index).split("\n").length
}

function joinConcatenated(src, endIdx, first) {
  let out = first
  let scanIndex = endIdx
  for (;;) {
    const m = /^\s*\+\s*([`"'])([\s\S]*?)\1/.exec(src.slice(scanIndex))
    if (!m) break
    out += m[2]
    scanIndex += m[0].length
  }
  return out
}

function hasRemoteUrl(src) {
  const urls = src.match(/https?:\/\/[^\s"'`)]+/g) ?? []
  return urls.some((u) => !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+|:\$\{[^}]*\})?(?:[/?#]|$)/i.test(u))
}

export function scanUserAgents(root) {
  const rows = []
  const files = walk(resolve(root))

  for (const file of files) {
    const rel = relative(resolve(root), file).split("\\").join("/")
    const raw = readFileSync(file, "utf8")
    const src = stripComments(raw)
    const found = []
    let sawUA = false

    for (const re of UA_PATTERNS) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(src)) !== null) {
        const joined = joinConcatenated(src, m.index + m[0].length, m[2])
        const value = joined.replace(/\$\{[^}]*\}/g, "").trim()
        sawUA = true
        found.push({ value, line: lineOf(src, m.index) })
      }
    }

    UA_REFERENCE.lastIndex = 0
    if (UA_REFERENCE.test(src)) sawUA = true

    for (const { value, line } of found) {
      const trimmedValue = value.trim()
      if (trimmedValue === "") continue
      if (OFFICIAL_UA_ALLOWLIST.has(trimmedValue)) continue
      if (OWN_PRODUCT.test(trimmedValue)) {
        rows.push({
          level: "fail", file: rel, line, value: trimmedValue,
          message: `UA 是我们自己的产品名形态（${trimmedValue}），上游会按 <product>/<version> 判成第三方客户端`,
          fix: `换成该服务官方客户端的 UA；官方是网页就用完整 Chrome UA：${CHROME_UA}`,
        })
        continue
      }
      if (RUNTIME_DEFAULT.test(trimmedValue)) {
        rows.push({
          level: "fail", file: rel, line, value: trimmedValue,
          message: `UA 是运行时默认值（${trimmedValue}），不是任何厂商的客户端`,
          fix: `换成官方客户端 UA（网页形态用完整 Chrome UA）`,
        })
        continue
      }
      if (trimmedValue.includes("Mozilla/5.0") && trimmedValue.includes("AppleWebKit/537.36") && !trimmedValue.includes("Chrome/")) {
        rows.push({
          level: "fail", file: rel, line, value: trimmedValue,
          message: "UA 是截断的 Mozilla 残句（缺 `(KHTML, like Gecko) Chrome/<major>.0.0.0 Safari/537.36`），不是合法浏览器 UA",
          fix: `补成完整 Chrome UA：${CHROME_UA}`,
        })
      }
    }

    if (!sawUA && /\bfetch\s*\(|\bnew WebSocket\s*\(/.test(src) && hasRemoteUrl(src)) {
      rows.push({
        level: "warn", file: rel, line: 0, value: "",
        message: "这个文件打上游（fetch / WebSocket + https 地址）却没有 User-Agent 字面量，可能透传宿主的 magpie/<version>",
        fix: "在该请求的 headers 里显式带官方客户端 UA；静态拼不出来的，人工确认一次",
      })
    }
  }

  return rows
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href
if (isMain) {
  const arg = process.argv.slice(2).find((a) => !a.startsWith("-"))
  const root = resolve(arg ?? ".")
  if (!statSync(root).isDirectory()) {
    console.error(`不是目录：${root}`)
    process.exit(1)
  }
  const rows = scanUserAgents(root)
  const fails = rows.filter((r) => r.level === "fail")
  const warns = rows.filter((r) => r.level === "warn")

  console.log(`\n出站 User-Agent 检查 · ${root}\n`)
  if (rows.length === 0) console.log("  ✓ 没发现问题\n")
  for (const r of rows) {
    const mark = r.level === "fail" ? "\x1b[31m✗\x1b[0m" : "\x1b[33m!\x1b[0m"
    console.log(`  ${mark} ${r.file}${r.line ? `:${r.line}` : ""}  ${r.message}`)
    if (r.value) console.log(`      值：${r.value}`)
    console.log(`      → ${r.fix}`)
  }
  console.log(`\n  失败 ${fails.length} · 警告 ${warns.length}\n`)
  process.exit(fails.length ? 2 : 0)
}
