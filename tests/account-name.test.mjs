import { test } from "node:test"
import assert from "node:assert/strict"

import { looksLikeIdentifier } from "../src/account-name.mjs"

test("looksLikeIdentifier：这些都不许当名字", () => {
  assert.equal(looksLikeIdentifier("iam::01a1642ad2ae7f93bf6387ad2fc5f09e:user:hw061571365626786"), true)
  assert.equal(looksLikeIdentifier("arn:aws:iam::123:user/x"), true)
  assert.equal(looksLikeIdentifier("urn:ietf:params:oauth:jwt"), true)
  assert.equal(looksLikeIdentifier("hw061571365626786"), true)
  assert.equal(looksLikeIdentifier("0d1606bf-9a1c-4c2e-8b7d-1234567890ab"), true)
  assert.equal(looksLikeIdentifier("01a1642ad2ae7f93bf6387ad2fc5f09e"), true)
  assert.equal(looksLikeIdentifier("张三"), false)
  assert.equal(looksLikeIdentifier("a@b.com"), false)
  assert.equal(looksLikeIdentifier("1798171953"), false, "纯数字短 id 仍可当名字")
  assert.equal(looksLikeIdentifier("hw"), false)
  assert.equal(looksLikeIdentifier(""), false)
})
