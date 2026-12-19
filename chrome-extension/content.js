const SUPPORTED_FORMATS = new Set(["stl", "3mf", "obj", "glb", "fbx", "usdz", "dxf"]);
const KNOWN_FORMATS = new Set([...SUPPORTED_FORMATS, "blend"]);
const STATUS_ID = "meshy-to-stl-modal-status";
const FORMAT_REGEX = /^(glb|obj|fbx|stl|3mf|usdz|dxf|blend)$/i;

function collectMeshyLinks() {
  const urls = new Set();
  const add = (value) => {
    if (!value || typeof value !== "string") return;
    try {
      const url = new URL(value, location.href);
      const clean = url.href.split("#")[0];
      if (/\.meshy(?:$|[?&])/i.test(clean) || clean.includes("misc/cdn-models")) {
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
  for (const match of html.matchAll(/https?:\/\/[^"'<>\\\s]+(?:\.meshy|misc\/cdn-models)[^"'<>\\\s]*/gi)) {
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

async function getAllMeshyLinks() {
  const all = new Set();
  const remembered = await chrome.runtime.sendMessage({ type: "get-meshy-requests" }).catch(() => null);
  for (const link of remembered?.links || []) all.add(link);
  for (const link of collectMeshyLinks()) all.add(link);
  return [...all];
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

  // 2. Custom combobox / button dropdowns (Radix, Headless UI, etc.)
  for (const el of container.querySelectorAll("[role='combobox'], button, [aria-haspopup='listbox']")) {
    const text = (el.innerText || el.textContent || "").trim().toLowerCase();
    if (FORMAT_REGEX.test(text)) return text;
    const firstToken = text.split(/\s+/)[0];
    if (KNOWN_FORMATS.has(firstToken)) return firstToken;
  }

  // 3. Element immediately following a "Format" label
  const all = container.querySelectorAll("label, div, span, p");
  for (const el of all) {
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

  return null;
}

function getStatusEl(button) {
  const wrapper = button.parentElement;
  if (!wrapper) return null;
  let status = wrapper.querySelector(`#${STATUS_ID}`);
  if (!status) {
    status = document.createElement("div");
    status.id = STATUS_ID;
    status.style.cssText = [
      "margin-top:8px",
      "font-size:12px",
      "line-height:1.35",
      "text-align:center",
      "color:#c5ff41",
      "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
      "word-break:break-word",
    ].join(";");
    wrapper.append(status);
  }
  return status;
}

function showStatus(button, text, isError = false) {
  const status = getStatusEl(button);
  if (!status) return;
  status.textContent = text;
  status.style.color = isError ? "#ff7b7b" : "#c5ff41";
}

function hideProBadgeNear(button) {
  const wrapper = button.parentElement;
  if (!wrapper) return;
  const searchRoot = wrapper.parentElement || wrapper;
  for (const el of searchRoot.querySelectorAll("span, div")) {
    if (el === button || el.contains(button) || el.id === STATUS_ID) continue;
    const text = (el.textContent || "").trim();
    if (/^PRO$/i.test(text) && el.children.length === 0) {
      el.style.display = "none";
    }
  }
}

function decorateModalButtons() {
  if (!isMeshySite()) return;
  for (const button of document.querySelectorAll("button, [role='button']")) {
    if (!isDownloadButton(button)) continue;
    const container = findDownloadSettingsContainer(button);
    if (!container) continue;
    button.dataset.meshyExtEnhanced = "1";
    hideProBadgeNear(button);
    button.title = "Download locally via Meshy To STL extension";
  }
}

let isBusy = false;

async function handleModalDownloadClick(button, container) {
  if (isBusy) return;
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

  const links = await getAllMeshyLinks();
  const url = links[0];
  if (!url) {
    showStatus(button, "No .meshy file detected yet. Reload the page and try again.", true);
    return;
  }

  isBusy = true;
  const wasDisabled = button.disabled;
  button.disabled = true;
  showStatus(button, `Converting to ${format.toUpperCase()}...`);

  try {
    const response = await chrome.runtime.sendMessage({
      type: "download-meshy-format",
      url,
      format,
    });
    if (!response?.ok) throw new Error(response?.error || "Download failed.");
    showStatus(button, `✓ ${format.toUpperCase()} downloaded!`);
  } catch (error) {
    showStatus(button, `Error: ${error.message}`, true);
  } finally {
    isBusy = false;
    button.disabled = wasDisabled;
  }
}

if (isMeshySite()) {
  // Capture-phase click interception on the green Download button inside Download Settings
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    const button = target?.closest("button, [role='button']");
    if (!button || !isDownloadButton(button)) return;
    const container = findDownloadSettingsContainer(button);
    if (!container) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    handleModalDownloadClick(button, container);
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
