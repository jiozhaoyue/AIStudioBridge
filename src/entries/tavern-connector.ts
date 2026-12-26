/**
 * AIStudioBridge All-Tavern Isomorphic Connector.
 * Works as BOTH a TavernHelper script (StageDog/tavern_helper_template compatible)
 * and a standard SillyTavern UI extension — zero changes to any Tavern core.
 *
 * Auto-adapts 3 channels:
 * 1. Host WebView (`window.__HOST_BRIDGE__.webview`) — on-demand isolated AI Studio WebView + core injection
 * 2. Real Browser (Web / Single-File HTML) — cross-tab MV3/Userscript bridge
 * 3. Standalone HTTP Clients — OpenAI-compatible HTTP Relay (`127.0.0.1:<port>/v1`)
 */
import { createRequestId, DEFAULT_BRIDGE_BASE_URL, MSG_TYPE } from '../protocol.js';
import {
  AsbCloudSync,
  AsbPersistentStore,
  type AsbSettings,
  type ModelQuotaReport,
} from '../quota-and-sync.js';

export type ConnectorChannel = 'host-webview' | 'browser-ext' | 'http-relay';

const ASB_WV_ID = 'asb_aistudio';
const AI_STUDIO_URL = 'https://aistudio.google.com/prompts/new_chat';
const CORE_SCRIPT_DEFAULT_URL = 'https://github.com/jiozhaoyue/AIStudioBridge/releases/latest/download/asb-aistudio-core.js';

const store = new AsbPersistentStore();
const cloudSync = new AsbCloudSync();

export function detectBestChannel(preferred: AsbSettings['preferredChannel'] = 'auto'): ConnectorChannel {
  const g = globalThis as any;
  if (preferred !== 'auto') return preferred;
  if (g.__HOST_BRIDGE__?.webview?.isSupported?.() && g.__HOST_BRIDGE__?.webview?.isEnabled?.()) {
    return 'host-webview';
  }
  if (g.__AISTUDIO_BRIDGE__) {
    return 'browser-ext';
  }
  return 'http-relay';
}

