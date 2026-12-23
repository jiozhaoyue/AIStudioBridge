import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeToGeminiRequest,
  formatOpenAISSEChunk,
  formatOpenAICompletion,
} from '../src/protocol.js';
import { extractTextDeltasFromChunk, buildSapisidAuthHeader } from '../src/aistudio-rpc.js';

test('normalizeToGeminiRequest converts OpenAI messages and system prompt', () => {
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
  assert.equal(out.channel, 'build');
  assert.equal(out.systemInstruction.parts[0].text, 'Be concise.');
  assert.equal(out.contents.length, 3);
  assert.equal(out.contents[1].role, 'model');
  assert.equal(out.contents[2].parts[0].text, 'Next turn');
});

test('extractTextDeltasFromChunk parses MakerSuite candidate streams', () => {
  const raw = [
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hel' }] } }] })}`,
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'lo!' }] } }] })}`,
    'data: [DONE]',
  ].join('\n');
  assert.deepEqual(extractTextDeltasFromChunk(raw), ['Hel', 'lo!']);
});

test('OpenAI SSE and JSON formatting helpers produce valid shapes', () => {
  const sse = formatOpenAISSEChunk({ id: 'req_1', model: 'gemini-2.5-pro', deltaText: 'abc' });
  assert.ok(sse.startsWith('data: '));
  assert.ok(sse.endsWith('\n\n'));
  const parsed = JSON.parse(sse.slice(6).trim());
  assert.equal(parsed.choices[0].delta.content, 'abc');

  const comp = formatOpenAICompletion({ id: 'req_1', model: 'gemini-2.5-pro', content: 'done' });
  assert.equal(comp.choices[0].message.content, 'done');
});

test('buildSapisidAuthHeader computes SAPISIDHASH from cookie', async () => {
  const header = await buildSapisidAuthHeader('FOO=1; SAPISID=abc123def; BAR=2');
  assert.match(header, /^SAPISIDHASH \d+_[0-9a-f]{40}$/);
});
