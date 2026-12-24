import { MV3BridgeHub } from '../bus-mv3.js';

const PURELUKER_URL = 'https://jiozhaoyue.github.io/PureLuker/';

const hub = new MV3BridgeHub();
hub.attachRuntime(chrome.runtime);

chrome.action?.onClicked.addListener(() => {
  chrome.tabs.create({ url: PURELUKER_URL });
});
