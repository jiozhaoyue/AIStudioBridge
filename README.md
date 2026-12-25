# AIStudioBridge

**English** | [简体中文](./README_cn.md)

> Zero-backend, browser-native cross-tab bridge that relays your logged-in [Google AI Studio](https://aistudio.google.com/) session quota to any pure-frontend OpenAI-compatible web app via standard `fetch` interception (`document_start` + `world: "MAIN"`). No local proxy server, no iframe hijacking.
>
> 零本地进程、浏览器原生跨标签页中继器：通过标准 OpenAI HTTP `fetch` 拦截契约将已登录的 Google AI Studio 会话桥接给任意纯前端 Web 客户端（无需本地代理进程，不覆盖 AI Studio 界面）。

> **Important (web clients Users)**
> To use AIStudioBridge with **[any compatible web client](https://github.com/jiozhaoyue/any compatible web client)** or **[compatible web clients](https://github.com/Lianues/compatible web clients)**, run the web app in a **real browser** (local static server, Single-File HTML over HTTP, Docker static edition, GitHub Pages, or Cloudflare Pages). Desktop/mobile WebViews cannot load browser extensions.

- **Docs Site**: https://jiozhaoyue.github.io/AIStudioBridge/ ([中文文档站](https://jiozhaoyue.github.io/AIStudioBridge/index_cn.html))
- **Releases**: https://github.com/jiozhaoyue/AIStudioBridge/releases
- **Release Rules**: [RELEASING.md](./RELEASING.md) | [RELEASING_cn.md](./RELEASING_cn.md)

## Quick Start
1. **Build or Download**:
   - Download `AIStudioBridge-mv3.zip` (unzip and load unpacked in `chrome://extensions` / `edge://extensions`) or `AIStudioBridge.user.js` (Tampermonkey / Violentmonkey).
   - Or build from source:
     ```bash
     npm ci
     npm run verify
     ```
2. **Tab 1**: Open and sign in to <https://aistudio.google.com/prompts/new_chat>.
3. **Tab 2**: Open web clients / any OpenAI-compatible web client:
   - **Base URL**: `https://aistudiobridge.invalid/v1` (RFC 2606 reserved domain, never leaves your browser; also accepts `https://bridge.local/v1`)
   - **API Key**: Any non-empty placeholder, or a 256-bit `asb_...` token from `generateBridgeKey()`.

## Live Account-Aware Model Discovery & Protocol Parity
- **Zero Hardcoded Catalog**: Queries live `GetAiStudioBenefitTier` + `ListModels` directly from your signed-in session and filters out models locked behind paid API keys (`access_modes = [1]`), paid-subscription-only flags (`field 96` on trial accounts), Ultra-only models on Pro/Free accounts, and non-`generateContent` models.
- **Full MakerSuite RPC Parity** (synced with `Mag1cFall/AIStudio2API` `docs/protocol.md`): `MAIN`-world dynamic header capture (`x-goog-api-key`, `x-aistudio-visit-id`, `x-goog-ext-519733851-bin`, `X-AIStudio-G1-Tier`), 3-part `SAPISID` authorization, on-demand binding-matched BotGuard WAA proof minting (aborting dummy UI probes before hitting Google), and unified `GenerateContent` streaming/non-streaming.

## Artifact Integrity & Provenance Verification
Every Release includes `SHA256SUMS.txt` and GitHub SLSA Build Provenance Attestations (`actions/attest-build-provenance@v2`):
```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
gh attestation verify AIStudioBridge-mv3.zip --repo jiozhaoyue/AIStudioBridge
gh attestation verify AIStudioBridge.user.js --repo jiozhaoyue/AIStudioBridge
```
