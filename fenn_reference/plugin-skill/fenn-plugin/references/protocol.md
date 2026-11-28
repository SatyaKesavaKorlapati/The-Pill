# Fenn plugin protocol (version 1)

Source of truth: `app/crates/modules/src/plugins/protocol.rs`, `host.rs`, `manifest.rs`, `install.rs` and `deps.rs` in Fenn's source. Fenn was called Nook up to 0.3.0; the legacy names it still accepts are noted below.

## Contents
1. Transport
2. plugin.toml
3. Environment variables
4. Plugin → Fenn (stdout)
5. Fenn → plugin (stdin)
6. Event payloads by control
7. Live mode lifecycle
8. Poll mode lifecycle
9. Discovery, dev mode and installs

## 1. Transport

- **stdout**: plugin → Fenn. One JSON object per line, UTF-8, no newlines inside an object. Flush after every line.
- **stdin**: Fenn → plugin (live mode only). One JSON object per line.
- **stderr**: free text. Goes to `%APPDATA%\Fenn\fenn.log` (tagged with the plugin id), and the last 6 lines are shown when the plugin stops.
- A line that is not JSON, or a message missing a required field, is skipped and logged in `fenn.log` as `not JSON: ...`, `bad "<type>" message: <serde error>` (a message such as `tile`) or `bad "<type>" view: <serde error>` (a bare component). Nothing else happens, so a skipped first `tile` just leaves the default tile (icon + name).
- A line whose `type` is not a message type (below) is parsed as a **view node** and used as the tile: printing `{"type":"text","text":"Hi"}` equals `{"type":"tile","view":{"type":"text","text":"Hi"}}`.
- A message without `type` is an error.

## 2. plugin.toml

Parsed with unknown keys **denied**: any key not listed here makes the manifest invalid and the plugin is skipped (logged as `plugin <path>: unknown field ...`).

| Key | Type | Default | Rule |
|---|---|---|---|
| `id` | string | required | 1–48 chars, only `a-z 0-9 - _`. Module id becomes `plugin:<id>`. Same id in two folders: the first folder searched wins. |
| `name` | string | required | Page title and tile editor label. |
| `run` | array of strings | required | Non-empty; first item non-blank. Runs with the plugin folder as working directory. `run[0]` containing `/` or `\`, or naming a file that exists in the folder, is resolved in the folder; otherwise it is looked up on `PATH`, and for Python/Node, failing that, Fenn's own downloaded copy is used (§9). |
| `icon` | string | `"puzzle-piece"` | Phosphor name (see `icons.txt`). Unknown → `?`. |
| `size` | `"small"`, `"wide"`, `"large"` | `"small"` | Starting tile size; the user can change it. |
| `mode` | `"live"`, `"poll"` | `"live"` | |
| `interval` | number (seconds) | `60` | Poll mode only; must be ≥ 1. |
| `hotkey` | string | none | `global-hotkey` syntax, e.g. `"ctrl+alt+KeyW"`. Sends `hotkey`. |
| `accepts_files` | bool | `false` | Files dropped on the notch go to this plugin while its page is open. |
| `page_size` | `[width, height]` points | panel size | Panel grows to this while the page is open (kept inside the monitor). |
| `requires` | array of strings | `[]` | Python plugins: pip requirements the program imports (`"pygame-ce"`, `"requests>=2"`). Lines of a `requirements.txt` beside `plugin.toml` count too. Missing ones are offered for install with pip into `%LOCALAPPDATA%\Fenn\plugin-libs\<id>`, which is put first on the plugin's `PYTHONPATH`. Only for plugins started with Python (`python`, `py`, `python3`, `pythonw`; not a program inside the folder). An undeclared package is still offered when a `No module named 'x'` line appears on stderr. Not known to Fenn 0.4.0 and older (unknown key). |
| `description`, `author`, `version` | string | `""` | Information only (logs, marketplace). |

## 3. Environment variables

Set for every run (live process or each poll run):

| Variable | Value |
|---|---|
| `FENN_PLUGIN_ID` | the manifest `id` |
| `FENN_PLUGIN_DIR` | the plugin folder (also the working directory) |
| `FENN_DATA_DIR` | `%APPDATA%\Fenn\plugin-data\<id>`, created by Fenn. Persist everything here. |
| `FENN_PROTOCOL` | `1` |
| `FENN_VERSION` | Fenn's version, e.g. `0.5.0` |
| `FENN_MODE` | `live` or `poll` |
| `FENN_THEME` | `dark` or `light` |
| `FENN_ACCENT` | accent color `#RRGGBB` |
| `FENN_EVENT` | poll mode only, when a run was caused by an event: that message as JSON |
| `NOOK_PLUGIN_ID`, `NOOK_PLUGIN_DIR`, `NOOK_DATA_DIR`, `NOOK_PROTOCOL`, `NOOK_VERSION`, `NOOK_MODE`, `NOOK_THEME`, `NOOK_ACCENT`, `NOOK_EVENT` | the same values again, for plugins written for Nook. New code reads `FENN_*`. |
| `PYTHONUNBUFFERED`, `PYTHONIOENCODING` | `1`, `utf-8` |
| `PYTHONPATH` | `%LOCALAPPDATA%\Fenn\plugin-libs\<id>` first, when Fenn installed packages for the plugin (see `requires`) |
| `PATH` | Fenn's runtime folder first, when `run` uses the Python or Node copy Fenn downloaded (see §9) |

