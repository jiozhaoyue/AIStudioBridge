import { UserscriptBus } from './bus-userscript.js';
import { AIStudioRpcEngine } from './aistudio-rpc.js';

export function installUserscriptBridge() {
  const isAIStudio =
    typeof location !== 'undefined' && location.hostname === 'aistudio.google.com';
  const bus = new UserscriptBus();

  if (isAIStudio) {
    const rpc = new AIStudioRpcEngine();
    bus.startHost(rpc);
    globalThis.__AISTUDIO_BRIDGE_HOST__ = { active: true, version: '0.1.0' };
    return;
  }

  globalThis.__AISTUDIO_BRIDGE__ = bus.createClient();
}
