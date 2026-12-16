const ACCOUNT_DISABLED =
  /disabled_account|account_disabled|account_frozen|account[^。．!！\n]{0,24}(?:has been\s+|is\s+)?(?:disabled|frozen|suspended)|(?:账户|账号)[^。．!！\n]{0,12}(?:已被)?(?:禁用|冻结|封禁)|此账户已被禁用/i

const LOGIN_EXPIRED =
  /(?:session|token|login)[\s_-]*(?:expired|invalid|revoked|missing)|invalid[\s_-]*(?:access[\s_-]*)?(?:token|session|login)|must be authenticated|not[\s_-]*logged[\s_-]*in|login[\s_-]*required|unauthorized_error|invalid_grant|auth(?:entication)?\s*(?:required|expired|failed)|desktop_installation_required|missing_login|csrf|登录(?:已|状态)?(?:失效|过期)|尚未登录|未登录|请重新登录|鉴权失败|凭据失效/i

export function isAccountDisabled(text) {
  return ACCOUNT_DISABLED.test(String(text ?? ""))
}

export function isLoginExpiredText(text) {
  return LOGIN_EXPIRED.test(String(text ?? ""))
}
