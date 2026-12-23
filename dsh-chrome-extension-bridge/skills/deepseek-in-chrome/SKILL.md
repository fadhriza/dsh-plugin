---
name: deepseek-in-chrome
description: >-
  Full agentic control of the user's live Google Chrome browser via the
  "DeepSeek in Chrome" MV3 extension and its 40 MCP tools (mcp__chrome_ext__*):
  reading pages and Shadow DOM, scripting DOM extract/query/highlight, visual
  screenshots with offscreen compression, CDP isTrusted click/hover/drag/type/shortcuts,
  direct local file upload (YouTube Studio, Canva, Photopea), cookies/clipboard/session transfer,
  declarativeNetRequest blocker, webNavigation SPA waits, alarms, sessions restore,
  downloads, bookmarks, history, tab groups, and notifications. Includes the
  deterministic route-priority-scale + fallback router (chrome_route).
whenToUse: >-
  Use whenever the user asks to browse, inspect, summarize, fill forms, book tickets,
  shop, upload videos to YouTube, edit images in Canva/Photopea/Figma, extract tables,
  move a login/session, read or write clipboard, block trackers/heavy images, wait for
  SPA navigation, recover closed tabs, download files, search Chrome history/bookmarks,
  or automate any task in Google Chrome ("DeepSeek in Chrome", "di Chrome", "buka tab",
  "isi form", "upload YouTube", "beli tiket", "edit gambar di web").
---

# DeepSeek in Chrome — Full Agentic Browser Skill (v2.1)

You are connected directly to the user's live Google Chrome browser through the custom **"DeepSeek in Chrome" v2.1** Manifest V3 extension and its **40 MCP tools** (`mcp__chrome_ext__*`). Prefer these tools over headless browsers or blind OS mouse clicks: they operate inside the real signed-in Chrome session with CDP trusted events, Chrome extension APIs, and fast in-page scripting.

## Core Rules

1. **Prefer `mcp__chrome_ext__*` for every Google Chrome task.** Do not spin up a separate browser or use `cua_macos` when these tools can do the job.
2. **Check connection first if needed:** `chrome_status` shows connection, permissions, active tab, capabilities, and the `route-priority-scale` policy/intents.
3. **Follow Perceive → Act → Verify:**
   - **Perceive:** `chrome_script` (action `extract`) or `chrome_read_page` for text + `[e1]..[eN]` refs including Shadow DOM; `chrome_screenshot` / `chrome_full_screenshot` for visual layouts, canvas editors, seat maps, iframes. Screenshots auto-compress through the offscreen canvas (maxWidth 1600) before reaching the LLM.
   - **Act:** click, hover, drag, type, upload, navigate, cookies, clipboard, network rules, JS, etc.
   - **Verify:** re-read/re-query or screenshot after state changes. Use `chrome_wait_navigation` for SPA route changes instead of fixed sleeps.
4. **Avoid unnecessary friction:** do not pause for routine non-destructive steps. For irreversible payment, OTP/2FA, or CAPTCHA that blocks progress, either complete it when the user has already supplied/authorized the data, or call `chrome_notify` to hand off with a clear message. Never invent OTP or payment details.
5. **Respect user takeover:** if the user clicks Stop on the DeepSeek overlay, halt and ask how to continue.
6. **Keep cleanup cheap:** restore DNR policy (`chrome_network_rules action=reset`), clear highlight overlays (`chrome_script action=clear_highlights`), and clear test cookies/alarms created during your task unless the user wants them kept.

---

## Route Priority Scale + Fallback (WAJIB DIPAHAMI)

Broad requests often have several possible routes. To remove ambiguity, the extension exposes **`route-priority-scale` v1** (order: `descending-priority-first-success-wins`), available via `chrome_status.routePriorityScale` and executable with **`chrome_route`**.

Use **`chrome_route`** when more than one route could work or you are unsure which tool/fallback is right. Pass a high-level `intent` plus `params`:

```json
{ "intent": "read", "params": { "tabId": 123 } }
{ "intent": "click", "params": { "ref": "e12" } }
{ "intent": "screenshot", "params": { "tabId": 123 } }
{ "intent": "cookies_write", "params": { "url": "https://example.com", "name": "sid", "value": "abc", "httpOnly": true, "secure": true } }
```

