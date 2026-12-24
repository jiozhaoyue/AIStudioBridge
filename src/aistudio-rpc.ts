import { normalizeToGeminiRequest, type OpenAIChatRequest } from './protocol.js';

const MAKERSUITE_BASE =
  'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService';

async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SubtleCrypto unavailable');
  const hash = await subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildSapisidAuthHeader(
  cookieString = '',
  origin = 'https://aistudio.google.com',
): Promise<string | null> {
  const match = cookieString.match(/(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/);
  if (!match) return null;
  const ts = Math.floor(Date.now() / 1000);
  const digest = await sha1Hex(`${ts} ${match[1]} ${origin}`);
  return `SAPISIDHASH ${ts}_${digest}`;
}

export function extractTextDeltasFromChunk(rawChunk: string): string[] {
  const deltas: string[] = [];
  for (const line of String(rawChunk || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const candidate = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (candidate === '[DONE]') continue;
    try {
      const parsed = JSON.parse(candidate) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        text?: string;
      };
      const parts = parsed.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          if (typeof p?.text === 'string' && p.text) deltas.push(p.text);
        }
      } else if (typeof parsed.text === 'string' && parsed.text) {
        deltas.push(parsed.text);
      }
    } catch {
      // Partial chunk ignored until next line arrives
    }
  }
  return deltas;
}

export interface RpcEngineOptions {
  fetchImpl?: typeof fetch;
  getCookie?: () => string;
  origin?: string;
}

export interface StreamGenerateHooks {
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
}

export class AIStudioRpcEngine {
  private readonly fetchImpl: typeof fetch;
  private readonly getCookie: () => string;
  private readonly origin: string;

  constructor(options: RpcEngineOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.getCookie =
      options.getCookie ?? (() => (typeof document !== 'undefined' ? document.cookie : ''));
    this.origin = options.origin ?? 'https://aistudio.google.com';
  }

  private async headers(): Promise<Record<string, string>> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json+protobuf',
      'X-Goog-AuthUser': '0',
    };
    const auth = await buildSapisidAuthHeader(this.getCookie(), this.origin);
    if (auth) h.Authorization = auth;
    return h;
  }

  async streamGenerate(payload: OpenAIChatRequest, hooks: StreamGenerateHooks): Promise<void> {
    const req = normalizeToGeminiRequest(payload);
    const rpcMethod = req.channel === 'build' ? 'StreamGenerateContent' : 'GenerateContent';

    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/${rpcMethod}`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify({
        model: `models/${req.model}`,
        contents: req.contents,
        systemInstruction: req.systemInstruction,
        generationConfig: req.generationConfig,
      }),
      signal: hooks.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`AI Studio RPC failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    if (!res.body) {
      const fullText = await res.text();
      for (const delta of extractTextDeltasFromChunk(fullText)) hooks.onDelta(delta);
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
      buffer = lines.pop() ?? '';
      for (const delta of extractTextDeltasFromChunk(lines.join('\n'))) hooks.onDelta(delta);
    }
    if (buffer.trim()) {
      for (const delta of extractTextDeltasFromChunk(buffer)) hooks.onDelta(delta);
    }
  }

  async countTokens(payload: OpenAIChatRequest): Promise<unknown> {
    const req = normalizeToGeminiRequest(payload);
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/CountTokens`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify({ model: `models/${req.model}`, contents: req.contents }),
    });
    if (!res.ok) throw new Error(`CountTokens failed (${res.status})`);
    return res.json();
  }

  async listDriveSessions(): Promise<unknown> {
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/ListPrompts`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify({ pageSize: 50 }),
    });
    if (!res.ok) throw new Error(`ListPrompts failed (${res.status})`);
    return res.json();
  }
}
