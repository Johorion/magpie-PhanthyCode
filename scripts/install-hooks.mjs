#!/usr/bin/env node

import { copyFileSync, existsSync, chmodSync, mkdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const TEMPLATE = join(HERE, "hooks")

function gitRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
  } catch {
    return null
  }
}

const root = gitRoot()
if (!root) {
  console.error("install-hooks: 当前目录不是 git 仓库。先 git init，再跑一次。")
  process.exit(2)
}

const hooksDir = join(root, ".git", "hooks")
mkdirSync(hooksDir, { recursive: true })

const wanted = ["pre-commit", "pre-push"]
for (const name of wanted) {
  const src = join(TEMPLATE, name)
  if (!existsSync(src)) {
    console.error(`install-hooks: 模板缺失 ${src}`)
    process.exit(2)
  }
  const dst = join(hooksDir, name)
  const existed = existsSync(dst)
  copyFileSync(src, dst)
  try {
    chmodSync(dst, 0o755)
  } catch {
  }
  console.log(`${existed ? "已覆盖" : "已安装"}  .git/hooks/${name}`)
}

console.log("")
console.log("两个钩子已就位：")
console.log("  pre-commit  每次提交前扫暂存区（毫秒级）")
console.log("  pre-push    每次推送前跑快档；推 main / 首次推新分支时跑全档（约 3~5 秒）")
console.log("")
console.log("逃生门（只跳过这一次，不是永久关闭）：")
console.log("  PLUGIN_SKIP_HOOK=1 git push")
console.log("要连单测一起跑：")
console.log("  PLUGIN_FULL=1 git push")
