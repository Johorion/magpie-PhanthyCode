#!/usr/bin/env node

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const GATEWAY = (process.env.MAGPIE_GATEWAY ?? "http://127.0.0.1:3425").replace(/\/+$/, "")
const CONFIG = join(homedir(), ".config", "magpie", "settings.json")

const PROBE_PNG = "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"
const QUESTION = "图片里写了什么字？只回图上的原文，不要解释。"

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
}

function visionModel() {
  try {
    const j = JSON.parse(readFileSync(CONFIG, "utf8"))
    const configuredModel = String(j?.vision ?? "").trim()
    return !configuredModel || configuredModel === "off" || configuredModel === "none" ? "" : configuredModel
  } catch {
    return ""
  }
}

async function modelsFromGateway() {
  const res = await fetch(`${GATEWAY}/v1/models`, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`/v1/models answered ${res.status}`)
  const j = await res.json()
  return (j?.data ?? []).map((m) => m.id).filter(Boolean)
}

async function ask(model) {
  const body = {
    model,
    stream: false,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: QUESTION },
          { type: "image_url", image_url: { url: `data:image/png;base64,${PROBE_PNG}` } },
        ],
      },
    ],
  }
  const started = Date.now()
  let res
  try {
    res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    })
  } catch (e) {
    return { kind: "error", ms: Date.now() - started, detail: String(e?.message ?? e) }
  }
  const text = await res.text()
  const ms = Date.now() - started
  if (!res.ok) {
    if (res.status === 400 && /does not support image input/i.test(text)) return { kind: "text-only", ms, detail: "" }
    return { kind: "error", ms, detail: `${res.status}: ${text.slice(0, 200)}` }
  }
  let answer = ""
  try {
    answer = String(JSON.parse(text)?.choices?.[0]?.message?.content ?? "")
  } catch {
    answer = text.slice(0, 200)
  }
  if (/MAGPIE-VISION-TEST/i.test(answer)) return { kind: "sees", ms, detail: answer.slice(0, 120) }
  if (/不支持多模态|not multimodal|does not support image|无法查看|看不到|无法获取[\s\S]{0,6}图片|cannot (see|view|read) (the )?image|no image|没有(收到|看到)图/i.test(answer)) {
    return { kind: "blind", ms, detail: answer.slice(0, 160) }
  }
  return { kind: "unclear", ms, detail: answer.slice(0, 160) }
}

const argv = process.argv.slice(2)
const onlyVision = argv.includes("--vision-only")
const wanted = argv.filter((a) => !a.startsWith("--"))

let models = wanted
if (models.length === 0) {
  const vision = visionModel()
  if (onlyVision) {
    if (!vision) {
      console.error(COLORS.red("✗ magpie 的 Settings › Models › Image recognition 没设模型（或设为 off）"))
      process.exit(1)
    }
    models = [vision]
  } else {
    try {
      models = await modelsFromGateway()
    } catch (e) {
      console.error(COLORS.red(`✗ 连不上 magpie 网关 ${GATEWAY} —— ${e?.message ?? e}`))
      console.error(COLORS.dim(`  先确认 magpie 在跑：curl -s -o /dev/null -w 'HTTP %{http_code}\n' ${GATEWAY}/v1/models`))
      process.exit(1)
    }
  }
}

const vision = visionModel()
console.log(COLORS.bold(`探针：${GATEWAY}  共 ${models.length} 个模型`))
console.log(COLORS.dim(vision ? `识图模型（Settings）：${vision}` : "识图模型（Settings）：未设置"))
console.log("")

const tally = { sees: 0, blind: 0, "text-only": 0, unclear: 0, error: 0 }
for (const model of models) {
  const r = await ask(model)
  tally[r.kind] = (tally[r.kind] ?? 0) + 1
  const ms = COLORS.dim(`${(r.ms / 1000).toFixed(1)}s`)
  if (r.kind === "sees") console.log(`${COLORS.green("✓ 能读到图")}  ${model}  ${ms}`)
  else if (r.kind === "blind") console.log(`${COLORS.red("✗ 假声明  ")}  ${model}  ${ms}\n              ${COLORS.dim(r.detail)}`)
  else if (r.kind === "text-only") console.log(`${COLORS.cyan("· 已标文本")}  ${model}  ${ms}  ${COLORS.dim("magpie 会替它描述图片或把图片略去")}`)
  else if (r.kind === "unclear") console.log(`${COLORS.yellow("? 看不出  ")}  ${model}  ${ms}\n              ${COLORS.dim(r.detail)}`)
  else console.log(`${COLORS.yellow("! 请求失败")}  ${model}  ${ms}\n              ${COLORS.dim(r.detail)}`)
}

console.log("")
console.log(
  `能读到图 ${tally.sees} · 假声明 ${tally.blind} · 已标文本 ${tally["text-only"]} · 看不出 ${tally.unclear} · 失败 ${tally.error}`,
)
console.log(COLORS.dim("「能读到图」含两种：模型自己看，或 magpie 用识图模型描述后给它（两者都是正常机制）。"))

if (tally.blind > 0) {
  console.log("")
  console.log(COLORS.red("「假声明」= magpie 当它能收图、把图直发上游，而上游看不见（或直接拒绝）。修法二选一："))
  console.log("  · 厂商真的收不了图 → 插件里把 image 写成 false（HOOKS 十一之三的 TEXT_ONLY 模板）；")
  console.log("  · 只是 models.dev 投票带偏 / 手勾错了 → magpie model spec <model> --vision off")
  process.exit(2)
}
process.exit(0)
