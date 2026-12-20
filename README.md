<p align="center">
  <img src="chrome-extension/assets/icon-128.png" width="96" height="96" alt="Meshy To STL logo">
</p>

<h1 align="center">Meshy To STL</h1>

<p align="center">
  A local, zero-setup Chromium extension that lets you download <code>.meshy</code> 3D models directly from <strong>meshy.ai</strong> in <strong>7 formats</strong> — with support for <strong>Rig &amp; Retexture</strong> variants, textures/materials, and built-in update notifications.
</p>

---

## What's New in This Fork (v0.4.1)

Compared to the original extension, this fork focuses on **simplicity, speed, broader format compatibility, and seamless variant handling**:

| Area | Original | This Fork |
| --- | --- | --- |
| **Export formats** | 3 (`STL`, `OBJ`, `GLB`) | **7** (`STL`, `3MF`, `OBJ`, `GLB`, `FBX`, `USDZ`, `DXF`) |
| **High-poly performance** | Full string join (`Invalid string length` on big meshes) | **Chunked streaming writers** (`Uint8Array` chunks) for `OBJ`, `3MF`, and `DXF` + **zero-copy GLB** inspection & passthrough |
| **Textures & Rig export** | Geometry only | **GLB** passthrough (full PBR + rig + animations), **FBX** (materials, textures, `LimbNode` skeleton & `Skin`/`Cluster` weights), **OBJ** (normals, UVs, `.mtl` + textures `.zip` when textured), **USDZ** (embedded `UsdPreviewSurface` textures) |
| **Rig & Retexture variants** | Single blind `links[0]` URL | Recency-ordered tracking, variant tagging (`RIG`, `RETEXTURE`, `ANIMATE`, `MODEL`), smart context matching, and **popup variant picker** |
| **Format detection** | Basic `<select>` lookup | Reads `<select>`, active/selected pills (`aria-selected`, `aria-pressed`, `aria-checked`, `data-state`), combobox triggers, and the `Format` label field |
| **Workflow** | Open popup, pick URL, pick format, download | **Direct in-page download** — pick a format in Meshy's *Download Settings* and click the green **Download** button |
| **Decoder setup** | Mandatory `setup-vendor.sh` / `.ps1` script | **Zero setup** — automatically downloads & caches `mesh_loader.js` / `.wasm` in IndexedDB on first use |
| **Updates** | Manual git pull | Built-in **update checker** (visible **Check for updates** bar at the top, update banner, `!` badge, desktop notification) + optional **one-click native updater** (`native-updater/install.sh`) |
| **Feedback** | Popup status bar | Non-intrusive fixed **toast notification** showing exported format and included extras (`textures`, `rig`), plus reload warning if extension context was invalidated |
| **Extension popup** | Manual link list & controls | Clean **English UI** with **GitHub link & version badge**, visual quick-start guide, **Check for updates** bar, and **Detected variants** selector |
| **Branding** | Default placeholder icon | Custom transparent cube logo (`16`, `32`, `48`, `128` px) |

---

## Supported Export Formats

All conversions run **100% locally in your browser** inside a sandboxed WebAssembly context with no external servers or dependencies:

| Format | Extension | Description | Best For |
| --- | --- | --- | --- |
| **STL** | `.stl` | Binary triangle mesh | Standard 3D printing |
| **3MF** | `.3mf` | ZIP container with 3MF Core XML (`3D/3dmodel.model`) | Modern 3D printing slicers (PrusaSlicer, Bambu Studio, Cura) |
| **OBJ** | `.obj` or `.zip` | Wavefront OBJ ASCII with normals & UVs; bundled as `.zip` (`model.obj` + `model.mtl` + textures) when textures are present | 3D editors & broad compatibility |
| **GLB** | `.glb` | Decoded binary glTF 2.0 (keeps full PBR materials, textures, skeleton, skinning & animations) | Web viewers, Three.js, Godot, Blender import (recommended) |
| **FBX** | `.fbx` | FBX 7.4 ASCII (normals, UVs, `Material`/`Texture`/`Video`, plus `LimbNode` skeleton & `Skin`/`Cluster` weights when rigged) | Game engines (Unity, Unreal Engine) & DCC tools |
| **USDZ** | `.usdz` | Uncompressed, 64-byte aligned ZIP containing `model.usda`, normals, UVs, `UsdPreviewSurface` materials & embedded textures | Apple AR Quick Look (iOS / macOS) |
| **DXF** | `.dxf` | AutoCAD ASCII DXF (`AC1009`) with `3DFACE` entities | CAD applications |

> **Why isn't `.blend` included?**
> `.blend` is a proprietary binary memory dump of Blender's internal C structures (`SDNA`) and cannot be generated reliably in a browser without running Blender itself. To open your model in Blender, export as **GLB** (recommended — preserves textures, PBR materials, rig & animations), **FBX**, or **OBJ**, then use `File → Import`.

---

## Rig & Retexture Variants

