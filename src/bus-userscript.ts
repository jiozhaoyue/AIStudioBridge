import {
  parseBridgeMessage,
  parseOpenAIChatRequest,
  CHANNEL_NAME,
  MSG_TYPE,
  createRequestId,
  formatOpenAICompletion,
  formatOpenAISSEChunk,
  type BridgeMessage,
  type OpenAIChatRequest,
  type ToolCallDelta,
  type UsageInfo,
} from './protocol.js';
import type { StreamGenerateHooks } from './aistudio-rpc.js';

const REQ_KEY = `${CHANNEL_NAME}:req`;
const RES_KEY = `${CHANNEL_NAME}:res`;

export interface GMStorageAPI {
  setValue: (key: string, value: unknown) => void;
  addValueChangeListener: (
    key: string,
    cb: (name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void,
  ) => unknown;
}

export interface RpcHostLike {
  streamGenerate(payload: OpenAIChatRequest, hooks: StreamGenerateHooks): Promise<void>;
  listModels?(): Promise<unknown>;
  countTokens?(payload: OpenAIChatRequest): Promise<unknown>;
  listDriveSessions?(): Promise<unknown>;
}

export interface BridgeClientAPI {
  ping(timeoutMs?: number): Promise<{ ready: boolean; host?: string }>;
  listModels(timeoutMs?: number): Promise<unknown[]>;
  chatCompletions(payload: OpenAIChatRequest, options?: { signal?: AbortSignal }): Promise<Response>;
}

declare function GM_setValue(key: string, value: unknown): void;
declare function GM_addValueChangeListener(
  key: string,
  cb: (name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void,
): unknown;

export class UserscriptBus {
  private readonly gm: GMStorageAPI;

  constructor(gmApi?: GMStorageAPI) {
    this.gm = gmApi ?? {
      setValue: GM_setValue,
      addValueChangeListener: GM_addValueChangeListener,
    };
  }

  startHost(rpcEngine: RpcHostLike, hooks?: { onRequestDone?: () => void }): unknown {
    const controllers = new Map<string, AbortController>();
    const emit = (msg: BridgeMessage) => {
      this.gm.setValue(RES_KEY, { ...msg, _nonce: Math.random() });
    };

    return this.gm.addValueChangeListener(REQ_KEY, async (_name, _oldVal, rawMsg) => {
      const msg = parseBridgeMessage(rawMsg);
      if (!msg) return;

      if (msg.type === MSG_TYPE.PING) {
        emit({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-userscript' });
        return;
      }
      if (msg.type === MSG_TYPE.ABORT) {
        controllers.get(msg.id)?.abort();
        controllers.delete(msg.id);
        return;
      }
      if (msg.type === MSG_TYPE.COUNT_TOKENS && rpcEngine.countTokens) {
        try {
          const data = await rpcEngine.countTokens(msg.payload);
          emit({ type: MSG_TYPE.DONE, id: msg.id, data });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String((err as Error).message || err) });
        }
        return;
      }
      if (msg.type === MSG_TYPE.LIST_MODELS && rpcEngine.listModels) {
        try {
          const data = await rpcEngine.listModels();
          emit({ type: MSG_TYPE.DONE, id: msg.id, data });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String((err as Error).message || err) });
        }
        return;
      }
      if (msg.type === MSG_TYPE.LIST_DRIVE_SESSIONS && rpcEngine.listDriveSessions) {
        try {
          const data = await rpcEngine.listDriveSessions();
          emit({ type: MSG_TYPE.DONE, id: msg.id, data });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String((err as Error).message || err) });
        }
        return;
      }
      if (msg.type === MSG_TYPE.REQUEST) {
        const ctrl = new AbortController();
        controllers.set(msg.id, ctrl);
        try {
          await rpcEngine.streamGenerate(msg.payload, {
            signal: ctrl.signal,
            onDelta: (delta) => emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta }),
            onEvent: (ev) => {
              if (ev.kind === 'thought') {
                emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', reasoning: ev.text });
              } else if (ev.kind === 'tool_call') {
                emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', toolCall: ev.toolCall });
              } else if (ev.kind === 'usage') {
                emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', usage: ev.usage });
              } else if (ev.kind === 'finish') {
                emit({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', finishReason: ev.reason });
              }
            },
          });
          emit({ type: MSG_TYPE.DONE, id: msg.id });
          hooks?.onRequestDone?.();
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String((err as Error).message || err) });
        } finally {
          controllers.delete(msg.id);
        }
      }
    });
  }

  createClient(): BridgeClientAPI {
    const pending = new Map<string, { onMessage: (msg: BridgeMessage) => void }>();

    this.gm.addValueChangeListener(RES_KEY, (_name, _oldVal, rawMsg) => {
      const msg = parseBridgeMessage(rawMsg);
      if (!msg) return;
      pending.get(msg.id)?.onMessage(msg);
    });

    const send = (msg: BridgeMessage) => {
      this.gm.setValue(REQ_KEY, { ...msg, _nonce: Math.random() });
    };

    return {
      async ping(timeoutMs = 2000) {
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
          send({ type: MSG_TYPE.PING, id });
        });
      },

      async listModels(timeoutMs = 5000) {
        const id = createRequestId();
        return new Promise<unknown[]>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('ListModels timed out'));
          }, timeoutMs);
          pending.set(id, {
            onMessage(msg) {
              if (msg.type === MSG_TYPE.DONE) {
                clearTimeout(timer);
                pending.delete(id);
                resolve(Array.isArray(msg.data) ? msg.data : []);
              } else if (msg.type === MSG_TYPE.ERROR) {
                clearTimeout(timer);
                pending.delete(id);
                reject(new Error(msg.error || 'ListModels failed'));
              }
            },
          });
          send({ type: MSG_TYPE.LIST_MODELS, id });
        });
      },

      async chatCompletions(payload, { signal } = {}) {
        const id = createRequestId();
        const model = payload.model || 'gemini-2.5-pro';
        const isStream = Boolean(payload.stream);

        signal?.addEventListener('abort', () => send({ type: MSG_TYPE.ABORT, id }), { once: true });

        if (isStream) {
          const encoder = new TextEncoder();
          let toolIndex = 0;
          let lastFinish: string | null = null;
          let lastUsage: UsageInfo | undefined;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              pending.set(id, {
                onMessage(msg) {
                  if (msg.type === MSG_TYPE.CHUNK) {
                    if (msg.usage) lastUsage = msg.usage;
                    if (msg.finishReason) lastFinish = msg.finishReason;
                    if (msg.toolCall) {
                      controller.enqueue(
                        encoder.encode(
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
                        encoder.encode(
                          formatOpenAISSEChunk({
                            id,
                            model,
                            deltaText: msg.delta || undefined,
                            reasoningText: msg.reasoning,
                          }),
                        ),
                      );
                    }
                  } else if (msg.type === MSG_TYPE.DONE) {
                    controller.enqueue(
                      encoder.encode(
                        formatOpenAISSEChunk({
                          id,
                          model,
                          finishReason: lastFinish ?? 'stop',
                          usage: lastUsage,
                        }),
                      ),
                    );
                    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                    pending.delete(id);
                    controller.close();
                  } else if (msg.type === MSG_TYPE.ERROR) {
                    pending.delete(id);
                    controller.error(new Error(msg.error || 'AIStudioBridge stream error'));
                  }
                },
              });
              send({
                type: MSG_TYPE.REQUEST,
                id,
                payload: parseOpenAIChatRequest({ ...payload, model, stream: true }),
              });
            },
          });

          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        }

        return new Promise<Response>((resolve, reject) => {
          let fullText = '';
          let reasoning = '';
          const toolCalls: ToolCallDelta[] = [];
          let usage: UsageInfo | undefined;
          let finishReason: string | undefined;
          pending.set(id, {
            onMessage(msg) {
              if (msg.type === MSG_TYPE.CHUNK) {
                if (msg.delta) fullText += msg.delta;
                if (msg.reasoning) reasoning += msg.reasoning;
                if (msg.toolCall) toolCalls.push(msg.toolCall);
                if (msg.usage) usage = msg.usage;
                if (msg.finishReason) finishReason = msg.finishReason;
              } else if (msg.type === MSG_TYPE.DONE) {
                pending.delete(id);
                resolve(
                  new Response(
                    JSON.stringify(
                      formatOpenAICompletion({
                        id,
                        model,
                        content: fullText,
                        reasoning: reasoning || undefined,
                        toolCalls: toolCalls.length ? toolCalls : undefined,
                        usage,
                        finishReason,
                      }),
                    ),
                    {
                      status: 200,
                      headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    },
                  ),
                );
              } else if (msg.type === MSG_TYPE.ERROR) {
                pending.delete(id);
                reject(new Error(msg.error || 'AIStudioBridge request error'));
              }
            },
          });
          send({
            type: MSG_TYPE.REQUEST,
            id,
            payload: parseOpenAIChatRequest({ ...payload, model, stream: false }),
          });
        });
      },
    };
  }
}
