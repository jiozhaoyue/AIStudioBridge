# AIStudioBridge

零本地进程、浏览器原生跨标签页中继器：将已登录的 [Google AI Studio](https://aistudio.google.com/) 会话配额安全桥接给独立标签页中的 [PureLuker](https://jiozhaoyue.github.io/PureLuker/)（无需代理服务器，也不使用 iframe 覆盖 AI Studio 界面）。

## 怎么用（两标签页架构）

1. **安装二选一**（来自 [Releases latest](https://github.com/jiozhaoyue/AIStudioBridge/releases/latest)）：
   - **油猴脚本**：安装 `AIStudioBridge.user.js`（Tampermonkey / Violentmonkey）
   - **MV3 扩展**：解压 `AIStudioBridge-mv3.zip`，在 Chrome/Edge 扩展页开启开发者模式并加载已解压的扩展程序
2. **标签页 1**：打开并登录 <https://aistudio.google.com/>（保持标签页开启即可，界面完全原样，不会被覆盖）
3. **标签页 2**：打开 <https://jiozhaoyue.github.io/PureLuker/>（或点击扩展工具栏图标 / 油猴菜单 `Open PureLuker (New Tab)` 一键打开）
4. `AIStudioBridge` 会自动将 `window.__AISTUDIO_BRIDGE__` 注入到 PureLuker 页面的 `MAIN` 世界，PureLuker 发出的对话生成请求会自动经由跨标签通道转发到 AI Studio 标签页执行并流式回传。

## 技术架构

- **MV3 扩展**：`page-proxy.js` (`world: "MAIN"`) ↔ `window.postMessage` ↔ `content-client.js` (`ISOLATED`) ↔ `background.js` (`chrome.runtime.Port`) ↔ `content-aistudio.js` (`aistudio.google.com`)
- **油猴脚本**：`unsafeWindow.__AISTUDIO_BRIDGE__` ↔ `window.postMessage` ↔ `GM_setValue` / `GM_addValueChangeListener` ↔ AI Studio Host
- **MakerSuite RPC**：支持 `SAPISIDHASH` + `X-Goog-Api-Key` 自动提取、位置参数 protobuf-JSON 请求编码与流式数组/REST 双格式分片解析。
