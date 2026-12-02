import { spawn as nodeSpawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir as osTmpdir } from "node:os"
import { join } from "node:path"

import { findBrowser } from "./browser-login.mjs"

const TEMP_PREFIX = "phanthy-isolated-login-"
const STARTUP_TIMEOUT_MS = 5_000
const CLOSE_TIMEOUT_MS = 3_000
const PROFILE_READY_MS = 3_000
const PROFILE_POLL_MS = 50

const REQUIRED_FLAGS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
]

const DAILY_PROFILE_PATTERNS = [
  /[\\/]google[\\/]chrome[\\/]user data(?:[\\/]|$)/i,
  /[\\/]microsoft[\\/]edge[\\/]user data(?:[\\/]|$)/i,
  /[\\/]bravesoftware[\\/][^\\/]+[\\/]user data(?:[\\/]|$)/i,
  /[\\/]chromium[\\/]user data(?:[\\/]|$)/i,
  /[\\/]vivaldi[\\/](?:user data|default)(?:[\\/]|$)/i,
  /[\\/]360chrome[^\\/]*[\\/]user data(?:[\\/]|$)/i,
  /[\\/]tencent[\\/]qqbrowser[\\/]user data(?:[\\/]|$)/i,
  /[\\/]user data[\\/](?:default|profile \d+)(?:[\\/]|$)/i,
  /[\\/]\.config[\\/](?:google-chrome|chromium|brave-browser|microsoft-edge|vivaldi)(?:[\\/]|$)/i,
  /[\\/]library[\\/]application support[\\/](?:google[\\/]chrome|chromium|brave browser|microsoft edge|vivaldi)(?:[\\/]|$)/i,
]

const liveTimers = new Set()

function startTimer(fn, ms, { ref = true } = {}) {
  const id = setTimeout(() => {
    liveTimers.delete(id)
    fn()
  }, ms)
  if (ref) id.ref?.()
  else id.unref?.()
  liveTimers.add(id)
  return id
}

function stopTimer(id) {
  if (id === null || id === undefined) return
  clearTimeout(id)
  liveTimers.delete(id)
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function isDailyProfilePath(dir, env = process.env) {
  if (typeof dir !== "string") return false
  const value = dir.replace(/[\\/]+$/, "")
  if (value === "") return false
  for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
    const home = env?.[key]
    if (typeof home === "string" && home !== "" && value.toLowerCase() === home.replace(/[\\/]+$/, "").toLowerCase()) {
      return true
    }
  }
  return DAILY_PROFILE_PATTERNS.some((re) => re.test(value))
}

export function buildIsolatedArgs({ userDataDir, url } = {}) {
  if (typeof userDataDir !== "string" || userDataDir === "") {
    throw new TypeError("buildIsolatedArgs: 需要 userDataDir")
  }
  if (typeof url !== "string" || url.trim() === "") {
    throw new TypeError("buildIsolatedArgs: 需要 url")
  }
  return [`--user-data-dir=${userDataDir}`, ...REQUIRED_FLAGS, url]
}

