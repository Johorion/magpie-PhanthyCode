import { readFileSync } from "node:fs"
import { ApiError, TIMEOUT, asSignInExpired, isAuthFailure } from "./src/api.mjs"
import { catalogEntries } from "./src/catalog.mjs"
import { createCatalogCache } from "./src/catalog-cache.mjs"
import {
  BASE,
  ICON,
  MODELS,
  PROVIDER,
  PROVIDER_NAME,
  REFRESH_LEAD_MS,
  SDK,
  staticModels,
} from "./src/context.mjs"
import { looksLikeIdentifier } from "./src/account-name.mjs"
import { accountScopeOf, fingerprint, metadataWithIdentity, uidOf } from "./src/credential.mjs"
import { ensureInstallation, readInstallation, saveInstallation } from "./src/device-key.mjs"
import { ensureInstallationReady, isInstallationReady, refreshInferenceToken } from "./src/production-auth.mjs"
import { launchIsolatedLogin } from "./src/isolated-login.mjs"
import { detectLocalLogin, readImportedAccess, summarizeDetection } from "./src/local-import.mjs"
import {
  OFFICIAL_APP_VERSION,
  OFFICIAL_CLIENT_SOURCE,
  OFFICIAL_INFERENCE_UA,
  defaultDeviceHeader,
  isLoginBroken,
  readPrefix,
} from "./src/http.mjs"
import { createInviteSourceStore, parseInviteShareCode } from "./src/invite-source.mjs"
import {
  buildInviteLoginUrl,
  createInviteStore,
  fetchReferralState,
} from "./src/invite.mjs"
import { readPreferredUid } from "./src/preferred.mjs"
import { fetchReferralCode, fetchReferralMe, isDeviceRegistered } from "./src/referrals.mjs"
import {
  CALLBACK_PATH,
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  isCredentialRejected,
  refreshAccessToken,
} from "./src/oauth.mjs"
import { generatePkce, randomState, startLoopback } from "./src/oauth-pkce.mjs"
import { assertTrustedUrl } from "./src/origin.mjs"
import { fetchCatalog, fetchProfile, request as phanthyRequest } from "./src/phanthy-api.mjs"
import { RESUME_CSP, RESUME_PATH, openInProfile, renderResumePage } from "./src/resume-window.mjs"
import { createDailyActivity, dailyLoginReward, dailyLoginStreak } from "./src/activity.mjs"
import {
  importPrivateKey,
  inferenceCanonical,
  randomNonce,
  randomRequestId,
  signCanonical,
  timestampNow,
} from "./src/proof.mjs"
import { QuotaShapeError } from "./src/quota.mjs"
import { createRefreshLock } from "./src/refresh-lock.mjs"
import { buildUsageReport } from "./src/usage-windows.mjs"
import { createUsageCache } from "./src/usage-cache.mjs"

const ANTHROPIC_VERSION = "2023-06-01"

const SIGN_IN_EXPIRED_MESSAGE = "登录已失效（本地策略）"

function signInMessageOf(error) {
  const message = String(error?.message ?? "").trim()
  return message || SIGN_IN_EXPIRED_MESSAGE
}


const INVITE_MODE_KEY = "invite_mode"

const INVITE_INPUT_KEY = "invite"

const LOGIN_INSTRUCTIONS =
  "已打开独立登录窗口（不带你日常浏览器的 Cookie 或旧账号会话）。请在里面完成 Phanthy 登录，完成后窗口会自动关闭。"

const INVITE_READY_NOTE = "邀请链接已准备，仅新注册账号有效。"

const INVITE_SOURCE_TEXT = {
  latest: "最新注册账号",
  preferred: "magpie 首选账号（Make first）",
  reserved: "预留邀请码",
  none: "无可用邀请源",
}

const INVITE_REASON_TEXT = {
  no_code: "未填写邀请码",
  no_state: "分享页里没有邀请状态",
  empty: "未填写邀请码",
  invalid_code: "邀请码格式不合法",
  short_invite_code: "人类可读短码只能在注册页手填",
  credential: "看起来是凭据，不是邀请码",
  untrusted_origin: "服务地址不可信",
  untrusted_scheme: "链接不是 https",
  redirect: "分享页要求跳转",
  http_error: "分享页返回错误",
  timeout: "分享页超时",
  aborted: "分享页请求被取消",
  network: "分享页网络错误",
  preferred_missing: "没有首选账号（请在 magpie 账号页用 Make first 指定）",
  preferred_ineligible: "首选账号没有邀请资格",
  preferred_no_code: "首选账号还没有邀请链接",
  no_account_code: "没有任何账号的邀请链接",
  reserved_unusable: "预留邀请码不可用",
}

const MAX_REMEMBERED_INVITE_CODES = 8

const INVITE_HARVEST_INTERVAL_MS = 24 * 60 * 60_000

const INVITE_HARVEST_TIMEOUT_MS = 2_000

const FALLBACK_LOGIN_NOTE =
  "没能打开独立登录窗口（没找到 Chromium / 启动失败 / 被已有的浏览器实例接管），已改用你的默认浏览器打开授权页。"

