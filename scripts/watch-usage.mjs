import { readFileSync } from "node:fs"
import { homedir } from "node:os"

const authRecord = JSON.parse(readFileSync(homedir() + "/.config/magpie/plugin-auth.json", "utf8")).phanthycode ?? {}
const HEADERS = {
  authorization: `Bearer ${authRecord.access || authRecord.key}`,
  "user-agent": "phanthy-code-cli/2.51.0",
  "x-phanthy-client-source": "desktop",
  accept: "application/json",
}

async function plan() {
  const usageResponse = await fetch("https://code.phanthy.com/api/oauth/usage", { headers: HEADERS })
  const usagePayload = await usageResponse.json()
  return usagePayload.current_plan ?? {}
}

const rounds = Number(process.argv[2]) || 12
const gapMs = Number(process.argv[3]) || 30000
let first = await plan()
console.log(`  起始  used=${first.used_credits}  remaining=${first.remaining_credits}`)
for (let i = 1; i <= rounds; i++) {
  await new Promise((usageResponse) => setTimeout(usageResponse, gapMs))
  const planSnapshot = await plan()
  console.log(`  +${String(((i * gapMs) / 1000).toFixed(0)).padStart(4)}s  used=${planSnapshot.used_credits}  remaining=${planSnapshot.remaining_credits}`)
}
