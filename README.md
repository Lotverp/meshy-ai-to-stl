# Meshy To STL

Meshy To STL is a Chrome extension that converts `.meshy` models directly from `meshy.ai` into STL, 3MF, OBJ, GLB, FBX, USDZ, or DXF files locally in your browser.

## Features

- Works directly from the **Download Settings** panel on `meshy.ai` — pick a format and click the green **Download** button.
- Exports binary **STL** and **3MF** for 3D printing, **OBJ** and **FBX** (ASCII 7.4) for 3D editors/game engines, **USDZ** for Apple AR, **DXF** for CAD, or the decoded **GLB** model.
- Automatically downloads and caches the Meshy decoder (`mesh_loader.js` / `mesh_loader.wasm`) in IndexedDB on first use — no setup scripts required.
- Does not commit Meshy's loader files to this repository.

## Installation

1. Open `chrome://extensions`.
2. Enable `Developer mode`.
3. Click `Load unpacked`.
4. Select the project's `chrome-extension` folder.

That's it — no manual script needs to be run.

## Usage

1. Open a 3D model on `meshy.ai`.
2. Open **Download Settings**.
3. Choose your desired format from the **Format** dropdown (`STL`, `3MF`, `OBJ`, `GLB`, `FBX`, `USDZ`, or `DXF`).
4. Click the green **Download** button.
5. The model is decoded and converted locally in your browser and downloaded automatically.

## Notes

- Conversion runs locally in your browser inside a sandboxed WebAssembly context.
- `.blend` requires Blender itself and cannot be generated reliably in the browser; use **GLB**, **FBX**, or **OBJ** to open models in Blender.
- `setup-vendor.sh` and `setup-vendor.ps1` remain optional if you want to pre-bundle decoder files locally for offline use.
- Requires Google Chrome or a compatible Chromium browser.
