export const PROTOCOL_VERSION = '1.0';
export const CHANNEL_NAME = 'aistudio-bridge-v1';
export const DEFAULT_BRIDGE_BASE_URL = 'https://aistudiobridge.invalid/v1';
export const DEFAULT_BRIDGE_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
] as const;

export function generateBridgeKey(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return `asb_${Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const MSG_TYPE = {
  PING: 'PING',
  PONG: 'PONG',
  REQUEST: 'REQUEST',
  CHUNK: 'CHUNK',
  DONE: 'DONE',
  ERROR: 'ERROR',
  ABORT: 'ABORT',
  COUNT_TOKENS: 'COUNT_TOKENS',
  LIST_MODELS: 'LIST_MODELS',
  LIST_DRIVE_SESSIONS: 'LIST_DRIVE_SESSIONS',
} as const;

export interface ChatMessage {
  role?: string;
  content?: unknown;
}

export interface OpenAIToolDef {
  type?: string;
  function?: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
  name?: string;
  description?: string;
  parameters?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface OpenAIChatRequest {
  model?: string;
  channel?: 'playground' | 'build';
  stream?: boolean;
  messages?: ChatMessage[];
  temperature?: number;
  top_p?: number;
  top_k?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  stop?: string | string[];
  seed?: number;
  reasoning_effort?: string;
  response_format?: { type?: string; json_schema?: { schema?: Record<string, unknown> } };
  tools?: OpenAIToolDef[];
  extra_body?: {
    google?: {
      thinking_config?: {
        thinking_budget?: number;
        thinking_level?: string;
        include_thoughts?: boolean;
      };
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type BridgeMessage =
  | { type: typeof MSG_TYPE.PING; id: string }
  | { type: typeof MSG_TYPE.PONG; id: string; ready: boolean; host?: string }
  | { type: typeof MSG_TYPE.REQUEST; id: string; payload: OpenAIChatRequest }
  | { type: typeof MSG_TYPE.CHUNK; id: string; delta: string }
  | { type: typeof MSG_TYPE.DONE; id: string; data?: unknown }
  | { type: typeof MSG_TYPE.ERROR; id: string; error: string }
  | { type: typeof MSG_TYPE.ABORT; id: string }
  | { type: typeof MSG_TYPE.COUNT_TOKENS; id: string; payload: OpenAIChatRequest }
  | { type: typeof MSG_TYPE.LIST_MODELS; id: string }
  | { type: typeof MSG_TYPE.LIST_DRIVE_SESSIONS; id: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function parseOpenAIChatRequest(raw: unknown = {}): OpenAIChatRequest {
  const obj = isRecord(raw) ? raw : {};
  const messages = Array.isArray(obj.messages)
    ? obj.messages
        .filter((m): m is Record<string, unknown> => isRecord(m))
        .map((m) => ({ ...m, role: typeof m.role === 'string' ? m.role : 'user', content: m.content ?? '' }))
    : [];
  const stop =
    typeof obj.stop === 'string'
      ? [obj.stop]
      : Array.isArray(obj.stop)
        ? obj.stop.filter((s): s is string => typeof s === 'string' && s.length > 0)
        : undefined;
  return {
    ...obj,
    model: typeof obj.model === 'string' && obj.model ? obj.model : 'gemini-2.5-pro',
    channel: obj.channel === 'build' ? 'build' : 'playground',
    stream: Boolean(obj.stream),
    messages,
    temperature: typeof obj.temperature === 'number' ? obj.temperature : undefined,
    top_p: typeof obj.top_p === 'number' ? obj.top_p : undefined,
    top_k: typeof obj.top_k === 'number' ? Math.floor(obj.top_k) : undefined,
    max_tokens:
      typeof obj.max_tokens === 'number'
        ? obj.max_tokens
        : typeof obj.max_completion_tokens === 'number'
          ? obj.max_completion_tokens
          : undefined,
    stop,
    seed: typeof obj.seed === 'number' ? Math.trunc(obj.seed) : undefined,
    reasoning_effort: typeof obj.reasoning_effort === 'string' ? obj.reasoning_effort : undefined,
    tools: Array.isArray(obj.tools) ? (obj.tools.filter((t) => isRecord(t)) as OpenAIToolDef[]) : undefined,
  };
}

export function parseBridgeMessage(raw: unknown): BridgeMessage | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case MSG_TYPE.PING:
      return { type: MSG_TYPE.PING, id: raw.id };
    case MSG_TYPE.PONG:
      if (typeof raw.ready !== 'boolean') return null;
      return {
        type: MSG_TYPE.PONG,
        id: raw.id,
        ready: raw.ready,
        host: typeof raw.host === 'string' ? raw.host : undefined,
      };
    case MSG_TYPE.REQUEST:
      return { type: MSG_TYPE.REQUEST, id: raw.id, payload: parseOpenAIChatRequest(raw.payload) };
    case MSG_TYPE.CHUNK:
      if (typeof raw.delta !== 'string') return null;
      return { type: MSG_TYPE.CHUNK, id: raw.id, delta: raw.delta };
    case MSG_TYPE.DONE:
      return { type: MSG_TYPE.DONE, id: raw.id, data: raw.data };
    case MSG_TYPE.ERROR:
      if (typeof raw.error !== 'string') return null;
      return { type: MSG_TYPE.ERROR, id: raw.id, error: raw.error };
    case MSG_TYPE.ABORT:
      return { type: MSG_TYPE.ABORT, id: raw.id };
    case MSG_TYPE.COUNT_TOKENS:
      return { type: MSG_TYPE.COUNT_TOKENS, id: raw.id, payload: parseOpenAIChatRequest(raw.payload) };
    case MSG_TYPE.LIST_MODELS:
      return { type: MSG_TYPE.LIST_MODELS, id: raw.id };
    case MSG_TYPE.LIST_DRIVE_SESSIONS:
      return { type: MSG_TYPE.LIST_DRIVE_SESSIONS, id: raw.id };
    default:
      return null;
  }
}

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface NormalizedGeminiRequest {
  model: string;
  enableSearchSuffix: boolean;
  channel: 'playground' | 'build';
  stream: boolean;
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }>;
  tools?: OpenAIToolDef[];
  generationConfig: {
    temperature: number;
    topP: number;
    topK?: number;
    maxOutputTokens: number;
    stopSequences?: string[];
    seed?: number;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
    thinkingLevel?: 1 | 2 | 3 | 4;
    thinkingBudget?: number;
  };
}

export function createRequestId(): string {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function mapThinkingLevel(raw?: string): 1 | 2 | 3 | 4 | undefined {
  if (!raw) return undefined;
  switch (raw.toLowerCase()) {
    case 'minimal':
      return 4;
    case 'low':
      return 1;
    case 'medium':
      return 2;
    case 'high':
    case 'xhigh':
    case 'extra_high':
    case 'max':
      return 3;
    default:
      return undefined;
  }
}

function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const m = url.match(/^data:([^;,]+);base64,(.+)$/i);
  return m ? { mimeType: m[1], data: m[2] } : null;
}

/**
 * Parses model name suffixes aligned with Mag1cFall/AIStudio2API:
 * e.g. `gemini-2.5-pro(low)`, `gemini-2.5-pro(16384)`, `gemini-2.5-flash-search`.
 */
export function parseModelSpec(rawModel: string): {
  model: string;
  thinkingLevel?: 1 | 2 | 3 | 4;
  thinkingBudget?: number;
  enableSearch: boolean;
} {
  let model = (rawModel || 'gemini-2.5-pro').replace(/^models\//, '').replace(/\[1m\]$/i, '').trim();
  let thinkingLevel: 1 | 2 | 3 | 4 | undefined;
  let thinkingBudget: number | undefined;
  const thinkMatch = model.match(/\(([^)]+)\)$/);
  if (thinkMatch) {
    const token = thinkMatch[1].trim().toLowerCase();
    model = model.slice(0, thinkMatch.index).trim();
    const lvl = mapThinkingLevel(token);
    if (lvl !== undefined) thinkingLevel = lvl;
    else if (token === 'none') thinkingBudget = 0;
    else if (token === '-1' || token === 'auto') thinkingBudget = -1;
    else if (/^\d+$/.test(token)) thinkingBudget = Number(token);
  }
  let enableSearch = false;
  if (model.endsWith('-search')) {
    enableSearch = true;
    model = model.slice(0, -'-search'.length);
  }
  return { model, thinkingLevel, thinkingBudget, enableSearch };
}

export function normalizeToGeminiRequest(rawPayload: unknown = {}): NormalizedGeminiRequest {
  const payload = parseOpenAIChatRequest(rawPayload);
  const spec = parseModelSpec(payload.model || 'gemini-2.5-pro');
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const msg of payload.messages ?? []) {
    const parts: GeminiPart[] = [];
    if (typeof msg.content === 'string') {
      if (msg.content) parts.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const item of msg.content) {
        if (!isRecord(item)) continue;
        if (typeof item.text === 'string' && item.text) {
          parts.push({ text: item.text });
        } else if (item.type === 'image_url' && isRecord(item.image_url) && typeof item.image_url.url === 'string') {
          const parsed = parseDataUrl(item.image_url.url);
          if (parsed) parts.push({ inlineData: parsed });
        } else if (isRecord(item.inlineData) && typeof item.inlineData.mimeType === 'string' && typeof item.inlineData.data === 'string') {
          parts.push({ inlineData: { mimeType: item.inlineData.mimeType, data: item.inlineData.data } });
        }
      }
    } else if (msg.content != null) {
      parts.push({ text: String(msg.content) });
    }

    if (msg.role === 'system' || msg.role === 'developer') {
      for (const p of parts) {
        if ('text' in p) systemParts.push(p);
      }
      continue;
    }

    const geminiRole: 'user' | 'model' =
      msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
    contents.push({ role: geminiRole, parts: parts.length ? parts : [{ text: '' }] });
  }

  const extraThink = payload.extra_body?.google?.thinking_config;
  const thinkingLevel =
    spec.thinkingLevel ?? mapThinkingLevel(extraThink?.thinking_level) ?? mapThinkingLevel(payload.reasoning_effort);
  const thinkingBudget =
    spec.thinkingBudget ??
    (typeof extraThink?.thinking_budget === 'number'
      ? extraThink.thinking_budget
      : payload.reasoning_effort?.toLowerCase() === 'none'
        ? 0
        : undefined);

  let responseMimeType: string | undefined;
  let responseSchema: Record<string, unknown> | undefined;
  if (payload.response_format?.type === 'json_object') {
    responseMimeType = 'application/json';
  } else if (payload.response_format?.type === 'json_schema') {
    responseMimeType = 'application/json';
    responseSchema = payload.response_format.json_schema?.schema;
  }

  const stopSequences = Array.isArray(payload.stop)
    ? payload.stop
    : typeof payload.stop === 'string' && payload.stop
      ? [payload.stop]
      : undefined;

  return {
    model: spec.model,
    enableSearchSuffix: spec.enableSearch,
    channel: payload.channel || 'playground',
    stream: Boolean(payload.stream),
    systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
    contents,
    tools: payload.tools,
    generationConfig: {
      temperature: payload.temperature ?? 1.0,
      topP: payload.top_p ?? 0.95,
      topK: payload.top_k,
      maxOutputTokens: payload.max_tokens ?? 8192,
      stopSequences,
      seed: payload.seed,
      responseMimeType,
      responseSchema,
      thinkingLevel,
      thinkingBudget,
    },
  };
}

export function formatOpenAISSEChunk(params: {
  id: string;
  model: string;
  deltaText?: string;
  finishReason?: string | null;
}): string {
  const chunk = {
    id: params.id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        delta: params.deltaText ? { content: params.deltaText } : {},
        finish_reason: params.finishReason ?? null,
      },
    ],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export function formatOpenAICompletion(params: {
  id: string;
  model: string;
  content: string;
  finishReason?: string;
}) {
  return {
    id: params.id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: params.content },
        finish_reason: params.finishReason ?? 'stop',
      },
    ],
  };
}
