import {
  normalizeToGeminiRequest,
  createRequestId,
  type GeminiPart,
  type NormalizedGeminiRequest,
  type OpenAIChatRequest,
  type OpenAIToolDef,
  type ToolCallDelta,
  type UsageInfo,
} from './protocol.js';
import {
  CAPABILITY_CODE_MAP,
  FINISH_REASON_BY_CODE,
  GENERATION_CONFIG_SLOTS,
  MAKERSUITE_ROOT_SLOTS,
  PART_SLOTS,
  TOOL_NAME_ALIASES,
} from './upstream-mappings.generated.js';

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
  const readCookie = (name: string): string | null => {
    const m = cookieString.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    return m ? m[1] : null;
  };
  const sapisid = readCookie('SAPISID');
  const p1 = readCookie('__Secure-1PAPISID');
  const p3 = readCookie('__Secure-3PAPISID');
  const primary = sapisid || p3;
  if (!primary && !p1) return null;
  const ts = Math.floor(Date.now() / 1000);
  const parts: string[] = [];
  if (primary) parts.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${primary} ${origin}`)}`);
  if (p1) parts.push(`SAPISID1PHASH ${ts}_${await sha1Hex(`${ts} ${p1} ${origin}`)}`);
  if (p3) parts.push(`SAPISID3PHASH ${ts}_${await sha1Hex(`${ts} ${p3} ${origin}`)}`);
  return parts.join(' ');
}

let capturedMakerSuiteApiKey: string | null = null;

export function setCapturedApiKey(key: string | null): void {
  capturedMakerSuiteApiKey = key && /^AIza[0-9A-Za-z_-]{30,}$/.test(key) ? key : null;
}

export function getCapturedApiKey(): string | null {
  return capturedMakerSuiteApiKey;
}

export interface CapturedMakerSuiteHeaders {
  visitId?: string | null;
  extBin?: string | null;
  g1Tier?: string | null;
}

const capturedHeaders: { visitId: string | null; extBin: string | null; g1Tier: string | null } = {
  visitId: null,
  extBin: null,
  g1Tier: null,
};

export function setCapturedHeaders(partial: CapturedMakerSuiteHeaders): void {
  if (partial.visitId) capturedHeaders.visitId = partial.visitId;
  if (partial.extBin) capturedHeaders.extBin = partial.extBin;
  if (partial.g1Tier) capturedHeaders.g1Tier = partial.g1Tier;
}

export function getCapturedHeaders(): Readonly<typeof capturedHeaders> {
  return capturedHeaders;
}

export function extractApiKeyFromPage(): string | null {
  if (capturedMakerSuiteApiKey) return capturedMakerSuiteApiKey;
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
    const arr: unknown[] = new Array(PART_SLOTS.inlineData + 1).fill(null);
    arr[PART_SLOTS.inlineData] = [part.inlineData.mimeType, part.inlineData.data];
    return arr;
  }
  return [null, part.text];
}

