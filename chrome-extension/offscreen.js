const sandboxFrame = document.getElementById("sandbox");
let jobId = 0;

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
    const decoded = decodeURIComponent(path).replace(/\.meshy$/i, "");
    return decoded.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "") || "model";
  } catch {
    return "model";
  }
}

function convertInSandbox(buffer, format) {
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    const onMessage = (event) => {
      if (event.source !== sandboxFrame.contentWindow || event.data?.id !== id) return;
      window.removeEventListener("message", onMessage);
      if (event.data.ok) resolve(event.data.output);
      else reject(new Error(event.data.error || "Conversion failed"));
    };
    window.addEventListener("message", onMessage);
    sandboxFrame.contentWindow.postMessage({ type: "convert", id, format, buffer }, "*", [buffer]);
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
    const output = await convertInSandbox(buffer, format);
    const mimeType = mimeTypes[format] || "application/octet-stream";
    const blob = new Blob([output], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    const filename = `${baseNameFromUrl(url)}.${format}`;
    sendResponse({ ok: true, objectUrl, filename });
  })().catch((error) => {
    sendResponse({ ok: false, error: error.message || "Conversion failed" });
  });

  return true;
});