export async function probeChannel(settings: AsbSettings): Promise<{
  ok: boolean;
  channel: ConnectorChannel;
  detail: string;
  models?: string[];
  quota?: ModelQuotaReport;
}> {
  const ch = detectBestChannel(settings.preferredChannel);
  if (ch === 'host-webview') {
    const wv = (globalThis as any).__HOST_BRIDGE__?.webview;
    if (!wv?.isEnabled?.()) {
      return { ok: false, channel: ch, detail: '宿主多 WebView 能力未启用' };
    }
    return { ok: true, channel: ch, detail: '宿主多 WebView 原语已就绪' };
  }

  if (ch === 'browser-ext') {
    try {
      const res = await fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
      if (res.ok) {
        const data = await res.json();
        const models = Array.isArray(data?.data) ? data.data.map((m: any) => String(m?.id || String())).filter(Boolean) : [];
        return { ok: true, channel: ch, detail: "浏览器跨标签页桥就绪 (" + models.length + " 个可用模型)", models };
      }
    } catch {}
    return { ok: false, channel: ch, detail: '未检测到活动中的浏览器 ASB 扩展或油猴标签页' };
  }

  // HTTP Relay channel
  const base = (settings.relayUrl || 'http://127.0.0.1:3899/v1').replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (settings.relayKey) headers.Authorization = `Bearer ${settings.relayKey}`;
  try {
    const res = await fetch(`${base}/quota`, { headers });
    if (res.ok) {
      const quota = (await res.json()) as ModelQuotaReport;
      return {
        ok: true,
        channel: ch,
        detail: `中继在线 · ${quota.tierLabel} · ${quota.models.length} 模型`,
        quota,
      };
    }
    return { ok: false, channel: ch, detail: `中继返回 HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, channel: ch, detail: `中继不可达: ${err instanceof Error ? err.message : String(err)}` };
  }
}

let wvCoreReadyPromise: Promise<void> | null = null;
let wvCoreReady = false;

async function pingHostWebViewCore(timeoutMs = 1500): Promise<boolean> {
  const wv = (globalThis as any).__HOST_BRIDGE__?.webview;
  if (!wv?.isEnabled?.()) return false;
  const reqId = createRequestId();
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve(false);
    }, timeoutMs);
    const off = wv.onMessage(ASB_WV_ID, (msg: any) => {
      if (msg?.id !== reqId) return;
      clearTimeout(timer);
      off();
      resolve(msg?.type === MSG_TYPE.PONG && Boolean(msg?.ready));
    });
    void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.PING, id: reqId }).catch(() => {
      clearTimeout(timer);
      off();
      resolve(false);
    });
  });
}

export async function ensureHostWebViewCore(coreCodeOrUrl = CORE_SCRIPT_DEFAULT_URL): Promise<void> {
  const wv = (globalThis as any).__HOST_BRIDGE__?.webview;
  if (!wv?.isEnabled?.()) throw new Error('Host WebView capability is disabled');
  if (wvCoreReady && (await pingHostWebViewCore(1200))) {
    return;
  }
  if (wvCoreReadyPromise) return wvCoreReadyPromise;

  wvCoreReadyPromise = (async () => {
    wvCoreReady = false;
    await wv.open(ASB_WV_ID, AI_STUDIO_URL, { visible: false, userAgentMode: 'chrome', idleTimeoutMs: 10 * 60 * 1000 });

    let code: string;
    if (/^https?:\/\//i.test(coreCodeOrUrl)) {
      const hostFetch = (globalThis as any).__HOST_BRIDGE__?.fetch || globalThis.fetch;
      const res = await hostFetch(coreCodeOrUrl);
      if (!res?.ok) {
        throw new Error(`Failed to fetch core script (${res?.status || 'network error'}): ${coreCodeOrUrl}`);
      }
      code = await res.text();
    } else {
      code = coreCodeOrUrl;
    }

    // Retry handshake-verified injection until the child WebView commits navigation
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        await wv.injectScript(ASB_WV_ID, `if (!window.__ASB_CORE__) {\n${code}\n}`);
        if (await pingHostWebViewCore(1500)) {
          wvCoreReady = true;
          return;
        }
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    throw new Error(
      `Host WebView core handshake failed after retries${lastErr ? `: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}` : ''}`,
    );
  })();

  try {
    await wvCoreReadyPromise;
  } finally {
    wvCoreReadyPromise = null;
  }
}

let wvFetchInterceptorInstalled = false;

export function installHostWebViewFetchInterceptor(): void {
  if (wvFetchInterceptorInstalled || typeof globalThis.fetch !== 'function') return;
  wvFetchInterceptorInstalled = true;
  const origFetch = globalThis.fetch.bind(globalThis);
  const isBridgeUrl = (u: string) =>
    /^https?:\/\/aistudiobridge\.invalid\/v1\//i.test(u);

  globalThis.fetch = async function asbHostWvFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const g = globalThis as any;
    const wv = g.__HOST_BRIDGE__?.webview;
    if (
      !isBridgeUrl(urlStr) ||
      !wv?.isSupported?.() ||
      !wv?.isEnabled?.() ||
      g.__AISTUDIO_BRIDGE__
    ) {
      return origFetch(input, init);
    }

    try {
      await ensureHostWebViewCore();
    } catch (err) {
      console.error('[tavern-connector] Host WebView core init failed:', err);
      return new Response(JSON.stringify({
        error: { message: 'Host WebView core initialization failed' },
      }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    }
    const reqId = createRequestId();
    const pathname = new URL(urlStr).pathname;

    if (pathname.endsWith('/models')) {
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error('Multi-WebView /v1/models timed out'));
        }, 20_000);
        const off = wv.onMessage(ASB_WV_ID, (msg: any) => {
          if (msg?.id !== reqId) return;
          clearTimeout(timer);
          off();
          if (msg.type === MSG_TYPE.DONE) {
            const list = Array.isArray(msg.data)
              ? msg.data.map((m: any) => ({
                  id: String(m?.id || m).replace(/^models\//, ''),
                  object: 'model',
                  owned_by: 'google-aistudio',
                }))
              : [];
            resolve(new Response(JSON.stringify({ object: 'list', data: list }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }));
          } else {
            resolve(new Response(JSON.stringify({ error: { message: msg.error || 'Models error' } }), {
              status: 502,
              headers: { 'Content-Type': 'application/json' },
            }));
          }
        });
        void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.LIST_MODELS, id: reqId });
      });
    }

    if (pathname.endsWith('/chat/completions')) {
      let body: Record<string, any> = {};
      try {
        const raw = typeof init?.body === 'string' ? init.body : '';
        body = raw ? JSON.parse(raw) : {};
      } catch {}
      const isStream = Boolean(body.stream);
      const model = String(body.model || 'gemini-2.5-pro');
      const created = Math.floor(Date.now() / 1000);

      if (isStream) {
        const encoder = new TextEncoder();
        let off: (() => void) | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            off = wv.onMessage(ASB_WV_ID, (msg: any) => {
              if (msg?.id !== reqId) return;
              if (msg.type === MSG_TYPE.CHUNK) {
                const delta: Record<string, unknown> = {};
                if (msg.delta) delta.content = msg.delta;
                if (msg.reasoning) delta.reasoning_content = msg.reasoning;
                if (msg.toolCall) {
                  delta.tool_calls = [{
                    index: msg.toolCall.index ?? 0,
                    id: msg.toolCall.id,
                    type: 'function',
                    function: { name: msg.toolCall.name, arguments: msg.toolCall.arguments || '{}' },
                  }];
                }
                const chunk = {
                  id: reqId,
                  object: 'chat.completion.chunk',
                  created,
                  model,
                  choices: [{ index: 0, delta, finish_reason: msg.finishReason || null }],
                  ...(msg.usage ? { usage: {
                    prompt_tokens: msg.usage.promptTokens ?? 0,
                    completion_tokens: msg.usage.completionTokens ?? 0,
                    total_tokens: msg.usage.totalTokens ?? 0,
                  } } : {}),
                };
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
              } else if (msg.type === MSG_TYPE.DONE) {
                off?.();
                controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                controller.close();
              } else if (msg.type === MSG_TYPE.ERROR) {
                off?.();
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: msg.error } })}\n\n`));
                controller.close();
              }
            });
            init?.signal?.addEventListener('abort', () => {
              off?.();
              void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.ABORT, id: reqId });
              try { controller.close(); } catch {}
            }, { once: true });
            void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.REQUEST, id: reqId, payload: body });
          },
          cancel() {
            off?.();
            void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.ABORT, id: reqId });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
        });
      }

      return new Promise<Response>((resolve) => {
        let accText = '';
        let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
        const off = wv.onMessage(ASB_WV_ID, (msg: any) => {
          if (msg?.id !== reqId) return;
          if (msg.type === MSG_TYPE.CHUNK) {
            if (msg.delta) accText += msg.delta;
            if (msg.usage) usage = msg.usage;
          } else if (msg.type === MSG_TYPE.DONE) {
            off();
            resolve(new Response(JSON.stringify({
              id: reqId,
              object: 'chat.completion',
              created,
              model,
              choices: [{ index: 0, message: { role: 'assistant', content: accText }, finish_reason: 'stop' }],
              usage: {
                prompt_tokens: usage.promptTokens,
                completion_tokens: usage.completionTokens,
                total_tokens: usage.totalTokens,
              },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          } else if (msg.type === MSG_TYPE.ERROR) {
            off();
            resolve(new Response(JSON.stringify({ error: { message: msg.error || 'WebView error' } }), {
              status: 502,
              headers: { 'Content-Type': 'application/json' },
            }));
          }
        });
        void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.REQUEST, id: reqId, payload: body });
      });
    }

    return origFetch(input, init);
  };
}

