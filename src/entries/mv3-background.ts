import { MV3BridgeHub, type RuntimeLike } from '../bus-mv3.js';

const hub = new MV3BridgeHub();
hub.attachRuntime(chrome.runtime as unknown as RuntimeLike);
