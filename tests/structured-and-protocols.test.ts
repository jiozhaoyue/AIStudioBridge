import { describe, expect, it } from 'vitest';
import {
  AIStudioRpcEngine,
  isModelCallableForAccount,
  parseBenefitTierResponse,
  acquireWaaProofViaPage,
  decodeJspbStruct,
  extractStreamEventsFromChunk,
  installWaaProofCapture,
  getCachedWaaProof,
  setCachedWaaProof,
} from '../src/aistudio-rpc.js';
import {
  anthropicToOpenAIChatRequest,
  geminiToOpenAIChatRequest,
  MSG_TYPE,
} from '../src/protocol.js';
import {
  attachIsolatedPageRelay,
  createMainWorldBridgeProxy,
  installOpenAIFetchInterceptor,
} from '../src/page-bridge-channel.js';
import { startTabKeepAlive } from '../src/keepalive.js';
import {
  CAPABILITY_CODE_MAP,
  TOOL_NAME_ALIASES,
  UPSTREAM_SYNC_META,
  WAA_REQUEST_KEY,
} from '../src/upstream-mappings.generated.js';

function createMockWindow() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const win = {
    location: { href: 'https://jiozhaoyue.github.io/PureLuker/' },
    fetch: (async () => new Response('passthrough', { status: 200 })) as typeof fetch,
    addEventListener(type: string, cb: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(cb);
    },
    removeEventListener(type: string, cb: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(cb);
    },
    postMessage(data: unknown) {
      queueMicrotask(() => {
        for (const cb of listeners) cb({ source: win, data } as unknown as MessageEvent);
      });
    },
  };
  return win as unknown as Window & typeof globalThis;
}

describe('Upstream 2api synced mappings', () => {
  it('syncs capability codes, tool aliases, and WAA key from Mag1cFall/AIStudio2API', () => {
    expect(UPSTREAM_SYNC_META.repository).toBe('Mag1cFall/AIStudio2API');
    expect(WAA_REQUEST_KEY).toBe('lmnUSbltwc5ULv48iKLX');
    expect(CAPABILITY_CODE_MAP[25]).toBe('thinking');
    expect(CAPABILITY_CODE_MAP[12]).toBe('google_search');
    expect(TOOL_NAME_ALIASES.google_search).toContain('web_search');
    expect(TOOL_NAME_ALIASES.code_execution).toContain('code_interpreter');
  });
});

describe('Structured JSPB stream decoding (thought + tool_calls + usage)', () => {
  it('decodes protobuf Struct/Value arrays accurately', () => {
    const struct = [
      [
        ['city', [null, null, 'Taipei']],
        ['days', [null, 2]],
        ['metric', [null, null, null, true]],
        ['note', [0]],
        ['units', [null, null, null, null, null, [[[null, null, 'C'], [null, null, 'F']]]]],
      ],
    ];
    expect(decodeJspbStruct(struct)).toEqual({
      city: 'Taipei',
      days: 2,
      metric: true,
      note: null,
      units: ['C', 'F'],
    });
  });

  it('extracts thought, tool_call with signature, text, finish, and usage from JSPB frames', () => {
    const thoughtPart: unknown[] = new Array(15).fill(null);
    thoughtPart[1] = 'Let me check the weather.';
    thoughtPart[12] = 1;
    thoughtPart[14] = 'sig_thought_1';

    const toolPart: unknown[] = new Array(15).fill(null);
    toolPart[10] = ['get_weather', [[['city', [null, null, 'Tokyo']]]], 'call_abc'];
    toolPart[14] = 'sig_tool_1';

    const textPart = [null, 'Done!'];
    const frame = [
      [[[[thoughtPart, toolPart, textPart], 'model'], 1]],
      null,
      [100, 25, 125],
    ];
    const events = extractStreamEventsFromChunk(JSON.stringify([[frame]]));
    expect(events).toEqual([
      { kind: 'thought', text: 'Let me check the weather.', signature: 'sig_thought_1' },
      {
        kind: 'tool_call',
        toolCall: {
          id: 'call_abc',
          name: 'get_weather',
          arguments: '{"city":"Tokyo"}',
          thoughtSignature: 'sig_tool_1',
        },
      },
      { kind: 'text', text: 'Done!' },
      { kind: 'finish', reason: 'stop' },
      { kind: 'usage', usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125 } },
    ]);
  });
});

