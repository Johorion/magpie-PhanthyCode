import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export const PROVIDER_KEY = "phanthycode"

export function authFilePath(home = homedir()) {
  return join(home, ".config", "magpie", "plugin-auth.json")
}

export const AUTH_KEYS = Object.freeze([
  "type",
  "access",
  "key",
  "refresh",
  "expires",
  "accountId",
  "email",
  "uid",
  "accountScope",
  "metadata",
])

const USAGE_LINES = [
  "用法：node scripts/probe-checkin-live.mjs [--yes] [--help]",
  "  默认（无参数）只预演：打印将执行的影响，不发送任何请求。",
  "  --yes  真实执行一次签到（先读今日状态，必要时领取今日签到）。",
]

export function parseArgs(argv = []) {
  const options = { yes: false, help: false, unknown: [] }
  for (const raw of Array.isArray(argv) ? argv : []) {
    const arg = String(raw)
    if (arg === "--yes") options.yes = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else options.unknown.push(arg)
  }
  return options
}

export function accessOf(node) {
  return String(node?.access ?? node?.key ?? "").trim()
}

export function extractAuthNode(store, { file } = {}) {
  const node = store && typeof store === "object" ? store[PROVIDER_KEY] : undefined
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    const where = file ? `（${file}）` : ""
    throw new Error(
      `没有找到 provider "${PROVIDER_KEY}" 的登录态${where}：` +
        `本脚本只读 .${PROVIDER_KEY} 节点，不回退到其它 provider。` +
        `请先在 magpie 里登录 ${PROVIDER_KEY}，或先跑 scripts/migrate-provider.mjs 迁移旧键。`,
    )
  }
  if (!accessOf( (node))) {
    throw new Error(
      `provider "${PROVIDER_KEY}" 的登录态缺少 access/key 令牌，无法签到；请重新登录。`,
    )
  }
  return (node)
}

export function buildCheckinAuth(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    throw new TypeError("buildCheckinAuth: 登录态节点必须是对象")
  }
  if (!accessOf(node)) {
    throw new Error("登录态缺少 access/key 令牌，无法签到")
  }

  const auth = { ...node }
  if (node.metadata && typeof node.metadata === "object") {
    auth.metadata = { ... (node.metadata) }
  }
  return auth
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d{9}(?!\d)/g
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
const SK_RE = /\bsk-[A-Za-z0-9_-]{8,}\b/g
const LONG_TOKEN_RE = /\b[A-Za-z0-9_-]{40,}\b/g

export function secretsOf(auth) {
  return [auth?.access, auth?.key, auth?.refresh]
    .filter((value) => typeof value === "string" && value.length >= 8)
    .sort((a, b) => b.length - a.length)
}

export function maskMessage(value, { secrets = [] } = {}) {
  let text = String(value ?? "")
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    if (typeof secret === "string" && secret.length >= 8) text = text.split(secret).join("<token>")
  }
  text = text.replace(EMAIL_RE, "<邮箱>")
  text = text.replace(PHONE_RE, "<手机号>")
  text = text.replace(BEARER_RE, "Bearer <token>")
  text = text.replace(JWT_RE, "<token>")
  text = text.replace(SK_RE, "<token>")
  text = text.replace(LONG_TOKEN_RE, "<token>")
  return text
}

export function summarizeResult(out, { secrets = [] } = {}) {
  const value = out && typeof out === "object" ? (out) : {}
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0)
  return {
    outcome: String(value.outcome ?? ""),
    credit: num(value.credit),
    streak: Math.round(num(value.streak)),
    message: maskMessage(value.message, { secrets }),
  }
}

export function formatSummary(summary) {
  return [
    "=== 签到结果（只含 outcome/credit/streak/message）===",
    `outcome : ${summary.outcome}`,
    `credit  : ${summary.credit}`,
    `streak  : ${summary.streak}`,
    `message : ${summary.message}`,
  ]
}