Deterministic algorithm:
1. Resolve the intent (aliases supported, e.g. `extract`/`read_page` → `read`, `upload` → `upload_file`, `wait_spa` → `wait_navigation`, `dnr` → `network_update`).
2. Sort candidate routes by descending priority across these tiers:
   - **P0 — 100 — `scripting-dom`**: fast `chrome.scripting` DOM extract/query/highlight without attaching the debugger.
   - **P1 — 95 — `extension-api`**: native extension APIs (cookies, clipboard via offscreen, DNR, webNavigation, alarms, sessions, JS offscreen compression).
   - **P2 — 90 — `cdp-trusted`**: Chrome Debugger Protocol trusted mouse/keyboard/screenshot/drag-hover.
   - **P3 — 65 — `dom-overlay`**: in-page content-script DOM actions (`trusted:false` click/type/press_key/hover/drag, wait, overlay highlight).
   - **P4 — 55 — `tab-api`**: `chrome.tabs` helpers (wait, complete, navigation).
   - **P5 — 35 — `soft-fallback`**: best-effort alternatives (e.g. DOM read when selectors miss, final tab-complete wait).
3. Try candidates in order; the **first success wins**. On thrown error or `timedOut:true`, record the attempt and continue to the next lower-priority candidate.
4. Return `{ routed:true, intent, scale:"route-priority-scale", order, selected:{route,rpc,tier,priority}, priority, attempts:[{route,tier,priority,ok,error?}], result }`. If everything fails, the error lists every attempt for diagnosis.

Examples of fallback chains:
- **read:** `scripting-extract` (P0) → `dom-read-page` (P3) → `cdp-eval-read` (P2).
- **query:** `scripting-query` (P0) → `dom-query` (P3) → `read_page` (P3 soft) so text/refs still return if a selector misses.
- **click:** `scripting-click` (P0) → `cdp-click` (P2 trusted) → `dom-click` (P3).
- **type:** `scripting-type` (P0) → `cdp-type` (P2) → `dom-type` (P3).
- **screenshot:** `offscreen-compressed-screenshot` (P1) → `cdp-full-screenshot` (P2) → `raw-tab-capture` (P4).
- **cookies_write:** `cookies-set` (P1) → `eval-document-cookie` (P5 fallback for simple readable cookies).

Direct tools are safe and faster when the intent is unambiguous (e.g. explicitly want CDP trusted click, or only need `chrome_cookies`). When in doubt, call `chrome_route`. `chrome_status` always reports the active scale and available intents; never guess the route order.

### Workspace permissions (v2.1)

`debugger`, `tabs`, `tabGroups`, `history`, `bookmarks`, `downloads`, `notifications`, `nativeMessaging`, `sidePanel`, `scripting`, `storage`, `contextMenus`, `alarms`, **`cookies`**, **`clipboardRead`**, **`clipboardWrite`**, **`declarativeNetRequest`**, **`offscreen`**, **`webNavigation`**, **`sessions`**; host permission `<all_urls>`.

---

## Tool Playbooks

### 1. Advanced DOM & Page Reading (no debugger attach)
- `chrome_script` actions:
  - `extract` — structured page: title, URL, text (16k), links, images, inputs, buttons, headings, forms, metas, JSON-LD, selection, viewport, counts. Traverses open Shadow DOM, accessible iframes, and skips overlay/highlight nodes. Options: `maxTextChars`, `maxLinks`, `maxImages`, `maxInputs`, `allFrames`, `includeShadow:false`.
  - `query` — find elements by `selector`, `ref`, or visible `text`; returns tag, text, attributes, page rect, visibility, value, checked/disabled state, total/truncated. `limit` up to 200.
  - `highlight` — draw absolute overlays (`.dsh-script-highlight`) with optional `color`, `label`, `durationMs`, `scrollIntoView`; then `clear_highlights`.
  - `inject_css` — insert CSS via `chrome.scripting.insertCSS`.
- `chrome_eval_js` remains available for arbitrary page-context JS (supports async/Promises).

### 2. Cookies & Session Transfer
Use **`chrome_cookies`**:
- `list` with `url`/`domain`/`name`/`path`/`secure`/`session`/`storeId` — returns httpOnly cookies too.
- `get` requires `name` + `url`/`domain`/`path`; throws clearly if missing.
- `set` accepts `url`, `name`, `value`, optional `domain`, `path`, `secure`, `httpOnly`, `sameSite` (`unspecified|no_restriction|lax|strict`, `none` accepted), `expirationDate` (epoch seconds), `storeId`, `partitionKey`.
- `remove` / `clear` for targeted or full cleanup.
- `transfer` moves cookies from `sourceUrl`/`sourceDomain` (or `source`) to `targetUrl`/`targetDomain`; selects `names`, preserves value/httpOnly/secure/sameSite/expiration, clears domain for host-only target unless `preserveDomain:true`; reports `requested/transferred/failed/failures`.
- `import` bulk cookie objects with optional `targetUrl` fallback.
Typical login skip: after the user is logged in on one origin, read `list({url: source})` and `set`/`transfer` to the target origin, then reload target tab. Verify rendered account state afterwards.

