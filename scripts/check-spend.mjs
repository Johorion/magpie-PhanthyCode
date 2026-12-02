import { readFileSync } from "node:fs"
import { homedir } from "node:os"

const authRecord = JSON.parse(readFileSync(homedir() + "/.config/magpie/plugin-auth.json", "utf8")).phanthycode ?? {}
const HEADERS = {
  authorization: `Bearer ${authRecord.access || authRecord.key}`,
  "user-agent": "phanthy-code-cli/2.51.0",
  "x-phanthy-client-source": "desktop",
  accept: "application/json",
}

for (const path of ["/api/oauth/usage", "/api/work/rewards?limit=5"]) {
  const res = await fetch(`https://code.phanthy.com${path}`, { headers: HEADERS })
  const json = await res.json()
  console.log(`======== ${path} → HTTP ${res.status} ========`)
  if (path.includes("usage")) {
    for (const [k, v] of Object.entries(json)) {
      if (v && typeof v === "object" && "used_credits" in v) {
        console.log(`  ${k}: used=${v.used_credits} remaining=${v.remaining_credits} total=${v.total_credits} pct=${v.remaining_percentage}`)
      }
    }
  } else {
    const walletPayload = json.wallet ?? {}
    console.log(`  wallet: available=${walletPayload.availablePoints} reserved=${walletPayload.reservedPoints} balance=${walletPayload.balancePoints} total=${walletPayload.totalPoints}`)
    console.log(`  sub=${walletPayload.sourceSummaries?.subscription?.remainingPoints}/${walletPayload.sourceSummaries?.subscription?.totalPoints} used=${walletPayload.sourceSummaries?.subscription?.usedPoints}`)
    console.log(`  camp=${walletPayload.sourceSummaries?.campaign?.remainingPoints}/${walletPayload.sourceSummaries?.campaign?.totalPoints} used=${walletPayload.sourceSummaries?.campaign?.usedPoints}`)
  }
  console.log("")
}
