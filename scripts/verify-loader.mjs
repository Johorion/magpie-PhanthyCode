#!/usr/bin/env node

import { writeFileSync } from "node:fs"

import { PhanthyCodeAuthPlugin } from "../index.mjs"
import { readImportedAccess } from "../src/local-import.mjs"
import { get } from "../src/api.mjs"

export const MAX_TOKENS = 16

function parseArgs(argv) {
  const out = { authSource: "local", report: "", model: "", base: "" }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (key === "--auth-source") {
      out.authSource = String(argv[++i] ?? "local")
    } else if (key === "--report") {
      out.report = String(argv[++i] ?? "")
    } else if (key === "--model") {
      out.model = String(argv[++i] ?? "")
    } else if (key === "--base") {
      out.base = String(argv[++i] ?? "")
    } else if (key === "--help" || key === "-h") {
      out.help = true
    } else {
      out.unknown = key
    }
  }
  return out
}

function redact(value) {
  const text = String(value ?? "")
  if (!text) return "<empty>"
  return `len=${text.length}`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log("node scripts/verify-loader.mjs [--auth-source local|oauth] [--model <id>] [--report <file>]\n\n走插件生产 loader：目录 → loader → 一次 max_tokens=16 推理。")
    return
  }
  if (args.unknown) {
    console.error(`✖ 未知参数：${args.unknown}`)
    process.exit(2)
  }

  const report = { authSource: args.authSource, steps: [], startedAt: new Date().toISOString() }

  let auth
  if (args.authSource === "local") {
    const imported = readImportedAccess()
    auth = { type: "api", key: imported.access, expires: imported.expires }
    report.login = { source: "local", access: redact(imported.access), remainingSeconds: imported.remainingSeconds }
  } else {
    console.error("✖ oauth 分支请用 scripts/verify-protocol.mjs 完成交互登录后再复用 token")
    process.exit(2)
  }

  const plugin = await PhanthyCodeAuthPlugin({}, {})
  const getAuth = async () => auth

  const models = await plugin.provider.models({}, { auth })
  const ids = Object.keys(models)
  const defaultModel = args.model || ids[0]
  report.steps.push({ step: "models", count: ids.length, defaultModel, sample: ids.slice(0, 5) })
  console.log(`[1/4] 模型目录：${ids.length} 条，默认 ${defaultModel}`)

  const loaded = await plugin.auth.loader(getAuth, { id: "phanthy" })
  report.steps.push({ step: "loader", baseURL: loaded.baseURL, apiKey: redact(loaded.apiKey) })
  console.log(`[2/4] loader：baseURL=${loaded.baseURL}`)

  const usage = await plugin.auth.usage(getAuth, { id: "phanthy" })
  report.steps.push({
    step: "usage",
    error: usage.error ?? "",
    plan: usage.plan ?? "",
    windows: (usage.windows ?? []).map((w) => ({ name: w.name, used: w.used, balance: w.balance })),
  })
  console.log(`[3/4] 额度：${usage.error ? `error=${usage.error}` : `${(usage.windows ?? []).length} 个窗口`}`)

  const body = {
    model: defaultModel,
    max_tokens: MAX_TOKENS,
    stream: false,
    messages: [{ role: "user", content: "ping" }],
  }
  const started = Date.now()
  const res = await loaded.fetch(`${loaded.baseURL}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const elapsedMs = Date.now() - started
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  report.steps.push({
    step: "inference",
    status: res.status,
    ok: res.ok,
    model: parsed?.model ?? defaultModel,
    stopReason: parsed?.stop_reason ?? "",
    usage: parsed?.usage ?? null,
    textLength: redact(parsed?.content?.[0]?.text ?? ""),
    elapsedMs,
    errorCode: String(parsed?.error?.type ?? parsed?.error?.code ?? ""),
    errorMessage: String(parsed?.error?.message ?? "").slice(0, 300),
  })
  console.log(`[4/4] 推理：HTTP ${res.status} · model=${parsed?.model ?? defaultModel} · ${elapsedMs}ms`)

  const checkin = await plugin.auth.checkin(getAuth, { id: "phanthy" })
  report.steps.push({ step: "checkin", outcome: checkin.outcome, message: checkin.message ?? "" })
  console.log(`[+] 签到：${checkin.outcome}（只读，未领取）`)

  report.finishedAt = new Date().toISOString()
  const json = JSON.stringify(report, null, 2)
  if (args.report) {
    writeFileSync(args.report, `${json}\n`, "utf8")
    console.log(`\n脱敏报告：${args.report}`)
  } else {
    console.log(`\n${json}`)
  }
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("verify-loader.mjs")
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`\n✖ 失败：${error?.message ?? error}`)
    process.exit(3)
  })
}
