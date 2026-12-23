# DeepSeek in Chrome (`dsh-chrome-extension-bridge`)

Full agentic browser automation and Side Panel companion for **DeepSeek Harness (`>=0.3.0`)**, built with a custom **Chrome Manifest V3 Extension**, **Chrome DevTools Protocol (`chrome.debugger`)**, local WebSocket bridge (`127.0.0.1:18792`), **40-tool MCP server (`chrome_ext`)**, deterministic **`route-priority-scale` + fallback router**, and bundled Agent Skill.

## Capabilities

- **Chrome DevTools Protocol (`chrome.debugger`):**
  - `isTrusted: true` mouse clicks, typing, keyboard shortcuts, and iframe interaction
  - `chrome_upload_file` — attach local files/images/videos directly to `<input type="file">` (e.g. YouTube Studio, Canva, web forms) without OS file dialogs
  - `chrome_drag` & `chrome_hover` — drag canvas layers, sliders, crop handles, and open hover dropdowns; `trusted:false` falls back to DOM pointer/mouse events
- **Advanced browser APIs (v2.1):**
  - `chrome_cookies` — list/get/set/remove/clear/transfer/import cookies, including httpOnly attributes and session transfer without repeating login
  - `chrome_clipboard` — read/write/clear text, HTML, long text, or images via MV3 offscreen document
  - `chrome_network_rules` — declarativeNetRequest policy: tracker/ad blocking (24 domains), optional heavy-image blocking, custom block/allow domains, dynamic→session rule fallback
  - `chrome_script` — fast `chrome.scripting` DOM extract/query/highlight/clear_highlights/inject_css without debugger attach; traverses open Shadow DOM
  - `chrome_navigation_events` + `chrome_wait_navigation` — webNavigation ring buffer/waiters for SPA route changes, redirects, and iframes
  - `chrome_alarms` — periodic/retry triggers with event buffer and wait
  - `chrome_sessions` — recently closed tabs/windows, restore, devices
  - `chrome_compress_image` + automatic screenshot compression via offscreen canvas
- **`route-priority-scale` + fallback (`chrome_route`):** deterministic descending-priority routing across P0 scripting DOM (100) → P1 extension API (95) → P2 CDP trusted (90) → P3 DOM overlay (65) → P4 tab API (55) → P5 soft fallback (35). First success wins; errors/timeouts fall through to the next candidate and every attempt is reported. `chrome_status` exposes the active scale and all intents so models are never confused about which route to use.
- **Full Browser Surface:** Tabs, tab groups, bookmarks, browsing history, downloads, notifications, screenshots, DOM snapshot/extraction, JS execution, and Native Messaging host (`com.deepseek.harness.chrome`).
- **Minimal Side Panel UI:** Live chat with DeepSeek Harness sessions, model switcher, active page title header, live connection indicator, and stop/execute controls directly inside Chrome (`Cmd+Shift+Y` / `Alt+Shift+Y`).
- **Bundled Agent Skill:** `skills/deepseek-in-chrome/SKILL.md` teaches DeepSeek Harness models how to drive Chrome cleanly via `mcp__chrome_ext__*`.

## Installation

### 1. Install the bundle

Requires Node.js and DSH `>=0.3.0`. Install the bridge package from this repository's subdirectory into your DSH profile:

```bash
dsh plugin --profile web add 'git+https://github.com/fadhriza/dsh-plugin.git#bridge-v2.1.0&path:/dsh-chrome-extension-bridge'
```

The bundle declares its Host plugin and MCP server in [`cordis.patch.yml`](./cordis.patch.yml). The Host uses port `18792`; the generated stdio MCP entry starts the bundled server from the installed package, so the DSH process's working directory does not have to be this repository. Restart the profile after installation. Loading the Chrome extension below is a separate step and is not performed by DSH.

For manual installations, run `./install.sh`, then merge the paths in [`cordis.patch.example.yml`](./cordis.patch.example.yml) into the DSH configuration, replacing `$HOME` and the Node path as needed. The manual install also copies the Agent Skill. The bundle does not register that skill automatically.

### 2. Load the Chrome Extension (Unpacked)

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `chrome-extension/` folder inside this directory.
4. Click the **DeepSeek in Chrome** toolbar icon (or press `Cmd+Shift+Y` on macOS / `Alt+Shift+Y` on Windows/Linux) to open the Side Panel.

## Architecture

- `index.mjs` + `ws-server.mjs` — DeepSeek Harness Cordis Host plugin listening on loopback `ws://127.0.0.1:18792`.
- `chrome-mcp-server.mjs` — Zero-dependency stdio MCP server exposing 40 `mcp__chrome_ext__*` tools.
- `chrome-native-host.mjs` — Optional Chrome Native Messaging host (`com.deepseek.harness.chrome`).
- `chrome-extension/` — Complete Manifest V3 Chrome Extension (background service worker, CDP module, content overlay, side panel).
- `skills/deepseek-in-chrome/SKILL.md` — Agent skill installed into `~/.dsh/skills/deepseek-in-chrome/`.

## License

MIT
