import { readFileSync } from "node:fs"
import { homedir } from "node:os"

const authRecord = JSON.parse(readFileSync(homedir() + "/.config/magpie/plugin-auth.json", "utf8")).phanthycode ?? {}
const HEADERS = {
  authorization: `Bearer ${authRecord.access || authRecord.key}`,
  "user-agent": "phanthy-code-cli/2.51.0",
  "x-phanthy-client-source": "desktop",
  accept: "application/json",
}

async function snap() {
  const rewardsResponse = await fetch("https://code.phanthy.com/api/work/rewards?limit=5", { headers: HEADERS })
  const walletPayload = (await rewardsResponse.json()).wallet ?? {}
  return {
    available: walletPayload.availablePoints,
    reserved: walletPayload.reservedPoints,
    sub: walletPayload.sourceSummaries?.subscription?.remainingPoints,
    camp: walletPayload.sourceSummaries?.campaign?.remainingPoints,
  }
}

const rounds = Number(process.argv[2]) || 6
const gapMs = Number(process.argv[3]) || 10000

console.log("现在   :", JSON.stringify(await snap()))
for (let i = 1; i <= rounds; i++) {
  await new Promise((rewardsResponse) => setTimeout(rewardsResponse, gapMs))
  console.log(`+${((i * gapMs) / 1000).toFixed(0)}s`.padEnd(7) + ":", JSON.stringify(await snap()))
}
