const tabMeshyRequests = new Map();
let creatingOffscreen;

const UPDATE_MANIFEST_URL = "https://raw.githubusercontent.com/Lotverp/meshy-ai-to-stl/main/chrome-extension/manifest.json";
const UPDATE_ZIP_URL = "https://github.com/Lotverp/meshy-ai-to-stl/archive/refs/heads/main.zip";
const UPDATE_REPO_URL = "https://github.com/Lotverp/meshy-ai-to-stl/releases";
const NATIVE_UPDATER_HOST = "com.meshy_to_stl.updater";
const UPDATE_ALARM_NAME = "meshy-to-stl-update-check";
const UPDATE_STORAGE_KEY = "updateState";
const UPDATE_NOTIFICATION_ID = "meshy-to-stl-update-available";

function compareVersions(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

async function getStoredUpdateState() {
  const currentVersion = chrome.runtime.getManifest().version;
  const res = await chrome.storage.local.get(UPDATE_STORAGE_KEY);
  const stored = res?.[UPDATE_STORAGE_KEY] || {
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    checkedAt: null,
    notifiedVersion: null,
  };
  const updateAvailable = Boolean(
    stored.latestVersion && compareVersions(stored.latestVersion, currentVersion) > 0
  );
  if (!updateAvailable && stored.updateAvailable) {
    await setActionUpdateBadge(false);
  }
  return { ...stored, currentVersion, updateAvailable };
}

async function setActionUpdateBadge(available) {
  try {
    if (available) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#c5ff41" });
      await chrome.action.setBadgeTextColor?.({ color: "#11130d" });
    } else {
      await chrome.action.setBadgeText({ text: "" });
    }
  } catch {
    // Ignore badge API issues on older Chromium builds.
  }
}

