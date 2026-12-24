import { buildMakerSuiteGeneratePayload } from '../src/aistudio-rpc.js';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
import { describe, it, expect } from 'vitest';
import {
  parseBridgeMessage,
  MSG_TYPE,
  normalizeToGeminiRequest,
  formatOpenAISSEChunk,
  formatOpenAICompletion,
} from '../src/protocol.js';
import { extractTextDeltasFromChunk, buildSapisidAuthHeader } from '../src/aistudio-rpc.js';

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
    expect(out.contents[2].parts[0].text).toBe('Next turn');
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

  it('encodes MakerSuite positional protobuf-JSON payload and parses protobuf array deltas', () => {
    const req = normalizeToGeminiRequest({
      model: 'gemini-2.5-pro',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
      ],
      temperature: 0.7,
    });
    const wire = buildMakerSuiteGeneratePayload(req);
    expect(wire[0]).toBe('models/gemini-2.5-pro');
    expect(Array.isArray(wire[1])).toBe(true);
    expect(wire[4]).toEqual([[[null, 'Be brief.']], 'system']);

    const protoChunk = JSON.stringify([[[[[null, 'Hello '], [null, 'world!']], 'model']]]);
    expect(extractTextDeltasFromChunk(protoChunk)).toEqual(['Hello ', 'world!']);
  });
});
