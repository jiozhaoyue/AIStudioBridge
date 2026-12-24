import {
  buildMakerSuiteGeneratePayload,
  extractTextDeltasFromChunk,
  buildSapisidAuthHeader,
  parseListModelsResponse,
} from '../src/aistudio-rpc.js';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
import { describe, it, expect } from 'vitest';
import {
  parseBridgeMessage,
  parseModelSpec,
  MSG_TYPE,
  normalizeToGeminiRequest,
  formatOpenAISSEChunk,
  formatOpenAICompletion,
} from '../src/protocol.js';

describe('AIStudioBridge zero-dependency protocol & RPC helpers', () => {
  it('validates and normalizes OpenAI chat requests into Gemini contents', () => {
    const out = normalizeToGeminiRequest({
      model: 'gemini-2.5-pro',
      channel: 'build',
      stream: true,
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi!' },
        { role: 'user', content: [{ type: 'text', text: 'Next turn' }] },
      ],
    });
    expect(out.channel).toBe('build');
    expect(out.systemInstruction?.parts[0]?.text).toBe('Be concise.');
    expect(out.contents).toHaveLength(3);
    expect(out.contents[1].role).toBe('model');
    expect(out.contents[2].parts[0]).toEqual({ text: 'Next turn' });
  });

  it('rejects malformed bridge messages via zero-dependency type guard', () => {
    expect(parseBridgeMessage({ type: 'UNKNOWN', id: '1' })).toBeNull();
    expect(parseBridgeMessage({ type: MSG_TYPE.CHUNK, id: 'c1', delta: 123 })).toBeNull();
    expect(parseBridgeMessage({ type: MSG_TYPE.PING, id: 'p1' })).toEqual({ type: MSG_TYPE.PING, id: 'p1' });
  });

  it('extracts text deltas from MakerSuite candidate streams', () => {
    const raw = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hel' }] } }] })}`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'lo!' }] } }] })}`,
      'data: [DONE]',
    ].join('\n');
    expect(extractTextDeltasFromChunk(raw)).toEqual(['Hel', 'lo!']);
  });

  it('formats OpenAI SSE chunks and completion responses', () => {
    const sse = formatOpenAISSEChunk({ id: 'req_1', model: 'gemini-2.5-pro', deltaText: 'abc' });
    expect(sse.startsWith('data: ')).toBe(true);
    expect(JSON.parse(sse.slice(6).trim()).choices[0].delta.content).toBe('abc');

    const comp = formatOpenAICompletion({ id: 'req_1', model: 'gemini-2.5-pro', content: 'done' });
    expect(comp.choices[0].message.content).toBe('done');
  });

  it('computes SAPISIDHASH authorization header from cookie', async () => {
    const header = await buildSapisidAuthHeader('FOO=1; SAPISID=abc123def; BAR=2');
    expect(header).toMatch(/^SAPISIDHASH \d+_[0-9a-f]{40}$/);
  });

  it('encodes verified MakerSuite JSPB slots matching Mag1cFall/AIStudio2API (system at index 5, WAA at index 4, tools at index 6)', () => {
    const req = normalizeToGeminiRequest({
      model: 'gemini-2.5-pro(low)',
      messages: [
        { role: 'system', content: 'Be brief.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hi' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ],
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      max_tokens: 512,
      stop: ['END'],
      seed: 42,
      response_format: { type: 'json_object' },
      tools: [
        { type: 'function', function: { name: 'ping', description: 'Check service' } },
        { type: 'web_search' },
        { type: 'code_interpreter' },
        { type: 'url_context' },
        { type: 'google_maps' },
      ],
    });
    const wire = buildMakerSuiteGeneratePayload(req, { waaProof: '!PROOF', timezone: 'Asia/Shanghai' });
    expect(wire[0]).toBe('models/gemini-2.5-pro');
    expect(wire[4]).toBe('!PROOF');
    expect(wire[5]).toEqual([[[null, 'Be brief.']], 'user']);
    const gc = wire[3] as unknown[];
    expect(gc[1]).toEqual(['END']);
    expect(gc[3]).toBe(512);
    expect(gc[4]).toBe(0.7);
    expect(gc[5]).toBe(0.9);
    expect(gc[6]).toBe(40);
    expect(gc[7]).toBe('application/json');
    expect(gc[13]).toBe(1);
    expect(gc[16]).toEqual([1, null, null, 1]);
    expect(gc[18]).toBe(42);
    expect(wire[10]).toBe(1);
    expect(wire[13]).toEqual([[null, null, 'Asia/Shanghai']]);

    const tools = wire[6] as unknown[][];
    expect(tools[0]).toEqual([null, [['ping', 'Check service', null]]]);
    expect(tools[1]).toEqual([[]]);
    expect(tools[2]).toEqual([null, null, null, [null, [[]]]]);
    expect(tools[3]).toHaveLength(8);
    expect(tools[4]).toHaveLength(11);

    const userParts = ((wire[1] as unknown[][])[0][0]) as unknown[][];
    expect(userParts[0]).toEqual([null, 'Hi']);
    expect(userParts[1]).toEqual([null, null, ['image/png', 'AAAA']]);

    const protoChunk = JSON.stringify([[[[[null, 'Hello '], [null, 'world!']], 'model']]]);
    expect(extractTextDeltasFromChunk(protoChunk)).toEqual(['Hello ', 'world!']);
  });

  it('parses model suffixes and ListModels rows aligned with AIStudio2API', () => {
    expect(parseModelSpec('models/gemini-2.5-flash-search(16384)[1m]')).toEqual({
      model: 'gemini-2.5-flash',
      enableSearch: true,
      thinkingBudget: 16384,
      thinkingLevel: undefined,
    });
    const models = parseListModelsResponse([
      [['models/gemini-2.5-pro', null, '001', 'Gemini 2.5 Pro', null, 1048576, 65536, null, 1, 0.95, 64]],
    ]);
    expect(models).toEqual([
      {
        id: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        defaultTemperature: 1,
        defaultTopP: 0.95,
        defaultTopK: 64,
      },
    ]);
  });
});
