const MONEY =
  /(?:积分|点数|余额|额度|配额|钱包)[^。．!！\n]{0,10}(?:不足|用尽|耗尽|不够|已用完|为零|为 ?0)|(?:不足|用尽|耗尽|不够)[^。．!！\n]{0,6}(?:积分|点数|余额|额度)|欠费|请充值|需要充值|充值通道|充值后|insufficient\s+(?:credit|credits|balance|funds?|points?|quota)|(?:credit|credits|balance|funds?|points?|quota)\s+(?:is\s+|are\s+)?(?:insufficient|exhausted|empty|zero|too\s+low)|out\s+of\s+(?:credits?|funds?|points?|balance|quota)|no\s+(?:credits?|balance|quota)(?:\s+(?:left|remaining))?|insufficient_quota|exceeded\s+your\s+current\s+quota/i

const NO_CREDITS = /insufficient_credits|out\s+of\s+credits|credits\s+exhausted/i

const MODEL_ENTITLEMENT =
  /model_not_allowed|model_not_entitled|not\s+(?:allowed|permitted)\s+for\s+(?:this|your)\s+plan|not\s+in\s+(?:your|the)\s+plan|不在(?:你的|当前)?套餐内|(?:该|此)?模型[^。．!！\n]{0,12}套餐/i

const PLAN_REQUIRED =
  /missing_or_expired_plan|\bplan_required\b|no\s+active\s+plan|not\s+subscribed|subscription\s+required|missing_entitlement|套餐(?:已)?到期|未订阅|无可用套餐/i

const ACCOUNT_DISABLED =
  /disabled_account|account_disabled|account_frozen|account[^。．!！\n]{0,24}(?:has been\s+|is\s+)?(?:disabled|frozen|suspended)|(?:账户|账号)[^。．!！\n]{0,12}(?:已被)?(?:禁用|冻结|封禁)|此账户已被禁用/i

const UPSTREAM_TIMEOUT = /\btimeout\b|\btimed?\s*out\b|超时/i

const UPSTREAM_UNAVAILABLE =
  /temporarily\s+unavailable|暂时(?:不可用|无法使用)|临时(?:不可用|无法使用)|上游(?:服务)?不可用|服务(?:暂时|临时)?不可用|(?:upstream|service|gateway)(?:\s+is)?\s+(?:temporarily\s+)?unavailable/i

const CHANNEL_DOWN =
  /bad[_ ]response[_ ]status[_ ]code|bad\s+response\s+status\s+code|no\s+available\s+channels?|无可用渠道|所有渠道|上游(?:服务)?(?:错误|异常|失败)|网关(?:错误|异常)|upstream\s+(?:error|failure)/i

const MODEL_UNSERVED =
  /(?:模型|该模型|此模型)[^。．!！\n]{0,60}(?:不存在|不支持|不可用|无权|未开通|未授权|已下线|已停用)|无权(?:访问|使用)(?:该|此)?模型|(?:no such|unknown|invalid|unsupported)\s+model|model[^。\n]{0,80}(?:not\s+(?:supported|accessible|available|found|enabled|allowed|permitted|exist)|does\s?n[o']?t\s+exist)|model_not_found|model_not_allowed|model_not_entitled|missing_entitlement|not\s+(?:authorized|permitted)\s+to\s+(?:use|access)\s+(?:this\s+)?model/i

const RATE_LIMIT = /每分钟|每秒|一分钟内|频率限制|请求(?:数|频率)限制|rate.?limit|too many requests|per\s+(?:second|sec|minute|min)\b|\b[rt]p[ms]\b|throttl/i

const TOO_LONG =
  /max_tokens|max_output_tokens|max_completion_tokens|context[_ ](?:length|window|limit)|prompt\s+is\s+too\s+long|input\s+is\s+too\s+long|maximum\s+context|too\s+many\s+(?:input\s+|prompt\s+)?tokens|token\s+limit\s+exceeded|reduce\s+the\s+length\s+of\s+the\s+messages|上下文(?:长度)?(?:超|过长)|超(?:过|出)(?:了)?(?:模型)?(?:的)?(?:最大)?上下文/i

export function isMoneyRefusal(text) {
  return MONEY.test(String(text ?? "")) || NO_CREDITS.test(String(text ?? ""))
}

export function isAccountDisabled(text) {
  return ACCOUNT_DISABLED.test(String(text ?? ""))
}

export function isUpstreamTimeout(text) {
  return UPSTREAM_TIMEOUT.test(String(text ?? ""))
}

export function isUpstreamUnavailable(text) {
  return UPSTREAM_UNAVAILABLE.test(String(text ?? ""))
}

export function isChannelDown(text) {
  return CHANNEL_DOWN.test(String(text ?? ""))
}

export function isModelUnserved(text) {
  return MODEL_UNSERVED.test(String(text ?? ""))
}

export function classifyRefusal(status, text) {
  const s = Number(status)
  if (s !== 400 && s !== 401 && s !== 402 && s !== 403 && s !== 422) return 0
  const t = String(text ?? "")
  if (!t) return 0

  if (s === 401) return ACCOUNT_DISABLED.test(t) ? 403 : 0

  if (TOO_LONG.test(t)) return 0
  if (ACCOUNT_DISABLED.test(t)) return 403
  if (MODEL_ENTITLEMENT.test(t)) return 404
  if (PLAN_REQUIRED.test(t)) return 403
  if (NO_CREDITS.test(t) || MONEY.test(t)) return 402
  if (UPSTREAM_TIMEOUT.test(t)) return 504
  if (UPSTREAM_UNAVAILABLE.test(t)) return 503
  if (CHANNEL_DOWN.test(t)) return 502
  if (MODEL_UNSERVED.test(t)) return 404
  if (RATE_LIMIT.test(t)) return 429
  return 0
}

export function upstreamText(text, status) {
  const t = String(text ?? "").trim()
  if (!t) return ""
  if (t.startsWith("<")) {
    const title = (t.match(/<title[^>]*>([^<]{0,80})<\/title>/i)?.[1] || "").trim()
    const shown = title && title !== String(status) ? `（${title}）` : ""
    return `上游返回 HTML 错误页${shown}，不是接口响应（HTTP ${status}）`
  }
  return t.slice(0, 200)
}

const REASON = {
  402: "Payment Required",
  404: "Not Found",
  429: "Too Many Requests",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
}

export const DEFAULT_REFUSAL_STATUSES = Object.freeze([400, 422])

export async function rewriteRefusal(response, { statuses = DEFAULT_REFUSAL_STATUSES } = {}) {
  const status = Number(response?.status)
  if (!Array.isArray(statuses) || !statuses.includes(status)) return response

  let text
  try {
    text = await response.clone().text()
  } catch {
    return response
  }

  const mapped = classifyRefusal(status, text)
  if (!mapped || mapped === status) return response

  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("x-magpie-vendor-status", String(status))

  return new Response(text, {
    status: mapped,
    statusText: REASON[mapped] ?? "",
    headers,
  })
}
