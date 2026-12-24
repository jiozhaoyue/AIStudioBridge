import { UserscriptBus } from '../bus-userscript.js';
import { AIStudioRpcEngine } from '../aistudio-rpc.js';

const isAIStudio =
  typeof location !== 'undefined' && location.hostname === 'aistudio.google.com';
const bus = new UserscriptBus();

if (isAIStudio) {
  const rpc = new AIStudioRpcEngine();
  bus.startHost(rpc);
  (globalThis as Record<string, unknown>).__AISTUDIO_BRIDGE_HOST__ = {
    active: true,
    version: '0.2.0',
  };
} else {
  (globalThis as Record<string, unknown>).__AISTUDIO_BRIDGE__ = bus.createClient();
}
