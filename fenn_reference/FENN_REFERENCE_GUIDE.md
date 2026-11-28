# Fenn / Nook Architectural Reference & Source Extraction Guide

This guide documents the extracted source code, documentation, runtime contracts, and platform engineering techniques from **Fenn** (formerly **Nook** by `Geguchh024`), extracted to aid in the design and development of **Pill for Windows**.

---

## 1. Provenance & Extracted Directory Structure

Fenn evolved from the open-source **Nook** project (`Geguchh024/nook`), a floating notch/pill application written in Rust using `eframe`/`egui` and direct Win32 / Windows.UI.Composition APIs.

All extracted assets, source files, and references are staged in `d:\Pill\fenn_reference\`:

```
d:\Pill\fenn_reference\
├── nook_source\               # Full open-source Rust repository (Geguchh024/nook)
│   ├── crates\
│   │   ├── app\               # Main app lifecycle, config, watcher, settings, tray
│   │   ├── modules\           # 24 built-in modules (media, notes, clipboard, OCR, etc.)
│   │   ├── platform\          # Low-level Windows APIs (Composition, hittest, SMTC, OCR)
│   │   └── ui\                # Bento grid layout, squircle math, spring animations
│   ├── docs\
│   │   ├── NOTES.md           # Critical engineering notes (click-through, blur, memory)
│   │   └── plugins.html       # Web documentation for plugins
│   └── sdk\                   # Official developer SDKs
│
├── plugin-skill\              # Extracted plugin documentation & tooling
│   └── fenn-plugin\
│       ├── SKILL.md           # Guide for building and testing plugins
│       ├── assets\            # Official client libraries (fenn.py, fenn.js)
│       ├── references\        # Full component schema (components.md), IPC protocol (protocol.md), icons (icons.txt)
│       └── scripts\           # Plugin validation test suite (check_plugin.py)
│
└── FENN_REFERENCE_GUIDE.md    # This master reference document
```

---

## 2. Core Architecture: How Fenn Solves Difficult Windows Challenges

The `nook_source/docs/NOTES.md` and `crates/platform` crates solve several notorious Windows desktop UI hurdles:

### 2.1. Arbitrary Squircle Backdrop Blur without White Flashes (`platform::backdrop`)
* **Problem**: Standard Windows 11 `DWMWA_SYSTEMBACKDROP_TYPE` (Mica/Acrylic) and `SetWindowCompositionAttribute` only apply to rectangular windows with fixed 4/8px corners. Using `SetWindowRgn` with an OpenGL/DirectX window causes DWM to paint the newly exposed pixels pale blue/white for 1–3 frames during spring animations.
* **Fenn's Solution**:
  1. A dedicated secondary companion window (`WS_EX_NOREDIRECTIONBITMAP`, tool window, no-activate) is placed directly beneath the main UI window. The main window is made an owned window (`GWLP_HWNDPARENT`) to keep z-orders strictly synchronized.
  2. Windows.UI.Composition is attached to this backdrop window via `DesktopWindowTarget`.
  3. A `SpriteVisual` is filled with `Compositor::CreateHostBackdropBrush` (the real blurred desktop Behind).
  4. The visual is clipped using a `CompositionGeometricClip` created from a Direct2D path geometry (`ID2D1PathGeometry`) of the squircle outline.
  5. The backdrop window never has a window region applied (`SetWindowRgn`); only the composition clip defines its shape!

### 2.2. Zero-Lag Click-Through Outside the Shape (`platform::hittest`)
* **Problem**: Window regions flash on redraw, and `WM_NCHITTEST -> HTTRANSPARENT` only passes clicks to windows on the same thread.
* **Fenn's Solution**:
  1. The window is layered (`WS_EX_LAYERED`, alpha 255) with no window region.
  2. A dedicated lightweight thread polls `GetCursorPos` every 8 ms when near the pill/notch and 40 ms when far away.
  3. When the cursor crosses the shape boundary, the UI thread toggles `WS_EX_TRANSPARENT` and calls `SetWindowPos(hwnd, ..., SWP_FRAMECHANGED)`.
  4. Cost: ~0.16% of a single CPU core, with zero mouse latency and no visual flicker.

### 2.3. Idle Memory Management (`platform::process`)
* **Target**: Idle RAM under 15 MB.
* **Implementation**: After sitting collapsed for 3 seconds, Fenn calls `K32EmptyWorkingSet(GetCurrentProcess())`.
* **Result**: AMD/Intel/NVIDIA GPU driver and heap working sets drop from ~100 MB down to **~6 MB** at idle, faulting pages back into RAM only when the notch expands.

### 2.4. Z-Order Discipline & Fullscreen Handling (`platform::window`, `platform::fullscreen`)
* **Fullscreen Detection**: Polls `GetForegroundWindow` and checks if the foreground window's rect matches or exceeds monitor bounds and lacks `WS_CHILD`. When a fullscreen app or game runs, Fenn fades out and stops hit-testing without destroying its window.
* **Always-On-Top Stability**: Windows sometimes strips `HWND_TOPMOST` when child/IME windows are created. Fenn verifies the style every frame and reapplies safely by detaching owned windows, elevating, and reattaching.

---

## 3. Built-In Modules Architecture (`crates/modules`)

Fenn contains 24 built-in modules implementing essential utilities:

| Module | Source File | Key Windows API / Technique |
|---|---|---|
| **Media Player** | `crates/modules/src/media.rs` | Windows `GlobalSystemMediaTransportControlsSessionManager` (GSMTC), extracted album art stream, timeline tracking, and lyric scraping (lrclib / lyrics.ovh). |
| **Clipboard** | `crates/modules/src/clipboard.rs` | `AddClipboardFormatListener`, storing text, HTML, and raster image history. |
| **Screen Snipper / OCR** | `crates/modules/src/screenshot.rs`, `ocr.rs` | Virtual-screen `BitBlt` capture across mixed-DPI monitors, native `Windows.Media.Ocr` engine (no heavy bundled models needed). |
| **Color Picker & Lens** | `crates/modules/src/color_picker.rs`, `lens.rs` | Frozen full-screen memory DC overlay, `StretchBlt` loupe, Google Lens multipart web upload (`lens.google.com/v3/upload`). |
| **Phone Link / Mirror** | `crates/modules/src/phone_link/` | Embedded `scrcpy` window via `SetParent` / owned tool window, ADB socket protocol (`127.0.0.1:5037`), AirPlay via `uxplay`, and LocalSend HTTP protocol. |
| **Drawing / Ink** | `crates/modules/src/draw.rs`, `platform/ink.rs` | Multi-monitor layered canvas using `UpdateLayeredWindowIndirect` with dirty rect optimization (`prcDirty`). |
| **System Monitor** | `crates/modules/src/system_monitor.rs` | CPU, RAM, battery, disk, and network throughput via Windows Performance Counters and NT APIs. |
| **File Shelf** | `crates/modules/src/file_shelf.rs` | Drag-and-drop staging area using OLE `IDropTarget`. |
| **Notes / Quick Launch** | `crates/modules/src/notes.rs`, `quick_launch.rs` | Local JSON/TOML storage with instant search. |

---

## 4. Plugin Ecosystem & Protocol (`plugin-skill/fenn-plugin`)

Fenn features an external plugin engine allowing tiles to be written in **Python, Node.js, PowerShell, Rust, or Go**:

### 4.1. The IPC Protocol (`references/protocol.md`)
* Communication is **line-delimited JSON over `stdin` / `stdout`**.
* The plugin prints **Views** to `stdout`:
  ```json
  {"type": "tile", "view": {"type": "row", "children": [{"type": "text", "text": "Hello"}]}}
  ```
* Fenn sends **Events** to `stdin`:
  ```json
  {"type": "click", "id": "btn_refresh"}
  ```
* Supports two execution modes:
  * `live` (long-running background process with interactive events).
  * `poll` (single run on an interval or click, ideal for lightweight PowerShell scripts).

### 4.2. Declarative Component System (`references/components.md`)
Fenn renders native widgets mapped from the JSON tree:
* Containers: `row`, `column`, `grid`, `card`, `scroll`
* Controls: `button`, `switch`, `slider`, `input`
* Display: `text`, `icon`, `image`, `ring` (circular progress), `progress`, `badge`
* Custom graphics: `canvas` with vector shapes (`line`, `rect`, `circle`, `path`)

---

## 5. Key References for "Pill for Windows" (`d:\Pill`)

As Pill is built using **Tauri v2 + React 18 + TailwindCSS**:

1. **Window Hit-testing & Passthrough**:
   * Reference `crates/platform/src/hittest.rs` to see how cursor distance polling smoothly controls `set_ignore_cursor_events(true/false)` or `WS_EX_TRANSPARENT` without stuttering or losing drag events.
2. **GSMTC Media Tracking**:
   * Compare `d:\Pill\src-tauri\src\media_gsmtc.rs` with `crates/platform/src/media.rs` for metadata, thumbnail extraction, and playback timeline synchronization.
3. **Clipboard Management**:
   * Compare `d:\Pill\src-tauri\src\clipboard_watcher.rs` with `crates/platform/src/clipboard.rs` for format filtering (ignoring clipboard history duplicates and sensitive password manager formats).
4. **Native OCR**:
   * Reference `crates/platform/src/ocr.rs` to implement lightweight screen OCR via `Windows.Media.Ocr` in Tauri instead of bundling heavy Tesseract binaries.
5. **Memory Footprint**:
   * Implement a 3-second post-collapse idle hook in Rust calling `K32EmptyWorkingSet` to keep Pill's memory footprint under 20 MB when minimized.