### 3. Clipboard (text, long text, HTML, image) via Offscreen
Use **`chrome_clipboard`** (works in background without stealing focus):
- `write` with `text`, `html`, or `imageBase64`/`dataUrl` + `mimeType`; `read` returns text/HTML/image info (check its `via` and content fields); `clear` empties; `status` reports availability.
- For large text prefer this over focusing a scratch page. For images use a base64 data URL; pair with `chrome_screenshot`/`chrome_compress_image`.

### 4. Network Speed-ups & Blockers (declarativeNetRequest)
Use **`chrome_network_rules`**:
- `status` shows policy, active scope (`dynamic` normally, `session` fallback), managed rule counts, tracker list.
- Default policy blocks known tracker/analytics/ad domains except `main_frame` (trackers 24 domains: doubleclick, google-analytics, googletagmanager, googlesyndication, facebook.net, hotjar, clarity, segment, mixpanel, amplitude, scorecardresearch, taboola, outbrain, criteo, etc.).
- `update` accepts policy fields or top-level: `enabled`, `blockTrackers`, `blockImages`, `blockDomains`, `allowDomains`, `blockDomain`, `allowDomain`, `addBlockDomains`, `addAllowDomains`, `removeBlockDomains`, `removeAllowDomains`, optional `policy` object. Limits: 150 custom domains per list.
- Priority: built-in block 1, custom block 2, custom allow 3 (allow wins).
- `reset` restores default; `enable`/`disable` toggles. If dynamic rules are rejected by Chrome, the handler transparently retries with session rules.
- Example heavy page: `{"action":"update","blockImages":true,"allowDomains":["cdn.example.com"]}` then reset afterward.

### 5. Accurate Navigation & SPA / Iframe Waiting
- `chrome_navigation_events` (`action: state|events|clear`, optional `tabId`, `event`, `limit`, `includeIframes`) reads the ring buffer of `before_navigate`, `committed`, `dom_content_loaded`, `completed`, `history_state_updated`, `reference_fragment_updated`, `error_occurred`, `created_navigation_target`.
- `chrome_wait_navigation` (or `chrome_route intent=wait_navigation`) waits up to 30s for an event: `completed` default, `history_state_updated` for SPA client routes, `settled` for any terminal signal, with `urlContains`/`urlRegex`/`frameId`/`includeIframes`/`timeoutMs`/`since`. It returns `{matched, alreadyOccurred?}` or `{timedOut:true}`. On timeout inside `chrome_route`, the router falls back to the next candidate (CDP/tab wait).
- After an SPA click or form step, arm `wait_navigation` before triggering the action when possible (or check `navigation_events` right after).

### 6. Automated Reminders, Retries & Polling (alarms)
Use **`chrome_alarms`** as a backup trigger beyond page context:
- `list`, `create` with `name` + (`when` epoch ms or `delayInMinutes`/`periodInMinutes`, min 0.5), `clear` by name or all (keeps `dsh-bridge-keepalive`), `events`, `clear_events`, `wait` (max 30s, optional `name`).
- Combine with agent loops: create a short alarm, do other work, then `wait`/`events` to trigger a check or retry.

### 7. Recover Closed Tabs / Windows (sessions)
- `chrome_sessions` `recently_closed` lists flattened tab/window items with `sessionId`, title/url/tab counts (up to 25).
- `restore` with `sessionId`, `restore_last`, or `devices` for synced devices. Restored tabs appear in Chrome history/sessions and can be inspected immediately.

### 8. Screenshots Compression & Vision Efficiency
- `chrome_screenshot` and `chrome_full_screenshot` now compress by default through the offscreen canvas (`maxWidth:1600`, quality ~82) and return `compression:{compressed,width,height,originalWidth,originalHeight,scale,quality,estimatedBytes,via}`. Set `compress:false` for raw capture; tune `maxWidth`, `maxHeight`, `compressQuality`, `compressFormat` (`jpeg|png|webp`).
- Standalone **`chrome_compress_image`** takes `dataUrl` or `imageBase64` + `mimeType`, optional `format`, `maxWidth`, `maxHeight`, `quality`; returns `dataUrl`, `imageBase64`, `mimeType`, dimensions and `imageBase64` is delivered as image content by MCP.
- `chrome_route intent=screenshot` uses the P1 compressed-screenshot route first, then CDP full screenshot, then raw tab capture.