- When viewing a model that has **already been rigged or retextured** on `meshy.ai`, the extension tracks every loaded `.meshy` URL in recency order and tags each variant (`RIG`, `RETEXTURE`, `ANIMATE`, or `MODEL`).
- Clicking **Download** inside Meshy's download modal/panel automatically picks the most relevant loaded variant (or the latest requested `.meshy`).
- Opening the extension popup displays a **Detected variants** list so you can manually choose any specific variant and export format directly.
- Toast notifications confirm whether the downloaded file includes `textures` and/or `rig`.

> **Note:** Meshy's AI **auto-rigging** and **retexturing** generation run on Meshy's servers and cannot be unlocked or executed locally by a browser extension. This extension only decodes and exports `.meshy` files that are already loaded in your browser.

---

## Installation

No build steps are required — download or clone this repository and load the `chrome-extension` folder in your browser.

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

> **Browser compatibility:** This extension uses Chromium Manifest V3 APIs (`chrome.offscreen`, `chrome.downloads`, `chrome.webRequest`, `chrome.alarms`, `chrome.notifications`, `chrome.storage`) and works on all modern Chromium browsers. Safari and Firefox are not supported.

---

## Automatic Update Notifications

The extension periodically checks `chrome-extension/manifest.json` on GitHub (`main` branch) on startup, every 6 hours, or manually via the **Check for updates** bar at the top of the popup.

When a newer version is available:
- A `!` badge appears on the extension icon.
- A desktop notification is shown with an **Update now** button.
- An update banner appears at the top of the popup with an **Update** button (hidden automatically whenever you are already on the latest version).

### Optional: One-Click Auto-Update (Linux)

For security reasons, Chrome does not allow unpacked extensions to overwrite their own files or run `git pull` directly. Without the helper below, clicking **Update** downloads the latest `.zip` archive as a fallback.

To enable true **one-click automatic updates** (`git pull --ff-only origin main` + automatic extension reload), register the included Native Messaging host **once**:

1. Open `chrome://extensions` and copy the **ID** of **Meshy To STL** (32 characters).
2. Run:
   ```bash
   ./native-updater/install.sh <EXTENSION_ID>
   ```
3. Reload the extension in `chrome://extensions`.

From then on, clicking **Update** pulls the latest changes and reloads the extension automatically.

> Note: Fully zero-command auto-updates for all users/OSes require publishing the extension on the Chrome Web Store.

---

## How to Use

1. Open any 3D model on **meshy.ai** (base, retextured, or rigged).
2. Open the **Download Settings** (or Rig/Retexture download) panel.
3. Choose your desired format from the **Format** dropdown (`STL`, `3MF`, `OBJ`, `GLB`, `FBX`, `USDZ`, or `DXF`).
4. Click the green **Download** button — or open the extension popup and pick a specific variant from **Detected variants**.
5. The extension decodes the `.meshy` file locally in the background, converts it to the selected format (preserving textures/rig where supported), and starts the download automatically.

<p align="center">
  <img src="chrome-extension/assets/download-settings.png" width="280" alt="Meshy.ai Download Settings panel">
</p>

---

## How It Works

```text
meshy.ai page (content.js)
   └─ Intercepts green Download button inside Download Settings / Rig / Retexture panels
   └─ Reads selected format & picks best matching .meshy URL
        │
        ▼
Service worker (background.js)
   └─ Tracks .meshy network requests per tab in recency order + tags variant kind
   └─ Runs update checker (chrome.alarms + GitHub manifest) & native updater bridge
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
   └─ Extracts PBR materials, embedded textures & skin/rig data
   └─ Exports GLB / OBJ(+MTL+ZIP) / FBX(+rig+materials) / USDZ(+textures) / STL / 3MF / DXF
        │
        ▼
chrome.downloads.download() → Saves file locally
```

---

## Notes & Privacy

- **100% local conversion:** Model data is processed entirely on your machine inside Chrome's sandbox. Nothing is uploaded to any third-party server.
- **No proprietary files committed:** `mesh_loader.js` and `mesh_loader.wasm` are intentionally excluded from git and are fetched directly from `meshy.ai` on first use and cached locally in IndexedDB.
- **CLI tool:** `glb-to-stl.js` is included at the repository root for converting standalone `.glb` files to binary `.stl` via Node.js (`node glb-to-stl.js input.glb output.stl`).

## Project Structure

```text
.
├── chrome-extension/
│   ├── assets/             # Extension icons (16/32/48/128) & guide screenshot
│   ├── background.js       # MV3 service worker (variant tracking, downloads, updater)
│   ├── content.js          # In-page Download panel hook & toast notifications
│   ├── offscreen.html/js   # Offscreen bridge & IndexedDB decoder cache
│   ├── sandbox.html/js     # WebAssembly decoder & 7-format exporters (textures + rig)
│   ├── popup.html/css/js   # English quick-start guide, GitHub link, version pill, update bar & variant picker
│   └── manifest.json       # Manifest V3 configuration (v0.4.1)
├── native-updater/
│   ├── updater.py          # Chrome Native Messaging host (git pull --ff-only)
│   └── install.sh          # One-time Linux installer for Chromium browsers
└── glb-to-stl.js           # Optional Node.js CLI converter (GLB → STL)
```
