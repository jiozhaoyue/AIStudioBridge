export function createAsbRelayServer(options?: {
  host?: string;
  port?: number;
  apiKey?: string;
  stateFile?: string;
}): {
  server: unknown;
  usageStore: { snapshot: () => unknown };
  start: () => Promise<{ host: string; port: number }>;
  stop: () => Promise<void>;
};
