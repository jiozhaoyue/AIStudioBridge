import { MV3BridgeHub } from "../bus-mv3.js";

declare const __ASB_VERSION__: string | undefined;
const ASB_VERSION = typeof __ASB_VERSION__ !== "undefined" ? __ASB_VERSION__ : "dev";
const AISTUDIO_URL = "https://aistudio.google.com/";
const KEEPALIVE_ALARM = "aistudio-bridge-sw-keepalive";

const hub = new MV3BridgeHub();
hub.attachRuntime(chrome.runtime);

async function openOrFocusAIStudio(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: "https://aistudio.google.com/*" });
    if (tabs.length > 0 && tabs[0].id !== undefined) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId !== undefined) {
        await chrome.windows?.update?.(tabs[0].windowId, { focused: true }).catch?.(() => undefined);
      }
      return;
    }
  } catch {
    // fallback
  }
  await chrome.tabs.create({ url: AISTUDIO_URL });
}

chrome.action?.onClicked?.addListener(() => {
  void openOrFocusAIStudio();
});

chrome.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "asb:get-status") {
    const st = hub.getStatus();
    chrome.tabs
      .query({ url: "https://aistudio.google.com/*" })
      .then((tabs) => {
        sendResponse({
          ok: true,
          version: ASB_VERSION,
          hostCount: st.hostCount,
          activeRequests: st.activeRequests,
          aiStudioTabOpen: tabs.length > 0,
        });
      })
      .catch(() => {
        sendResponse({
          ok: true,
          version: ASB_VERSION,
          hostCount: st.hostCount,
          activeRequests: st.activeRequests,
          aiStudioTabOpen: false,
        });
      });
    return true;
  }
  if (msg?.type === "asb:open-aistudio") {
    void openOrFocusAIStudio();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

if (chrome.alarms) {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === KEEPALIVE_ALARM) {
      chrome.storage?.session?.set?.({ lastKeepAliveAt: Date.now() }).catch?.(() => undefined);
    }
  });
}
