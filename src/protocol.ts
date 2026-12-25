export const PROTOCOL_VERSION = '1.1';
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
  GET_QUOTA: 'GET_QUOTA',
} as const;

export interface ChatMessage {
  role?: string;
  content?: unknown;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
  tool_call_id?: string;
  name?: string;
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
  input_schema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ToolCallDelta {
  index?: number;
  id: string;
  name: string;
  arguments: string;
  thoughtSignature?: string;
}

export interface UsageInfo {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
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
  | {
      type: typeof MSG_TYPE.CHUNK;
      id: string;
      delta: string;
      reasoning?: string;
      toolCall?: ToolCallDelta;
      usage?: UsageInfo;
      finishReason?: string;
    }
  | { type: typeof MSG_TYPE.DONE; id: string; data?: unknown }
  | { type: typeof MSG_TYPE.ERROR; id: string; error: string }
  | { type: typeof MSG_TYPE.ABORT; id: string }
  | { type: typeof MSG_TYPE.COUNT_TOKENS; id: string; payload: OpenAIChatRequest }
  | { type: typeof MSG_TYPE.LIST_MODELS; id: string }
  | { type: typeof MSG_TYPE.LIST_DRIVE_SESSIONS; id: string }
  | { type: typeof MSG_TYPE.GET_QUOTA; id: string };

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

function parseToolCallDelta(raw: unknown): ToolCallDelta | undefined {
  if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.arguments !== 'string') return undefined;
  return {
    index: typeof raw.index === 'number' ? raw.index : undefined,
    id: typeof raw.id === 'string' && raw.id ? raw.id : `call_${createRequestId()}`,
    name: raw.name,
    arguments: raw.arguments,
    thoughtSignature: typeof raw.thoughtSignature === 'string' ? raw.thoughtSignature : undefined,
  };
}

function parseUsageInfo(raw: unknown): UsageInfo | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.promptTokens !== 'number' && typeof raw.completionTokens !== 'number') return undefined;
  const promptTokens = typeof raw.promptTokens === 'number' ? raw.promptTokens : 0;
  const completionTokens = typeof raw.completionTokens === 'number' ? raw.completionTokens : 0;
  const totalTokens = typeof raw.totalTokens === 'number' ? raw.totalTokens : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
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
    case MSG_TYPE.CHUNK: {
      const delta = typeof raw.delta === 'string' ? raw.delta : '';
      const reasoning = typeof raw.reasoning === 'string' ? raw.reasoning : undefined;
      const toolCall = parseToolCallDelta(raw.toolCall);
      const usage = parseUsageInfo(raw.usage);
      const finishReason = typeof raw.finishReason === 'string' ? raw.finishReason : undefined;
      if (!delta && !reasoning && !toolCall && !usage && !finishReason) return null;
      return {
        type: MSG_TYPE.CHUNK,
        id: raw.id,
        delta,
        reasoning,
        toolCall,
        usage,
        finishReason,
      };
    }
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

/**
 * Converts an Anthropic `/v1/messages` request body into the canonical OpenAIChatRequest.
 */
