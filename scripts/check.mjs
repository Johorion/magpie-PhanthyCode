#!/usr/bin/env node

import { readFileSync, existsSync, statSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { scanErrorCodes } from "./check-error-codes.mjs"
import { scanUserAgents } from "./check-ua.mjs"

const ARGS = process.argv.slice(2)
const TEMPLATE_MODE = ARGS.includes("--template")
const ROOT = resolve(ARGS.find((arg) => !arg.startsWith("--")) ?? ".")
const results = []

const SCAFFOLD_PACKAGE = "magpie-plugin-scaffold"
const PLACEHOLDER_PACKAGE_NAME = "unnamed-plugin"
const PLACEHOLDER_DISPLAY_NAME = "⚠ 未命名插件 Unnamed Plugin"
const PLACEHOLDER_PROVIDER_NAME = "⚠ 未命名供应商 Unnamed Provider"
const PLACEHOLDER_MARKERS = ["未命名", "Unnamed", "TODO"]
const SCAFFOLD_NAMES = new Set([SCAFFOLD_PACKAGE, "magpie-plugin-template", PLACEHOLDER_PACKAGE_NAME])
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const isDisplayName = (v) => /[\u3400-\u9fff]/.test(v) && /[A-Za-z]/.test(v)

function ok(cond, name, note, fix) {
  results.push({ level: cond ? "pass" : "fail", name, note, fix })
  return cond
}
function warn(cond, name, note, fix) {
  results.push({ level: cond ? "pass" : "warn", name, note, fix })
  return cond
}
function walk(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

function resolveNpmName(manifest) {
  const candidates = []
  const script = manifest?.scripts?.["publish:npm"]
  if (typeof script === "string") {
    const m = script.match(/(?:node|bun)\s+([^\s]+\.(?:mjs|js|cjs))/)
    if (m) candidates.push(join(ROOT, m[1]))
  }
  candidates.push(join(ROOT, "scripts", "publish-npm.mjs"), join(ROOT, "publish-npm.mjs"))
  for (const file of [...new Set(candidates)]) {
    if (!existsSync(file)) continue
    const src = readFileSync(file, "utf8")
    const constant = src.match(/(?:PUBLISH_AS|NPM_NAME)\s*=\s*["']([^"']+)["']/)
    if (constant) return { name: constant[1], source: file }
    const assigned = src.match(/pkg\.name\s*=\s*["']([^"']+)["']/)
    if (assigned) return { name: assigned[1], source: file }
  }
  const entryPath = join(ROOT, "registry-entry.json")
  if (existsSync(entryPath)) {
    try {
      const entry = JSON.parse(readFileSync(entryPath, "utf8"))
      if (typeof entry.package === "string" && entry.package !== "your-package-name") {
        return { name: entry.package, source: entryPath }
      }
    } catch {
    }
  }
  return null
}

let pkg = null
const pkgPath = join(ROOT, "package.json")
if (ok(existsSync(pkgPath), "package.json 存在", "插件必须是一个 npm 包")) {
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
  } catch (e) {
    ok(false, "package.json 可解析", String(e.message ?? e))
  }
}

const npmInfo = pkg ? resolveNpmName(pkg) : null

if (pkg) {
  ok(typeof pkg.name === "string" && pkg.name.length > 0,
     "package.json 的 name 非空",
     "它同时是卡片标题、git 依赖键与 npm 包名")

  warn(TEMPLATE_MODE || !SCAFFOLD_NAMES.has(pkg.name),
       "name 已改成自己的（不是脚手架默认值/占位符）",
       "模板占位符或脚手架名都不能直接发布",
       "改成小写 ASCII 包名，例如 huawei")

  const packageName = typeof pkg.name === "string" ? pkg.name : ""
  if (!TEMPLATE_MODE) {
    ok(!SCAFFOLD_NAMES.has(packageName),
       "package.json 的 name 不是占位符",
       `仍是「${packageName}」—— 这说明包名还没改`,
       "改成小写 ASCII 包名，例如 huawei")
  }
  ok(NPM_NAME.test(packageName),
     "package.json 的 name 是合法依赖键（slug）",
     "bun 用包名当依赖键：空格/中文/大写会让 magpie plugin update 报 unrecognised dependency format",
     "只允许小写字母、数字、. _ -（可带 @scope/）；例：huawei、codearts-auth")
  const displayName = String(pkg.magpie?.name ?? "")
  if (!TEMPLATE_MODE) {
    const marker = PLACEHOLDER_MARKERS.find((m) => displayName.includes(m))
    ok(!marker,
       "magpie.name 不是占位符",
       `仍含「${marker ?? ""}」—— 卡片标题会一直显示占位符`,
       '写进 package.json.magpie.name，格式 <中文> <English>，例如「华为云 HUAWEI」')
  }
  ok(isDisplayName(displayName),
     "magpie.name 是 <中文> <English> 显示名",
     "缺中文/English/空格：用户搜另一种语言找不到，或标题读成一串",
     '在 package.json 加 "magpie": { "name": "华为云 HUAWEI" }')
  if (npmInfo) {
    ok(displayName !== npmInfo.name,
       "magpie.name 不是 npm 包名",
       "npm 名是 ASCII slug，显示名要另写；拿包名当标题会显示成 huawei-auth",
       `npm 包名是 ${npmInfo.name}；magpie.name 写「华为云 HUAWEI」`)
  }
  if (npmInfo) {
    ok(NPM_NAME.test(npmInfo.name),
       "npm 包名是合法依赖键",
       "npm 名由 publish:npm 注入；npm 名本身也不能带空格",
       `现在是 ${npmInfo.name}`)
  } else if (!TEMPLATE_MODE) {
    warn(false,
         "无法确定 npm 包名",
         "没有 publish:npm，也没有填好的 registry-entry.json",
         "加 scripts/publish-npm.mjs（PUBLISH_AS = npm 包名），或让 create.mjs 生成")
  }

  ok(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? ""),
     "version 是语义化版本",
     "更新检测靠比版本号；不合法就一直显示「有新版」",
     `现在是 ${pkg.version}`)

  ok(typeof pkg.description === "string" && pkg.description.length >= 20,
     "description 说清楚了签入什么",
     "发现页只显示这一行")

  ok(pkg.type === "module",
     "type 是 module",
     "magpie 用 import() 加载，commonjs 会失败")

  const entry = pkg.main ?? (typeof pkg.exports === "string" ? pkg.exports : pkg.exports?.["."]?.import ?? pkg.exports?.["."])
  ok(!!entry, "声明了入口（main 或 exports）", "否则 magpie 猜不到从哪加载")
  if (entry) {
    ok(existsSync(join(ROOT, String(entry))), `入口文件存在：${entry}`)
  }

  ok(Array.isArray(pkg.files) && pkg.files.length > 0,
     "files 白名单非空",
     "不写就把整个仓库（含测试、截图）发到 npm")

  ok(typeof pkg.scripts?.["publish:npm"] === "string" && pkg.scripts["publish:npm"].length > 0,
     "package.json 有 publish:npm 脚本",
     "显示名不能直接 npm publish（含中文/大写会被 registry 拒）；发布时由脚本临时换名",
     '加 "publish:npm": "node scripts/publish-npm.mjs"')
  const publishFile = [join(ROOT, "scripts", "publish-npm.mjs"), join(ROOT, "publish-npm.mjs")]
    .find((f) => existsSync(f))
  ok(!!publishFile,
     "publish-npm 脚本存在",
     "有 publish:npm 脚本但没有文件，npm run publish:npm 会直接失败",
     "从脚手架复制 scripts/publish-npm.mjs，改 PUBLISH_AS 为 npm 包名")
  const releaseYml = join(ROOT, ".github", "workflows", "release.yml")
  if (existsSync(releaseYml)) {
    const releaseSrc = readFileSync(releaseYml, "utf8")
    ok(/NPM_TOKEN/.test(releaseSrc),
       "release.yml 引用 NPM_TOKEN",
       "没有 secret 门，CI 的 npm 步骤会静默跳过（假绿），用户以为已发布",
       "在 release.yml 的 npm 步骤加 env: NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}")
    ok(/npm view/.test(releaseSrc) && /(版本已存在|already published|skipping)/i.test(releaseSrc),
       "release.yml 有「npm 版本已存在则跳过」守卫",
       "本地 release.mjs 先发过、tag 触发 workflow 再发会 E409 变红；守卫要查 npm view 后 exit 0",
       "在 npm 步骤前加：npm view \"$NPM_NAME@$VERSION\" version && exit 0")
  } else {
    ok(false,
       "release.yml 存在",
       "没有 release.yml 就没有 tag/Release/npm 的门禁",
       "从脚手架复制 .github/workflows/release.yml")
  }

  const kw = Array.isArray(pkg.keywords) ? pkg.keywords.map((k) => String(k).toLowerCase()) : []
  ok(kw.includes("opencode"), "keywords 含 opencode", "市场搜索问的是 npm `<query> opencode`")
  ok(kw.some((k) => k === "plugin" || k === "auth" || k === "provider"),
     "keywords 含 plugin / auth / provider 之一")
  ok(kw.some((k) => k === "magpie" || k === "magpie-plugin"),
     "keywords 含 magpie", "社区按这个收")

  ok(pkg.license === "MIT", "license 是 MIT", "社区默认许可", `现在是 ${pkg.license}`)

  const icon = pkg.magpie?.icon
  if (icon) {
    ok(/^(https:\/\/|data:image\/)/i.test(icon),
       "magpie.icon 是 https:// 或 data:image/ 开头",
       "magpie 只认这两种（ownIcon）")
    ok(icon.length <= (3 << 19),
       "magpie.icon ≤ 1 MB",
       "超了会被丢掉，插件卡片回退成灰方块")
  } else {
    warn(false, "magpie.icon 已设置",
         "插件卡片（列表那一行、详情页左上角）只认它；auth.icon 到不了那里",
         "把 auth.icon 那份 data URI 抄进 package.json 的 magpie.icon")
  }

  const mc = pkg.magpie?.maxConcurrency
  if (mc !== undefined) {
    ok(Number.isInteger(mc) && mc >= 1 && mc <= 1000,
       "magpie.maxConcurrency 是 1-1000 的整数", "超出范围会被忽略")
  }

  warn(pkg.magpie?.carries === undefined,
       "没有已作废的 magpie.carries",
       "徽章由注册的 provider 名派生（magpie ≥ 0.1.1744），这个字段宿主不读",
       "删掉 magpie.carries；想让徽章读起来清楚，改的是供应商 name")
}

