const realFetch = globalThis.fetch
let blocked = 0

globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input ?? "")
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url)) return realFetch(input, init)
  blocked += 1
  throw new Error(`测试禁止真实网络：${String(url).slice(0, 120)}（请注入 _options.fetch）`)
}

export function allowNetwork() {
  globalThis.fetch = realFetch
}

export function blockedCount() {
  return blocked
}

export function resetBlocked() {
  blocked = 0
}

process.on("exit", () => {
  if (blocked > 0) process.stderr.write(`[network-guard] 拦截了 ${blocked} 次真实网络调用\n`)
})
