/**
 * DeepSeek in Chrome — deterministic route-priority-scale + fallback policy.
 *
 * The agent should not have to guess which transport to use. Every high-level
 * intent maps to an ordered candidate list: higher priority score first, first
 * successful route wins. Lower-priority candidates are real fallbacks.
 *
 * Tiers (preference order):
 *   P0 scripting-dom       100  lightweight extension scripting, no debugger attach
 *   P1 extension-api        95  cookies, clipboard/offscreen, DNR, webNavigation,
 *                               alarms, sessions; native browser APIs in background
 *   P2 cdp-trusted          90  Chrome Debugger isTrusted input / deep page control
 *   P3 dom-overlay          65  content-script DOM events and readable snapshots
 *   P4 tab-api              55  tabs/navigation/visible viewport primitives
 *   P5 soft-fallback        35  best-effort page-context fallback
 */

export const ROUTE_PRIORITY_SCALE = {
  name: 'route-priority-scale',
  version: 1,
  order: 'descending-priority-first-success-wins',
  description: 'Deterministic capability routing for DeepSeek in Chrome. Try candidates in descending priority; stop at first success; return every attempt.',
  tiers: {
    P0: { label: 'scripting-dom', score: 100, description: 'chrome.scripting fast DOM extract/query/highlight without debugger attach.' },
    P1: { label: 'extension-api', score: 95, description: 'Native MV3 APIs: cookies, clipboard/offscreen, DNR, webNavigation, alarms, sessions.' },
    P2: { label: 'cdp-trusted', score: 90, description: 'Chrome Debugger CDP for trusted input, uploads, screenshots, deep page state.' },
    P3: { label: 'dom-overlay', score: 65, description: 'Content-script DOM/overlay events when CDP or scripting is unavailable.' },
    P4: { label: 'tab-api', score: 55, description: 'Tabs/window/navigation primitives and visible viewport capture.' },
    P5: { label: 'soft-fallback', score: 35, description: 'Best-effort page-context fallback; may be less capable than native API.' },
  },
  fallback: 'Walk candidates by descending priority; if a route throws, continue to the next candidate; aggregate route attempts.',
};

const COOKIE_READ_FALLBACK = `(() => {
  const cookies = document.cookie ? document.cookie.split(';').map((part) => {
    const i = part.indexOf('=');
    return { name: i >= 0 ? part.slice(0, i).trim() : part.trim(), value: i >= 0 ? part.slice(i + 1).trim() : '' };
  }) : [];
  return { cookies, count: cookies.length, via: 'document.cookie-fallback', note: 'httpOnly cookies are not visible in page context' };
})()`;