export async function queryQuotaViaWv(timeoutMs = 15_000): Promise<ModelQuotaReport> {
  const wv = (globalThis as any).__HOST_BRIDGE__?.webview;
  if (!wv?.isEnabled?.()) throw new Error('Host WebView capability is disabled');
  const id = createRequestId();
  return new Promise<ModelQuotaReport>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error('Multi-WebView quota query timed out'));
    }, timeoutMs);
    const off = wv.onMessage(ASB_WV_ID, (msg: any) => {
      if (msg?.id !== id) return;
      if (msg.type === MSG_TYPE.DONE) {
        clearTimeout(timer);
        off();
        resolve(msg.data as ModelQuotaReport);
      } else if (msg.type === MSG_TYPE.ERROR) {
        clearTimeout(timer);
        off();
        reject(new Error(msg.error || 'Quota query error'));
      }
    });
    void wv.postMessage(ASB_WV_ID, { type: MSG_TYPE.GET_QUOTA, id });
  });
}

export function syncModelsToTavernOpenAI(models: string[], baseUrl: string, apiKey: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const urlInput = document.querySelector<HTMLInputElement>('#custom_api_url_text, input[name="custom_url"]');
    if (urlInput && baseUrl) {
      urlInput.value = baseUrl;
      urlInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const keyInput = document.querySelector<HTMLInputElement>('#api_key_custom');
    if (keyInput && apiKey) {
      keyInput.value = apiKey;
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const modelSelect = document.querySelector<HTMLSelectElement>('#model_custom_select');
    if (modelSelect && models.length > 0) {
      const current = modelSelect.value;
      modelSelect.innerHTML = '';
      for (const m of models) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        modelSelect.appendChild(opt);
      }
      if (models.includes(current)) modelSelect.value = current;
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
  } catch {}
  return false;
}

const PANEL_ID = 'asb_tavern_connector_panel';

const PANEL_STYLE_ID = "asb_tavern_connector_style";
function ensureConnectorStyle(): void {
  if (typeof document === "undefined" || document.getElementById(PANEL_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PANEL_STYLE_ID;
  style.textContent = "#asb_tavern_connector_panel.asb-connector-card { background:#161b22; color:#e6edf3; border:1px solid #2b3446; border-radius:10px; padding:12px 14px; margin:10px 0; font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; }\n#asb_tavern_connector_panel .asb-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; gap:8px; }\n#asb_tavern_connector_panel .asb-title-wrap { display:flex; align-items:center; gap:8px; }\n#asb_tavern_connector_panel .asb-dot { width:9px; height:9px; border-radius:50%; background:#d29922; box-shadow:0 0 8px rgba(210,153,34,0.55); display:inline-block; flex-shrink:0; }\n#asb_tavern_connector_panel .asb-dot[data-state=ok] { background:#3fb950; box-shadow:0 0 8px rgba(63,185,80,0.6); }\n#asb_tavern_connector_panel .asb-dot[data-state=err] { background:#f85149; box-shadow:0 0 8px rgba(248,81,73,0.6); }\n#asb_tavern_connector_panel .asb-badge { font-size:11px; color:#a5d6ff; background:#0d1117; border:1px solid #2b3446; border-radius:999px; padding:1px 8px; }\n#asb_tavern_connector_panel .asb-toggle { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:#8b949e; cursor:pointer; }\n#asb_tavern_connector_panel .asb-row { display:flex; align-items:center; gap:8px; margin-top:8px; flex-wrap:wrap; }\n#asb_tavern_connector_panel .asb-row > input, #asb_tavern_connector_panel .asb-row > select { flex:1 1 140px; min-width:120px; background:#0d1117; color:#e6edf3; border:1px solid #2b3446; border-radius:6px; padding:6px 8px; font-size:12px; }\n#asb_tavern_connector_panel .asb-row > button { background:#1f6feb; color:#ffffff; border:1px solid #388bfd; border-radius:6px; padding:6px 10px; font-size:12px; cursor:pointer; white-space:nowrap; }\n#asb_tavern_connector_panel .asb-status { margin-top:8px; font-size:12px; color:#8b949e; }\n#asb_tavern_connector_panel .asb-status[data-state=ok] { color:#3fb950; }\n#asb_tavern_connector_panel .asb-status[data-state=err] { color:#f85149; }\n#asb_tavern_connector_panel .asb-quota { margin-top:6px; font-size:12px; color:#c9d1d9; display:flex; flex-direction:column; gap:3px; }\n#asb_tavern_connector_panel .asb-sync-details { margin-top:10px; padding-top:8px; border-top:1px solid #2b3446; }\n#asb_tavern_connector_panel .asb-sync-details summary { cursor:pointer; font-size:12px; color:#8b949e; }";
  document.head.appendChild(style);
}

export async function mountConnectorUi(): Promise<void> {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PANEL_ID)) return;

  ensureConnectorStyle();
  await store.init();
  const settings = store.getSnapshot().settings;

  const container =
    document.getElementById('extensions_settings') ||
    document.getElementById('extensions_settings2') ||
    document.getElementById('user-settings-block-content') ||
    document.body;
  if (!container) return;

  const root = document.createElement('div');
  root.id = PANEL_ID;
  root.className = 'asb-connector-card';
  root.innerHTML = `
    <div class="asb-header">
      <div class="asb-title-wrap"><span id="asb_status_dot" class="asb-dot"></span><strong>AIStudioBridge</strong><span id="asb_channel_badge" class="asb-badge"></span></div>
      <label class="asb-toggle"><input id="asb_enabled" type="checkbox" ${settings.connectorEnabled ? 'checked' : ''} /> 启用</label>
    </div>
    <div class="asb-row">
      <select id="asb_channel" class="text_pole">
        <option value="auto" ${settings.preferredChannel === 'auto' ? 'selected' : ''}>自动探测通道</option>
        <option value="host-webview" ${settings.preferredChannel === 'host-webview' ? 'selected' : ''}>宿主多 WebView</option>
        <option value="browser-ext" ${settings.preferredChannel === 'browser-ext' ? 'selected' : ''}>真实浏览器跨标签页</option>
        <option value="http-relay" ${settings.preferredChannel === 'http-relay' ? 'selected' : ''}>本地/局域网 OpenAI 中继</option>
      </select>
      <button id="asb_probe_btn" class="menu_button" type="button">一键探活 & 查额度</button>
    </div>
    <div class="asb-row">
      <input id="asb_relay_url" class="text_pole" type="url" value="${settings.relayUrl}" placeholder="http://127.0.0.1:3899/v1" />
      <input id="asb_relay_key" class="text_pole" type="password" value="${settings.relayKey}" placeholder="Relay Key (可选)" />
    </div>
    <div id="asb_status" class="asb-status">待探活</div>
    <div id="asb_quota_box" class="asb-quota"></div>
    <details class="asb-sync-details">
      <summary>云同步（WebDAV / GitHub Gist）</summary>
      <div class="asb-row">
        <select id="asb_sync_provider" class="text_pole">
          <option value="none" ${settings.cloudSync.provider === 'none' ? 'selected' : ''}>关闭云同步</option>
          <option value="webdav" ${settings.cloudSync.provider === 'webdav' ? 'selected' : ''}>WebDAV</option>
          <option value="gist" ${settings.cloudSync.provider === 'gist' ? 'selected' : ''}>GitHub Gist</option>
        </select>
        <button id="asb_sync_now" class="menu_button" type="button">立即同步</button>
      </div>
      <div class="asb-row">
        <input id="asb_webdav_url" class="text_pole" type="url" value="${settings.cloudSync.webdavUrl}" placeholder="WebDAV JSON 文件完整 URL" />
      </div>
      <div class="asb-row">
        <input id="asb_webdav_user" class="text_pole" type="text" value="${settings.cloudSync.webdavUsername}" placeholder="WebDAV 用户名" />
        <input id="asb_webdav_pass" class="text_pole" type="password" value="${settings.cloudSync.webdavPassword}" placeholder="WebDAV 密码" />
      </div>
      <div class="asb-row">
        <input id="asb_gist_id" class="text_pole" type="text" value="${settings.cloudSync.gistId}" placeholder="Gist ID（留空自动创建）" />
        <input id="asb_gist_token" class="text_pole" type="password" value="${settings.cloudSync.gistToken}" placeholder="GitHub Token (gist scope)" />
      </div>
    </details>
  `;
  container.appendChild(root);

  const readForm = (): Partial<AsbSettings> => ({
    connectorEnabled: (root.querySelector('#asb_enabled') as HTMLInputElement).checked,
    preferredChannel: (root.querySelector('#asb_channel') as HTMLSelectElement).value as AsbSettings['preferredChannel'],
    relayUrl: (root.querySelector('#asb_relay_url') as HTMLInputElement).value.trim(),
    relayKey: (root.querySelector('#asb_relay_key') as HTMLInputElement).value.trim(),
    cloudSync: {
      ...store.getSnapshot().settings.cloudSync,
      provider: (root.querySelector('#asb_sync_provider') as HTMLSelectElement).value as any,
      webdavUrl: (root.querySelector('#asb_webdav_url') as HTMLInputElement).value.trim(),
      webdavUsername: (root.querySelector('#asb_webdav_user') as HTMLInputElement).value.trim(),
      webdavPassword: (root.querySelector('#asb_webdav_pass') as HTMLInputElement).value,
      gistId: (root.querySelector('#asb_gist_id') as HTMLInputElement).value.trim(),
      gistToken: (root.querySelector('#asb_gist_token') as HTMLInputElement).value.trim(),
    },
  });

  const statusEl = root.querySelector("#asb_status") as HTMLElement;
  const quotaEl = root.querySelector("#asb_quota_box") as HTMLElement;
  const dotEl = root.querySelector("#asb_status_dot") as HTMLElement;
  const badgeEl = root.querySelector("#asb_channel_badge") as HTMLElement;
  badgeEl.textContent = detectBestChannel(settings.preferredChannel);

  root.querySelector("#asb_probe_btn")?.addEventListener("click", async () => {
    const saved = await store.updateSettings(readForm());
    statusEl.dataset.state = "";
    dotEl.dataset.state = "";
    statusEl.textContent = "探活中…";
    const res = await probeChannel(saved);
    badgeEl.textContent = res.channel;
    dotEl.dataset.state = res.ok ? "ok" : "err";
    statusEl.dataset.state = res.ok ? "ok" : "err";
    statusEl.textContent = "[" + res.channel + "] " + res.detail;
    if (res.quota) {
      const rows = res.quota.models.map((m) => "<div>" + m.id + ": 今日 " + m.todayRequests + "次/" + m.todayTokens + "tok · 累计 " + m.totalRequests + "次/" + m.totalTokens + "tok</div>").join("");
      quotaEl.innerHTML = "<div>等级: " + res.quota.tierLabel + " | 今日合计: " + res.quota.summary.todayRequests + "次 / " + res.quota.summary.todayTokens + "tok</div>" + rows;
      if (saved.autoSyncModels) syncModelsToTavernOpenAI(res.quota.models.map((m) => m.id), saved.relayUrl, saved.relayKey);
    } else if (res.ok && res.channel === "browser-ext" && saved.autoSyncModels) {
      syncModelsToTavernOpenAI(res.models || [], DEFAULT_BRIDGE_BASE_URL, "asb-local");
    }
  });

  root.querySelector('#asb_sync_now')?.addEventListener('click', async () => {
    const saved = await store.updateSettings(readForm());
    statusEl.textContent = '云同步中…';
    try {
      const r = await cloudSync.sync(store, saved.cloudSync);
      if (r.gistId) (root.querySelector('#asb_gist_id') as HTMLInputElement).value = r.gistId;
      statusEl.textContent = `云同步完成（${r.pulled ? '已拉取合并并推送' : '已推送'}）`;
    } catch (err) {
      statusEl.textContent = `云同步失败: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
}

const connectorApi = {
  version: '1.0.0',
  store,
  cloudSync,
  detectBestChannel,
  probeChannel,
  ensureHostWebViewCore,
  installHostWebViewFetchInterceptor,
  queryQuotaViaWv,
  syncModelsToTavernOpenAI,
  mountConnectorUi,
};

(globalThis as any).__ASB_CONNECTOR__ = connectorApi;
installHostWebViewFetchInterceptor();
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void mountConnectorUi());
  } else {
    void mountConnectorUi();
  }
}
export default connectorApi;
