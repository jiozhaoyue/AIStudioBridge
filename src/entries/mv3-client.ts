import {
  BridgeMessageSchema,
  MSG_TYPE,
  createRequestId,
  formatOpenAICompletion,
  formatOpenAISSEChunk,
  type BridgeMessage,
  type OpenAIChatRequest,
} from '../protocol.js';

const port = chrome.runtime.connect({ name: 'aistudio-client' });
const pending = new Map<string, { onMessage: (msg: BridgeMessage) => void }>();

port.onMessage.addListener((rawMsg: unknown) => {
  const parsed = BridgeMessageSchema.safeParse(rawMsg);
  if (!parsed.success) return;
  pending.get(parsed.data.id)?.onMessage(parsed.data);
});

const bridge = {
  ping(timeoutMs = 2000): Promise<{ ready: boolean; host?: string }> {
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
            resolve({ ready: msg.ready, host: msg.host });
          }
        },
      });
      port.postMessage({ type: MSG_TYPE.PING, id });
    });
  },

  chatCompletions(
    payload: OpenAIChatRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<Response> {
    const id = createRequestId();
    const model = payload.model || 'gemini-2.5-pro';
    options.signal?.addEventListener(
      'abort',
      () => port.postMessage({ type: MSG_TYPE.ABORT, id }),
      { once: true },
    );

    if (payload.stream) {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          pending.set(id, {
            onMessage(msg) {
              if (msg.type === MSG_TYPE.CHUNK) {
                controller.enqueue(
                  enc.encode(formatOpenAISSEChunk({ id, model, deltaText: msg.delta })),
                );
              } else if (msg.type === MSG_TYPE.DONE) {
                controller.enqueue(
                  enc.encode(formatOpenAISSEChunk({ id, model, finishReason: 'stop' })),
                );
                controller.enqueue(enc.encode('data: [DONE]\n\n'));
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
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
      );
    }

    return new Promise<Response>((resolve, reject) => {
      let full = '';
      pending.set(id, {
        onMessage(msg) {
          if (msg.type === MSG_TYPE.CHUNK) {
            full += msg.delta;
          } else if (msg.type === MSG_TYPE.DONE) {
            pending.delete(id);
            resolve(
              new Response(JSON.stringify(formatOpenAICompletion({ id, model, content: full })), {
                status: 200,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
              }),
            );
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

(globalThis as Record<string, unknown>).__AISTUDIO_BRIDGE__ = bridge;
