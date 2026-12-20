const dot = document.getElementById("status-dot");
const badge = document.getElementById("model-count");
const variantsSection = document.getElementById("variants-section");
const variantList = document.getElementById("variant-list");
const formatSelect = document.getElementById("format-select");
const popupStatus = document.getElementById("popup-status");
const updateBanner = document.getElementById("update-banner");
const updateTitle = document.getElementById("update-title");
const updateSubtitle = document.getElementById("update-subtitle");
const updateNowBtn = document.getElementById("update-now-btn");
const versionLabel = document.getElementById("version-label");
const checkUpdateBtn = document.getElementById("check-update-btn");
const updateCheckNote = document.getElementById("update-check-note");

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

function shortName(url) {
  try {
    const seg = new URL(url).pathname.split("/").pop() || "model.meshy";
    return decodeURIComponent(seg).replace(/\.meshy$/i, "") || "model";
  } catch {
    return "model";
  }
}

function setStatus(text, isError = false) {
  if (!text) {
    popupStatus.hidden = true;
    return;
  }
  popupStatus.hidden = false;
  popupStatus.textContent = text;
  popupStatus.classList.toggle("error", isError);
}

function renderVariants(items) {
  variantList.innerHTML = "";
  if (!items.length) {
    variantsSection.hidden = true;
    return;
  }

  variantsSection.hidden = false;
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "variant-item";

    const meta = document.createElement("div");
    meta.className = "variant-meta";

    const tag = document.createElement("span");
    const kind = item.kind || "model";
    tag.className = `kind-tag ${kind}`;
    tag.textContent = kind;

    const name = document.createElement("span");
    name.className = "variant-name";
    name.title = item.url;
    name.textContent = shortName(item.url);

    meta.append(tag, name);

    const btn = document.createElement("button");
    btn.className = "variant-dl";
    btn.type = "button";
    btn.textContent = "Download";
    btn.addEventListener("click", async () => {
      const format = formatSelect.value || "glb";
      btn.disabled = true;
      setStatus(`Converting to ${format.toUpperCase()}...`);
      try {
        const res = await chrome.runtime.sendMessage({
          type: "download-meshy-format",
          url: item.url,
          format,
        });
        if (!res?.ok) throw new Error(res?.error || "Download failed.");
        const extras = [];
        if (res.hasTextures) extras.push("textures");
        if (res.hasRig) extras.push("rig");
        const ext = res.filename?.split(".").pop()?.toUpperCase() || format.toUpperCase();
        setStatus(`✓ ${ext} downloaded${extras.length ? ` (${extras.join(" + ")})` : ""}!`);
      } catch (err) {
        setStatus(`Error: ${err.message}`, true);
      } finally {
        btn.disabled = false;
      }
    });

    row.append(meta, btn);
    variantList.append(row);
  }
}

async function updateStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;

    const response = await chrome.runtime
      .sendMessage({ type: "get-meshy-requests", tabId: tab.id })
      .catch(() => null);
    const items = Array.isArray(response?.items)
      ? response.items
      : (response?.links || []).map((url) => ({ url, kind: "model" }));
    const count = items.length;

    renderVariants(items);

    if (count > 0) {
      dot.classList.add("ready");
      badge.hidden = false;
      badge.classList.add("ready");
      badge.textContent = count === 1 ? "1 ready" : `${count} ready`;
    } else if (/meshy\.ai/i.test(tab.url || "")) {
      dot.classList.add("ready");
      badge.hidden = true;
    } else {
      dot.classList.remove("ready");
      badge.hidden = true;
    }
  } catch {
    badge.hidden = true;
  }
}

function renderUpdateState(state) {
  const current = chrome.runtime.getManifest().version;
  versionLabel.textContent = `v${current}`;

  const hasNewer = Boolean(state?.latestVersion && compareVersions(state.latestVersion, current) > 0);
  if (hasNewer) {
    updateBanner.hidden = false;
    updateTitle.textContent = `Update available: v${state.latestVersion}`;
    updateSubtitle.textContent = `Current version: v${current}`;
    updateNowBtn.disabled = false;
    updateNowBtn.textContent = "Update";
    if (updateCheckNote) updateCheckNote.textContent = `v${state.latestVersion} available`;
  } else {
    updateBanner.hidden = true;
    if (updateCheckNote) updateCheckNote.textContent = "Up to date";
  }
}

async function initUpdateUI() {
  const current = chrome.runtime.getManifest().version;
  versionLabel.textContent = `v${current}`;

  const res = await chrome.runtime.sendMessage({ type: "get-update-state" }).catch(() => null);
  renderUpdateState(res?.state || null);

  checkUpdateBtn.addEventListener("click", async () => {
    checkUpdateBtn.disabled = true;
    const prevText = checkUpdateBtn.textContent;
    checkUpdateBtn.textContent = "Checking...";
    try {
      const checkRes = await chrome.runtime.sendMessage({ type: "check-for-updates" });
      if (checkRes?.state) {
        renderUpdateState(checkRes.state);
        const hasNewer = Boolean(
          checkRes.state.latestVersion && compareVersions(checkRes.state.latestVersion, current) > 0
        );
        if (hasNewer) {
          checkUpdateBtn.textContent = `v${checkRes.state.latestVersion} found`;
        } else if (checkRes.state.error) {
          checkUpdateBtn.textContent = "Check failed";
        } else {
          checkUpdateBtn.textContent = "Up to date";
        }
      } else {
        checkUpdateBtn.textContent = prevText;
      }
    } catch {
      checkUpdateBtn.textContent = "Check failed";
    } finally {
      setTimeout(() => {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = prevText;
      }, 2000);
    }
  });

  updateNowBtn.addEventListener("click", async () => {
    updateNowBtn.disabled = true;
    updateNowBtn.textContent = "Updating...";
    updateSubtitle.textContent = "Downloading and applying update...";
    try {
      const result = await chrome.runtime.sendMessage({ type: "perform-auto-update" });
      if (result?.ok) {
        updateTitle.textContent = "Updated!";
        updateSubtitle.textContent = "Reloading extension...";
        updateNowBtn.textContent = "OK";
      } else {
        updateTitle.textContent = "Download started";
        updateSubtitle.textContent = result?.error || "Run native-updater/install.sh once for one-click auto-updates.";
        updateNowBtn.textContent = "Retry";
        updateNowBtn.disabled = false;
      }
    } catch (err) {
      updateSubtitle.textContent = `Error: ${err.message}`;
      updateNowBtn.textContent = "Retry";
      updateNowBtn.disabled = false;
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  updateStatus();
  initUpdateUI();
});