function matchToolAlias(rawType: string, canonical: string): boolean {
  const list = TOOL_NAME_ALIASES[canonical] || [];
  return list.some((alias) => rawType === alias || rawType.startsWith(`${alias}_`));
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
    if (
      (!type && (t.function?.name || t.name)) ||
      matchToolAlias(type, 'function')
    ) {
      const fn = t.function ?? {
        name: t.name || '',
        description: t.description,
        parameters: t.parameters ?? t.input_schema,
      };
      if (fn.name) fnDecls.push([fn.name, fn.description ?? null, fn.parameters ?? null]);
    } else if (matchToolAlias(type, 'google_search')) {
      hasWebSearch = true;
    } else if (matchToolAlias(type, 'image_search')) {
      hasImageSearch = true;
    } else if (matchToolAlias(type, 'code_execution')) {
      hasCodeExec = true;
    } else if (matchToolAlias(type, 'url_context')) {
      hasUrlContext = true;
    } else if (matchToolAlias(type, 'google_maps')) {
      hasMaps = true;
    }
  }

  // Verified MakerSuiteService Tool shapes synced from Mag1cFall/AIStudio2API docs/protocol.md §6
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
 * Builds MakerSuiteService's verified sparse JSPB array payload synced from
 * Mag1cFall/AIStudio2API (`src/upstream-mappings.generated.ts`).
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
  if (gc.stopSequences?.length) generationConfig[GENERATION_CONFIG_SLOTS.stopSequences] = gc.stopSequences;
  generationConfig[GENERATION_CONFIG_SLOTS.maxOutputTokens] = gc.maxOutputTokens ?? null;
  generationConfig[GENERATION_CONFIG_SLOTS.temperature] = gc.temperature ?? null;
  generationConfig[GENERATION_CONFIG_SLOTS.topP] = gc.topP ?? null;
  if (gc.topK !== undefined) generationConfig[GENERATION_CONFIG_SLOTS.topK] = gc.topK;
  if (gc.responseMimeType) generationConfig[GENERATION_CONFIG_SLOTS.responseMimeType] = gc.responseMimeType;
  if (gc.responseSchema) generationConfig[GENERATION_CONFIG_SLOTS.responseSchema] = gc.responseSchema;
  generationConfig[GENERATION_CONFIG_SLOTS.fixedOne] = 1;
  if (gc.thinkingLevel !== undefined || gc.thinkingBudget !== undefined) {
    generationConfig[GENERATION_CONFIG_SLOTS.thinkingConfig] = [
      1,
      gc.thinkingBudget ?? null,
      null,
      gc.thinkingLevel ?? null,
    ];
  }
  if (gc.seed !== undefined) generationConfig[GENERATION_CONFIG_SLOTS.seed] = gc.seed;
  while (generationConfig.length > 14 && generationConfig[generationConfig.length - 1] === null) {
    generationConfig.pop();
  }

  const systemInstruction = req.systemInstruction
    ? [req.systemInstruction.parts.map((p) => [null, p.text]), 'user']
    : null;
  const tools = encodeTools(req.tools, req.enableSearchSuffix);
  const tz =
    options.timezone ||
    (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } catch {
        return 'UTC';
      }
    })();

  const root: unknown[] = new Array(14).fill(null);
  root[MAKERSUITE_ROOT_SLOTS.model] = `models/${req.model}`;
  root[MAKERSUITE_ROOT_SLOTS.contents] = contents;
  root[MAKERSUITE_ROOT_SLOTS.safetySettings] = safetySettings;
  root[MAKERSUITE_ROOT_SLOTS.generationConfig] = generationConfig;
  root[MAKERSUITE_ROOT_SLOTS.waaProof] = options.waaProof ?? null;
  root[MAKERSUITE_ROOT_SLOTS.systemInstruction] = systemInstruction;
  root[MAKERSUITE_ROOT_SLOTS.tools] = tools;
  root[MAKERSUITE_ROOT_SLOTS.fixedOne] = 1;
  root[MAKERSUITE_ROOT_SLOTS.toolConfig] = [[null, null, tz]];
  return root;
}

export interface AccountBenefitTier {
  tier: 0 | 1 | 2 | 3;
  isTrial: boolean;
  g1TierHeader: 'TIER1' | 'TIER2' | null;
}

export function parseBenefitTierResponse(raw: unknown): AccountBenefitTier {
  const arr = Array.isArray(raw) ? raw : [];
  const rawTier = typeof arr[0] === 'number' ? arr[0] : 0;
  const tier = (rawTier === 1 || rawTier === 2 || rawTier === 3 ? rawTier : 0) as 0 | 1 | 2 | 3;
  const paidFlag = arr.length >= 3 ? Boolean(arr[2]) : true;
  const isTrial = (tier === 1 || tier === 2) && !paidFlag;
  const g1TierHeader = tier === 1 ? 'TIER1' : tier === 2 ? 'TIER2' : null;
  return { tier, isTrial, g1TierHeader };
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  defaultTemperature?: number;
  defaultTopP?: number;
  defaultTopK?: number;
  methods?: string[];
  accessModes?: number[];
  paid?: boolean;
  paidSubOnly?: boolean;
  capabilities?: string[];
}

