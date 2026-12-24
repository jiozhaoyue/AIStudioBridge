import { normalizeToGeminiRequest, type NormalizedGeminiRequest, type OpenAIChatRequest } from './protocol.js';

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

/**
 * Extracts Google API key (`AIza...`) from the live AI Studio page config
 * (`window.WIZ_global_data` or inline script tags) when running inside aistudio.google.com.
 */
export function extractApiKeyFromPage(): string | null {
  try {
    const wiz = (globalThis as Record<string, unknown>).WIZ_global_data as
      | Record<string, unknown>
      | undefined;
    if (wiz) {
      for (const val of Object.values(wiz)) {
        if (typeof val === 'string' && /^AIza[0-9A-Za-z_-]{30,}$/.test(val)) {
          return val;
        }
      }
    }
    if (typeof document !== 'undefined') {
      for (const script of Array.from(document.querySelectorAll('script'))) {
        const txt = script.textContent || '';
        const match = txt.match(/AIza[0-9A-Za-z_-]{30,45}/);
        if (match) return match[0];
      }
    }
  } catch {
    // Fallback to cookie-only auth
  }
  return null;
}

/**
 * Builds MakerSuiteService's positional protobuf-JSON array payload for
 * `GenerateContent` / `StreamGenerateContent`:
 *   [modelName, contentsArray, safetySettings, generationConfigArray, systemInstructionArray]
 */
export function buildMakerSuiteGeneratePayload(req: NormalizedGeminiRequest): unknown[] {
  const contents = req.contents.map((turn) => [
    turn.parts.map((p) => [null, p.text]),
    turn.role,
  ]);
  const safetySettings = [
    [null, null, 7, 5],
    [null, null, 8, 5],
    [null, null, 9, 5],
    [null, null, 10, 5],
  ];
  const generationConfig: unknown[] = [
    null,
    null,
    null,
    req.generationConfig.maxOutputTokens ?? null,
    req.generationConfig.temperature ?? null,
    req.generationConfig.topP ?? null,
    null,
    null,
    null,
  ];
  const systemInstruction = req.systemInstruction
    ? [req.systemInstruction.parts.map((p) => [null, p.text]), 'system']
    : null;

  return [`models/${req.model}`, contents, safetySettings, generationConfig, systemInstruction];
}

function collectProtobufTextLeaves(node: unknown, out: string[]): void {
  if (!Array.isArray(node)) return;
  // MakerSuite part node shape: [null, "text delta", ...]
  if (node.length >= 2 && node[0] === null && typeof node[1] === 'string' && node[1].length > 0) {
    // Exclude model/role/metadata tokens like "model" or "STOP"
    const candidate = node[1];
    if (candidate !== 'model' && candidate !== 'user' && candidate !== 'STOP') {
      out.push(candidate);
    }
    return;
  }
  for (const child of node) {
    if (Array.isArray(child)) collectProtobufTextLeaves(child, out);
  }
}

export function extractTextDeltasFromChunk(rawChunk: string): string[] {
  const deltas: string[] = [];
  for (const line of String(rawChunk || '').split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^,+/, '').replace(/,+$/, '');
    if (!trimmed || trimmed === '[' || trimmed === ']') continue;
    const candidate = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (candidate === '[DONE]') continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (Array.isArray(parsed)) {
        collectProtobufTextLeaves(parsed, deltas);
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          text?: string;
        };
        const parts = obj.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const p of parts) {
            if (typeof p?.text === 'string' && p.text) deltas.push(p.text);
          }
        } else if (typeof obj.text === 'string' && obj.text) {
          deltas.push(obj.text);
        }
      }
    } catch {
      // Partial chunk ignored until complete JSON frame arrives
    }
  }
  return deltas;
}

export interface RpcEngineOptions {
  fetchImpl?: typeof fetch;
  getCookie?: () => string;
  getApiKey?: () => string | null;
  origin?: string;
}

export interface StreamGenerateHooks {
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
}

export class AIStudioRpcEngine {
  private readonly fetchImpl: typeof fetch;
  private readonly getCookie: () => string;
  private readonly getApiKey: () => string | null;
  private readonly origin: string;

  constructor(options: RpcEngineOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.getCookie =
      options.getCookie ?? (() => (typeof document !== 'undefined' ? document.cookie : ''));
    this.getApiKey = options.getApiKey ?? extractApiKeyFromPage;
    this.origin = options.origin ?? 'https://aistudio.google.com';
  }

  private async headers(): Promise<Record<string, string>> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json+protobuf',
      'X-Goog-AuthUser': '0',
      'X-User-Agent': 'grpc-web-javascript/0.1',
    };
    const auth = await buildSapisidAuthHeader(this.getCookie(), this.origin);
    if (auth) h.Authorization = auth;
    const apiKey = this.getApiKey();
    if (apiKey) h['X-Goog-Api-Key'] = apiKey;
    return h;
  }

  async streamGenerate(payload: OpenAIChatRequest, hooks: StreamGenerateHooks): Promise<void> {
    const req = normalizeToGeminiRequest(payload);
    const rpcMethod = payload.stream ? 'StreamGenerateContent' : 'GenerateContent';
    const wireBody = buildMakerSuiteGeneratePayload(req);

    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/${rpcMethod}`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify(wireBody),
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
    const contents = req.contents.map((turn) => [turn.parts.map((p) => [null, p.text]), turn.role]);
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/CountTokens`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify([`models/${req.model}`, contents]),
    });
    if (!res.ok) throw new Error(`CountTokens failed (${res.status})`);
    return res.json();
  }

  async listDriveSessions(): Promise<unknown> {
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/ListPrompts`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: JSON.stringify([50]),
    });
    if (!res.ok) throw new Error(`ListPrompts failed (${res.status})`);
    return res.json();
  }
}
