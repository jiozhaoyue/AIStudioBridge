import { parseBridgeMessage, MSG_TYPE, type BridgeMessage } from './protocol.js';

export interface PortLike {
  name: string;
  postMessage: (msg: BridgeMessage) => void;
  onMessage: { addListener: (cb: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
}

export interface RuntimeLike {
  onConnect: { addListener: (cb: (port: PortLike) => void) => void };
}

export class MV3BridgeHub {
  private readonly hostPorts = new Set<PortLike>();
  private readonly clientByRequestId = new Map<string, PortLike>();

  registerHostPort(port: PortLike): void {
    this.hostPorts.add(port);
    port.onDisconnect.addListener(() => {
      this.hostPorts.delete(port);
    });
    port.onMessage.addListener((rawMsg) => {
      const msg = parseBridgeMessage(rawMsg);
      if (!msg) return;
      const clientPort = this.clientByRequestId.get(msg.id);
      if (!clientPort) return;
      clientPort.postMessage(msg);
      if (msg.type === MSG_TYPE.DONE || msg.type === MSG_TYPE.ERROR || msg.type === MSG_TYPE.PONG) {
        this.clientByRequestId.delete(msg.id);
      }
    });
  }

  registerClientPort(port: PortLike): void {
    port.onMessage.addListener((rawMsg) => {
      const msg = parseBridgeMessage(rawMsg);
      if (!msg) return;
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

  getStatus(): { hostCount: number; activeRequests: number } {
    return {
      hostCount: this.hostPorts.size,
      activeRequests: this.clientByRequestId.size,
    };
  }

  attachRuntime(runtime: RuntimeLike): void {
    runtime.onConnect.addListener((port) => {
      if (port.name === 'aistudio-host') {
        this.registerHostPort(port);
      } else if (port.name === 'aistudio-client') {
        this.registerClientPort(port);
      }
    });
  }
}
