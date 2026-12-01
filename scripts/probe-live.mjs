import { readImportedAccess, summarizeDetection, detectLocalLogin } from "../src/local-import.mjs"
import { fingerprint } from "../src/credential.mjs"

const which = process.argv[2] ?? "all"

function mask(value) {
  const text = String(value ?? "")
  return text ? `len=${text.length} sha8=${fingerprint(text).slice(0, 8)}` : "(empty)"
}

const detection = detectLocalLogin()
const summary = summarizeDetection(detection)
console.log("=== 本机凭据 ===")
for (const line of summary.lines) console.log(" ", line)

let auth
try {
  const imported = readImportedAccess()
  auth = {
    access: imported.access,
    expires: imported.expires,
    accountScope: undefined,
  }
  console.log(`  导入: ${mask(imported.access)} 剩余 ${imported.remainingSeconds}s`)
} catch (error) {
  console.error("  导入失败:", error.message)
  process.exit(2)
}

const { PhanthyCodeAuthPlugin } = await import("../index.mjs")
const hooks = await PhanthyCodeAuthPlugin({}, {})

async function getAuth() {
  return auth
}

if (which === "all" || which === "usage") {
  console.log("\n=== ① usage（用量面板） ===")
  try {
    const result = await hooks.auth.usage(getAuth, { id: "phanthy" })
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error("  抛错:", error?.name, error?.message)
    console.error("  status:", error?.status, "code:", error?.code)
  }
}

if (which === "all" || which === "models") {
  console.log("\n=== ② models（模型目录） ===")
  try {
    const models = await hooks.provider.models({ id: "phanthy" }, { auth })
    const ids = Object.keys(models)
    console.log(`  条数: ${ids.length}`)
    for (const id of ids.slice(0, 40)) {
      const modelEntry = models[id]
      console.log(`  - ${id}  name=${modelEntry?.name ?? "?"} ctx=${modelEntry?.limit?.context ?? "?"} out=${modelEntry?.limit?.output ?? "-"}`)
    }
    if (ids.length > 40) console.log(`  ... 还有 ${ids.length - 40} 条`)
  } catch (error) {
    console.error("  抛错:", error?.name, error?.message)
    console.error("  status:", error?.status, "code:", error?.code)
  }
}

if (which === "all" || which === "checkin") {
  console.log("\n=== ③ checkin（每日签到，只读状态） ===")
  try {
    const result = await hooks.auth.checkin(getAuth, { id: "phanthy" })
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error("  抛错:", error?.name, error?.message)
    console.error("  status:", error?.status, "code:", error?.code)
  }
}
