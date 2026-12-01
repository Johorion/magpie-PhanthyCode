export class QuotaShapeError extends Error {
  constructor(message) {
    super(message)
    this.name = "QuotaShapeError"
  }
}

const TIME_KEYS = ["resetsAt", "runsOutAt", "until"]
const OFFSET_PATTERN = /^[+-](?:[01]\d|2[0-3]):[0-5]\d$/
const ZONELESS_DATE_PATTERN = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/

const BUILT = Symbol.for("magpie.quota.built")

export function toIso(value, field = "time", { offset } = {}) {
  if (offset !== undefined && (typeof offset !== "string" || !OFFSET_PATTERN.test(offset))) {
    throw new QuotaShapeError(`${field}: offset 必须是 +08:00 / -05:30 这样的 ±HH:mm，收到 ${offset}`)
  }
  if (value == null) return undefined
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new QuotaShapeError(`${field}: 无效的 Date`)
    return value.toISOString()
  }
  if (typeof value === "number") {
    const ms = value < 1e12 ? value * 1000 : value
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) throw new QuotaShapeError(`${field}: ${value} 不是有效时间戳`)
    return d.toISOString()
  }
  const s = String(value).trim()
  if (offset !== undefined) {
    const m = s.match(ZONELESS_DATE_PATTERN)
    if (m) {
      const year = Number(m[1])
      const month = Number(m[2])
      const day = Number(m[3])
      const hour = Number(m[4])
      const minute = Number(m[5])
      const second = Number(m[6] ?? 0)
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
      const valid = month >= 1 && month <= 12 && day >= 1 && day <= (days[month - 1] ?? 0) &&
        hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59
      if (!valid) throw new QuotaShapeError(`${field}: "${s}" 不是有效日期`)
      const fraction = m[7] ? `.${m[7]}` : ""
      const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${fraction}${offset}`)
      if (Number.isNaN(d.getTime())) throw new QuotaShapeError(`${field}: "${s}" 不是有效日期`)
      return d.toISOString()
    }
    const hasDateTimePrefix = /^\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}/.test(s)
    const hasOwnZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)
    if (hasDateTimePrefix && !hasOwnZone) throw new QuotaShapeError(`${field}: "${s}" 不是有效日期`)
  }
  const direct = Date.parse(s)
  if (!Number.isNaN(direct)) return new Date(direct).toISOString()
  const m = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (offset === undefined && m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0))
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  throw new QuotaShapeError(
    `${field}: 无法解析 "${s}"。magpie 只认 ISO / 时间戳 —— ` +
    `塞厂商原样格式会让整条窗口被丢掉`,
  )
}

export function usageWindow(w = {}) {
  const out = {}
  for (const [k, v] of Object.entries(w)) if (v !== undefined && k !== "textOnly") out[k] = v

  for (const k of TIME_KEYS) if (out[k] !== undefined) out[k] = toIso(out[k], k)

  const isWallet = out.balance !== undefined
  const isTextOnly = w.textOnly === true
  const hasShare = out.used !== undefined

  if (out.name === undefined || String(out.name).trim() === "") {
    throw new QuotaShapeError("窗口必须有 name —— 它显示在进度条上方")
  }
  const who = `窗口 "${out.name}"`

  if (isTextOnly) {
    if (hasShare || isWallet || out.amount !== undefined || out.limit !== undefined) {
      throw new QuotaShapeError(
        `${who}: textOnly: true 不能再给 used / balance / amount / limit —— ` +
        `text-only 的意思是「这个窗口没有占比」，混着写会让读者分不清你到底是知道还是不知道`,
      )
    }
    if (out.display === undefined || String(out.display).trim() === "") {
      throw new QuotaShapeError(
        `${who}: textOnly 窗口必须有 display —— 没有占比又没有文字，卡片上就只剩一个空标签`,
      )
    }
    return finish(out)
  }

  if (out.aside === true && (out.amount !== undefined || out.limit !== undefined)) {
    throw new QuotaShapeError(
      `${who}: aside: true 的窗口不要给 amount/limit —— ` +
      `aside 表示「用光也不停账号」，本来就没有上限；拿余额当分母算出来永远是「剩余 100%」` +
      `（看着漂亮、含义是错的）。只想展示文字就只给 display；真要占比就别标 aside`,
    )
  }

  if (isWallet) {
    if (!Number.isFinite(Number(out.balance))) {
      throw new QuotaShapeError(`${who}: balance 必须是有限数字，收到 ${out.balance}`)
    }
    out.balance = Number(out.balance)
    if (hasShare) {
      throw new QuotaShapeError(`${who}: 钱包型（有 balance）不要再给 used —— magpie 会把它当占比读`)
    }
    if (out.amount !== undefined || out.limit !== undefined) {
      throw new QuotaShapeError(`${who}: 钱包型不要再给 amount/limit —— 余额就是「剩多少」，没有上限可算占比`)
    }
    return finish(out)
  }

  const hasAmount = out.amount !== undefined || out.limit !== undefined
  if (hasAmount) {
    if (out.amount === undefined || out.limit === undefined) {
      throw new QuotaShapeError(
        `${who}: amount 与 limit 必须成对（收到 amount=${out.amount}, limit=${out.limit}）—— ` +
        `只给一个的话 magpie 算不出占比`,
      )
    }
    const amount = Number(out.amount)
    const limit = Number(out.limit)
    if (!Number.isFinite(amount) || !Number.isFinite(limit) || limit <= 0) {
      throw new QuotaShapeError(`${who}: amount/limit 必须是有限数字且 limit > 0（收到 amount=${amount}, limit=${limit}）`)
    }
    out.amount = amount
    out.limit = limit
    if (!hasShare) {
      out.used = Math.round((amount / limit) * 10000) / 100
    }
  }

  if (!Number.isFinite(Number(out.used))) {
    throw new QuotaShapeError(
      `${who}: used 必填（收到 ${out.used}）。` +
      `没有 used 的窗口是 text-only，**magpie 的路由不会计入它** —— ` +
      `要表达「只有文字、没有占比」请显式写 textOnly: true；要占比就填 0-100 的有限数字`,
    )
  }
  out.used = Number(out.used)

  return finish(out)
}

function finish(out) {
  if (out.span !== undefined) {
    if (!Number.isInteger(Number(out.span)) || Number(out.span) <= 0) {
      throw new QuotaShapeError(`窗口 "${out.name}": span 是窗口长度（秒），必须是正整数，收到 ${out.span}`)
    }
    out.span = Number(out.span)
  }
  Object.defineProperty(out, BUILT, { value: true, enumerable: false })
  return out
}

export function usage(u = {}) {
  const out = { ...u }
  if (u.windows !== undefined) {
    if (!Array.isArray(u.windows)) throw new QuotaShapeError("usage.windows 必须是数组")
    out.windows = u.windows.map((w) => (w && w[BUILT] === true ? w : usageWindow(w)))

    const routable = out.windows.filter(
      (w) => w.aside !== true && (w.used !== undefined || w.balance !== undefined),
    )
    if (out.windows.length > 0 && routable.length === 0) {
      throw new QuotaShapeError(
        "所有窗口都不参与路由（全是 aside: true 或 textOnly）—— " +
        "这个账号会在路由页显示「剩余额度未知」，而且一律排在已知账号之后。" +
        "至少留一条带 used 的窗口（哪怕百分比没有信息量），否则智能路由里就没有这个号",
      )
    }
  }
  for (const k of TIME_KEYS) if (out[k] !== undefined) out[k] = toIso(out[k], k)
  if (out.error !== undefined && typeof out.error !== "string") {
    throw new QuotaShapeError("usage.error 必须是字符串（显示在额度窗口的位置）")
  }
  return out
}