function authShapeLine(auth) {
  const present = AUTH_KEYS.filter((key) => {
    const value = auth[key]
    return value !== undefined && value !== null && value !== ""
  })
  return `  · auth 形状：${present.join(", ") || "（空）"}（只显示字段名，不显示值）`
}

export function planLines(auth) {
  return [
    "=== 预演：以下动作只有加 --yes 才会发生（当前零网络请求）===",
    `  · 调用生产 auth.checkin 钩子：provider=${PROVIDER_KEY}`,
    authShapeLine(auth),
    "  · 读取今日签到状态：GET /api/oauth/rewards?type=daily_login（v1 签名请求）",
    "  · 领取今日签到：POST /api/oauth/activities/daily-login/claim" +
      "（幂等键 daily:<installationId>:<UTC+8 日>；今天已领不会重复发放）",
    "  · 设备身份：如尚无，会先完成设备注册（GET /api/oauth/profile → " +
      "POST /api/oauth/desktop-installations/register → activities；会在 ~/.cache/magpie " +
      "写本机设备密钥），随后才读取状态、领取今日奖励；注册失败则直接 failed 且不领取",
    "  · 不会发推理请求，也不会调用 loader",
    "  · 结果只打印 outcome / credit / streak / message；message 已脱敏（手机号 / 邮箱 / token 形状）",
    "未加 --yes：以上均未执行，没有发送任何请求。",
  ]
}

export async function run(options = {}) {
  const {
    argv = process.argv.slice(2),
    home = homedir(),
    readFile = readFileSync,
    pluginFactory,
    pluginOptions = {},
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
  } = options

  const args = parseArgs(argv)
  if (args.help) {
    for (const line of USAGE_LINES) stdout(line)
    return { code: 0, executed: false }
  }
  if (args.unknown.length > 0) {
    stderr(`✖ 未知参数：${args.unknown.join(" ")}（只认 --yes / --help）`)
    for (const line of USAGE_LINES) stderr(line)
    return { code: 2, executed: false }
  }

  const file = authFilePath(home)
  let text
  try {
    text = readFile(file, "utf8")
  } catch (error) {
    stderr(`✖ 读不到 magpie 的插件登录态：${file}（${error?.code ?? error?.message ?? "unknown"}）`)
    stderr(`  请先在 magpie 里登录 ${PROVIDER_KEY}；本脚本只读这一份登录态，不读桌面端凭据。`)
    return { code: 2, executed: false }
  }

  let store
  try {
    store = JSON.parse(text)
  } catch (error) {
    stderr(`✖ ${file} 不是合法 JSON：${maskMessage(error?.message ?? error)}`)
    return { code: 2, executed: false }
  }

  let node
  let auth
  try {
    node = extractAuthNode(store, { file })
    auth = buildCheckinAuth(node)
  } catch (error) {
    stderr(`✖ ${maskMessage(error?.message ?? error)}`)
    return { code: 2, executed: false }
  }

  if (!args.yes) {
    for (const line of planLines(auth)) stdout(line)
    return { code: 0, executed: false }
  }

  stdout(`执行真实签到（provider=${PROVIDER_KEY}）…`)

  let out
  try {
    const factory =
      pluginFactory ?? (await import("../index.mjs")).PhanthyCodeAuthPlugin
    const plugin = await factory({}, { fetch: globalThis.fetch, ...pluginOptions })
    out = await plugin.auth.checkin(async () => auth, { id: PROVIDER_KEY })
  } catch (error) {
    const summary = summarizeResult(
      { outcome: "failed", message: error?.message ?? error },
      { secrets: secretsOf(auth) },
    )
    for (const line of formatSummary(summary)) stdout(line)
    return { code: 1, executed: true }
  }

  const summary = summarizeResult(out, { secrets: secretsOf(auth) })
  for (const line of formatSummary(summary)) stdout(line)
  return { code: summary.outcome === "failed" ? 1 : 0, executed: true }
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(entry).href
  } catch {
    return false
  }
})()

if (isMain) {
  const runOutcome = await run({ argv: process.argv.slice(2) })
  if (runOutcome.code !== 0) process.exitCode = runOutcome.code
}
