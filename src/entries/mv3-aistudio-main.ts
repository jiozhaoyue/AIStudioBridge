/**
 * MAIN-world observer & WAA proof helper on aistudio.google.com.
 * 1) Passively captures MakerSuite dynamic headers (x-goog-api-key, x-aistudio-visit-id,
 *    x-goog-ext-519733851-bin, x-aistudio-g1-tier) and WAA proofs from AI Studio network traffic.
 * 2) On demand (__asbAcquireWaaProof), triggers AI Studio own BotGuard VM via the prompt box +
 *    Run button to mint a fresh binding-matched WAA proof, aborts the dummy UI probe before it
 *    reaches Google, clears the prompt box, and returns the fresh proof.
 */
const MAKERSUITE_HOST = "alkalimakersuite-pa.clients6.google.com";
const CAPTURE_MARKER = "__asbMainCapture";

interface CapturedState {
  apiKey: string | null;
  visitId: string | null;
  extBin: string | null;
  g1Tier: string | null;
  waaProof: string | null;
}

const state: CapturedState = {
  apiKey: null,
  visitId: null,
  extBin: null,
  g1Tier: null,
  waaProof: null,
};

let pendingProbe: { resolve: (proof: string | null) => void; timer: number } | null = null;

function postState(): void {
  try {
    window.postMessage({ [CAPTURE_MARKER]: true, ...state }, window.location.origin);
  } catch {
    // ignore
  }
}

function updateState(partial: Partial<CapturedState>): void {
  let changed = false;
  if (partial.apiKey && /^AIza[0-9A-Za-z_-]{30,}$/.test(partial.apiKey) && partial.apiKey !== state.apiKey) {
    state.apiKey = partial.apiKey;
    changed = true;
  }
  if (partial.visitId && partial.visitId !== state.visitId) {
    state.visitId = partial.visitId;
    changed = true;
  }
  if (partial.extBin && partial.extBin !== state.extBin) {
    state.extBin = partial.extBin;
    changed = true;
  }
  if (partial.g1Tier && partial.g1Tier !== state.g1Tier) {
    state.g1Tier = partial.g1Tier;
    changed = true;
  }
  if (partial.waaProof && partial.waaProof.length > 20 && partial.waaProof !== state.waaProof) {
    state.waaProof = partial.waaProof;
    changed = true;
  }
  if (changed) postState();
}

function readHeaderValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(name) || headers.get(target);
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      if (String(k).toLowerCase() === target) return String(v);
    }
    return null;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v != null) return String(v);
  }
  return null;
}

function inspectBodyForWaa(body: unknown): string | null {
  if (typeof body !== "string" || !body.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed) && typeof parsed[4] === "string" && parsed[4].length > 20) {
      return parsed[4];
    }
  } catch {
    // ignore
  }
  return null;
}

function resolvePendingProbeIfAny(proof: string | null): boolean {
  if (!proof || !pendingProbe) return false;
  const p = pendingProbe;
  pendingProbe = null;
  clearTimeout(p.timer);
  p.resolve(proof);
  return true;
}

function setNativeInputValue(el: HTMLElement, text: string): void {
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement?.prototype
        : window.HTMLInputElement?.prototype;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : undefined;
    if (setter) setter.call(el, text);
    else (el as HTMLTextAreaElement).value = text;
  } else {
    el.textContent = text;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function findPromptInput(): HTMLElement | null {
  const selectors = [
    "ms-autosize-textarea textarea",
    "textarea[aria-label*=\"prompt\" i]",
    "textarea[placeholder*=\"prompt\" i]",
    "ms-prompt-box textarea",
    "textarea",
    "[contenteditable=\"true\"][role=\"textbox\"]",
  ];
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) return el;
  }
  return null;
}

function findRunButton(): HTMLElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
  for (const b of buttons) {
    const aria = (b.getAttribute("aria-label") || "").toLowerCase();
    const txt = (b.textContent || "").trim();
    if (aria.includes("settings") || aria.includes("toggle")) continue;
    if (aria === "run" || aria.startsWith("run ") || /^run\b/i.test(txt)) {
      return b;
    }
  }
  return null;
}

