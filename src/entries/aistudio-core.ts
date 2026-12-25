/**
 * MV3-free AI Studio Pure Page Core (`dist/asb-aistudio-core.js`).
 * Zero `chrome.*` dependencies; injectable into any WebView (PureLuker Multi-WebView)
 * or Tampermonkey userscript on `https://aistudio.google.com/*`.
 */
import { MSG_TYPE, parseBridgeMessage, type BridgeMessage } from '../protocol.js';
import {
  AIStudioRpcEngine,
  acquireWaaProofViaPage,
  getCachedWaaProof,
  installWaaProofCapture,
} from '../aistudio-rpc.js';
import {
  AsbCloudSync,
  AsbPersistentStore,
  buildModelQuotaReport,
  type AsbCloudSyncConfig,
  type ModelQuotaReport,
} from '../quota-and-sync.js';

installWaaProofCapture();

const store = new AsbPersistentStore();
const cloudSync = new AsbCloudSync();
const controllers = new Map<string, AbortController>();

const rpc = new AIStudioRpcEngine({
  acquireWaaProof: (bindingText) => acquireWaaProofViaPage(bindingText),
});

async function getQuota(): Promise<ModelQuotaReport> {
  await store.init();
  const q = await rpc.getAccountQuota();
  return buildModelQuotaReport(q.benefitTier, q.models, store.getSnapshot(), q.queriedAt);
}

async function handleBridgeMessage(rawMsg: unknown, emit: (msg: unknown) => void): Promise<void> {
  const msg: BridgeMessage | null = parseBridgeMessage(rawMsg);
  if (!msg) return;

  if (msg.type === MSG_TYPE.PING) {
    emit({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-core' });
    return;
  }

  if (msg.type === MSG_TYPE.ABORT) {
    controllers.get(msg.id)?.abort();
    controllers.delete(msg.id);
    return;
  }

  if (msg.type === MSG_TYPE.LIST_MODELS) {
    try {
      const models = await rpc.listModels();
      emit({ type: MSG_TYPE.DONE, id: msg.id, data: models });
    } catch (err) {
      emit({ type: MSG_TYPE.ERROR, id: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === MSG_TYPE.GET_QUOTA) {
    try {
      const report = await getQuota();
      emit({ type: MSG_TYPE.DONE, id: msg.id, data: report });
    } catch (err) {
      emit({ type: MSG_TYPE.ERROR, id: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === MSG_TYPE.COUNT_TOKENS) {
    try {
      const data = await rpc.countTokens(msg.payload);
      emit({ type: MSG_TYPE.DONE, id: msg.id, data });
    } catch (err) {
      emit({ type: MSG_TYPE.ERROR, id: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === MSG_TYPE.REQUEST) {
    const ac = new AbortController();
    controllers.set(msg.id, ac);
    let lastUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    try {
      await rpc.streamGenerate(msg.payload, {
        signal: ac.signal,
        onDelta: (delta) => {
          emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta });
        },
        onEvent: (ev) => {
          if (ev.kind === 'thought') {
            emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', reasoning: ev.text });
          } else if (ev.kind === 'tool_call') {
            emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', toolCall: ev.toolCall });
          } else if (ev.kind === 'usage') {
            lastUsage = ev.usage;
            emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', usage: ev.usage });
          } else if (ev.kind === 'finish') {
            emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', finishReason: ev.reason });
          }
        },
      });
      await store.recordUsage({
        model: msg.payload.model || 'gemini-2.5-pro',
        promptTokens: lastUsage.promptTokens,
        completionTokens: lastUsage.completionTokens,
        totalTokens: lastUsage.totalTokens,
      });
      if (store.getSnapshot().settings.cloudSync.autoSync) {
        void cloudSync.sync(store).catch(() => {});
      }
      emit({ type: MSG_TYPE.DONE, id: msg.id });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await store.recordUsage({
        model: msg.payload.model || 'gemini-2.5-pro',
        error: errMsg,
      }).catch(() => {});
      emit({ type: MSG_TYPE.ERROR, id: msg.id, error: errMsg });
    } finally {
      controllers.delete(msg.id);
    }
  }
}

// Auto-bind to PureLuker Multi-WebView host channel when running inside a secondary WebView
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pureluker-wv-host-message', (ev: Event) => {
    const raw = (ev as CustomEvent)?.detail;
    let parsed = raw;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw); } catch {}
    }
    const postToHost = (globalThis as any).__PURELUKER_WV_POST_TO_HOST__;
    if (typeof postToHost === 'function') {
      void handleBridgeMessage(parsed, (out) => postToHost(JSON.stringify(out)));
    }
  });
}

let activeRelayWs: WebSocket | null = null;

function connectRelay(wsUrl: string, token?: string): WebSocket {
  if (activeRelayWs) {
    try { activeRelayWs.close(); } catch {}
  }
  const url = token ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : wsUrl;
  const ws = new WebSocket(url);
  activeRelayWs = ws;
  ws.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(String(ev.data || ''));
      void handleBridgeMessage(parsed, (out) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(out));
      });
    } catch {}
  };
  return ws;
}

const coreApi = {
  version: '1.0.0',
  rpc,
  store,
  cloudSync,
  getQuota,
  getWaaProof: getCachedWaaProof,
  handleMessage: handleBridgeMessage,
  connectRelay,
  syncCloud: (cfg?: AsbCloudSyncConfig) => cloudSync.sync(store, cfg),
};

(globalThis as any).__ASB_CORE__ = coreApi;
export default coreApi;
