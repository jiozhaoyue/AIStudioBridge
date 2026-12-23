# AIStudioBridge

零本机反代进程、零导出 Cookie 的纯浏览器跨标签 AI Studio 配额转发器。同一套核心源码（协议转换、同源 `MakerSuiteService` RPC、流式分片）由 CI **同构编译导出**两套载体：

1. **油猴脚本（`AIStudioBridge.user.js`）**：桌面与手机（Android / iOS）通用，内置 `@updateURL` 自动更新
2. **MV3 浏览器扩展（`AIStudioBridge-mv3.zip`）**：支持 Chrome / Edge / Firefox，基于 Service Worker 长连接中继

原生适配 [`jiozhaoyue/PureLuker`](https://github.com/jiozhaoyue/PureLuker)、`PureTavern` 及任意纯前端酒馆。

## 安装方式

### 方式 1：油猴脚本（桌面 & 手机通用，支持自动更新）

* **桌面端**：安装 Tampermonkey / Violentmonkey，直接点击安装：[AIStudioBridge.user.js](https://github.com/jiozhaoyue/AIStudioBridge/releases/download/latest/AIStudioBridge.user.js)
* **Android 手机**：使用 Firefox Nightly / Edge Canary / Kiwi / Lemur 安装 Tampermonkey 后打开上方直链安装。
* **iOS 手机**：Safari 安装 Stay 或 Userscripts 扩展后导入上方直链。

> 如果你自托管了 Docker / 私有域名酒馆，在油猴脚本设置中把 `@match` 增加一条你的域名即可。

### 方式 2：MV3 浏览器扩展（桌面 Chrome / Edge / Firefox）

1. 下载最新 Release：[AIStudioBridge-mv3.zip](https://github.com/jiozhaoyue/AIStudioBridge/releases/download/latest/AIStudioBridge-mv3.zip) 并解压。
2. Chrome / Edge 打开 `chrome://extensions`（或 `edge://extensions`）→ 开启「开发者模式」→「加载已解压的扩展程序」选择解压目录。
3. Firefox 打开 `about:debugging#/runtime/this-firefox` →「临时载入附加组件」选择 `manifest.json`。

## 与 PureLuker 联动步骤

1. 在浏览器打开 `https://aistudio.google.com/` 并确保已登录 Google 账号。
2. 在另一标签页打开 `PureLuker`（或在 `aistudio.google.com` 页内点击 `PureLuker` 油猴悬浮按钮原地展开）。
3. 发起对话时，请求自动经 `window.__AISTUDIO_BRIDGE__` 跨标签转发到 `aistudio.google.com` 同源发出真实 RPC，并按 OpenAI SSE 流式回传。

## 自动更新与 CI 流水线

* 每次向 `main` 推送或打 `v*` 标签，`.github/workflows/release.yml` 自动执行 `npm run verify`（构建 + 7 项协议/鉴权/跨标签总线测试）并滚动更新 Release 中的 `AIStudioBridge.user.js` 与 `AIStudioBridge-mv3.zip`。
* 油猴端通过内置 `@updateURL` / `@downloadURL` 自动静默拉取新版。

## 本地构建与测试

```bash
npm run verify
```

## 开源协议

MIT
