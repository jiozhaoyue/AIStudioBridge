import { z } from 'zod';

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

export const ChatMessageSchema = z.object({
  role: z.string().default('user'),
  content: z.union([
    z.string(),
    z.array(
      z.object({
        type: z.string().optional(),
        text: z.string().optional(),
      }),
    ),
    z.unknown(),
  ]),
});

export const OpenAIChatRequestSchema = z.object({
  model: z.string().default('gemini-2.5-pro'),
  channel: z.enum(['playground', 'build']).default('playground'),
  stream: z.boolean().default(false),
  messages: z.array(ChatMessageSchema).default([]),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().optional(),
});

export type OpenAIChatRequest = z.input<typeof OpenAIChatRequestSchema>;

export const BridgeMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal(MSG_TYPE.PING), id: z.string() }),
  z.object({
    type: z.literal(MSG_TYPE.PONG),
    id: z.string(),
    ready: z.boolean(),
    host: z.string().optional(),
  }),
  z.object({
    type: z.literal(MSG_TYPE.REQUEST),
    id: z.string(),
    payload: OpenAIChatRequestSchema.passthrough(),
  }),
  z.object({ type: z.literal(MSG_TYPE.CHUNK), id: z.string(), delta: z.string() }),
  z.object({ type: z.literal(MSG_TYPE.DONE), id: z.string(), data: z.unknown().optional() }),
  z.object({ type: z.literal(MSG_TYPE.ERROR), id: z.string(), error: z.string() }),
  z.object({ type: z.literal(MSG_TYPE.ABORT), id: z.string() }),
  z.object({
    type: z.literal(MSG_TYPE.COUNT_TOKENS),
    id: z.string(),
    payload: OpenAIChatRequestSchema.passthrough(),
  }),
  z.object({ type: z.literal(MSG_TYPE.LIST_DRIVE_SESSIONS), id: z.string() }),
]);

export type BridgeMessage = z.infer<typeof BridgeMessageSchema>;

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
  const payload = OpenAIChatRequestSchema.parse(rawPayload ?? {});
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const msg of payload.messages) {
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
    model: payload.model,
    channel: payload.channel,
    stream: payload.stream,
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
