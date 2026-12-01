import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const sandbox = mkdtempSync(join(tmpdir(), "scaffold-invite-"))
process.env.HOME = sandbox
process.env.USERPROFILE = sandbox

const { createInviteStore } = await import("../src/invite.mjs")

test("createInviteStore：写读、原子、可整目录删（读失败不抛）", () => {
  const store = createInviteStore("zztest")
  assert.equal(store.read(), "")
  store.write("IC1", { source: "chosen", extra: { sId: "sid-1" } })
  assert.equal(store.read(), "IC1")
  assert.equal(store.readExtra("sId"), "sid-1")
  store.write("", { source: "x" })
  assert.equal(store.read(), "IC1")
})

test("createInviteStore：换码必须一起换 extra（不能拿旧 sId 配新码）", () => {
  const store = createInviteStore("zzswap")
  store.write("IC1", { extra: { sId: "sid-1" } })
  store.write("IC2", { extra: {} })
  assert.equal(store.read(), "IC2")
  assert.equal(store.readExtra("sId"), "")
  store.write("IC2", { extra: { sId: "sid-2" } })
  store.write("IC2", { extra: {} })
  assert.equal(store.readExtra("sId"), "sid-2")
})
