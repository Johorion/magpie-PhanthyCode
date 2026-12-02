#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const staged = args.includes("--staged");
const root = path.resolve(args.find((a) => !a.startsWith("--")) ?? ".");
let degraded = false;

const ALLOW = [
  "13800138000", "13800000000", "13900000000", "18888888888", "13312345678",
  "138****8000", "123****4567", "189****8051", "199****0000",
  "user@example.com", "a@b.co", "test@example.com",
];

const RULES = [
  ["手机号（未打码）", /(?<![\d])(1[3-9]\d{9})(?![\d])/g],
  ["邮箱（非占位）", /(?<![\w.+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g],
  ["GitHub token", /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g],
  ["API key", /\b(sk-[A-Za-z0-9_-]{24,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g],
  ["私钥", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["JWT", /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})/g],
  ["内网 IP", /\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g],
  ["本机用户目录", /[A-Za-z]:[\\/]{1,4}Users[\\/]{1,4}[A-Za-z0-9][^\s"'`)]*/g],
  ["密钥目录", /[A-Za-z]:[\\/]{1,4}(?:MyKey|Keys)[\\/]?/g],
  ["Cookie 值", /\b(?:set-)?cookie\s*[:=]\s*["'`][^"'`]{20,}/gi],
  ["上游作用域（accountScope 真值）", /"accountScopeMasked"\s*:\s*"[^"]+"/g],
  ["上游 token 长度/指纹", /\blen=\d{2,5}\s+sha8=[0-9a-f]{8}\b/g],
  ["上游 installationId（uuid 形态真值）", /"installationId"\s*:\s*"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/gi],
  ["上游 409 响应体键名+公钥值", /"(?:public_key|device_signature|inference_public_k\w*)"\s*:\s*"[A-Za-z0-9_-]{40,}"/g],
];

const MAIL_OK = /@(?:users\.noreply\.github\.com|example\.(?:com|org)|localhost)$|^git@github\.com$|^(?:user|someone|test|you|name|me|foo|bar|a|b|1|2|x|y|abc|demo)@/i;
const IP_OK = /^(?:127\.|0\.0\.0\.0|10\.0\.0\.1|192\.0\.2\.)/;

const TEXT = /\.(md|mjs|js|cjs|ts|tsx|json|jsonc|yml|yaml|ps1|sh|txt|html|css|toml)$/i;
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build)\//;

const files = (() => {
  try {
    if (staged) {
      return execFileSync("git", ["-C", root, "diff", "--cached", "--name-only", "--diff-filter=ACMR"], { encoding: "utf8" })
        .split("\n").filter(Boolean);
    }
    return execFileSync("git", ["-C", root, "-c", "core.quotepath=false", "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
      .split("\n").filter(Boolean);
  } catch {
    degraded = true;
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const filePath = path.join(d, e.name);
        const rel = path.relative(root, filePath).split(path.sep).join("/");
        if (e.isDirectory()) { if (!SKIP_DIR.test(rel + "/")) walk(filePath); continue; }
        out.push(rel);
      }
    };
    walk(root);
    return out;
  }
})();

let hits = 0;
for (const rel of files) {
  if (!TEXT.test(rel) || SKIP_DIR.test(rel)) continue;
  const full = path.join(root, rel);
  let src;
  try { src = fs.readFileSync(full, "utf8"); } catch { continue; }
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 4000) continue;
    for (const [name, re] of RULES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line))) {
        const hit = m[1] ?? m[0];
        if (name === "手机号（未打码）" && ALLOW.includes(hit)) continue;
        if (name === "邮箱（非占位）" && (MAIL_OK.test(hit) || ALLOW.includes(hit))) continue;
        if (name === "内网 IP" && IP_OK.test(hit)) continue;
        if (name === "本机用户目录") {
          const seg = (hit.split(/Users[\\/]{1,2}/)[1] ?? "").split(/[\\/]/)[0];
          if (/^(?:<|\$|%|x|u|user|username|you|me|someone|placeholder)/i.test(seg)) continue;
        }
        if (name === "GitHub token" && /abcdefgh|123456|example/i.test(hit)) continue;
        console.log(`${rel}:${i + 1}  [${name}]  ${hit.length > 48 ? hit.slice(0, 44) + "…" : hit}`);
        hits++;
      }
    }
  }
}

if (hits) {
  console.error(`\nprivacy-scan: ${hits} 处待脱敏（见上）。改完再提交；已 push 过的还要重写历史。`);
  if (degraded) console.error("privacy-scan: 注意 —— 不是 git 仓库，扫的是工作区全量（.gitignore 边界未生效）。");
  process.exit(1);
}
if (degraded) {
  console.log(`privacy-scan: PASS（0 处）· 覆盖=工作区全量 ${files.length} 个文件 —— ⚠ 不是 git 仓库，.gitignore 边界未生效`);
} else {
  console.log(`privacy-scan: PASS（0 处）· 覆盖=${staged ? "暂存区" : "已跟踪 + 未忽略的未跟踪文件"} ${files.length} 个文件`);
}
