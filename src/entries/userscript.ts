import { UserscriptBus } from '../bus-userscript.js';
import { AIStudioRpcEngine, getCachedWaaProof, installWaaProofCapture } from '../aistudio-rpc.js';
import { installAIStudioEnhancer, startTabKeepAlive } from '../keepalive.js';
import {
  attachIsolatedPageRelay,
  createMainWorldBridgeProxy,
  installOpenAIFetchInterceptor,
} from '../page-bridge-channel.js';
import { MSG_TYPE } from '../protocol.js';

declare const unsafeWindow: (Window & Record<string, unknown>) | undefined;
declare const GM_registerMenuCommand: ((name: string, fn: () => void) => void) | undefined;
declare const GM_openInTab:
  | ((url: string, options?: { active?: boolean; insert?: boolean }) => void)
  | undefined;

const PURELUKER_URL = 'https://jiozhaoyue.github.io/PureLuker/';
const AISTUDIO_URL = 'https://aistudio.google.com/';

const isAIStudio =
  typeof location !== 'undefined' && location.hostname === 'aistudio.google.com';
const bus = new UserscriptBus();

if (typeof GM_registerMenuCommand === 'function') {
  const openTab = (url: string) => {
    if (typeof GM_openInTab === 'function') {
      GM_openInTab(url, { active: true });
    } else {
      window.open(url, '_blank', 'noopener');
    }
  };
  GM_registerMenuCommand('Open PureLuker (New Tab)', () => openTab(PURELUKER_URL));
  GM_registerMenuCommand('Open Google AI Studio (New Tab)', () => openTab(AISTUDIO_URL));
}

if (isAIStudio) {
  const hostWin = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : globalThis) as unknown as Window & typeof globalThis;
  installWaaProofCapture(hostWin);
  const keepAlive = startTabKeepAlive();
  const enhancer = installAIStudioEnhancer({ keepAlive, getWaaProof: getCachedWaaProof });
  const rpc = new AIStudioRpcEngine();
  bus.startHost(rpc, { onRequestDone: () => enhancer.notifyRequestDone() });
  const hostWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : (globalThis as Record<string, unknown>);
  hostWindow.__AISTUDIO_BRIDGE_HOST__ = {
    active: true,
    version: '0.0.1',
    getKeepAliveStatus: () => keepAlive.getStatus(),
  };
} else {
  const client = bus.createClient();
  const abortMap = new Map<string, AbortController>();

  // Listen in userscript sandbox for MAIN-world postMessage calls
  attachIsolatedPageRelay({
    onFromPage(message, reply) {
      if (message.type === MSG_TYPE.PING) {
        client
          .ping(2000)
          .then((res) => reply({ type: MSG_TYPE.PONG, id: message.id, ready: res.ready, host: res.host }))
          .catch(() => reply({ type: MSG_TYPE.PONG, id: message.id, ready: false }));
      } else if (message.type === MSG_TYPE.LIST_MODELS) {
        client
          .listModels(5000)
          .then((models) => reply({ type: MSG_TYPE.DONE, id: message.id, data: models }))
          .catch((err) =>
            reply({
              type: MSG_TYPE.ERROR,
              id: message.id,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      } else if (message.type === MSG_TYPE.ABORT) {
        abortMap.get(message.id)?.abort();
        abortMap.delete(message.id);
      } else if (message.type === MSG_TYPE.REQUEST) {
        const ctrl = new AbortController();
        abortMap.set(message.id, ctrl);
        client
          .chatCompletions({ ...message.payload, stream: true }, { signal: ctrl.signal })
          .then(async (res) => {
            if (!res.body) {
              reply({ type: MSG_TYPE.DONE, id: message.id });
              return;
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const lines = buf.split('\n');
              buf = lines.pop() ?? '';
              for (const line of lines) {
                const t = line.trim();
                if (!t.startsWith('data:')) continue;
                const data = t.slice(5).trim();
                if (data === '[DONE]') continue;
                try {
                  const parsed = JSON.parse(data) as {
                    choices?: Array<{
                      delta?: {
                        content?: string;
                        reasoning_content?: string;
                        tool_calls?: Array<{
                          index?: number;
                          id?: string;
                          function?: { name?: string; arguments?: string };
                          extra_content?: { google?: { thought_signature?: string } };
                        }>;
                      };
                      finish_reason?: string | null;
                    }>;
                    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
                  };
                  const choice = parsed.choices?.[0];
                  const delta = choice?.delta;
                  if (delta?.content || delta?.reasoning_content) {
                    reply({
                      type: MSG_TYPE.CHUNK,
                      id: message.id,
                      delta: delta.content || '',
                      reasoning: delta.reasoning_content,
                    });
                  }
                  if (Array.isArray(delta?.tool_calls)) {
                    for (const tc of delta.tool_calls) {
                      if (!tc.function?.name) continue;
                      reply({
                        type: MSG_TYPE.CHUNK,
                        id: message.id,
                        delta: '',
                        toolCall: {
                          index: tc.index,
                          id: tc.id || `call_${message.id}`,
                          name: tc.function.name,
                          arguments: tc.function.arguments || '{}',
                          thoughtSignature: tc.extra_content?.google?.thought_signature,
                        },
                      });
                    }
                  }
                  if (parsed.usage) {
                    reply({
                      type: MSG_TYPE.CHUNK,
                      id: message.id,
                      delta: '',
                      usage: {
                        promptTokens: parsed.usage.prompt_tokens ?? 0,
                        completionTokens: parsed.usage.completion_tokens ?? 0,
                        totalTokens: parsed.usage.total_tokens ?? 0,
                      },
                    });
                  }
                  if (choice?.finish_reason) {
                    reply({
                      type: MSG_TYPE.CHUNK,
                      id: message.id,
                      delta: '',
                      finishReason: choice.finish_reason,
                    });
                  }
                } catch {
                  // ignore partial line
                }
              }
            }
            reply({ type: MSG_TYPE.DONE, id: message.id });
          })
          .catch((err) => {
            reply({
              type: MSG_TYPE.ERROR,
              id: message.id,
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            abortMap.delete(message.id);
          });
      }
    },
  });

  // Install OpenAI + Anthropic + Gemini fetch interceptor in MAIN world
  const pageWin =
    typeof unsafeWindow !== 'undefined'
      ? (unsafeWindow as unknown as Window & typeof globalThis & Record<string, unknown>)
      : (globalThis as unknown as Window & typeof globalThis & Record<string, unknown>);
  const bridge = createMainWorldBridgeProxy(pageWin, '0.0.1');
  installOpenAIFetchInterceptor(bridge, pageWin);
  pageWin.__AISTUDIO_BRIDGE__ = bridge;
}
