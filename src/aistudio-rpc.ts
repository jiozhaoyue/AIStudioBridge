import {
  normalizeToGeminiRequest,
  type GeminiPart,
  type NormalizedGeminiRequest,
  type OpenAIChatRequest,
  type OpenAIToolDef,
} from './protocol.js';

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

function encodePart(part: GeminiPart): unknown[] {
  if ('inlineData' in part) {
    // Part field 3 (index 2): inline data [mime, base64]
    return [null, null, [part.inlineData.mimeType, part.inlineData.data]];
  }
  // Part field 2 (index 1): text
  return [null, part.text];
}

function encodeTools(tools: OpenAIToolDef[] | undefined, enableSearchSuffix: boolean): unknown[] | null {
  const entries: unknown[] = [];
  const fnDecls: unknown[] = [];
  let hasWebSearch = enableSearchSuffix;
  let hasImageSearch = false;
  let hasCodeExec = false;
  let hasUrlContext = false;
  let hasMaps = false;

  for (const t of tools ?? []) {
    const type = String(t.type || '').toLowerCase();
    if (type === 'function' || (!type && (t.function?.name || t.name))) {
      const fn = t.function ?? { name: t.name || '', description: t.description, parameters: t.parameters };
      if (fn.name) fnDecls.push([fn.name, fn.description ?? null, fn.parameters ?? null]);
    } else if (type === 'web_search' || type === 'web_search_preview' || type === 'googlesearch' || type === 'google_search') {
      hasWebSearch = true;
    } else if (type === 'image_search' || type === 'imagesearch') {
      hasImageSearch = true;
    } else if (type === 'code_interpreter' || type === 'codeexecution' || type === 'code_execution') {
      hasCodeExec = true;
    } else if (type === 'url_context' || type === 'urlcontext') {
      hasUrlContext = true;
    } else if (type === 'google_maps' || type === 'googlemaps') {
      hasMaps = true;
    }
  }

  // Verified MakerSuiteService Tool shapes from Mag1cFall/AIStudio2API docs/protocol.md §6
  if (fnDecls.length) entries.push([null, fnDecls]);
  if (hasCodeExec) entries.push([[]]);
  if (hasWebSearch || hasImageSearch) {
    const searchTypes: unknown[] = [hasWebSearch ? [] : null];
    if (hasImageSearch) searchTypes.push([]);
    entries.push([null, null, null, [null, searchTypes]]);
  }
  if (hasUrlContext) entries.push([null, null, null, null, null, null, null, []]);
  if (hasMaps) entries.push([null, null, null, null, null, null, null, null, null, null, []]);

  return entries.length ? entries : null;
}

/**
 * Builds MakerSuiteService's verified sparse JSPB array payload aligned with
 * Mag1cFall/AIStudio2API (`docs/protocol.md` §4 & §6):
 *   Root indices:
 *     0  (field 1) : `models/<MODEL_ID>`
 *     1  (field 2) : contents
 *     2  (field 3) : safetySettings
 *     3  (field 4) : generationConfig
 *     4  (field 5) : fresh WAA proof (null when omitted)
 *     5  (field 6) : systemInstruction ([parts, 'user'])
 *     6  (field 7) : tools
 *     10 (field 11): fixed 1
 *     13 (field 14): toolConfig ([[null, null, timezone]])
 */
