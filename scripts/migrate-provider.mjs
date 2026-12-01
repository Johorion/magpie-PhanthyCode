import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const CONFIG = join(homedir(), ".config", "magpie")
const OLD = "phanthy"
const NEW = "phanthycode"
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)

function backup(file) {
  const bak = `${file}.bak-migrate-${stamp}`
  copyFileSync(file, bak)
  console.log(`  备份: ${bak}`)
}

function load(file) {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    console.error(`  ✗ 解析失败 ${file}: ${error.message}`)
    return null
  }
}

function save(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2))
}

{
  const file = join(CONFIG, "plugin-auth.json")
  const json = load(file)
  if (json) {
    if (json[OLD] && !json[NEW]) {
      backup(file)
      json[NEW] = json[OLD]
      delete json[OLD]
      save(file, json)
      console.log(`  ✓ plugin-auth.json: ${OLD} → ${NEW}`)
    } else if (json[NEW]) {
      console.log(`  - plugin-auth.json: 已经是 ${NEW}（旧键${json[OLD] ? "另有残留" : "不存在"}）`)
      if (json[OLD]) {
        backup(file)
        delete json[OLD]
        save(file, json)
        console.log(`    删掉残留的 ${OLD}`)
      }
    } else {
      console.log(`  - plugin-auth.json: 没有 ${OLD}，跳过`)
    }
  }
}

{
  const file = join(CONFIG, "plugin-checkin.json")
  const json = load(file)
  if (json) {
    const keys = Object.keys(json).filter((k) => k.startsWith(`${OLD}|`))
    if (keys.length > 0) {
      backup(file)
      for (const key of keys) {
        json[`${NEW}|${key.slice(OLD.length + 1)}`] = json[key]
        delete json[key]
      }
      save(file, json)
      console.log(`  ✓ plugin-checkin.json: 迁移 ${keys.length} 条`)
    } else {
      console.log(`  - plugin-checkin.json: 没有 ${OLD}| 开头的键，跳过`)
    }
  }
}

{
  const file = join(CONFIG, "settings.json")
  const json = load(file)
  if (json) {
    const checkins = json.pluginCheckins ?? {}
    if (Object.prototype.hasOwnProperty.call(checkins, OLD)) {
      backup(file)
      if (!Object.prototype.hasOwnProperty.call(checkins, NEW)) checkins[NEW] = checkins[OLD]
      delete checkins[OLD]
      json.pluginCheckins = checkins
      save(file, json)
      console.log(`  ✓ settings.json: pluginCheckins.${OLD} → ${NEW}`)
    } else {
      console.log(`  - settings.json: pluginCheckins 没有 ${OLD}，跳过`)
    }
  }
}

console.log("")
console.log("完成。重启 magpie 生效：")
console.log("  Get-Process magpie,magpie-bun -EA SilentlyContinue | Stop-Process -Force")
console.log("  start $env:LOCALAPPDATA\\Programs\\magpie\\magpie.exe tray")
