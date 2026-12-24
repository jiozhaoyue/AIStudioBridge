import {
  parseBridgeMessage,
  parseOpenAIChatRequest,
  anthropicToOpenAIChatRequest,
  geminiToOpenAIChatRequest,
  DEFAULT_BRIDGE_BASE_URL,
  DEFAULT_BRIDGE_MODELS,
  MSG_TYPE,
  createRequestId,
  formatOpenAICompletion,
  formatOpenAISSEChunk,
  formatAnthropicMessage,
  formatGeminiResponse,
  type BridgeMessage,
  type OpenAIChatRequest,
  type ToolCallDelta,
  type UsageInfo,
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
  anthropicMessages?(
    payload: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<Response>;
  geminiGenerateContent?(
    model: string,
    payload: Record<string, unknown>,
    options?: { stream?: boolean; altSse?: boolean; signal?: AbortSignal },
  ): Promise<Response>;
}

/**
 * Installs `window.__AISTUDIO_BRIDGE__` in the page's MAIN world.
 * Communicates with the ISOLATED extension world or Tampermonkey sandbox via
 * `window.postMessage` so PureLuker / PureTavern / any static OpenAI, Anthropic, or Gemini
 * web client can route requests through AIStudioBridge with zero proprietary globals.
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

  const runBridgeRequest = (
    payload: OpenAIChatRequest,
    options: { signal?: AbortSignal },
    handlers: {
      onChunk: (msg: Extract<BridgeMessage, { type: typeof MSG_TYPE.CHUNK }>) => void;
      onDone: () => void;
      onError: (err: Error) => void;
    },
  ): string => {
    const id = createRequestId();
    options.signal?.addEventListener(
      'abort',
      () => postToBridge({ type: MSG_TYPE.ABORT, id }),
      { once: true },
    );
    pending.set(id, {
      onMessage(msg) {
        if (msg.type === MSG_TYPE.CHUNK) {
          handlers.onChunk(msg);
        } else if (msg.type === MSG_TYPE.DONE) {
          pending.delete(id);
          handlers.onDone();
        } else if (msg.type === MSG_TYPE.ERROR) {
          pending.delete(id);
          handlers.onError(new Error(msg.error || 'AIStudioBridge error'));
        }
      },
    });
    postToBridge({ type: MSG_TYPE.REQUEST, id, payload: parseOpenAIChatRequest(payload) });
    return id;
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
      const model = payload.model || 'gemini-2.5-pro';

      if (payload.stream) {
        const enc = new TextEncoder();
        let toolIndex = 0;
        let lastFinish: string | null = null;
        let lastUsage: UsageInfo | undefined;
        let sawToolCall = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const id = runBridgeRequest(payload, options, {
              onChunk(msg) {
                if (msg.usage) lastUsage = msg.usage;
                if (msg.finishReason) lastFinish = msg.finishReason;
                if (msg.toolCall) {
                  sawToolCall = true;
                  controller.enqueue(
                    enc.encode(
                      formatOpenAISSEChunk({
                        id,
                        model,
                        toolCall: { ...msg.toolCall, index: msg.toolCall.index ?? toolIndex++ },
                      }),
                    ),
                  );
                }
                if (msg.reasoning || msg.delta) {
                  controller.enqueue(
                    enc.encode(
                      formatOpenAISSEChunk({
                        id,
                        model,
                        deltaText: msg.delta || undefined,
                        reasoningText: msg.reasoning,
                      }),
                    ),
                  );
                }
              },
              onDone() {
                controller.enqueue(
                  enc.encode(
                    formatOpenAISSEChunk({
                      id,
                      model,
                      finishReason: lastFinish ?? (sawToolCall ? 'tool_calls' : 'stop'),
                      usage: lastUsage,
                    }),
                  ),
                );
                controller.enqueue(enc.encode('data: [DONE]\n\n'));
                controller.close();
              },
              onError(err) {
                controller.error(err);
              },
            });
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
        let reasoning = '';
        const toolCalls: ToolCallDelta[] = [];
        let usage: UsageInfo | undefined;
        let finishReason: string | undefined;
        const id = runBridgeRequest(payload, options, {
          onChunk(msg) {
            if (msg.delta) full += msg.delta;
            if (msg.reasoning) reasoning += msg.reasoning;
            if (msg.toolCall) toolCalls.push(msg.toolCall);
            if (msg.usage) usage = msg.usage;
            if (msg.finishReason) finishReason = msg.finishReason;
          },
          onDone() {
            resolve(
              new Response(
                JSON.stringify(
                  formatOpenAICompletion({
                    id,
                    model,
                    content: full,
                    reasoning: reasoning || undefined,
                    toolCalls: toolCalls.length ? toolCalls : undefined,
                    usage,
                    finishReason,
                  }),
                ),
                { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
              ),
            );
          },
          onError: reject,
        });
      });
    },

    anthropicMessages(
      rawPayload: Record<string, unknown>,
      options: { signal?: AbortSignal } = {},
    ): Promise<Response> {
      const openAIReq = anthropicToOpenAIChatRequest(rawPayload);
      const model = openAIReq.model || 'gemini-2.5-pro';

      if (openAIReq.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let blockIdx = 0;
            let activeBlockType: 'thinking' | 'text' | null = null;
            let sawToolUse = false;
            let usage: UsageInfo | undefined;
            const emit = (event: string, data: unknown) => {
              controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            };
            const closeBlock = () => {
              if (activeBlockType !== null) {
                emit('content_block_stop', { type: 'content_block_stop', index: blockIdx });
                blockIdx++;
                activeBlockType = null;
              }
            };
            const id = runBridgeRequest(openAIReq, options, {
              onChunk(msg) {
                if (msg.usage) usage = msg.usage;
                if (msg.reasoning) {
                  if (activeBlockType !== 'thinking') {
                    closeBlock();
                    activeBlockType = 'thinking';
                    emit('content_block_start', {
                      type: 'content_block_start',
                      index: blockIdx,
                      content_block: { type: 'thinking', thinking: '' },
                    });
                  }
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: blockIdx,
                    delta: { type: 'thinking_delta', thinking: msg.reasoning },
                  });
                }
                if (msg.delta) {
                  if (activeBlockType !== 'text') {
                    closeBlock();
                    activeBlockType = 'text';
                    emit('content_block_start', {
                      type: 'content_block_start',
                      index: blockIdx,
                      content_block: { type: 'text', text: '' },
                    });
                  }
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: blockIdx,
                    delta: { type: 'text_delta', text: msg.delta },
                  });
                }
                if (msg.toolCall) {
                  closeBlock();
                  sawToolUse = true;
                  emit('content_block_start', {
                    type: 'content_block_start',
                    index: blockIdx,
                    content_block: { type: 'tool_use', id: msg.toolCall.id, name: msg.toolCall.name, input: {} },
                  });
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: blockIdx,
                    delta: { type: 'input_json_delta', partial_json: msg.toolCall.arguments },
                  });
                  emit('content_block_stop', { type: 'content_block_stop', index: blockIdx });
                  blockIdx++;
                }
              },
              onDone() {
                closeBlock();
                emit('message_delta', {
                  type: 'message_delta',
                  delta: { stop_reason: sawToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
                  usage: { output_tokens: usage?.completionTokens ?? 0 },
                });
                emit('message_stop', { type: 'message_stop' });
                controller.close();
              },
              onError(err) {
                controller.error(err);
              },
            });
            emit('message_start', {
              type: 'message_start',
              message: {
                id: `msg_${id}`,
                type: 'message',
                role: 'assistant',
                model,
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 0, output_tokens: 0 },
              },
            });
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
        let reasoning = '';
        const toolCalls: ToolCallDelta[] = [];
        let usage: UsageInfo | undefined;
        const id = runBridgeRequest(openAIReq, options, {
          onChunk(msg) {
            if (msg.delta) full += msg.delta;
            if (msg.reasoning) reasoning += msg.reasoning;
            if (msg.toolCall) toolCalls.push(msg.toolCall);
            if (msg.usage) usage = msg.usage;
          },
          onDone() {
            resolve(
              new Response(
                JSON.stringify(
                  formatAnthropicMessage({
                    id,
                    model,
                    content: full,
                    reasoning: reasoning || undefined,
                    toolCalls: toolCalls.length ? toolCalls : undefined,
                    usage,
                  }),
                ),
                { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
              ),
            );
          },
          onError: reject,
        });
      });
    },

    geminiGenerateContent(
      model: string,
      rawPayload: Record<string, unknown>,
      options: { stream?: boolean; altSse?: boolean; signal?: AbortSignal } = {},
    ): Promise<Response> {
      const openAIReq = geminiToOpenAIChatRequest(rawPayload, model, Boolean(options.stream));
      if (options.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let lastUsage: UsageInfo | undefined;
            runBridgeRequest(openAIReq, options, {
              onChunk(msg) {
                if (msg.usage) lastUsage = msg.usage;
                if (msg.delta || msg.reasoning || msg.toolCall) {
                  const frame = formatGeminiResponse({
                    model,
                    content: msg.delta || undefined,
                    reasoning: msg.reasoning,
                    toolCalls: msg.toolCall ? [msg.toolCall] : undefined,
                    usage: msg.usage,
                  });
                  controller.enqueue(enc.encode(`data: ${JSON.stringify(frame)}\n\n`));
                }
              },
              onDone() {
                const finalFrame = formatGeminiResponse({
                  model,
                  finishReason: 'STOP',
                  usage: lastUsage,
                });
                controller.enqueue(enc.encode(`data: ${JSON.stringify(finalFrame)}\n\n`));
                controller.close();
              },
              onError(err) {
                controller.error(err);
              },
            });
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
        let reasoning = '';
        const toolCalls: ToolCallDelta[] = [];
        let usage: UsageInfo | undefined;
        runBridgeRequest(openAIReq, options, {
          onChunk(msg) {
            if (msg.delta) full += msg.delta;
            if (msg.reasoning) reasoning += msg.reasoning;
            if (msg.toolCall) toolCalls.push(msg.toolCall);
            if (msg.usage) usage = msg.usage;
          },
          onDone() {
            resolve(
              new Response(
                JSON.stringify(
                  formatGeminiResponse({
                    model,
                    content: full,
                    reasoning: reasoning || undefined,
                    toolCalls: toolCalls.length ? toolCalls : undefined,
                    usage,
                    finishReason: 'STOP',
                  }),
                ),
                { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
              ),
            );
          },
          onError: reject,
        });
      });
    },
  };
}

export interface IsolatedRelayHandlers {
  onFromPage: (message: BridgeMessage, reply: (msg: BridgeMessage) => void) => void;
}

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

type MatchedRoute =
  | { kind: 'openai_chat' }
  | { kind: 'openai_models' }
  | { kind: 'anthropic_messages' }
  | { kind: 'gemini_generate'; model: string; stream: boolean; altSse: boolean };

/**
 * Intercepts standard OpenAI (`/v1/chat/completions`, `/v1/models`),
 * Anthropic (`/v1/messages`), and native Gemini (`/v1beta/models/{model}:generateContent`
 * & `:streamGenerateContent`) HTTP calls at `document_start` in MAIN world.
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
  const origins = Array.from(
    new Set(
      baseUrls
        .map((u) => {
          try {
            return new URL(u).origin;
          } catch {
            return '';
          }
        })
        .filter(Boolean),
    ),
  );
  const requiredKey = options.requiredKey?.trim() || '';

  const matchRoute = (rawUrl: string): MatchedRoute | null => {
    let u: URL;
    try {
      u = new URL(rawUrl, targetWindow.location?.href || 'https://aistudiobridge.invalid/');
    } catch {
      return null;
    }
    const clean = `${u.origin}${u.pathname}`;
    for (const base of baseUrls) {
      if (clean === `${base}/chat/completions`) return { kind: 'openai_chat' };
      if (clean === `${base}/models`) return { kind: 'openai_models' };
      if (clean === `${base}/messages`) return { kind: 'anthropic_messages' };
    }
    if (origins.includes(u.origin)) {
      const gemMatch = u.pathname.match(/^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
      if (gemMatch) {
        return {
          kind: 'gemini_generate',
          model: decodeURIComponent(gemMatch[1]),
          stream: gemMatch[2] === 'streamGenerateContent',
          altSse: u.searchParams.get('alt') === 'sse',
        };
      }
      if (u.pathname === '/v1beta/models') return { kind: 'openai_models' };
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
      const xApiKey = headers.get('x-api-key') || headers.get('x-goog-api-key') || '';
      if (auth !== `Bearer ${requiredKey}` && xApiKey !== requiredKey) {
        return new Response(
          JSON.stringify({ error: { message: 'AIStudioBridge: Invalid API key.', code: 'unauthorized' } }),
          { status: 401, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
        );
      }
    }

    if (route.kind === 'openai_models') {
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
          models: modelIds.map((id) => ({ name: `models/${id}`, displayName: id })),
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
    let parsedBody: Record<string, unknown>;
    try {
      parsedBody = JSON.parse(rawBody || '{}') as Record<string, unknown>;
    } catch {
      return new Response(
        JSON.stringify({ error: { message: 'Invalid JSON request body.', code: 'bad_request' } }),
        { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }

    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    if (route.kind === 'anthropic_messages' && typeof bridge.anthropicMessages === 'function') {
      return bridge.anthropicMessages(parsedBody, { signal });
    }
    if (route.kind === 'gemini_generate' && typeof bridge.geminiGenerateContent === 'function') {
      return bridge.geminiGenerateContent(route.model, parsedBody, {
        stream: route.stream,
        altSse: route.altSse,
        signal,
      });
    }

    return bridge.chatCompletions(parsedBody as OpenAIChatRequest, { signal });
  };

  targetWindow.fetch = patchedFetch;
  return () => {
    if (targetWindow.fetch === patchedFetch) {
      targetWindow.fetch = origFetch;
    }
  };
}
