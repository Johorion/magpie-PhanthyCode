# PROTOCOL-INFERENCE.md —— 推理面请求的完整规格（从安装包实证）

> 来源：`claude-sidecar.exe`（Bun 单文件，内嵌完整 JS 源码）与 `PhanthyWork.exe`（Tauri Rust）。
> 取证方式：字符串定位 + 上下文反编译（`scripts/dump-sidecar-ctx.mjs`），**未运行任何 exe**。
> 对应实现：`fetch` 桥 `bd3`、证明头 `rw8`、令牌校验 `lw8`。
> 首次写成：2026-11-09。**2026-11-12 按桌面端 2.51.0 复核：canonical 仍是 12 段，
> 新增 `x-app` / `x-phanthy-client-source` / `x-phanthy-client-version` /
> `x-phanthy-cli-device` 四个头（见 §二之二）。** 凡本文件与代码冲突，以本文件列出的
> 二进制证据为准，并同步修代码。

---

## 一、推理端点只有三个

```js
Pd3 = new Set(["/v1/messages", "/v1/responses", "/v1/chat/completions"])
```

| 路径 | 协议 | 用途 |
|---|---|---|
| `/v1/messages` | Anthropic Messages | 主聊天通道 |
| `/v1/responses` | OpenAI Responses | 兼容通道 |
| `/v1/chat/completions` | OpenAI Chat Completions | 兼容通道 |

入口条件（`bd3`，不满足直接 404，**不是** 401）：

```js
method === "POST"
&& Pd3.has(pathname)
&& (search === "" || (pathname === "/v1/messages" && search === "?beta=true"))
```

`Authorization` 必须是 `Bearer <非空>`（`/^Bearer .+$/i`），否则 **401**。

请求体上限 `Gd3 = 16777216`（16 MiB），超了 **413**。

---

## 二、请求头：转发前做的三件事

客户端发到本地桥的头，转发到云端前按顺序处理：

```js
// ① x-phanthy-session 展开成三件套
if (headers.has("x-phanthy-session")) {
  headers.set("x-claude-code-session-id", x-phanthy-session)
  headers.delete("x-phanthy-expert-id")
  headers.delete("x-phanthy-skill-names")
  const meta = L$7.get(x-phanthy-session)      // 会话元数据表
  if (meta?.expertId)        headers.set("x-phanthy-expert-id", meta.expertId)
  if (meta?.skillNames?.length) headers.set("x-phanthy-skill-names", meta.skillNames.join(","))
}

// ② 删掉不该透传的
for (const k of ["host","connection","content-length","transfer-encoding",
                 "x-phanthy-desktop-session","x-phanthy-proof-signature",
                 "x-phanthy-proof-nonce","x-phanthy-proof-timestamp"]) {
  headers.delete(k)
}

// ③ 重新生成四个证明头
Object.assign(headers, rw8(method, pathname, rawBody, headers))
```

**要点**：证明头由桥**重新生成**，客户端自己带的一律删掉再覆盖。

### 二之二 · 来源 / 客户端版本 / 设备指纹（2.51.0 新增）

官方桌面端 2.51.0 的 sidecar 在转发到云端时**固定带**：

```js
{
  "User-Agent": "claude-cli/2.1.92 (external, cli)",  // sidecar Anthropic client jR()
  "x-app": "cli",
  "x-phanthy-client-source": "desktop",       // Yg3(): 桌面端 = "desktop"，否则 "cli"
  "x-phanthy-client-version": "2.51.0",       // PHANTHY_CODE_CLIENT_VERSION = APP_VERSION
  "x-phanthy-cli-device": base64url(JSON.stringify({
    version: 1,
    platform: process.platform,               // "win32"
    arch: process.arch,                       // "x64"
    osRelease: os.release(),                  // "10.0.26300"
    cliVersion: "2.51.0",
    ipCandidates: [IPv4 地址…],               // 本机网卡候选
  })),
}
```