export function isModelCallableForAccount(
  model: DiscoveredModel,
  benefit: AccountBenefitTier = { tier: 0, isTrial: false, g1TierHeader: null },
): boolean {
  if (!model.methods || !model.methods.includes('generateContent')) {
    return false;
  }
  const rawModes = model.accessModes ?? [];
  if (rawModes.length === 0) {
    return true;
  }
  const effectiveModes = rawModes.filter(
    (m) => !(benefit.isTrial && model.paidSubOnly && (m === 3 || m === 4)),
  );
  if (benefit.tier === 2 && (effectiveModes.includes(3) || effectiveModes.includes(4))) {
    return true;
  }
  if (benefit.tier === 1 && effectiveModes.includes(3)) {
    return true;
  }
  return false;
}

/**
 * Parses MakerSuiteService `ListModels` response rows synced with Mag1cFall/AIStudio2API §4.
 */
export function parseListModelsResponse(raw: unknown): DiscoveredModel[] {
  const rows = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : [];
  const models: DiscoveredModel[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
    const id = row[0].replace(/^models\//, '');
    if (!id) continue;
    const methods = Array.isArray(row[7])
      ? row[7].filter((m): m is string => typeof m === 'string')
      : undefined;
    const accessModes = Array.isArray(row[82])
      ? row[82].filter((m): m is number => typeof m === 'number')
      : undefined;
    const paid = row[77] === 2 ? true : undefined;
    const paidSubOnly = Boolean(row[95]) ? true : undefined;
    const capCodes = Array.isArray(row[64]) ? row[64] : [];
    const capabilities = capCodes
      .filter((c): c is number => typeof c === 'number')
      .map((c) => CAPABILITY_CODE_MAP[c] || `capability_code_${c}`);
    models.push({
      id,
      displayName: typeof row[3] === 'string' ? row[3] : undefined,
      inputTokenLimit: typeof row[5] === 'number' ? row[5] : undefined,
      outputTokenLimit: typeof row[6] === 'number' ? row[6] : undefined,
      defaultTemperature: typeof row[8] === 'number' ? row[8] : undefined,
      defaultTopP: typeof row[9] === 'number' ? row[9] : undefined,
      defaultTopK: typeof row[10] === 'number' ? row[10] : undefined,
      methods: methods?.length ? methods : undefined,
      accessModes: accessModes?.length ? accessModes : undefined,
      paid,
      paidSubOnly,
      capabilities: capabilities.length ? capabilities : undefined,
    });
  }
  return models;
}

/**
 * Decodes Google protobuf Struct/Value JSPB arrays (Mag1cFall/AIStudio2API §6):
 *   Struct: [[[key, Value], ...]]
 *   Value oneof indices 0..5: null | number | string | bool | Struct | ListValue
 */
export function decodeJspbValue(val: unknown): unknown {
  if (!Array.isArray(val)) return val ?? null;
  if (val[0] !== null && val[0] !== undefined) return null;
  if (typeof val[1] === 'number') return val[1];
  if (typeof val[2] === 'string') return val[2];
  if (typeof val[3] === 'boolean') return val[3];
  if (Array.isArray(val[4])) return decodeJspbStruct(val[4]);
  if (Array.isArray(val[5])) {
    const items = Array.isArray(val[5][0]) ? val[5][0] : [];
    return items.map((item) => decodeJspbValue(item));
  }
  return null;
}

export function decodeJspbStruct(structNode: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(structNode)) return out;
  const entries = Array.isArray(structNode[0]) ? structNode[0] : [];
  for (const entry of entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    out[entry[0]] = decodeJspbValue(entry[1]);
  }
  return out;
}

