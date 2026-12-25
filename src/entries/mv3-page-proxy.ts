import { createMainWorldBridgeProxy, installOpenAIFetchInterceptor } from '../page-bridge-channel.js';

declare const __ASB_VERSION__: string | undefined;
const ASB_VERSION = typeof __ASB_VERSION__ !== 'undefined' ? __ASB_VERSION__ : 'dev';

const target = globalThis as unknown as Window & typeof globalThis & Record<string, unknown>;
const bridge = createMainWorldBridgeProxy(target, ASB_VERSION);
installOpenAIFetchInterceptor(bridge, target);
target.__AISTUDIO_BRIDGE__ = bridge;