数据面 / 注册 / 换票的 UA 是另一条：`phanthy-code-cli/2.51.0`（sidecar `FtK`）。
两条不要混用；`src/http.mjs` 的 `OFFICIAL_DATA_UA` / `OFFICIAL_INFERENCE_UA` 分别对应。

服务端「用量」页的两列 **来源 / OS** 就由 `x-phanthy-client-source` 和
`x-phanthy-cli-device` 里的 `platform` / `osRelease` 推导。插件 0.2.3 之前只发
`x-phanthy-client-source: desktop`，没有设备指纹头 —— 服务端看到「来源=桌面端、
OS 为空、版本还是 2.48.0」的异常组合，风控会把账号记账（2026-11-13 账号被封的
最可能触发点）。

⚠ 设备指纹只含平台 / 架构 / 系统版本 / 本机 IPv4 候选，**不含任何对话内容**；
与官方客户端采集的字段完全一致。

---

## 三、四个证明头（`rw8`）

```js
{
  "x-phanthy-desktop-session": "<desktop_inference_token 原值>",
  "x-phanthy-proof-timestamp": String(Math.round(now - clockSkewMs)),
  "x-phanthy-proof-nonce":     base64url(24 字节随机),
  "x-phanthy-proof-signature": ed25519_sign(inference_privateKey, canonical).base64url
}
```

⚠ `x-phanthy-desktop-session` 放的是**推理令牌本身**，不是任何 sessionId。
（插件实现已按此写：`headers["x-phanthy-desktop-session"] = inferenceToken`。）

签名私钥是**推理密钥**（即 `inference_public_key` 对应的私钥），不是 identity、也不是 device。

---

## 四、canonical：12 段，LF 连接

```
desktop-inference-v2
<METHOD 大写>
<pathname>
<timestamp>
<nonce>
base64url(sha256(rawBody))
base64url(sha256(authorization 头的完整值))
base64url(sha256(desktop_inference_token))
<x-request-id 或 "">
<x-claude-code-session-id 或 "">
<x-phanthy-expert-id 或 "">
<x-phanthy-skill-names 或 "">
```

规则：
- 分隔符是 **LF（0x0A）**，不是 `:`、不是 `|`
- 第 6 段哈希的是**最终发出的 body 原始字节**（不是重新序列化的 JSON）
- 第 7 段哈希的是 `Authorization` 头的**完整值**，包含 `Bearer ` 前缀
- 后 4 段缺项写**空串**，但分隔符不能省 —— 少一段就变成另一个串
- method 在这条串里是**大写**（v1 那条保持原值）

---

## 五、body：逐字节透传

桥把 body 读成 `Buffer` 后**原样转发**，不解析、不重排、不补字段。
所以 canonical 第 6 段能对上 —— 任何"顺手 JSON.stringify 一下"都会破坏签名。

三家的 body 形状（来自桥自带的自检函数）：

```jsonc
// /v1/messages（Anthropic）
{
  "model": "<model id>",
  "max_tokens": 16,
  "stream": true,
  "system": "...",                 // 可选
  "messages": [{ "role": "user", "content": "..." }],
  "tools": [ /* Anthropic 工具 schema */ ]
}

// /v1/chat/completions（OpenAI Chat）
{ "model": "...", "max_tokens": 16, "messages": [{ "role": "user", "content": "..." }] }

// /v1/responses（OpenAI Responses）
{ "model": "...", "max_output_tokens": 16,
  "input": [{ "type": "message", "role": "user", "content": "..." }] }
```

---

## 六、令牌校验（`lw8`）

`desktop_inference_token` 是 JWT，桥在发请求前自检：

```js
payload.proof_version === 2
payload.inference_public_key === currentSessionPublicKey   // 否则 key_mismatch
typeof payload.exp === "number" && payload.exp > 0
payload.exp * 1000 > now                                    // 允许 up3 = 300000ms 时钟偏移
```

`inference_public_key` 每次 sidecar 启动重新生成（`M44 = generateKeyPairSync("ed25519")`），
所以重启后新令牌必须重新向 `activities/summary` 换一次。

---

