import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'docs-site');
const OUT_PATH = path.join(OUT_DIR, 'index.html');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const html = `<!DOCTYPE html>
<html lang="zh-CN" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AIStudioBridge 文档</title>
  <style>
    :root {
      --bg: #1A1A1E;
      --bg-soft: #222226;
      --bg-mute: #2A2A2E;
      --border: #323238;
      --text: #E9E9ED;
      --text-2: #B3B3BE;
      --muted: #868692;
      --brand: #2DD4BF;
      --brand-soft: rgba(45, 212, 191, 0.10);
      --accent: #FBBF24;
      --accent-soft: rgba(251, 191, 36, 0.08);
      --ok: #4ADE80;
      --bad: #F87171;
      --font-serif: "Crimson Pro", "Noto Serif SC", Georgia, serif;
      --font-sans: "DM Sans", -apple-system, BlinkMacSystemFont, "Noto Sans SC", "PingFang SC", sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      line-height: 1.7;
      background-image:
        radial-gradient(ellipse at 18% 12%, var(--brand-soft) 0%, transparent 45%),
        radial-gradient(ellipse at 85% 8%, var(--accent-soft) 0%, transparent 38%);
    }
    header {
      position: sticky; top: 0; z-index: 20;
      background: rgba(26, 26, 30, 0.88);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--border);
    }
    .nav {
      max-width: 1140px; margin: 0 auto; padding: 12px 24px;
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
    }
    .brand { color: var(--text); text-decoration: none; font-weight: 700; font-size: 16px; }
    .nav-links { display: flex; gap: 16px; flex-wrap: wrap; font-size: 14px; }
    .nav-links a { color: var(--text-2); text-decoration: none; }
    .nav-links a:hover { color: var(--brand); }
    main { max-width: 1140px; margin: 0 auto; padding: 28px 24px 72px; }
    h1 {
      margin: 0; font-family: var(--font-serif); font-size: 46px; font-weight: 700;
      background: linear-gradient(145deg, #2DD4BF 0%, #5EEAD4 42%, #FBBF24 100%);
      -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
    }
    h2 {
      margin: 38px 0 12px; font-family: var(--font-serif); font-size: 26px;
      border-bottom: 1px solid var(--border); padding-bottom: 6px;
    }
    p, li { color: var(--text-2); }
    .callout {
      background: var(--bg-soft); border: 1px solid var(--border); border-left: 3px solid var(--accent);
      border-radius: 4px; padding: 14px 16px; margin: 16px 0; font-size: 14px; color: var(--text-2);
    }
    table {
      width: 100%; border-collapse: collapse; margin: 14px 0;
      background: var(--bg-soft); border: 1px solid var(--border); font-size: 13.5px;
    }
    th, td { padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
    th { background: var(--bg-mute); color: var(--text); }
    tr:last-child td { border-bottom: none; }
    .b-ok { color: var(--ok); font-weight: 600; }
    .b-warn { color: var(--accent); font-weight: 600; }
    .b-bad { color: var(--bad); font-weight: 600; }
    code, pre {
      font-family: var(--font-mono); background: #121216;
      border: 1px solid var(--border); border-radius: 4px;
    }
    code { padding: 1px 5px; font-size: 12.5px; color: #C7E8E4; }
    pre { padding: 12px 14px; overflow-x: auto; font-size: 12.5px; color: #E2E8F0; line-height: 1.6; }
    a { color: var(--brand); }
    footer { border-top: 1px solid var(--border); padding: 20px; text-align: center; color: var(--muted); font-size: 13px; }
  </style>
</head>
<body>
  <header>
    <div class="nav">
      <a class="brand" href="./">AIStudioBridge Docs · v${pkg.version}</a>
      <nav class="nav-links">
        <a href="#browser-only">必读限制</a>
        <a href="#usage">标准 HTTP 接入</a>
        <a href="#security">URL 与 Key 强度</a>
        <a href="#vs-2api">对比 2api</a>
        <a href="#scenarios">其他应用场景</a>
        <a href="#release">构建与版本</a>
      </nav>
    </div>
  </header>

  <main>
    <h1>AIStudioBridge</h1>
    <p>零本地进程、浏览器原生跨标签页中继器：将已登录的 <code>aistudio.google.com</code> 会话配额通过标准 OpenAI-compatible HTTP <code>fetch</code> 拦截契约（<code>document_start</code> + <code>world: "MAIN"</code>）桥接给任意纯前端 Web 客户端（如 <strong>PureLuker</strong>、<strong>PureTavern</strong> 或其他静态托管聊天前端）。</p>

    <div class="callout" id="browser-only">
      <strong>必读限制（PureLuker / PureTavern 用户）</strong><br/>
      想要配合 <strong>AIStudioBridge（ASB）</strong> 使用 <strong>PureLuker</strong> 或 <strong>PureTavern</strong>，<strong>必须通过纯前端 + 真实浏览器运行</strong>（本地静态服 / Docker 静态版 / GitHub Pages / Cloudflare Pages）。<br/>
      <strong>桌面版（Tauri / Electron）与 Android APK 的 WebView 无法安装 Chrome/Edge/Tampermonkey 扩展，ASB 对桌面版和 APK 完全无效。</strong>
    </div>

    <section id="usage">
      <h2>标准 OpenAI HTTP 接入流程</h2>
      <ol>
        <li>安装发行产物（需先经 <code>npm run build</code> 构建至 <code>dist/</code>）：Tampermonkey 脚本 <code>AIStudioBridge.user.js</code> 或 MV3 扩展 <code>AIStudioBridge-mv3.zip</code>。</li>
        <li>标签页 1：打开并登录 <a href="https://aistudio.google.com/" target="_blank" rel="noopener">aistudio.google.com</a>（保持打开，不会被 iframe 覆盖）。</li>
        <li>标签页 2：打开 <strong>PureLuker</strong> / <strong>PureTavern</strong> / 任意纯前端 OpenAI 客户端，填入以下标准参数：</li>
      </ol>
      <pre>Base URL: https://aistudiobridge.invalid/v1   （兼容旧占位 https://bridge.local/v1）
API Key : 占位值或自定义 256-bit Bearer Token（如 asb_...）
支持路由: GET /v1/models · POST /v1/chat/completions（流式 SSE / 非流式 JSON / AbortSignal）</pre>
    </section>

    <section id="security">
      <h2>约定 URL / Key 机制与抗碰撞强度</h2>
      <table>
        <thead>
          <tr><th>项</th><th>推荐方案</th><th>原因与边界</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>约定 URL</strong></td>
            <td><code>https://aistudiobridge.invalid/v1</code></td>
            <td><code>.invalid</code> 是 RFC 2606 保留顶级域，永远不会解析到真实公网，也不与 mDNS <code>.local</code> 冲突；HTTPS 前缀避免 Pages 页面触发混合内容拦截。</td>
          </tr>
          <tr>
            <td><strong>约定 Key</strong></td>
            <td>可选，<code>generateBridgeKey()</code>（<code>asb_</code> + 32 字节 Hex）</td>
            <td>使用 <code>crypto.getRandomValues()</code> 生成 <strong>256-bit</strong> 随机数（空间约 1.16 × 10<sup>77</sup>），工程上零碰撞、不可枚举。</td>
          </tr>
          <tr>
            <td><strong>真实安全边界</strong></td>
            <td>Isolated World + 域名白名单</td>
            <td>由于纯前端拦截器运行在页面 <code>MAIN</code> world，URL+Key 的核心价值是<strong>路由隔离、防误配与防跨脚本冲突</strong>；真正的权限边界由 MV3 隔离世界与 <code>chrome.runtime</code> 通道保障。</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section id="vs-2api">
      <h2>对比完整 2api 与 AI Studio 网页开关</h2>
      <p>当前 <code>AIStudioBridge</code> 定位为<strong>极简零进程文本对话中继（MVP）</strong>，<strong>不是</strong>全功能 <code>2api</code>（AIStudio2API / 官方 Gemini API）的完整替代：</p>
      <table>
        <thead>
          <tr><th>能力项</th><th>ASB 当前状态</th><th>说明</th></tr>
        </thead>
        <tbody>
          <tr><td>文本对话与 SSE 流式 / 非流式 / 停止生成</td><td class="b-ok">已支持</td><td>直接调用 MakerSuite <code>StreamGenerateContent</code> / <code>GenerateContent</code></td></tr>
          <tr><td>酒馆预设：<code>temperature</code> / <code>top_p</code> / <code>max_tokens</code></td><td class="b-ok">已透传</td><td>映射进 MakerSuite protobuf-JSON <code>generationConfig</code></td></tr>
          <tr><td>酒馆预设：<code>top_k</code> / <code>stop</code> / <code>frequency_penalty</code> / <code>presence_penalty</code> / <code>seed</code></td><td class="b-bad">未透传</td><td>当前 <code>aistudio-rpc.ts</code> 仅映射温度/top_p/maxOutputTokens</td></tr>
          <tr><td>Google Search Grounding / Code Execution 工具开关</td><td class="b-bad">未映射</td><td>因 ASB 直发裸 RPC，<strong>在 AS 网页里手点开关也不会影响 ASB 请求</strong></td></tr>
          <tr><td>Function Calling (<code>tools</code> / <code>tool_choice</code>)</td><td class="b-bad">未支持</td><td>需额外补齐 Gemini tool declarations protobuf 编码</td></tr>
          <tr><td>Thinking Budget / <code>reasoning_effort</code></td><td class="b-bad">未支持</td><td>待后续按验证后的 protobuf 字段位补齐</td></tr>
          <tr><td>多模态输入（图片 / 音视频）</td><td class="b-bad">未支持</td><td>当前仅提取消息中的 <code>type: "text"</code></td></tr>
          <tr><td><code>GET /v1/models</code> 动态探测</td><td class="b-warn">静态列表</td><td>目前返回内置常用 Gemini 模型列表，未调用真实 <code>ListModels</code> RPC</td></tr>
        </tbody>
      </table>
      <p><strong>结论</strong>：如果只需要纯文本角色扮演（温度 / top_p / max_tokens）且不想起本地进程，ASB 开箱即用；如果需要全量预设参数、工具调用、搜索联网、多模态与稳定长连接保活，请使用<strong>官方 Gemini API（CORS 直连）</strong>或完整 <strong>2api 代理</strong>。</p>
    </section>

    <section id="scenarios">
      <h2>除 PureLuker / PureTavern 外的其他应用场景</h2>
      <ul>
        <li>任何托管在真实浏览器中的纯前端 OpenAI 兼容聊天 UI（如 LobeChat / NextChat / ChatBox Web 静态版等，只需匹配 <code>@match</code> / <code>host_permissions</code>）。</li>
        <li>浏览器内运行的 AI 翻译、长文总结、阅读辅助等纯前端静态工具。</li>
        <li><strong>不适用场景</strong>：Tauri / Electron 桌面客户端、Android APK / iOS App（WebView 无扩展能力）、以及 CLI / Node / Python 后端程序。</li>
      </ul>
    </section>

    <section id="release">
      <h2>为什么必须 <code>dist</code> 与三轨版本策略</h2>
      <ul>
        <li><strong>必须先构建</strong>：本仓源码为纯 TypeScript（零运行时依赖），<code>extension/manifest.json</code> 引用编译产物，因此克隆后需执行 <code>npm ci &amp;&amp; npm run build</code> 生成 <code>dist/mv3/</code> 与 <code>dist/AIStudioBridge.user.js</code>。</li>
        <li><strong>三轨版本</strong>：正式版 <code>vX.Y.Z</code>（Stable Release）、预览版 <code>vX.Y.Z-{alpha,beta,rc}.N</code>（Prerelease）、开发版 <code>main</code>（仅跑 CI + 更新本 Docs 站，不打 Release、不提交 <code>dist/</code>）。</li>
      </ul>
    </section>
  </main>

  <footer>AIStudioBridge (v${pkg.version}) · MIT License · 与 PureLuker / PureTavern 完全独立</footer>
</body>
</html>
`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_PATH, html, 'utf8');
console.log(`[generate-docs] Generated dark docs site: ${OUT_PATH}`);
