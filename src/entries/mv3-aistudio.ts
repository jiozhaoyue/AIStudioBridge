import { parseBridgeMessage, MSG_TYPE, createRequestId } from '../protocol.js';
import {
  AIStudioRpcEngine,
  getCachedWaaProof,
  installWaaProofCapture,
  setCachedWaaProof,
  setCapturedApiKey,
  setCapturedHeaders,
} from '../aistudio-rpc.js';
import { installAIStudioEnhancer, startTabKeepAlive } from '../keepalive.js';
import { AsbPersistentStore, AsbCloudSync, buildModelQuotaReport } from '../quota-and-sync.js';

const persistentStore = new AsbPersistentStore();
const persistentSync = new AsbCloudSync();

installWaaProofCapture();

const pendingMainWaa = new Map<string, (proof: string | null) => void>();

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window || ev.origin !== window.location.origin) return;
  const d = ev.data as {
    __asbMainCapture?: boolean;
    __asbWaaProofResult?: boolean;
    reqId?: string;
    apiKey?: string | null;
    visitId?: string | null;
    extBin?: string | null;
    g1Tier?: string | null;
    waaProof?: string | null;
  } | null;
  if (!d) return;
  if (d.__asbMainCapture) {
    if (d.apiKey) setCapturedApiKey(d.apiKey);
    setCapturedHeaders({
      visitId: d.visitId ?? undefined,
      extBin: d.extBin ?? undefined,
      g1Tier: d.g1Tier ?? undefined,
    });
    if (d.waaProof) setCachedWaaProof(d.waaProof);
    return;
  }
  if (d.__asbWaaProofResult && d.reqId) {
    const resolve = pendingMainWaa.get(d.reqId);
    if (resolve) {
      pendingMainWaa.delete(d.reqId);
      if (d.waaProof) setCachedWaaProof(d.waaProof);
      resolve(d.waaProof || null);
    }
  }
});
window.postMessage({ __asbMainPing: true }, window.location.origin);

function acquireWaaProofFromMain(bindingText: string): Promise<string | null> {
  return new Promise((resolve) => {
    const reqId = createRequestId();
    const timer = setTimeout(() => {
      pendingMainWaa.delete(reqId);
      resolve(null);
    }, 11_000);
    pendingMainWaa.set(reqId, (proof) => {
      clearTimeout(timer);
      resolve(proof);
    });
    window.postMessage(
      { __asbAcquireWaaProof: true, reqId, bindingText, timeoutMs: 10_000 },
      window.location.origin,
    );
  });
}

const rpc = new AIStudioRpcEngine({ acquireWaaProof: acquireWaaProofFromMain });
const controllers = new Map<string, AbortController>();

let port: chrome.runtime.Port | null = null;
let reconnectDelayMs = 500;

function safePost(message: unknown): void {
  try {
    port?.postMessage(message);
  } catch {
    // Port may be reconnecting
  }
}

const keepAlive = startTabKeepAlive({
  onHeartbeat: () => {
    if (!port) connectHostPort();
  },
});
const enhancer = installAIStudioEnhancer({ keepAlive, getWaaProof: getCachedWaaProof });

function connectHostPort(): void {
  try {
    const p = chrome.runtime.connect({ name: 'aistudio-host' });
    port = p;
    reconnectDelayMs = 500;

    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      const delay = reconnectDelayMs;
      reconnectDelayMs = Math.min(reconnectDelayMs * 2, 10_000);
      setTimeout(connectHostPort, delay);
    });

    p.onMessage.addListener(async (rawMsg: unknown) => {
      const msg = parseBridgeMessage(rawMsg);
      if (!msg) return;

      if (msg.type === MSG_TYPE.PING) {
        safePost({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-mv3' });
        return;
      }
      if (msg.type === MSG_TYPE.ABORT) {
        controllers.get(msg.id)?.abort();
        controllers.delete(msg.id);
        return;
      }
      if (msg.type === MSG_TYPE.GET_QUOTA) {
        try {
          await persistentStore.init();
          const q = await rpc.getAccountQuota();
          const report = buildModelQuotaReport(q.benefitTier, q.models, persistentStore.getSnapshot(), q.queriedAt);
          safePost({ type: MSG_TYPE.DONE, id: msg.id, data: report });
        } catch (err) {
          safePost({ type: MSG_TYPE.ERROR, id: msg.id, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      if (msg.type === MSG_TYPE.LIST_MODELS) {
        try {
          const models = await rpc.listModels();
          safePost({ type: MSG_TYPE.DONE, id: msg.id, data: models });
        } catch (err) {
          safePost({
            type: MSG_TYPE.ERROR,
            id: msg.id,
            error: String((err as Error).message || err),
          });
        }
        return;
      }
      if (msg.type === MSG_TYPE.REQUEST) {
        const ctrl = new AbortController();
        controllers.set(msg.id, ctrl);
        try {
          await rpc.streamGenerate(msg.payload, {
            signal: ctrl.signal,
            onDelta: (delta) => safePost({ type: MSG_TYPE.CHUNK, id: msg.id, delta }),
            onEvent: (ev) => {
              if (ev.kind === 'thought') {
                safePost({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', reasoning: ev.text });
              } else if (ev.kind === 'tool_call') {
                safePost({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', toolCall: ev.toolCall });
              } else if (ev.kind === 'usage') {
                safePost({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', usage: ev.usage });
              } else if (ev.kind === 'finish') {
                safePost({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', finishReason: ev.reason });
              }
            },
          });
          safePost({ type: MSG_TYPE.DONE, id: msg.id });
          enhancer.notifyRequestDone();
        } catch (err) {
          safePost({
            type: MSG_TYPE.ERROR,
            id: msg.id,
            error: String((err as Error).message || err),
          });
        } finally {
          controllers.delete(msg.id);
        }
      }
    });
  } catch {
    setTimeout(connectHostPort, reconnectDelayMs);
  }
}

connectHostPort();
