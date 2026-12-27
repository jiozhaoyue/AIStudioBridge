import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserscriptBus, type GMStorageAPI } from '../src/bus-userscript.js';
import { MV3BridgeHub, type PortLike } from '../src/bus-mv3.js';
import { MSG_TYPE, type BridgeMessage } from '../src/protocol.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockGM(): GMStorageAPI {
  const listeners = new Map<
    string,
    Array<(name: string, oldVal: unknown, newVal: unknown, remote: boolean) => void>
  >();
  return {
    setValue(key, val) {
      for (const fn of listeners.get(key) ?? []) {
        queueMicrotask(() => fn(key, undefined, structuredClone(val), true));
      }
    },
    addValueChangeListener(key, fn) {
      const list = listeners.get(key) ?? [];
      list.push(fn);
      listeners.set(key, list);
      return fn;
    },
  };
}

describe('AIStudioBridge cross-tab buses & esbuild outputs', () => {
  it('streams chunks end-to-end across simulated Tampermonkey tabs', async () => {
    const gm = createMockGM();
    const hostBus = new UserscriptBus(gm);
    const clientBus = new UserscriptBus(gm);

    hostBus.startHost({
      async streamGenerate(_payload, { onDelta }) {
        onDelta('Hello ');
        onDelta('World!');
      },
    });
    const client = clientBus.createClient();

    const pong = await client.ping(500);
    expect(pong.ready).toBe(true);

    const jsonRes = await client.chatCompletions({
      model: 'gemini-2.5-pro',
      stream: false,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect((await jsonRes.json()).choices[0].message.content).toBe('Hello World!');

    const sseRes = await client.chatCompletions({
      model: 'gemini-2.5-pro',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    });
    const sseText = await sseRes.text();
    expect(sseText).toContain('Hello ');
    expect(sseText).toContain('World!');
    expect(sseText).toContain('data: [DONE]');
  });

  it('routes validated messages between MV3 client and host ports', () => {
    const hub = new MV3BridgeHub();
    const makePort = (name: string) => {
      const msgListeners: Array<(msg: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      const sent: BridgeMessage[] = [];
      const port: PortLike & { sent: BridgeMessage[]; emit: (m: unknown) => void } = {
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
      return port;
    };

    const hostPort = makePort('aistudio-host');
    const clientPort = makePort('aistudio-client');
    hub.registerHostPort(hostPort);
    hub.registerClientPort(clientPort);

    clientPort.emit({ type: MSG_TYPE.PING, id: 'p1' });
    expect(hostPort.sent).toHaveLength(1);
    expect(hostPort.sent[0].id).toBe('p1');

    hostPort.emit({ type: MSG_TYPE.PONG, id: 'p1', ready: true });
    expect(clientPort.sent).toHaveLength(1);
    expect(clientPort.sent[0].type).toBe(MSG_TYPE.PONG);
  });

  it('produces esbuild-compiled userscript and MV3 extension artifacts', () => {
    const us = fs.readFileSync(path.join(ROOT, 'dist', 'AIStudioBridge.user.js'), 'utf8');
    expect(us).toContain('==UserScript==');
    expect(us).toContain('@updateURL');
    expect(us).toContain('https://aistudio.google.com/*');
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'background.js'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'popup.html'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'popup.js'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'content-aistudio.js'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'mv3', 'content-client.js'))).toBe(true);
    const proxy = fs.readFileSync(path.join(ROOT, 'dist', 'mv3', 'page-proxy.js'), 'utf8');
    expect(proxy).toContain('aistudiobridge.invalid');
    expect(fs.existsSync(path.join(ROOT, 'docs', '.vitepress', 'config.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'docs', 'index.md'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'docs', 'index.en.md'))).toBe(true);
  });
});
