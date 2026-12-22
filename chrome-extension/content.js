const SUPPORTED_FORMATS = new Set(["stl", "3mf", "obj", "glb", "fbx", "usdz", "dxf"]);
const KNOWN_FORMATS = new Set([...SUPPORTED_FORMATS, "blend"]);
const TOAST_ID = "meshy-to-stl-toast-host";
const PICKER_ID = "meshy-to-stl-format-picker";
const FORMAT_REGEX = /^(glb|obj|fbx|stl|3mf|usdz|dxf|blend)$/i;

function isModelAssetUrl(clean) {
  if (/\.meshy(?:$|[?&])/i.test(clean) || clean.includes("misc/cdn-models")) return true;
  return /^https:\/\/assets\.meshy\.ai\/.+\.glb(?:$|[?&])/i.test(clean);
}

function isAgentPage() {
  return /^\/agent(?:\/|$)/i.test(location.pathname);
}

function collectMeshyLinks() {
  const urls = new Set();
  const add = (value) => {
    if (!value || typeof value !== "string") return;
    try {
      const url = new URL(value, location.href);
      const clean = url.href.split("#")[0];
      if (isModelAssetUrl(clean)) {
        urls.add(url.href);
      }
    } catch {
      // Ignore invalid or script-only URLs.
    }
  };

  document.querySelectorAll("a[href]").forEach((el) => add(el.getAttribute("href")));
  document.querySelectorAll("[src]").forEach((el) => add(el.getAttribute("src")));
  document.querySelectorAll("[data-src],[data-url],[data-model-url]").forEach((el) => {
    add(el.getAttribute("data-src"));
    add(el.getAttribute("data-url"));
    add(el.getAttribute("data-model-url"));
  });

  performance.getEntriesByType("resource").forEach((entry) => add(entry.name));

  const html = document.documentElement.innerHTML;
  for (const match of html.matchAll(/https?:\/\/[^"'<>\\\s]+(?:\.meshy|misc\/cdn-models|assets\.meshy\.ai\/[^"'<>\\\s]*\.glb)[^"'<>\\\s]*/gi)) {
    add(match[0]);
  }

  const links = [...urls].slice(0, 50);
  for (const url of links) {
    chrome.runtime.sendMessage({ type: "remember-meshy-url", url }).catch(() => {});
  }
  return links;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "scan-meshy-links") return;
  sendResponse({ links: collectMeshyLinks() });
});

function isMeshySite() {
  return /(^|\.)meshy\.ai$/i.test(location.hostname);
}

async function getAllMeshyItems() {
  const remembered = await chrome.runtime.sendMessage({ type: "get-meshy-requests" }).catch(() => null);
  const items = Array.isArray(remembered?.items) ? [...remembered.items] : [];
  const seen = new Set(items.map((item) => item.url));

  for (const link of remembered?.links || []) {
    if (!seen.has(link)) {
      items.push({ url: link, kind: "model", seenAt: 0 });
      seen.add(link);
    }
  }
  for (const link of collectMeshyLinks()) {
    if (!seen.has(link)) {
      items.push({ url: link, kind: "model", seenAt: 0 });
      seen.add(link);
    }
  }
  return items;
}

function inferPageContextKind(container) {
  const text = `${location.pathname} ${location.search} ${container?.innerText || ""}`.toLowerCase();
  if (/\b(rigging|rigged|auto[- ]?rig|skeleton)\b/.test(text)) return "rig";
  if (/\b(retexture|retextured|retexturing)\b/.test(text)) return "retexture";
  if (/\b(animation|animate|motion)\b/.test(text)) return "animate";
  return null;
}

function pickBestMeshyUrl(items, container) {
  if (!items.length) return null;
  const contextKind = inferPageContextKind(container);
  if (contextKind) {
    const match = items.find((item) => item.kind === contextKind);
    if (match) return match.url;
  }
  return items[0].url;
}

function isDownloadButton(el) {
  if (!el || el.nodeType !== 1) return false;
  const text = (el.innerText || el.textContent || "").trim();
  const aria = (el.getAttribute("aria-label") || "").trim();
  return /^(download|scarica)\b/i.test(text) || /^(download|scarica)\b/i.test(aria);
}

