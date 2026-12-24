import {
  parseBridgeMessage,
  parseOpenAIChatRequest,
  DEFAULT_BRIDGE_BASE_URL,
  DEFAULT_BRIDGE_MODELS,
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
  listModels?(timeoutMs?: number): Promise<string[]>;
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
    const msg = parseBridgeMessage(env.message);
    if (!msg) return;
    pending.get(msg.id)?.onMessage(msg);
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

    listModels(timeoutMs = 3000): Promise<string[]> {
      const id = createRequestId();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve([...DEFAULT_BRIDGE_MODELS]);
        }, timeoutMs);
        pending.set(id, {
          onMessage(msg) {
            if (msg.type === MSG_TYPE.DONE) {
              clearTimeout(timer);
              pending.delete(id);
              const rawList = Array.isArray(msg.data) ? msg.data : [];
              const ids = rawList
                .map((item) =>
                  typeof item === 'string'
                    ? item
                    : item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
                      ? (item as { id: string }).id
                      : '',
                )
                .filter(Boolean);
              resolve(ids.length ? ids : [...DEFAULT_BRIDGE_MODELS]);
            } else if (msg.type === MSG_TYPE.ERROR) {
              clearTimeout(timer);
              pending.delete(id);
              resolve([...DEFAULT_BRIDGE_MODELS]);
            }
          },
        });
        postToBridge({ type: MSG_TYPE.LIST_MODELS, id });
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
            postToBridge({ type: MSG_TYPE.REQUEST, id, payload: parseOpenAIChatRequest(payload) });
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
        postToBridge({ type: MSG_TYPE.REQUEST, id, payload: parseOpenAIChatRequest(payload) });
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
    const msg = parseBridgeMessage(env.message);
    if (!msg) return;
    handlers.onFromPage(msg, reply);
  };

  targetWindow.addEventListener('message', listener);
  return () => targetWindow.removeEventListener('message', listener);
}

export interface FetchInterceptorOptions {
  baseUrls?: string[];
  requiredKey?: string;
}

/**
 * Intercepts standard OpenAI-compatible HTTP calls (`/v1/chat/completions`, `/v1/models`)
 * at `document_start` in the page's MAIN world so pure-frontend clients such as PureLuker,
 * PureTavern, or any static OpenAI web app work with zero proprietary globals.
 */
export function installOpenAIFetchInterceptor(
  bridge: MainWorldBridgeApi,
  targetWindow: Window & typeof globalThis = globalThis as Window & typeof globalThis,
  options: FetchInterceptorOptions = {},
): () => void {
  const origFetch = targetWindow.fetch;
  const nativeFetch = origFetch.bind(targetWindow);
  const baseUrls = (options.baseUrls?.length
    ? options.baseUrls
    : [DEFAULT_BRIDGE_BASE_URL, 'https://bridge.local/v1']
  ).map((u) => u.replace(/\/+$/, ''));
  const requiredKey = options.requiredKey?.trim() || '';

  const matchRoute = (rawUrl: string): 'chat' | 'models' | null => {
    let resolved: string;
    try {
      resolved = new URL(rawUrl, targetWindow.location?.href || 'https://aistudiobridge.invalid/').href;
    } catch {
      return null;
    }
    const clean = resolved.split('?')[0].split('#')[0];
    for (const base of baseUrls) {
      if (clean === `${base}/chat/completions`) return 'chat';
      if (clean === `${base}/models`) return 'models';
    }
    return null;
  };

  const patchedFetch: typeof fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = matchRoute(rawUrl);
    if (!route) return nativeFetch(input, init);

    if (requiredKey) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const auth = headers.get('authorization') || '';
      if (auth !== `Bearer ${requiredKey}`) {
        return new Response(
          JSON.stringify({ error: { message: 'AIStudioBridge: Invalid bearer token.', code: 'unauthorized' } }),
          { status: 401, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
        );
      }
    }

    if (route === 'models') {
      let modelIds: string[] = [...DEFAULT_BRIDGE_MODELS];
      if (typeof bridge.listModels === 'function') {
        try {
          const live = await bridge.listModels(3000);
          if (Array.isArray(live) && live.length > 0) modelIds = live;
        } catch {
          // fallback to DEFAULT_BRIDGE_MODELS
        }
      }
      return new Response(
        JSON.stringify({
          object: 'list',
          data: modelIds.map((id) => ({
            id,
            object: 'model',
            created: 0,
            owned_by: 'google-aistudio-bridge',
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }

    const rawBody =
      typeof init?.body === 'string'
        ? init.body
        : input instanceof Request
          ? await input.clone().text()
          : '';
    let payload: OpenAIChatRequest;
    try {
      payload = JSON.parse(rawBody || '{}') as OpenAIChatRequest;
    } catch {
      return new Response(
        JSON.stringify({ error: { message: 'Invalid JSON request body.', code: 'bad_request' } }),
        { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }

    return bridge.chatCompletions(payload, {
      signal: init?.signal ?? (input instanceof Request ? input.signal : undefined),
    });
  };

  targetWindow.fetch = patchedFetch;
  return () => {
    if (targetWindow.fetch === patchedFetch) {
      targetWindow.fetch = origFetch;
    }
  };
}
