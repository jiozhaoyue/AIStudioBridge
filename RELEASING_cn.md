# AIStudioBridge 发版规则（RELEASING）

[English](./RELEASING.md) | **简体中文**

本仓库坚持 **零 `dist/` 入库**；源码使用纯 TypeScript（零运行时依赖），使用前需经 `esbuild` 构建生成 `dist/AIStudioBridge.user.js` 与 `dist/mv3/`。

## 一、三轨版本策略

| 轨道 | 触发方式 | Git Tag | 产物 |
| --- | --- | --- | --- |
| **正式版（Stable）** | 推送 `vX.Y.Z` | `v0.1.0` | GitHub Release（`AIStudioBridge.user.js` + `AIStudioBridge-mv3.zip` + `SHA256SUMS.txt` + SLSA Attestation） |
| **预览版（Prerelease）** | 推送 `vX.Y.Z-{alpha,beta,rc}.N` | `v0.1.0-rc.1` | GitHub Prerelease（不覆盖 `releases/latest`） |
| **开发版（Dev / 源码构建）** | 推送 `main` 分支 | 无 Release | 仅跑 CI 验证 + 更新 GitHub Pages Docs 站，不提交 `dist/` |

## 二、版本号强一致校验

打 Tag 前必须保证以下三处版本一致（CI `prepare` 阶段硬校验）：
1. Git Tag（去掉前缀 `v`）
2. `package.json` → `version`
3. `extension/manifest.json` → `version`

## 三、发版步骤

```bash
git add package.json extension/manifest.json
git commit -m "chore(release): bump version to 0.1.0"
npm run verify
git push origin main
git tag -a v0.1.0 -m "AIStudioBridge v0.1.0"
git push origin v0.1.0
```

> **重要提醒**：配合 **any compatible web client** 或 **compatible web clients** 使用时，必须在 **纯前端 + 真实浏览器** 中运行（本地静态服 / Docker 静态版 / GitHub Pages / Cloudflare Pages）。桌面版（Tauri/Electron）与 Android APK 的 WebView 无法安装浏览器扩展，ASB 对桌面版和 APK 无效。
