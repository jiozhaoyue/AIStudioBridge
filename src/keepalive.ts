/**
 * Browser-native background tab keep-alive and optional AI Studio page utilities.
 * Zero runtime dependencies; gracefully degrades in non-browser / test environments.
 */

export interface KeepAliveStatus {
  running: boolean;
  webLock: boolean;
  silentAudio: boolean;
  workerHeartbeat: boolean;
  wakeLock: boolean;
  lastBeatAt: number;
}

export interface KeepAliveOptions {
  enableWebLock?: boolean;
  enableSilentAudio?: boolean;
  enableWorkerHeartbeat?: boolean;
  enableWakeLock?: boolean;
  heartbeatIntervalMs?: number;
  onHeartbeat?: (ts: number) => void;
}

export interface KeepAliveController {
  stop: () => void;
  getStatus: () => KeepAliveStatus;
  setWakeLock: (enabled: boolean) => Promise<boolean>;
  playCompletionChime: () => void;
}

export function startTabKeepAlive(options: KeepAliveOptions = {}): KeepAliveController {
  const status: KeepAliveStatus = {
    running: true,
    webLock: false,
    silentAudio: false,
    workerHeartbeat: false,
    wakeLock: false,
    lastBeatAt: Date.now(),
  };

  let releaseWebLock: (() => void) | null = null;
  let audioCtx: AudioContext | null = null;
  let oscillator: OscillatorNode | null = null;
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  let wakeSentinel: { release: () => Promise<void> } | null = null;
  let wantWakeLock = Boolean(options.enableWakeLock);
  let gestureArmed = false;

  const beat = () => {
    status.lastBeatAt = Date.now();
    options.onHeartbeat?.(status.lastBeatAt);
  };

  // 1. Web Locks API: prevents Chromium/Edge/Firefox from discarding background tab
  if (options.enableWebLock !== false && typeof navigator !== 'undefined') {
    const locks = (navigator as Navigator & {
      locks?: { request: (name: string, cb: () => Promise<void>) => Promise<void> };
    }).locks;
    if (locks?.request) {
      try {
        void locks.request('aistudio-bridge-tab-keepalive', () => {
          status.webLock = true;
          return new Promise<void>((resolve) => {
            releaseWebLock = () => {
              status.webLock = false;
              resolve();
            };
          });
        });
      } catch {
        // ignore if unsupported in current context
      }
    }
  }

  // 2. Silent WebAudio oscillator: prevents background tab timer clamping / freezing
  const armSilentAudio = () => {
    if (!status.running || status.silentAudio || options.enableSilentAudio === false) return;
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      audioCtx = audioCtx || new AudioCtx();
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 1; // sub-audible 1 Hz
      gain.gain.value = 0.00001; // effectively silent
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      oscillator = osc;
      status.silentAudio = true;
    } catch {
      // Autoplay policy may require first user gesture; listener below will retry
    }
  };

  const onUserGesture = () => {
    armSilentAudio();
    if (wantWakeLock && !status.wakeLock) {
      void acquireWakeLock();
    }
    if (status.silentAudio && typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', onUserGesture, true);
      window.removeEventListener('keydown', onUserGesture, true);
      gestureArmed = false;
    }
  };

  if (options.enableSilentAudio !== false && typeof window !== 'undefined') {
    armSilentAudio();
    if (!status.silentAudio) {
      window.addEventListener('pointerdown', onUserGesture, true);
      window.addEventListener('keydown', onUserGesture, true);
      gestureArmed = true;
    }
  }

  // 3. Web Worker heartbeat: immune to Chromium 60s background setInterval clamping
  const intervalMs = Math.max(5000, options.heartbeatIntervalMs ?? 20_000);
  if (options.enableWorkerHeartbeat !== false && typeof Worker === 'function' && typeof Blob === 'function') {
    try {
      const src = `setInterval(() => postMessage(Date.now()), ${intervalMs});`;
      const blob = new Blob([src], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(blob);
      worker = new Worker(workerUrl);
      worker.onmessage = () => beat();
      status.workerHeartbeat = true;
    } catch {
      // CSP may disallow blob: workers; fallback to regular interval
    }
  }
  if (!status.workerHeartbeat) {
    fallbackTimer = setInterval(beat, intervalMs);
  }

  // 4. Optional Screen Wake Lock API (auto-reacquires on visibilitychange)
  const acquireWakeLock = async (): Promise<boolean> => {
    if (typeof navigator === 'undefined') return false;
    const wl = (navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    }).wakeLock;
    if (!wl?.request) return false;
    try {
      wakeSentinel = await wl.request('screen');
      status.wakeLock = true;
      return true;
    } catch {
      status.wakeLock = false;
      return false;
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (wantWakeLock && !status.wakeLock) void acquireWakeLock();
      if (audioCtx && audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined);
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (wantWakeLock) void acquireWakeLock();

  const playCompletionChime = () => {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = audioCtx || new AudioCtx();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch {
      // ignore audio errors
    }
  };

  return {
    getStatus: () => ({ ...status }),
    async setWakeLock(enabled: boolean): Promise<boolean> {
      wantWakeLock = enabled;
      if (enabled) return acquireWakeLock();
      if (wakeSentinel) {
        try {
          await wakeSentinel.release();
        } catch {
          // ignore
        }
        wakeSentinel = null;
      }
      status.wakeLock = false;
      return false;
    },
    playCompletionChime,
    stop() {
      status.running = false;
      releaseWebLock?.();
      releaseWebLock = null;
      if (oscillator) {
        try {
          oscillator.stop();
          oscillator.disconnect();
        } catch {
          // ignore
        }
        oscillator = null;
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
        audioCtx = null;
      }
      status.silentAudio = false;
      if (worker) {
        worker.terminate();
        worker = null;
      }
      if (workerUrl) {
        URL.revokeObjectURL(workerUrl);
        workerUrl = null;
      }
      status.workerHeartbeat = false;
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      if (wakeSentinel) {
        void wakeSentinel.release().catch(() => undefined);
        wakeSentinel = null;
      }
      status.wakeLock = false;
      if (gestureArmed && typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', onUserGesture, true);
        window.removeEventListener('keydown', onUserGesture, true);
        gestureArmed = false;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
  };
}

export interface EnhancerState {
  chimeOnDone: boolean;
  domLagOptimizer: boolean;
  maxVisibleTurns: number;
}

const ENHANCER_STORAGE_KEY = 'asb_enhancer_prefs_v1';

function loadEnhancerPrefs(): EnhancerState {
  const defaults: EnhancerState = {
    chimeOnDone: false,
    domLagOptimizer: false,
    maxVisibleTurns: 24,
  };
  try {
    const raw = globalThis.localStorage?.getItem(ENHANCER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<EnhancerState>;
    return {
      chimeOnDone: Boolean(parsed.chimeOnDone),
      domLagOptimizer: Boolean(parsed.domLagOptimizer),
      maxVisibleTurns:
        typeof parsed.maxVisibleTurns === 'number' && parsed.maxVisibleTurns >= 4
          ? Math.floor(parsed.maxVisibleTurns)
          : 24,
    };
  } catch {
    return defaults;
  }
}

function saveEnhancerPrefs(prefs: EnhancerState): void {
  try {
    globalThis.localStorage?.setItem(ENHANCER_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Extracts visible conversation turns from Google AI Studio's DOM into Markdown.
 */
export function exportAIStudioConversationMarkdown(doc: Document = document): string {
  const turns = Array.from(doc.querySelectorAll('ms-chat-turn'));
  const blocks: string[] = [`# Google AI Studio Export (${new Date().toISOString()})`];
  for (const turn of turns) {
    const roleAttr =
      turn.querySelector('[data-turn-role]')?.getAttribute('data-turn-role') ||
      (turn.textContent?.trim().startsWith('User') ? 'User' : 'Model');
    const text = (turn as HTMLElement).innerText?.trim() || turn.textContent?.trim() || '';
    if (!text) continue;
    blocks.push(`\n## ${roleAttr}\n\n${text}`);
  }
  return blocks.join('\n');
}

/**
 * Installs a minimal collapsible dark-theme status pill on aistudio.google.com
 * exposing Keep-Alive status, WAA proof cache state, completion chime, DOM lag optimizer,
 * and one-click Markdown export.
 */
export function installAIStudioEnhancer(options: {
  keepAlive: KeepAliveController;
  getWaaProof: () => string | null;
}): { notifyRequestDone: () => void; destroy: () => void } {
  const prefs = loadEnhancerPrefs();
  let lagTimer: ReturnType<typeof setInterval> | null = null;
  let statusTimer: ReturnType<typeof setInterval> | null = null;
  let rootEl: HTMLDivElement | null = null;

  const applyDomLagOptimizer = () => {
    if (typeof document === 'undefined') return;
    const turns = Array.from(document.querySelectorAll<HTMLElement>('ms-chat-turn'));
    if (!prefs.domLagOptimizer) {
      for (const el of turns) {
        if (el.dataset.asbHidden === '1') {
          el.style.display = '';
          delete el.dataset.asbHidden;
        }
      }
      return;
    }
    const cutoff = Math.max(0, turns.length - prefs.maxVisibleTurns);
    turns.forEach((el, idx) => {
      if (idx < cutoff) {
        el.style.display = 'none';
        el.dataset.asbHidden = '1';
      } else if (el.dataset.asbHidden === '1') {
        el.style.display = '';
        delete el.dataset.asbHidden;
      }
    });
  };

  if (typeof document !== 'undefined' && document.body) {
    const existing = document.getElementById('asb-floating-pill');
    if (existing) existing.remove();

    rootEl = document.createElement('div');
    rootEl.id = 'asb-floating-pill';
    Object.assign(rootEl.style, {
      position: 'fixed',
      right: '14px',
      bottom: '14px',
      zIndex: '2147483640',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '12px',
      color: '#e5e7eb',
    });

    let expanded = false;
    const render = () => {
      if (!rootEl) return;
      const st = options.keepAlive.getStatus();
      const hasProof = Boolean(options.getWaaProof());
      const dotColor = st.running ? (hasProof ? '#22c55e' : '#38bdf8') : '#ef4444';

      if (!expanded) {
        rootEl.innerHTML = `<button type="button" data-asb="toggle" title="AIStudioBridge Keep-Alive & Tools" style="display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;border:1px solid #334155;background:#0f172a;color:#e5e7eb;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45)"><span style="width:8px;height:8px;border-radius:50%;background:${dotColor};display:inline-block"></span><span>ASB</span></button>`;
        return;
      }

      rootEl.innerHTML = `
        <div style="width:244px;border-radius:12px;border:1px solid #334155;background:#0f172a;color:#e5e7eb;padding:10px;box-shadow:0 10px 28px rgba(0,0,0,.6)">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <strong style="font-size:12px;color:#f8fafc">AIStudioBridge</strong>
            <button type="button" data-asb="toggle" style="border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:14px">×</button>
          </div>
          <div style="font-size:11px;color:#94a3b8;line-height:1.5;margin-bottom:8px">
            <div>保活: ${st.webLock ? 'Lock✓' : 'Lock-'} · ${st.silentAudio ? 'Audio✓' : 'Audio待点击'} · ${st.workerHeartbeat ? 'Worker✓' : 'Timer✓'}</div>
            <div>WAA Proof: ${hasProof ? '<span style="color:#22c55e">已缓存</span>' : '<span style="color:#fbbf24">待捕获(页内发一次消息即捕获)</span>'}</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-asb="chime" ${prefs.chimeOnDone ? 'checked' : ''}/> 完成提示音</label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-asb="lag" ${prefs.domLagOptimizer ? 'checked' : ''}/> 长对话 DOM 折叠 (保留近 ${prefs.maxVisibleTurns} 轮)</label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-asb="wakelock" ${st.wakeLock ? 'checked' : ''}/> 屏幕常亮 WakeLock</label>
            <button type="button" data-asb="export" style="margin-top:2px;padding:5px 8px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#f8fafc;cursor:pointer">导出当前对话 (.md)</button>
          </div>
        </div>
      `;
    };

    rootEl.addEventListener('click', (ev) => {
      const target = (ev.target as HTMLElement)?.closest<HTMLElement>('[data-asb]');
      if (!target) return;
      const act = target.dataset.asb;
      if (act === 'toggle') {
        expanded = !expanded;
        render();
      } else if (act === 'export') {
        const md = exportAIStudioConversationMarkdown(document);
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `aistudio-chat-${Date.now()}.md`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });

    rootEl.addEventListener('change', (ev) => {
      const input = ev.target as HTMLInputElement;
      const act = input?.dataset?.asb;
      if (act === 'chime') {
        prefs.chimeOnDone = input.checked;
        saveEnhancerPrefs(prefs);
      } else if (act === 'lag') {
        prefs.domLagOptimizer = input.checked;
        saveEnhancerPrefs(prefs);
        applyDomLagOptimizer();
      } else if (act === 'wakelock') {
        void options.keepAlive.setWakeLock(input.checked).then(() => render());
      }
    });

    document.body.appendChild(rootEl);
    render();
    statusTimer = setInterval(render, 5000);
    lagTimer = setInterval(() => {
      if (prefs.domLagOptimizer) applyDomLagOptimizer();
    }, 3000);
  }

  return {
    notifyRequestDone() {
      if (prefs.chimeOnDone) {
        options.keepAlive.playCompletionChime();
      }
    },
    destroy() {
      if (lagTimer) clearInterval(lagTimer);
      if (statusTimer) clearInterval(statusTimer);
      rootEl?.remove();
    },
  };
}