async function checkForUpdates({ notify = true } = {}) {
  const currentVersion = chrome.runtime.getManifest().version;
  const previous = await getStoredUpdateState();
  try {
    const res = await fetch(`${UPDATE_MANIFEST_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remoteManifest = await res.json();
    const latestVersion = String(remoteManifest?.version || "").trim();
    const updateAvailable = Boolean(latestVersion && compareVersions(latestVersion, currentVersion) > 0);

    const state = {
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      updateAvailable,
      checkedAt: Date.now(),
      notifiedVersion: previous.notifiedVersion || null,
      error: null,
    };

    await setActionUpdateBadge(updateAvailable);

    if (updateAvailable && notify && state.notifiedVersion !== latestVersion) {
      state.notifiedVersion = latestVersion;
      chrome.notifications.create(UPDATE_NOTIFICATION_ID, {
        type: "basic",
        iconUrl: "assets/icon-128.png",
        title: "Meshy To STL — Update available",
        message: `New version v${latestVersion} is available (current: v${currentVersion}).`,
        buttons: [{ title: "Update now" }],
        priority: 2,
      });
    }

    await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: state });
    return state;
  } catch (error) {
    const state = {
      ...previous,
      currentVersion,
      checkedAt: Date.now(),
      error: error.message || "Update check failed",
    };
    await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: state });
    return state;
  }
}

function runNativeUpdate() {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_UPDATER_HOST, { action: "update" }, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "Auto-update failed"));
        return;
      }
      resolve(response);
    });
  });
}

async function performAutoUpdate() {
  try {
    const result = await runNativeUpdate();
    await setActionUpdateBadge(false);
    await chrome.storage.local.set({
      [UPDATE_STORAGE_KEY]: {
        currentVersion: chrome.runtime.getManifest().version,
        latestVersion: null,
        updateAvailable: false,
        checkedAt: Date.now(),
        notifiedVersion: null,
        error: null,
      },
    });
    // Give the popup/caller a moment to display success before reloading the extension.
    setTimeout(() => chrome.runtime.reload(), 450);
    return { ok: true, mode: "native", output: result.output || "Updated" };
  } catch {
    // Fallback when the native updater host is not installed yet.
    await new Promise((resolve, reject) => {
      chrome.downloads.download(
        { url: UPDATE_ZIP_URL, filename: "meshy-ai-to-stl-latest.zip", conflictAction: "uniquify", saveAs: false },
        (id) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(id);
        }
      );
    }).catch(() => {});
    return {
      ok: false,
      mode: "fallback",
      needsNativeHost: true,
      releasesUrl: UPDATE_REPO_URL,
      error: "To enable one-click auto-updates, run native-updater/install.sh once. The latest ZIP archive has been downloaded as a fallback.",
    };
  }
}

function scheduleUpdateChecks() {
  chrome.alarms.create(UPDATE_ALARM_NAME, { delayInMinutes: 1, periodInMinutes: 360 });
}

chrome.runtime.onInstalled.addListener(() => {
  scheduleUpdateChecks();
  checkForUpdates({ notify: false });
});

chrome.runtime.onStartup.addListener(() => {
  scheduleUpdateChecks();
  checkForUpdates({ notify: true });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM_NAME) {
    checkForUpdates({ notify: true });
  }
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (notificationId === UPDATE_NOTIFICATION_ID && buttonIndex === 0) {
    chrome.notifications.clear(notificationId);
    performAutoUpdate();
  }
});

function isMeshyUrl(url) {
  if (!url || typeof url !== "string") return false;
  const clean = url.split("#")[0];
  if (/\.meshy(?:$|[?&])/i.test(clean) || clean.includes("misc/cdn-models")) return true;
  // Direct resolved GLB assets served by Meshy CDN (e.g. Agent / Relief models)
  return /^https:\/\/assets\.meshy\.ai\/.+\.glb(?:$|[?&])/i.test(clean);
}

function isDirectGlbUrl(url) {
  return /\.glb(?:$|[?&])/i.test(String(url || "").split("#")[0]);
}

function modelDedupKey(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/misc\/cdn-models/, "");
    return path.replace(/\.(meshy|glb)$/i, "");
  } catch {
    return url;
  }
}

function inferModelKind(url) {
  const lower = String(url || "").toLowerCase();
  if (/[/_\-.]relief(?:[/_\-.?]|$)/.test(lower)) return "relief";
  if (/(?:rigging|rigged|[/_\-.]rig(?:[/_\-.?]|$)|skeleton|auto[_-]?rig)/.test(lower)) return "rig";
  if (/(?:retextur|textured|[/_\-.]tex(?:[/_\-.?]|$)|texture)/.test(lower)) return "retexture";
  if (/(?:animat|motion|[/_\-.](?:walk|run|idle)(?:[/_\-.?]|$))/.test(lower)) return "animate";
  return "model";
}

function remember(tabId, url, { promote = true } = {}) {
  if (tabId < 0 || !isMeshyUrl(url)) return;
  const list = tabMeshyRequests.get(tabId) || [];
  const key = modelDedupKey(url);
  const existingIndex = list.findIndex((entry) => entry.url === url || (entry.key && entry.key === key));
  const now = Date.now();

  if (existingIndex !== -1) {
    const existing = list[existingIndex];
    // Prefer direct resolved .glb over 302 .meshy redirect for the same model
    if (isDirectGlbUrl(url) && !isDirectGlbUrl(existing.url)) {
      existing.url = url;
    } else if (existing.url !== url && isDirectGlbUrl(existing.url)) {
      // Keep the direct .glb URL, just refresh timestamp/recency
    } else {
      existing.url = url;
    }
    existing.kind = inferModelKind(existing.url);
    existing.seenAt = now;
    if (promote && existingIndex > 0) {
      list.splice(existingIndex, 1);
      list.unshift(existing);
    }
    return;
  }

  const entry = { url, key, kind: inferModelKind(url), seenAt: now };
  if (promote) list.unshift(entry);
  else list.push(entry);
  tabMeshyRequests.set(tabId, list.slice(0, 50));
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

  return {
    filename: response.filename,
    hasTextures: Boolean(response.hasTextures),
    hasRig: Boolean(response.hasRig),
  };
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.type === "main_frame") {
      tabMeshyRequests.delete(details.tabId);
      return;
    }
    remember(details.tabId, details.url, { promote: true });
  },
  { urls: ["<all_urls>"] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMeshyRequests.delete(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "offscreen") return;

  if (message?.type === "remember-meshy-url" && sender.tab?.id !== undefined) {
    remember(sender.tab.id, message.url, { promote: false });
    sendResponse({ ok: true });
    return;
  }

  if (message?.type === "get-meshy-requests") {
    const tabId = message.tabId ?? sender.tab?.id;
    const items = tabMeshyRequests.get(tabId) || [];
    sendResponse({ links: items.map((item) => item.url), items });
    return;
  }

  if (message?.type === "download-meshy-format") {
    downloadConverted(message.url, message.format)
      .then((info) => sendResponse({ ok: true, ...info }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "Download failed." }));
    return true;
  }

  if (message?.type === "get-update-state") {
    getStoredUpdateState()
      .then((state) => sendResponse({ ok: true, state }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "check-for-updates") {
    checkForUpdates({ notify: false })
      .then((state) => sendResponse({ ok: true, state }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "perform-auto-update") {
    performAutoUpdate()
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: error.message || "Update failed." }));
    return true;
  }
});
