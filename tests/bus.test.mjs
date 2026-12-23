import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserscriptBus } from '../src/bus-userscript.js';
import { MV3BridgeHub } from '../src/bus-mv3.js';
import { MSG_TYPE } from '../src/protocol.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockGM() {
  const listeners = new Map();
  return {
    setValue(key, val) {
      const fns = listeners.get(key) || [];
      for (const fn of fns) {
        queueMicrotask(() => fn(key, undefined, structuredClone(val), true));
      }
    },
    addValueChangeListener(key, fn) {
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
      return fn;
    },
  };
}

test('UserscriptBus streams chunks end-to-end across simulated tabs', async () => {
  const gm = createMockGM();
  const hostBus = new UserscriptBus(gm);
  const clientBus = new UserscriptBus(gm);

  const mockRpc = {
    async streamGenerate(_payload, { onDelta }) {
      onDelta('Hello ');
      onDelta('PureLuker!');
    },
  };
  hostBus.startHost(mockRpc);
  const client = clientBus.createClient();

  const pong = await client.ping(500);
  assert.equal(pong.ready, true);

  // Non-streaming
  const jsonRes = await client.chatCompletions({
    model: 'gemini-2.5-pro',
    stream: false,
    messages: [{ role: 'user', content: 'hi' }],
  });
  const jsonBody = await jsonRes.json();
  assert.equal(jsonBody.choices[0].message.content, 'Hello PureLuker!');

  // Streaming SSE
  const sseRes = await client.chatCompletions({
    model: 'gemini-2.5-pro',
    stream: true,
    messages: [{ role: 'user', content: 'hi' }],
  });
  const sseText = await sseRes.text();
  assert.ok(sseText.includes('Hello '));
  assert.ok(sseText.includes('PureLuker!'));
  assert.ok(sseText.includes('data: [DONE]'));
});

test('MV3BridgeHub routes requests between client port and host port', () => {
  const hub = new MV3BridgeHub();
  const makePort = (name) => {
    const msgListeners = [];
    const discListeners = [];
    const sent = [];
    return {
      name,
      sent,
      postMessage(m) {
        sent.push(m);
      },
      emit(m) {
        for (const fn of msgListeners) fn(m);
      },
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
    };
  };

  const hostPort = makePort('aistudio-host');
  const clientPort = makePort('aistudio-client');
  hub.registerHostPort(hostPort);
  hub.registerClientPort(clientPort);

  clientPort.emit({ type: MSG_TYPE.PING, id: 'p1' });
  assert.equal(hostPort.sent.length, 1);
  assert.equal(hostPort.sent[0].id, 'p1');

  hostPort.emit({ type: MSG_TYPE.PONG, id: 'p1', ready: true });
  assert.equal(clientPort.sent.length, 1);
  assert.equal(clientPort.sent[0].ready, true);
});

test('dist artifacts exist for both Tampermonkey userscript and MV3 extension', () => {
  const usPath = path.join(ROOT, 'dist', 'AIStudioBridge.user.js');
  assert.ok(fs.existsSync(usPath), 'dist/AIStudioBridge.user.js must exist');
  const us = fs.readFileSync(usPath, 'utf8');
  assert.ok(us.includes('==UserScript=='));
  assert.ok(us.includes('https://aistudio.google.com/*'));
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'manifest.json')));
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'background.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'content-aistudio.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'content-client.js')));
});