The process gets no console window (`CREATE_NO_WINDOW`).

## 4. Plugin → Fenn (stdout)

| `type` | Fields | Effect |
|---|---|---|
| `tile` | `view` (node, required) | Replaces the tile content. |
| `page` | `view` (node, required), `actions` (optional array) | Replaces the page. Once a page has been sent, clicking the tile (outside your controls) opens it. |
| `badge` | `badge` (object or `null`, required) | What the collapsed pill shows for you; `null` clears it. |
| `active` | `active` (bool, required) | Lights the tile with the accent gradient. |
| `open_page` | | Opens your page (if the panel is open). |
| `close_page` | | Closes your page. |
| `show` | | Opens the panel, pinned, on your page. Use for alerts, sparingly. |
| `copy` | `text` (string, required) | Puts text on the clipboard. |
| `open` | `target` (string, required) | Opens a URL, file or folder with the default app. |
| `log` | `message` (required), `level` (`debug`/`info`/`warn`/`error`, default info) | Writes to Fenn's log. |

**Page actions**: `[{ "id": "refresh", "icon": "arrow-clockwise", "tooltip": "Refresh" }]`. `id` and `icon` required. Round buttons in the page header, laid out right to left; a click sends `event` with that `id`, `kind: "click"`.

**Badges** (`kind` is the tag):

| Badge | Fields | Shows |
|---|---|---|
| `{"kind":"ring","progress":0.4,"label":"12:00"}` | `progress` 0..1 required, `label` optional | Ring + label replacing the pill's clock (only the first ring among all modules shows). |
| `{"kind":"glyph","icon":"bell"}` | `icon` required | Small filled icon on the right of the pill. |
| `{"kind":"pulse"}` | | Pulsing accent dot: something arrived. |

## 5. Fenn → plugin (stdin, live mode)

| `type` | Fields | When |
|---|---|---|
| `hello` | `protocol`, `fenn_version` (and the same value as `nook_version`, for old plugins), `plugin_id`, `data_dir`, `theme: {dark, accent}` | First message after start. |
| `layout` | `target` (`tile`/`page`), `size` (`small`/`wide`/`large` for tiles, `page` for pages), `width`, `height` (points) | When the tile or page is first drawn and whenever its size changes. Re-sent after a restart. |
| `theme` | `dark`, `accent` | The user changed theme or accent. |
| `event` | `id`, `kind`, `value` (optional) | A control or page action was used. See §6. |
| `tile_click` | | The tile was clicked outside your controls (if you have a page, it also opens). |
| `page_open` / `page_close` | | Your page appeared / stopped being drawn (closed, another page opened, or the panel collapsed). |
| `hotkey` | | The manifest `hotkey` was pressed. |
| `files` | `paths` (array of strings) | Files dropped while your page is open (`accepts_files = true`). |
| `dragged` | `paths`, `result`, `error` (optional) | The files of a node with `drag` were dragged out. `result`: `copied`, `moved`, `linked`, `cancelled` (also a drop back onto Fenn) or `error`. |
| `shutdown` | | Fenn is quitting, reloading or replacing the plugin. Save now; the process is killed 0.4 s later. |

Ignore unknown `type`s and unknown event ids: future versions add more.

## 6. Event payloads by control

`{"type":"event","id":"<control id>","kind":"<kind>","value":<value>}`

| Source | `kind` | `value` |
|---|---|---|
| `button`, page action | `click` | absent |
| `list` item | `click` | absent; `id` is the **item's** id |
| `toggle` | `change` | `true` / `false` (new state) |
| `slider` | `change` while dragging, `commit` on release | number (snapped to `step`, clamped to min..max) |
| `input` | `submit` on Enter; also `change` on every edit if `live: true` | string (current text) |
| `chips` | `change` | `{"index": 2, "label": "Week"}` |
| `canvas` with an `id` | `click` | `{"x": 31, "y": 12}` in canvas points from its top left |
| `canvas` with an `id` and `"keys": true` | `key` | `{"key": "Up", "repeat": false, "shift": false}`. Named by physical position (WASD works on any layout), e.g. `Up Down Left Right Space Enter Escape Tab Backspace`, `A`–`Z`, `0`–`9`, `F1`. Presses with Ctrl or Alt are not sent. |