function findDownloadSettingsContainer(button) {
  let node = button.parentElement;
  for (let depth = 0; depth < 8 && node && node !== document.body; depth++, node = node.parentElement) {
    const text = node.innerText || "";
    if (/download settings/i.test(text) || (/\bformat\b/i.test(text) && /\b(origin|resize|height)\b/i.test(text))) {
      return node;
    }
  }
  return null;
}

function readSelectedFormat(container) {
  // 1. Native <select>
  for (const select of container.querySelectorAll("select")) {
    const val = (select.value || "").trim().toLowerCase();
    if (KNOWN_FORMATS.has(val)) return val;
    const selectedText = (select.options?.[select.selectedIndex]?.text || "").trim().toLowerCase();
    if (KNOWN_FORMATS.has(selectedText)) return selectedText;
  }

  // 2. Explicitly selected pill / tab / radio / button inside the modal
  const selectedSelector = [
    "[aria-selected='true']",
    "[aria-pressed='true']",
    "[aria-checked='true']",
    "[data-state='active']",
    "[data-state='checked']",
  ].join(",");
  for (const el of container.querySelectorAll(selectedSelector)) {
    const text = (el.innerText || el.textContent || "").trim().toLowerCase();
    if (FORMAT_REGEX.test(text)) return text;
    const firstToken = text.split(/\s+/)[0];
    if (KNOWN_FORMATS.has(firstToken)) return firstToken;
  }

  // 3. Custom combobox / listbox triggers
  for (const el of container.querySelectorAll("[role='combobox'], [aria-haspopup='listbox']")) {
    const text = (el.innerText || el.textContent || "").trim().toLowerCase();
    if (FORMAT_REGEX.test(text)) return text;
    const firstToken = text.split(/\s+/)[0];
    if (KNOWN_FORMATS.has(firstToken)) return firstToken;
  }

  // 4. Element immediately following a "Format" label
  const labels = container.querySelectorAll("label, div, span, p");
  for (const el of labels) {
    const text = (el.textContent || "").trim();
    if (!/^format$/i.test(text)) continue;
    const next = el.nextElementSibling;
    if (next) {
      const nextText = (next.innerText || next.textContent || "").trim().toLowerCase();
      if (KNOWN_FORMATS.has(nextText)) return nextText;
      const match = nextText.match(/\b(glb|obj|fbx|stl|3mf|usdz|dxf|blend)\b/i);
      if (match) return match[1].toLowerCase();
    }
  }

  // 5. Fallback: explicit single-format button whose text is exactly a format name
  for (const el of container.querySelectorAll("button")) {
    const text = (el.innerText || el.textContent || "").trim().toLowerCase();
    if (FORMAT_REGEX.test(text)) return text;
  }

  return null;
}

let toastTimer = null;

