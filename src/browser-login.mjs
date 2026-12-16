import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { findChromiumBrowser } from "./browser-runtime.mjs"

const WIN_EXES = [
  "chrome.exe",
  "360ChromeX.exe",
  "360chrome.exe",
  "360se.exe",
  "QQBrowser.exe",
  "Brave.exe",
  "vivaldi.exe",
  "opera.exe",
  "SogouExplorer.exe",
  "2345Explorer.exe",
  "liebao.exe",
  "Maxthon.exe",
  "UCBrowser.exe",
  "Quark.exe",
  "msedge.exe",
  "browser.exe",
  "whale.exe",
  "Arc.exe",
]

export function registryAppPath(exe, { platform = process.platform, exec = execFileSync, exists = existsSync } = {}) {
  if (platform !== "win32") return ""
  for (const root of ["HKCU", "HKLM"]) {
    for (const tail of [
      `SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
      `SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
    ]) {
      try {
        const out = exec("reg", ["query", `${root}\\${tail}`, "/ve"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        })
        const line = out.split("\n").find((l) => /REG_SZ/i.test(l))
        const path = line?.split("REG_SZ")[1]?.trim()
        if (path && exists(path)) return path
      } catch {}
    }
  }
  return ""
}

export function browserCandidates({ platform = process.platform, env = process.env, lookup = registryAppPath } = {}) {
  const h = env.HOME || env.USERPROFILE || ""
  const local = env.LOCALAPPDATA || ""
  const roaming = env.APPDATA || ""
  const pf = env.PROGRAMFILES || ""
  const pf86 = env["PROGRAMFILES(X86)"] || env["ProgramFiles(x86)"] || ""
  const add = (list, name, path) => {
    if (path) list.push({ name, path })
  }

  if (platform === "win32") {
    const list = []
    for (const exe of WIN_EXES) {
      const fromRegistry = lookup(exe)
      if (fromRegistry) add(list, exe.replace(/\.exe$/i, ""), fromRegistry)
    }
    add(list, "Chrome", join(pf, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chrome", join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chrome", join(local, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chrome Canary", join(local, "Google", "Chrome SxS", "Application", "chrome.exe"))
    add(list, "Chromium", join(local, "Chromium", "Application", "chrome.exe"))
    add(list, "Chromium", join(pf, "Chromium", "Application", "chrome.exe"))
    add(list, "Chromium", join(pf86, "Chromium", "Application", "chrome.exe"))
    add(list, "360极速浏览器X", join(local, "360ChromeX", "Chrome", "Application", "360ChromeX.exe"))
    add(list, "360浏览器", join(local, "360Chrome", "Chrome", "Application", "360chrome.exe"))
    add(list, "360安全浏览器", join(roaming, "secoresdk", "360se6", "Application", "360se.exe"))
    add(list, "QQ浏览器", join(local, "Tencent", "QQBrowser", "Application", "QQBrowser.exe"))
    add(list, "Brave", join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
    add(list, "Brave", join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
    add(list, "Vivaldi", join(local, "Vivaldi", "Application", "vivaldi.exe"))
    add(list, "Opera", join(local, "Programs", "Opera", "opera.exe"))
    add(list, "Opera", join(roaming, "Opera Software", "Opera Stable", "opera.exe"))
    add(list, "搜狗浏览器", join(local, "SogouExplorer", "SogouExplorer.exe"))
    add(list, "2345浏览器", join(local, "2345Explorer", "2345Explorer.exe"))
    add(list, "猎豹浏览器", join(local, "liebao", "liebao.exe"))
    add(list, "Maxthon", join(roaming, "Maxthon3", "Bin", "Maxthon.exe"))
    add(list, "UC浏览器", join(local, "UCBrowser", "Application", "UCBrowser.exe"))
    add(list, "夸克浏览器", join(local, "Quark", "Quark.exe"))
    add(list, "Yandex", join(local, "Yandex", "YandexBrowser", "Application", "browser.exe"))
    add(list, "Whale", join(local, "Naver", "Naver Whale", "Application", "whale.exe"))
    add(list, "Arc", join(local, "Arc", "Arc.exe"))
    add(list, "Edge", join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
    add(list, "Edge", join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
    add(list, "Edge", join(local, "Microsoft", "Edge", "Application", "msedge.exe"))
    return dedupe(list)
  }

  if (platform === "darwin") {
    const bundles = [
      ["Chrome", "Google Chrome"],
      ["Chrome Canary", "Google Chrome Canary"],
      ["Chromium", "Chromium"],
      ["Brave", "Brave Browser"],
      ["Vivaldi", "Vivaldi"],
      ["Opera", "Opera"],
      ["Edge", "Microsoft Edge"],
      ["Yandex", "Yandex"],
      ["Whale", "Whale"],
      ["Arc", "Arc"],
    ]
    return bundles.flatMap(([name, bundle]) => [
      { name, path: `/Applications/${bundle}.app/Contents/MacOS/${bundle}` },
      { name, path: join(h, "Applications", `${bundle}.app`, "Contents", "MacOS", bundle) },
    ])
  }

  const fixedCandidates = [
    ["Chrome", "/usr/bin/google-chrome-stable"],
    ["Chrome", "/usr/bin/google-chrome"],
    ["Chrome", "/usr/bin/google-chrome-beta"],
    ["Chrome", "/opt/google/chrome/chrome"],
    ["Chromium", "/usr/bin/chromium"],
    ["Chromium", "/usr/bin/chromium-browser"],
    ["Chromium", "/snap/bin/chromium"],
    ["Brave", "/usr/bin/brave-browser"],
    ["Brave", "/usr/bin/brave"],
    ["Vivaldi", "/usr/bin/vivaldi"],
    ["Vivaldi", "/usr/bin/vivaldi-stable"],
    ["Opera", "/usr/bin/opera"],
    ["Edge", "/usr/bin/microsoft-edge"],
    ["Edge", "/usr/bin/microsoft-edge-stable"],
    ["Yandex", "/usr/bin/yandex-browser"],
    ["Chrome", join(h, ".local/share/flatpak/exports/bin/com.google.Chrome")],
    ["Chromium", join(h, ".local/share/flatpak/exports/bin/org.chromium.Chromium")],
    ["Brave", join(h, ".local/share/flatpak/exports/bin/com.brave.Browser")],
    ["Vivaldi", join(h, ".local/share/flatpak/exports/bin/com.vivaldi.Vivaldi")],
    ["Opera", join(h, ".local/share/flatpak/exports/bin/com.opera.Opera")],
    ["Edge", join(h, ".local/share/flatpak/exports/bin/com.microsoft.Edge")],
  ].map(([name, path]) => ({ name, path }))
  const pathNames = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "brave-browser", "vivaldi", "opera", "microsoft-edge", "yandex-browser"]
  const pathCandidates = []
  for (const directory of String(env.PATH || "").split(":")) {
    if (!directory) continue
    for (const name of pathNames) pathCandidates.push({ name, path: join(directory, name) })
  }
  return dedupe([...fixedCandidates, ...pathCandidates])
}

function dedupe(list) {
  const seen = new Set()
  return list.filter((x) => {
    const key = x.path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function discoverBrowser({ platform = process.platform, env = process.env, exists = existsSync, lookup = registryAppPath } = {}) {
  const fromStaticPaths = browserCandidates({ platform, env, lookup: () => "" }).find((b) => exists(b.path))
  if (fromStaticPaths) return fromStaticPaths
  return browserCandidates({ platform, env, lookup }).find((b) => exists(b.path)) ?? null
}

function browserFromExecutablePath(executablePath) {
  const base = String(executablePath).split(/[\\/]/).pop() || executablePath
  return { name: base.replace(/\.exe$/i, ""), path: executablePath }
}

let defaultBrowserCache = null
let defaultBrowserCached = false

export function resetBrowserCache() {
  defaultBrowserCache = null
  defaultBrowserCached = false
}

export function findBrowser(options) {
  if (options !== undefined) return discoverBrowser(options)
  if (defaultBrowserCached) return defaultBrowserCache
  const nativeExecutable = findChromiumBrowser()
  const found = nativeExecutable
    ? browserFromExecutablePath(nativeExecutable)
    : discoverBrowser({
        platform: process.platform,
        env: process.env,
        exists: existsSync,
        lookup: registryAppPath,
      })
  if (found) {
    defaultBrowserCache = found
    defaultBrowserCached = true
  }
  return found
}

export const _internal = {
  WIN_EXES,
  hasDefaultBrowserCache: () => defaultBrowserCached,
}