describe('Anthropic /v1/messages & Native Gemini /v1beta protocol adapters', () => {
  it('converts Anthropic request and streams thinking + text + tool_use SSE events', async () => {
    const win = createMockWindow();
    const bridge = createMainWorldBridgeProxy(win, '0.0.1');
    const detachRelay = attachIsolatedPageRelay(
      {
        onFromPage(msg, reply) {
          if (msg.type === MSG_TYPE.REQUEST) {
            reply({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', reasoning: 'Thinking...' });
            reply({ type: MSG_TYPE.CHUNK, id: msg.id, delta: 'Hello from Claude wire' });
            reply({
              type: MSG_TYPE.CHUNK,
              id: msg.id,
              delta: '',
              toolCall: { id: 'call_1', name: 'lookup', arguments: '{"q":"test"}' },
            });
            reply({ type: MSG_TYPE.DONE, id: msg.id });
          }
        },
      },
      win,
    );
    const uninstall = installOpenAIFetchInterceptor(bridge, win);

    const parsedReq = anthropicToOpenAIChatRequest({
      model: 'gemini-2.5-pro',
      system: 'Be concise',
      thinking: { type: 'enabled', budget_tokens: 4096 },
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    });
    expect(parsedReq.messages?.[0]).toEqual({ role: 'system', content: 'Be concise' });
    expect(parsedReq.extra_body?.google?.thinking_config?.thinking_budget).toBe(4096);

    const res = await win.fetch('https://aistudiobridge.invalid/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'gemini-2.5-pro',
        stream: true,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    });
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('event: message_start');
    expect(sse).toContain('"type":"thinking_delta","thinking":"Thinking..."');
    expect(sse).toContain('"type":"text_delta","text":"Hello from Claude wire"');
    expect(sse).toContain('"type":"tool_use","id":"call_1","name":"lookup"');
    expect(sse).toContain('event: message_stop');

    uninstall();
    detachRelay();
  });

  it('intercepts native Gemini /v1beta/models/{model}:generateContent', async () => {
    const win = createMockWindow();
    const bridge = createMainWorldBridgeProxy(win, '0.0.1');
    const detachRelay = attachIsolatedPageRelay(
      {
        onFromPage(msg, reply) {
          if (msg.type === MSG_TYPE.REQUEST) {
            reply({ type: MSG_TYPE.CHUNK, id: msg.id, delta: '', reasoning: 'Step 1' });
            reply({ type: MSG_TYPE.CHUNK, id: msg.id, delta: 'Answer 42' });
            reply({ type: MSG_TYPE.DONE, id: msg.id });
          }
        },
      },
      win,
    );
    const uninstall = installOpenAIFetchInterceptor(bridge, win);

    const req = geminiToOpenAIChatRequest(
      {
        systemInstruction: { parts: [{ text: 'Sys' }] },
        contents: [{ role: 'user', parts: [{ text: '21*2?' }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
      },
      'gemini-2.5-flash',
      false,
    );
    expect(req.model).toBe('gemini-2.5-flash');
    expect(req.temperature).toBe(0.2);

    const res = await win.fetch(
      'https://aistudiobridge.invalid/v1beta/models/gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '21*2?' }] }] }),
      },
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      candidates: Array<{ content: { parts: Array<{ text?: string; thought?: boolean }> } }>;
    };
    expect(data.candidates[0].content.parts).toEqual([
      { text: 'Step 1', thought: true },
      { text: 'Answer 42' },
    ]);

    uninstall();
    detachRelay();
  });
});

describe('Keep-Alive & XHR WAA proof capture', () => {
  it('starts and cleanly stops tab keep-alive controller', () => {
    const ctrl = startTabKeepAlive({
      enableSilentAudio: false,
      enableWorkerHeartbeat: false,
      heartbeatIntervalMs: 5000,
    });
    expect(ctrl.getStatus().running).toBe(true);
    ctrl.stop();
    expect(ctrl.getStatus().running).toBe(false);
  });

  it('captures WAA proof from XMLHttpRequest.send in addition to fetch', () => {
    setCachedWaaProof(null);
    class FakeXHR {
      open(_method: string, _url: string) {}
      send(_body?: unknown) {}
    }
    const fakeWin = {
      fetch: async () => new Response('ok'),
      XMLHttpRequest: FakeXHR,
    } as unknown as Window & typeof globalThis;
    const uninstall = installWaaProofCapture(fakeWin);
    const xhr = new FakeXHR();
    xhr.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent');
    xhr.send(JSON.stringify(['models/gemini-2.5-pro', [], [], [], '!waa_xhr_proof_token_1234567890']));
    expect(getCachedWaaProof()).toBe('!waa_xhr_proof_token_1234567890');
    uninstall();
    setCachedWaaProof(null);
  });

  it('actively triggers page input + Run to harvest fresh WAA proof and aborts dummy probe', async () => {
    setCachedWaaProof(null);
    let origSendCalled = false;
    class FakeXHR {
      open(_method: string, _url: string) {}
      send(_body?: unknown) { origSendCalled = true; }
      dispatchEvent(_ev: Event) { return true; }
    }
    const fakeWin = { fetch: async () => new Response('ok'), XMLHttpRequest: FakeXHR } as unknown as Window & typeof globalThis;
    const uninstall = installWaaProofCapture(fakeWin);

    let inputValue = '';
    const fakeInput = {
      tagName: 'TEXTAREA',
      get value() { return inputValue; },
      set value(v: string) { inputValue = v; },
      dispatchEvent: () => true,
    };
    const fakeBtn = {
      click() {
        const xhr = new FakeXHR();
        xhr.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/StreamGenerateContent');
        xhr.send(JSON.stringify(['models/gemini-2.5-pro', [], [], [], '!waa_auto_harvested_proof_999999']));
      },
    };
    const fakeDoc = {
      querySelector(sel: string) {
        if (sel.includes('textarea')) return fakeInput;
        if (sel.includes('button')) return fakeBtn;
        return null;
      },
    } as unknown as Document;

    const proof = await acquireWaaProofViaPage('hello world', { doc: fakeDoc, timeoutMs: 2000 });
    expect(proof).toBe('!waa_auto_harvested_proof_999999');
    expect(origSendCalled).toBe(false);
    expect(inputValue).toBe('');
    uninstall();
    setCachedWaaProof(null);
  });

  it('auto-acquires WAA proof when missing and auto-refreshes once on HTTP 403', async () => {
    const sentProofs: Array<string | null> = [];
    let callCount = 0;
    let acquireCalls = 0;
    const engine = new AIStudioRpcEngine({
      getCookie: () => '',
      getApiKey: () => null,
      getWaaProof: () => null,
      acquireWaaProof: async () => {
        acquireCalls++;
        return acquireCalls === 1 ? '!waa_first_proof_1111111111111' : '!waa_refreshed_proof_2222222222';
      },
      fetchImpl: async (url, init) => {
        if (String(url).includes('GetAiStudioBenefitTier')) {
          return new Response('[0,null,0]', { status: 200 });
        }
        callCount++;
        const body = JSON.parse(String(init?.body || '[]')) as unknown[];
        sentProofs.push((body[4] as string | null) ?? null);
        if (callCount === 1) return new Response('WAA rejected', { status: 403 });
        return new Response(JSON.stringify([[[[[[null, 'Recovered OK']], 'model']]]]), { status: 200 });
      },
    });

    let out = '';
    await engine.streamGenerate(
      { model: 'gemini-2.5-pro', stream: false, messages: [{ role: 'user', content: 'ping' }] },
      { onDelta: (d) => { out += d; } },
    );
    expect(acquireCalls).toBe(2);
    expect(sentProofs).toEqual(['!waa_first_proof_1111111111111', '!waa_refreshed_proof_2222222222']);
    expect(out).toBe('Recovered OK');
  });
});

describe('Account benefit tier & live ListModels callable filtering', () => {
  it('filters out paid-only, trial-locked (field 96), Ultra-only, and non-generateContent models', () => {
    const proTrial = parseBenefitTierResponse([1, null, 0]);
    expect(proTrial).toEqual({ tier: 1, isTrial: true, g1TierHeader: 'TIER1' });

    expect(
      isModelCallableForAccount(
        { id: 'gemini-3.8-flash', methods: ['generateContent', 'countTokens'] },
        proTrial,
      ),
    ).toBe(true);
    expect(
      isModelCallableForAccount(
        { id: 'gemini-3-flash-preview', methods: ['generateContent'], accessModes: [1, 3] },
        proTrial,
      ),
    ).toBe(true);
    expect(
      isModelCallableForAccount(
        { id: 'gemini-4-neon', methods: ['generateContent'], accessModes: [1, 3], paidSubOnly: true },
        proTrial,
      ),
    ).toBe(false);
    expect(
      isModelCallableForAccount(
        { id: 'antigravity-preview', methods: ['generateContent'], accessModes: [1] },
        proTrial,
      ),
    ).toBe(false);
    expect(
      isModelCallableForAccount(
        { id: 'gemini-live-1' },
        proTrial,
      ),
    ).toBe(false);
  });
});
