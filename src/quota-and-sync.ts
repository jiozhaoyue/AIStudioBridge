/**
 * Persistent Model Quota, Token/Request Usage Tracking & Cloud Sync (WebDAV + GitHub Gist).
 * Survives browser restarts (IndexedDB + localStorage + chrome.storage.local dual persistence).
 */
import type { AccountBenefitTier, DiscoveredModel } from './aistudio-rpc.js';

export interface UsageCounter {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  lastUsedAt: number;
  lastError?: string;
}

export interface DeviceUsageBucket {
  deviceId: string;
  updatedAt: number;
  byModel: Record<string, UsageCounter>;
  byDateModel: Record<string, Record<string, UsageCounter>>;
}

export interface AsbCloudSyncConfig {
  provider: 'none' | 'webdav' | 'gist';
  autoSync: boolean;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  gistId: string;
  gistToken: string;
  gistFilename: string;
}

export interface AsbSettings {
  connectorEnabled: boolean;
  preferredChannel: 'auto' | 'host-webview' | 'browser-ext' | 'http-relay';
  relayUrl: string;
  relayKey: string;
  autoSyncModels: boolean;
  cloudSync: AsbCloudSyncConfig;
  updatedAt: number;
}

export interface AsbPersistentSnapshot {
  schemaVersion: 1;
  deviceId: string;
  updatedAt: number;
  settings: AsbSettings;
  devices: Record<string, DeviceUsageBucket>;
}

export interface ModelQuotaEntry {
  id: string;
  displayName: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  todayRequests: number;
  todayTokens: number;
  totalRequests: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  lastUsedAt: number;
}

export interface ModelQuotaReport {
  queriedAt: number;
  tier: AccountBenefitTier;
  tierLabel: string;
  summary: {
    todayDate: string;
    todayRequests: number;
    todayTokens: number;
    totalRequests: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
  };
  models: ModelQuotaEntry[];
}

export const DEFAULT_STORAGE_KEY = 'aistudio_bridge_persistent_state_v1';
const IDB_DB_NAME = 'aistudio_bridge_persistent_db';
const IDB_STORE_NAME = 'kv';
const IDB_KEY = 'snapshot_v1';

export function todayDateKey(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createDefaultSettings(): AsbSettings {
  return {
    connectorEnabled: true,
    preferredChannel: 'auto',
    relayUrl: 'http://127.0.0.1:3899/v1',
    relayKey: '',
    autoSyncModels: true,
    cloudSync: {
      provider: 'none',
      autoSync: false,
      webdavUrl: '',
      webdavUsername: '',
      webdavPassword: '',
      gistId: '',
      gistToken: '',
      gistFilename: 'aistudio-bridge-state.json',
    },
    updatedAt: 0,
  };
}

function emptyCounter(): UsageCounter {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, lastUsedAt: 0 };
}