const licPath = join(ROOT, "LICENSE")
if (ok(existsSync(licPath), "LICENSE 文件存在", "GitHub 靠它认许可，卡片才有许可那一格")) {
  const lic = readFileSync(licPath, "utf8")
  ok(/Permission is hereby granted,\s*free of charge/i.test(lic),
     "LICENSE 是 MIT 正文",
     "归属说明别插进正文，否则 GitHub 返回 NOASSERTION")
  warn(!/^Portions of this/im.test(lic),
       "归属说明没有夹在 LICENSE 里",
       "夹了的话 GitHub 认不出 MIT",
       "挪到 NOTICE.md")
  if (!TEMPLATE_MODE) {
    const placeholder = /\bYOUR NAME\b|<COPYRIGHT HOLDER>|<作者>|<OWNER>/i.test(lic)
    ok(!placeholder,
       "LICENSE 的版权行不是占位符",
       "GitHub 会把它原样显示成许可归属；占位符等于没写归属",
       "把 YOUR NAME 换成真实的权利人（昵称/组织即可，别写邮箱）")
  }
}

const providerNames = []
const entryFile = pkg?.main ?? (typeof pkg?.exports === "string" ? pkg.exports : pkg?.exports?.["."]?.import ?? pkg?.exports?.["."])
if (entryFile && existsSync(join(ROOT, String(entryFile)))) {
  const p = join(ROOT, String(entryFile))
  let mod = null
  let loadErr = ""
  try {
    mod = await import(pathToFileURL(p).href)
  } catch (e) {
    loadErr = String(e?.message ?? e)
  }

  if (ok(!loadErr, "入口能被 import", "加载失败 = 插件完全不工作", loadErr.slice(0, 300))) {
    const fns = Object.entries(mod).filter(([, v]) => typeof v === "function")
    ok(fns.length > 0, "至少导出一个插件函数", "形如 export const PhanthyCodeAuthPlugin = async (...) => ({...})")

    for (const [name, fn] of fns) {
      let hooks = null
      try {
        hooks = await fn({ client: {}, directory: ROOT }, undefined)
      } catch (e) {
        ok(false, `导出函数 ${name} 能被调起来`,
           "加载时抛错会让整个插件宿主起不来",
           String(e?.message ?? e).slice(0, 200))
        continue
      }
      const keys = hooks && typeof hooks === "object" ? Object.keys(hooks) : []
      const known = keys.filter((k) => ["config", "auth", "provider", "chat.headers"].includes(k))
      ok(known.length > 0, `导出函数 ${name} 返回了钩子`,
         "一个都没有 = 它不是插件，只是被误导出（辅助函数要挂到 _internal 对象上）",
         `拿到的键：${keys.join(",") || "(空)"}`)
      if (hooks?.auth?.icon && pkg?.magpie?.icon) {
        ok(hooks.auth.icon === pkg.magpie.icon,
           "auth.icon 与 package.json 的 magpie.icon 一致（坑 36）",
           "两处各管一块 UI，不一致会一半官方图标一半灰方块",
           "把同一份 data URI 抄到两处")
      }
      if (hooks?.auth?.icon) {
        const placeholderIcon = /<text[^>]*>\s*A\s*<\/text>/i.test(hooks.auth.icon)
        ok(!placeholderIcon,
           "auth.icon 不是模板占位图标（字母 A 的 SVG）",
           "真图标要从客户端安装包的 RT_ICON 提：node scripts/app-icon.mjs <installer.exe>",
           "见 HOOKS.md 九、图标与并发")
      }
      if (typeof hooks.config === "function") {
        const cfg = {}
        try {
          await hooks.config(cfg)
          for (const [providerId, provider] of Object.entries(cfg.provider ?? {})) {
            if (provider && typeof provider.name === "string") {
              providerNames.push({ exportName: name, providerId, name: provider.name })
            }
            if (providerId === "phanthycode") {
              const website = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).magpie.providers.phanthycode.website
              if (provider.website !== website) throw new Error(`config.website 应为 ${website}`)
            }
          }
        } catch (e) {
          warn(false,
               `导出函数 ${name} 的 config() 能读出 provider name`,
               String(e?.message ?? e).slice(0, 200),
               "provider 的显示名也要检查，config() 必须能在空配置上安全执行")
        }
      }
    }

    for (const { providerId, name: providerName } of providerNames) {
      const placeholder = PLACEHOLDER_MARKERS.find((marker) => providerName.includes(marker))
      if (!TEMPLATE_MODE) {
        ok(!placeholder,
           `provider name 不是占位符（${providerId}）`,
           `仍含「${placeholder ?? ""}」—— 卡片上的供应商名会一直显示占位符`,
           `请把 provider name 改成 <中文> <English>，例如「码道 CodeArts」；模板默认是 ${PLACEHOLDER_PROVIDER_NAME}`)
      }
      ok(isDisplayName(providerName),
         `provider name 含中文 + English（${providerId}）`,
         "只写一种语言，用户搜另一种时找不到；provider name 不是依赖键，可以带空格",
         "例如「码道 CodeArts」「果办 OfficeAce」")
    }

    const objExports = Object.keys(mod).filter((k) => k !== "default" && typeof mod[k] === "object")
    warn(true,
         objExports.length ? `对象导出（不会被当插件）：${objExports.join(", ")}` : "没有多余的对象导出",
         "测试用的东西放 _internal 这类对象里")
  }
}

