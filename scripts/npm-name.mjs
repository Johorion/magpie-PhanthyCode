#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))
let name = pkg.name
for (const file of ["scripts/publish-npm.mjs", "publish-npm.mjs"]) {
  if (!existsSync(file)) continue
  const publishedNameMatch = readFileSync(file, "utf8").match(/(?:PUBLISH_AS|NPM_NAME)\s*=\s*["']([^"']+)["']/)
  if (publishedNameMatch) {
    name = publishedNameMatch[1]
    break
  }
}
process.stdout.write(name)