export type StreamEvent =
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string; signature?: string }
  | { kind: 'tool_call'; toolCall: ToolCallDelta }
  | { kind: 'usage'; usage: UsageInfo }
  | { kind: 'finish'; reason: string };

function isStructuredPart(node: unknown): node is unknown[] {
  if (!Array.isArray(node)) return false;
  if (node[0] !== null && node[0] !== undefined) return false;
  return (
    typeof node[PART_SLOTS.text] === 'string' ||
    Array.isArray(node[PART_SLOTS.functionCall])
  );
}

function extractEventsFromCandidateFrame(frame: unknown[], out: StreamEvent[]): boolean {
  let matched = false;
  const candidates = frame[0];
  if (Array.isArray(candidates) && Array.isArray(candidates[0])) {
    const cand = candidates[0] as unknown[];
    const content = cand[0];
    if (Array.isArray(content) && Array.isArray(content[0]) && content[1] === 'model') {
      const parts = content[0] as unknown[];
      for (const p of parts) {
        if (!Array.isArray(p)) continue;
        const isThought = Boolean(p[PART_SLOTS.thought]);
        const signature =
          typeof p[PART_SLOTS.thoughtSignature] === 'string'
            ? (p[PART_SLOTS.thoughtSignature] as string)
            : undefined;
        const fnCall = p[PART_SLOTS.functionCall];
        if (Array.isArray(fnCall) && typeof fnCall[0] === 'string' && fnCall[0]) {
          const argsObj = Array.isArray(fnCall[1]) ? decodeJspbStruct(fnCall[1]) : {};
          const callId =
            typeof fnCall[2] === 'string' && fnCall[2]
              ? fnCall[2]
              : `call_${createRequestId()}`;
          out.push({
            kind: 'tool_call',
            toolCall: {
              id: callId,
              name: fnCall[0],
              arguments: JSON.stringify(argsObj),
              thoughtSignature: signature,
            },
          });
          matched = true;
          continue;
        }
        const text = p[PART_SLOTS.text];
        if (typeof text === 'string' && text.length > 0) {
          if (isThought) {
            out.push({ kind: 'thought', text, signature });
          } else {
            out.push({ kind: 'text', text });
          }
          matched = true;
        }
      }
    }
    if (typeof cand[1] === 'number' && FINISH_REASON_BY_CODE[cand[1]]) {
      out.push({ kind: 'finish', reason: FINISH_REASON_BY_CODE[cand[1]].openai });
      matched = true;
    }
  }
  const usageArr = frame[2];
  if (Array.isArray(usageArr) && typeof usageArr[0] === 'number') {
    const promptTokens = usageArr[0] || 0;
    const completionTokens = typeof usageArr[1] === 'number' ? usageArr[1] : 0;
    const totalTokens =
      typeof usageArr[2] === 'number' ? usageArr[2] : promptTokens + completionTokens;
    out.push({ kind: 'usage', usage: { promptTokens, completionTokens, totalTokens } });
    matched = true;
  }
  return matched;
}

function collectFallbackParts(node: unknown, out: StreamEvent[]): void {
  if (!Array.isArray(node)) return;
  if (isStructuredPart(node)) {
    const isThought = Boolean(node[PART_SLOTS.thought]);
    const signature =
      typeof node[PART_SLOTS.thoughtSignature] === 'string'
        ? (node[PART_SLOTS.thoughtSignature] as string)
        : undefined;
    const fnCall = node[PART_SLOTS.functionCall];
    if (Array.isArray(fnCall) && typeof fnCall[0] === 'string' && fnCall[0]) {
      const argsObj = Array.isArray(fnCall[1]) ? decodeJspbStruct(fnCall[1]) : {};
      out.push({
        kind: 'tool_call',
        toolCall: {
          id: typeof fnCall[2] === 'string' && fnCall[2] ? fnCall[2] : `call_${createRequestId()}`,
          name: fnCall[0],
          arguments: JSON.stringify(argsObj),
          thoughtSignature: signature,
        },
      });
      return;
    }
    const candidate = node[PART_SLOTS.text];
    if (
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      candidate !== 'model' &&
      candidate !== 'user' &&
      candidate !== 'STOP'
    ) {
      out.push(isThought ? { kind: 'thought', text: candidate, signature } : { kind: 'text', text: candidate });
      return;
    }
  }
  for (const child of node) {
    if (Array.isArray(child)) collectFallbackParts(child, out);
  }
}