## 七、失败处理

| 上游返回 | 桥的动作 |
|---|---|
| `401` | 刷新 OAuth token 后重试一次（20 秒窗口内，`Nd3 = 20000`） |
| `403` 且 body 里 `error.code === "request_not_authorized"` | 刷新推理令牌后重试，最多 `Ad3 = 2` 次 |
| `3xx` | 转成 502 `upstream_unavailable` |
| 网络异常 | 502 `upstream_unavailable` |

`request_not_authorized` 是「推理令牌过期/不匹配」的信号，不是登录问题 —— 见到它就换令牌重试。

---

## 八、和 `installationId` 的关系

`installationId` 只用于**注册/签名层**（`x-desktop-installation-id`），推理请求**不**带它。
推理只认推理令牌 + 推理密钥签名。

`installationId = "di_" + base64url(sha256(SPKI_DER 的裸 32 字节公钥))`，实测验证见
`scripts/probe-e2e.mjs` 与 `scripts/brute-rawkey.mjs`。

---

## 九、复现证据

### 9.1 Rust 主程序（`PhanthyWork.exe`，反汇编）—— installationId 公式

| 地址 | 结论 |
|---|---|
| `0x1400554A0` | `sha256(32 字节) → base64url` 的**唯一实现** |
| `0x1403CA1CD` | 该函数的**唯一调用点**（全二进制只有 1 处 ⇒ 没有第二条派生分支） |

调用点入参：`SPKI_DER` 指针 `+12`、长度 `32` —— 即丢掉 12 字节固定头
`302a300506032b6570032100` 后的**裸 ed25519 公钥**；返回值再拼 `di_` 前缀。
只有 `public_key`（identity）走这条；用 `device_public_key` / `inference_public_key`
派生出来的 id 服务端都不认。

### 9.2 sidecar（`claude-sidecar.exe`，Bun 单文件）—— 推理桥

关键偏移：`desktop-inference-v2` @ `0x5f46a35`；`bd3` 桥 @ `0x5f53719`；
`Pd3` 常量表 @ `0x5f53efc`。

### 9.3 device canonical 的段序（逐字节核对，别写错）

```
desktop-device-v1
<accountScope>
<installationId>
<public_key>              ← identity 公钥
<inference_public_key>    ← ⚠ 第 5 段是**推理公钥**，不是 public_key 重复
<timestamp>
<nonce>
```

`src/proof.mjs` 的 `deviceCanonical` 段序与之逐段对应；`src/production-auth.mjs`
传的是 `sessionKeyPublicKey: record.inferencePublicKey`（早期传过 `record.publicKey`，
签名必然对不上）。

### 9.4 只读工具（**不进 npm 包**）

`package.json` 的 `files` 白名单**不含 `scripts/`**，所以下面这些调试脚本不会被发布：

```bash
# 定位任意字符串的上下文（只读，不执行 exe）
node scripts/dump-sidecar-ctx.mjs "/v1/messages" 700 1200 2
node scripts/dump-sidecar-ctx.mjs "desktop-inference-v2" 200 3000 3
node scripts/dump-sidecar-ctx.mjs "rw8(" 1500 1800 4
node scripts/dump-sidecar-ctx.mjs "Pd3=" 300 900 3
node scripts/dump-bin-ctx.mjs <exe> <字符串> ...

# 中间人抓包（临时 CA + 代理；用完必须清理，见任务边界）
node scripts/mitm-capture.mjs [port] [logfile]
node scripts/dump-capture.mjs [capture.jsonl]

# 端到端验证（自建三把密钥 → 注册 → 推理；需要本机未过期的 access token）
node scripts/detect-local-login.mjs
node scripts/probe-e2e.mjs
```

### 9.5 真机验收记录（2026-11-09，真实账号）

凭据：`%USERPROFILE%\.phanthy-code\.credentials.json`，`cloud_access` 可导入
（token 值、长度、指纹一律不落文档）；设备
`installationId = di_MQzXlLs6…`（脱敏；三把公钥互异）。