const RESUME_WINDOW_DELAY_MS = 40_000

const RESUME_NOTE =
  "如果 40 秒后还在等，插件会在同一个独立窗口里多开一页「继续授权」：它会先自动试一次，" +
  "不成功就点页面上的按钮（只对刚登录的那个账号有效，换号请回 magpie 重新点「+」）。"


const HOST_HEADERS_TO_DROP = [
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "authorization",
  "x-api-key",
  "user-agent",
  "x-phanthy-desktop-session",
  "x-phanthy-session",
  "x-phanthycode-session",
  "x-phanthy-proof-signature",
  "x-phanthy-proof-nonce",
  "x-phanthy-proof-timestamp",
]

function bearerOf(auth) {
  return String(auth?.access || auth?.key || "").trim()
}

function resolveFetch(options = {}) {
  if (typeof options.fetch === "function") return options.fetch
  if (typeof options.fetchImpl === "function") {
    throw new TypeError("请求器要用 { fetch } 注入，不是 { fetchImpl }")
  }
  return (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input ?? "")
    const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url)
    if (process.env.NODE_TEST_CONTEXT && !loopback) {
      throw new TypeError(`测试环境禁止外部出站：${url.slice(0, 120)}（请用 { fetch } 注入假请求器）`)
    }
    return globalThis.fetch(input, init)
  }
}

