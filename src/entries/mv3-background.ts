import { MV3BridgeHub } from '../bus-mv3.js';

const PURELUKER_URL = 'https://jiozhaoyue.github.io/PureLuker/';
const KEEPALIVE_ALARM = 'aistudio-bridge-sw-keepalive';

const hub = new MV3BridgeHub();
hub.attachRuntime(chrome.runtime);

chrome.action?.onClicked.addListener(() => {
  chrome.tabs.create({ url: PURELUKER_URL });
});

// Keep MV3 Service Worker alive via periodic alarm so connected ports don't stall
if (chrome.alarms) {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === KEEPALIVE_ALARM) {
      // Touching chrome.storage keeps the service worker clock active
      chrome.storage?.session?.set?.({ lastKeepAliveAt: Date.now() }).catch?.(() => undefined);
    }
  });
}