| # | 问题 | 结论 | 证据 |
|---|---|---|---|
| ① | 从本机导入是否不再弹输入框 | **通过** | `auth.methods[1] = { type:"api", label:"从本机导入 PhanthyCode 登录", keyless:true }`，`"placeholder" in m === false` |
| ② | 每日签到返回什么 | **通过（但语义应是 done）** | `{ "outcome": "claimed", "message": "今日已签到" }` —— 不是 `failed`，判据满足；但服务端 200 + 文案「今日已签到」+ 本次 `credit=0`，按 HOOKS 二应为 `done`（见 §9.6 待修项） |
| ③ | 用量面板 | **通过** | `windows` = 5 条：`5 小时` / `7 天` / `套餐额度` / `积分` / `套餐`；`used` 为有限数字（0 / 0.04）；`resetsAt`、`until` 均为 ISO（`2026-12-08T12:34:16.243Z`）；`plan="体验版"` |
| ④ | 模型条数 + 真实推理 | **通过** | 目录 **13 条**（`deepseek-v4.1-flash-1017`、`glm-5.2`、`glm-5.3`、`glm-5.3-flash`、`kimi-k2.7-code`、`kimi-k3`、`Phana-5.5o`、`Phana-5.5s`、`Phano-6.1s`、`Phano-6a`、`Phanthy-fast`、`Phanthy-pro`、`Phanthy-ultra`）；`POST /v1/messages` → **HTTP 200**，`content[0].type="thinking"` 有正文，`usage.output_tokens=32`（`stop_reason=max_tokens`） |

复现命令（拿到有效 token 后）：

```bash
node scripts/detect-local-login.mjs
node scripts/probe-live.mjs all
node scripts/probe-endpoints.mjs all
```

### 9.6 待修项（真机四问暴露）

1. **签到 `claimed` / `done` 判定**：`src/activity.mjs` 的 `claim()` 只要 POST 回 200/201 就返回
   `claimed`，即使 `reconcileCheckin` 的差集是 0、上游文案是「今日已签到」。应按「本次是否真的
   新增了 `daily_login` 奖励」判 `done`（与 `dailyLoginGranted` 的口径一致），否则用户看到
   `claimed` 但积分没变。
2. **静态兜底模型 id 大小写**：静态表是 `phanthy-fast`（小写，`src/context.mjs`），真实目录是
   `Phanthy-fast`（大写）。未登录时选的模型在登录后 id 对不上，需要在静态表或目录映射里统一
   （目录侧只按上游 id 输出，见 `src/catalog.mjs` 的 `catalogEntries`）。

### 9.7 抓包现场清理（已完成）

- `scripts/mitm-capture.mjs` 的代理进程（PID 37260，`127.0.0.1:18899`）已 kill，端口已释放；
- 临时 CA 与叶子证书（`D:\AI\tmp\pw-mitm\` 下 `ca.key` / `ca.crt` / `certs\*.key|crt`）与
  `capture.jsonl` 已删除；
- 系统代理未残留：`netsh winhttp show proxy` = Direct；WinINET 的 `127.0.0.1:7890` 是用户自己的
  代理，**未改动**；`HTTP_PROXY` / `HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS` 均为空。

---

## 十、数据面端点清单

基址 `BASE = https://code.phanthy.com`。数据面统一用 OAuth access token
（`Authorization: Bearer`）与官方桌面端固定头（见 §二之二）。

