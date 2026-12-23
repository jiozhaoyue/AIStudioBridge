import { normalizeToGeminiRequest } from './protocol.js';

const MAKERSUITE_BASE =
  'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService';

async function sha1Hex(input) {
  const data = new TextEncoder().encode(input);
  let subtle = globalThis.crypto?.subtle;
  if (!subtle && typeof process !== 'undefined' && process.versions?.node) {
    const mod = await import('node:crypto');
    subtle = mod.webcrypto.subtle;
  }
  const hash = await subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildSapisidAuthHeader(cookieString = '', origin = 'https://aistudio.google.com') {
  const match = cookieString.match(/(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/);
  if (!match) return null;
  const sapisid = match[1];
  const ts = Math.floor(Date.now() / 1000);
  const digest = await sha1Hex(`${ts} ${sapisid} ${origin}`);
  return `SAPISIDHASH ${ts}_${digest}`;
}

export function extractTextDeltasFromChunk(rawChunk) {
  const deltas = [];
  const lines = String(rawChunk || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const jsonCandidate = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (jsonCandidate === '[DONE]') continue;
    try {
      const parsed = JSON.parse(jsonCandidate);
      const parts = parsed?.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          if (typeof p?.text === 'string' && p.text) deltas.push(p.text);
        }
      } else if (typeof parsed?.text === 'string' && parsed.text) {
        deltas.push(parsed.text);
      }
    } catch {
      // Partial JSON framing across network chunks is ignored until complete
    }
  }
  return deltas;
}

export class AIStudioRpcEngine {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));
    this.getCookie = options.getCookie || (() => (typeof document !== 'undefined' ? document.cookie : ''));
    this.origin = options.origin || 'https://aistudio.google.com';
  }

  async _headers() {
    const headers = {
      'Content-Type': 'application/json+protobuf',
      'X-Goog-AuthUser': '0',
    };
    const auth = await buildSapisidAuthHeader(this.getCookie(), this.origin);
    if (auth) headers.Authorization = auth;
    return headers;
  }

  async streamGenerate(payload, { signal, onDelta }) {
    const req = normalizeToGeminiRequest(payload);
    const rpcMethod = req.channel === 'build' ? 'StreamGenerateContent' : 'GenerateContent';
    const endpoint = `${MAKERSUITE_BASE}/${rpcMethod}`;

    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: await this._headers(),
      body: JSON.stringify({
        model: `models/${req.model}`,
        contents: req.contents,
        systemInstruction: req.systemInstruction,
        generationConfig: req.generationConfig,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`AI Studio RPC failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    if (!res.body) {
      const fullText = await res.text();
      for (const delta of extractTextDeltasFromChunk(fullText)) onDelta(delta);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const delta of extractTextDeltasFromChunk(lines.join('\n'))) {
        onDelta(delta);
      }
    }
    if (buffer.trim()) {
      for (const delta of extractTextDeltasFromChunk(buffer)) onDelta(delta);
    }
  }

  async countTokens(payload) {
    const req = normalizeToGeminiRequest(payload);
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/CountTokens`, {
      method: 'POST',
      credentials: 'include',
      headers: await this._headers(),
      body: JSON.stringify({
        model: `models/${req.model}`,
        contents: req.contents,
      }),
    });
    if (!res.ok) throw new Error(`CountTokens failed (${res.status})`);
    return res.json();
  }

  async listDriveSessions() {
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/ListPrompts`, {
      method: 'POST',
      credentials: 'include',
      headers: await this._headers(),
      body: JSON.stringify({ pageSize: 50 }),
    });
    if (!res.ok) throw new Error(`ListPrompts failed (${res.status})`);
    return res.json();
  }
}
