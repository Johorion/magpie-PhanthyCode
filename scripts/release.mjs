#!/usr/bin/env node

import { execSync, execFileSync } from "node:child_process"
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"

const ROOT = process.cwd()
const argv = new Set(process.argv.slice(2))
const DRY = !argv.has("--yes")
const ALSO_NPM = argv.has("--npm")

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

function sh(cmd, opts = {}) {
  return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim()
}
function shOk(cmd) {
  try {
    sh(cmd)
    return true
  } catch {
    return false
  }
}

const problems = []
const notes = []
function bad(msg) {
  problems.push(msg)
}
function note(msg) {
  notes.push(msg)
}

if (!existsSync(join(ROOT, "package.json"))) {
  console.error(COLORS.red("✗ 这里没有 package.json —— 请在插件仓库根目录跑"))
  process.exit(1)
}
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
const version = pkg.version
const tag = `v${version}`
if (!version) bad("package.json 里没有 version")

function npmHasVersion(name, v) {
  try {
    const out = execFileSync("npm", ["view", `${name}@${v}`, "version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 20_000,
    }).trim()
    return out === v
  } catch {
    return false
  }
}
const npmName = publishAsName(pkg)
const npmAlready = ALSO_NPM && npmHasVersion(npmName, version)

const changelogPath = join(ROOT, "CHANGELOG.md")
if (!existsSync(changelogPath)) {
  bad("没有 CHANGELOG.md —— 用户感知不到这一版改了什么")
}

