import { parseBridgeMessage, MSG_TYPE } from '../protocol.js';
import { AIStudioRpcEngine, installWaaProofCapture } from '../aistudio-rpc.js';

installWaaProofCapture();
const rpc = new AIStudioRpcEngine();
const port = chrome.runtime.connect({ name: 'aistudio-host' });
const controllers = new Map<string, AbortController>();

port.onMessage.addListener(async (rawMsg: unknown) => {
  const msg = parseBridgeMessage(rawMsg);
  if (!msg) return;

  if (msg.type === MSG_TYPE.PING) {
    port.postMessage({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-mv3' });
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
      port.postMessage({ type: MSG_TYPE.DONE, id: msg.id, data: models });
    } catch (err) {
      port.postMessage({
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
        onDelta: (delta) => port.postMessage({ type: MSG_TYPE.CHUNK, id: msg.id, delta }),
      });
      port.postMessage({ type: MSG_TYPE.DONE, id: msg.id });
    } catch (err) {
      port.postMessage({
        type: MSG_TYPE.ERROR,
        id: msg.id,
        error: String((err as Error).message || err),
      });
    } finally {
      controllers.delete(msg.id);
    }
  }
});
