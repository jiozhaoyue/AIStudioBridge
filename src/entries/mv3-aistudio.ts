import { parseBridgeMessage, MSG_TYPE } from '../protocol.js';
import { AIStudioRpcEngine, getCachedWaaProof, installWaaProofCapture } from '../aistudio-rpc.js';
import { installAIStudioEnhancer, startTabKeepAlive } from '../keepalive.js';

installWaaProofCapture();
const rpc = new AIStudioRpcEngine();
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
    // Keep MV3 service worker awake by sending a lightweight ping over the active port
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
