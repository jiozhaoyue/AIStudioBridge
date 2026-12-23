import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(ROOT, 'src');
const distDir = path.join(ROOT, 'dist');
const distMv3 = path.join(distDir, 'mv3');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const REPO_SLUG = process.env.GITHUB_REPOSITORY || 'jiozhaoyue/AIStudioBridge';
const USERSCRIPT_RAW_URL = `https://github.com/${REPO_SLUG}/releases/download/latest/AIStudioBridge.user.js`;

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distMv3, { recursive: true });

function stripModuleSyntax(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(async\s+)?(function|class|const|let|var)\b)/gm, '');
}

const protocolCode = stripModuleSyntax(fs.readFileSync(path.join(srcDir, 'protocol.js'), 'utf8'));
const rpcCode = stripModuleSyntax(fs.readFileSync(path.join(srcDir, 'aistudio-rpc.js'), 'utf8'));
const usBusCode = stripModuleSyntax(fs.readFileSync(path.join(srcDir, 'bus-userscript.js'), 'utf8'));
const clientSdkCode = stripModuleSyntax(fs.readFileSync(path.join(srcDir, 'client-sdk.js'), 'utf8'));

// 1. Build single-file Tampermonkey userscript: dist/AIStudioBridge.user.js
const userscriptHeader = `// ==UserScript==
// @name         AIStudioBridge
// @namespace    https://github.com/${REPO_SLUG}
// @version      ${pkg.version}
// @description  Zero-process cross-tab AI Studio quota relay for PureLuker and PureTavern (isomorphic with MV3 extension)
// @match        https://aistudio.google.com/*
// @match        https://*.github.io/*
// @match        https://*.pages.dev/*
// @match        https://*.vercel.app/*
// @match        https://*.netlify.app/*
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @downloadURL  ${USERSCRIPT_RAW_URL}
// @updateURL    ${USERSCRIPT_RAW_URL}
// @run-at       document-start
// ==/UserScript==
`;

const userscriptBundle = `${userscriptHeader}
(() => {
  'use strict';
${protocolCode}
${rpcCode}
${usBusCode}
${clientSdkCode}
  installUserscriptBridge();
})();
`;
fs.writeFileSync(path.join(distDir, 'AIStudioBridge.user.js'), userscriptBundle, 'utf8');

// 2. Build MV3 Extension in dist/mv3/
fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(distMv3, 'manifest.json'));
fs.copyFileSync(path.join(srcDir, 'protocol.js'), path.join(distMv3, 'protocol.js'));
fs.copyFileSync(path.join(srcDir, 'bus-mv3.js'), path.join(distMv3, 'bus-mv3.js'));

fs.writeFileSync(
  path.join(distMv3, 'background.js'),
  `import { MV3BridgeHub } from './bus-mv3.js';
const hub = new MV3BridgeHub();
hub.attachRuntime(chrome.runtime);
`,
  'utf8',
);

fs.writeFileSync(
  path.join(distMv3, 'content-aistudio.js'),
  `(() => {
  'use strict';
${protocolCode}
${rpcCode}
  const rpc = new AIStudioRpcEngine();
  const port = chrome.runtime.connect({ name: 'aistudio-host' });
  const controllers = new Map();
  port.onMessage.addListener(async (msg) => {
    if (!msg) return;
    if (msg.type === MSG_TYPE.PING) {
      port.postMessage({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-mv3' });
      return;
    }
    if (msg.type === MSG_TYPE.ABORT) {
      const ctrl = controllers.get(msg.id);
      if (ctrl) ctrl.abort();
      controllers.delete(msg.id);
      return;
    }
    if (msg.type === MSG_TYPE.REQUEST) {
      const ctrl = new AbortController();
      controllers.set(msg.id, ctrl);
      try {
        await rpc.streamGenerate(msg.payload, {
          signal: ctrl.signal,
          onDelta: (delta) => port.postMessage({ type: MSG_TYPE.CHUNK, id: msg.id, delta }),
        });
        port.postMessage({ type: MSG_TYPE.DONE, id: msg.id });
      } catch (err) {
        port.postMessage({ type: MSG_TYPE.ERROR, id: msg.id, error: String(err.message || err) });
      } finally {
        controllers.delete(msg.id);
      }
    }
  });
})();
`,
  'utf8',
);

fs.writeFileSync(
  path.join(distMv3, 'content-client.js'),
  `(() => {
  'use strict';
${protocolCode}
  const port = chrome.runtime.connect({ name: 'aistudio-client' });
  const pending = new Map();
  port.onMessage.addListener((msg) => {
    if (!msg?.id) return;
    const entry = pending.get(msg.id);
    if (entry) entry.onMessage(msg);
  });

  const bridge = {
    ping(timeoutMs = 2000) {
      const id = createRequestId();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ready: false });
        }, timeoutMs);
        pending.set(id, {
          onMessage(msg) {
            if (msg.type === MSG_TYPE.PONG) {
              clearTimeout(timer);
              pending.delete(id);
              resolve(msg);
            }
          },
        });
        port.postMessage({ type: MSG_TYPE.PING, id });
      });
    },
    chatCompletions(payload, { signal } = {}) {
      const id = createRequestId();
      const model = payload?.model || 'gemini-2.5-pro';
      if (signal) {
        signal.addEventListener('abort', () => port.postMessage({ type: MSG_TYPE.ABORT, id }), { once: true });
      }
      if (payload?.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            pending.set(id, {
              onMessage(msg) {
                if (msg.type === MSG_TYPE.CHUNK) {
                  controller.enqueue(enc.encode(formatOpenAISSEChunk({ id, model, deltaText: msg.delta })));
                } else if (msg.type === MSG_TYPE.DONE) {
                  controller.enqueue(enc.encode(formatOpenAISSEChunk({ id, model, finishReason: 'stop' })));
                  controller.enqueue(enc.encode('data: [DONE]\\n\\n'));
                  pending.delete(id);
                  controller.close();
                } else if (msg.type === MSG_TYPE.ERROR) {
                  pending.delete(id);
                  controller.error(new Error(msg.error || 'MV3 bridge error'));
                }
              },
            });
            port.postMessage({ type: MSG_TYPE.REQUEST, id, payload });
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
      }
      return new Promise((resolve, reject) => {
        let full = '';
        pending.set(id, {
          onMessage(msg) {
            if (msg.type === MSG_TYPE.CHUNK) full += msg.delta || '';
            else if (msg.type === MSG_TYPE.DONE) {
              pending.delete(id);
              resolve(new Response(JSON.stringify(formatOpenAICompletion({ id, model, content: full })), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }));
            } else if (msg.type === MSG_TYPE.ERROR) {
              pending.delete(id);
              reject(new Error(msg.error || 'MV3 bridge error'));
            }
          },
        });
        port.postMessage({ type: MSG_TYPE.REQUEST, id, payload });
      });
    },
  };

  window.__AISTUDIO_BRIDGE__ = bridge;
})();
`,
  'utf8',
);

console.log('[build] AIStudioBridge built successfully:');
console.log(`  - Tampermonkey Userscript: ${path.join(distDir, 'AIStudioBridge.user.js')}`);
console.log(`  - MV3 Extension:           ${distMv3}`);
