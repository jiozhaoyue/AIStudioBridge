import { createMainWorldBridgeProxy } from '../page-bridge-channel.js';

const target = globalThis as unknown as Window & Record<string, unknown>;
target.__AISTUDIO_BRIDGE__ = createMainWorldBridgeProxy(target, '0.0.1');
