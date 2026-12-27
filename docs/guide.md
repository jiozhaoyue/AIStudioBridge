# 安装、稳定脚本链接与使用指南

## 稳定脚本直链（自动更新）

无论当前处于预发布阶段还是正式发布阶段，均可直接使用以下固定 URL：

| 产物 | 预发布滚动通道（`pre`，推荐） | 正式发布通道（`latest`） |
| --- | --- | --- |
| 油猴脚本 (`AIStudioBridge.user.js`) | `https://github.com/jiozhaoyue/AIStudioBridge/releases/download/pre/AIStudioBridge.user.js` | `https://github.com/jiozhaoyue/AIStudioBridge/releases/latest/download/AIStudioBridge.user.js` |
| 酒馆助手连接器 (`asb-connector.js`) | `https://github.com/jiozhaoyue/AIStudioBridge/releases/download/pre/asb-connector.js` | `https://github.com/jiozhaoyue/AIStudioBridge/releases/latest/download/asb-connector.js` |
| MV3 浏览器扩展 (`AIStudioBridge-mv3.zip`) | `https://github.com/jiozhaoyue/AIStudioBridge/releases/download/pre/AIStudioBridge-mv3.zip` | `https://github.com/jiozhaoyue/AIStudioBridge/releases/latest/download/AIStudioBridge-mv3.zip` |

## 快速开始

1. 安装油猴脚本（Tampermonkey / Violentmonkey）或解压加载 `AIStudioBridge-mv3.zip`。
2. 在浏览器标签页 1 登录 <https://aistudio.google.com/prompts/new_chat>。
3. 在标签页 2 打开任意兼容 OpenAI 接口的纯前端客户端（如 PureLuker / SillyTavern）：
   - **Base URL**：`https://aistudiobridge.invalid/v1`
   - **API Key**：任意非空占位符，或由连接器生成的 `asb_...` 密钥。

## 产物校验

每次发布均附带 `SHA256SUMS.txt` 与 SLSA 构建溯源证明：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
gh attestation verify AIStudioBridge.user.js --repo jiozhaoyue/AIStudioBridge
```