export function buildMakerSuiteGeneratePayload(
  req: NormalizedGeminiRequest,
  options: { waaProof?: string | null; timezone?: string } = {},
): unknown[] {
  const contents = req.contents.map((turn) => [turn.parts.map(encodePart), turn.role]);
  const safetySettings = [
    [null, null, 7, 5],
    [null, null, 8, 5],
    [null, null, 9, 5],
    [null, null, 10, 5],
  ];

  const gc = req.generationConfig;
  const generationConfig: unknown[] = new Array(19).fill(null);
  if (gc.stopSequences?.length) generationConfig[1] = gc.stopSequences;
  generationConfig[3] = gc.maxOutputTokens ?? null;
  generationConfig[4] = gc.temperature ?? null;
  generationConfig[5] = gc.topP ?? null;
  if (gc.topK !== undefined) generationConfig[6] = gc.topK;
  if (gc.responseMimeType) generationConfig[7] = gc.responseMimeType;
  if (gc.responseSchema) generationConfig[8] = gc.responseSchema;
  generationConfig[13] = 1;
  if (gc.thinkingLevel !== undefined || gc.thinkingBudget !== undefined) {
    generationConfig[16] = [1, gc.thinkingBudget ?? null, null, gc.thinkingLevel ?? null];
  }
  if (gc.seed !== undefined) generationConfig[18] = gc.seed;
  while (generationConfig.length > 14 && generationConfig[generationConfig.length - 1] === null) {
    generationConfig.pop();
  }

  const systemInstruction = req.systemInstruction
    ? [req.systemInstruction.parts.map((p) => [null, p.text]), 'user']
    : null;
  const tools = encodeTools(req.tools, req.enableSearchSuffix);
  const tz = options.timezone || (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const root: unknown[] = [
    `models/${req.model}`,
    contents,
    safetySettings,
    generationConfig,
    options.waaProof ?? null,
    systemInstruction,
    tools,
    null,
    null,
    null,
    1,
    null,
    null,
    [[null, null, tz]],
  ];
  return root;
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  defaultTemperature?: number;
  defaultTopP?: number;
  defaultTopK?: number;
}

/**
 * Parses MakerSuiteService `ListModels` response rows per Mag1cFall/AIStudio2API §4.
 */
export function parseListModelsResponse(raw: unknown): DiscoveredModel[] {
  const rows = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : [];
  const models: DiscoveredModel[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
    const id = row[0].replace(/^models\//, '');
    if (!id) continue;
    models.push({
      id,
      displayName: typeof row[3] === 'string' ? row[3] : undefined,
      inputTokenLimit: typeof row[5] === 'number' ? row[5] : undefined,
      outputTokenLimit: typeof row[6] === 'number' ? row[6] : undefined,
      defaultTemperature: typeof row[8] === 'number' ? row[8] : undefined,
      defaultTopP: typeof row[9] === 'number' ? row[9] : undefined,
      defaultTopK: typeof row[10] === 'number' ? row[10] : undefined,
    });
  }
  return models;
}

function collectProtobufTextLeaves(node: unknown, out: string[]): void {
  if (!Array.isArray(node)) return;
  if (node.length >= 2 && node[0] === null && typeof node[1] === 'string' && node[1].length > 0) {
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

let cachedWaaProof: string | null = null;
let cachedWaaProofAt = 0;
const WAA_PROOF_TTL_MS = 10 * 60 * 1000;

export function getCachedWaaProof(): string | null {
  if (!cachedWaaProof) return null;
  if (Date.now() - cachedWaaProofAt > WAA_PROOF_TTL_MS) {
    cachedWaaProof = null;
    return null;
  }
  return cachedWaaProof;
}

export function setCachedWaaProof(proof: string | null): void {
  cachedWaaProof = proof && proof.length > 0 ? proof : null;
  cachedWaaProofAt = cachedWaaProof ? Date.now() : 0;
}

export function extractWaaProofFromBody(body: unknown): string | null {
  if (typeof body !== 'string' || !body.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(body) as unknown[];
    if (Array.isArray(parsed) && typeof parsed[4] === 'string' && parsed[4].length > 16) {
      return parsed[4];
    }
  } catch {
    // ignore non-JSON bodies
  }
  return null;
}

/**
 * Passively observes AI Studio's own MakerSuiteService RPC calls on aistudio.google.com
 * to cache the freshest WAA proof (root[4]) without altering page behavior.
 */
export function installWaaProofCapture(
  targetWindow: Window & typeof globalThis = globalThis as Window & typeof globalThis,
): () => void {
  if (typeof targetWindow.fetch !== 'function') return () => undefined;
  const origFetch = targetWindow.fetch;
  const boundFetch = origFetch.bind(targetWindow);
  const patchedFetch: typeof fetch = (input, init) => {
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('MakerSuiteService/')) {
        const proof = extractWaaProofFromBody(init?.body);
        if (proof) setCachedWaaProof(proof);
      }
    } catch {
      // passive capture must never throw
    }
    return boundFetch(input, init);
  };
  targetWindow.fetch = patchedFetch;
  return () => {
    if (targetWindow.fetch === patchedFetch) targetWindow.fetch = origFetch;
  };
}

export interface RpcEngineOptions {
  fetchImpl?: typeof fetch;
  getCookie?: () => string;
  getApiKey?: () => string | null;
  getWaaProof?: () => string | null;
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
  private readonly getWaaProof: () => string | null;
  private readonly origin: string;

  constructor(options: RpcEngineOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.getCookie =
      options.getCookie ?? (() => (typeof document !== 'undefined' ? document.cookie : ''));
    this.getApiKey = options.getApiKey ?? extractApiKeyFromPage;
    this.getWaaProof = options.getWaaProof ?? getCachedWaaProof;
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
    const wireBody = buildMakerSuiteGeneratePayload(req, { waaProof: this.getWaaProof() });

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

  async listModels(): Promise<DiscoveredModel[]> {
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/ListModels`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: '[]',
    });
    if (!res.ok) throw new Error(`ListModels failed (${res.status})`);
    return parseListModelsResponse(await res.json());
  }

  async countTokens(payload: OpenAIChatRequest): Promise<unknown> {
    const req = normalizeToGeminiRequest(payload);
    const contents = req.contents.map((turn) => [turn.parts.map(encodePart), turn.role]);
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
