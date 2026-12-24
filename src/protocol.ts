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
  LIST_DRIVE_SESSIONS: 'LIST_DRIVE_SESSIONS',
} as const;

export interface ChatMessage {
  role?: string;
  content?: unknown;
}

export interface OpenAIChatRequest {
  model?: string;
  channel?: 'playground' | 'build';
  stream?: boolean;
  messages?: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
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
  return {
    ...obj,
    model: typeof obj.model === 'string' && obj.model ? obj.model : 'gemini-2.5-pro',
    channel: obj.channel === 'build' ? 'build' : 'playground',
    stream: Boolean(obj.stream),
    messages,
    temperature: typeof obj.temperature === 'number' ? obj.temperature : undefined,
    top_p: typeof obj.top_p === 'number' ? obj.top_p : undefined,
    max_tokens: typeof obj.max_tokens === 'number' ? obj.max_tokens : undefined,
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
    case MSG_TYPE.LIST_DRIVE_SESSIONS:
      return { type: MSG_TYPE.LIST_DRIVE_SESSIONS, id: raw.id };
    default:
      return null;
  }
}

export interface NormalizedGeminiRequest {
  model: string;
  channel: 'playground' | 'build';
  stream: boolean;
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  generationConfig: {
    temperature: number;
    topP: number;
    maxOutputTokens: number;
  };
}

export function createRequestId(): string {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeToGeminiRequest(rawPayload: unknown = {}): NormalizedGeminiRequest {
  const payload = parseOpenAIChatRequest(rawPayload);
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const msg of payload.messages ?? []) {
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .filter(
                (p): p is { text: string } =>
                  Boolean(p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string'),
              )
              .map((p) => p.text)
              .join('\n')
          : String(msg.content ?? '');

    if (msg.role === 'system' || msg.role === 'developer') {
      if (text) systemParts.push({ text });
      continue;
    }

    const geminiRole: 'user' | 'model' =
      msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
    contents.push({ role: geminiRole, parts: [{ text }] });
  }

  return {
    model: payload.model || 'gemini-2.5-pro',
    channel: payload.channel || 'playground',
    stream: Boolean(payload.stream),
    systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
    contents,
    generationConfig: {
      temperature: payload.temperature ?? 1.0,
      topP: payload.top_p ?? 0.95,
      maxOutputTokens: payload.max_tokens ?? 8192,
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
