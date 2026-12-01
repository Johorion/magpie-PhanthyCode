#!/usr/bin/env node

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { execFileSync } from "node:child_process"

const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"))
const ROOT = resolve(positional[0] ?? ".")
const OFFLINE = process.argv.includes("--offline")
const AS_JSON = process.argv.includes("--json")

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const filePath = join(dir, name)
    const st = statSync(filePath)
    if (st.isDirectory()) walk(filePath, out)
    else if (/\.ya?ml$/.test(name)) out.push(filePath)
  }
  return out
}

const files = [
  ...walk(join(ROOT, ".github", "workflows")),
  ...walk(join(ROOT, ".github", "actions")),
]
if (files.length === 0) {
  console.error(COLORS.red("✗ 没有找到 .github/workflows 或 .github/actions"))
  process.exit(1)
}

const refs = []
for (const f of files) {
  const rel = f.slice(ROOT.length + 1).replace(/\\/g, "/")
  const lines = readFileSync(f, "utf8").replace(/\r\n/g, "\n").split("\n")
  lines.forEach((line, i) => {
    const m = line.match(/^\s*(?:-\s*)?uses:\s*['"]?([^'"\s#]+)['"]?/)
    if (!m) return
    const spec = m[1]
    if (spec.startsWith("./") || spec.startsWith("docker://")) return
    const at = spec.lastIndexOf("@")
    if (at < 0) return
    const path = spec.slice(0, at)
    const ref = spec.slice(at + 1)
    const [owner, repo] = path.split("/")
    if (!owner || !repo) return
    refs.push({ repo: `${owner}/${repo}`, ref, where: `${rel}:${i + 1}` })
  })
}

if (refs.length === 0) {
  console.log(COLORS.dim("没有找到任何 uses: 引用"))
  process.exit(0)
}

const byRepo = new Map()
for (const r of refs) {
  if (!byRepo.has(r.repo)) byRepo.set(r.repo, [])
  const list = byRepo.get(r.repo)
  const hit = list.find((x) => x.ref === r.ref)
  if (hit) hit.where.push(r.where)
  else list.push({ ref: r.ref, where: [r.where] })
}

function latestTag(repo) {
  const headers = ["-H", "Accept: application/vnd.github+json", "-H", "User-Agent: check-actions"]
  const tok = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (tok) headers.push("-H", `Authorization: Bearer ${tok}`)

  const curlJson = (u) => JSON.parse(execFileSync("curl", ["-sS", "--max-time", "20", ...headers, u], { encoding: "utf8" }))
  const isSemverTag = (n) => /^v\d+(\.\d+)*$/.test(n)

  try {
    const latestRelease = curlJson(`https://api.github.com/repos/${repo}/releases/latest`)
    if (latestRelease.tag_name && isSemverTag(latestRelease.tag_name)) return latestRelease.tag_name
  } catch {}

  try {
    const arr = curlJson(`https://api.github.com/repos/${repo}/tags?per_page=100`)
    if (Array.isArray(arr) && arr.length) {
      const sem = arr.map((t) => t.name).filter(isSemverTag)
      sem.sort((a, b) => {
        const pa = a.slice(1).split(".").map(Number)
        const pb = b.slice(1).split(".").map(Number)
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
          if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0)
        }
        return 0
      })
      if (sem[0]) return sem[0]
    }
  } catch {}

  return null
}

const parseVer = (s) => {
  const m = String(s).replace(/^v/, "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/)
  return m ? [Number(m[1]), m[2] === undefined ? null : Number(m[2]), m[3] === undefined ? null : Number(m[3])] : null
}

const rows = []
for (const [repo, list] of [...byRepo.entries()].sort()) {
  const latest = OFFLINE ? null : latestTag(repo)
  for (const { ref, where } of list) {
    const cur = parseVer(ref)
    let status
    if (!cur) status = "float"
    else if (latest === null) status = OFFLINE ? "skip" : "unknown"
    else {
      const lat = parseVer(latest)
      if (!lat) status = "unknown"
      else if (cur.length === 0) status = "unknown"
      else if (cur[1] === null) status = cur[0] === lat[0] ? "ok" : "behind"
      else if (cur[2] === null) status = cur[0] === lat[0] && cur[1] === lat[1] ? "ok" : "behind"
      else {
        const same = cur[0] === lat[0] && cur[1] === lat[1] && cur[2] === lat[2]
        status = same ? "ok" : "behind"
      }
    }
    rows.push({ repo, ref, latest, status, where })
  }
}

if (AS_JSON) {
  console.log(JSON.stringify(rows, null, 2))
  process.exit(rows.some((r) => r.status === "behind") ? 2 : 0)
}

const repoColumnWidth = Math.max(...rows.map((r) => r.repo.length), 12)
console.log()
console.log(`${"action".padEnd(repoColumnWidth)}  ${"当前".padEnd(10)} ${"最新".padEnd(12)} 状态`)
console.log("-".repeat(repoColumnWidth + 40))
for (const r of rows) {
  const mark = { ok: COLORS.green("ok"), behind: COLORS.red("落后"), float: COLORS.yellow("浮动引用"), unknown: COLORS.dim("查不到"), skip: COLORS.dim("未查") }[r.status]
  console.log(`${r.repo.padEnd(repoColumnWidth)}  ${r.ref.padEnd(10)} ${(r.latest ?? "-").padEnd(12)} ${mark}`)
}

const behind = rows.filter((r) => r.status === "behind")
const floats = rows.filter((r) => r.status === "float")
const unknown = rows.filter((r) => r.status === "unknown")

if (floats.length) {
  console.log(COLORS.yellow(`\n! ${floats.length} 处引用不是 semver（main / master / 某个分支）—— 行为不可复现，建议换成 major tag（@v7）`))
  for (const f of floats) console.log(COLORS.dim(`    ${f.where}  ${f.repo}@${f.ref}`))
}

if (unknown.length) {
  console.log(COLORS.dim(`\n   ${unknown.length} 个查不到最新版（网络或限流）。不是「没问题」，是「没判断」。`))
  console.log(COLORS.dim(`   跑一遍：GITHUB_TOKEN=$(gh auth token) node scripts/check-actions.mjs`))
}

console.log()
if (behind.length) {
  console.log(COLORS.red(`${behind.length} 个 action 落后：`))
  for (const b of behind) {
    console.log(COLORS.red(`  ${b.repo}  ${b.ref} → ${b.latest}`))
    for (const w of b.where) console.log(COLORS.dim(`      ${w}`))
  }
  console.log(COLORS.dim("\n升版本时注意：major 升级要看上游的 breaking changes；升完跑一次完整 CI。"))
  console.log(COLORS.dim("本仓库的 release workflow 只在推 tag 时触发，PR 上测不到它 —— 发版前手工 dispatch 一次更稳。"))
  process.exit(2)
}

console.log(COLORS.green("所有 action 都在最新 major 上"))
if (OFFLINE) console.log(COLORS.dim("（--offline：只列清单，没查最新版）"))
console.log()