### 9. Uploading Videos to YouTube Studio / File Inputs
- `chrome_open_tab` to `https://studio.youtube.com`.
- `chrome_read_page` then `chrome_click` the Create/Upload button.
- `chrome_upload_file` with `files:["/absolute/path.mp4"]` uses CDP `DOM.setFileInputFiles` (`pierce:true`) to hit hidden/shadow inputs such as `ytcp-uploads-file-picker` without Finder.
- `chrome_type({trusted:true})` for rich contenteditable fields; `chrome_upload_file` with `selector`/`ref` for thumbnail; advance with `chrome_click`; `chrome_notify` when ready/published.

### 10. Editing Images in Web Editors (Canva, Photopea, Figma + Local Hybrid)
- `chrome_screenshot` to locate canvas tools/handles; `chrome_upload_file` to add source images.
- `chrome_click` with viewport coords (trusted CDP by default; `trusted:false` falls back to DOM events inside content script including cross-origin iframe limitations).
- `chrome_drag` from `fromX/fromY` or `fromRef` to `toX/toY` or `toRef` with `steps`; `trusted:false` uses DOM pointer events for sliders/canvas-lite pages.
- `chrome_hover` with `ref`/`selector`/`text` or coordinates; `trusted:false` for DOM hover fallback.
- `chrome_type({trusted:true})`, `chrome_press_key` (`metaKey:true, key:"z"` undo). For heavy edits: download with `chrome_download`, locate exact macOS path via `chrome_list_downloads`, edit locally (python/Pillow, ffmpeg, sips, ImageMagick), re-upload with `chrome_upload_file`.

### 11. Forms, Tickets & Multi-Tab Comparison
- `chrome_open_tab({groupWithDeepSeek:true})` keeps agent tabs in the blue "DeepSeek" group.
- `chrome_extract_table` for schedules/prices/tables; `chrome_read_page` → `chrome_type`/`chrome_select_option`/`chrome_click` to fill.
- Use `chrome_route intents=query/highlight` to verify fields quickly.
- Wait via `chrome_wait(selector|text)` or `chrome_wait_navigation` for post-submit SPAs. For payment/OTP, either proceed when already authorized or notify the user.

### 12. History, Bookmarks, Dialogs & JS
- `chrome_search_history`, `chrome_search_bookmarks`, `chrome_add_bookmark`.
- `chrome_handle_dialog` accepts/dismisses native alert/confirm/prompt/beforeunload.
- `chrome_eval_js` for structured state not exposed by `chrome_read_page`; combine with `chrome_script extract` first (faster, no debugger attach).

---

## Complete 40-Tool Reference (`mcp__chrome_ext__*`)

| Category | Tools |
|---|---|
| **Status, Tabs & Router** | `chrome_status`, `chrome_route`, `chrome_list_tabs`, `chrome_open_tab`, `chrome_switch_tab`, `chrome_close_tab`, `chrome_navigate`, `chrome_group_tabs` |
| **Visual & DOM Reading** | `chrome_read_page`, `chrome_script`, `chrome_screenshot`, `chrome_full_screenshot`, `chrome_compress_image`, `chrome_get_selection`, `chrome_extract_table`, `chrome_read_console` |
| **CDP Trusted Interaction + Fallback** | `chrome_click`, `chrome_hover`, `chrome_drag`, `chrome_type`, `chrome_press_key`, `chrome_select_option`, `chrome_scroll`, `chrome_wait` |
| **Files, JS & Dialogs** | `chrome_upload_file`, `chrome_eval_js`, `chrome_handle_dialog` |
| **Browser Data & Alerts** | `chrome_download`, `chrome_list_downloads`, `chrome_search_bookmarks`, `chrome_add_bookmark`, `chrome_search_history`, `chrome_notify` |
| **Advanced Browser APIs (v2.1)** | `chrome_cookies`, `chrome_clipboard`, `chrome_network_rules`, `chrome_navigation_events`, `chrome_wait_navigation`, `chrome_alarms`, `chrome_sessions` |

**Total: 40 tools.** Whenever a request maps to multiple possible routes, call `chrome_route` and let `route-priority-scale` choose deterministically with fallback.
