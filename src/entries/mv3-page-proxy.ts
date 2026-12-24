import { createMainWorldBridgeProxy, installOpenAIFetchInterceptor } from '../page-bridge-channel.js';

const target = globalThis as unknown as Window & typeof globalThis & Record<string, unknown>;
const bridge = createMainWorldBridgeProxy(target, '0.0.1');
installOpenAIFetchInterceptor(bridge, target);
target.__AISTUDIO_BRIDGE__ = bridge;
