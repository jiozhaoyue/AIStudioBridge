#!/usr/bin/env node
/**
 * AIStudioBridge Local/LAN WS<->HTTP OpenAI Relay (zero external dependencies).
 * - HTTP OpenAI-compatible server: /health, /v1/models, /v1/quota, /v1/usage, /v1/chat/completions
 * - RFC6455 WebSocket server on /ws for desktop browser ASB (MV3/Userscript/Core) to serve mobile shells
 * - Persistent JSON usage store on disk so browser/relay restarts never lose token or request counts
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function todayKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export class DiskUsageStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      }
    } catch {}
    return { schemaVersion: 1, updatedAt: Date.now(), byModel: {}, byDateModel: {} };
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  record({ model, promptTokens = 0, completionTokens = 0, totalTokens = 0, error }) {
    const now = Date.now();
    const m = String(model || 'unknown').replace(/^models\//, '');
    const p = Math.max(0, Math.floor(promptTokens));
    const c = Math.max(0, Math.floor(completionTokens));
    const t = Math.max(p + c, Math.floor(totalTokens));
    const dk = todayKey(now);

    const bump = (bucket) => {
      bucket.requests = (bucket.requests || 0) + 1;
      bucket.promptTokens = (bucket.promptTokens || 0) + p;
      bucket.completionTokens = (bucket.completionTokens || 0) + c;
      bucket.totalTokens = (bucket.totalTokens || 0) + t;
      bucket.lastUsedAt = now;
      if (error) bucket.lastError = error;
    };

    this.data.byModel[m] ||= { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, lastUsedAt: 0 };
    bump(this.data.byModel[m]);

    this.data.byDateModel[dk] ||= {};
    this.data.byDateModel[dk][m] ||= { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, lastUsedAt: 0 };
    bump(this.data.byDateModel[dk][m]);

    this.data.updatedAt = now;
    this._save();
  }

  snapshot() {
    return this.data;
  }
}

function encodeWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function parseWsFrames(buffer, fragState, onText, onClose, onPing) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(pos));
      pos += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    let payload = buffer.subarray(pos + maskLen, pos + maskLen + len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      const unmasked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3];
      payload = unmasked;
    }
    offset = pos + maskLen + len;
    if (opcode === 0x8) {
      onClose();
      return Buffer.alloc(0);
    }
    if (opcode === 0x9) {
      onPing?.(payload);
      continue;
    }
    if (opcode === 0xa) {
      continue;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      if (opcode === 0x1) {
        fragState.chunks = [payload];
      } else if (fragState.chunks.length > 0) {
        fragState.chunks.push(payload);
      } else {
        continue;
      }
      if (fin) {
        const merged = Buffer.concat(fragState.chunks);
        fragState.chunks = [];
        onText(merged.toString('utf8'));
      }
    }
  }
  return buffer.subarray(offset);
}

export function createAsbRelayServer(options = {}) {
  const host = options.host || process.env.ASB_RELAY_HOST || '127.0.0.1';
  const port = options.port ?? Number(process.env.ASB_RELAY_PORT || 3899);
  const apiKey = options.apiKey ?? (process.env.ASB_RELAY_KEY || '');
  const stateFile =
    options.stateFile ||
    process.env.ASB_RELAY_STATE_FILE ||
    path.join(os.homedir(), '.local', 'state', 'aistudio-bridge', 'relay-usage.json');

  const usageStore = new DiskUsageStore(stateFile);
  const peers = new Set();
  const pending = new Map();

  function getActivePeer() {
    for (const sock of [...peers].reverse()) {
      if (!sock.destroyed) return sock;
      peers.delete(sock);
    }
    return null;
  }

  function sendToPeer(msg) {
    const target = getActivePeer();
    if (!target) {
      throw new Error('No AIStudioBridge browser peer connected on /ws');
    }
    target.write(encodeWsFrame(JSON.stringify(msg)));
  }

  function rpcOnce(type, payload, timeoutMs = 30_000) {
    const id = `req_${crypto.randomBytes(8).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`ASB peer timed out (${type})`));
      }, timeoutMs);
      pending.set(id, {
        onMessage: (msg) => {
          if (msg.type === 'DONE') {
            clearTimeout(timer);
            pending.delete(id);
            resolve(msg.data);
          } else if (msg.type === 'ERROR') {
            clearTimeout(timer);
            pending.delete(id);
            reject(new Error(msg.error || 'Peer error'));
          }
        },
      });
      try {
        sendToPeer(payload !== undefined ? { type, id, payload } : { type, id });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }

  function checkAuth(req) {
    if (!apiKey) return true;
    const auth = req.headers.authorization || '';
    return auth === `Bearer ${apiKey}`;
  }

  async function readBody(req) {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    return Buffer.concat(chunks).toString('utf8');
  }

  const server = http.createServer(async (req, res) => {
    setCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const activePeer = getActivePeer();
      res.end(JSON.stringify({ ok: true, service: 'asb-relay', version: '1', peerConnected: Boolean(activePeer), peerCount: peers.size }));
      return;
    }

    if (!checkAuth(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
      return;
    }

    if (pathname === '/v1/usage' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(usageStore.snapshot()));
      return;
    }

    if (pathname === '/v1/models' && req.method === 'GET') {
      try {
        const models = await rpcOnce('LIST_MODELS');
        const list = Array.isArray(models)
          ? models.map((m) => ({ id: (m.id || m).replace(/^models\//, ''), object: 'model', owned_by: 'google-aistudio' }))
          : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: list }));
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
      }
      return;
    }

    if (pathname === '/v1/quota' && req.method === 'GET') {
      try {
        const quota = await rpcOnce('GET_QUOTA');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...quota, relayUsage: usageStore.snapshot() }));
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) }, relayUsage: usageStore.snapshot() }));
      }
      return;
    }

    if (pathname === '/v1/chat/completions' && req.method === 'POST') {
      let body;
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
        return;
      }

      const id = `chatcmpl_${crypto.randomBytes(8).toString('hex')}`;
      const model = body.model || 'gemini-2.5-pro';
      const created = Math.floor(Date.now() / 1000);
      const isStream = Boolean(body.stream);
      let accText = '';
      let lastUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

      if (!getActivePeer()) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'No AIStudioBridge browser peer connected on /ws' } }));
        return;
      }

      if (isStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
      }

      pending.set(id, {
        onMessage: (msg) => {
          if (msg.type === 'CHUNK') {
            if (msg.usage) lastUsage = msg.usage;
            if (msg.delta) accText += msg.delta;
            if (isStream) {
              const delta = {
                ...(msg.delta ? { content: msg.delta } : {}),
                ...(msg.reasoning ? { reasoning_content: msg.reasoning } : {}),
                ...(msg.toolCall ? {
                  tool_calls: [{
                    index: msg.toolCall.index ?? 0,
                    id: msg.toolCall.id,
                    type: 'function',
                    function: { name: msg.toolCall.name, arguments: msg.toolCall.arguments || '{}' },
                  }],
                } : {}),
              };
              const chunk = {
                id,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [{ index: 0, delta, finish_reason: msg.finishReason || null }],
              };
              res.write(`data: ${JSON.stringify(chunk)}\n\n`);
            }
          } else if (msg.type === 'DONE') {
            pending.delete(id);
            usageStore.record({ model, ...lastUsage });
            if (isStream) {
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  id,
                  object: 'chat.completion',
                  created,
                  model,
                  choices: [{ index: 0, message: { role: 'assistant', content: accText }, finish_reason: 'stop' }],
                  usage: {
                    prompt_tokens: lastUsage.promptTokens,
                    completion_tokens: lastUsage.completionTokens,
                    total_tokens: lastUsage.totalTokens,
                  },
                }),
              );
            }
          } else if (msg.type === 'ERROR') {
            pending.delete(id);
            usageStore.record({ model, error: msg.error || 'error' });
            if (isStream) {
              res.write(`data: ${JSON.stringify({ error: { message: msg.error } })}\n\n`);
              res.end();
            } else {
              res.writeHead(502, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: msg.error || 'Peer error' } }));
            }
          }
        },
      });

      try {
        sendToPeer({ type: 'REQUEST', id, payload: body });
      } catch (err) {
        pending.delete(id);
        if (!res.headersSent) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
        }
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not Found' } }));
  });

  server.on('upgrade', (req, socket) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (urlObj.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    if (apiKey) {
      const tok = urlObj.searchParams.get('token') || '';
      if (tok !== apiKey && req.headers.authorization !== `Bearer ${apiKey}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    peers.add(socket);
    let buf = Buffer.alloc(0);
    const fragState = { chunks: [] };

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      buf = parseWsFrames(
        buf,
        fragState,
        (text) => {
          try {
            const msg = JSON.parse(text);
            const handler = pending.get(msg.id);
            if (handler) handler.onMessage(msg);
          } catch {}
        },
        () => {
          peers.delete(socket);
          socket.end();
        },
        (pingPayload) => {
          if (!socket.destroyed) {
            const len = Math.min(pingPayload.length, 125);
            socket.write(Buffer.concat([Buffer.from([0x8a, len]), pingPayload.subarray(0, len)]));
          }
        },
      );
    });

    socket.on('close', () => {
      peers.delete(socket);
    });
  });

  return {
    server,
    usageStore,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ host, port: typeof addr === 'object' && addr ? addr.port : port });
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        for (const sock of peers) {
          if (!sock.destroyed) sock.destroy();
        }
        peers.clear();
        server.close(() => resolve());
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const srv = createAsbRelayServer();
  srv.start().then(({ host, port }) => {
    console.log(`[asb-relay] Listening on http://${host}:${port}/v1 and ws://${host}:${port}/ws`);
  });
}