async function acquireFreshWaaProof(bindingText: string, timeoutMs = 10000): Promise<string | null> {
  // Dismiss G1 welcome dialog if blocking
  const welcomeBtn = document.querySelector<HTMLElement>("ms-g1-welcome-dialog button");
  if (welcomeBtn) {
    try { welcomeBtn.click(); } catch { /* ignore */ }
  }

  const inputEl = findPromptInput();
  if (!inputEl) return null;

  const probePromise = new Promise<string | null>((resolve) => {
    const timer = window.setTimeout(() => {
      if (pendingProbe?.resolve === resolve) pendingProbe = null;
      resolve(null);
    }, timeoutMs);
    pendingProbe = { resolve, timer };
  });

  const text = (bindingText || "hi").trim() || "hi";
  setNativeInputValue(inputEl, text);
  await new Promise((r) => setTimeout(r, 60));

  const runBtn = findRunButton();
  if (runBtn) {
    runBtn.click();
  } else {
    inputEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true }),
    );
  }

  const proof = await probePromise;
  try {
    setNativeInputValue(inputEl, "");
  } catch {
    // ignore
  }
  return proof;
}

const g = globalThis as Record<string, unknown>;
if (!g.__ASB_MAIN_CAPTURE_INSTALLED__) {
  g.__ASB_MAIN_CAPTURE_INSTALLED__ = true;

  // 1. Wrap fetch
  const origFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    try {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : "";
      if (url.includes(MAKERSUITE_HOST)) {
        const readH = (n: string) =>
          readHeaderValue(init?.headers, n) || (input instanceof Request ? input.headers.get(n) : null);
        const waa = inspectBodyForWaa(init?.body);
        updateState({
          apiKey: readH("x-goog-api-key"),
          visitId: readH("x-aistudio-visit-id"),
          extBin: readH("x-goog-ext-519733851-bin"),
          g1Tier: readH("x-aistudio-g1-tier"),
          waaProof: waa,
        });
        if (url.includes("GenerateContent") && resolvePendingProbeIfAny(waa)) {
          throw new DOMException("AIStudioBridge captured WAA proof", "AbortError");
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
    }
    return origFetch(input, init);
  }) as typeof window.fetch;

  // 2. Wrap XMLHttpRequest
  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const origOpen = XHR.prototype.open;
    const origSetHeader = XHR.prototype.setRequestHeader;
    const origSend = XHR.prototype.send;
    const xhrMeta = new WeakMap<XMLHttpRequest, { url: string; headers: Record<string, string> }>();

    XHR.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ): void {
      try {
        xhrMeta.set(this, { url: String(url), headers: {} });
      } catch {
        // ignore
      }
      return origOpen.apply(this, arguments as unknown as Parameters<typeof origOpen>);
    };

    XHR.prototype.setRequestHeader = function (name: string, value: string): void {
      try {
        const meta = xhrMeta.get(this);
        if (meta && meta.url.includes(MAKERSUITE_HOST)) {
          const lower = name.toLowerCase();
          meta.headers[lower] = value;
          if (lower === "x-goog-api-key") updateState({ apiKey: value });
          else if (lower === "x-aistudio-visit-id") updateState({ visitId: value });
          else if (lower === "x-goog-ext-519733851-bin") updateState({ extBin: value });
          else if (lower === "x-aistudio-g1-tier") updateState({ g1Tier: value });
        }
      } catch {
        // ignore
      }
      return origSetHeader.call(this, name, value);
    };

    XHR.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null): void {
      try {
        const meta = xhrMeta.get(this);
        if (meta && meta.url.includes(MAKERSUITE_HOST)) {
          const waa = inspectBodyForWaa(body);
          updateState({
            apiKey: meta.headers["x-goog-api-key"] || null,
            visitId: meta.headers["x-aistudio-visit-id"] || null,
            extBin: meta.headers["x-goog-ext-519733851-bin"] || null,
            g1Tier: meta.headers["x-aistudio-g1-tier"] || null,
            waaProof: waa,
          });
          if (meta.url.includes("GenerateContent") && resolvePendingProbeIfAny(waa)) {
            try {
              this.dispatchEvent?.(new Event("abort"));
            } catch {
              // ignore
            }
            return;
          }
        }
      } catch {
        // ignore
      }
      return origSend.call(this, body);
    };
  }

  window.addEventListener("message", async (ev: MessageEvent) => {
    if (ev.source !== window || ev.origin !== window.location.origin) return;
    const d = ev.data as Record<string, unknown> | null;
    if (!d) return;
    if (d.__asbMainPing) {
      if (state.apiKey || state.waaProof || state.visitId) postState();
      return;
    }
    if (d.__asbAcquireWaaProof && typeof d.reqId === "string") {
      const waaProof = await acquireFreshWaaProof(
        typeof d.bindingText === "string" ? d.bindingText : "hi",
        typeof d.timeoutMs === "number" ? d.timeoutMs : 10000,
      );
      window.postMessage(
        { __asbWaaProofResult: true, reqId: d.reqId, waaProof },
        window.location.origin,
      );
    }
  });
}
