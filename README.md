<p align="center">
  <img src="chrome-extension/assets/icon-128.png" width="96" height="96" alt="Meshy To STL logo">
</p>

<h1 align="center">Meshy To STL</h1>

<p align="center">
  A local, zero-setup Chromium extension that lets you download <code>.meshy</code> 3D models directly from <strong>meshy.ai</strong> in <strong>7 formats</strong> using the site's own Download button.
</p>

---

## What's New in This Fork

Compared to the original extension, this fork focuses on **simplicity, cleaner UX, and broader format compatibility**:

| Area | Original | This Fork |
| --- | --- | --- |
| **Export formats** | 3 (`STL`, `OBJ`, `GLB`) | **7** (`STL`, `3MF`, `OBJ`, `GLB`, `FBX`, `USDZ`, `DXF`) |
| **Workflow** | Open popup, pick URL, pick format, download | **Direct in-page download** — pick a format in Meshy's *Download Settings* and click the green **Download** button |
| **Decoder setup** | Mandatory `setup-vendor.sh` / `.ps1` script | **Zero setup** — automatically downloads & caches `mesh_loader.js` / `.wasm` in IndexedDB on first use |
| **Feedback** | Popup status bar | Non-intrusive fixed **toast notification** (never alters or breaks the page layout) |
| **Extension popup** | Manual link list & controls | Clean **visual quick-start guide** with annotated screenshot & live model detection badge |
| **Branding** | Default placeholder icon | Custom transparent cube logo (`16`, `32`, `48`, `128` px) |

---

## Supported Export Formats

All conversions run **100% locally in your browser** inside a sandboxed WebAssembly context with no external servers or dependencies:

| Format | Extension | Description | Best For |
| --- | --- | --- | --- |
| **STL** | `.stl` | Binary triangle mesh | Standard 3D printing |
| **3MF** | `.3mf` | ZIP container with 3MF Core XML (`3D/3dmodel.model`) | Modern 3D printing slicers (PrusaSlicer, Bambu Studio, Cura) |
| **OBJ** | `.obj` | Wavefront OBJ ASCII mesh | 3D editors & broad compatibility |
| **GLB** | `.glb` | Decoded binary glTF 2.0 (keeps materials, PBR & textures) | Web viewers, Three.js, Godot, Blender import |
| **FBX** | `.fbx` | FBX 7.4 ASCII (vertices, indices, normals & UVs) | Game engines (Unity, Unreal Engine) & DCC tools |
| **USDZ** | `.usdz` | Uncompressed, 64-byte aligned ZIP containing `model.usda` (normals & UVs) | Apple AR Quick Look (iOS / macOS) |
| **DXF** | `.dxf` | AutoCAD ASCII DXF (`AC1009`) with `3DFACE` entities | CAD applications |

> **Why isn't `.blend` included?**
> `.blend` is a proprietary binary memory dump of Blender's internal C structures (`SDNA`) and cannot be generated reliably in a browser without running Blender itself. To open your model in Blender, export as **GLB** (recommended — preserves textures & PBR materials), **FBX**, or **OBJ**, then use `File → Import`.

---

## Installation

No scripts or build steps are required — download or clone this repository and load the `chrome-extension` folder in your browser.

```bash
git clone https://github.com/Lotverp/meshy-ai-to-stl.git
```

### Google Chrome
1. Open `chrome://extensions` in the address bar.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder inside the cloned repository.

### Microsoft Edge
1. Open `edge://extensions` in the address bar.
2. Enable **Developer mode** (left sidebar toggle).
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder.

### Brave
1. Open `brave://extensions` in the address bar.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder.

### Opera / Opera GX
1. Open `opera://extensions` in the address bar.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder.

### Vivaldi
1. Open `vivaldi://extensions` in the address bar.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder.

### Arc
1. Open `arc://extensions` (or go to **Extensions → Manage Extensions**).
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `chrome-extension` folder.

> **Browser compatibility:** This extension uses Chromium Manifest V3 APIs (`chrome.offscreen`, `chrome.downloads`, `chrome.webRequest`) and works on all modern Chromium browsers. Safari and Firefox are not supported.

---

## How to Use

1. Open any 3D model on **meshy.ai**.
2. Open the **Download Settings** panel.
3. Choose your desired format from the **Format** dropdown (`STL`, `3MF`, `OBJ`, `GLB`, `FBX`, `USDZ`, or `DXF`).
4. Click the green **Download** button.
5. The extension intercepts the click, decodes the `.meshy` file locally in the background, converts it to the selected format, and starts the download automatically.

Clicking the extension icon in your browser toolbar opens a quick-start guide showing a live detection badge (`On meshy.ai` / `1 model ready`).

<p align="center">
  <img src="chrome-extension/assets/download-settings.png" width="280" alt="Meshy.ai Download Settings panel">
</p>

---

## How It Works

```text
meshy.ai page (content.js)
   └─ Intercepts green Download button inside Download Settings
   └─ Reads selected format & detected .meshy URL
        │
        ▼
Service worker (background.js)
   └─ Tracks .meshy network requests per tab via webRequest
   └─ Spawns offscreen document (offscreen.html / offscreen.js)
        │
        ▼
Offscreen document (offscreen.js)
   └─ Fetches .meshy binary (with session credentials)
   └─ Auto-loads & caches Meshy decoder (IndexedDB)
   └─ Sends buffers to sandboxed WebAssembly iframe (sandbox.html / sandbox.js)
        │
        ▼
Sandboxed converter (sandbox.js)
   └─ Decodes .meshy → GLB via mesh_loader.wasm
   └─ Converts GLB → STL / 3MF / OBJ / FBX / USDZ / DXF
        │
        ▼
chrome.downloads.download() → Saves file locally
```

---

## Notes & Privacy

- **100% local conversion:** Model data is processed entirely on your machine inside Chrome's sandbox. Nothing is uploaded to any third-party server.
- **No proprietary files committed:** `mesh_loader.js` and `mesh_loader.wasm` are intentionally excluded from git and are fetched directly from `meshy.ai` on first use and cached locally in IndexedDB.
- **Optional offline setup:** `setup-vendor.sh` (macOS/Linux) and `setup-vendor.ps1` (Windows) are still included as optional helpers if you prefer to pre-bundle the decoder files inside `chrome-extension/vendor/`.
- **CLI tool:** `glb-to-stl.js` is included at the repository root for converting standalone `.glb` files to binary `.stl` via Node.js (`node glb-to-stl.js input.glb output.stl`).

## Project Structure

```text
.
├── chrome-extension/
│   ├── assets/             # Extension icons (16/32/48/128) & guide screenshot
│   ├── vendor/             # Optional local decoder files (gitignored)
│   ├── background.js       # MV3 service worker (request tracking & downloads)
│   ├── content.js          # In-page Download Settings hook & toast notifications
│   ├── offscreen.html/js   # Offscreen bridge & IndexedDB decoder cache
│   ├── sandbox.html/js     # WebAssembly decoder & 7-format mesh exporters
│   ├── popup.html/css/js   # Visual quick-start guide & live status badge
│   └── manifest.json       # Manifest V3 configuration
├── glb-to-stl.js           # Optional Node.js CLI converter (GLB → STL)
├── setup-vendor.sh         # Optional macOS/Linux decoder pre-fetch script
└── setup-vendor.ps1        # Optional Windows decoder pre-fetch script
```
