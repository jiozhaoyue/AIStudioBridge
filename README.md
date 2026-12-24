# AIStudioBridge

零本地进程、浏览器原生跨标签页中继器：将已登录的 [Google AI Studio](https://aistudio.google.com/) 会话配额通过 **标准 OpenAI HTTP `fetch` 拦截契约**（`document_start` + `world: "MAIN"`）桥接给任意纯前端 Web 客户端（无需代理服务器，也不使用 iframe 覆盖 AI Studio 界面）。

> **重要提醒（PureLuker / PureTavern 必读）**
> 想要配合 **AIStudioBridge（ASB）** 使用 **[PureLuker](https://github.com/jiozhaoyue/PureLuker)** 或 **[PureTavern](https://github.com/Lianues/PureTavern)**，**必须通过纯前端 + 真实浏览器运行**（本地静态服 / Docker 静态版 / GitHub Pages / Cloudflare Pages）。
> **桌面版（Tauri / Electron）与 Android APK 的 WebView 无法安装 Chrome/Edge/Tampermonkey 扩展，ASB 对桌面版和 APK 无效。**

- **Docs Site**: https://jiozhaoyue.github.io/AIStudioBridge/
- **Releases**: https://github.com/jiozhaoyue/AIStudioBridge/releases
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
3. **标签页 2**：打开 **PureLuker** / **PureTavern** / 任意纯前端 OpenAI 兼容网页应用：
   - **Base URL**：`https://aistudiobridge.invalid/v1`（RFC 2606 保留域，永不发向公网；兼容 `https://bridge.local/v1`）
   - **API Key**：默认任意占位值，亦可使用 `generateBridgeKey()` 生成的 256-bit `asb_...` 令牌进行路由隔离。

## 能力边界与对比 `2api`

- **当前已实现**：文本对话、SSE 流式 / 非流式 JSON、`AbortSignal` 取消、`temperature` / `top_p` / `max_tokens`、`GET /v1/models`（静态常用列表）。
- **暂未对标完整 `2api`**：`top_k` / `stop` / 惩罚项 / `seed` / `tools`（函数调用）/ Google Search Grounding & Code Execution 工具开关 / `reasoning_effort` / 多模态图片输入 / 动态 `ListModels` RPC。
- **注意**：ASB 直接调用 MakerSuite 裸 RPC，在 AI Studio 网页中切换工具开关**不会**影响 ASB 发出的请求；需要完整 `2api` 能力时请改用官方 Gemini API（CORS 直连）或独立 `2api` 代理。
- 详见 [Docs 站](https://jiozhaoyue.github.io/AIStudioBridge/)。

## 三轨版本策略

- **正式版 `vX.Y.Z`**：GitHub Stable Release（`AIStudioBridge.user.js` + `AIStudioBridge-mv3.zip`）
- **预览版 `vX.Y.Z-{alpha,beta,rc}.N`**：GitHub Prerelease
- **开发版 `main`（不发版）**：仅跑 CI 与更新 Docs 站，严禁提交 `dist/`

详见 [RELEASING.md](./RELEASING.md)。

## License

MIT.
