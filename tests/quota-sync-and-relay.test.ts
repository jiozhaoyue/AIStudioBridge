import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  AsbCloudSync,
  AsbPersistentStore,
  buildModelQuotaReport,
  mergeSnapshots,
  type AsbPersistentSnapshot,
  type StorageAdapter,
} from '../src/quota-and-sync.js';
import { createAsbRelayServer } from '../relay/asb-relay.mjs';

function makeMemoryAdapter(): StorageAdapter & { dump: () => AsbPersistentSnapshot | null } {
  let saved: AsbPersistentSnapshot | null = null;
  return {
    dump: () => saved,
    async load() {
      return saved ? JSON.parse(JSON.stringify(saved)) : null;
    },
    async save(snap) {
      saved = JSON.parse(JSON.stringify(snap));
    },
  };
}

describe('ASB persistent quota, usage tracking & cloud sync', () => {
  it('persists token and request counts across browser restart (store re-instantiation)', async () => {
    const adapter = makeMemoryAdapter();
    const s1 = new AsbPersistentStore(adapter, 'dev_a');
    await s1.recordUsage({ model: 'gemini-2.5-pro', promptTokens: 120, completionTokens: 80, totalTokens: 200 });
    await s1.recordUsage({ model: 'gemini-2.5-pro', promptTokens: 50, completionTokens: 30, totalTokens: 80 });

    // Simulate closing & reopening browser
    const s2 = new AsbPersistentStore(adapter, 'dev_a');
    await s2.init();
    const report = buildModelQuotaReport(
      { tier: 2, isTrial: false, g1TierHeader: 'TIER2' },
      [{ id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', inputTokenLimit: 1048576, outputTokenLimit: 65536 }],
      s2.getSnapshot(),
    );
    expect(report.tierLabel).toBe('TIER2');
    expect(report.summary.totalRequests).toBe(2);
    expect(report.summary.totalTokens).toBe(280);
    expect(report.models[0].todayRequests).toBe(2);
    expect(report.models[0].totalPromptTokens).toBe(170);
    expect(report.models[0].totalCompletionTokens).toBe(110);
  });

  it('merges multi-device usage counts monotonically without losing history', async () => {
    const a1 = makeMemoryAdapter();
    const sA = new AsbPersistentStore(a1, 'dev_desktop');
    await sA.recordUsage({ model: 'gemini-2.5-flash', promptTokens: 100, completionTokens: 50, totalTokens: 150 });

    const a2 = makeMemoryAdapter();
    const sB = new AsbPersistentStore(a2, 'dev_phone');
    await sB.recordUsage({ model: 'gemini-2.5-flash', promptTokens: 200, completionTokens: 100, totalTokens: 300 });

    const merged = mergeSnapshots(sA.getSnapshot(), sB.getSnapshot());
    const report = buildModelQuotaReport({ tier: 0, isTrial: false, g1TierHeader: null }, [], merged);
    expect(report.summary.totalRequests).toBe(2);
    expect(report.summary.totalTokens).toBe(450);
  });

  it('syncs settings and usage over WebDAV and GitHub Gist without uploading secrets', async () => {
    const adapter = makeMemoryAdapter();
    const store = new AsbPersistentStore(adapter, 'dev_sync');
    await store.recordUsage({ model: 'gemini-2.5-pro', promptTokens: 10, completionTokens: 20, totalTokens: 30 });

    let remoteDavBody = '';
    const mockFetch = vi.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.startsWith('https://dav.example.com/')) {
        if (init?.method === 'GET') {
          return remoteDavBody ? new Response(remoteDavBody, { status: 200 }) : new Response('not found', { status: 404 });
        }
        if (init?.method === 'PUT') {
          remoteDavBody = String(init.body || '');
          return new Response('', { status: 201 });
        }
      }
      if (u === 'https://api.github.com/gists' && init?.method === 'POST') {
        const parsed = JSON.parse(init.body);
        const content = parsed.files['aistudio-bridge-state.json'].content;
        expect(content).not.toContain('secret_gist_tok');
        return new Response(JSON.stringify({ id: 'gist_12345' }), { status: 201 });
      }
      return new Response('err', { status: 500 });
    });

    const sync = new AsbCloudSync(mockFetch as any);
    await sync.sync(store, {
      provider: 'webdav',
      autoSync: false,
      webdavUrl: 'https://dav.example.com/asb.json',
      webdavUsername: 'u',
      webdavPassword: 'secret_dav_password',
      gistId: '',
      gistToken: '',
      gistFilename: 'aistudio-bridge-state.json',
    });
    expect(remoteDavBody).toContain('gemini-2.5-pro');
    expect(remoteDavBody).not.toContain('secret_dav_password');

    const gistRes = await sync.sync(store, {
      provider: 'gist',
      autoSync: false,
      webdavUrl: '',
      webdavUsername: '',
      webdavPassword: '',
      gistId: '',
      gistToken: 'secret_gist_tok',
      gistFilename: 'aistudio-bridge-state.json',
    });
    expect(gistRes.gistId).toBe('gist_12345');
  });

  it('runs local WS<->HTTP relay for /health, /v1/models, /v1/quota, /v1/chat/completions and persists usage on disk', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asb-relay-test-'));
    const stateFile = path.join(tmpDir, 'usage.json');
    const relay = createAsbRelayServer({ host: '127.0.0.1', port: 0, stateFile });
    const { port } = await relay.start();

    // Connect a raw RFC6455 WebSocket peer simulating desktop browser ASB
    const wsKey = crypto.randomBytes(16).toString('base64');
    const peerReq = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': wsKey,
        'Sec-WebSocket-Version': '13',
      },
    });

    const sendClientText = (socket: any, text: string) => {
      const payload = Buffer.from(text, 'utf8');
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
      const hdr = payload.length < 126
        ? Buffer.from([0x81, 0x80 | payload.length])
        : (() => { const b = Buffer.alloc(4); b[0] = 0x81; b[1] = 0x80 | 126; b.writeUInt16BE(payload.length, 2); return b; })();
      socket.write(Buffer.concat([hdr, mask, masked]));
    };

    const peerSocket: any = await new Promise((resolve, reject) => {
      peerReq.on('upgrade', (_res, socket) => resolve(socket));
      peerReq.on('error', reject);
      peerReq.end();
    });

    peerSocket.on('data', (buf: Buffer) => {
      // Unmasked server->client frame
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      const msg = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
      if (msg.type === 'LIST_MODELS') {
        sendClientText(peerSocket, JSON.stringify({ type: 'DONE', id: msg.id, data: [{ id: 'gemini-2.5-pro' }] }));
      } else if (msg.type === 'GET_QUOTA') {
        sendClientText(peerSocket, JSON.stringify({ type: 'DONE', id: msg.id, data: { tierLabel: 'Free / Standard', models: [{ id: 'gemini-2.5-pro' }] } }));
      } else if (msg.type === 'REQUEST') {
        sendClientText(peerSocket, JSON.stringify({ type: 'CHUNK', id: msg.id, delta: 'Hello ' }));
        sendClientText(peerSocket, JSON.stringify({ type: 'CHUNK', id: msg.id, delta: 'Relay!', usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 } }));
        sendClientText(peerSocket, JSON.stringify({ type: 'DONE', id: msg.id }));
      }
    });

    try {
      const health = await (await fetch(`http://127.0.0.1:${port}/v1/health`)).json();
      expect(health.ok).toBe(true);
      expect(health.peerConnected).toBe(true);

      const models = await (await fetch(`http://127.0.0.1:${port}/v1/models`)).json();
      expect(models.data[0].id).toBe('gemini-2.5-pro');

      const quota = await (await fetch(`http://127.0.0.1:${port}/v1/quota`)).json();
      expect(quota.tierLabel).toBe('Free / Standard');

      const chat = await (
        await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'gemini-2.5-pro', messages: [{ role: 'user', content: 'hi' }] }),
        })
      ).json();
      expect(chat.choices[0].message.content).toBe('Hello Relay!');
      expect(chat.usage.total_tokens).toBe(20);

      // Verify persisted on disk
      const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      expect(persisted.byModel['gemini-2.5-pro'].requests).toBe(1);
      expect(persisted.byModel['gemini-2.5-pro'].totalTokens).toBe(20);
    } finally {
      peerSocket.destroy();
      await relay.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