export function anthropicToOpenAIChatRequest(raw: unknown = {}): OpenAIChatRequest {
  const obj = isRecord(raw) ? raw : {};
  const messages: ChatMessage[] = [];
  if (typeof obj.system === 'string' && obj.system) {
    messages.push({ role: 'system', content: obj.system });
  } else if (Array.isArray(obj.system)) {
    const text = obj.system
      .map((b) => (isRecord(b) && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
    if (text) messages.push({ role: 'system', content: text });
  }

  for (const m of Array.isArray(obj.messages) ? obj.messages : []) {
    if (!isRecord(m)) continue;
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (typeof m.content === 'string') {
      messages.push({ role, content: m.content });
    } else if (Array.isArray(m.content)) {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of m.content) {
        if (!isRecord(block)) continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          parts.push({ type: 'text', text: block.text });
        } else if (block.type === 'image' && isRecord(block.source) && typeof block.source.data === 'string') {
          const mime = typeof block.source.media_type === 'string' ? block.source.media_type : 'image/png';
          parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${block.source.data}` } });
        } else if (block.type === 'tool_use') {
          parts.push({
            type: 'text',
            text: JSON.stringify({ functionCall: { name: block.name, args: block.input ?? {} } }),
          });
        } else if (block.type === 'tool_result') {
          const out =
            typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
          parts.push({
            type: 'text',
            text: JSON.stringify({ functionResponse: { id: block.tool_use_id, response: out } }),
          });
        }
      }
      messages.push({ role, content: parts });
    }
  }

  const tools: OpenAIToolDef[] | undefined = Array.isArray(obj.tools)
    ? obj.tools
        .filter((t): t is Record<string, unknown> => isRecord(t))
        .map((t) => {
          const tType = typeof t.type === 'string' ? t.type : '';
          if (tType && tType !== 'custom') {
            return { type: tType, name: typeof t.name === 'string' ? t.name : undefined };
          }
          return {
            type: 'function',
            function: {
              name: typeof t.name === 'string' ? t.name : '',
              description: typeof t.description === 'string' ? t.description : undefined,
              parameters: isRecord(t.input_schema) ? t.input_schema : undefined,
            },
          };
        })
    : undefined;

  const thinking = isRecord(obj.thinking) ? obj.thinking : undefined;
  const thinkingBudget =
    thinking && thinking.type === 'enabled' && typeof thinking.budget_tokens === 'number'
      ? thinking.budget_tokens
      : thinking && thinking.type === 'disabled'
        ? 0
        : undefined;

  return parseOpenAIChatRequest({
    model: typeof obj.model === 'string' ? obj.model : 'gemini-2.5-pro',
    stream: Boolean(obj.stream),
    messages,
    temperature: typeof obj.temperature === 'number' ? obj.temperature : undefined,
    top_p: typeof obj.top_p === 'number' ? obj.top_p : undefined,
    top_k: typeof obj.top_k === 'number' ? obj.top_k : undefined,
    max_tokens: typeof obj.max_tokens === 'number' ? obj.max_tokens : undefined,
    stop: Array.isArray(obj.stop_sequences) ? obj.stop_sequences : undefined,
    tools,
    extra_body:
      thinkingBudget !== undefined
        ? { google: { thinking_config: { thinking_budget: thinkingBudget, include_thoughts: true } } }
        : undefined,
  });
}

/**
 * Converts a native Gemini `/v1beta/models/{model}:generateContent` payload into OpenAIChatRequest.
 */
export function geminiToOpenAIChatRequest(
  raw: unknown = {},
  modelFromPath = 'gemini-2.5-pro',
  stream = false,
): OpenAIChatRequest {
  const obj = isRecord(raw) ? raw : {};
  const messages: ChatMessage[] = [];
  const sys = isRecord(obj.systemInstruction) ? obj.systemInstruction : isRecord(obj.system_instruction) ? obj.system_instruction : null;
  if (sys && Array.isArray(sys.parts)) {
    const sysText = sys.parts
      .map((p) => (isRecord(p) && typeof p.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('\n');
    if (sysText) messages.push({ role: 'system', content: sysText });
  }

  for (const turn of Array.isArray(obj.contents) ? obj.contents : []) {
    if (!isRecord(turn)) continue;
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const parts: Array<Record<string, unknown>> = [];
    for (const p of Array.isArray(turn.parts) ? turn.parts : []) {
      if (!isRecord(p)) continue;
      if (typeof p.text === 'string') {
        parts.push({ type: 'text', text: p.text });
      } else if (isRecord(p.inlineData) && typeof p.inlineData.data === 'string') {
        parts.push({ inlineData: p.inlineData });
      } else if (isRecord(p.inline_data) && typeof p.inline_data.data === 'string') {
        parts.push({
          inlineData: {
            mimeType: typeof p.inline_data.mime_type === 'string' ? p.inline_data.mime_type : 'application/octet-stream',
            data: p.inline_data.data,
          },
        });
      }
    }
    messages.push({ role, content: parts });
  }

  const tools: OpenAIToolDef[] = [];
  for (const t of Array.isArray(obj.tools) ? obj.tools : []) {
    if (!isRecord(t)) continue;
    if (Array.isArray(t.functionDeclarations)) {
      for (const fn of t.functionDeclarations) {
        if (!isRecord(fn) || typeof fn.name !== 'string') continue;
        tools.push({
          type: 'function',
          function: {
            name: fn.name,
            description: typeof fn.description === 'string' ? fn.description : undefined,
            parameters: isRecord(fn.parameters) ? fn.parameters : undefined,
          },
        });
      }
    }
    if ('googleSearch' in t || 'googleSearchRetrieval' in t || 'google_search' in t) {
      tools.push({ type: 'google_search' });
    }
    if ('codeExecution' in t || 'code_execution' in t) tools.push({ type: 'code_execution' });
    if ('urlContext' in t || 'url_context' in t) tools.push({ type: 'url_context' });
    if ('googleMaps' in t || 'google_maps' in t) tools.push({ type: 'google_maps' });
  }

  const gc = isRecord(obj.generationConfig) ? obj.generationConfig : isRecord(obj.generation_config) ? obj.generation_config : {};
  const tc = isRecord(gc.thinkingConfig) ? gc.thinkingConfig : isRecord(gc.thinking_config) ? gc.thinking_config : undefined;

  return parseOpenAIChatRequest({
    model: modelFromPath || 'gemini-2.5-pro',
    stream,
    messages,
    temperature: typeof gc.temperature === 'number' ? gc.temperature : undefined,
    top_p: typeof gc.topP === 'number' ? gc.topP : typeof gc.top_p === 'number' ? gc.top_p : undefined,
    top_k: typeof gc.topK === 'number' ? gc.topK : typeof gc.top_k === 'number' ? gc.top_k : undefined,
    max_tokens:
      typeof gc.maxOutputTokens === 'number'
        ? gc.maxOutputTokens
        : typeof gc.max_output_tokens === 'number'
          ? gc.max_output_tokens
          : undefined,
    stop: Array.isArray(gc.stopSequences) ? gc.stopSequences : undefined,
    seed: typeof gc.seed === 'number' ? gc.seed : undefined,
    tools: tools.length ? tools : undefined,
    response_format:
      gc.responseMimeType === 'application/json'
        ? isRecord(gc.responseSchema)
          ? { type: 'json_schema', json_schema: { schema: gc.responseSchema } }
          : { type: 'json_object' }
        : undefined,
    extra_body: tc
      ? {
          google: {
            thinking_config: {
              thinking_budget:
                typeof tc.thinkingBudget === 'number'
                  ? tc.thinkingBudget
                  : typeof tc.thinking_budget === 'number'
                    ? tc.thinking_budget
                    : undefined,
              thinking_level:
                typeof tc.thinkingLevel === 'string'
                  ? tc.thinkingLevel
                  : typeof tc.thinking_level === 'string'
                    ? tc.thinking_level
                    : undefined,
            },
          },
        }
      : undefined,
  });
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
  reasoningText?: string;
  toolCall?: ToolCallDelta;
  usage?: UsageInfo;
  finishReason?: string | null;
}): string {
  const delta: Record<string, unknown> = {};
  if (params.deltaText) delta.content = params.deltaText;
  if (params.reasoningText) delta.reasoning_content = params.reasoningText;
  if (params.toolCall) {
    const tc: Record<string, unknown> = {
      index: params.toolCall.index ?? 0,
      id: params.toolCall.id,
      type: 'function',
      function: {
        name: params.toolCall.name,
        arguments: params.toolCall.arguments,
      },
    };
    if (params.toolCall.thoughtSignature) {
      tc.extra_content = { google: { thought_signature: params.toolCall.thoughtSignature } };
    }
    delta.tool_calls = [tc];
  }

  const chunk: Record<string, unknown> = {
    id: params.id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: params.finishReason ?? null,
      },
    ],
  };
  if (params.usage) {
    chunk.usage = {
      prompt_tokens: params.usage.promptTokens,
      completion_tokens: params.usage.completionTokens,
      total_tokens: params.usage.totalTokens,
    };
  }
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export function formatOpenAICompletion(params: {
  id: string;
  model: string;
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallDelta[];
  usage?: UsageInfo;
  finishReason?: string;
}) {
  const message: Record<string, unknown> = {
    role: 'assistant',
    content: params.content || (params.toolCalls?.length ? null : ''),
  };
  if (params.reasoning) message.reasoning_content = params.reasoning;
  if (params.toolCalls?.length) {
    message.tool_calls = params.toolCalls.map((tc) => {
      const item: Record<string, unknown> = {
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments },
      };
      if (tc.thoughtSignature) {
        item.extra_content = { google: { thought_signature: tc.thoughtSignature } };
      }
      return item;
    });
  }
  return {
    id: params.id,
    object: 'chat.completion' as const,
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: params.finishReason ?? (params.toolCalls?.length ? 'tool_calls' : 'stop'),
      },
    ],
    ...(params.usage
      ? {
          usage: {
            prompt_tokens: params.usage.promptTokens,
            completion_tokens: params.usage.completionTokens,
            total_tokens: params.usage.totalTokens,
          },
        }
      : {}),
  };
}

export function formatAnthropicMessage(params: {
  id: string;
  model: string;
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallDelta[];
  usage?: UsageInfo;
  stopReason?: string;
}) {
  const content: Array<Record<string, unknown>> = [];
  if (params.reasoning) {
    content.push({ type: 'thinking', thinking: params.reasoning });
  }
  if (params.content) {
    content.push({ type: 'text', text: params.content });
  }
  for (const tc of params.toolCalls ?? []) {
    let input: unknown = {};
    try {
      input = JSON.parse(tc.arguments || '{}');
    } catch {
      input = { raw: tc.arguments };
    }
    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input });
  }
  return {
    id: `msg_${params.id}`,
    type: 'message',
    role: 'assistant',
    model: params.model,
    content,
    stop_reason: params.stopReason ?? (params.toolCalls?.length ? 'tool_use' : 'end_turn'),
    stop_sequence: null,
    usage: {
      input_tokens: params.usage?.promptTokens ?? 0,
      output_tokens: params.usage?.completionTokens ?? 0,
    },
  };
}

export function formatGeminiResponse(params: {
  model: string;
  content?: string;
  reasoning?: string;
  toolCalls?: ToolCallDelta[];
  usage?: UsageInfo;
  finishReason?: string;
}) {
  const parts: Array<Record<string, unknown>> = [];
  if (params.reasoning) parts.push({ text: params.reasoning, thought: true });
  if (params.content) parts.push({ text: params.content });
  for (const tc of params.toolCalls ?? []) {
    let args: unknown = {};
    try {
      args = JSON.parse(tc.arguments || '{}');
    } catch {
      args = {};
    }
    const part: Record<string, unknown> = {
      functionCall: { id: tc.id, name: tc.name, args },
    };
    if (tc.thoughtSignature) part.thoughtSignature = tc.thoughtSignature;
    parts.push(part);
  }
  const res: Record<string, unknown> = {
    candidates: [
      {
        content: { role: 'model', parts },
        index: 0,
        ...(params.finishReason ? { finishReason: params.finishReason } : {}),
      },
    ],
    modelVersion: params.model,
  };
  if (params.usage) {
    res.usageMetadata = {
      promptTokenCount: params.usage.promptTokens,
      candidatesTokenCount: params.usage.completionTokens,
      totalTokenCount: params.usage.totalTokens,
    };
  }
  return res;
}
