#!/usr/bin/env node
/**
 * Zero-dependency MCP stdio server exposing 40 Advanced Agentic Chrome browser tools
 * (`mcp__chrome_ext__*`) backed by the custom "DeepSeek in Chrome" MV3 Extension
 * (Chrome Debugger CDP + scripting/cookies/clipboard/DNR/webNavigation/alarms/sessions/offscreen)
 * through the local DeepSeek Harness Bridge (http://127.0.0.1:18792/rpc).
 */

import { createInterface } from 'node:readline'

const BRIDGE_URL = process.env.DSH_CHROME_BRIDGE_URL || 'http://127.0.0.1:18792'

const TOOLS = [
  {
    name: 'chrome_status',
    description: 'Check connection status, capabilities, declared permissions, route-priority-scale policy/intents, active tab title/URL, and window/tab counts of the "DeepSeek in Chrome" extension.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    rpcMethod: 'status',
  },
  {
    name: 'chrome_list_tabs',
    description: 'List all open tabs across Google Chrome windows with tabId, windowId, title, url, active, pinned, and groupId.',
    inputSchema: {
      type: 'object',
      properties: {
        currentWindowOnly: { type: 'boolean', description: 'Only list tabs in the currently focused Chrome window.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'list_tabs',
  },
  {
    name: 'chrome_open_tab',
    description: 'Open a URL in a new Google Chrome tab, optionally grouping it into the blue "DeepSeek" tab group.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open (e.g. https://...).' },
        active: { type: 'boolean', description: 'Focus the new tab immediately (default true).' },
        groupWithDeepSeek: { type: 'boolean', description: 'Add tab into the blue "DeepSeek" tab group (default true).' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    rpcMethod: 'open_tab',
  },
  {
    name: 'chrome_switch_tab',
    description: 'Switch focus to an existing Chrome tab by tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
    rpcMethod: 'switch_tab',
  },
  {
    name: 'chrome_close_tab',
    description: 'Close a Chrome tab by tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
    rpcMethod: 'close_tab',
  },
  {
    name: 'chrome_navigate',
    description: 'Navigate the active or target Chrome tab to a URL, or perform history navigation (back, forward, reload).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Optional tabId; defaults to active tab.' },
        url: { type: 'string', description: 'Destination URL.' },
        action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: 'Navigation action (default goto).' },
        waitForLoad: { type: 'boolean', description: 'Wait for page load completion (default true).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'navigate',
  },
  {
    name: 'chrome_screenshot',
    description: 'Capture a live screenshot of the visible Chrome tab viewport and return the image directly. By default the offscreen canvas compresses it (maxWidth 1600) before sending to the LLM; set compress=false to keep the raw capture.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Optional tabId; activates tab before capture if specified.' },
        format: { type: 'string', enum: ['png', 'jpeg'], description: 'Image format (default jpeg).' },
        quality: { type: 'integer', minimum: 20, maximum: 100, description: 'JPEG quality (default 82).' },
        compress: { type: 'boolean', description: 'Compress through offscreen canvas before returning (default true).' },
        maxWidth: { type: 'integer', description: 'Compression max width in pixels (default 1600; 0 = unlimited).' },
        maxHeight: { type: 'integer', description: 'Compression max height in pixels (default 0 = unlimited).' },
        compressQuality: { type: 'integer', minimum: 20, maximum: 100, description: 'Compression quality (defaults to quality).' },
        compressFormat: { type: 'string', enum: ['jpeg', 'png', 'webp'], description: 'Optional output format after compression.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'screenshot',
    returnsImage: true,
  },
  {
    name: 'chrome_full_screenshot',
    description: 'Capture a full-page scrolling screenshot via Chrome Debugger Protocol (CDP) beyond the visible viewport, then compress it through the offscreen canvas before sending to the LLM (compress=false keeps raw).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        format: { type: 'string', enum: ['png', 'jpeg'] },
        quality: { type: 'integer', minimum: 20, maximum: 100 },
        fullPage: { type: 'boolean', description: 'Capture beyond viewport (default true).' },
        compress: { type: 'boolean', description: 'Compress through offscreen canvas before returning (default true).' },
        maxWidth: { type: 'integer', description: 'Compression max width in pixels (default 1600; 0 = unlimited).' },
        maxHeight: { type: 'integer', description: 'Compression max height in pixels (default 0 = unlimited).' },
        compressQuality: { type: 'integer', minimum: 20, maximum: 100 },
        compressFormat: { type: 'string', enum: ['jpeg', 'png', 'webp'] },
      },
      additionalProperties: false,
    },
    rpcMethod: 'full_screenshot',
    returnsImage: true,
  },
  {
    name: 'chrome_read_page',
    description: 'Read structured readable text and a numbered interactive element map ([e1], [e2], ...) including Shadow DOM elements from the Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        maxTextChars: { type: 'integer', description: 'Max readable text characters (default 14000).' },
        maxElements: { type: 'integer', description: 'Max interactive elements to index (default 250).' },
        viewportOnly: { type: 'boolean', description: 'Only include elements currently visible in the viewport (default false).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'read_page',
  },
  {
    name: 'chrome_click',
    description: 'Click an element or coordinate on the Chrome tab using genuine Chrome Debugger isTrusted=true mouse events (supports left/right/middle click, double/triple click, canvas editors, iframes, and DOM refs [eN]).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        ref: { type: 'string', description: 'Element ref from chrome_read_page, e.g. "e12".' },
        selector: { type: 'string', description: 'CSS selector.' },
        text: { type: 'string', description: 'Visible button/link text substring.' },
        x: { type: 'number', description: 'Viewport X coordinate (ideal for canvas/iframe/seat maps).' },
        y: { type: 'number', description: 'Viewport Y coordinate.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
        doubleClick: { type: 'boolean' },
        tripleClick: { type: 'boolean' },
        trusted: { type: 'boolean', description: 'Use CDP isTrusted=true mouse input (default true).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'click',
  },
  {
    name: 'chrome_hover',
    description: 'Move the mouse cursor over an element or viewport coordinate via Chrome Debugger to reveal hover menus, tooltips, or player controls. Set trusted=false for DOM mouseover/mousemove fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        trusted: { type: 'boolean', description: 'Use CDP mouse move (default true); false uses DOM events.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'hover',
  },
  {
    name: 'chrome_drag',
    description: 'Smoothly drag and drop via Chrome Debugger from (fromX, fromY) or fromRef to (toX, toY) or toRef — ideal for sliders, crop handles, Canva/Photopea canvas layers, and kanban boards. Set trusted=false for DOM pointer-event fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        fromRef: { type: 'string' },
        fromSelector: { type: 'string' },
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toRef: { type: 'string' },
        toSelector: { type: 'string' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        steps: { type: 'integer', description: 'Interpolation steps (default 18).' },
        button: { type: 'string', enum: ['left', 'right'] },
        trusted: { type: 'boolean', description: 'Use CDP smooth drag (default true); false uses DOM pointer events.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'drag',
  },
  {
    name: 'chrome_type',
    description: 'Type or fill text into an input, textarea, contenteditable, or canvas text box (supports React/Vue DOM mode or trusted=true CDP Input.insertText for Google Docs, Canva, YouTube Studio, and iframes).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        ref: { type: 'string', description: 'Element ref from chrome_read_page.' },
        selector: { type: 'string', description: 'CSS selector.' },
        x: { type: 'number', description: 'Optional viewport X to click before trusted typing.' },
        y: { type: 'number', description: 'Optional viewport Y to click before trusted typing.' },
        text: { type: 'string', description: 'Text to enter.' },
        clear: { type: 'boolean', description: 'Clear existing text first (default true for DOM mode, false for trusted mode).' },
        pressEnter: { type: 'boolean', description: 'Press Enter / submit after typing (default false).' },
        trusted: { type: 'boolean', description: 'Use CDP Input.insertText trusted input (set true for Google Docs, Canva, Notion, rich editors, iframes).' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    rpcMethod: 'type',
  },
  {
    name: 'chrome_press_key',
    description: 'Dispatch a trusted keyboard key or shortcut via Chrome Debugger (Enter, Escape, Tab, ArrowDown, Backspace, or combos like metaKey+a/c/v/z).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        key: { type: 'string' },
        ctrlKey: { type: 'boolean' },
        metaKey: { type: 'boolean' },
        shiftKey: { type: 'boolean' },
        altKey: { type: 'boolean' },
        trusted: { type: 'boolean', description: 'Use CDP trusted key dispatch (default true).' },
      },
      required: ['key'],
      additionalProperties: false,
    },
    rpcMethod: 'press_key',
  },
  {
    name: 'chrome_select_option',
    description: 'Select an option in an HTML <select> dropdown by value or visible label.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        value: { type: 'string' },
        label: { type: 'string' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'select_option',
  },
  {
    name: 'chrome_scroll',
    description: 'Scroll the Chrome tab vertically or bring a specific ref/selector into view.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
        amount: { type: 'integer', description: 'Pixels to scroll (default 600).' },
        ref: { type: 'string', description: 'Scroll this element ref into center of view.' },
        selector: { type: 'string' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'scroll',
  },
  {
    name: 'chrome_wait',
    description: 'Wait for a CSS selector or text to appear on the Chrome tab, or wait a fixed duration in milliseconds.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        selector: { type: 'string' },
        text: { type: 'string' },
        timeoutMs: { type: 'integer', description: 'Max wait time in ms (default 8000).' },
        ms: { type: 'integer', description: 'Fixed sleep duration in ms (max 15000).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'wait',
  },
  {
    name: 'chrome_upload_file',
    description: 'Upload one or more local Mac files (videos, images, PDFs) directly into an <input type="file"> via Chrome Debugger DOM.setFileInputFiles — pierces Shadow DOM & hidden inputs (YouTube Studio, Canva, Photopea, forms) without opening Finder.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Absolute local file paths on macOS (e.g. ["/Users/.../video.mp4"]).',
        },
        ref: { type: 'string', description: 'Optional element ref from chrome_read_page.' },
        selector: { type: 'string', description: 'Optional CSS selector; auto-discovers <input type="file"> (including Shadow DOM) if omitted.' },
      },
      required: ['files'],
      additionalProperties: false,
    },
    rpcMethod: 'upload_file',
  },
  {
    name: 'chrome_eval_js',
    description: 'Evaluate a JavaScript expression inside the target webpage context via Chrome Debugger Runtime.evaluate (supports async/Promises and returns JSON value).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        expression: { type: 'string', description: 'JavaScript expression to evaluate in the page.' },
      },
      required: ['expression'],
      additionalProperties: false,
    },
    rpcMethod: 'eval_js',
  },
  {
    name: 'chrome_handle_dialog',
    description: 'Accept or dismiss a native browser JavaScript dialog (alert, confirm, prompt, beforeunload) via Chrome Debugger.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        accept: { type: 'boolean', description: 'True to click OK/Accept, false to Cancel/Dismiss (default true).' },
        promptText: { type: 'string', description: 'Text to enter if the dialog is a prompt().' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'handle_dialog',
  },
  {
    name: 'chrome_get_selection',
    description: 'Get the currently selected/highlighted text and active tab metadata from Google Chrome.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'get_selection',
  },
  {
    name: 'chrome_extract_table',
    description: 'Extract structured HTML tables or ARIA grids cleanly as JSON from the Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        selector: { type: 'string', description: 'Optional CSS selector for a specific table.' },
        maxRows: { type: 'integer', description: 'Maximum rows per table (default 100).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'extract_table',
  },
  {
    name: 'chrome_read_console',
    description: 'Read recent page runtime errors and resource network timings from the active Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        limit: { type: 'integer', description: 'Max entries (default 40).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'read_console',
  },
  {
    name: 'chrome_group_tabs',
    description: 'Group one or more Chrome tabs into a colored "DeepSeek" Tab Group.',
    inputSchema: {
      type: 'object',
      properties: {
        tabIds: { type: 'array', items: { type: 'integer' } },
        title: { type: 'string', description: 'Group title (default "DeepSeek").' },
        color: { type: 'string', enum: ['blue', 'cyan', 'purple', 'green', 'orange', 'pink', 'red', 'yellow', 'grey'] },
      },
      required: ['tabIds'],
      additionalProperties: false,
    },
    rpcMethod: 'group_tabs',
  },
  {
    name: 'chrome_download',
    description: 'Download a file URL via Chrome Downloads manager to the user\'s Downloads folder.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'File URL to download.' },
        filename: { type: 'string', description: 'Optional relative filename inside Downloads.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    rpcMethod: 'download',
  },
  {
    name: 'chrome_list_downloads',
    description: 'List recent Chrome downloads including exact local macOS file paths, MIME types, sizes, and completion status.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional filename/URL filter.' },
        state: { type: 'string', enum: ['in_progress', 'interrupted', 'complete'] },
        limit: { type: 'integer', description: 'Max entries (default 20).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'list_downloads',
  },
  {
    name: 'chrome_search_bookmarks',
    description: 'Search or list recent Google Chrome bookmarks.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords; omits to return recent bookmarks.' },
        limit: { type: 'integer', description: 'Max results (default 25).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'search_bookmarks',
  },
  {
    name: 'chrome_add_bookmark',
    description: 'Add a bookmark to Google Chrome (defaults to the active tab if url is omitted).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        url: { type: 'string' },
        parentId: { type: 'string' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'add_bookmark',
  },
  {
    name: 'chrome_search_history',
    description: 'Search Google Chrome browsing history by keywords over the last N days.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text (empty returns most recent visits).' },
        daysBack: { type: 'integer', description: 'Days to look back (default 14).' },
        limit: { type: 'integer', description: 'Max results (default 25).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'search_history',
  },
  {
    name: 'chrome_notify',
    description: 'Display a native Chrome / macOS desktop notification (ideal when a long task finishes or needs user confirmation such as checkout/payment/OTP).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Notification title (default "DeepSeek in Chrome").' },
        message: { type: 'string', description: 'Notification body message.' },
      },
      required: ['message'],
      additionalProperties: false,
    },
    rpcMethod: 'notify',
  },
  {
    name: 'chrome_route',
    description: 'Unified deterministic router using route-priority-scale + fallback. Pick a high-level intent (read, query, highlight, click, hover, drag, type, press_key, upload_file, screenshot, full_screenshot, wait_navigation, cookies_read/write/transfer, clipboard_read/write, network_update, alarm, session_restore) and optional params; it tries candidates in descending priority (P0 scripting → P1 extension API → P2 CDP → P3 DOM overlay → P4 tab API → P5 soft fallback), stops at first success, and reports every attempt.',
    inputSchema: {
      type: 'object',
      properties: {
        intent: {
          type: 'string',
          enum: [
            'read', 'query', 'highlight', 'click', 'hover', 'drag', 'type', 'press_key', 'upload_file',
            'screenshot', 'full_screenshot', 'wait_navigation',
            'cookies_read', 'cookies_write', 'cookies_transfer', 'clipboard_read', 'clipboard_write',
            'network_update', 'alarm', 'session_restore', 'session_recent',
          ],
          description: 'High-level intent. Omit intent to list available intents and the route-priority-scale policy.',
        },
        params: { type: 'object', additionalProperties: true, description: 'Arguments forwarded to the selected route candidate (e.g. tabId, ref, selector, url, text, files, name, value, sourceUrl, targetUrl).' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'route',
    returnsImage: true,
  },
  {
    name: 'chrome_cookies',
    description: 'Full cookie session control via chrome.cookies: list/get/set/remove/clear/transfer/import. Includes httpOnly cookies, attributes, and session transfer between source and target URL/domain without repeating login/CAPTCHA.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'set', 'remove', 'clear', 'transfer', 'import'], description: 'Cookie operation.' },
        tabId: { type: 'integer' },
        url: { type: 'string', description: 'Cookie URL (for list/get/set/remove/clear).' },
        name: { type: 'string' },
        value: { type: 'string' },
        domain: { type: 'string' },
        path: { type: 'string' },
        secure: { type: 'boolean' },
        httpOnly: { type: 'boolean' },
        sameSite: { type: 'string', enum: ['unspecified', 'no_restriction', 'lax', 'strict', 'none'] },
        expirationDate: { type: 'number', description: 'Unix epoch seconds.' },
        storeId: { type: 'string' },
        session: { type: 'boolean' },
        sourceUrl: { type: 'string' },
        sourceDomain: { type: 'string' },
        targetUrl: { type: 'string' },
        targetDomain: { type: 'string' },
        preserveDomain: { type: 'boolean', description: 'For transfer: preserve a domain-cookie attribute instead of host-only.' },
        names: { type: 'array', items: { type: 'string' }, description: 'For transfer: only move these cookie names.' },
        cookies: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'For import: cookie objects.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'cookies',
  },
  {
    name: 'chrome_clipboard',
    description: 'Read/write/clear the system clipboard through the MV3 offscreen document (text, long text, HTML, or image via base64/dataUrl). Works in the background without focusing a page.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'write', 'clear', 'status'] },
        text: { type: 'string' },
        html: { type: 'string' },
        imageBase64: { type: 'string' },
        dataUrl: { type: 'string' },
        mimeType: { type: 'string', description: 'e.g. image/png, image/jpeg.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'clipboard',
  },
  {
    name: 'chrome_network_rules',
    description: 'Manage declarativeNetRequest policy: block trackers/ads by default, optionally block heavy images, and add custom block/allow domains. Dynamic rules are primary; session rules are automatic fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'update', 'reset', 'enable', 'disable'] },
        enabled: { type: 'boolean' },
        blockTrackers: { type: 'boolean' },
        blockImages: { type: 'boolean', description: 'Block image resource types to speed heavy pages; allowDomains still win.' },
        blockDomains: { type: 'array', items: { type: 'string' } },
        allowDomains: { type: 'array', items: { type: 'string' } },
        blockDomain: { type: 'string', description: 'Convenience: add one blocked domain.' },
        allowDomain: { type: 'string', description: 'Convenience: add one allowed domain (overrides blockers).' },
        addBlockDomains: { type: 'array', items: { type: 'string' } },
        addAllowDomains: { type: 'array', items: { type: 'string' } },
        removeBlockDomains: { type: 'array', items: { type: 'string' } },
        removeAllowDomains: { type: 'array', items: { type: 'string' } },
        policy: { type: 'object', additionalProperties: true },
      },
      additionalProperties: false,
    },
    rpcMethod: 'network_rules',
  },
  {
    name: 'chrome_script',
    description: 'Fast DOM operations through chrome.scripting without debugger attach: extract structured page content (links/images/inputs/buttons/headings/forms/shadow DOM), query elements, highlight elements, clear highlights, or inject CSS.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['extract', 'query', 'highlight', 'clear_highlights', 'inject_css'] },
        tabId: { type: 'integer' },
        selector: { type: 'string' },
        ref: { type: 'string' },
        text: { type: 'string' },
        limit: { type: 'integer' },
        maxTextChars: { type: 'integer' },
        maxLinks: { type: 'integer' },
        maxImages: { type: 'integer' },
        maxInputs: { type: 'integer' },
        includeShadow: { type: 'boolean', description: 'Traverse open Shadow DOM (default true).' },
        allFrames: { type: 'boolean', description: 'For extract/query: execute in all frames (default false).' },
        color: { type: 'string', description: 'Highlight CSS color, e.g. #4d6bfe.' },
        label: { type: 'string' },
        durationMs: { type: 'integer' },
        scrollIntoView: { type: 'boolean' },
        css: { type: 'string', description: 'For inject_css.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'scripting',
  },
  {
    name: 'chrome_navigation_events',
    description: 'Read recent webNavigation signals (before_navigate, committed, dom_content_loaded, completed, history_state_updated, reference_fragment_updated, error_occurred, created_navigation_target) for SPA/redirect/iframe transitions; action=state|events|clear.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['events', 'state', 'clear'] },
        tabId: { type: 'integer' },
        event: { type: 'string', description: 'Optional event filter.' },
        limit: { type: 'integer' },
        includeIframes: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'navigation_events',
  },
  {
    name: 'chrome_wait_navigation',
    description: 'Wait for accurate SPA/redirect/iframe navigation signals through webNavigation (e.g. history_state_updated or completed) with optional URL/frame filters and timeout; returns alreadyOccurred when the event just happened.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        event: { type: 'string', enum: ['before_navigate', 'committed', 'dom_content_loaded', 'completed', 'history_state_updated', 'reference_fragment_updated', 'error_occurred', 'created_navigation_target', 'settled', 'any'], description: 'Default completed; use history_state_updated for SPA route changes, settled for any terminal signal.' },
        urlContains: { type: 'string' },
        urlRegex: { type: 'string' },
        frameId: { type: 'integer' },
        includeIframes: { type: 'boolean' },
        timeoutMs: { type: 'integer', description: 'Max wait 500-30000ms (default 20000).' },
        since: { type: 'number', description: 'Optional epoch ms lower bound for matching already-recorded events.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'wait_navigation',
  },
  {
    name: 'chrome_alarms',
    description: 'MV3 alarms as backup periodic/retry triggers: list/create/clear with when | delayInMinutes | periodInMinutes, inspect fired events, or wait for an alarm by name.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'clear', 'events', 'clear_events', 'wait'] },
        name: { type: 'string' },
        delayInMinutes: { type: 'number' },
        periodInMinutes: { type: 'number' },
        when: { type: 'number', description: 'Epoch ms; alternative to delayInMinutes.' },
        timeoutMs: { type: 'integer', description: 'For wait, max 30000ms.' },
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'alarms',
  },
  {
    name: 'chrome_sessions',
    description: 'Recover accidentally closed tabs/windows through chrome.sessions: recently_closed (with sessionId), restore (by sessionId or last), restore_last, devices.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['recently_closed', 'restore', 'restore_last', 'devices'] },
        sessionId: { type: 'string' },
        maxResults: { type: 'integer' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'sessions',
  },
  {
    name: 'chrome_compress_image',
    description: 'Compress/resize an image locally via offscreen canvas before sending to an LLM (base64 or data URL input; JPEG/PNG/WebP output).',
    inputSchema: {
      type: 'object',
      properties: {
        dataUrl: { type: 'string' },
        imageBase64: { type: 'string' },
        mimeType: { type: 'string' },
        format: { type: 'string', enum: ['jpeg', 'png', 'webp'] },
        maxWidth: { type: 'integer', description: 'Default 1600; 0 = unlimited.' },
        maxHeight: { type: 'integer', description: 'Default 0 = unlimited.' },
        quality: { type: 'integer', minimum: 20, maximum: 100, description: 'Default 82.' },
      },
      additionalProperties: false,
    },
    rpcMethod: 'compress_image',
  },
]

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))

async function callBridge(method, params) {
  const res = await fetch(`${BRIDGE_URL}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params, timeoutMs: 40_000 }),
  })
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Chrome bridge error (HTTP ${res.status})`)
  }
  return data.result
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

async function handleRequest(msg) {
  const { id, method, params } = msg
  if (id === undefined) return

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'dsh-chrome-in-chrome', version: '2.1.0' },
          instructions: 'Full agentic Google Chrome control via "DeepSeek in Chrome" v2.1 (40 tools): Chrome Debugger CDP trusted click/hover/drag/type/key, scripting/cookies/clipboard/DNR/webNavigation/alarms/sessions/offscreen, direct local file upload including Shadow DOM, full-page screenshots, dialogs, downloads, bookmarks, history, notifications, tab groups. ROUTING: when several routes could work or you are unsure, call chrome_route with a high-level intent; it follows the deterministic route-priority-scale (descending priority, first success wins, lower-priority fallback candidates attempted automatically, returns selected route + attempts). Direct tools are fine when the intent is unambiguous. Call chrome_script extract/read_page or chrome_screenshot before interacting.',
        },
      })
      return
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        },
      })
      return
    }

    if (method === 'tools/call') {
      const toolName = params?.name
      const toolArgs = params?.arguments ?? {}
      const tool = TOOL_MAP.get(toolName)
      if (!tool) {
        send({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: `Unknown Chrome tool: ${toolName}` }] },
        })
        return
      }

      try {
        const result = await callBridge(tool.rpcMethod, toolArgs)
        const content = []
        const routed = result && result.routed === true && result.result && typeof result.result === 'object' ? result.result : null
        const payload = routed || result
        const rpcName = routed ? result.selected?.rpc : tool.rpcMethod
        const imageCapable = tool.returnsImage === true || rpcName === 'compress_image' || rpcName === 'screenshot' || rpcName === 'full_screenshot'
        if (imageCapable && payload && typeof payload.imageBase64 === 'string') {
          const { imageBase64, ...meta } = payload
          if (routed) {
            const { result: _nested, ...routeMeta } = result
            content.push({ type: 'text', text: JSON.stringify({ ...routeMeta, result: meta }, null, 2) })
          } else {
            content.push({ type: 'text', text: JSON.stringify(meta, null, 2) })
          }
          content.push({ type: 'image', data: imageBase64, mimeType: payload.mimeType || 'image/jpeg' })
        } else {
          content.push({ type: 'text', text: JSON.stringify(result, null, 2) })
        }
        send({ jsonrpc: '2.0', id, result: { content } })
      } catch (err) {
        send({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] },
        })
      }
      return
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err) } })
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    void handleRequest(JSON.parse(trimmed))
  } catch (err) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } })
  }
})
