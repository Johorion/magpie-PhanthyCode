import { readImportedAccess } from "../src/local-import.mjs"
import { fingerprint } from "../src/credential.mjs"

const BASE = "https://code.phanthy.com"
const UA = "phanthy-code-cli/2.51.0"
const MODEL = process.argv[2] ?? "Phanthy-fast"

const { access } = readImportedAccess()
console.log(`token: len=${access.length} sha8=${fingerprint(access).slice(0, 8)}`)
console.log(`model: ${MODEL}\n`)

const body = {
  model: MODEL,
  max_tokens: 16,
  messages: [{ role: "user", content: "ping" }],
}

console.log("=== POST /v1/messages（只带 Bearer） ===")
const res = await fetch(`${BASE}/v1/messages`, {
  method: "POST",
  headers: {
    authorization: `Bearer ${access}`,
    "user-agent": UA,
    "x-phanthy-client-source": "desktop",
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  },
  body: JSON.stringify(body),
})

const text = await res.text()
console.log(`HTTP ${res.status} ${res.statusText}  ${text.length}B`)
console.log("响应头里的 x-*:")
for (const [k, v] of res.headers) if (k.toLowerCase().startsWith("x-")) console.log(`  ${k}: ${v}`)
console.log()
try {
  const json = JSON.parse(text)
  const redacted = JSON.stringify(json, (k, v) =>
    /token|secret|key|password|authorization|signature/i.test(k) ? "(redacted)" : v, 2)
  console.log(redacted.slice(0, 2000))
} catch {
  console.log(text.slice(0, 1500))
}
