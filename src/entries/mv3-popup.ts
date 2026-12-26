import { DEFAULT_BRIDGE_BASE_URL } from "../protocol.js";

declare const __ASB_VERSION__: string | undefined;
const ASB_VERSION = typeof __ASB_VERSION__ !== "undefined" ? __ASB_VERSION__ : "dev";

interface StatusReply {
  ok: boolean;
  version?: string;
  hostCount?: number;
  activeRequests?: number;
  aiStudioTabOpen?: boolean;
}

const dot = document.getElementById("statusDot");
const verBadge = document.getElementById("verBadge");
const hostState = document.getElementById("hostState");
const reqCount = document.getElementById("reqCount");
const statusText = document.getElementById("statusText");
const endpointCode = document.getElementById("endpointCode");
const copyBtn = document.getElementById("copyBtn");
const openBtn = document.getElementById("openBtn");
const refreshBtn = document.getElementById("refreshBtn");

if (verBadge) verBadge.textContent = `v`;
if (endpointCode) endpointCode.textContent = DEFAULT_BRIDGE_BASE_URL;

function applyStatus(reply: StatusReply | null) {
  const hostCount = reply?.hostCount ?? 0;
  const activeRequests = reply?.activeRequests ?? 0;
  if (reqCount) reqCount.textContent = String(activeRequests);

  if (hostCount > 0) {
    dot?.classList.remove("err");
    dot?.classList.add("ok");
    if (hostState) hostState.textContent = `已连接 ()`;
    if (statusText) statusText.textContent = "跨标签页中继就绪，客户端可直接发起请求。";
  } else if (reply?.aiStudioTabOpen) {
    dot?.classList.remove("ok", "err");
    if (hostState) hostState.textContent = "等待就绪";
    if (statusText) statusText.textContent = "检测到 AI Studio 标签页，等待内容脚本握手。";
  } else {
    dot?.classList.remove("ok");
    dot?.classList.add("err");
    if (hostState) hostState.textContent = "未连接";
    if (statusText) statusText.textContent = "请先打开并登录 aistudio.google.com 标签页。";
  }
}

async function refreshStatus() {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    applyStatus({ ok: true, hostCount: 0, activeRequests: 0, aiStudioTabOpen: false });
    return;
  }
  try {
    const reply = (await chrome.runtime.sendMessage({ type: "asb:get-status" })) as StatusReply;
    applyStatus(reply);
  } catch {
    applyStatus(null);
  }
}

copyBtn?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(DEFAULT_BRIDGE_BASE_URL);
    if (copyBtn) copyBtn.textContent = "已复制";
    setTimeout(() => {
      if (copyBtn) copyBtn.textContent = "复制";
    }, 1500);
  } catch {
    if (statusText) statusText.textContent = DEFAULT_BRIDGE_BASE_URL;
  }
});

openBtn?.addEventListener("click", () => {
  if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
    void chrome.runtime.sendMessage({ type: "asb:open-aistudio" });
  } else {
    window.open("https://aistudio.google.com/", "_blank", "noopener");
  }
});

refreshBtn?.addEventListener("click", () => {
  void refreshStatus();
});

void refreshStatus();
