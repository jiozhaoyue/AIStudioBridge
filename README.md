# AIStudioBridge

零本机反代进程、零导 Cookie 的纯浏览器跨标签 AI Studio 配额转发器（油猴 `.user.js` + MV3 浏览器扩展一体编译），原生服务于 `PureLuker`、`PureTavern` 等纯前端酒馆。

## 工作流

1. 浏览器打开 `https://aistudio.google.com/`（复用当前登录态，同源执行 Playground / Build 双通道 `MakerSuiteService` RPC、`CountTokens` 与 Drive 会话读写）。
2. 另一标签页打开 `PureLuker` 或 `PureTavern`。
3. 请求通过油猴 `GM_setValue` / `GM_addValueChangeListener` 或 MV3 Service Worker `chrome.runtime.connect` 实时流式回传，输出标准 OpenAI Chat Completions SSE 格式。

## 构建与测试

```bash
npm run verify
```

产物位于 `dist/AIStudioBridge.user.js`（油猴单文件）与 `dist/mv3/`（MV3 扩展目录）。

## 开源协议

MIT
