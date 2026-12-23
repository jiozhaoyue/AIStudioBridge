/**
 * AIStudioBridge Wire Protocol & OpenAI <-> Gemini Normalization.
 */
export const PROTOCOL_VERSION = '1.0';
export const CHANNEL_NAME = 'aistudio-bridge-v1';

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
};

export function createRequestId() {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Normalize an OpenAI-style chat completion payload into Gemini MakerSuite contents.
 */
export function normalizeToGeminiRequest(payload = {}) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const systemParts = [];
  const contents = [];

  for (const msg of messages) {
    const role = msg.role || 'user';
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
              .map((p) => p.text)
              .join('\n')
          : String(msg.content ?? '');

    if (role === 'system' || role === 'developer') {
      if (text) systemParts.push({ text });
      continue;
    }

    const geminiRole = role === 'assistant' || role === 'model' ? 'model' : 'user';
    contents.push({
      role: geminiRole,
      parts: [{ text }],
    });
  }

  return {
    model: payload.model || 'gemini-2.5-pro',
    channel: payload.channel === 'build' ? 'build' : 'playground',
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

/**
 * Format a text delta as an OpenAI-compatible SSE chunk.
 */
export function formatOpenAISSEChunk({ id, model, deltaText = '', finishReason = null }) {
  const chunk = {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta: deltaText ? { content: deltaText } : {},
        finish_reason: finishReason,
      },
    ],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/**
 * Format a full non-streaming OpenAI chat completion response.
 */
export function formatOpenAICompletion({ id, model, content, finishReason = 'stop' }) {
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: finishReason,
      },
    ],
  };
}
