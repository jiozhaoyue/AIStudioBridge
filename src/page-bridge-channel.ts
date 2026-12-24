import {
  BridgeMessageSchema,
  OpenAIChatRequestSchema,
  MSG_TYPE,
  createRequestId,
  formatOpenAICompletion,
  formatOpenAISSEChunk,
  type BridgeMessage,
  type OpenAIChatRequest,
} from './protocol.js';

export const PAGE_BRIDGE_CHANNEL = '__AISTUDIO_BRIDGE_PORT_V1__';

export interface PageBridgeEnvelope {
  channel: typeof PAGE_BRIDGE_CHANNEL;
  direction: 'page-to-bridge' | 'bridge-to-page';
  message: BridgeMessage;
}

export interface MainWorldBridgeApi {
  version: string;
  ping(timeoutMs?: number): Promise<{ ready: boolean; host?: string }>;
  chatCompletions(
    payload: OpenAIChatRequest,
    options?: { signal?: AbortSignal },
  ): Promise<Response>;
}

/**
 * Installs `window.__AISTUDIO_BRIDGE__` in the page's MAIN world.
 * Communicates with the ISOLATED extension world or Tampermonkey sandbox via
 * `window.postMessage` so PureLuker's `pureluker-shim.js` can call it directly.
 */
export function createMainWorldBridgeProxy(
  targetWindow: Window = window,
  version = '0.0.1',
): MainWorldBridgeApi {
  const pending = new Map<string, { onMessage: (msg: BridgeMessage) => void }>();

  targetWindow.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== targetWindow) return;
    const env = event.data as Partial<PageBridgeEnvelope> | null;
    if (!env || env.channel !== PAGE_BRIDGE_CHANNEL || env.direction !== 'bridge-to-page') return;
    const parsed = BridgeMessageSchema.safeParse(env.message);
    if (!parsed.success) return;
    pending.get(parsed.data.id)?.onMessage(parsed.data);
  });

  const postToBridge = (message: BridgeMessage): void => {
    const env: PageBridgeEnvelope = {
      channel: PAGE_BRIDGE_CHANNEL,
      direction: 'page-to-bridge',
      message,
    };
    targetWindow.postMessage(env, '*');
  };

  return {
    version,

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
        postToBridge({ type: MSG_TYPE.PING, id });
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
        () => postToBridge({ type: MSG_TYPE.ABORT, id }),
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
                  controller.error(new Error(msg.error || 'AIStudioBridge error'));
                }
              },
            });
            postToBridge({ type: MSG_TYPE.REQUEST, id, payload: OpenAIChatRequestSchema.parse(payload) });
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
                new Response(
                  JSON.stringify(formatOpenAICompletion({ id, model, content: full })),
                  {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                  },
                ),
              );
            } else if (msg.type === MSG_TYPE.ERROR) {
              pending.delete(id);
              reject(new Error(msg.error || 'AIStudioBridge error'));
            }
          },
        });
        postToBridge({ type: MSG_TYPE.REQUEST, id, payload: OpenAIChatRequestSchema.parse(payload) });
      });
    },
  };
}

export interface IsolatedRelayHandlers {
  onFromPage: (message: BridgeMessage, reply: (msg: BridgeMessage) => void) => void;
}

/**
 * Listens in the ISOLATED world or Tampermonkey sandbox for MAIN-world requests
 * and sends typed responses back to the page via `window.postMessage`.
 */
export function attachIsolatedPageRelay(
  handlers: IsolatedRelayHandlers,
  targetWindow: Window = window,
): () => void {
  const reply = (message: BridgeMessage): void => {
    const env: PageBridgeEnvelope = {
      channel: PAGE_BRIDGE_CHANNEL,
      direction: 'bridge-to-page',
      message,
    };
    targetWindow.postMessage(env, '*');
  };

  const listener = (event: MessageEvent): void => {
    if (event.source !== targetWindow) return;
    const env = event.data as Partial<PageBridgeEnvelope> | null;
    if (!env || env.channel !== PAGE_BRIDGE_CHANNEL || env.direction !== 'page-to-bridge') return;
    const parsed = BridgeMessageSchema.safeParse(env.message);
    if (!parsed.success) return;
    handlers.onFromPage(parsed.data, reply);
  };

  targetWindow.addEventListener('message', listener);
  return () => targetWindow.removeEventListener('message', listener);
}
