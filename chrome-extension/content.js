const FORMATS = [
  { value: "stl", label: "STL", hint: "3D printing" },
  { value: "3mf", label: "3MF", hint: "3D printing" },
  { value: "obj", label: "OBJ", hint: "3D editors" },
  { value: "glb", label: "GLB", hint: "Original + textures" },
  { value: "fbx", label: "FBX", hint: "Game engines" },
  { value: "usdz", label: "USDZ", hint: "Apple AR / iOS" },
  { value: "dxf", label: "DXF", hint: "CAD" },
];

const HOST_ID = "meshy-to-stl-inline-host";
const POPOVER_ID = "meshy-to-stl-popover-host";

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

function shortFileName(url) {
  try {
    const path = new URL(url).pathname.split("/").pop() || "model.meshy";
    return decodeURIComponent(path).slice(0, 48);
  } catch {
    return String(url).slice(0, 48);
  }
}

async function getAllMeshyLinks() {
  const all = new Set();
  const remembered = await chrome.runtime.sendMessage({ type: "get-meshy-requests" }).catch(() => null);
  for (const link of remembered?.links || []) all.add(link);
  for (const link of collectMeshyLinks()) all.add(link);
  return [...all];
}

function findDownloadButton() {
  const candidates = document.querySelectorAll("button, [role='button']");
  for (const el of candidates) {
    if (el.id === HOST_ID || el.closest(`#${HOST_ID}, #${POPOVER_ID}`)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const text = (el.innerText || el.textContent || "").trim();
    const aria = (el.getAttribute("aria-label") || "").trim();
    if (/^(download|scarica)\b/i.test(text) || /^(download|scarica)\b/i.test(aria)) {
      return el;
    }
  }
  return null;
}

let popoverHost = null;
let popoverRoot = null;
let currentAnchor = null;
let selectedUrl = "";
let isBusy = false;

function ensurePopover() {
  if (popoverHost && document.body.contains(popoverHost)) return;
  popoverHost = document.createElement("div");
  popoverHost.id = POPOVER_ID;
  popoverHost.style.cssText = "position:fixed;z-index:2147483647;top:0;left:0;pointer-events:none;";
  popoverRoot = popoverHost.attachShadow({ mode: "open" });
  popoverRoot.innerHTML = `
    <style>
      .menu {
        pointer-events: auto;
        position: fixed;
        min-width: 220px;
        background: #141418;
        color: #f4f4f6;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        padding: 8px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        display: none;
      }
      .menu.open { display: block; }
      .title {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: #9ca3af;
        padding: 2px 6px 6px;
      }
      select {
        width: 100%;
        margin-bottom: 6px;
        padding: 5px 6px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #1f1f26;
        color: #f4f4f6;
        font-size: 12px;
      }
      .list {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      button.fmt {
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        padding: 7px 8px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: #f4f4f6;
        cursor: pointer;
        text-align: left;
        font-size: 13px;
      }
      button.fmt:hover:not(:disabled) {
        background: #2b2b36;
      }
      button.fmt:disabled {
        opacity: 0.5;
        cursor: wait;
      }
      .hint {
        color: #9ca3af;
        font-size: 11px;
      }
      .status {
        margin-top: 6px;
        padding: 5px 6px 2px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        font-size: 11px;
        color: #cbd5e1;
        min-height: 16px;
        word-break: break-word;
      }
    </style>
    <div class="menu" part="menu">
      <div class="title">Direct export</div>
      <select id="model-select" hidden></select>
      <div class="list" id="format-list"></div>
      <div class="status" id="status">Select a format to download.</div>
    </div>
  `;

  const list = popoverRoot.getElementById("format-list");
  for (const fmt of FORMATS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fmt";
    btn.dataset.format = fmt.value;
    btn.innerHTML = `<strong>${fmt.label}</strong><span class="hint">${fmt.hint}</span>`;
    btn.addEventListener("click", () => handleFormatDownload(fmt.value));
    list.append(btn);
  }

  const select = popoverRoot.getElementById("model-select");
  select.addEventListener("change", () => {
    selectedUrl = select.value;
  });

  document.body.append(popoverHost);

  document.addEventListener("click", (event) => {
    const menu = popoverRoot?.querySelector(".menu");
    if (!menu?.classList.contains("open")) return;
    if (event.composedPath().includes(popoverHost)) return;
    if (currentAnchor && event.composedPath().includes(currentAnchor)) return;
    menu.classList.remove("open");
  }, true);
}

function setPopoverStatus(text) {
  const statusEl = popoverRoot?.getElementById("status");
  if (statusEl) statusEl.textContent = text;
}

function setPopoverBusy(busy) {
  isBusy = busy;
  popoverRoot?.querySelectorAll("button.fmt").forEach((btn) => {
    btn.disabled = busy;
  });
}

async function handleFormatDownload(format) {
  if (isBusy) return;
  const url = selectedUrl || (await getAllMeshyLinks())[0];
  if (!url) {
    setPopoverStatus("No .meshy file found yet. Reload the page and try again.");
    return;
  }

  setPopoverBusy(true);
  setPopoverStatus(`Converting to ${format.toUpperCase()}...`);
  try {
    const response = await chrome.runtime.sendMessage({
      type: "download-meshy-format",
      url,
      format,
    });
    if (!response?.ok) throw new Error(response?.error || "Download failed.");
    setPopoverStatus(`${format.toUpperCase()} downloaded!`);
  } catch (error) {
    setPopoverStatus(`Error: ${error.message}`);
  } finally {
    setPopoverBusy(false);
  }
}

async function openPopover(anchorEl) {
  ensurePopover();
  currentAnchor = anchorEl;
  const menu = popoverRoot.querySelector(".menu");
  const isAlreadyOpen = menu.classList.contains("open");
  if (isAlreadyOpen) {
    menu.classList.remove("open");
    return;
  }

  const links = await getAllMeshyLinks();
  const select = popoverRoot.getElementById("model-select");
  select.replaceChildren();
  for (const link of links) {
    const option = document.createElement("option");
    option.value = link;
    option.textContent = shortFileName(link);
    select.append(option);
  }
  select.hidden = links.length <= 1;
  selectedUrl = links[0] || "";
  setPopoverStatus(
    links.length
      ? `${links.length} model(s) ready.`
      : "No .meshy file detected yet. Reload the page."
  );

  const rect = anchorEl.getBoundingClientRect();
  menu.classList.add("open");
  const menuRect = menu.getBoundingClientRect();
  let top = rect.bottom + 8;
  if (top + menuRect.height > window.innerHeight - 12) {
    top = Math.max(12, rect.top - menuRect.height - 8);
  }
  let left = rect.right - menuRect.width;
  if (left < 12) left = Math.max(12, rect.left);
  if (left + menuRect.width > window.innerWidth - 12) {
    left = window.innerWidth - menuRect.width - 12;
  }
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
}

function createTriggerHost(isFloating) {
  const host = document.createElement("span");
  host.id = HOST_ID;
  host.dataset.floating = isFloating ? "1" : "0";
  if (isFloating) {
    host.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:2147483646;";
  } else {
    host.style.cssText = "display:inline-flex;align-items:center;margin-left:6px;vertical-align:middle;";
  }

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: ${isFloating ? "9px 14px" : "6px 10px"};
        border-radius: 8px;
        border: 1px solid rgba(197, 255, 65, 0.55);
        background: #17191f;
        color: #c5ff41;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        line-height: 1.2;
        box-shadow: ${isFloating ? "0 8px 24px rgba(0, 0, 0, 0.4)" : "none"};
        white-space: nowrap;
      }
      button:hover {
        background: #232730;
      }
    </style>
    <button type="button" title="Download decoded 3D model in STL, 3MF, OBJ, GLB, FBX, USDZ, or DXF">
      <span>⬇ Format</span><span>▾</span>
    </button>
  `;

  const triggerBtn = shadow.querySelector("button");
  triggerBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openPopover(host);
  });

  return host;
}

function mountInlineTrigger() {
  if (!isMeshySite()) return;
  const downloadBtn = findDownloadButton();
  const existing = document.getElementById(HOST_ID);

  if (downloadBtn && downloadBtn.parentElement) {
    if (existing && existing.dataset.floating === "0" && existing.previousElementSibling === downloadBtn) {
      return;
    }
    if (existing) existing.remove();
    const host = createTriggerHost(false);
    downloadBtn.insertAdjacentElement("afterend", host);
    return;
  }

  // Fallback floating pill when on a Meshy page with detected models but no visible Download button yet.
  if (!existing && collectMeshyLinks().length > 0) {
    document.body.append(createTriggerHost(true));
  }
}

if (isMeshySite()) {
  let mountTimer;
  const scheduleMount = () => {
    clearTimeout(mountTimer);
    mountTimer = setTimeout(mountInlineTrigger, 250);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleMount, { once: true });
  } else {
    scheduleMount();
  }

  const observer = new MutationObserver(scheduleMount);
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