function changelogSection(v) {
  if (!existsSync(changelogPath)) return ""
  const text = readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n")
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const re = new RegExp(`^##\\s+${esc}\\b[^\\n]*\\n`, "m")
  const m = re.exec(text)
  if (!m) return ""
  const rest = text.slice(m.index + m[0].length)
  const next = rest.search(/^##\s/m)
  const body = (next >= 0 ? rest.slice(0, next) : rest).trim()
  return body
}
const section = version ? changelogSection(version) : ""
if (version && !section) bad(`CHANGELOG.md 里没有「## ${version}」那一段 —— 先写更新内容再发版`)

function stripCause(md) {
  const out = []
  let skipping = false
  for (const line of md.split("\n")) {
    if (/^>\s*起因[：:]/.test(line)) {
      skipping = true
      continue
    }
    if (skipping) {
      if (/^>/.test(line)) continue
      skipping = false
      if (line.trim() === "") continue
    }
    out.push(line)
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}
const releaseBody = stripCause(section)

let branch = ""
let remote = ""
let defaultBranch = "main"
try {
  branch = sh("git rev-parse --abbrev-ref HEAD")
  remote = sh("git config --get remote.origin.url")
} catch {
  bad("这不是一个 git 仓库（或没有 origin）")
}
if (branch) {
  try {
    defaultBranch = sh("git symbolic-ref --short refs/remotes/origin/HEAD").replace(/^origin\//, "")
  } catch {}
  if (branch !== defaultBranch) bad(`当前分支是 ${branch}，默认分支是 ${defaultBranch} —— 先提 PR 并合并到默认分支`)
}
if (branch) {
  const dirty = shOk("git diff --quiet") && shOk("git diff --cached --quiet")
  if (!dirty) bad("工作区有未提交的改动 —— 发布的内容必须和提交一致")
}

function parseRepo(url) {
  const m = String(url).match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/)
  return m ? { owner: m[1], repo: m[2] } : null
}
const gh = remote ? parseRepo(remote) : null
if (!gh) bad(`remote.origin 不是 GitHub 仓库（${remote || "空"}）—— 这个脚本只处理 GitHub`)

let behind = 0
let ahead = 0
if (gh && branch) {
  try {
    sh("git fetch origin --quiet")
    const counts = sh(`git rev-list --left-right --count origin/${defaultBranch}...HEAD`)
    const [b, a] = counts.split(/\s+/).map(Number)
    behind = b || 0
    ahead = a || 0
    if (behind > 0) bad(`落后远端 ${behind} 个提交 —— 先同步已合并的默认分支，别在旧基线上发版`)
    if (ahead > 0) bad(`本地领先远端 ${ahead} 个提交 —— 不许直接推默认分支；先起分支、提 PR、等 CI 通过后合并`)
  } catch (e) {
    bad(`git fetch 失败，无法证明 HEAD 是远端已合并提交：${String(e.stderr || e.message).trim()}`)
  }
}

let tagExistsLocal = false
let tagExistsRemote = false
if (gh) {
  tagExistsLocal = shOk(`git rev-parse -q --verify refs/tags/${tag}`)
  try {
    const out = sh(`git ls-remote --tags origin refs/tags/${tag}`)
    tagExistsRemote = out.length > 0
  } catch {}
  if (tagExistsLocal || tagExistsRemote) {
    bad(`tag ${tag} 已存在 —— 同一个版本号不能发两次；先 bump version`)
  }
}

const preflight = []
const checkCommand = pkg.scripts?.["check:template"] ? "npm run check:template" : "node scripts/check.mjs"
if (existsSync(join(ROOT, "scripts", "check.mjs"))) preflight.push(checkCommand)
if (pkg.scripts?.test) {
  preflight.push("npm test")
} else if (existsSync(join(ROOT, "tests"))) {
  preflight.push("node --test")
}
preflight.push("npm pack --dry-run")

if (problems.length === 0) {
  for (const cmd of preflight) {
    console.log(COLORS.dim(`\n发布前检查：${cmd}`))
    try {
      execSync(cmd, { cwd: ROOT, stdio: "inherit" })
    } catch {
      bad(`发布前检查失败：${cmd}`)
    }
  }
}

const CHANGELOG_STEPS = [
  "第 0 步 写 CHANGELOG",
  "第 1 步 bump version",
  "第 2 步 合规检查 / 测试 / pack 预演",
  "第 3 步 提交到功能分支",
  "第 4 步 push 功能分支 → PR → CI 通过 → 合并",
  "第 5 步 npm publish（本脚本的 --npm）",
  "第 6 步 tag + Release（本脚本）",
  "第 7 步 五条验证",
]

console.log(COLORS.bold(`\n发布预演 · ${gh ? `${gh.owner}/${gh.repo}` : "(未知仓库)"} · ${tag}\n`))
console.log(COLORS.dim("发布流程里这一步在做什么："))
console.log(COLORS.dim("  0 写 CHANGELOG → 1 bump → 2 检查 → 3 功能分支提交 → 4 PR 合并 →"))
console.log(COLORS.dim("  5 npm publish → 6 tag+Release → 7 五条验证"))
console.log(COLORS.dim(`  ${CHANGELOG_STEPS.join(" · ")}\n`))

if (problems.length) {
  console.log(COLORS.red("✗ 体检没通过，下面这些先解决：\n"))
  for (const p of problems) console.log(COLORS.red(`  · ${p}`))
  console.log()
  process.exit(1)
}

console.log(COLORS.green("✓ 体检通过：版本 / CHANGELOG / 工作区 / 已合并 HEAD / 检查与测试 / tag 都没问题\n"))
for (const n of notes) console.log(COLORS.yellow(`  ! ${n}`))

const plan = []
plan.push({ what: `git tag ${tag} && git push origin ${tag}`, why: "第 6 步：只给已合并的 HEAD 打 tag；不推默认分支" })
plan.push({
  what: `POST /repos/${gh.owner}/${gh.repo}/releases`,
  why: `第 6 步：Release 正文 = CHANGELOG 的 ${version} 段（${releaseBody.split("\n").length} 行，已去掉 > 起因）`,
})
if (ALSO_NPM) {
  const script = pkg.scripts?.["publish:npm"] ? "npm run publish:npm" : "npm publish"
  if (npmAlready) {
    plan.push({ what: `npm ${npmName}@${version} 已存在，跳过`, why: "第 5 步：发布已完成；重跑是安全的，不中断 tag/Release" })
  } else {
    plan.push({ what: script, why: "第 5 步：npm 源的用户比 registry 上的 version" })
  }
}
plan.push({ what: "五条验证", why: "第 7 步：维护状态 / npm 版本 / tarball 内容 / magpie plugin list / Release 在" })

console.log(COLORS.bold("计划：\n"))
for (const [i, s] of plan.entries()) {
  console.log(`  ${i + 1}. ${s.what}`)
  console.log(COLORS.dim(`     ${s.why}`))
}

if (DRY) {
  console.log(COLORS.yellow("\n这是预演（dry-run），什么都没改。真做：node scripts/release.mjs --yes [--npm]\n"))
  process.exit(0)
}

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ""
console.log()

function run(cmd, label) {
  process.stdout.write(`  ${label} … `)
  try {
    sh(cmd, { stdio: "pipe" })
    console.log(COLORS.green("ok"))
    return true
  } catch (e) {
    console.log(COLORS.red("失败"))
    console.log(COLORS.dim(String(e.stderr || e.message).trim().split("\n").slice(0, 4).join("\n")))
    return false
  }
}

const tagged = run(`git tag ${tag} && git push origin ${tag}`, `tag ${tag}`)

let released = false

const hasReleaseWorkflow = existsSync(join(ROOT, ".github", "workflows", "release.yml"))

function existingRelease() {
  if (!token) return null
  try {
    const out = execFileSync(
      "curl",
      [
        "-sS",
        "--max-time",
        "20",
        "-H",
        `Authorization: Bearer ${token}`,
        "-H",
        "Accept: application/vnd.github+json",
        "-H",
        "User-Agent: magpie-plugin-release",
        `https://api.github.com/repos/${gh.owner}/${gh.repo}/releases/tags/${tag}`,
      ],
      { encoding: "utf8" },
    )
    const payload = JSON.parse(out)
    return payload?.html_url ?? null
  } catch {
    return null
  }
}
if (token) {
  if (hasReleaseWorkflow) {
    const url = existingRelease()
    if (url) {
      console.log(`  Release … ${COLORS.green("ok")}（release.yml 已建）${url}`)
    } else {
      console.log(COLORS.yellow("  Release … 交给 release.yml（推 tag 已触发），约 1 分钟后按第 ④ 条确认"))
    }
    released = true
  } else if (existingRelease()) {
    console.log(`  Release … ${COLORS.green("ok")}（这个 tag 的 Release 已经存在，不重复建）`)
    released = true
  } else {
    const payload = JSON.stringify({
      tag_name: tag,
      target_commitish: branch,
      name: version,
      body: releaseBody,
      draft: false,
      prerelease: false,
    })
    try {
      const out = execFileSync(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          "--max-time",
          "40",
          "-H",
          `Authorization: Bearer ${token}`,
          "-H",
          "Accept: application/vnd.github+json",
          "-H",
          "User-Agent: magpie-plugin-release",
          "-H",
          "Content-Type: application/json; charset=utf-8",
          "--data-binary",
          "@-",
          `https://api.github.com/repos/${gh.owner}/${gh.repo}/releases`,
        ],
        { input: payload, encoding: "utf8" },
      )
      let body = {}
      try {
        body = JSON.parse(out)
      } catch {}
      if (body?.html_url) {
        console.log(`  Release … ${COLORS.green("ok")} ${body.html_url}`)
        released = true
      } else {
        console.log(`  Release … ${COLORS.red("失败")} ${body?.message || String(out).slice(0, 160)}`)
      }
    } catch (e) {
      const detail = String(e.stderr || e.message).trim().slice(0, 160)
      console.log(`  Release … ${COLORS.red("失败")} ${detail}`)
      if (/curl/i.test(detail)) {
        console.log(COLORS.dim("    这台机器没有 curl？手工建：GitHub → Releases → Draft a new release"))
      }
    }
  }
} else {
  console.log(COLORS.yellow("  Release … 跳过（没有 GITHUB_TOKEN / GH_TOKEN）"))
  console.log(COLORS.dim("    手工建：GitHub → Releases → Draft a new release → 选 " + tag))
  console.log(COLORS.dim("    正文直接把 CHANGELOG 里 " + version + " 那一段粘过去"))
}

let published = null
if (ALSO_NPM) {
  const script = pkg.scripts?.["publish:npm"] ? "npm run publish:npm" : "npm publish"
  console.log(COLORS.dim(`\n  ${script}（npm 登记有 1~2 分钟延迟，别在这窗口里重试）\n`))
  try {
    execSync(script, { cwd: ROOT, stdio: "inherit" })
    published = true
  } catch {
    published = false
    console.log(COLORS.red("  npm 发布失败"))
  }
}

function publishAsName(manifest) {
  for (const rel of ["scripts/publish-npm.mjs", "publish-npm.mjs"]) {
    const file = join(ROOT, rel)
    if (!existsSync(file)) continue
    const src = readFileSync(file, "utf8")
    const m = src.match(/(?:PUBLISH_AS|NPM_NAME)\s*=\s*["']([^"']+)["']/)
    if (m) return m[1]
  }
  return manifest.name
}

console.log(COLORS.bold("\n第 7 步 · 五条验证（逐条跑，别只看版本号）：\n"))
const name = publishAsName(pkg)
console.log("  ⓪ node scripts/check-maintenance.mjs      # 维护状态一致？")
console.log(`  ① npm view ${name} version                 # 已是 ${version}？`)
console.log(`  ② curl -s $(npm view ${name}@${version} dist.tarball) | tar -xzOf - package/CHANGELOG.md | head -5`)
console.log(`     # 要看到新内容，不只看版本号`)
console.log(`  ③ magpie plugin list                       # 本机认得新版本 / 新 commit？`)
console.log(`  ④ curl -s -H "Authorization: Bearer $GITHUB_TOKEN" \\`)
console.log(`       https://api.github.com/repos/${gh.owner}/${gh.repo}/releases/tags/${tag}`)
console.log(`     # 200 且 "draft": false`)
console.log()
console.log(
  COLORS.dim(
    "没过这五条，不要说「已发布」。detail: 见上面的五条验证\n",
  ),
)

const failed = !tagged || (ALSO_NPM && !published)
process.exit(failed ? 1 : 0)
