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
      badge.classList.add("ready");
      badge.textContent = count === 1 ? "1 model ready" : `${count} models ready`;
    } else if (/meshy\.ai/i.test(tab.url || "")) {
      dot.classList.add("ready");
      badge.textContent = "On meshy.ai";
    } else {
      badge.textContent = "Open meshy.ai";
    }
  } catch {
    badge.textContent = "Ready";
  }
}

function renderUpdateState(state) {
  const current = state?.currentVersion || chrome.runtime.getManifest().version;
  versionLabel.textContent = `v${current}`;

  if (state?.updateAvailable && state.latestVersion) {
    updateBanner.hidden = false;
    updateTitle.textContent = `Aggiornamento v${state.latestVersion}`;
    updateSubtitle.textContent = `Versione attuale: v${current}`;
    updateNowBtn.disabled = false;
    updateNowBtn.textContent = "Aggiorna";
  } else {
    updateBanner.hidden = true;
  }
}

async function initUpdateUI() {
  const current = chrome.runtime.getManifest().version;
  versionLabel.textContent = `v${current}`;

  const res = await chrome.runtime.sendMessage({ type: "get-update-state" }).catch(() => null);
  if (res?.state) renderUpdateState(res.state);

  checkUpdateBtn.addEventListener("click", async () => {
    checkUpdateBtn.disabled = true;
    const prevText = checkUpdateBtn.textContent;
    checkUpdateBtn.textContent = "Controllo...";
    try {
      const checkRes = await chrome.runtime.sendMessage({ type: "check-for-updates" });
      if (checkRes?.state) {
        renderUpdateState(checkRes.state);
        if (checkRes.state.updateAvailable) {
          checkUpdateBtn.textContent = `v${checkRes.state.latestVersion} trovata`;
        } else if (checkRes.state.error) {
          checkUpdateBtn.textContent = "Errore controllo";
        } else {
          checkUpdateBtn.textContent = "Già aggiornata";
        }
      } else {
        checkUpdateBtn.textContent = prevText;
      }
    } catch {
      checkUpdateBtn.textContent = "Errore controllo";
    } finally {
      setTimeout(() => {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = prevText;
      }, 2000);
    }
  });

  updateNowBtn.addEventListener("click", async () => {
    updateNowBtn.disabled = true;
    updateNowBtn.textContent = "Aggiorno...";
    updateSubtitle.textContent = "Scarico e applico l'aggiornamento...";
    try {
      const result = await chrome.runtime.sendMessage({ type: "perform-auto-update" });
      if (result?.ok) {
        updateTitle.textContent = "Aggiornata!";
        updateSubtitle.textContent = "Ricarico l'estensione...";
        updateNowBtn.textContent = "OK";
      } else {
        updateTitle.textContent = "Download avviato";
        updateSubtitle.textContent = result?.error || "Installa native-updater/install.sh per l'auto-aggiornamento completo.";
        updateNowBtn.textContent = "Riprova";
        updateNowBtn.disabled = false;
      }
    } catch (err) {
      updateSubtitle.textContent = `Errore: ${err.message}`;
      updateNowBtn.textContent = "Riprova";
      updateNowBtn.disabled = false;
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  updateStatus();
  initUpdateUI();
});