export const PhanthyCodeAuthPlugin = async (_ctx = {}, _options = {}) => {
  const fetchImpl = resolveFetch(_options)
  const openIsolatedLogin = typeof _options.isolatedLogin === "function" ? _options.isolatedLogin : launchIsolatedLogin

  const refreshLock = createRefreshLock({ replayMs: 60_000 })

  const usageCache = createUsageCache({ ttlMs: 60_000, failTtlMs: 5_000 })
  const walletCache = createUsageCache({ ttlMs: 2 * 60_000, failTtlMs: 5_000 })
  const summaryCache = createUsageCache({ ttlMs: 10 * 60_000, failTtlMs: 5_000 })

  const checkinLock = createRefreshLock({ replayMs: 0 })

  const catalogCache = createCatalogCache({ ttlMs: 10 * 60_000, failTtlMs: 30_000 })

  const inviteStore = createInviteStore(PROVIDER)

  const inviteSources = createInviteSourceStore(PROVIDER)

  const inviteHarvestAttempts = new Map()

  let pendingInviteSource = null

  const inviteHarvestLock = createRefreshLock({ replayMs: 0 })

  const referralStates = new Map()

  const inviteModeOn = () => {
    try {
      return _ctx?.magpie?.option?.(PROVIDER, INVITE_MODE_KEY) === true
    } catch {
      return false
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      const PROVIDER_WEBSITE = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).magpie.providers.phanthycode.website
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: BASE,
        models: staticModels(),
      }
      cfg.provider[PROVIDER].website ??= PROVIDER_WEBSITE
    },

    auth: {
      provider: PROVIDER,

      icon: ICON,
      maxConcurrency: 4,
      refreshLead: REFRESH_LEAD_MS,

      options: [
        {
          key: INVITE_MODE_KEY,
          label: "邀请模式",
          description:
            "关闭时自动使用最新注册账号的邀请链接（最新还没码则回退上一个可用账号，都没有才用你预留的邀请码）；" +
            "开启时使用 magpie 账号页的首选账号（账号行「Make first」）作为邀请源。仅新注册账号可建立邀请关系。",
          labels: { zh: "邀请模式" },
          descriptions: {
            zh:
              "关闭时自动使用最新注册账号的邀请链接（最新还没码则回退上一个可用账号，都没有才用你预留的邀请码）；" +
              "开启时使用 magpie 账号页的首选账号（账号行「Make first」）作为邀请源。仅新注册账号可建立邀请关系。",
          },
          default: false,
          placement: "top",
        },
      ],

      methods: [
        {
          type: "oauth",
          label: "浏览器登录",

          get prompts() {
            return [invitePrompt()]
          },

          async ask(inputs) {
            if (!hasInput(inputs, INVITE_INPUT_KEY)) return invitePrompt()

            const source = resolveInviteSource(inputs)
            pendingInviteSource = source
            if (!source.code) return null

            const { state: referralState, reason, status } = await fetchReferralState({
              base: BASE,
              code: source.code,
              fetchImpl,
            })

            if (!referralState && (status === 404 || status === 410) && source.uid && source.kind !== "reserved") {
              try {
                inviteSources.dropCode(source.uid)
              } catch {
              }
            }

            if (source.kind === "reserved") {
              try {
                inviteStore.write(source.code, {
                  source: "chosen",
                  extra: { referralState, referralStateAt: referralState ? Date.now() : "" },
                })
              } catch {
              }
            }

            rememberReferralState(source.code, referralState, reason, source.kind)
            return null
          },

          async authorize(inputs) {
            const state = randomState()
            const pkce = generatePkce()
            let bridgeAuthorizeUrl = ""
            const listener = await startLoopback({
              state,
              path: CALLBACK_PATH,
              bridge: {
                path: RESUME_PATH,
                csp: RESUME_CSP,
                html: ({ done }) => renderResumePage({ authorizeUrl: bridgeAuthorizeUrl, done }),
              },
            })
            let launch = null
            const resumeTimers = []
            const stopResumeTimers = () => {
              while (resumeTimers.length) {
                try {
                  clearTimeout(resumeTimers.pop())
                } catch {}
              }
            }
            try {
              const authorizeUrl = buildAuthorizeUrl({
                base: BASE,
                redirectUri: listener.redirectUri,
                state,
                codeChallenge: pkce.challenge,
              })
              const { url, instructions } = inviteLoginOf(authorizeUrl, inputs)
              bridgeAuthorizeUrl = authorizeUrl
              try {
                launch = await openIsolatedLogin({ url })
              } catch (launchError) {
                launch = { ok: false, error: String(launchError?.message ?? launchError) }
              }
              const isolated = Boolean(launch?.ok)

              let resumeScheduled = false
              if (isolated && typeof launch?.userDataDir === "string" && launch.userDataDir !== "") {
                const timer = setTimeout(() => {
                  try {
                    openInProfile({
                      browser: launch.browser,
                      userDataDir: launch.userDataDir,
                      url: listener.bridgeUri ?? authorizeUrl,
                    })
                  } catch {}
                }, RESUME_WINDOW_DELAY_MS)
                resumeTimers.push(timer)
                resumeScheduled = true
              }

              return {
                url,
                instructions: isolated
                  ? `${instructions}${resumeScheduled ? RESUME_NOTE : ""}`
                  : `${instructions}${FALLBACK_LOGIN_NOTE}`,
                method: "auto",
                opened: isolated,

                async callback(code) {
                  try {
                    const redirected = typeof code === "string" && code ? { code, state } : await listener.wait()
                    if (redirected?.state && redirected.state !== state) {
                      return { type: "failed", error: "state 校验失败（可能有另一个页面撞到了回调端口），请重试" }
                    }
                    const token = await exchangeAuthorizationCode({
                      code: redirected?.code,
                      state,
                      codeVerifier: pkce.verifier,
                      redirectUri: listener.redirectUri,
                      base: BASE,
                      fetchImpl,
                    })

                    let accountId = ""
                    let uid = fingerprint(token.access)
                    let accountScope = ""
                    try {
                      const profile = await fetchProfile({ access: token.access }, { fetchImpl })
                      accountScope = String(profile?.account?.uuid ?? "").trim()
                      if (accountScope) uid = fingerprint(accountScope)
                      const displayName = String(
                        profile?.account?.display_name ?? profile?.account?.email ?? "",
                      ).trim()
                      if (displayName && !looksLikeIdentifier(displayName)) accountId = displayName
                    } catch {
                    }

                    allocateLocalDevice(uid, accountScope)
                    rememberAccountSeen({ uid, accountScope, accountId })

                    return {
                      type: "success",
                      refresh: token.refresh || "",
                      access: token.access,
                      expires: token.expires,
                      accountId,
                      ...(accountId ? { email: accountId } : {}),
                      uid,
                      ...(accountScope ? { accountScope } : {}),
                      metadata: metadataWithIdentity(undefined, { accountId, uid, accountScope }),
                    }
                  } catch (error) {
                    return { type: "failed", error: String(error?.message ?? error) }
                  } finally {
                    stopResumeTimers()
                    try {
                      await launch?.close?.()
                    } catch {}
                    try {
                      listener.close()
                    } catch {}
                  }
                },
              }
            } catch (error) {
              stopResumeTimers()
              try {
                listener.close()
              } catch {}
              try {
                await launch?.close?.()
              } catch {}
              return {
                type: "failed",
                error: `无法准备登录：${String(error?.message ?? error)}`,
              }
            }
          },
        },

        {
          type: "api",
          keyless: true,
          label: "从本机导入",

          async authorize() {
            const detection = detectLocalLogin()
            if (!detection.importable) {
              const summary = summarizeDetection(detection)
              return { type: "failed", error: `本机没有可导入的云端登录：${summary.lines.join("；")}` }
            }
            try {
              const imported = readImportedAccess()

              let accountScope = ""
              let accountId = ""
              let uid = fingerprint(imported.access)
              try {
                const profile = await fetchProfile({ access: imported.access }, { fetchImpl })
                accountScope = String(profile?.account?.uuid ?? "").trim()
                if (accountScope) uid = fingerprint(accountScope)
                const displayName = String(profile?.account?.display_name ?? profile?.account?.email ?? "").trim()
                if (displayName && !looksLikeIdentifier(displayName)) accountId = displayName
              } catch {
              }

              allocateLocalDevice(uid, accountScope)
              rememberAccountSeen({ uid, accountScope, accountId })

              return {
                type: "success",
                key: imported.access,
                accountId,
                ...(accountId ? { email: accountId } : {}),
                ...(uid ? { uid } : {}),
                ...(accountScope ? { accountScope } : {}),
                ...(imported.expires > 0 ? { expires: imported.expires } : {}),
                metadata: metadataWithIdentity(undefined, { accountId, uid, accountScope }),
              }
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error) }
            }
          },
        },
      ],

      async refresh(auth) {
        if (!auth?.refresh) return undefined
        try {
          const t = await refreshLock.run(`${PROVIDER}\n${auth.refresh}`, () =>
            refreshAccessToken({ refreshToken: auth.refresh, base: BASE, fetchImpl }),
          )

          let accountId = ""
          let accountScope = ""
          let uid = ""
          if (!auth.accountId) {
            try {
              const profile = await fetchProfile({ access: t.access }, { fetchImpl })
              accountScope = String(profile?.account?.uuid ?? "").trim()
              if (accountScope) uid = fingerprint(accountScope)
              const displayName = String(profile?.account?.display_name ?? profile?.account?.email ?? "").trim()
              if (displayName && !looksLikeIdentifier(displayName)) accountId = displayName
            } catch {
            }
          }

          const metadata = metadataWithIdentity(auth, { accountId, uid, accountScope })
          if (!metadata.userId && auth?.uid) metadata.userId = String(auth.uid).trim()
          if (!metadata.accountScope && auth?.accountScope) {
            metadata.accountScope = String(auth.accountScope).trim()
          }
          const stableUid = uidOf({ ...auth, metadata })

          return {
            access: t.access,
            refresh: t.refresh || auth.refresh,
            expires: t.expires,
            ...(accountId ? { accountId, email: accountId } : {}),
            ...(stableUid ? { uid: stableUid } : {}),
            ...(accountScope ? { accountScope } : {}),
            metadata,
          }
        } catch (error) {
          if (isCredentialRejected(error)) throw asSignInExpired(signInMessageOf(error))
          throw error
        }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || !bearerOf(auth)) return {}

        return {
          baseURL: `${BASE}/v1`,
          apiKey: bearerOf(auth),
          headers: {
            "user-agent": OFFICIAL_INFERENCE_UA,
            "anthropic-version": ANTHROPIC_VERSION,
          },

          async fetch(input, init) {
            const req = input instanceof Request ? input : null
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.toString() : (req?.url ?? "")
            try {
              assertTrustedUrl(url)
            } catch (error) {
              throw new ApiError(
                `请求 URL 不在可信 origin（${new URL(BASE).origin}）上，已拒绝外发` +
                  (error?.reason ? `（${error.reason}）` : ""),
                { status: 400, code: "invalid_request" },
              )
            }

            const fresh = await getAuth()
            const bearer = bearerOf(fresh)
            if (!bearer) throw asSignInExpired(SIGN_IN_EXPIRED_MESSAGE)

            const method = String(init?.method ?? req?.method ?? "POST").toUpperCase()
            const incoming = new Headers(init?.headers ?? req?.headers ?? {})
            const body =
              init?.body !== undefined && init?.body !== null
                ? typeof init.body === "string"
                  ? init.body
                  : null
                : req
                  ? await req.text()
                  : ""

            if (body === null) {
              throw new ApiError("请求体不是字符串，无法在签名前确定字节；请把 body 序列化后再发", {
                status: 400,
                code: "invalid_request",
              })
            }

            const headers = {
              authorization: `Bearer ${bearer}`,
              "content-type": "application/json",
              "anthropic-version": ANTHROPIC_VERSION,
              "user-agent": OFFICIAL_INFERENCE_UA,
              "x-app": "cli",
              "x-phanthy-client-source": OFFICIAL_CLIENT_SOURCE,
              "x-phanthy-client-version": OFFICIAL_APP_VERSION,
              "x-phanthy-cli-device": defaultDeviceHeader(),
            }
            for (const [key, value] of incoming) {
              const lower = key.toLowerCase()
              if (HOST_HEADERS_TO_DROP.includes(lower)) continue
              headers[lower] = value
            }

            const phanthySession =
              incoming.get("x-phanthy-session") || incoming.get("x-phanthycode-session")
            if (phanthySession) {
              headers["x-claude-code-session-id"] = phanthySession
              delete headers["x-phanthy-expert-id"]
              delete headers["x-phanthy-skill-names"]
            }

            const account = uidOf(fresh)
            if (!account) throw asSignInExpired("凭据缺少账号指纹，请重新登录")

            let installation = readInstallation(account)
            if (!isInstallationReady(installation)) {
              installation = await ensureInstallationReady({ account, auth: fresh, fetchImpl })
            }
            const inferenceToken = String(installation?.inferenceToken ?? "").trim()
            if (!inferenceToken) {
              throw new ApiError("设备注册完成但没拿到 desktop_inference_token", {
                status: 502,
                code: "internal_error",
              })
            }

            const pathname = new URL(url).pathname
            const requestId = incoming.get("x-request-id") || randomRequestId()
            const sessionId = String(headers["x-claude-code-session-id"] ?? "")
            const expertId = String(headers["x-phanthy-expert-id"] ?? "")
            const skillNames = String(headers["x-phanthy-skill-names"] ?? "")

            const timestamp = timestampNow()
            const nonce = randomNonce()
            const canonical = inferenceCanonical({
              method,
              pathname,
              timestamp,
              nonce,
              body,
              authorization: headers.authorization,
              inferenceToken,
              requestId,
              sessionId,
              expertId,
              skillNames,
            })
            const signature = signCanonical(inferenceKeyOf(installation), canonical)

            headers["x-request-id"] = requestId
            headers["x-phanthy-desktop-session"] = inferenceToken
            headers["x-phanthy-proof-timestamp"] = timestamp
            headers["x-phanthy-proof-nonce"] = nonce
            headers["x-phanthy-proof-signature"] = signature

            const callerSignal = init?.signal ?? req?.signal ?? undefined

            const send = async () => {
              const timeoutSignal = callerSignal ? undefined : AbortSignal.timeout(TIMEOUT.stream)
              return await callUpstream(
                () =>
                  fetchImpl(url, {
                    method,
                    headers,
                    body,
                    redirect: "manual",
                    signal: callerSignal ?? timeoutSignal,
                  }),
                { callerSignal, timeoutSignal },
              )
            }

            let res = await send()

            const MAX_INFERENCE_RETRIES = 2
            let currentToken = inferenceToken
            for (let attempt = 0; attempt < MAX_INFERENCE_RETRIES; attempt += 1) {
              if (res.status !== 403 || callerSignal?.aborted) break
              const peek = await readPrefix(res.clone(), 65_536)
              if (!/request_not_authorized/.test(peek)) break

              const renewed = await refreshInferenceToken({
                account,
                auth: fresh,
                fetchImpl,
              })
              const nextToken = String(renewed?.inferenceToken ?? "").trim()
              if (!nextToken || nextToken === currentToken) break
              currentToken = nextToken

              const retryTimestamp = timestampNow()
              const retryNonce = randomNonce()
              const retryCanonical = inferenceCanonical({
                method,
                pathname,
                timestamp: retryTimestamp,
                nonce: retryNonce,
                body,
                authorization: headers.authorization,
                inferenceToken: nextToken,
                requestId,
                sessionId,
                expertId,
                skillNames,
              })
              headers["x-phanthy-desktop-session"] = nextToken
              headers["x-phanthy-proof-timestamp"] = retryTimestamp
              headers["x-phanthy-proof-nonce"] = retryNonce
              headers["x-phanthy-proof-signature"] = signCanonical(inferenceKeyOf(renewed), retryCanonical)

              await res.body?.cancel().catch(() => {})
              res = await send()
            }

            return await withSignInHint(res)
          },
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        if (!auth) return { error: "未登录", windows: [] }

        const usageKey = uidOf(auth)
        if (!usageKey) return { error: "未登录", windows: [] }

        let u
        try {
          u = await usageCache.readSWR(
            String(usageKey),
            () =>
              buildUsageReport({
                auth,
                fetchImpl,
                key: String(usageKey),
                walletCache,
                summaryCache,
              }),
            { timeoutMs: 10_000 },
          )
        } catch (error) {
          if (error instanceof QuotaShapeError) throw error
          if (isAuthFailure(error)) return { error: signInMessageOf(error), windows: [] }
          return { error: String(error?.message ?? error), windows: [] }
        }

        void harvestInviteCode(auth).catch(() => {})
        return u
      },

      async checkin(getAuth, provider) {
        const auth = await getAuth()
        if (!auth) return { outcome: "failed", message: "未登录" }

        const account = uidOf(auth)
        if (!account) return { outcome: "failed", message: "凭据缺少账号指纹" }

        const key = `${provider?.id || PROVIDER}\n${account}`
        const outcome = await checkinLock.run(key, async () => {
          let installation = readInstallation(account)
          if (!isInstallationReady(installation)) {
            try {
              installation = await ensureInstallationReady({ account, auth, fetchImpl })
            } catch (error) {
              if (isAuthFailure(error)) throw asSignInExpired(signInMessageOf(error))
              return { outcome: "failed", message: checkinFailureMessage(error) }
            }
          }
          if (!installation?.installationId || !installation?.privateKey) {
            return { outcome: "failed", message: "签到失败：本机设备身份不完整（未发送任何领取请求）" }
          }

          const identity = {
            installationId: String(installation.installationId),
            sign: (canonical) => signCanonical(identityKeyOf(installation), canonical),
          }
          const daily = createDailyActivity({
            request: async (options) => {
              try {
                const body = await phanthyRequest({ ...options, fetchImpl })
                return { status: 200, body }
              } catch (error) {
                if (!Number.isFinite(Number(error?.status)) || Number(error.status) === 0) throw error
                return {
                  status: Number(error.status),
                  body: error.body ?? { error: { code: error.code, message: error.message } },
                }
              }
            },
            now: () => Date.now(),
          })

          const claimedFrom = (rewards, message) => {
            const reward = dailyLoginReward(rewards)
            if (!reward) return null
            const credit = Number(reward.points ?? reward.credit ?? 0)
            const streak = dailyLoginStreak(rewards)
            return {
              outcome: "claimed",
              ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}),
              ...(Number.isFinite(streak) && streak > 1 ? { streak } : {}),
              message,
            }
          }

          const state = await daily.status(auth, identity)
          if (state.outcome === "ok") {
            const already = claimedFrom(state.rewards, "今日已签到")
            if (already) return already
          }

          const result = await daily.claim(auth, identity)
          if (result.outcome === "signIn") throw asSignInExpired(result.message || SIGN_IN_EXPIRED_MESSAGE)
          if (result.outcome === "claimed" || result.outcome === "done") {
            let credit = result.credit
            let streak = result.streak
            if (result.outcome === "done" && !(Number.isFinite(credit) && credit > 0)) {
              const recheck = await daily.status(auth, identity).catch(() => null)
              if (recheck?.outcome === "ok") {
                const reward = dailyLoginReward(recheck.rewards)
                const points = Number(reward?.points ?? reward?.credit ?? NaN)
                if (Number.isFinite(points) && points > 0) credit = points
                const days = dailyLoginStreak(recheck.rewards)
                if (Number.isFinite(days) && days > 1) streak = days
              }
            }
            return {
              outcome: "claimed",
              ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}),
              ...(Number.isFinite(streak) && streak > 1 ? { streak } : {}),
              message: result.outcome === "claimed" ? result.message || "今日签到完成" : "今日已签到",
            }
          }
          if (result.outcome === "inactive") {
            return { outcome: "failed", message: "设备身份不可用，未发送领取请求" }
          }
          return {
            outcome: "failed",
            message: `签到失败${result.code ? `（${result.code}）` : ""}`,
          }
        })

        void harvestInviteCode(auth).catch(() => {})
        return outcome
      },
    },

    provider: {
      id: PROVIDER,

      async models(provider, { auth } = {}) {
        if (!auth || !bearerOf(auth)) return staticModels()

        const uid = uidOf(auth)
        const scope =
          accountScopeOf(auth, null) || accountScopeOf(auth, uid ? readInstallation(String(uid)) : null)
        const scopeTag = scope ? fingerprint(scope) : "noscope"
        const accountTag = String(uid ?? fingerprint(bearerOf(auth))).replace(/[^A-Za-z0-9._-]/g, "_")
        const cacheKey = `${scopeTag}-${accountTag}`
        try {
          return await catalogCache.read(cacheKey, async () => {
            const catalog = await fetchCatalog(auth, { fetchImpl })
            const { models } = catalogEntries(catalog)
            if (Object.keys(models).length === 0) throw new Error("模型目录为空")
            return models
          })
        } catch (error) {
          if (isAuthFailure(error)) throw asSignInExpired(signInMessageOf(error))
          return catalogCache.lastSnapshot(cacheKey) ?? staticModels()
        }
      },
    },

    "chat.headers": async (input, output) => {
      const id = input?.model?.providerID ?? input?.provider?.info?.id
      if (id !== PROVIDER || !input?.sessionID) return
      output.headers[`x-${PROVIDER}-session`] = String(input.sessionID).slice(0, 128)
    },
  }



  function hasInput(inputs, key) {
    return !!inputs && typeof inputs === "object" && Object.prototype.hasOwnProperty.call(inputs, key)
  }

  function reservedCodeOf() {
    try {
      return String(inviteStore.read() ?? "").trim()
    } catch {
      return ""
    }
  }

  function preferredUidOf() {
    try {
      return String(readPreferredUid(PROVIDER)?.uid ?? "").trim()
    } catch {
      return ""
    }
  }

  function noInviteSource(reason) {
    return {
      code: "",
      shareUrl: "",
      kind: "none",
      uid: "",
      accountScope: "",
      accountId: "",
      reason: String(reason ?? "no_code"),
    }
  }

  function invitePrompt() {
    return {
      type: "text",
      key: INVITE_INPUT_KEY,
      message: "邀请码（可留空：自动用最新账号 / magpie 首选账号）",
      placeholder: "留空 = 自动；填 0 / 1 也走自动",
    }
  }

  function resolveInviteSource(inputs) {
    const reservedCode = reservedCodeOf()

    const autoSource = () => {
      try {
        return inviteSources.resolve({
          preferFirst: inviteModeOn(),
          preferredUid: preferredUidOf(),
          reservedCode,
        })
      } catch {
        return noInviteSource("no_account_code")
      }
    }

    if (!hasInput(inputs, INVITE_INPUT_KEY)) return autoSource()

    const text = String(inputs?.[INVITE_INPUT_KEY] ?? "").trim()
    if (text === "" || text === "0" || text === "1") return autoSource()

    const parsed = parseInviteShareCode(text)
    if (!parsed.ok) return noInviteSource(parsed.reason)
    return {
      code: parsed.code,
      shareUrl: parsed.shareUrl,
      kind: "reserved",
      uid: "",
      accountScope: "",
      accountId: "",
      reason: "",
    }
  }

  function rememberReferralState(code, referralState, reason, kind) {
    referralStates.set(String(code), {
      state: String(referralState ?? ""),
      reason: String(reason ?? ""),
      kind: String(kind ?? ""),
      at: Date.now(),
    })
    while (referralStates.size > MAX_REMEMBERED_INVITE_CODES) {
      const oldest = referralStates.keys().next().value
      referralStates.delete(oldest)
    }
  }

  function referralStateFor(code) {
    const key = String(code ?? "")
    if (!key) return ""
    return String(referralStates.get(key)?.state ?? "")
  }

  function inviteSourceLabel(kind) {
    return INVITE_SOURCE_TEXT[String(kind ?? "")] ?? INVITE_SOURCE_TEXT.none
  }

  function inviteMissingNote(reason) {
    const key = String(reason ?? "") || "no_state"
    const text = INVITE_REASON_TEXT[key]
    return `邀请链接未准备（${text ? `${key}：${text}` : key}），已按普通登录继续。`
  }

  function inviteLoginOf(authorizeUrl, inputs) {
    const typed = String(inputs?.[INVITE_INPUT_KEY] ?? "").trim()
    const hasTypedCode = hasInput(inputs, INVITE_INPUT_KEY) && typed !== "" && typed !== "0" && typed !== "1"
    const source = hasTypedCode ? resolveInviteSource(inputs) : (pendingInviteSource ?? resolveInviteSource(inputs))
    pendingInviteSource = null

    if (!source.code) {
      return {
        url: authorizeUrl,
        instructions: `${LOGIN_INSTRUCTIONS} ${inviteMissingNote(source.reason || "no_code")}`,
      }
    }

    const label = inviteSourceLabel(source.kind)
    try {
      const referralState = referralStateFor(source.code)
      if (referralState) {
        const wrapped = buildInviteLoginUrl({ base: BASE, authorizeUrl, referralState })
        if (wrapped !== authorizeUrl) {
          return {
            url: wrapped,
            instructions: `${LOGIN_INSTRUCTIONS} 本次邀请源：${label}。${INVITE_READY_NOTE}`,
          }
        }
      }
    } catch {
    }
    const reason = referralStates.get(source.code)?.reason || "no_state"
    return {
      url: authorizeUrl,
      instructions: `${LOGIN_INSTRUCTIONS} 本次邀请源：${label}，但${inviteMissingNote(reason)}`,
    }
  }

  function rememberAccountSeen({ uid, accountScope, accountId } = {}) {
    const stableUid = String(uid ?? "").trim()
    const scope = String(accountScope ?? "").trim()
    if (!stableUid || !scope) return null
    try {
      return inviteSources.noteAccount({ uid: stableUid, accountScope: scope, accountId })
    } catch {
      return null
    }
  }

  async function harvestInviteCode(auth) {
    try {
      const account = String(uidOf(auth) ?? "").trim()
      if (!account) return null

      if (inviteSources.readCode(account)) return null

      const now = Date.now()
      const last = inviteHarvestAttempts.get(account)
      if (last && now - last.at < INVITE_HARVEST_INTERVAL_MS) return null
      const persisted = inviteSources.readAccount(account)
      if (persisted?.attemptedAt && now - persisted.attemptedAt < INVITE_HARVEST_INTERVAL_MS) return null

      const record = readInstallation(account)
      if (!isDeviceRegistered(record)) return null

      return await inviteHarvestLock.run(`invite-harvest\n${account}`, async () => {
        if (inviteSources.readCode(account)) return null
        const started = inviteHarvestAttempts.get(account)
        if (started && Date.now() - started.at < INVITE_HARVEST_INTERVAL_MS) return null
        const alreadyTried = inviteSources.readAccount(account)
        if (alreadyTried?.attemptedAt && Date.now() - alreadyTried.attemptedAt < INVITE_HARVEST_INTERVAL_MS) return null

        const budget = AbortSignal.timeout(INVITE_HARVEST_TIMEOUT_MS)
        const attemptAt = Date.now()
        const idempotencyAt = persisted?.attemptedAt && attemptAt - persisted.attemptedAt < INVITE_HARVEST_INTERVAL_MS
          ? persisted.attemptedAt
          : Math.floor(attemptAt / 86_400_000) * 86_400_000

        inviteHarvestAttempts.set(account, { at: attemptAt, reason: "" })
        try {
          inviteSources.markAttempt({ uid: account, at: attemptAt, reason: "" })
        } catch {
        }
        try {
          const me = await fetchReferralMe(auth, {
            fetchImpl,
            signal: budget,
            timeout: INVITE_HARVEST_TIMEOUT_MS,
          })
          if (!me.ok) {
            inviteHarvestAttempts.set(account, { at: Date.now(), reason: me.reason || "failed" })
            return null
          }
          if (me.me?.eligible !== true) {
            const reason = String(me.me?.eligibilityReason ?? "").trim() || "ineligible"
            inviteHarvestAttempts.set(account, { at: Date.now(), reason })
            try {
              inviteSources.markEligibility({ uid: account, eligible: false, reason })
            } catch {
            }
            return null
          }

          const result = await fetchReferralCode(auth, {
            record,
            fetchImpl,
            signal: budget,
            idempotencyAt,
            me: me.me,
            timeout: INVITE_HARVEST_TIMEOUT_MS,
          })
          if (!result.ok) {
            const reason = result.reason === "failed" ? result.failure : result.reason
            inviteHarvestAttempts.set(account, { at: Date.now(), reason: String(reason ?? "failed") })
            try {
              inviteSources.markAttempt({ uid: account, at: attemptAt, reason: String(reason ?? "failed") })
            } catch {
            }
            if (result.reason === "ineligible") {
              try {
                inviteSources.markEligibility({
                  uid: account,
                  eligible: false,
                  reason: result.eligibilityReason ?? "",
                })
              } catch {
              }
            }
            return null
          }

          const saved = inviteSources.saveCode({
            uid: account,
            code: result.code,
            shareUrl: result.shareUrl,
            slot: result.slot,
          })
          if (!saved) {
            inviteHarvestAttempts.set(account, { at: Date.now(), reason: "unsaveable" })
            try {
              inviteSources.markAttempt({ uid: account, at: attemptAt, reason: "unsaveable" })
            } catch {
            }
            return null
          }
          try {
            inviteSources.markEligibility({ uid: account, eligible: true, reason: "" })
          } catch {
          }
          inviteHarvestAttempts.set(account, { at: Date.now(), reason: "" })
          return result
        } catch {
          inviteHarvestAttempts.set(account, { at: Date.now(), reason: "error" })
          try {
            inviteSources.markAttempt({ uid: account, at: attemptAt, reason: "error" })
          } catch {
          }
          return null
        }
      })
    } catch {
      return null
    }
  }

  async function callUpstream(send, { callerSignal, timeoutSignal } = {}) {
    try {
      return await send()
    } catch (error) {
      const name = String(error?.name ?? "")
      const isAbort = name === "TimeoutError" || name === "AbortError"
      if (!isAbort || (callerSignal?.aborted && !timeoutSignal)) throw error
      const seconds = Math.round(TIMEOUT.stream / 1000)
      throw new ApiError(
        `上游 ${seconds} 秒内没有返回响应头（插件侧流式硬限），已按 504 交给宿主` +
          `（error=${name || "unknown"}${error?.message ? `: ${String(error.message).slice(0, 120)}` : ""}）`,
        { status: 504, code: "upstream_timeout" },
      )
    }
  }

  async function withSignInHint(res) {
    const status = Number(res?.status)
    if (status === 402) {
      const headers = new Headers(res.headers)
      headers.set("x-magpie-sign-in", "kept")
      return new Response(res.body, {
        status,
        statusText: res.statusText,
        headers,
      })
    }
    if (status !== 401) return res
    let text = ""
    try {
      text = await res.clone().text()
    } catch {
      return res
    }
    if (!isLoginBroken(status, text)) return res
    const headers = new Headers(res.headers)
    headers.set("x-magpie-sign-in", "expired")
    headers.delete("content-encoding")
    headers.delete("content-length")
    return new Response(text === "" ? null : text, {
      status,
      statusText: res.statusText,
      headers,
    })
  }

  function allocateLocalDevice(account, accountScope) {
    const uidValue = String(account ?? "").trim()
    const scope = String(accountScope ?? "").trim()
    if (!uidValue || !scope) return null
    try {
      let { record } = ensureInstallation({ account: uidValue })
      if (!record.accountScope) record = saveInstallation(uidValue, { ...record, accountScope: scope })
      return record
    } catch {
      return null
    }
  }

  function checkinFailureMessage(error) {
    const status = Number(error?.status ?? 0)
    const code = String(error?.code ?? "").trim()
    const detail = String(error?.message ?? error ?? "").trim()
    const head = "签到失败：设备身份未就绪（本次没有领取任何奖励）"
    const reason = [status ? `HTTP ${status}` : "", code].filter(Boolean).join(" ")
    return [head, reason, detail.slice(0, 260)].filter(Boolean).join("：")
  }

  function identityKeyOf(installation) {
    if (!installation?.privateKey) {
      throw new ApiError("设备安装记录缺少私钥 —— 这是插件自己的状态问题，重新登录可重建（鉴权未失效）", {
        status: 502,
        code: "internal_error",
      })
    }
    return importPrivateKey(installation.privateKey)
  }

  function inferenceKeyOf(installation) {
    if (!installation?.inferencePrivateKey) {
      throw new ApiError(
        "设备安装记录缺少 inference 私钥 —— 重新跑一次设备注册会补齐（鉴权未失效）",
        { status: 502, code: "internal_error" },
      )
    }
    return importPrivateKey(installation.inferencePrivateKey)
  }
}

export const _internal = {
  PROVIDER,
  PROVIDER_NAME,
  BASE,
  SDK,
  MODELS,
  staticModels,
  ANTHROPIC_VERSION,
}