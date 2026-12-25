/**
 * AIStudioBridge All-Tavern Isomorphic Connector.
 * Works as BOTH a TavernHelper script (StageDog/tavern_helper_template compatible)
 * and a standard SillyTavern UI extension — zero changes to any Tavern core.
 *
 * Auto-adapts 3 channels:
 * 1. PureLuker App (`window.__PURELUKER_WV__`) — on-demand secondary AI Studio WebView + core injection
 * 2. Real Browser (PL / PT / ST / Luker Web & Single-File HTML) — cross-tab MV3/Userscript ASB
 * 3. Third-Party Shells (Luker APK / TauriTavern / ST-Ctrl / Desktop ST) — OpenAI HTTP Relay (`127.0.0.1:<port>/v1`)
 */
import { createRequestId, DEFAULT_BRIDGE_BASE_URL, MSG_TYPE } from '../protocol.js';
import {
  AsbCloudSync,
  AsbPersistentStore,
  type AsbSettings,
  type ModelQuotaReport,
} from '../quota-and-sync.js';

export type ConnectorChannel = 'pureluker-wv' | 'browser-ext' | 'http-relay';

const ASB_WV_ID = 'asb_aistudio';
const AI_STUDIO_URL = 'https://aistudio.google.com/prompts/new_chat';
const CORE_SCRIPT_DEFAULT_URL = 'https://cdn.jsdelivr.net/gh/jiozhaoyue/AIStudioBridge@main/dist/asb-aistudio-core.js';

const store = new AsbPersistentStore();
const cloudSync = new AsbCloudSync();

export function detectBestChannel(preferred: AsbSettings['preferredChannel'] = 'auto'): ConnectorChannel {
  const g = globalThis as any;
  if (preferred !== 'auto') return preferred;
  if (g.__PURELUKER_WV__?.isSupported?.() && g.__PURELUKER_WV__?.isEnabled?.()) {
    return 'pureluker-wv';
  }
  if (g.__AISTUDIO_BRIDGE_ACTIVE__ || g.__ASB_PAGE_BRIDGE__) {
    return 'browser-ext';
  }
  return 'http-relay';
}

export async function probeChannel(settings: AsbSettings): Promise<{
  ok: boolean;
  channel: ConnectorChannel;
  detail: string;
  quota?: ModelQuotaReport;
}> {
  const ch = detectBestChannel(settings.preferredChannel);
  if (ch === 'pureluker-wv') {
    const wv = (globalThis as any).__PURELUKER_WV__;
    if (!wv?.isEnabled?.()) {
      return { ok: false, channel: ch, detail: 'PureLuker Multi-WebView 未启用' };
    }
    return { ok: true, channel: ch, detail: 'PureLuker Multi-WebView 原语已就绪' };
  }

  if (ch === 'browser-ext') {
    try {
      const res = await fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
      if (res.ok) {
        const data = await res.json();
        return { ok: true, channel: ch, detail: `浏览器跨标签页桥就绪 (${data?.data?.length || 0} 个可用模型)` };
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

export async function ensurePureLukerWvCore(coreCodeOrUrl = CORE_SCRIPT_DEFAULT_URL): Promise<void> {
  const wv = (globalThis as any).__PURELUKER_WV__;
  if (!wv?.isEnabled?.()) throw new Error('PureLuker Multi-WebView is disabled');
  await wv.open(ASB_WV_ID, AI_STUDIO_URL, { visible: false, userAgentMode: 'chrome', idleTimeoutMs: 10 * 60 * 1000 });
  const loader = /^https?:\/\//i.test(coreCodeOrUrl)
    ? `if (!window.__ASB_CORE__) { fetch(${JSON.stringify(coreCodeOrUrl)}).then(r=>r.text()).then(c=>eval(c)); }`
    : coreCodeOrUrl;
  await wv.injectScript(ASB_WV_ID, loader);
}

export async function queryQuotaViaWv(timeoutMs = 15_000): Promise<ModelQuotaReport> {
  const wv = (globalThis as any).__PURELUKER_WV__;
  if (!wv?.isEnabled?.()) throw new Error('PureLuker Multi-WebView is disabled');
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

export async function mountConnectorUi(): Promise<void> {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PANEL_ID)) return;

  await store.init();
  const settings = store.getSnapshot().settings;

  const container =
    document.getElementById('extensions_settings') ||
    document.getElementById('extensions_settings2') ||
    document.body;
  if (!container) return;

  const root = document.createElement('div');
  root.id = PANEL_ID;
  root.className = 'asb-connector-card';
  root.innerHTML = `
    <div class="asb-header">
      <strong>AIStudioBridge 连接器</strong>
      <label class="asb-toggle"><input id="asb_enabled" type="checkbox" ${settings.connectorEnabled ? 'checked' : ''} /> 启用</label>
    </div>
    <div class="asb-row">
      <select id="asb_channel" class="text_pole">
        <option value="auto" ${settings.preferredChannel === 'auto' ? 'selected' : ''}>自动探测通道</option>
        <option value="pureluker-wv" ${settings.preferredChannel === 'pureluker-wv' ? 'selected' : ''}>PureLuker 多 WebView</option>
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

  const statusEl = root.querySelector('#asb_status')!;
  const quotaEl = root.querySelector('#asb_quota_box')!;

  root.querySelector('#asb_probe_btn')?.addEventListener('click', async () => {
    const saved = await store.updateSettings(readForm());
    statusEl.textContent = '探活中…';
    const res = await probeChannel(saved);
    statusEl.textContent = `[${res.channel}] ${res.detail}`;
    if (res.quota) {
      const rows = res.quota.models
        .map((m) => `<div>${m.id}: 今日 ${m.todayRequests}次/${m.todayTokens}tok · 累计 ${m.totalRequests}次/${m.totalTokens}tok</div>`)
        .join('');
      quotaEl.innerHTML = `<div>等级: ${res.quota.tierLabel} | 今日合计: ${res.quota.summary.todayRequests}次 / ${res.quota.summary.todayTokens}tok</div>${rows}`;
      if (saved.autoSyncModels) {
        syncModelsToTavernOpenAI(res.quota.models.map((m) => m.id), saved.relayUrl, saved.relayKey);
      }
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
  ensurePureLukerWvCore,
  queryQuotaViaWv,
  syncModelsToTavernOpenAI,
  mountConnectorUi,
};

(globalThis as any).__ASB_CONNECTOR__ = connectorApi;
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void mountConnectorUi());
  } else {
    void mountConnectorUi();
  }
}
export default connectorApi;