function cookieWriteFallbackExpression(merged) {
  const name = String(merged.name ?? '');
  const value = String(merged.value ?? '');
  const path = String(merged.path || '/');
  const domain = merged.domain ? String(merged.domain) : '';
  const secure = merged.secure ? '; Secure' : '';
  const sameSite = String(merged.sameSite || '').toLowerCase();
  const sameSitePart = sameSite === 'strict' ? '; SameSite=Strict' : sameSite === 'lax' ? '; SameSite=Lax' : '';
  const domainPart = domain ? `; Domain=${domain.replace(/^\./, '')}` : '';
  const payload = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Path=${path}${domainPart}${secure}${sameSitePart}`;
  return `(() => { document.cookie = ${JSON.stringify(payload)}; return { written: true, name: ${JSON.stringify(name)}, via: 'document.cookie-fallback', note: 'httpOnly is unavailable; use native cookies route for httpOnly/session fidelity' }; })()`;
}

function clipboardWriteFallbackExpression(merged) {
  const text = String(merged.text ?? '');
  return `(async () => { await navigator.clipboard.writeText(${JSON.stringify(text)}); return { written: true, length: ${text.length}, via: 'page-clipboard-fallback' }; })()`;
}

const INTENT_DEFINITIONS = {
  read: {
    description: 'Read structured page text/elements. Prefer scripting extract; fall back to DOM snapshot then CDP text.',
    candidates: [
      { route: 'scripting.extract', rpc: 'scripting', tier: 'P0', priority: 100, params: { action: 'extract' } },
      { route: 'dom.read_page', rpc: 'read_page', tier: 'P3', priority: 65, params: {} },
      { route: 'cdp.eval_text', rpc: 'eval_js', tier: 'P2', priority: 55, params: { expression: "(() => ({ title: document.title, url: location.href, text: (document.body ? document.body.innerText : '').slice(0, 16000) }))()" } },
    ],
  },
  query: {
    description: 'Query element(s) by selector/text/ref with fast scripting; fall back to readable DOM snapshot.',
    candidates: [
      { route: 'scripting.query', rpc: 'scripting', tier: 'P0', priority: 100, params: { action: 'query' } },
      { route: 'dom.read_page', rpc: 'read_page', tier: 'P3', priority: 60, params: {} },
    ],
  },
  highlight: {
    description: 'Highlight element(s) with scripting overlay; fall back to content-script scroll/highlight.',
    candidates: [
      { route: 'scripting.highlight', rpc: 'scripting', tier: 'P0', priority: 100, params: { action: 'highlight' } },
      { route: 'dom.scroll', rpc: 'scroll', tier: 'P3', priority: 55, params: {} },
    ],
  },
  click: {
    description: 'Click element/coordinate. Prefer CDP trusted click; fall back to DOM event click.',
    candidates: [
      { route: 'cdp.click', rpc: 'click', tier: 'P2', priority: 90, params: { trusted: true } },
      { route: 'dom.click', rpc: 'click', tier: 'P3', priority: 65, params: { trusted: false } },
    ],
  },
  hover: {
    description: 'Hover element/coordinate. Prefer CDP mouse move; fall back to DOM mouseover events.',
    candidates: [
      { route: 'cdp.hover', rpc: 'hover', tier: 'P2', priority: 90, params: { trusted: true } },
      { route: 'dom.hover', rpc: 'hover', tier: 'P3', priority: 60, params: { trusted: false } },
    ],
  },
  drag: {
    description: 'Drag from/to element/coordinate. Prefer CDP smooth drag; fall back to DOM pointer drag events.',
    candidates: [
      { route: 'cdp.drag', rpc: 'drag', tier: 'P2', priority: 90, params: { trusted: true } },
      { route: 'dom.drag', rpc: 'drag', tier: 'P3', priority: 60, params: { trusted: false } },
    ],
  },
  type: {
    description: 'Type/fill text. Prefer CDP trusted insertText; fall back to DOM native value setter + input events.',
    candidates: [
      { route: 'cdp.type', rpc: 'type', tier: 'P2', priority: 90, params: { trusted: true } },
      { route: 'dom.type', rpc: 'type', tier: 'P3', priority: 65, params: { trusted: false } },
    ],
  },
  press_key: {
    description: 'Press key/shortcut. Prefer CDP trusted key events; fall back to DOM keyboard events.',
    candidates: [
      { route: 'cdp.press_key', rpc: 'press_key', tier: 'P2', priority: 90, params: { trusted: true } },
      { route: 'dom.press_key', rpc: 'press_key', tier: 'P3', priority: 60, params: { trusted: false } },
    ],
  },
  upload_file: {
    description: 'Attach local file(s) to file input through CDP DOM.setFileInputFiles with deep Shadow DOM/iframe discovery.',
    candidates: [
      { route: 'cdp.upload_file', rpc: 'upload_file', tier: 'P2', priority: 90, params: {} },
      { route: 'dom.file_input_click', rpc: 'click', tier: 'P3', priority: 45, params: { selector: 'input[type=file]', trusted: false } },
    ],
  },
  screenshot: {
    description: 'Capture screenshot with offscreen compression. Full-page request prefers CDP; visible request prefers tab capture.',
    candidates: [
      { route: 'tab.screenshot', rpc: 'screenshot', tier: 'P4', priority: 90, params: { compress: true } },
      { route: 'cdp.full_screenshot', rpc: 'full_screenshot', tier: 'P2', priority: 75, params: { compress: true, fullPage: true } },
    ],
  },
  full_screenshot: {
    description: 'Capture full-page screenshot through CDP; fall back to visible tab capture with compression.',
    candidates: [
      { route: 'cdp.full_screenshot', rpc: 'full_screenshot', tier: 'P2', priority: 94, params: { compress: true, fullPage: true } },
      { route: 'tab.screenshot', rpc: 'screenshot', tier: 'P4', priority: 70, params: { compress: true } },
    ],
  },
  wait_navigation: {
    description: 'Wait for SPA/iframe navigation signal via webNavigation; fall back to tab complete then fixed DOM wait.',
    candidates: [
      { route: 'webnavigation.wait', rpc: 'wait_navigation', tier: 'P1', priority: 95, params: {} },
      { route: 'tab.wait_complete', rpc: 'wait_tab_complete', tier: 'P4', priority: 75, params: {} },
      { route: 'dom.wait', rpc: 'wait', tier: 'P3', priority: 40, params: { ms: 1200 } },
    ],
  },
  cookies_read: {
    description: 'Read cookies via chrome.cookies (includes httpOnly); fall back to document.cookie.',
    candidates: [
      { route: 'cookies.list', rpc: 'cookies', tier: 'P1', priority: 95, params: { action: 'list' } },
      { route: 'page.document_cookie', rpc: 'eval_js', tier: 'P5', priority: 40, params: { expression: COOKIE_READ_FALLBACK } },
    ],
  },
  cookies_write: {
    description: 'Write cookie via chrome.cookies; fall back to document.cookie.',
    candidates: [
      { route: 'cookies.set', rpc: 'cookies', tier: 'P1', priority: 95, params: { action: 'set' } },
      { route: 'page.document_cookie_set', rpc: 'eval_js', tier: 'P5', priority: 40, dynamic: 'cookie_set', params: {} },
    ],
  },
  cookies_transfer: {
    description: 'Move/clone login or session cookies between source and target URL/domain via chrome.cookies; preserves httpOnly and attributes.',
    candidates: [
      { route: 'cookies.transfer', rpc: 'cookies', tier: 'P1', priority: 95, params: { action: 'transfer' } },
    ],
  },
  clipboard_read: {
    description: 'Read clipboard via offscreen Clipboard API; fall back to current page selection.',
    candidates: [
      { route: 'offscreen.clipboard_read', rpc: 'clipboard', tier: 'P1', priority: 95, params: { action: 'read' } },
      { route: 'dom.get_selection', rpc: 'get_selection', tier: 'P3', priority: 55, params: {} },
    ],
  },
  clipboard_write: {
    description: 'Write clipboard via offscreen Clipboard API; fall back to page navigator.clipboard.writeText.',
    candidates: [
      { route: 'offscreen.clipboard_write', rpc: 'clipboard', tier: 'P1', priority: 95, params: { action: 'write' } },
      { route: 'page.clipboard_write', rpc: 'eval_js', tier: 'P5', priority: 35, dynamic: 'clipboard_write', params: {} },
    ],
  },
  network_update: {
    description: 'Apply DNR tracker/ad/heavy-image/custom domain policy. Internally falls back from dynamic to session rules if needed.',
    candidates: [
      { route: 'dnr.update', rpc: 'network_rules', tier: 'P1', priority: 90, params: { action: 'update' } },
    ],
  },
  alarm: {
    description: 'Create/list/clear/wait periodic or retry task alarms via chrome.alarms.',
    candidates: [
      { route: 'alarms.create', rpc: 'alarms', tier: 'P1', priority: 90, params: { action: 'create' } },
    ],
  },
  session_restore: {
    description: 'Restore recently closed tab/window via chrome.sessions; fall back to opening supplied url if restore fails.',
    candidates: [
      { route: 'sessions.restore', rpc: 'sessions', tier: 'P1', priority: 95, params: { action: 'restore' } },
      { route: 'tab.open_url_fallback', rpc: 'open_tab', tier: 'P4', priority: 50, params: {} },
    ],
  },
  session_recent: {
    description: 'List recently closed sessions via chrome.sessions.',
    candidates: [
      { route: 'sessions.recently_closed', rpc: 'sessions', tier: 'P1', priority: 95, params: { action: 'recently_closed' } },
    ],
  },
};

export const INTENT_ALIASES = {
  extract: 'read',
  page_read: 'read',
  read_page: 'read',
  scripting_extract: 'read',
  script: 'query',
  click_element: 'click',
  hover_element: 'hover',
  drag_element: 'drag',
  type_text: 'type',
  key: 'press_key',
  upload: 'upload_file',
  file_upload: 'upload_file',
  full_page_screenshot: 'full_screenshot',
  wait_spa: 'wait_navigation',
  navigation_wait: 'wait_navigation',
  cookie_read: 'cookies_read',
  cookie_write: 'cookies_write',
  cookie_transfer: 'cookies_transfer',
  cookies: 'cookies_read',
  clipboard: 'clipboard_read',
  network: 'network_update',
  dnr: 'network_update',
  alarms: 'alarm',
  session_restore_last: 'session_restore',
  sessions_recent: 'session_recent',
};

export function listRouteIntents() {
  return Object.keys(INTENT_DEFINITIONS);
}

export function getRoutePlan(intent, receivedParams = {}) {
  const raw = String(intent || '').trim().toLowerCase();
  if (!raw) throw new Error(`Parameter intent wajib diisi. Intent tersedia: ${listRouteIntents().join(', ')}`);
  const canonical = INTENT_ALIASES[raw] || raw;
  let def = INTENT_DEFINITIONS[canonical];
  if (!def && raw === 'screenshot' && receivedParams.fullPage === true) {
    def = INTENT_DEFINITIONS.full_screenshot;
  }
  if (!def) {
    throw new Error(`Intent route tidak dikenal: "${intent}". Intent tersedia: ${listRouteIntents().join(', ')}`);
  }

  let candidates = def.candidates.map((c, index) => ({ ...c, index }));
  if (canonical === 'screenshot' && receivedParams.fullPage === true) {
    candidates = [...candidates].sort((a, b) => (b.priority - a.priority));
  }
  candidates.sort((a, b) => (b.priority - a.priority) || (a.index - b.index));

  return {
    intent: canonical,
    requestedIntent: raw,
    description: def.description,
    scale: ROUTE_PRIORITY_SCALE.name,
    order: ROUTE_PRIORITY_SCALE.order,
    candidates,
  };
}

export function materializeRouteParams(candidate, receivedParams = {}) {
  const merged = { ...(candidate.params || {}), ...(receivedParams || {}) };
  if (candidate.dynamic === 'cookie_set') {
    merged.expression = cookieWriteFallbackExpression(merged);
  } else if (candidate.dynamic === 'clipboard_write') {
    merged.expression = clipboardWriteFallbackExpression(merged);
  }
  return merged;
}