/**
 * Extracts structured stream events (text, reasoning/thought, tool_calls, usage, finishReason)
 * from MakerSuiteService JSPB frames or standard Gemini JSON responses.
 */
export function extractStreamEventsFromChunk(rawChunk: string): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const line of String(rawChunk || '').split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^,+/, '').replace(/,+$/, '');
    if (!trimmed || trimmed === '[' || trimmed === ']') continue;
    const candidate = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (candidate === '[DONE]') continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (Array.isArray(parsed)) {
        // Case 1: Root envelope [[frame, ...]]
        let handled = false;
        if (Array.isArray(parsed[0]) && parsed[0].every((f) => Array.isArray(f))) {
          for (const frame of parsed[0] as unknown[][]) {
            if (extractEventsFromCandidateFrame(frame, events)) handled = true;
          }
        }
        // Case 2: Single frame
        if (!handled && extractEventsFromCandidateFrame(parsed, events)) handled = true;
        // Case 3: Nested sparse array fragment
        if (!handled) collectFallbackParts(parsed, events);
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                text?: string;
                thought?: boolean;
                thoughtSignature?: string;
                functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
              }>;
            };
          }>;
          text?: string;
        };
        const parts = obj.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const p of parts) {
            if (p?.functionCall?.name) {
              events.push({
                kind: 'tool_call',
                toolCall: {
                  id: p.functionCall.id || `call_${createRequestId()}`,
                  name: p.functionCall.name,
                  arguments: JSON.stringify(p.functionCall.args ?? {}),
                  thoughtSignature: p.thoughtSignature,
                },
              });
            } else if (typeof p?.text === 'string' && p.text) {
              events.push(
                p.thought
                  ? { kind: 'thought', text: p.text, signature: p.thoughtSignature }
                  : { kind: 'text', text: p.text },
              );
            }
          }
        } else if (typeof obj.text === 'string' && obj.text) {
          events.push({ kind: 'text', text: obj.text });
        }
      }
    } catch {
      // Partial chunk ignored until complete JSON frame arrives
    }
  }
  return events;
}

export function extractTextDeltasFromChunk(rawChunk: string): string[] {
  return extractStreamEventsFromChunk(rawChunk)
    .filter((ev): ev is { kind: 'text'; text: string } => ev.kind === 'text')
    .map((ev) => ev.text);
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
    const slot = parsed[MAKERSUITE_ROOT_SLOTS.waaProof];
    if (Array.isArray(parsed) && typeof slot === 'string' && slot.length > 16) {
      return slot;
    }
  } catch {
    // ignore non-JSON bodies
  }
  return null;
}

interface PendingWaaProbe {
  resolve: (proof: string) => void;
  abortProbe: boolean;
}

let activeWaaProbe: PendingWaaProbe | null = null;
let inflightAcquirePromise: Promise<string | null> | null = null;

function notifyCapturedWaaProof(proof: string): boolean {
  setCachedWaaProof(proof);
  if (activeWaaProbe) {
    const probe = activeWaaProbe;
    activeWaaProbe = null;
    probe.resolve(proof);
    return probe.abortProbe;
  }
  return false;
}