| 方法 | 路径 | 签名 | 用途 |
|---|---|---|---|
| GET | `/api/phanthy_code/models` | 无 | 账号可见的模型目录 |
| GET | `/api/oauth/usage` | 无 | 额度窗口（`five_hour` / `seven_day` / `current_plan` / `extra_usage`，**没有** `plan` 节点） |
| GET | `/api/oauth/usage/summary` | 无 | 套餐名与有效期：`plan:{name,expires_at}` |
| GET | `/api/oauth/profile` | 无 | 账号档案；`account.uuid` 是 `accountScope` 的唯一来源 |
| GET | `/api/work/rewards` | 无 | 钱包与奖励流水；`?limit=` 是流水条数 |
| POST | `/api/oauth/activities/daily-login/claim` | v1 + 幂等键 | 领取每日登录奖励 |
| POST | `/api/oauth/activities/summary` | v1（**无**幂等键） | 签发 `desktop_inference_token` |
| POST | `/api/oauth/desktop-installations/register` | v1 + 幂等键 | 设备注册 |
| GET | `/api/oauth/referrals/me` | 无 | 邀请资格；**永不返回码** |
| POST | `/api/oauth/referrals/code` | v1 + 幂等键 | 取该账号自己的邀请码 |
| GET | `/r/<code>` | 匿名 | 公开分享页；HTML 里带 `referral_state` |

注册与活动接口的顺序：`profile → register → activities/summary → rewards → claim`。

`POST /api/oauth/referrals/code` 的 body 是字面量 `{}`。`GET /api/oauth/referrals/me`
只给资格（`eligible_to_invite === true` 才算合格），**没有** `code` / `invite_code` / `share_url`。

---

## 十一、三条 canonical 的完整段序

三条串都用 **LF（0x0A）** 连接。v1 与 device 的段序如下；inference 见 §四。

```
v1
<METHOD 原值>
<upstreamPath>
<timestamp>
<nonce>
b64url(sha256(最终 body 字符串))
<idempotency-key 或 "">
```

- v1 的 method **保持原值**（`POST`），只有 inference 串才转大写。
- v1 与 inference 的 body 摘要都覆盖**最终发出的字节**：先序列化、再签名、再原样发出。
- `idempotency-key` 可以为空（`activities/summary` 就是空）；register 必须非空。
- v1 头签名用 **identity 私钥**。

```
desktop-device-v1
<accountScope>
<installationId>
<public_key>
<inference_public_key>
<timestamp>
<nonce>
```

- device canonical 由 `body.device_signature` 承载，签名用 **device 私钥**。
- device 段全部必填；空串会得到 `desktop_binding_invalid`。
- `accountScope` 只进 device canonical 第 2 段，**不参与** installationId 派生。

v1 请求头集合：`x-desktop-installation-id`、`x-desktop-timestamp`、
`x-desktop-nonce`、`x-desktop-signature`、`idempotency-key`（为空时不发）。

---

## 十二、设备注册

端点 `POST /api/oauth/desktop-installations/register`。body 字段顺序按官方客户端：

```json
{
  "public_key": "<identity SPKI/base64url>",
  "edition": "phanthy_work",
  "platform": "windows|macos|linux",
  "version": "2.51.0",
  "device_public_key": "<device SPKI/base64url>",
  "device_signature": "<device canonical 的签名>",
  "inference_public_key": "<inference SPKI/base64url>"
}
```

幂等键：`register:<installationId>`。签名覆盖最终 body 字符串，注入顺序不能变。

三把 ed25519 密钥互不相同：

| 密钥 | 进 body | 签什么 | 生命周期 |
|---|---|---|---|
| identity | `public_key` | v1 头（`x-desktop-signature`）、device canonical 第 4 段 | 跨重启不变 |
| device | `device_public_key` | `body.device_signature` | 跨重启不变 |
| inference | `inference_public_key` | 12 段推理证明 | 每次注册换新 |

`deviceKeyDistinct: true`、`bindingSigner: "device"`、`headerSigner: "identity"` 三项都是
2026-11-09 真机 200 实测值。把 device 公钥写成与 identity 相同会被服务端拒绝。

`installationId = "di_" + base64url(sha256(SPKI_DER[12:]))`（见 §9.1）。它只由 identity
公钥派生，与 `accountScope` 无关。

409 `desktop_installation_conflict` 是账号级终态：该 installation id 已绑定官方桌面端的
公钥，换格式或换新公钥仍是同一条 409。插件落盘 24 小时熔断，期内零注册请求，只有显式
`force` 才重试。

---

## 十三、OAuth 2.1

