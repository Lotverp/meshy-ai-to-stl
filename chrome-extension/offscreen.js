const sandboxFrame = document.getElementById("sandbox");
let jobId = 0;
let decoderPromise = null;

const DECODER_JS_URL = "https://www.meshy.ai/pt-BR/resource/decrypt/mesh_loader.js";
const DECODER_WASM_URL = "https://www.meshy.ai/pt-BR/resource/decrypt/mesh_loader.wasm";
const CACHE_DB_NAME = "meshy-decoder-cache";
const CACHE_STORE_NAME = "files";

const mimeTypes = {
  stl: "model/stl",
  "3mf": "model/3mf",
  obj: "model/obj",
  glb: "model/gltf-binary",
  fbx: "application/octet-stream",
  usdz: "model/vnd.usdz+zip",
  dxf: "application/dxf",
};

function baseNameFromUrl(value) {
  try {
    const path = new URL(value).pathname.split("/").pop() || "model.meshy";
    const decoded = decodeURIComponent(path).replace(/\.(meshy|glb)$/i, "");
    return decoded.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "") || "model";
  } catch {
    return "model";
  }
}

function isGlbBuffer(buffer) {
  if (!buffer || buffer.byteLength < 12) return false;
  const view = new DataView(buffer);
  return view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2;
}

function openCacheDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(CACHE_STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readCache(key) {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readonly");
      const req = tx.objectStore(CACHE_STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeCache(key, value) {
  try {
    const db = await openCacheDb();
    await new Promise((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      tx.objectStore(CACHE_STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore cache write errors; decoder still works in memory.
  }
}

async function tryFetchLocal(path) {
  try {
    const res = await fetch(chrome.runtime.getURL(path));
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return buf.byteLength > 0 ? buf : null;
  } catch {
    return null;
  }
}

async function fetchRemote(url) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Failed to fetch decoder (${res.status}): ${url}`);
  const buf = await res.arrayBuffer();
  if (!buf.byteLength) throw new Error(`Downloaded decoder file is empty: ${url}`);
  return buf;
}

async function getDecoderFiles() {
  if (!decoderPromise) {
    decoderPromise = (async () => {
      // 1. Prefer bundled local vendor files if present.
      const [localJs, localWasm] = await Promise.all([
        tryFetchLocal("vendor/mesh_loader.js"),
        tryFetchLocal("vendor/mesh_loader.wasm"),
      ]);
      if (localJs && localWasm) {
        return { decoderJs: localJs, decoderWasm: localWasm };
      }

      // 2. Check IndexedDB cache.
      let [decoderJs, decoderWasm] = await Promise.all([
        readCache("mesh_loader.js"),
        readCache("mesh_loader.wasm"),
      ]);
      if (decoderJs && decoderWasm) {
        return { decoderJs, decoderWasm };
      }

      // 3. Auto-download once from meshy.ai and cache locally.
      [decoderJs, decoderWasm] = await Promise.all([
        fetchRemote(DECODER_JS_URL),
        fetchRemote(DECODER_WASM_URL),
      ]);
      await Promise.all([
        writeCache("mesh_loader.js", decoderJs),
        writeCache("mesh_loader.wasm", decoderWasm),
      ]);
      return { decoderJs, decoderWasm };
    })().catch((err) => {
      decoderPromise = null;
      throw err;
    });
  }
  return decoderPromise;
}

function convertInSandbox(buffer, format, decoderFiles) {
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    const onMessage = (event) => {
      if (event.source !== sandboxFrame.contentWindow || event.data?.id !== id) return;
      window.removeEventListener("message", onMessage);
      if (event.data.ok) {
        resolve({
          output: event.data.output,
          extension: event.data.extension || format,
          mimeType: event.data.mimeType || mimeTypes[format] || "application/octet-stream",
          hasTextures: Boolean(event.data.hasTextures),
          hasRig: Boolean(event.data.hasRig),
        });
      } else {
        reject(new Error(event.data.error || "Conversion failed"));
      }
    };
    window.addEventListener("message", onMessage);

    // Clone buffers so cached decoder bytes aren't detached by transfer.
    const msg = { type: "convert", id, format, buffer };
    const transfer = [buffer];
    if (decoderFiles?.decoderJs && decoderFiles?.decoderWasm) {
      msg.decoderJs = decoderFiles.decoderJs.slice(0);
      msg.decoderWasm = decoderFiles.decoderWasm.slice(0);
      transfer.push(msg.decoderJs, msg.decoderWasm);
    }
    sandboxFrame.contentWindow.postMessage(msg, "*", transfer);
  });
}

async function fetchArrayBuffer(url) {
  const response = await fetch(url, { credentials: "include", redirect: "follow" });
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  return response.arrayBuffer();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen" || message?.type !== "convert-and-prepare-download") {
    return;
  }

  (async () => {
    const { url, format } = message;
    const buffer = await fetchArrayBuffer(url);
    const decoderFiles = isGlbBuffer(buffer) ? null : await getDecoderFiles();
    const result = await convertInSandbox(buffer, format, decoderFiles);
    const blob = new Blob([result.output], { type: result.mimeType });
    const objectUrl = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    const filename = `${baseNameFromUrl(url)}.${result.extension}`;
    sendResponse({
      ok: true,
      objectUrl,
      filename,
      hasTextures: result.hasTextures,
      hasRig: result.hasRig,
    });
  })().catch((error) => {
    sendResponse({ ok: false, error: error.message || "Conversion failed" });
  });

  return true;
});