/**
 * Passively observes BOTH `window.fetch` AND `XMLHttpRequest.prototype.send` on aistudio.google.com
 * to capture the freshest WAA proof (`root[4]`) from AI Studio's own MakerSuiteService RPC calls.
 * When `acquireWaaProofViaPage()` is active, intercepts the page-triggered probe request, captures
 * its freshly minted WAA proof, and aborts the probe before it hits Google to avoid quota waste.
 */
export function installWaaProofCapture(
  targetWindow: Window & typeof globalThis = globalThis as Window & typeof globalThis,
): () => void {
  const cleanups: Array<() => void> = [];

  if (typeof targetWindow.fetch === 'function') {
    const origFetch = targetWindow.fetch;
    const boundFetch = origFetch.bind(targetWindow);
    const patchedFetch: typeof fetch = (input, init) => {
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('MakerSuiteService/')) {
          const proof = extractWaaProofFromBody(init?.body);
          if (proof && notifyCapturedWaaProof(proof)) {
            return Promise.reject(new DOMException('AIStudioBridge captured WAA proof from probe', 'AbortError'));
          }
        }
      } catch {
        // capture must never throw
      }
      return boundFetch(input, init);
    };
    targetWindow.fetch = patchedFetch;
    cleanups.push(() => {
      if (targetWindow.fetch === patchedFetch) targetWindow.fetch = origFetch;
    });
  }

  const XHR = targetWindow.XMLHttpRequest;
  if (typeof XHR === 'function' && XHR.prototype) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    const urlMap = new WeakMap<XMLHttpRequest, string>();

    XHR.prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      urlMap.set(this, String(url));
      return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    };

    XHR.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      try {
        const url = urlMap.get(this) || '';
        if (url.includes('MakerSuiteService/')) {
          const proof = extractWaaProofFromBody(body);
          if (proof && notifyCapturedWaaProof(proof)) {
            try {
              this.dispatchEvent?.(new Event('abort'));
            } catch {
              // ignore in mock environments
            }
            return;
          }
        }
      } catch {
        // capture must never throw
      }
      return origSend.call(this, body);
    };

    cleanups.push(() => {
      XHR.prototype.open = origOpen;
      XHR.prototype.send = origSend;
    });
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}

function setNativeInputValue(el: HTMLElement, text: string): void {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const proto =
      el.tagName === 'TEXTAREA'
        ? globalThis.HTMLTextAreaElement?.prototype
        : globalThis.HTMLInputElement?.prototype;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
    if (setter) setter.call(el, text);
    else (el as HTMLTextAreaElement).value = text;
  } else {
    el.textContent = text;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Actively triggers AI Studio's own UI input + Run button to make the page's official BotGuard VM
 * mint a fresh WAA proof (`root[4]`), captures it via `installWaaProofCapture`, aborts the dummy
 * probe before it reaches Google, and clears the input box.
 */
export async function acquireWaaProofViaPage(
  promptText = 'hi',
  options: { timeoutMs?: number; doc?: Document; abortProbe?: boolean } = {},
): Promise<string | null> {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
  if (!doc) return null;

  if (inflightAcquirePromise) return inflightAcquirePromise;

  const run = async (): Promise<string | null> => {
    const inputSelectors = [
      'ms-autosize-textarea textarea',
      'textarea[aria-label*="prompt" i]',
      'textarea[placeholder*="prompt" i]',
      'textarea[placeholder*="Type something" i]',
      'ms-prompt-box textarea',
      'footer textarea',
      'textarea',
      '[contenteditable="true"][role="textbox"]',
    ];
    let inputEl: HTMLElement | null = null;
    for (const sel of inputSelectors) {
      const candidate = doc.querySelector<HTMLElement>(sel);
      if (candidate) {
        inputEl = candidate;
        break;
      }
    }
    if (!inputEl) return null;

    const timeoutMs = options.timeoutMs ?? 8000;
    const probePromise = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (activeWaaProbe?.resolve === onResolve) activeWaaProbe = null;
        resolve(null);
      }, timeoutMs);
      const onResolve = (proof: string) => {
        clearTimeout(timer);
        resolve(proof);
      };
      activeWaaProbe = { resolve: onResolve, abortProbe: options.abortProbe !== false };
    });

    const probeText = (promptText || 'hi').trim() || 'hi';
    setNativeInputValue(inputEl, probeText);

    await new Promise((r) => setTimeout(r, 40));

    const runBtnSelectors = [
      'button[aria-label*="Run" i]:not([disabled])',
      'ms-run-button button:not([disabled])',
      'button.run-button:not([disabled])',
      'button[type="submit"]:not([disabled])',
    ];
    let clicked = false;
    for (const sel of runBtnSelectors) {
      const btn = doc.querySelector<HTMLElement>(sel);
      if (btn) {
        btn.click();
        clicked = true;
        break;
      }
    }
    if (!clicked && typeof KeyboardEvent === 'function') {
      inputEl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }),
      );
    }

    const proof = await probePromise;
    try {
      setNativeInputValue(inputEl, '');
    } catch {
      // ignore cleanup errors
    }
    return proof;
  };

  inflightAcquirePromise = run().finally(() => {
    inflightAcquirePromise = null;
  });
  return inflightAcquirePromise;
}

