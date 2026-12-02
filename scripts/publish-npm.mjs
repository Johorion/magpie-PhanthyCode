#!/usr/bin/env node

import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const PUBLISH_AS = "@johorion/magpie-phanthycode"
const file = new URL("../package.json", import.meta.url)
const original = readFileSync(file, "utf8")
const pkg = JSON.parse(original)

pkg.name = PUBLISH_AS
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n")
try {
  const publishRun = spawnSync("npm publish --access public", { shell: true, encoding: "utf8" })
  if (publishRun.stdout) process.stdout.write(publishRun.stdout)
  if (publishRun.stderr) process.stderr.write(publishRun.stderr)
  if (publishRun.status !== 0) {
    const text = `${publishRun.stdout ?? ""}${publishRun.stderr ?? ""}`
    const exists = /E409|previously staged|EPUBLISHCONFLICT|cannot publish over/i.test(text)
    if (exists && process.env.CI === "true") {
      console.warn(`\n! npm 已有 ${PUBLISH_AS}@${pkg.version}，按已发布处理（CI）\n`)
      process.exitCode = 0
    } else {
      console.error(
        `\n✗ npm 发布失败：${PUBLISH_AS}@${pkg.version}\n` +
          `  如果 npm 说版本已存在（E409 / EPUBLISHCONFLICT / cannot publish over），先 bump version 再重试。\n` +
          `  原始退出码：${publishRun.status ?? "?"}\n`,
      )
      process.exitCode = 1
    }
  }
} finally {
  writeFileSync(file, original)
}