| 项 | 值 |
|---|---|
| client_id | `phanthy-code-cli` |
| 授权端点 | `/oauth/authorize` |
| 换票端点 | `/oauth/token` |
| 回调 | `http://127.0.0.1:<随机端口>/oauth/callback` |
| grant_type | `authorization_code` / `refresh_token`，`application/x-www-form-urlencoded` |
| 默认有效期 | `expires_in` 缺失时按 1800 秒 |
| 续期提前量 | access token 到期前 5 分钟 |

scope 按空格连接：

```
org:create_api_key user:profile user:inference user:sessions:claude_code
user:mcp_servers user:file_upload
```

换票失败有两种 body 形状，都要认：

```json
{ "error": "invalid_grant", "error_description": "..." }
{ "error": { "code": "invalid_grant", "message": "..." } }
```

只有 `invalid_grant` 表示凭据真的失效。网络错误、5xx、429 都只是抖动。
`refresh_token` 可能不轮换：响应缺失时必须沿用旧值，不能覆盖成空串。
同一 `refresh_token` 的并发续期合并成一次；成功结果回放 60 秒。

---

## 十四、签到、奖励与钱包

领取端点 `POST /api/oauth/activities/daily-login/claim`，body 是 `{}`，
幂等键 `daily:<installationId>:<dayKey>`。`dayKey` 优先用服务端
`daily.server_date`（`YYYY-MM-DD`），取不到才用本地 UTC+8 日键。

领取结果映射（只看状态码与上游 code，不读文案）：

| 上游 | 结果 |
|---|---|
| 200 / 201 | `claimed` |
| 409 | `done`（今天已领） |
| 401 | 登录失效 |
| 402 | 额度不足 |
| 403 | 禁止 |

奖励端点 `GET /api/oauth/rewards?type=daily_login`。已实测字段：

- `wallet{availablePoints,totalPoints,balancePoints,reservedPoints,expiringWithin30Days,nextExpiry}`
- `rewards[]` 的 `reasonCode`、`status`（`granted`）、`grantedAt`、`points`
- `daily.server_date`

今日已签的判据：`reasonCode === "daily_login"` 且 `status === "granted"` 且
`grantedAt` 落在官方时区的今天。活动按 UTC+8 换日（offset 480 分钟）。

---

## 十五、模型目录与价格

`GET /api/phanthy_code/models` 的响应：

```json
{
  "schema_version": 1,
  "default_model": "<id>",
  "models": [{
    "id": "...", "alias": "...", "label": "...", "description": "...",
    "context_window_tokens": 200000,
    "tier": "...", "recommended": true,
    "pricing": {
      "input_credits_per_million_tokens": 1140,
      "output_credits_per_million_tokens": 4560
    },
    "capabilities": {
      "effort": true, "max_effort": true,
      "gpt_reasoning_effort": false, "glm_reasoning_effort": false
    }
  }]
}
```

- `schema_version !== 1`：不要猜字段，按整个接口失败处理。
- 上下文窗口回退链：`context_window → context_window_tokens → contextWindow`，
  只接受 `16000..10000000` 的整数。
- 四个能力位官方按**布尔**消费；服务端下发布尔，按字符串读会得到空串。
- 缺 `id` 的条目丢弃；缺价格的条目不列（价格未知 ≠ 免费）。
- 价格单位是 credits / 百万 token，不是美元。不要写进 magpie 的 `cost`。

倍率公式：`rate = input_credits_per_million_tokens / 3000`，保留两位小数。实测对表：

| 模型 | 积分 | 倍率 |
|---|---|---|
| deepseek-v4.1-flash | 300 | 0.10x |
| glm-5.2 | 1140 | 0.38x |
| glm-5.3-flash | 120 | 0.04x |
| kimi-k2.7-code | 920 | 0.31x |
| kimi-k3 | 3000 | 1.00x |
| Phana-5.5o | 2000 | 0.67x |
| Phana-5.5s | 1000 | 0.33x |
| Phano-6a | 5000 | 1.67x |
| Phanthy-fast | 0 | 0.00x |
| Phanthy-pro | 1000 | 0.33x |