export async function launchIsolatedLogin(options = {}) {
  const {
    url,
    browser: givenBrowser = null,
    findBrowser: discoverBrowser = findBrowser,
    spawn: spawnImpl = nodeSpawn,
    mkdtemp: mkdtempImpl = mkdtempSync,
    removeDir = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    tmpdir = osTmpdir(),
    env = process.env,
    startupTimeoutMs = STARTUP_TIMEOUT_MS,
    closeTimeoutMs = CLOSE_TIMEOUT_MS,
    verifyProfile = true,
    exists = existsSync,
    profileReadyMs = PROFILE_READY_MS,
    signal,
  } = options

  const state = {
    ok: false,
    error: null,
    browser: givenBrowser ?? null,
    userDataDir: null,
    args: [],
    child: null,
    exited: false,
    closed: false,
  }
  const closeResult = { killed: false, removedDir: false }
  let dirRemoved = false
  let dirKept = false
  let startupTimer = null
  let startSettled = false
  let resolveStart = () => {}
  let resolveExit = () => {}
  const startPromise = new Promise((resolve) => {
    resolveStart = resolve
  })
  const exitPromise = new Promise((resolve) => {
    resolveExit = resolve
  })

  function settleStart(result) {
    if (startSettled) return
    startSettled = true
    stopTimer(startupTimer)
    startupTimer = null
    resolveStart(result)
  }

  function removeTempDir() {
    if (dirRemoved || dirKept) return dirRemoved
    if (typeof state.userDataDir !== "string" || state.userDataDir === "") return false
    try {
      removeDir(state.userDataDir)
    } catch {
      return false
    }
    dirRemoved = true
    return true
  }

  function onExit() {
    if (state.exited) return
    state.exited = true
    resolveExit()
    removeTempDir()
  }

  function onError(error) {
    const message = `启动浏览器失败：${errorText(error)}`
    state.error = message
    if (!startSettled) {
      try {
        state.child?.kill?.()
      } catch {}
      removeTempDir()
      settleStart({ ok: false, error: message })
      return
    }
    void close()
  }

  function onSpawn() {
    if (startSettled) return
    state.ok = true
    settleStart({ ok: true })
  }

  function onAbort() {
    const message = "登录启动已取消"
    if (!startSettled) {
      state.error = message
      try {
        state.child?.kill?.()
      } catch {}
      removeTempDir()
      settleStart({ ok: false, error: message })
      return
    }
    void close()
  }

  async function waitExit(ms) {
    let timer = null
    const clock = new Promise((resolve) => {
      timer = startTimer(resolve, ms)
    })
    try {
      await Promise.race([exitPromise, clock])
    } finally {
      stopTimer(timer)
    }
  }

  async function sleep(ms) {
    await new Promise((resolve) => {
      startTimer(resolve, ms)
    })
  }

  async function waitForProfile() {
    if (!verifyProfile) return true
    const marker = join(String(state.userDataDir ?? ""), "Local State")
    const deadline = Date.now() + profileReadyMs
    for (;;) {
      try {
        if (exists(marker)) return true
      } catch {}
      if (state.exited) return false
      const left = deadline - Date.now()
      if (left <= 0) return false
      await sleep(Math.min(PROFILE_POLL_MS, left))
    }
  }

  async function close() {
    if (state.closed) {
      if (!dirRemoved && !dirKept) {
        removeTempDir()
        closeResult.removedDir = dirRemoved
      }
      return closeResult
    }
    state.closed = true
    stopTimer(startupTimer)
    startupTimer = null
    if (typeof signal?.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort)
    }
    if (!startSettled) settleStart({ ok: false, error: state.error ?? "登录启动已取消" })

    const child = state.child
    if (state.ok && child && !state.exited && child.exitCode === null && typeof child.kill === "function") {
      try {
        child.kill()
        closeResult.killed = true
        await waitExit(closeTimeoutMs)
        if (!state.exited && child.exitCode === null) {
          try {
            child.kill("SIGKILL")
          } catch {}
        }
      } catch {
      }
    }
    removeTempDir()
    if (!dirRemoved) removeTempDir()
    try {
      child?.removeListener?.("exit", onExit)
    } catch {}
    closeResult.removedDir = dirRemoved
    return closeResult
  }

  const handle = {
    get ok() {
      return state.ok
    },
    get error() {
      return state.error
    },
    get browser() {
      return state.browser
    },
    get userDataDir() {
      return state.userDataDir
    },
    get args() {
      return state.args
    },
    get child() {
      return state.child
    },
    get pid() {
      return state.child?.pid ?? null
    },
    get exited() {
      return state.exited
    },
    get closed() {
      return state.closed
    },
    close,
  }
  handle.cleanup = close

  function fail(message) {
    state.ok = false
    state.error = message
    return handle
  }

  if (typeof url !== "string" || url.trim() === "") {
    return fail("缺少授权 URL（url 必填）")
  }

  const browser = givenBrowser ?? discoverBrowser()
  state.browser = browser ?? null
  if (!browser || typeof browser.path !== "string" || browser.path === "") {
    return fail("没有找到可用的 Chromium 浏览器：请先装 Chrome / Edge / Chromium 之一")
  }

  let userDataDir
  try {
    userDataDir = mkdtempImpl(join(tmpdir, TEMP_PREFIX))
  } catch (error) {
    return fail(`临时 profile 目录创建失败：${errorText(error)}`)
  }
  state.userDataDir = userDataDir

  if (isDailyProfilePath(userDataDir, env)) {
    dirKept = true
    return fail(`拒绝把日常浏览器 profile 当临时目录使用：${userDataDir}`)
  }

  let args
  try {
    args = buildIsolatedArgs({ userDataDir, url })
  } catch (error) {
    removeTempDir()
    return fail(errorText(error))
  }
  state.args = args

  let child
  try {
    child = spawnImpl(browser.path, args, { stdio: "ignore", windowsHide: false })
  } catch (error) {
    removeTempDir()
    return fail(`启动浏览器失败：${errorText(error)}`)
  }
  if (!child || typeof child.once !== "function" || typeof child.on !== "function") {
    removeTempDir()
    return fail("启动浏览器失败：没有拿到子进程句柄")
  }
  state.child = child

  child.once("spawn", onSpawn)
  child.once("error", onError)
  child.on("exit", onExit)

  startupTimer = startTimer(() => {
    startupTimer = null
    const message = `浏览器启动超时（${startupTimeoutMs}ms）`
    state.error = message
    try {
      child.kill()
    } catch {}
    removeTempDir()
    settleStart({ ok: false, error: message })
  }, startupTimeoutMs)

  if (signal) {
    if (signal.aborted) onAbort()
    else if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true })
    }
  }

  const started = await startPromise
  if (!started.ok) {
    removeTempDir()
    if (typeof signal?.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort)
    }
    if (!state.error) state.error = started.error ?? "启动浏览器失败"
    return handle
  }

  if (!(await waitForProfile())) {
    const message = "浏览器没有使用本次的临时 profile（很可能把参数转交给了已运行的实例）"
    state.ok = false
    state.error = message
    try {
      child.kill()
    } catch {}
    removeTempDir()
    if (typeof signal?.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort)
    }
    return handle
  }
  return handle
}

export const _internal = {
  TEMP_PREFIX,
  REQUIRED_FLAGS,
  STARTUP_TIMEOUT_MS,
  CLOSE_TIMEOUT_MS,
  PROFILE_READY_MS,
  PROFILE_POLL_MS,
  DAILY_PROFILE_PATTERNS,
  activeTimers: () => liveTimers.size,
  isDailyProfilePath,
  buildIsolatedArgs,
}
