# 贡献说明

欢迎提交 issue 与 PR。本仓库是 PhanthyCode 的第三方 magpie 插件。

## 提交前必须过的检查

```bash
npm test               # 语义测试，必须全过
npm run check          # 供应商插件规定，失败必须为 0
npm run check:docs     # 文档标题条数与相对链接
npm pack --dry-run     # 确认打包面包含 README / CHANGELOG / 文档
```

四条都过再提 PR。任何一条没过就说「改好了」，是无效贡献。

## 代码规则

- 不加注释，命名必须说明用途。
- 不提交凭据、令牌、真实账号与本机路径。`node scripts/privacy-scan.mjs` 会扫。
- 用户能感知的行为变化写进 `CHANGELOG.md` 顶部，一条一行。

## 报什么、不报什么

- 本仓库的问题：开 issue，写影响面与复现步骤。
- 上游 `code.phanthy.com` 服务端的问题：直接报给厂商。
- 安全问题：按 [SECURITY.md](./SECURITY.md) 的渠道私密报告，不要公开贴凭据。

## 许可

本仓库以 MIT 发布，提交即同意按 MIT 许可发布你的贡献。
引用来源的归属见 [NOTICE.md](./NOTICE.md) 与 [OFFICIAL-SOURCES.md](./OFFICIAL-SOURCES.md)。
