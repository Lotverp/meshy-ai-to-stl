const tabMeshyRequests = new Map();
let creatingOffscreen;

function isMeshyUrl(url) {
  if (!url || typeof url !== "string") return false;
  const clean = url.split("#")[0];
  return /\.meshy(?:$|[?&])/i.test(clean) || clean.includes("misc/cdn-models");
}

function remember(tabId, url) {
  if (tabId < 0 || !isMeshyUrl(url)) return;
  const urls = tabMeshyRequests.get(tabId) || [];
  if (!urls.includes(url)) urls.unshift(url);
  tabMeshyRequests.set(tabId, urls.slice(0, 50));
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  if ("getContexts" in chrome.runtime) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["IFRAME_SCRIPTING", "BLOBS"],
    justification: "Decode and convert .meshy files locally inside the WebAssembly sandbox.",
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function downloadConverted(url, format) {
  if (!isMeshyUrl(url)) {
    throw new Error("Invalid .meshy URL.");
  }
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "convert-and-prepare-download",
    url,
    format,
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Conversion failed.");
  }

  await new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url: response.objectUrl, filename: response.filename, conflictAction: "uniquify", saveAs: false },
      (downloadId) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(downloadId);
      }
    );
  });
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.type === "main_frame") {
      tabMeshyRequests.delete(details.tabId);
      return;
    }
    remember(details.tabId, details.url);
  },
  { urls: ["<all_urls>"] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMeshyRequests.delete(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "offscreen") return;

  if (message?.type === "remember-meshy-url" && sender.tab?.id !== undefined) {
    remember(sender.tab.id, message.url);
    sendResponse({ ok: true });
    return;
  }

  if (message?.type === "get-meshy-requests") {
    const tabId = message.tabId ?? sender.tab?.id;
    sendResponse({ links: tabMeshyRequests.get(tabId) || [] });
    return;
  }

  if (message?.type === "download-meshy-format") {
    downloadConverted(message.url, message.format)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "Download failed." }));
    return true;
  }
});
