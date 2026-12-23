import {
  CHANNEL_NAME,
  MSG_TYPE,
  createRequestId,
  formatOpenAICompletion,
  formatOpenAISSEChunk,
} from './protocol.js';

const REQ_KEY = `${CHANNEL_NAME}:req`;
const RES_KEY = `${CHANNEL_NAME}:res`;

/**
 * Cross-tab transport abstraction over GM_setValue / GM_addValueChangeListener.
 */
export class UserscriptBus {
  constructor(gmApi) {
    this.gm = gmApi || {
      setValue: globalThis.GM_setValue,
      addValueChangeListener: globalThis.GM_addValueChangeListener,
    };
  }

  startHost(rpcEngine) {
    const controllers = new Map();
    const emit = (msg) => {
      this.gm.setValue(RES_KEY, { ...msg, _nonce: Math.random() });
    };

    return this.gm.addValueChangeListener(REQ_KEY, async (_name, _oldVal, msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === MSG_TYPE.PING) {
        emit({ type: MSG_TYPE.PONG, id: msg.id, ready: true, host: 'aistudio-userscript' });
        return;
      }
      if (msg.type === MSG_TYPE.ABORT) {
        const ctrl = controllers.get(msg.id);
        if (ctrl) {
          ctrl.abort();
          controllers.delete(msg.id);
        }
        return;
      }
      if (msg.type === MSG_TYPE.COUNT_TOKENS) {
        try {
          const data = await rpcEngine.countTokens(msg.payload);
          emit({ type: MSG_TYPE.DONE, id: msg.id, data });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String(err.message || err) });
        }
        return;
      }
      if (msg.type === MSG_TYPE.LIST_DRIVE_SESSIONS) {
        try {
          const data = await rpcEngine.listDriveSessions();
          emit({ type: MSG_TYPE.DONE, id: msg.id, data });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String(err.message || err) });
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
          });
          emit({ type: MSG_TYPE.DONE, id: msg.id });
        } catch (err) {
          emit({ type: MSG_TYPE.ERROR, id: msg.id, error: String(err.message || err) });
        } finally {
          controllers.delete(msg.id);
        }
      }
    });
  }

  createClient() {
    const pending = new Map();

    this.gm.addValueChangeListener(RES_KEY, (_name, _oldVal, msg) => {
      if (!msg || !msg.id) return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      entry.onMessage(msg);
    });

    const send = (msg) => {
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
                resolve(msg);
              }
            },
          });
          send({ type: MSG_TYPE.PING, id });
        });
      },

      async chatCompletions(payload, { signal } = {}) {
        const id = createRequestId();
        const model = payload?.model || 'gemini-2.5-pro';
        const isStream = Boolean(payload?.stream);

        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              send({ type: MSG_TYPE.ABORT, id });
            },
            { once: true },
          );
        }

        if (isStream) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              pending.set(id, {
                onMessage(msg) {
                  if (msg.type === MSG_TYPE.CHUNK) {
                    controller.enqueue(
                      encoder.encode(formatOpenAISSEChunk({ id, model, deltaText: msg.delta })),
                    );
                  } else if (msg.type === MSG_TYPE.DONE) {
                    controller.enqueue(
                      encoder.encode(formatOpenAISSEChunk({ id, model, finishReason: 'stop' })),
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
              send({ type: MSG_TYPE.REQUEST, id, payload });
            },
          });

          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        }

        return new Promise((resolve, reject) => {
          let fullText = '';
          pending.set(id, {
            onMessage(msg) {
              if (msg.type === MSG_TYPE.CHUNK) {
                fullText += msg.delta || '';
              } else if (msg.type === MSG_TYPE.DONE) {
                pending.delete(id);
                resolve(
                  new Response(JSON.stringify(formatOpenAICompletion({ id, model, content: fullText })), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                  }),
                );
              } else if (msg.type === MSG_TYPE.ERROR) {
                pending.delete(id);
                reject(new Error(msg.error || 'AIStudioBridge request error'));
              }
            },
          });
          send({ type: MSG_TYPE.REQUEST, id, payload });
        });
      },
    };
  }
}