`free: true` 只在原始积分严格等于 0 时写。`rate: 0` 只表示「没给倍率」。
未知价格不写 `pricing`、不写 `rate`、不标 `free`。

静态兜底模型（未登录 / 目录失败）：
`deepseek-v4.1-flash-1017`、`glm-5.2`、`glm-5.3`、`glm-5.3-flash`、
`kimi-k2.7-code`、`kimi-k3`、`Phana-5.2f`、`Phana-5.5o`、`Phana-5.5s`、
`Phano-6.1s`、`Phano-6a`、`Phanthy-fast`、`Phanthy-pro`、`Phanthy-ultra`。

---

## 十六、邀请与推荐

### 16.1 邀请码形状

`^[A-Za-z0-9._-]{1,200}$`。`referral_state` 只认 `rs1.` 前缀。
凭据形状（JWT / `di_…` / `Bearer …` / `sk-…`）永远不当邀请码。
分享链接只接受同 origin 的 `https://code.phanthy.com/r/<code>`、相对路径 `/r/<code>`
或裸长码；人类可读短码只能注册页手填。

### 16.2 分享页与登录页

`GET /r/<code>` 是匿名请求：不带 `Authorization`、不带 `x-desktop-*`，Accept `text/html`，
`redirect: manual`，10 秒超时。HTML 里从 `/login` 或 `/register` 的 href 取第一个合法的
`referral_state`（参数名大小写不敏感）。

带邀请的登录入口是 Web 登录页的顶层参数：

```
/login?next=<完整授权 URL>&referral_state=rs1.<opaque>
```

`authorize` 上的未知参数只会折进 `next`，`/login` 不读 `next` 里的 `referral_state`。
`next` 必须逐字等于原授权 URL（用 `URLSearchParams.set` 编码一次）。

### 16.3 取码

`POST /api/oauth/referrals/code`，body `{}`，幂等键
`referral-code:<installationId>:<ms>`。缺幂等键上游回 503 `dependency_unavailable`。
响应同时可能给顶层 `code` / `invite_code` / `share_url` 与 `codes[5]` 槽位。
主码 = 最小正整数 slot（通常 slot 1）。槽位全部收下，不随机挑。
`<ms>` 必须在同一个 24 小时窗口内固定；签名时间戳仍用当前时间。

`GET /api/oauth/referrals/me` 的字段白名单：`schema_version`、`program_status`、
`eligible_to_invite`、`eligibility_reason`、`reward_points`、`reward_tiers`、
`tier_granted_count`、`tier_allocated_count`、`next_reward_points`、`daily_limit`、
`total_limit`、`remaining_slots`。

### 16.4 错误分流

| 上游 | failure |
|---|---|
| 401 `desktop_installation_required` | `device_required` |
| 401 `missing_login` | `missing_login` |
| 401 `invalid_desktop_signature` | `signature_invalid` |
| 401 `idempotency_key_required` | `idempotency_required` |
| 409 `desktop_installation_conflict` | `conflict` |
| 503 `dependency_unavailable` | `idempotency_required` |
| 其它 5xx | `unavailable` |
| 429 | `rate_limited` |
| 2xx 但 JSON 坏 | `invalid_response` |
| 无状态（fetch 抛错） | `network` |

设备已注册的判据（纯本地）：`accountScope` 非空、`registeredAt` 非空、
`installationId` 与 identity 公钥同源。推理令牌与取码无关。

---

## 十七、用量窗口与路由

magpie 画额度条与智能路由都读 `usage().windows`：

- 判断窗口有没有占比只看 `used`。没有 `used` 的窗口是 text-only，路由不计入。
- `amount` + `limit` 必须同时有 `used`（缺失时按 `amount / limit` 自动算）。
- `aside: true` 表示「用光也不停账号」，路由从不读 aside 窗口，只上卡片。
- 要 text-only 必须显式写 `textOnly: true` + `display`，不能靠漏写 `used`。
- 钱包型窗口只有 `balance` + `unit`，宿主按余额读，可路由。
- 一条可路由窗口都没有时，账号在路由里等于不存在。

