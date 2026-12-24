import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
import { describe, it, expect, vi } from 'vitest';
import { installOpenAIFetchInterceptor, type MainWorldBridgeApi } from '../src/page-bridge-channel.js';
import { DEFAULT_BRIDGE_BASE_URL, generateBridgeKey } from '../src/protocol.js';

function createFakeWindow(initialFetch: typeof fetch) {
  return {
    location: { href: 'https://jiozhaoyue.github.io/PureLuker/' },
    fetch: initialFetch,
  } as unknown as Window & typeof globalThis;
}

describe('AIStudioBridge standard OpenAI fetch interceptor & key generator', () => {
  it('generates unique 256-bit CSPRNG bearer keys', () => {
    const k1 = generateBridgeKey();
    const k2 = generateBridgeKey();
    expect(k1).toMatch(/^asb_[0-9a-f]{64}$/);
    expect(k2).toMatch(/^asb_[0-9a-f]{64}$/);
    expect(k1).not.toBe(k2);
  });

  it('intercepts /v1/models and /v1/chat/completions and passes unrelated URLs through', async () => {
    const passthroughFetch = vi.fn(async () => new Response('external-ok', { status: 200 }));
    const win = createFakeWindow(passthroughFetch as unknown as typeof fetch);

    const chatMock = vi.fn(async (payload, _opts) =>
      payload.stream
        ? new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        : new Response(JSON.stringify({ id: 'c1', choices: [{ message: { role: 'assistant', content: 'hi' } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
    );

    const bridge: MainWorldBridgeApi = {
      version: '0.0.1',
      ping: async () => ({ ready: true }),
      chatCompletions: chatMock,
    };

    const uninstall = installOpenAIFetchInterceptor(bridge, win);

    // 1. /v1/models on RFC 2606 .invalid placeholder URL
    const modelsRes = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
    expect(modelsRes.status).toBe(200);
    const modelsBody = (await modelsRes.json()) as { data: Array<{ id: string }> };
    expect(modelsBody.data.some((m) => m.id === 'gemini-2.5-pro')).toBe(true);

    // 2. Non-stream chat completion
    const jsonRes = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-2.5-pro', stream: false, messages: [{ role: 'user', content: 'ping' }] }),
    });
    expect(jsonRes.status).toBe(200);
    expect(((await jsonRes.json()) as { choices: Array<{ message: { content: string } }> }).choices[0].message.content).toBe('hi');

    // 3. Stream SSE on legacy bridge.local alias
    const sseRes = await win.fetch('https://bridge.local/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-2.5-flash', stream: true, messages: [{ role: 'user', content: 'ping' }] }),
    });
    expect(await sseRes.text()).toContain('data: [DONE]');

    // 4. Unrelated external URL passes straight through
    const extRes = await win.fetch('https://api.openai.com/v1/models');
    expect(await extRes.text()).toBe('external-ok');
    expect(passthroughFetch).toHaveBeenCalledTimes(1);

    uninstall();
    expect(win.fetch).toBe(passthroughFetch);
  });

  it('enforces optional bearer key when configured', async () => {
    const win = createFakeWindow(vi.fn() as unknown as typeof fetch);
    const bridge: MainWorldBridgeApi = {
      version: '0.0.1',
      ping: async () => ({ ready: true }),
      chatCompletions: vi.fn(async () => new Response('{}', { status: 200 })),
    };
    const key = generateBridgeKey();
    installOpenAIFetchInterceptor(bridge, win, { requiredKey: key });

    const denied = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
    expect(denied.status).toBe(401);

    const allowed = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(allowed.status).toBe(200);
  });
});

import {
  AIStudioRpcEngine,
  extractWaaProofFromBody,
  getCachedWaaProof,
  installWaaProofCapture,
  setCachedWaaProof,
} from '../src/aistudio-rpc.js';

describe('AIStudioBridge live ListModels & passive WAA proof capture', () => {
  it('uses live bridge.listModels() for /v1/models and falls back on error', async () => {
    const win = createFakeWindow(vi.fn() as unknown as typeof fetch);
    const liveBridge: MainWorldBridgeApi = {
      version: '0.0.1',
      ping: async () => ({ ready: true }),
      listModels: async () => ['gemini-3.0-pro-exp', 'gemini-2.5-pro'],
      chatCompletions: vi.fn(async () => new Response('{}', { status: 200 })),
    };
    const uninstall = installOpenAIFetchInterceptor(liveBridge, win);
    const res = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((m) => m.id)).toEqual(['gemini-3.0-pro-exp', 'gemini-2.5-pro']);
    uninstall();

    const failBridge: MainWorldBridgeApi = {
      version: '0.0.1',
      ping: async () => ({ ready: true }),
      listModels: async () => {
        throw new Error('tab closed');
      },
      chatCompletions: vi.fn(async () => new Response('{}', { status: 200 })),
    };
    const uninstall2 = installOpenAIFetchInterceptor(failBridge, win);
    const fallbackRes = await win.fetch(`${DEFAULT_BRIDGE_BASE_URL}/models`);
    const fallbackBody = (await fallbackRes.json()) as { data: Array<{ id: string }> };
    expect(fallbackBody.data.some((m) => m.id === 'gemini-2.5-pro')).toBe(true);
    uninstall2();
  });

  it('passively captures fresh WAA proof from AI Studio RPC fetch and injects root[4]', async () => {
    setCachedWaaProof(null);
    const sampleProof = 'WAA_FRESH_PROOF_TOKEN_0123456789ABCDEF';
    const rawBody = JSON.stringify(['models/gemini-2.5-pro', [], [], [], sampleProof]);
    expect(extractWaaProofFromBody(rawBody)).toBe(sampleProof);

    const baseFetch = vi.fn(async () => new Response('[]', { status: 200 }));
    const win = createFakeWindow(baseFetch as unknown as typeof fetch);
    const uninstall = installWaaProofCapture(win);
    await win.fetch(
      'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/StreamGenerateContent',
      { method: 'POST', body: rawBody },
    );
    expect(getCachedWaaProof()).toBe(sampleProof);
    uninstall();

    let sentWire: unknown[] = [];
    const mockRpcFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentWire = JSON.parse(String(init?.body || '[]')) as unknown[];
      return new Response('[[null,"ok"]]', { status: 200 });
    });
    const engine = new AIStudioRpcEngine({
      fetchImpl: mockRpcFetch as unknown as typeof fetch,
      getCookie: () => '',
      getApiKey: () => 'AIzaSyTestKey12345678901234567890123456',
    });
    const deltas: string[] = [];
    await engine.streamGenerate(
      { model: 'gemini-2.5-pro', stream: false, messages: [{ role: 'user', content: 'hi' }] },
      { onDelta: (d) => deltas.push(d) },
    );
    expect(sentWire[4]).toBe(sampleProof);
    setCachedWaaProof(null);
  });
});
