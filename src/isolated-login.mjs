import { spawn as nodeSpawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir as osTmpdir } from "node:os"
import { join } from "node:path"

import { findBrowser } from "./browser-login.mjs"
import { prepareBrowserPage } from "./browser-runtime.mjs"

const TEMP_PREFIX = "phanthy-isolated-login-"
const STARTUP_TIMEOUT_MS = 20_000
const CLOSE_TIMEOUT_MS = 3_000
const PORT_POLL_MS = 120
const CHILD_EXIT_GRACE_MS = 1_500

const REQUIRED_FLAGS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
  "--exclude-switches=enable-automation",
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
  return [`--user-data-dir=${userDataDir}`, "--remote-debugging-port=0", ...REQUIRED_FLAGS, url]
}

function readDebugPort(portFile, readFile) {
  try {
    const [portLine = "", socketLine = ""] = String(readFile(portFile, "utf8")).split(/\r?\n/)
    const port = Number(portLine)
    return Number.isInteger(port) && port > 0 && socketLine.trim() ? port : 0
  } catch {
    return 0
  }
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
    childExitGraceMs = CHILD_EXIT_GRACE_MS,
    readFile = readFileSync,
    preparePage = prepareBrowserPage,
    signal,
  } = options

  const state = {
    ok: false,
    error: null,
    browser: givenBrowser ?? null,
    userDataDir: null,
    args: [],
    child: null,
    childExited: false,
    closed: false,
    port: 0,
    stealthPage: null,
  }
  const closeResult = { killed: false, removedDir: false }
  let dirRemoved = false
  let dirKept = false
  let startSettled = false
  let pollTimer = null
  let pollResolve = null
  let resolveStart = () => {}
  let resolveExit = () => {}
  const startPromise = new Promise((resolve) => {
    resolveStart = resolve
  })
  const exitPromise = new Promise((resolve) => {
    resolveExit = resolve
  })

  function cancelPoll() {
    if (pollTimer !== null) {
      stopTimer(pollTimer)
      pollTimer = null
    }
    const release = pollResolve
    pollResolve = null
    release?.()
  }

  function settleStart(result) {
    if (startSettled) return
    startSettled = true
    cancelPoll()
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

  function pollSleep(ms) {
    return new Promise((resolve) => {
      pollResolve = resolve
      pollTimer = startTimer(() => {
        pollTimer = null
        pollResolve = null
        resolve()
      }, ms)
    })
  }

  function onExit() {
    if (state.childExited) return
    state.childExited = true
    resolveExit()
  }

  function fail(message) {
    if (startSettled) return
    state.ok = false
    state.error = message
    try {
      state.child?.kill?.()
    } catch {}
    removeTempDir()
    settleStart({ ok: false, error: message })
  }

  function onError(error) {
    if (startSettled) {
      void close()
      return
    }
    fail(`启动浏览器失败：${errorText(error)}`)
  }

  function onAbort() {
    if (startSettled) {
      void close()
      return
    }
    fail("登录启动已取消")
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

  async function waitForDebugPort() {
    const portFile = join(String(state.userDataDir ?? ""), "DevToolsActivePort")
    const deadline = Date.now() + startupTimeoutMs
    let childExitAt = 0
    while (!startSettled && Date.now() < deadline) {
      const remaining = deadline - Date.now()
      await pollSleep(Math.min(PORT_POLL_MS, Math.max(1, remaining)))
      if (startSettled) return
      if (signal?.aborted) {
        fail("登录启动已取消")
        return
      }
      const port = readDebugPort(portFile, readFile)
      if (port > 0) {
        state.port = port
        state.ok = true
        settleStart({ ok: true })
        return
      }
      if (state.childExited) {
        if (childExitAt === 0) childExitAt = Date.now()
        if (Date.now() - childExitAt >= childExitGraceMs) {
          fail("浏览器进程已退出，但没有打开调试端口")
          return
        }
      }
    }
    if (!startSettled) fail(`浏览器启动超时（${startupTimeoutMs}ms）：没有打开调试端口`)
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
    try { state.stealthPage?.close() } catch {}
    if (typeof signal?.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort)
    }
    if (!startSettled) settleStart({ ok: false, error: state.error ?? "登录启动已取消" })

    const child = state.child
    if (state.ok && child && !state.childExited && child.exitCode === null && typeof child.kill === "function") {
      try {
        child.kill()
        closeResult.killed = true
        await waitExit(closeTimeoutMs)
        if (!state.childExited && child.exitCode === null) {
          try {
            child.kill("SIGKILL")
          } catch {}
        }
      } catch {}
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
      return state.childExited
    },
    get closed() {
      return state.closed
    },
    close,
  }
  handle.cleanup = close

  function handleAfterFailure(message) {
    state.ok = false
    state.error = message
    return handle
  }

  if (typeof url !== "string" || url.trim() === "") {
    return handleAfterFailure("缺少授权 URL（url 必填）")
  }

  const browser = givenBrowser ?? discoverBrowser()
  state.browser = browser ?? null
  if (!browser || typeof browser.path !== "string" || browser.path === "") {
    return handleAfterFailure("没有找到可用的 Chromium 浏览器：请先装 Chrome / Edge / Chromium 之一")
  }

  let userDataDir
  try {
    userDataDir = mkdtempImpl(join(tmpdir, TEMP_PREFIX))
  } catch (error) {
    return handleAfterFailure(`临时 profile 目录创建失败：${errorText(error)}`)
  }
  state.userDataDir = userDataDir

  if (isDailyProfilePath(userDataDir, env)) {
    dirKept = true
    return handleAfterFailure(`拒绝把日常浏览器 profile 当临时目录使用：${userDataDir}`)
  }

  let args
  try {
    args = buildIsolatedArgs({ userDataDir, url })
  } catch (error) {
    removeTempDir()
    return handleAfterFailure(errorText(error))
  }
  state.args = args

  let child
  try {
    child = spawnImpl(browser.path, args, { stdio: "ignore", windowsHide: false })
  } catch (error) {
    removeTempDir()
    return handleAfterFailure(`启动浏览器失败：${errorText(error)}`)
  }
  if (!child || typeof child.once !== "function" || typeof child.on !== "function") {
    removeTempDir()
    return handleAfterFailure("启动浏览器失败：没有拿到子进程句柄")
  }
  state.child = child

  child.once("error", onError)
  child.on("exit", onExit)

  if (signal) {
    if (signal.aborted) {
      onAbort()
    } else if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true })
    }
  }

  void waitForDebugPort()

  const started = await startPromise
  if (!started.ok) {
    removeTempDir()
    if (typeof signal?.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort)
    }
    if (!state.error) state.error = started.error ?? "启动浏览器失败"
    return handle
  }

  const stealthPage = await preparePage({
    port: state.port,
    url,
    timeoutMs: Math.min(15_000, Math.max(250, startupTimeoutMs)),
    signal,
  }).catch(() => null)
  if (state.closed) {
    try { stealthPage?.close() } catch {}
  } else {
    state.stealthPage = stealthPage
  }

  return handle
}

export const _internal = {
  TEMP_PREFIX,
  REQUIRED_FLAGS,
  STARTUP_TIMEOUT_MS,
  CLOSE_TIMEOUT_MS,
  PORT_POLL_MS,
  CHILD_EXIT_GRACE_MS,
  DAILY_PROFILE_PATTERNS,
  activeTimers: () => liveTimers.size,
  isDailyProfilePath,
  buildIsolatedArgs,
}