export interface RpcEngineOptions {
  fetchImpl?: typeof fetch;
  getCookie?: () => string;
  getApiKey?: () => string | null;
  getWaaProof?: () => string | null;
  acquireWaaProof?: (promptText: string) => Promise<string | null>;
  origin?: string;
  maxRetries?: number;
}

export interface StreamGenerateHooks {
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  onEvent?: (event: StreamEvent) => void;
}

export class AIStudioRpcEngine {
  private readonly fetchImpl: typeof fetch;
  private readonly getCookie: () => string;
  private readonly getApiKey: () => string | null;
  private readonly getWaaProof: () => string | null;
  private readonly acquireWaaProof?: (promptText: string) => Promise<string | null>;
  private readonly origin: string;
  private readonly maxRetries: number;

  constructor(options: RpcEngineOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.getCookie =
      options.getCookie ?? (() => (typeof document !== 'undefined' ? document.cookie : ''));
    this.getApiKey = options.getApiKey ?? extractApiKeyFromPage;
    this.getWaaProof = options.getWaaProof ?? getCachedWaaProof;
    this.acquireWaaProof =
      options.acquireWaaProof ??
      (typeof document !== 'undefined' ? (txt) => acquireWaaProofViaPage(txt) : undefined);
    this.origin = options.origin ?? 'https://aistudio.google.com';
    this.maxRetries = options.maxRetries ?? 2;
  }

  private cachedBenefitTier: AccountBenefitTier | null = null;

