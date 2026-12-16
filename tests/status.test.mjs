import test from "node:test"
import assert from "node:assert/strict"

import { isAccountDisabled, isLoginExpiredText } from "../src/status.mjs"

test("账号禁用文案单独识别，不算登录失效", () => {
  assert.equal(isAccountDisabled('{"error":{"code":"disabled_account"}}'), true)
  assert.equal(isAccountDisabled("此账户已被禁用。"), true)
  assert.equal(isAccountDisabled("account_frozen"), true)
  assert.equal(isAccountDisabled("session expired"), false)
})

test("只有明确的登录失效文案才算证据", () => {
  for (const text of [
    "session expired",
    "token expired",
    "invalid access token",
    "invalid_grant",
    "未登录",
    "尚未登录",
    "登录已失效",
    "not_logged_in",
    "must be authenticated",
  ]) {
    assert.equal(isLoginExpiredText(text), true, text)
  }
  for (const text of [
    "",
    "unauthorized",
    "model is not enabled for this account",
    "model_not_allowed",
    "invalid_schema",
    "maximum context exceeded",
  ]) {
    assert.equal(isLoginExpiredText(text), false, text)
  }
})