## 7. Live mode lifecycle

1. Fenn starts `run` in the plugin folder and sends `hello`.
2. You print `tile` (and `page`, `badge` ... as needed) whenever state changes.
3. Fenn sends `layout`, `event`, `theme`, `page_open/close`, `hotkey`, `files`, `dragged` as they happen.
4. On quit/reload/update Fenn sends `shutdown`, closes stdin, waits 0.4 s, then kills the process.
5. If the process exits on its own, Fenn restarts it after 2 s, up to 3 times within 60 s; after that the tile shows *Stopped · click to restart* with the error and last stderr lines on hover. A user click restarts it.

stdin closing (EOF) means Fenn is gone: exit.

## 8. Poll mode lifecycle

1. Fenn runs `run` to completion with stdin closed; you print a tree and exit.
2. Output may be **one JSON document** (pretty-printed is fine) or **one message per line**.
3. Fenn waits `interval` seconds, or until an event arrives (click, submit, `tile_click`, `hotkey`, `page_open`...), then runs again with that message in `FENN_EVENT`.
4. A run that takes over **30 s** is killed and counts as failed. A non-zero exit with empty stdout shows the last stderr line as the error. Poll plugins are never marked Stopped; they simply run again next time.
5. `theme`, `layout` and `hello` do not trigger a run; they only change the environment of the next one.

PowerShell output: `ConvertTo-Json -Depth 20 -Compress` (default depth 2 flattens nested views), `[Console]::OutputEncoding = [Text.Encoding]::UTF8`, wrap child lists in `@(...)`.

## 9. Discovery, dev mode and installs

- Search order: `%APPDATA%\Fenn\plugins\*`, `plugins\*` next to `fenn.exe`, then every folder in `FENN_PLUGIN_PATH` (`;`-separated, read from Fenn's own environment, so restart Fenn after setting it). Each subfolder with a `plugin.toml` is a plugin (one level deep). Hidden folders (starting with `.`) are skipped. The first plugin with a given id wins; later ones are logged and skipped.
- **Nook folders**: on its first start (no `%APPDATA%\Fenn\config.toml` yet) Fenn moves `%APPDATA%\Nook` to `%APPDATA%\Fenn`, plugins and plugin data included. `%APPDATA%\Nook\plugins` is not searched after that, and there is no `NOOK_PLUGIN_PATH` or `NOOK_PLUGIN_DEV`.
- **Dev mode** (Settings → Advanced → *Plugin dev mode*, or `FENN_PLUGIN_DEV=1`, or `--plugin-dev`): saving any file in a plugin folder (two levels deep; `node_modules`, `__pycache__` and dotfiles ignored) restarts the plugin and re-reads `plugin.toml`; new plugin folders load and removed ones unload within a second.
- **Install links** (the website's *Install in Fenn* button): `fenn://install?example=<id>` for the examples built into Fenn (counter, todo, disk-space, analog-clock), or `fenn://install?repo=<owner>/<name>&ref=<branch or commit>&path=<folder>&id=<id>` for a public GitHub repository. `nook://` links work the same. GitHub installs show a card on Fenn's Plugins page (name, source, the exact `run` command, whether Fenn's review team approved that repository folder and commit) and download nothing until the user clicks Install. The plugin unpacks into `%APPDATA%\Fenn\plugins\<id>`, replacing any existing folder with that id, and loads without a restart. `plugin.toml`'s id must equal the link's `id`. Data in `FENN_DATA_DIR` is kept. Limits: 50 MB download, 100 MB and 2000 files unpacked.
- **Dropped archives**: a `.zip` or `.7z` dropped on the notch (or its Plugins page) installs every folder inside that has a `plugin.toml`, so one archive can hold a bundle.
- **Runtimes**: if `run[0]` is `python`, `python3`, `pythonw`, `py`, `node`, `npm` or `npx` and the PC has none on `PATH` (Python's Microsoft Store alias doesn't count), installing the plugin first downloads a private copy (Python 3.13 embeddable from python.org, Node LTS from nodejs.org, checksum-verified) into `%LOCALAPPDATA%\Fenn\runtimes`. A runtime on `PATH` always wins. Plugins only found through `FENN_PLUGIN_PATH` are never installed, so they get no runtime download.
- **Plugin count**: without Fenn Pro, `%APPDATA%\Fenn\plugins` holds 5 plugins; updates of an installed one always work, and folders in `FENN_PLUGIN_PATH` don't count.
- **Removing** a plugin (Plugins page) moves its folder to the Recycle Bin and deletes its `plugin-libs` packages; `FENN_DATA_DIR` is kept. An update also recycles the old folder.
- Flags for screenshots and testing: `--pinned` (start open), `--page=plugin:<id>` (open on your page).