function showStatus(_button, text, isError = false) {
  let host = document.getElementById(TOAST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = TOAST_ID;
    host.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .toast {
          pointer-events: auto;
          max-width: 340px;
          padding: 10px 14px;
          border-radius: 10px;
          background: #17191f;
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 13px;
          line-height: 1.4;
          color: #c5ff41;
          word-break: break-word;
        }
        .toast.error {
          color: #ff8a8a;
          border-color: rgba(255, 123, 123, 0.4);
        }
      </style>
      <div class="toast" id="msg"></div>
    `;
    document.body.append(host);
  }

  const msg = host.shadowRoot.getElementById("msg");
  msg.textContent = text;
  msg.classList.toggle("error", isError);
  host.style.display = "block";

  clearTimeout(toastTimer);
  if (isError || text.startsWith("✓")) {
    toastTimer = setTimeout(() => {
      host.style.display = "none";
    }, isError ? 5000 : 2800);
  }
}

function hideProBadgeNear(button) {
  const wrapper = button.parentElement;
  if (!wrapper) return;
  const searchRoot = wrapper.parentElement || wrapper;
  for (const el of searchRoot.querySelectorAll("span, div")) {
    if (el === button || el.contains(button)) continue;
    const text = (el.textContent || "").trim();
    if (/^PRO$/i.test(text) && el.children.length === 0) {
      el.style.display = "none";
    }
  }
}

function isAgentDownloadControl(el) {
  if (!isAgentPage() || !el || el.nodeType !== 1) return false;
  const role = (el.getAttribute("role") || "").toLowerCase();
  const text = (el.innerText || el.textContent || "").trim();
  const aria = (el.getAttribute("aria-label") || "").trim();
  const matchesDownload = /^(download|scarica)\b/i.test(text) || /^(download|scarica)\b/i.test(aria);
  if (!matchesDownload) return false;

  // Chat card "More actions" dropdown menuitem: "Download PRO"
  if (role === "menuitem") return true;

  // Canvas toolbar or 3D Preview modal toolbar button (lives alongside "Send to Printer")
  let node = el.parentElement;
  for (let depth = 0; depth < 5 && node && node !== document.body; depth++, node = node.parentElement) {
    const labelText = node.innerText || "";
    if (/send to printer/i.test(labelText)) return true;
    if (node.querySelector("[aria-label*='Send to Printer' i], [title*='Send to Printer' i]")) return true;
  }
  return false;
}

function decorateModalButtons() {
  if (!isMeshySite()) return;
  for (const button of document.querySelectorAll("button, [role='button'], [role='menuitem']")) {
    if (!isDownloadButton(button)) continue;
    const isModalBtn = Boolean(findDownloadSettingsContainer(button));
    const isAgentBtn = isAgentDownloadControl(button);
    if (!isModalBtn && !isAgentBtn) continue;
    button.dataset.meshyExtEnhanced = "1";
    hideProBadgeNear(button);
    button.title = "Download locally via Meshy To STL extension";
  }
}

let isBusy = false;

async function startLocalDownload(anchorEl, format, container = null) {
  if (isBusy) return;
  if (!chrome.runtime?.id) {
    showStatus(anchorEl, "Extension updated — please reload this page (F5) and try again.", true);
    return;
  }

  const items = await getAllMeshyItems();
  const url = pickBestMeshyUrl(items, container);
  if (!url) {
    showStatus(anchorEl, "No .meshy/.glb model detected yet. Open or preview the 3D model and try again.", true);
    return;
  }

  isBusy = true;
  const wasDisabled = Boolean(anchorEl?.disabled);
  if (anchorEl && "disabled" in anchorEl) anchorEl.disabled = true;
  showStatus(anchorEl, `Converting to ${format.toUpperCase()}...`);

  try {
    const response = await chrome.runtime.sendMessage({
      type: "download-meshy-format",
      url,
      format,
    });
    if (!response?.ok) throw new Error(response?.error || "Download failed.");
    const extras = [];
    if (response.hasTextures) extras.push("textures");
    if (response.hasRig) extras.push("rig");
    const ext = response.filename?.split(".").pop()?.toUpperCase() || format.toUpperCase();
    const suffix = extras.length ? ` (${extras.join(" + ")})` : "";
    showStatus(anchorEl, `✓ ${ext} downloaded${suffix}!`);
  } catch (error) {
    showStatus(anchorEl, `Error: ${error.message}`, true);
  } finally {
    isBusy = false;
    if (anchorEl && "disabled" in anchorEl) anchorEl.disabled = wasDisabled;
  }
}

function closeFormatPicker() {
  const existing = document.getElementById(PICKER_ID);
  if (existing) existing.remove();
}

function openAgentFormatPicker(anchorEl) {
  closeFormatPicker();

  const rect = anchorEl.getBoundingClientRect();
  const host = document.createElement("div");
  host.id = PICKER_ID;
  const pickerHeight = 92;
  const preferBelow = rect.bottom + 8 + pickerHeight <= window.innerHeight - 12;
  const top = preferBelow
    ? Math.max(12, rect.bottom + 8)
    : Math.max(12, rect.top - pickerHeight - 8);
  const left = Math.min(window.innerWidth - 252, Math.max(12, rect.left));
  host.style.cssText = `position:fixed;top:${top}px;left:${left}px;z-index:2147483647;pointer-events:auto !important;`;

  const shadow = host.attachShadow({ mode: "open" });
  const formats = ["glb", "stl", "3mf", "obj", "fbx", "usdz", "dxf"];
  shadow.innerHTML = `
    <style>
      .picker {
        pointer-events: auto !important;
        background: #17191f;
        border: 1px solid rgba(197, 255, 65, 0.45);
        border-radius: 10px;
        padding: 10px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #f3f4f6;
        min-width: 224px;
      }
      .title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 700;
        color: #c5ff41;
        margin-bottom: 8px;
        letter-spacing: 0.02em;
      }
      .close {
        background: transparent;
        border: none;
        color: #9ca3af;
        cursor: pointer;
        font-size: 14px;
        line-height: 1;
        padding: 0 2px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 6px;
      }
      .fmt {
        pointer-events: auto !important;
        padding: 6px 4px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #232630;
        color: #f3f4f6;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .fmt:hover {
        background: #c5ff41;
        color: #11130d;
        border-color: #c5ff41;
      }
      .fmt.best {
        border-color: rgba(197, 255, 65, 0.55);
        color: #c5ff41;
      }
      .fmt.best:hover {
        color: #11130d;
      }
    </style>
    <div class="picker">
      <div class="title">
        <span>Download locally</span>
        <button class="close" type="button" aria-label="Close">×</button>
      </div>
      <div class="grid">
        ${formats.map((f) => `<button class="fmt${f === "glb" ? " best" : ""}" type="button" data-format="${f}">${f.toUpperCase()}</button>`).join("")}
      </div>
    </div>
  `;

  // Stop pointer/mouse/click events from bubbling into Radix Dialog/Menu outside-click handlers
  for (const evtName of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
    host.addEventListener(evtName, (ev) => ev.stopPropagation());
  }

  shadow.querySelector(".close").addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeFormatPicker();
  });
  shadow.querySelectorAll(".fmt").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const fmt = btn.dataset.format;
      closeFormatPicker();
      startLocalDownload(anchorEl, fmt, null);
    });
  });

  // Mount inside an open Radix dialog when applicable so it stays interactive inside modal focus traps
  const dialogParent = anchorEl.closest("[role='dialog']");
  const mountTarget = dialogParent || document.body;
  mountTarget.append(host);

  const onOutsideClick = (ev) => {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
    if (!host.contains(ev.target) && !path.includes(host)) {
      closeFormatPicker();
      document.removeEventListener("mousedown", onOutsideClick, true);
      document.removeEventListener("keydown", onEscape, true);
    }
  };
  const onEscape = (ev) => {
    if (ev.key === "Escape") {
      closeFormatPicker();
      document.removeEventListener("mousedown", onOutsideClick, true);
      document.removeEventListener("keydown", onEscape, true);
    }
  };
  setTimeout(() => {
    document.addEventListener("mousedown", onOutsideClick, true);
    document.addEventListener("keydown", onEscape, true);
  }, 0);
}

async function handleModalDownloadClick(button, container) {
  if (isBusy) return;
  if (!chrome.runtime?.id) {
    showStatus(button, "Extension updated — please reload this page (F5) and try again.", true);
    return;
  }
  const format = readSelectedFormat(container);

  if (!format) {
    showStatus(button, "Could not detect selected format. Use the extension popup to choose one.", true);
    return;
  }

  if (format === "blend") {
    showStatus(button, ".blend is not supported locally without Blender. Select GLB, FBX, or OBJ.", true);
    return;
  }

  if (!SUPPORTED_FORMATS.has(format)) {
    showStatus(button, `Format "${format}" is not supported locally yet.`, true);
    return;
  }

  await startLocalDownload(button, format, container);
}

if (isMeshySite()) {
  // Capture-phase click interception on Download buttons inside Download Settings or Agent toolbars/menus
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    const control = target?.closest("button, [role='button'], [role='menuitem']");
    if (!control || !isDownloadButton(control)) return;

    const container = findDownloadSettingsContainer(control);
    if (container) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      handleModalDownloadClick(control, container);
      return;
    }

    if (isAgentDownloadControl(control)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      openAgentFormatPicker(control);
    }
  }, true);

  let timer;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(decorateModalButtons, 200);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", schedule, { once: true });
  } else {
    schedule();
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