  private async headers(includeTier = true): Promise<Record<string, string>> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json+protobuf',
      'X-Goog-AuthUser': '0',
      'X-User-Agent': 'grpc-web-javascript/0.1',
    };
    const auth = await buildSapisidAuthHeader(this.getCookie(), this.origin);
    if (auth) h.Authorization = auth;
    const apiKey = this.getApiKey();
    if (apiKey) h['X-Goog-Api-Key'] = apiKey;
    const cap = getCapturedHeaders();
    if (cap.visitId) h['X-AIStudio-Visit-Id'] = cap.visitId;
    if (cap.extBin) h['X-Goog-Ext-519733851-Bin'] = cap.extBin;
    if (includeTier) {
      const tierHeader = this.cachedBenefitTier?.g1TierHeader || cap.g1Tier;
      if (tierHeader) h['X-AIStudio-G1-Tier'] = tierHeader;
    }
    return h;
  }

  async getBenefitTier(forceRefresh = false): Promise<AccountBenefitTier> {
    if (this.cachedBenefitTier && !forceRefresh) return this.cachedBenefitTier;
    try {
      const res = await this.fetchImpl(`${MAKERSUITE_BASE}/GetAiStudioBenefitTier`, {
        method: 'POST',
        credentials: 'include',
        headers: await this.headers(false),
        body: '[]',
      });
      if (res.ok) {
        const parsed = parseBenefitTierResponse(await res.json());
        this.cachedBenefitTier = parsed;
        if (parsed.g1TierHeader) setCapturedHeaders({ g1Tier: parsed.g1TierHeader });
        return parsed;
      }
    } catch {
      // Fallback to free tier if unavailable
    }
    return this.cachedBenefitTier ?? { tier: 0, isTrial: false, g1TierHeader: null };
  }

  private emitEvents(rawChunk: string, hooks: StreamGenerateHooks): void {
    for (const ev of extractStreamEventsFromChunk(rawChunk)) {
      hooks.onEvent?.(ev);
      if (ev.kind === 'text') hooks.onDelta(ev.text);
    }
  }

  async streamGenerate(payload: OpenAIChatRequest, hooks: StreamGenerateHooks): Promise<void> {
    const req = normalizeToGeminiRequest(payload);
    const rpcMethod = 'GenerateContent';
    if (!this.cachedBenefitTier) {
      await this.getBenefitTier().catch(() => null);
    }

    const bindingText =
      req.contents
        .flatMap((turn) => turn.parts.map((p) => ('text' in p ? p.text : '')))
        .filter(Boolean)
        .join(' ') || 'hi';

    let waaProof: string | null = null;
    if (this.acquireWaaProof && !hooks.signal?.aborted) {
      waaProof = await this.acquireWaaProof(bindingText).catch(() => null);
    }
    if (!waaProof) {
      waaProof = this.getWaaProof();
    }

    let wireBody = buildMakerSuiteGeneratePayload(req, { waaProof });
    let refreshedOn403 = false;

    let res: Response | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      res = await this.fetchImpl(`${MAKERSUITE_BASE}/${rpcMethod}`, {
        method: 'POST',
        credentials: 'include',
        headers: await this.headers(),
        body: JSON.stringify(wireBody),
        signal: hooks.signal,
      });
      if (res.ok) break;
      if (res.status === 403 && !refreshedOn403 && this.acquireWaaProof && !hooks.signal?.aborted) {
        refreshedOn403 = true;
        setCachedWaaProof(null);
        const freshProof = await this.acquireWaaProof(bindingText).catch(() => null);
        if (freshProof) {
          wireBody = buildMakerSuiteGeneratePayload(req, { waaProof: freshProof });
          continue;
        }
      }
      const retryable = res.status === 429 || res.status === 503 || res.status === 502;
      if (!retryable || attempt === this.maxRetries || hooks.signal?.aborted) {
        const errText = await res.text().catch(() => '');
        throw new Error(`AI Studio RPC failed (${res.status}): ${errText.slice(0, 300)}`);
      }
      const backoffMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, backoffMs));
    }

    if (!res) throw new Error('AI Studio RPC returned no response');

    if (!res.body) {
      const fullText = await res.text();
      this.emitEvents(fullText, hooks);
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
      this.emitEvents(lines.join('\n'), hooks);
    }
    if (buffer.trim()) {
      this.emitEvents(buffer, hooks);
    }
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const benefit = await this.getBenefitTier(true);
    const res = await this.fetchImpl(`${MAKERSUITE_BASE}/ListModels`, {
      method: 'POST',
      credentials: 'include',
      headers: await this.headers(),
      body: '[]',
    });
    if (!res.ok) throw new Error(`ListModels failed (${res.status})`);
    const all = parseListModelsResponse(await res.json());
    const callable = all.filter((m) => isModelCallableForAccount(m, benefit));
    return callable.length > 0 ? callable : all;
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

  async getAccountQuota(): Promise<{
    benefitTier: AccountBenefitTier;
    models: DiscoveredModel[];
    queriedAt: number;
  }> {
    const benefitTier = await this.getBenefitTier(true);
    const models = await this.listModels();
    return {
      benefitTier,
      models,
      queriedAt: Date.now(),
    };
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
