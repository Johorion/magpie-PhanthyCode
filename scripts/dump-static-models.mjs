import { readFileSync } from "node:fs"
import { homedir } from "node:os"

const authFile = homedir() + "/.config/magpie/plugin-auth.json"
const store = JSON.parse(readFileSync(authFile, "utf8"))
const entry = store.phanthycode ?? store.phanthy ?? {}
const access = String(entry.access || entry.key || "").trim()
if (!access) {
  console.error("✖ magpie 里没有登录态（phanthycode / phanthy 都没有）")
  process.exit(2)
}

const res = await fetch("https://code.phanthy.com/api/phanthy_code/models", {
  headers: {
    authorization: `Bearer ${access}`,
    "user-agent": "phanthy-code-cli/2.51.0",
    "x-phanthy-client-source": "desktop",
    accept: "application/json",
  },
})

if (!res.ok) {
  console.error(`✖ 目录 HTTP ${res.status}`)
  process.exit(3)
}

const body = await res.json()
const models = Array.isArray(body.models) ? body.models : []
if (models.length === 0) {
  console.error("✖ 目录是空的")
  process.exit(3)
}

console.log(`// 共 ${models.length} 条 · 默认 ${body.default_model ?? "(无)"}`)
console.log("export const MODELS = [")
for (const m of models) {
  const id = String(m.id ?? "").trim()
  if (!id) continue
  const label = String(m.label ?? m.alias ?? id).trim()
  const ctx = Number(m.context_window_tokens ?? m.context_window ?? 0)
  const effort = m.capabilities?.effort === true

  const parts = [JSON.stringify(id), JSON.stringify(label)]
  if (effort) parts.push('"high"')
  console.log(`  [${parts.join(", ")}],${ctx ? ` // ${(ctx / 1_000_000).toFixed(0)}M` : ""}`)
}
console.log("]")
