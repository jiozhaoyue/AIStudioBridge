import { attachIsolatedPageRelay } from '../page-bridge-channel.js';
import { BridgeMessageSchema, MSG_TYPE, type BridgeMessage } from '../protocol.js';

let port: chrome.runtime.Port | null = null;
const replyMap = new Map<string, (msg: BridgeMessage) => void>();

function ensurePort(): chrome.runtime.Port {
  if (port) return port;
  const connected = chrome.runtime.connect({ name: 'aistudio-client' });
  connected.onMessage.addListener((rawMsg: unknown) => {
    const parsed = BridgeMessageSchema.safeParse(rawMsg);
    if (!parsed.success) return;
    const msg = parsed.data;
    const reply = replyMap.get(msg.id);
    if (!reply) return;
    reply(msg);
    if (msg.type === MSG_TYPE.PONG || msg.type === MSG_TYPE.DONE || msg.type === MSG_TYPE.ERROR) {
      replyMap.delete(msg.id);
    }
  });
  connected.onDisconnect.addListener(() => {
    port = null;
    for (const [id, reply] of replyMap.entries()) {
      reply({ type: MSG_TYPE.ERROR, id, error: 'MV3 background port disconnected' });
    }
    replyMap.clear();
  });
  port = connected;
  return connected;
}

attachIsolatedPageRelay({
  onFromPage(message, reply) {
    if (message.type !== MSG_TYPE.ABORT) {
      replyMap.set(message.id, reply);
    }
    try {
      ensurePort().postMessage(message);
    } catch (err) {
      replyMap.delete(message.id);
      reply({
        type: MSG_TYPE.ERROR,
        id: message.id,
        error: err instanceof Error ? err.message : 'Failed to reach MV3 background worker',
      });
    }
  },
});