function changelogVersionPattern(version) {
  const escaped = String(version).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^[ \\t]{0,3}#{1,6}[ \\t]+${escaped}(?![0-9A-Za-z.+-])`, "m")
}

function changelogHasVersion(text, version) {
  if (!version) return false
  return changelogVersionPattern(version).test(String(text))
}

const chgPath = join(ROOT, "CHANGELOG.md")
if (existsSync(chgPath) && pkg?.version) {
  const chg = readFileSync(chgPath, "utf8")
  ok(changelogHasVersion(chg, pkg.version),
     `CHANGELOG 有 ${pkg.version} 这一段`,
     "发版时 Release 正文从它抽；没有就等于没写更新说明",
     `在 CHANGELOG 顶部加一节标题 \`## ${pkg.version} — YYYY-MM-DD\`；正文里出现同样的数字不算`)
}

const SUSPECT = [
  [/eyJhbGciOiJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{20,}/, "看起来像真的 JWT"],
  [/[Cc]:[\\/]Users[\\/][A-Za-z0-9._-]+/, "硬编码的本机用户路径"],
]

for (const target of ["index.mjs", "src", "README.md", "docs", "tests", "tools", "scripts"]) {
  const p = join(ROOT, target)
  if (!existsSync(p)) continue
  const files = statSync(p).isDirectory() ? walk(p) : [p]
  for (const f of files) {
    if (!/\.(m?js|ts|json|md)$/.test(f)) continue
    const text = readFileSync(f, "utf8")
    for (const [re, why] of SUSPECT) {
      const m = text.match(re)
      if (!m) continue
      const hit = m[0]
      if (/fake|example|placeholder|占位|demo|deadbeef|test-jwt/i.test(hit)) continue
      if (/Users[\\/]+(Administrator|test|user|you)\b/i.test(hit) && /your|example|占位/i.test(hit)) continue
      const rel = f.replace(ROOT + "\\", "").replace(ROOT + "/", "")
      warn(false, `${rel}: ${why}`,
           `命中的是 ${hit.slice(0, 44)}`,
           why.includes("路径") ? "换成 join(homedir(), ...)" : "换成占位符")
    }
  }
}

