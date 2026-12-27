# AIStudioBridge

[English](./README.md) | **简体中文**

零本地进程、浏览器原生跨标签页中继器：将已登录的 [Google AI Studio](https://aistudio.google.com/) 会话配额通过 **标准 OpenAI HTTP `fetch` 拦截契约**（`document_start` + `world: "MAIN"`）桥接给任意纯前端 Web 客户端（无需代理服务器，也不使用 iframe 覆盖 AI Studio 界面）。

> **重要提醒（运行形态说明）**
> 使用 **AIStudioBridge（ASB）** 的 MV3 扩展或油猴脚本对接任意纯前端 Web 客户端时，**必须通过纯前端 + 真实浏览器运行**（本地静态服 / Docker 静态版 / GitHub Pages / Cloudflare Pages）。
> 若运行在无浏览器扩展能力的原生薄壳 WebView 中，请使用 `asb-aistudio-core.js`（走中立 `window.__HOST_BRIDGE__.webview` 契约）或局域网 `asb-relay.mjs` 中继。

- **Docs Site**: https://jiozhaoyue.github.io/AIStudioBridge/
- **Releases**: https://github.com/jiozhaoyue/AIStudioBridge/releases
- **稳定油猴脚本 URL（pre 滚动通道）**: `https://github.com/jiozhaoyue/AIStudioBridge/releases/download/pre/AIStudioBridge.user.js`
- **稳定酒馆助手连接器 URL（pre 滚动通道）**: `https://github.com/jiozhaoyue/AIStudioBridge/releases/download/pre/asb-connector.js`
- **正式版稳定油猴脚本 URL（latest 通道）**: `https://github.com/jiozhaoyue/AIStudioBridge/releases/latest/download/AIStudioBridge.user.js`

- **Release Rules**: [RELEASING.md](./RELEASING.md)

## 怎么用（标准 OpenAI `fetch` 零耦合对接）

1. **获取扩展（需构建产物 `dist/`）**：
   - 从 Releases 下载 `AIStudioBridge.user.js`（Tampermonkey / Violentmonkey）或 `AIStudioBridge-mv3.zip`（解压后在 `chrome://extensions` 加载已解压的扩展程序）。
   - 或从源码构建（本仓为纯 TypeScript + 零运行时依赖，**必须构建出 `dist/` 后才能加载**）：
     ```bash
     npm ci
     npm run verify
     ```
2. **标签页 1**：打开并登录 <https://aistudio.google.com/>（保持开启，不会被覆盖）。
3. **标签页 2**：打开任意纯前端 OpenAI 兼容网页应用：
   - **Base URL**：`https://aistudiobridge.invalid/v1`（RFC 2606 保留域，永不发向公网）
   - **API Key**：默认任意占位值，亦可使用 `generateBridgeKey()` 生成的 256-bit `asb_...` 令牌进行路由隔离。

## 对标 `Mag1cFall/AIStudio2API` 协议与上游追踪

- **权威字段真源**：通过 [upstream.lock.json](./upstream.lock.json) 与 [sync-upstream.yml](./.github/workflows/sync-upstream.yml) 每日追踪 [`Mag1cFall/AIStudio2API`](https://github.com/Mag1cFall/AIStudio2API)（MIT）的 `docs/protocol.md` 稀疏 JSPB 槽位，避免重复造轮子。
- **已对齐并编码**：`systemInstruction`（index 5）、`waaProof`（index 4）、`tools`（index 6：function / Google Search 含 `-search` 后缀 / Image Search / Code Execution / URL Context / Google Maps）、`toolConfig` 时区（index 13）、`temperature` / `top_p` / `top_k` / `max_tokens` / `stop` / `seed` / `response_format` / `thinkingConfig`（`reasoning_effort` 与 `(low|medium|high|budget)` 后缀）、多模态图片 `inlineData` 与 `ListModels` RPC 解析器。
- **上游自身不支持/忽略**：`frequency_penalty`、`presence_penalty`、`logprobs`（据 `AIStudio2API §7` 实测）。
- **无需去 AI Studio 网页手点工具开关**：请求直接通过裸 RPC 发送；但若上游针对特定模型/账户强制校验 WAA proof（`root[4]`），仍需借用 AI Studio 页面自身生成的 fresh proof。
- 详见 [Docs 站](https://jiozhaoyue.github.io/AIStudioBridge/)。

## 三轨版本策略

- **正式版 `vX.Y.Z`**：GitHub Stable Release（`AIStudioBridge.user.js` + `AIStudioBridge-mv3.zip`）
- **预览版 `vX.Y.Z-{alpha,beta,rc}.N`**：GitHub Prerelease
- **开发版 `main`（不发版）**：仅跑 CI 与更新 Docs 站，严禁提交 `dist/`

详见 [RELEASING.md](./RELEASING.md)。

## 产物完整性校验（SHA-256 与构建溯源）

每次 Release 均附带 `SHA256SUMS.txt` 与 GitHub SLSA 构建来源证明（`actions/attest-build-provenance@v2`）：

```bash
# 校验 SHA-256（Linux / macOS）
sha256sum -c SHA256SUMS.txt --ignore-missing

# 校验 GitHub Actions 构建来源证明（零私钥）
gh attestation verify AIStudioBridge-mv3.zip --repo jiozhaoyue/AIStudioBridge
gh attestation verify AIStudioBridge.user.js --repo jiozhaoyue/AIStudioBridge
```

## 隐私边界、兼容性与常见问题排查

- **隐私与零外传边界**：ASB 仅在本地浏览器跨标签页中继请求，永不读取或外传 Cookie/凭据至任何第三方服务器；默认端点 `https://aistudiobridge.invalid/v1` 为 RFC 2606 保留域，绝不向公网发起真实网络请求。
- **兼容性矩阵**：
  - **桌面浏览器**：Chrome / Edge（MV3 扩展 + Tampermonkey 均支持）、Firefox（Tampermonkey / Violentmonkey）。
  - **移动端**：仅支持可安装扩展/脚本的真实浏览器（如 Edge Canary / Firefox Android）；Tauri 桌面版、Android APK 与 iOS WebView 均不支持。
- **常见问题排查**：
  - **后台断流 / 标签页休眠**：在浏览器设置中将 `aistudio.google.com` 加入「永不休眠 / 内存节省排除列表」（ASB 已内置 `src/keepalive.ts` 保活机制）。
  - **WAA Proof 校验失败**：刷新已打开的 AI Studio 标签页并触发一次页面内正常交互，让页面生成新的 fresh proof。
  - **429 限流或登录态过期**：检查 AI Studio 标签页是否仍处于登录状态并适当降低请求频率。

## License

MIT.