卡片只显示两行：积分余额（含 `runsOutAt` / `runsOut` 临期信息）与套餐名。
官方明确说套餐使用单一个月度积分池，没有独立的 5 小时或 7 天额度。
「临期积分」不能单独作为窗口：`amount` 与 `limit` 都是即将到期的余额，会算出
`used = 100%`，路由会把账号排到最后。临期是时间属性，挂在钱包窗口上。

---

## 十八、推理令牌、重试与超时

`desktop_inference_token` 是 JWT。载荷必须满足：

- `proof_version === 2`
- `inference_public_key ===` 当前 inference 公钥
- `exp` 是正数且未过期
- 实测寿命约 3 分钟；到期前 30 秒换票
- 官方 `lw8()` 的 300000 ms 只是客户端时钟偏移，不是服务端宽限

失败处理：

| 上游 | 动作 |
|---|---|
| 401 | 刷新 OAuth token 后重试一次（20 秒窗口） |
| 403 `request_not_authorized` | 只换推理令牌（不重跑注册），按新票重签，最多 2 次 |
| 3xx | 转 502 `upstream_unavailable`；一律 `redirect: "manual"` |
| 网络异常 / 超时 | 502 / 504 |

超时：数据面 10 秒，对话面 120 秒（流式另算）。429 的 `Retry-After` 支持秒数与
HTTP-date；缺省退避 5s → 20s → 20s，全部钳制在 1–60 秒。

`402` 与 `403` 如实交给宿主，不改写成 401。正文命中
`/model_not_allowed|not allowed for this plan/` 或 `402` 且 code 不是
`insufficient_credits` 时，按「模型不在套餐内」处理，落 404 `model_not_found`，
只搁置这个模型。`account_disabled` / `account_frozen` / `disabled_account` 落 403
并保留账号（`X-Magpie-Sign-In: kept`），重登不会恢复。

---

## 十九、本机导入与缓存边界

本机凭据文件：`%USERPROFILE%\.phanthy-code\.credentials.json`，顶层节点
`claudeAiOauth`，字段 `accessToken` / `refreshToken` / `expiresAt` / `scopes`。
只导入**未过期的云端 access token**。拒绝已过期、缺 `expiresAt`、只有 `refreshToken`。
`desktop\settings.json` 的 `ANTHROPIC_AUTH_TOKEN` 是内部桥 Bearer，不是云端登录。

插件缓存只写 `~/.cache/magpie`，不写 `~/.config/magpie`。文件名必须带账号标识。
缓存全部可删：删掉后只重登一次、重拉一次模型，不能崩溃。读失败一律当「没有」。
安装记录权限按 0600 写；Windows 上 chmod 对 NTFS 是空操作，保护来自用户目录权限。

---

## 二十、magpie 宿主接口事实

- `type: "api"` 的登录态只持久化 `{type, key, metadata}`；顶层 `uid` / `accountScope`
  / `expires` 会丢。稳定身份必须写进 `metadata`。
- 卡片显示名的取值顺序：`accountId → metadata.email → email`。
- `keyless: true` 的 api 登录方式跳过输入框，直接 `authorize("")`。
- 账号「Make first」写 `logins.json` 的 `first` / `order`；插件对宿主目录只读。
  首选判定：`first === true` → 最小正 `order` → 第一行。
- provider 级开关写在 `auth.options[]`，`placement: "top"` 让新宿主画在账号区；
  旧宿主忽略该字段。开关必须每次请求现读，宿主不会重跑工厂。
- 401 停用整个账号；404 只搁置这个模型；其它状态透传。
- 签到 `outcome`：`claimed` 表示本次新领到（宿主补时间戳），`done` 表示今天已领过；
  只有 `claimed` 能显示绿灯金额。
- 错误码词表以 `src/http.mjs` 的 `CODES` 为准，并与 `ERROR-CODES.md §3` 一一对应。