const ISO_LIKE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/
const ISO_STRICT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

for (const target of ["src", "index.mjs"]) {
  const p = join(ROOT, target)
  if (!existsSync(p)) continue
  const files = statSync(p).isDirectory() ? walk(p) : [p]
  for (const f of files) {
    if (!/\.m?js$/.test(f)) continue
    const text = readFileSync(f, "utf8")
    if (!/usage|windows|aside|resetsAt/.test(text)) continue
    const rel = f.replace(ROOT + "\\", "").replace(ROOT + "/", "")
    const lines = text.split("\n")

    lines.forEach((line, i) => {
      if (!/\baside\s*:\s*true\b/.test(line)) return
      if (/^\s*(\/\/|\*)/.test(line)) return
      const around = lines.slice(Math.max(0, i - 6), i + 7).join("\n")
      const hit = /\b(amount|limit)\s*:/.exec(around)
      if (!hit) return
      warn(
        false,
        `${rel}:${i + 1}  aside 窗口给了 ${hit[1]}`,
        "magpie 会把它当真额度算占比，而「总量=剩余」的假总量永远算成 100%",
        "aside 窗口只给 display + unit，把 amount/limit 去掉",
      )
    })

    const timeRe = /\b(resetsAt|runsOutAt)\s*:\s*(["'`])([^"'`\n]{4,60})\2/g
    let m
    while ((m = timeRe.exec(text)) !== null) {
      const timeText = m[3]
      if (!/^\d{4}-/.test(timeText)) continue
      if (ISO_STRICT.test(timeText)) continue
      warn(
        false,
        `${rel}  ${m[1]} 不是 ISO 格式`,
        `命中 "${timeText}" —— magpie 解析不了会把整条窗口丢掉（卡片显示「剩余额度未知」）`,
        "厂商给的 \"2026-10-28 23:59:59\" 要先自己拆字段再 toISOString()",
      )
    }
  }
}

const npmName = npmInfo?.name ?? pkg?.name

const entryJson = join(ROOT, "registry-entry.json")
if (existsSync(entryJson) && pkg?.name) {
  let entry = null
  try {
    entry = JSON.parse(readFileSync(entryJson, "utf8"))
  } catch (e) {
    ok(false, "registry-entry.json 是合法 JSON", String(e.message))
  }
  if (entry) {
    if (entry.package === "your-package-name") {
      warn(false, "registry 条目还是模板占位名",
           "模板自己留着占位名；派生出来的仓库要改成自己的包名",
           "把 your-package-name / your-provider-id 换成真的")
    } else {
      ok(entry.package === npmName,
         "registry 条目的 package 与 npm 包名一致",
         "不一致会让市场认错包",
         `条目写 ${entry.package}，npm 包名是 ${npmName}`)
    }
    ok(typeof entry.name === "string" && entry.name.length > 0,
       "registry 条目有 name（市场里的显示名）")
    if (!TEMPLATE_MODE) {
      const marker = PLACEHOLDER_MARKERS.find((m) => String(entry.name).includes(m))
      ok(!marker && isDisplayName(String(entry.name)),
         "registry 条目的 name 是 中文 + English 显示名",
         `中文 + English 可在市场里搜到两种语言；当前是「${entry.name}」`,
         '改成 <中文> <English>，例如「华为云 HUAWEI」')
    }
    ok(entry.summary && typeof entry.summary.zh === "string" && typeof entry.summary.en === "string",
       "registry 条目有中英双语 summary")
    if (!TEMPLATE_MODE) {
      const text = `${entry.summary?.zh ?? ""} ${entry.summary?.en ?? ""}`
      const templateish = /One sentence|一句话：签入|what the user gets|用户得到什么/.test(text)
      ok(!templateish,
         "registry summary 不是模板句",
         "市场里显示的就是这两行；模板句等于没写（审计 F13）",
         '写清「签入什么、用户得到什么」，例如「用 PhanthyWork 账号直连云端模型目录与额度」')
    }
  }
} else {
  warn(false, "没有 registry-entry.json",
       "想上 registry 才需要它；不上架也不影响使用",
       "从模板根目录复制一份，改 package / name / providers / summary")
}

{
  const abs = []
  if (entryFile && existsSync(join(ROOT, String(entryFile)))) abs.push(join(ROOT, String(entryFile)))
  const srcDir = join(ROOT, "src")
  if (existsSync(srcDir)) abs.push(...walk(srcDir))
  const hits = abs
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => /plugin-market\.json|startSelfRegister/.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(ROOT.length + 1))
  ok(hits.length === 0,
     "不写 magpie 的市场缓存（plugin-market.json）",
     "那份文件属于 magpie：按包名 merge 会把 registry 条目盖掉",
     `命中的文件：${hits.join(", ")}`)
}

{
  const rows = scanErrorCodes(ROOT)
  const bad = rows.filter((r) => !r.ok)
  ok(bad.length === 0,
     "错误出口都带 status + code，且 code 在 ERROR-CODES 词表内",
     bad.length ? bad.map((r) => `${r.file}:${r.line} ${r.rule} ${r.message}`).join("；") : "",
     "ERROR-CODES.md §4（R1-R9）· §6 有最小实现模板")
}

{
  const rows = scanUserAgents(ROOT)
  const bad = rows.filter((r) => r.level === "fail")
  const silent = rows.filter((r) => r.level === "warn")
  ok(bad.length === 0,
     "出站请求的 User-Agent 是官方客户端 UA（不是自产品名 / 运行时默认 / 截断 Mozilla）",
     bad.length ? bad.map((r) => `${r.file}:${r.line} ${r.value} —— ${r.message}`).join("；") : "",
     "README「3. User-Agent 常常是硬校验」· 单独跑：node scripts/check-ua.mjs")
  warn(silent.length === 0,
       "每个打上游的文件都显式带了 User-Agent（不显式 = 透传 magpie/<version>）",
       silent.length ? silent.map((r) => r.file).join("；") : "",
       "在该请求的 headers 里带官方客户端 UA；静态拼不出来的，人工确认一次")
}

const fails = results.filter((r) => r.level === "fail")
const warns = results.filter((r) => r.level === "warn")
const passes = results.filter((r) => r.level === "pass")

const mark = { pass: "\x1b[32m✓\x1b[0m", fail: "\x1b[31m✗\x1b[0m", warn: "\x1b[33m!\x1b[0m" }
console.log(`\n供应商插件规定检查 · ${ROOT}\n`)
for (const r of results) {
  console.log(`  ${mark[r.level]} ${r.name}`)
  if (r.level !== "pass" && r.note) console.log(`      ${r.note}`)
  if (r.level !== "pass" && r.fix) console.log(`      → ${r.fix}`)
}
console.log(`\n  通过 ${passes.length} · 警告 ${warns.length} · 失败 ${fails.length}\n`)
process.exit(fails.length ? 1 : 0)
