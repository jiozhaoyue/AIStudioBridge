import { MSG_TYPE } from './protocol.js';

/**
 * MV3 Service Worker Hub routing messages between:
 *  - host port ("aistudio-host" from https://aistudio.google.com/*)
 *  - client ports ("aistudio-client" from PureLuker / PureTavern tabs)
 */
export class MV3BridgeHub {
  constructor() {
    this.hostPorts = new Set();
    this.clientByRequestId = new Map();
  }

  registerHostPort(port) {
    this.hostPorts.add(port);
    port.onDisconnect.addListener(() => {
      this.hostPorts.delete(port);
    });
    port.onMessage.addListener((msg) => {
      if (!msg?.id) return;
      const clientPort = this.clientByRequestId.get(msg.id);
      if (!clientPort) return;
      clientPort.postMessage(msg);
      if (
        msg.type === MSG_TYPE.DONE ||
        msg.type === MSG_TYPE.ERROR ||
        msg.type === MSG_TYPE.PONG
      ) {
        this.clientByRequestId.delete(msg.id);
      }
    });
  }

  registerClientPort(port) {
    port.onMessage.addListener((msg) => {
      if (!msg?.id) return;
      const activeHost = this.hostPorts.values().next().value;
      if (!activeHost) {
        port.postMessage({
          type: MSG_TYPE.ERROR,
          id: msg.id,
          error: 'No active aistudio.google.com tab connected to AIStudioBridge.',
        });
        return;
      }
      this.clientByRequestId.set(msg.id, port);
      activeHost.postMessage(msg);
    });
  }

  attachRuntime(runtime) {
    runtime.onConnect.addListener((port) => {
      if (port.name === 'aistudio-host') {
        this.registerHostPort(port);
      } else if (port.name === 'aistudio-client') {
        this.registerClientPort(port);
      }
    });
  }
}