function createDeviceId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return `dev_${globalThis.crypto.randomUUID().slice(0, 12)}`;
    }
  } catch {}
  const bytes = new Uint8Array(6);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  }
  return `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function createEmptySnapshot(deviceId = createDeviceId()): AsbPersistentSnapshot {
  return {
    schemaVersion: 1,
    deviceId,
    updatedAt: Date.now(),
    settings: createDefaultSettings(),
    devices: {
      [deviceId]: {
        deviceId,
        updatedAt: Date.now(),
        byModel: {},
        byDateModel: {},
      },
    },
  };
}

function maxCounter(a?: UsageCounter, b?: UsageCounter): UsageCounter {
  if (!a) return b ? { ...b } : emptyCounter();
  if (!b) return { ...a };
  return {
    requests: Math.max(a.requests || 0, b.requests || 0),
    promptTokens: Math.max(a.promptTokens || 0, b.promptTokens || 0),
    completionTokens: Math.max(a.completionTokens || 0, b.completionTokens || 0),
    totalTokens: Math.max(a.totalTokens || 0, b.totalTokens || 0),
    lastUsedAt: Math.max(a.lastUsedAt || 0, b.lastUsedAt || 0),
    lastError: (a.lastUsedAt || 0) >= (b.lastUsedAt || 0) ? a.lastError : b.lastError,
  };
}

function addCounter(acc: UsageCounter, inc: UsageCounter): UsageCounter {
  return {
    requests: (acc.requests || 0) + (inc.requests || 0),
    promptTokens: (acc.promptTokens || 0) + (inc.promptTokens || 0),
    completionTokens: (acc.completionTokens || 0) + (inc.completionTokens || 0),
    totalTokens: (acc.totalTokens || 0) + (inc.totalTokens || 0),
    lastUsedAt: Math.max(acc.lastUsedAt || 0, inc.lastUsedAt || 0),
    lastError: (inc.lastUsedAt || 0) >= (acc.lastUsedAt || 0) ? inc.lastError : acc.lastError,
  };
}

/**
 * Conflict-free CRDT-style merge of two snapshots across devices.
 * Per-device counters are merged monotonically with max(); settings use LWW updatedAt.
 */
export function mergeSnapshots(local: AsbPersistentSnapshot, remote: AsbPersistentSnapshot): AsbPersistentSnapshot {
  const mergedDevices: Record<string, DeviceUsageBucket> = {};
  const allDeviceIds = new Set([...Object.keys(local.devices || {}), ...Object.keys(remote.devices || {})]);

  for (const devId of allDeviceIds) {
    const ld = local.devices?.[devId];
    const rd = remote.devices?.[devId];
    if (!ld && rd) {
      mergedDevices[devId] = JSON.parse(JSON.stringify(rd));
      continue;
    }
    if (ld && !rd) {
      mergedDevices[devId] = JSON.parse(JSON.stringify(ld));
      continue;
    }
    if (!ld || !rd) continue;

    const byModel: Record<string, UsageCounter> = {};
    for (const m of new Set([...Object.keys(ld.byModel || {}), ...Object.keys(rd.byModel || {})])) {
      byModel[m] = maxCounter(ld.byModel?.[m], rd.byModel?.[m]);
    }

    const byDateModel: Record<string, Record<string, UsageCounter>> = {};
    for (const dt of new Set([...Object.keys(ld.byDateModel || {}), ...Object.keys(rd.byDateModel || {})])) {
      byDateModel[dt] = {};
      const lMap = ld.byDateModel?.[dt] || {};
      const rMap = rd.byDateModel?.[dt] || {};
      for (const m of new Set([...Object.keys(lMap), ...Object.keys(rMap)])) {
        byDateModel[dt][m] = maxCounter(lMap[m], rMap[m]);
      }
    }

    mergedDevices[devId] = {
      deviceId: devId,
      updatedAt: Math.max(ld.updatedAt || 0, rd.updatedAt || 0),
      byModel,
      byDateModel,
    };
  }

  const useRemoteSettings = (remote.settings?.updatedAt || 0) > (local.settings?.updatedAt || 0);
  const chosenSettings = useRemoteSettings
    ? {
        ...createDefaultSettings(),
        ...remote.settings,
        cloudSync: {
          ...createDefaultSettings().cloudSync,
          ...(local.settings?.cloudSync || {}),
          ...(remote.settings?.cloudSync || {}),
          // Keep local credentials if remote stripped them
          webdavPassword: remote.settings?.cloudSync?.webdavPassword || local.settings?.cloudSync?.webdavPassword || '',
          gistToken: remote.settings?.cloudSync?.gistToken || local.settings?.cloudSync?.gistToken || '',
        },
      }
    : { ...createDefaultSettings(), ...local.settings };

  return {
    schemaVersion: 1,
    deviceId: local.deviceId,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0, Date.now()),
    settings: chosenSettings,
    devices: mergedDevices,
  };
}

export function aggregateUsage(snapshot: AsbPersistentSnapshot, dateKey = todayDateKey()): {
  byModel: Record<string, UsageCounter>;
  todayByModel: Record<string, UsageCounter>;
  summary: ModelQuotaReport['summary'];
} {
  const byModel: Record<string, UsageCounter> = {};
  const todayByModel: Record<string, UsageCounter> = {};
  let todayRequests = 0;
  let todayTokens = 0;
  let totalRequests = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;

  for (const dev of Object.values(snapshot.devices || {})) {
    for (const [model, c] of Object.entries(dev.byModel || {})) {
      byModel[model] = addCounter(byModel[model] || emptyCounter(), c);
      totalRequests += c.requests || 0;
      totalPromptTokens += c.promptTokens || 0;
      totalCompletionTokens += c.completionTokens || 0;
      totalTokens += c.totalTokens || 0;
    }
    const dayBucket = dev.byDateModel?.[dateKey] || {};
    for (const [model, c] of Object.entries(dayBucket)) {
      todayByModel[model] = addCounter(todayByModel[model] || emptyCounter(), c);
      todayRequests += c.requests || 0;
      todayTokens += c.totalTokens || 0;
    }
  }

  return {
    byModel,
    todayByModel,
    summary: {
      todayDate: dateKey,
      todayRequests,
      todayTokens,
      totalRequests,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens,
    },
  };
}

export function buildModelQuotaReport(
  tier: AccountBenefitTier,
  models: DiscoveredModel[],
  snapshot: AsbPersistentSnapshot,
  now = Date.now(),
): ModelQuotaReport {
  const dateKey = todayDateKey(now);
  const agg = aggregateUsage(snapshot, dateKey);
  const tierLabel = tier.g1TierHeader
    ? `${tier.g1TierHeader}${tier.isTrial ? ' (Trial)' : ''}`
    : tier.tier > 0
      ? `Tier ${tier.tier}${tier.isTrial ? ' (Trial)' : ''}`
      : 'Free / Standard';

  const seen = new Set<string>();
  const entries: ModelQuotaEntry[] = [];

  for (const m of models) {
    const id = m.id.replace(/^models\//, '');
    seen.add(id);
    const tot = agg.byModel[id] || emptyCounter();
    const tod = agg.todayByModel[id] || emptyCounter();
    entries.push({
      id,
      displayName: m.displayName || id,
      inputTokenLimit: m.inputTokenLimit,
      outputTokenLimit: m.outputTokenLimit,
      todayRequests: tod.requests,
      todayTokens: tod.totalTokens,
      totalRequests: tot.requests,
      totalPromptTokens: tot.promptTokens,
      totalCompletionTokens: tot.completionTokens,
      totalTokens: tot.totalTokens,
      lastUsedAt: tot.lastUsedAt,
    });
  }

  // Also include locally used models even if not returned in current ListModels
  for (const [id, tot] of Object.entries(agg.byModel)) {
    if (seen.has(id)) continue;
    const tod = agg.todayByModel[id] || emptyCounter();
    entries.push({
      id,
      displayName: id,
      todayRequests: tod.requests,
      todayTokens: tod.totalTokens,
      totalRequests: tot.requests,
      totalPromptTokens: tot.promptTokens,
      totalCompletionTokens: tot.completionTokens,
      totalTokens: tot.totalTokens,
      lastUsedAt: tot.lastUsedAt,
    });
  }

  return {
    queriedAt: now,
    tier,
    tierLabel,
    summary: agg.summary,
    models: entries,
  };
}

export interface StorageAdapter {
  load: () => Promise<AsbPersistentSnapshot | null>;
  save: (snapshot: AsbPersistentSnapshot) => Promise<void>;
}

async function idbLoad(): Promise<AsbPersistentSnapshot | null> {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE_NAME)) {
          req.result.createObjectStore(IDB_STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction(IDB_STORE_NAME, 'readonly');
          const getReq = tx.objectStore(IDB_STORE_NAME).get(IDB_KEY);
          getReq.onsuccess = () => {
            db.close();
            resolve((getReq.result as AsbPersistentSnapshot) || null);
          };
          getReq.onerror = () => { db.close(); resolve(null); };
        } catch {
          db.close();
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSave(snapshot: AsbPersistentSnapshot): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE_NAME)) {
          req.result.createObjectStore(IDB_STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
          tx.objectStore(IDB_STORE_NAME).put(snapshot, IDB_KEY);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); resolve(); };
        } catch {
          db.close();
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function createBrowserStorageAdapter(storageKey = DEFAULT_STORAGE_KEY): StorageAdapter {
  return {
    async load() {
      let best: AsbPersistentSnapshot | null = null;
      const consider = (cand: AsbPersistentSnapshot | null) => {
        if (!cand || cand.schemaVersion !== 1) return;
        best = best ? mergeSnapshots(best, cand) : cand;
      };
      try {
        const raw = globalThis.localStorage?.getItem(storageKey);
        if (raw) consider(JSON.parse(raw));
      } catch {}
      try {
        consider(await idbLoad());
      } catch {}
      try {
        const cs = (globalThis as any).chrome?.storage?.local;
        if (cs?.get) {
          const got = await cs.get(storageKey);
          if (got?.[storageKey]) consider(got[storageKey]);
        }
      } catch {}
      return best;
    },
    async save(snapshot) {
      const serialized = JSON.stringify(snapshot);
      try {
        globalThis.localStorage?.setItem(storageKey, serialized);
      } catch {}
      try {
        await idbSave(snapshot);
      } catch {}
      try {
        const cs = (globalThis as any).chrome?.storage?.local;
        if (cs?.set) await cs.set({ [storageKey]: snapshot });
      } catch {}
    },
  };
}

export class AsbPersistentStore {
  private adapter: StorageAdapter;
  private snapshot: AsbPersistentSnapshot;
  private loaded = false;

  constructor(adapter: StorageAdapter = createBrowserStorageAdapter(), deviceId?: string) {
    this.adapter = adapter;
    this.snapshot = createEmptySnapshot(deviceId);
  }

  async init(): Promise<AsbPersistentSnapshot> {
    if (this.loaded) return this.snapshot;
    const existing = await this.adapter.load();
    if (existing) {
      this.snapshot = existing;
      if (!this.snapshot.devices[this.snapshot.deviceId]) {
        this.snapshot.devices[this.snapshot.deviceId] = {
          deviceId: this.snapshot.deviceId,
          updatedAt: Date.now(),
          byModel: {},
          byDateModel: {},
        };
      }
    } else {
      await this.adapter.save(this.snapshot);
    }
    this.loaded = true;
    return this.snapshot;
  }

  getSnapshot(): AsbPersistentSnapshot {
    return this.snapshot;
  }

  async recordUsage(entry: {
    model: string;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    error?: string;
    now?: number;
  }): Promise<AsbPersistentSnapshot> {
    await this.init();
    const now = entry.now ?? Date.now();
    const model = String(entry.model || 'unknown').replace(/^models\//, '');
    const prompt = Math.max(0, Math.floor(entry.promptTokens || 0));
    const completion = Math.max(0, Math.floor(entry.completionTokens || 0));
    const total = Math.max(prompt + completion, Math.floor(entry.totalTokens || 0));
    const dateKey = todayDateKey(now);

    const dev = (this.snapshot.devices[this.snapshot.deviceId] ||= {
      deviceId: this.snapshot.deviceId,
      updatedAt: now,
      byModel: {},
      byDateModel: {},
    });

    const bump = (c: UsageCounter) => {
      c.requests += 1;
      c.promptTokens += prompt;
      c.completionTokens += completion;
      c.totalTokens += total;
      c.lastUsedAt = now;
      if (entry.error) c.lastError = entry.error;
    };

    const isSafeObjKey = (k: string) => Boolean(k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
    if (!isSafeObjKey(model) || !isSafeObjKey(dateKey)) return this.snapshot;

    const mCounter = (Object.hasOwn(dev.byModel, model) ? dev.byModel[model] : (dev.byModel[model] = emptyCounter()));
    bump(mCounter);

    const dayMap = (Object.hasOwn(dev.byDateModel, dateKey) ? dev.byDateModel[dateKey] : (dev.byDateModel[dateKey] = Object.create(null)));
    const dmCounter = (Object.hasOwn(dayMap, model) ? dayMap[model] : (dayMap[model] = emptyCounter()));
    bump(dmCounter);

    dev.updatedAt = now;
    this.snapshot.updatedAt = now;
    await this.adapter.save(this.snapshot);
    return this.snapshot;
  }

  async updateSettings(partial: Partial<AsbSettings>): Promise<AsbSettings> {
    await this.init();
    const now = Date.now();
    this.snapshot.settings = {
      ...this.snapshot.settings,
      ...partial,
      cloudSync: {
        ...this.snapshot.settings.cloudSync,
        ...(partial.cloudSync || {}),
      },
      updatedAt: now,
    };
    this.snapshot.updatedAt = now;
    await this.adapter.save(this.snapshot);
    return this.snapshot.settings;
  }

  async mergeRemote(remote: AsbPersistentSnapshot): Promise<AsbPersistentSnapshot> {
    await this.init();
    this.snapshot = mergeSnapshots(this.snapshot, remote);
    await this.adapter.save(this.snapshot);
    return this.snapshot;
  }
}

async function corsAwareFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status: number; text: string }> {
  const g = globalThis as any;
  const bridge = g.__HOST_BRIDGE__;
  if (bridge && typeof bridge.fetch === 'function') {
    const res = await bridge.fetch(url, init);
    let text = res.bodyText || '';
    if (!text && res.bodyBase64) {
      const bin = atob(res.bodyBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      text = new TextDecoder().decode(bytes);
    }
    return { status: res.status, text };
  }
  const resp = await fetchImpl(url, {
    method: init.method || 'GET',
    headers: init.headers,
    body: init.body,
  });
  return { status: resp.status, text: await resp.text() };
}

function sanitizeSnapshotForCloud(snapshot: AsbPersistentSnapshot): AsbPersistentSnapshot {
  const clone: AsbPersistentSnapshot = JSON.parse(JSON.stringify(snapshot));
  // Never upload raw WebDAV passwords or GitHub tokens to cloud gist/webdav
  if (clone.settings?.cloudSync) {
    clone.settings.cloudSync.webdavPassword = '';
    clone.settings.cloudSync.gistToken = '';
  }
  return clone;
}

export class AsbCloudSync {
  private fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  async pull(config: AsbCloudSyncConfig): Promise<AsbPersistentSnapshot | null> {
    if (config.provider === 'webdav') {
      if (!config.webdavUrl) throw new Error('WebDAV URL is required');
      const headers: Record<string, string> = {};
      if (config.webdavUsername || config.webdavPassword) {
        headers.Authorization = `Basic ${btoa(`${config.webdavUsername}:${config.webdavPassword}`)}`;
      }
      const res = await corsAwareFetch(config.webdavUrl, { method: 'GET', headers }, this.fetchImpl);
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`WebDAV GET failed (${res.status}): ${res.text.slice(0, 200)}`);
      }
      return JSON.parse(res.text) as AsbPersistentSnapshot;
    }

    if (config.provider === 'gist') {
      if (!config.gistId) return null;
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (config.gistToken) headers.Authorization = `Bearer ${config.gistToken}`;
      const res = await corsAwareFetch(
        `https://api.github.com/gists/${encodeURIComponent(config.gistId)}`,
        { method: 'GET', headers },
        this.fetchImpl,
      );
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`GitHub Gist GET failed (${res.status}): ${res.text.slice(0, 200)}`);
      }
      const data = JSON.parse(res.text) as { files?: Record<string, { content?: string }> };
      const fname = config.gistFilename || 'aistudio-bridge-state.json';
      const content = data.files?.[fname]?.content;
      return content ? (JSON.parse(content) as AsbPersistentSnapshot) : null;
    }

    return null;
  }

  async push(config: AsbCloudSyncConfig, snapshot: AsbPersistentSnapshot): Promise<{ gistId?: string }> {
    const clean = sanitizeSnapshotForCloud(snapshot);
    const body = JSON.stringify(clean, null, 2);

    if (config.provider === 'webdav') {
      if (!config.webdavUrl) throw new Error('WebDAV URL is required');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
      };
      if (config.webdavUsername || config.webdavPassword) {
        headers.Authorization = `Basic ${btoa(`${config.webdavUsername}:${config.webdavPassword}`)}`;
      }
      const res = await corsAwareFetch(config.webdavUrl, { method: 'PUT', headers, body }, this.fetchImpl);
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`WebDAV PUT failed (${res.status}): ${res.text.slice(0, 200)}`);
      }
      return {};
    }

    if (config.provider === 'gist') {
      if (!config.gistToken) throw new Error('GitHub Gist token is required');
      const fname = config.gistFilename || 'aistudio-bridge-state.json';
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.gistToken}`,
        'Content-Type': 'application/json',
      };
      const isCreate = !config.gistId;
      const url = isCreate
        ? 'https://api.github.com/gists'
        : `https://api.github.com/gists/${encodeURIComponent(config.gistId)}`;
      const payload = isCreate
        ? { description: 'AIStudioBridge settings & persistent model usage sync', public: false, files: { [fname]: { content: body } } }
        : { files: { [fname]: { content: body } } };
      const res = await corsAwareFetch(
        url,
        { method: isCreate ? 'POST' : 'PATCH', headers, body: JSON.stringify(payload) },
        this.fetchImpl,
      );
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`GitHub Gist ${isCreate ? 'POST' : 'PATCH'} failed (${res.status}): ${res.text.slice(0, 200)}`);
      }
      const parsed = JSON.parse(res.text) as { id?: string };
      return { gistId: parsed.id || config.gistId };
    }

    return {};
  }

  async sync(store: AsbPersistentStore, config?: AsbCloudSyncConfig): Promise<{
    snapshot: AsbPersistentSnapshot;
    gistId?: string;
    pulled: boolean;
  }> {
    await store.init();
    const cfg = config || store.getSnapshot().settings.cloudSync;
    if (!cfg || cfg.provider === 'none') {
      return { snapshot: store.getSnapshot(), pulled: false };
    }
    const remote = await this.pull(cfg);
    let pulled = false;
    if (remote) {
      await store.mergeRemote(remote);
      pulled = true;
    }
    const pushed = await this.push(cfg, store.getSnapshot());
    if (pushed.gistId && pushed.gistId !== cfg.gistId) {
      await store.updateSettings({ cloudSync: { ...cfg, gistId: pushed.gistId } });
    }
    return { snapshot: store.getSnapshot(), gistId: pushed.gistId, pulled };
  }
}
