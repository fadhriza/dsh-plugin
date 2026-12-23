/**
 * DeepSeek in Chrome — Advanced MV3 capabilities.
 *
 * Provides background-native tools for:
 *  - cookies (list/get/set/remove/clear/transfer/import)
 *  - clipboard (read/write/clear via offscreen document)
 *  - declarativeNetRequest network policy (trackers, heavy images, allow list)
 *  - chrome.scripting fast DOM extract/query/highlight without debugger attach
 *  - webNavigation event buffer + waiters for SPA/iframe transitions
 *  - alarms retry/periodic triggers + event buffer/waiters
 *  - sessions recently-closed listing/restore + devices
 *  - offscreen canvas screenshot compression
 */

import { clipboardViaOffscreen, compressImageViaOffscreen } from './offscreen-client.js';

const TRACKER_DOMAINS = [
  'doubleclick.net',
  'google-analytics.com',
  'googletagmanager.com',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'facebook.net',
  'connect.facebook.net',
  'hotjar.com',
  'clarity.ms',
  'segment.io',
  'segment.com',
  'mixpanel.com',
  'amplitude.com',
  'scorecardresearch.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'quantserve.com',
  'adsrvr.org',
  'amazon-adsystem.com',
  'yieldmo.com',
  'mgid.com',
  'revcontent.com',
];

const ALL_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other',
];

const DEFAULT_NETWORK_POLICY = Object.freeze({
  enabled: true,
  blockTrackers: true,
  blockImages: false,
  blockDomains: [],
  allowDomains: [],
});

const MAX_CUSTOM_DOMAINS = 150;
let deps = {};

// ── Shared utilities ─────────────────────────────────────────────────────────

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function normalizeDomain(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  s = s.split('/')[0].split('?')[0].split('#')[0];
  s = s.replace(/^\.+/, '').replace(/:\d+$/, '').replace(/\.+$/, '');
  if (!/^[a-z0-9.-]+$/.test(s) || !s.includes('.') || s.length > 253) return '';
  return s;
}

function normalizeUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new Error('URL wajib diisi.');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new Error(`URL tidak valid: ${input}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`Hanya URL http/https yang didukung: ${input}`);
  return u;
}

function cookieUrlFrom({ url, domain, path }) {
  if (url) {
    const u = normalizeUrl(url);
    let p = String(path || '/');
    if (!p.startsWith('/')) p = `/${p}`;
    return `${u.protocol}//${u.host}${p}`;
  }
  if (domain) {
    const d = String(domain).replace(/^\.+/, '');
    let p = String(path || '/');
    if (!p.startsWith('/')) p = `/${p}`;
    return `https://${d}${p}`;
  }
  throw new Error('Berikan url atau domain untuk cookie.');
}

function normalizeSameSite(value, secure = false) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/-/g, '_');
  let out = 'unspecified';
  if (raw === 'none' || raw === 'no_restriction') out = 'no_restriction';
  else if (raw === 'lax') out = 'lax';
  else if (raw === 'strict') out = 'strict';
  else if (raw === 'unspecified' || raw === '') out = 'unspecified';
  if (out === 'no_restriction' && !secure) out = 'lax';
  return out;
}

// ── Network policy (declarativeNetRequest) ───────────────────────────────────

function normalizePolicy(input = {}) {
  const p = { ...DEFAULT_NETWORK_POLICY, ...(input && typeof input === 'object' ? input : {}) };
  const cleanList = (value) => {
    const arr = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[\s,]+/) : []);
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
      const d = normalizeDomain(raw);
      if (d && !seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
      if (out.length >= MAX_CUSTOM_DOMAINS) break;
    }
    return out;
  };
  return {
    enabled: p.enabled !== false,
    blockTrackers: p.blockTrackers !== false,
    blockImages: p.blockImages === true,
    blockDomains: cleanList(p.blockDomains),
    allowDomains: cleanList(p.allowDomains),
  };
}

export async function getNetworkPolicy() {
  try {
    const stored = await chrome.storage.local.get({ dshNetworkPolicy: DEFAULT_NETWORK_POLICY });
    return normalizePolicy(stored.dshNetworkPolicy);
  } catch {
    return normalizePolicy(DEFAULT_NETWORK_POLICY);
  }
}

async function applyNetworkPolicy(input) {
  const policy = normalizePolicy(input);
  const dynamicRules = await chrome.declarativeNetRequest.getDynamicRules();
  const oldIds = dynamicRules
    .filter((r) => Number.isInteger(r.id) && r.id >= 1 && r.id <= 900)
    .map((r) => r.id);

  const rules = [];
  if (policy.enabled && policy.blockTrackers) {
    rules.push({
      id: 1,
      priority: 1,
      action: { type: 'block' },
      condition: {
        requestDomains: TRACKER_DOMAINS,
        resourceTypes: ALL_RESOURCE_TYPES.filter((t) => t !== 'main_frame'),
      },
    });
  }
  if (policy.enabled && policy.blockImages) {
    rules.push({
      id: 2,
      priority: 1,
      action: { type: 'block' },
      condition: { resourceTypes: ['image'] },
    });
  }
  policy.blockDomains.forEach((domain, i) => {
    rules.push({
      id: 100 + i,
      priority: 2,
      action: { type: 'block' },
      condition: { requestDomains: [domain], resourceTypes: ALL_RESOURCE_TYPES },
    });
  });
  policy.allowDomains.forEach((domain, i) => {
    rules.push({
      id: 500 + i,
      priority: 3,
      action: { type: 'allow' },
      condition: { requestDomains: [domain], resourceTypes: ALL_RESOURCE_TYPES },
    });
  });

  let scope = 'dynamic';
  let applyError = null;
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: oldIds, addRules: rules });
  } catch (err) {
    applyError = err;
    scope = 'session';
    try {
      const oldSession = await chrome.declarativeNetRequest.getSessionRules();
      const oldSessionIds = oldSession.filter((r) => Number.isInteger(r.id) && r.id >= 1 && r.id <= 900).map((r) => r.id);
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: oldSessionIds, addRules: rules });
      // Keep dynamic rules clear so stale policy from a previous attempt does not stack.
      if (oldIds.length) await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: oldIds, addRules: [] }).catch(() => {});
    } catch (sessionErr) {
      throw new Error(`DNR gagal diterapkan (dynamic: ${applyError?.message || applyError}; session: ${sessionErr?.message || sessionErr})`);
    }
  }

  await chrome.storage.local.set({
    dshNetworkPolicy: policy,
    dshNetworkRuleIds: rules.map((r) => r.id),
    dshNetworkRuleScope: scope,
  });

  return {
    policy,
    ruleIds: rules.map((r) => r.id),
    ruleCount: rules.length,
    scope,
    trackerDomainCount: TRACKER_DOMAINS.length,
    appliedAt: Date.now(),
    ...(applyError ? { dynamicFallbackReason: String(applyError?.message || applyError) } : {}),
  };
}

async function handleNetworkRules(params = {}) {
  const action = String(params.action || 'status').toLowerCase();
  const current = await getNetworkPolicy();

  if (action === 'status') {
    const [dynamicRules, sessionRules] = await Promise.all([
      chrome.declarativeNetRequest.getDynamicRules().catch(() => []),
      chrome.declarativeNetRequest.getSessionRules().catch(() => []),
    ]);
    const managedDynamic = dynamicRules.filter((r) => r.id >= 1 && r.id <= 900);
    const managedSession = sessionRules.filter((r) => r.id >= 1 && r.id <= 900);
    return {
      policy: current,
      managedRuleCount: managedDynamic.length + managedSession.length,
      dynamicRuleCount: dynamicRules.length,
      sessionRuleCount: sessionRules.length,
      activeScope: managedDynamic.length ? 'dynamic' : managedSession.length ? 'session' : 'none',
      trackerDomains: TRACKER_DOMAINS,
      limits: { maxCustomDomains: MAX_CUSTOM_DOMAINS },
      scale: 'route-priority-scale',
      via: 'declarativeNetRequest',
    };
  }

  if (action === 'enable' || action === 'disable') {
    const applied = await applyNetworkPolicy({ ...current, enabled: action === 'enable' });
    return { ...applied, action };
  }

  if (action === 'reset') {
    const applied = await applyNetworkPolicy(DEFAULT_NETWORK_POLICY);
    return { ...applied, action };
  }

  if (action === 'update') {
    const patch = params.policy && typeof params.policy === 'object' ? params.policy : params;
    const next = { ...current };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.blockTrackers === 'boolean') next.blockTrackers = patch.blockTrackers;
    if (typeof patch.blockImages === 'boolean') next.blockImages = patch.blockImages;

    const modList = (base, addValue, removeValue) => {
      const list = [...base];
      const add = Array.isArray(addValue) ? addValue : (addValue ? [addValue] : []);
      for (const raw of add) {
        const d = normalizeDomain(raw);
        if (d && !list.includes(d)) list.push(d);
      }
      const remove = Array.isArray(removeValue) ? removeValue : (removeValue ? [removeValue] : []);
      const removeSet = new Set(remove.map(normalizeDomain).filter(Boolean));
      return list.filter((d) => !removeSet.has(d));
    };

    let blockDomains = Array.isArray(patch.blockDomains) ? patch.blockDomains : current.blockDomains;
    let allowDomains = Array.isArray(patch.allowDomains) ? patch.allowDomains : current.allowDomains;
    blockDomains = modList(blockDomains, patch.blockDomain || patch.addBlockDomains, patch.removeBlockDomains || patch.unblockDomains);
    allowDomains = modList(allowDomains, patch.allowDomain || patch.addAllowDomains, patch.removeAllowDomains);
    // A domain cannot be in both lists; explicit allow wins when added in the same call.
    const allowSet = new Set(allowDomains.map(normalizeDomain).filter(Boolean));
    blockDomains = blockDomains.filter((d) => !allowSet.has(normalizeDomain(d)));
    next.blockDomains = blockDomains;
    next.allowDomains = allowDomains;

    const applied = await applyNetworkPolicy(next);
    return { ...applied, action };
  }

  throw new Error(`Aksi network_rules tidak dikenal: ${action}. Gunakan status|update|reset|enable|disable.`);
}

// ── Cookies ──────────────────────────────────────────────────────────────────

async function setCookieCompat(cookie = {}, fallback = {}) {
  const merged = { ...(fallback || {}), ...(cookie || {}) };
  if (!merged.name) throw new Error('Cookie name wajib diisi.');
  const details = {
    url: merged.url || cookieUrlFrom({ domain: merged.domain, path: merged.path }),
    name: String(merged.name),
    value: merged.value === undefined || merged.value === null ? '' : String(merged.value),
  };
  if (merged.path) details.path = String(merged.path);
  if (merged.domain) details.domain = String(merged.domain);
  if (merged.secure !== undefined) details.secure = Boolean(merged.secure);
  if (merged.httpOnly !== undefined) details.httpOnly = Boolean(merged.httpOnly);
  if (merged.sameSite !== undefined) details.sameSite = normalizeSameSite(merged.sameSite, Boolean(details.secure));
  if (merged.expirationDate !== undefined && Number.isFinite(Number(merged.expirationDate))) {
    details.expirationDate = Number(merged.expirationDate);
  }
  if (merged.storeId) details.storeId = String(merged.storeId);
  if (merged.partitionKey && typeof merged.partitionKey === 'object') details.partitionKey = merged.partitionKey;
  const result = await chrome.cookies.set(details);
  if (!result) throw new Error(`chrome.cookies.set gagal untuk "${details.name}".`);
  return result;
}

function cookieSummary(cookie) {
  if (!cookie) return null;
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    session: cookie.session,
    expirationDate: cookie.expirationDate,
    storeId: cookie.storeId,
    partitionKey: cookie.partitionKey,
  };
}

async function handleCookies(params = {}) {
  const action = String(params.action || 'list').toLowerCase();

  if (action === 'list') {
    const filter = {};
    if (params.url) filter.url = normalizeUrl(params.url).href;
    else if (params.domain) filter.domain = String(params.domain);
    if (params.name) filter.name = String(params.name);
    if (params.path) filter.path = String(params.path);
    if (typeof params.secure === 'boolean') filter.secure = params.secure;
    if (typeof params.session === 'boolean') filter.session = params.session;
    if (params.storeId) filter.storeId = String(params.storeId);
    if (params.partitionKey) filter.partitionKey = params.partitionKey;
    const cookies = await chrome.cookies.getAll(filter);
    return { action, count: cookies.length, cookies: cookies.map(cookieSummary), via: 'chrome.cookies.getAll' };
  }

  if (action === 'get') {
    if (!params.name) throw new Error('action=get membutuhkan name; gunakan action=list untuk semua cookie.');
    const url = cookieUrlFrom({ url: params.url, domain: params.domain, path: params.path });
    const details = { url, name: String(params.name) };
    if (params.storeId) details.storeId = String(params.storeId);
    if (params.partitionKey) details.partitionKey = params.partitionKey;
    const cookie = await chrome.cookies.get(details);
    if (!cookie) throw new Error(`Cookie "${params.name}" tidak ditemukan untuk ${url}.`);
    return { action, cookie: cookieSummary(cookie), via: 'chrome.cookies.get' };
  }

  if (action === 'set') {
    const cookie = await setCookieCompat(params.cookie || params, {});
    return { action, written: true, cookie: cookieSummary(cookie), via: 'chrome.cookies.set' };
  }

  if (action === 'remove') {
    if (!params.name) throw new Error('action=remove membutuhkan name.');
    const url = params.url || cookieUrlFrom({ domain: params.domain, path: params.path });
    const details = { url: normalizeUrl(url).href, name: String(params.name) };
    if (params.storeId) details.storeId = String(params.storeId);
    if (params.partitionKey) details.partitionKey = params.partitionKey;
    const removed = await chrome.cookies.remove(details);
    return { action, removed: Boolean(removed), removedDetails: removed, via: 'chrome.cookies.remove' };
  }

  if (action === 'clear') {
    const filter = {};
    if (params.url) filter.url = normalizeUrl(params.url).href;
    else if (params.domain) filter.domain = String(params.domain);
    if (params.name) filter.name = String(params.name);
    if (params.storeId) filter.storeId = String(params.storeId);
    const cookies = await chrome.cookies.getAll(filter);
    let count = 0;
    const failures = [];
    for (const c of cookies) {
      try {
        const url = cookieUrlFrom({ domain: c.domain, path: c.path });
        const details = { url, name: c.name };
        if (c.storeId) details.storeId = c.storeId;
        if (c.partitionKey) details.partitionKey = c.partitionKey;
        await chrome.cookies.remove(details);
        count += 1;
      } catch (err) {
        failures.push({ name: c.name, domain: c.domain, error: String(err?.message || err) });
      }
    }
    return { action, cleared: count, failed: failures.length, failures, via: 'chrome.cookies' };
  }

  if (action === 'transfer') {
    const sourceUrl = params.sourceUrl || params.fromUrl || (typeof params.source === 'string' && /^[a-z]+:\/\//i.test(params.source) ? params.source : '');
    const sourceDomain = params.sourceDomain || params.fromDomain || (typeof params.source === 'string' && !/^[a-z]+:\/\//i.test(params.source) ? params.source : '');
    const targetUrl = params.targetUrl || params.toUrl || '';
    const targetDomainRaw = params.targetDomain || params.toDomain || params.target || '';
    if (!sourceUrl && !sourceDomain) throw new Error('cookies transfer membutuhkan sourceUrl/sourceDomain (atau source).');
    if (!targetUrl && !targetDomainRaw) throw new Error('cookies transfer membutuhkan targetUrl/targetDomain.');

    const sourceFilter = {};
    if (sourceUrl) sourceFilter.url = normalizeUrl(sourceUrl).href;
    else sourceFilter.domain = String(sourceDomain);
    if (params.name) sourceFilter.name = String(params.name);
    if (params.storeId) sourceFilter.storeId = String(params.storeId);
    let cookies = await chrome.cookies.getAll(sourceFilter);
    if (Array.isArray(params.names) && params.names.length) {
      const allow = new Set(params.names.map(String));
      cookies = cookies.filter((c) => allow.has(c.name));
    }
    const target = normalizeUrl(targetUrl || targetDomainRaw);
    const targetHost = target.hostname;
    const transferred = [];
    const failures = [];
    for (const c of cookies) {
      try {
        const pathValue = params.path || c.path || '/';
        const secure = Boolean(c.secure || target.protocol === 'https:');
        const details = {
          url: `${target.protocol}//${target.host}${pathValue.startsWith('/') ? pathValue : `/${pathValue}`}`,
          name: c.name,
          value: c.value,
          path: pathValue,
          secure,
          httpOnly: Boolean(c.httpOnly),
          sameSite: normalizeSameSite(c.sameSite, secure),
        };
        if (params.preserveDomain && (targetDomainRaw || targetHost)) {
          details.domain = normalizeDomain(targetDomainRaw || targetHost);
        }
        if (!c.session && Number.isFinite(c.expirationDate)) details.expirationDate = c.expirationDate;
        if (params.storeId) details.storeId = String(params.storeId);
        const saved = await setCookieCompat(details, {});
        transferred.push(cookieSummary(saved));
      } catch (err) {
        failures.push({ name: c.name, error: String(err?.message || err) });
      }
    }
    return {
      action,
      source: sourceUrl ? { url: sourceUrl } : { domain: sourceDomain },
      target: { url: target.href, host: targetHost },
      requested: cookies.length,
      transferred: transferred.length,
      failed: failures.length,
      cookies: transferred,
      failures,
      via: 'chrome.cookies transfer',
      note: 'Cookies disalin sebagai host-only untuk host target (kecuali preserveDomain=true); atribut httpOnly/secure/sameSite/expiration dipertahankan.',
    };
  }

  if (action === 'import') {
    const incoming = Array.isArray(params.cookies) ? params.cookies : [];
    if (!incoming.length) throw new Error('action=import membutuhkan array cookies.');
    const imported = [];
    const failures = [];
    for (const c of incoming) {
      try {
        const saved = await setCookieCompat(c, params.targetUrl ? { url: params.targetUrl } : {});
        imported.push(cookieSummary(saved));
      } catch (err) {
        failures.push({ name: c?.name, error: String(err?.message || err) });
      }
    }
    return { action, requested: incoming.length, imported: imported.length, failed: failures.length, cookies: imported, failures, via: 'chrome.cookies.set' };
  }

  throw new Error(`Aksi cookies tidak dikenal: ${action}. Gunakan list|get|set|remove|clear|transfer|import.`);
}

// ── Clipboard / image compression (offscreen) ─────────────────────────────────

async function handleClipboard(params = {}) {
  const action = String(params.action || 'read').toLowerCase();
  if (!['read', 'write', 'clear', 'status'].includes(action)) {
    throw new Error(`Aksi clipboard tidak dikenal: ${action}. Gunakan read|write|clear|status.`);
  }
  if (action === 'status') {
    const status = await clipboardViaOffscreen('clipboard_status');
    return { action, ...status, via: 'offscreen-clipboard' };
  }
  if (action === 'read') {
    const result = await clipboardViaOffscreen('read');
    return { action, ...result };
  }
  if (action === 'clear') {
    const result = await clipboardViaOffscreen('clear', { text: '' });
    return { action, ...result };
  }
  const result = await clipboardViaOffscreen('write', {
    text: params.text ?? '',
    html: params.html ?? '',
    imageBase64: params.imageBase64 ?? '',
    dataUrl: params.dataUrl ?? '',
    mimeType: params.mimeType ?? '',
  });
  return { action, ...result };
}

async function handleCompressImage(params = {}) {
  const result = await compressImageViaOffscreen(params);
  return { ...result, action: 'compress' };
}

// ── chrome.scripting DOM tools (no debugger attach) ──────────────────────────

function extractPageInTab(opts = {}) {
  const maxTextChars = Math.min(Math.max(Number(opts.maxTextChars || 16000), 500), 60000);
  const maxLinks = Math.min(Math.max(Number(opts.maxLinks || 150), 0), 600);
  const maxImages = Math.min(Math.max(Number(opts.maxImages || 100), 0), 500);
  const maxInputs = Math.min(Math.max(Number(opts.maxInputs || 150), 0), 500);
  const includeShadow = opts.includeShadow !== false;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS']);
  const chunks = [];
  let textLen = 0;
  const links = [];
  const images = [];
  const inputs = [];
  const buttons = [];
  const headings = [];
  const forms = [];
  const metas = [];
  const jsonLd = [];
  const seen = { links: new Set(), images: new Set(), inputs: new Set(), buttons: new Set(), headings: new Set(), forms: new Set(), metas: new Set() };
  const maybePush = (seenSet, key, target, item, max) => {
    if (!key || target.length >= max || seenSet.has(key)) return;
    seenSet.add(key);
    target.push(item);
  };
  const visit = (root) => {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      const t = clean(root.nodeValue);
      if (t && textLen < maxTextChars) {
        const piece = t.slice(0, maxTextChars - textLen);
        chunks.push(piece);
        textLen += piece.length + 1;
      }
      return;
    }
    if (root.nodeType === Node.DOCUMENT_TYPE_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) {
      const el = root;
      const tag = el.tagName || '';
      if (skipTags.has(tag)) return;
      if (el.id && String(el.id).startsWith('dsh-')) return;
      if (el.classList && (el.classList.contains('dsh-script-highlight') || el.classList.contains('dsh-agent-overlay') || el.classList.contains('dsh-agent-highlight'))) return;
      const text = clean(el.textContent).slice(0, 500);
      if (tag === 'A' && el.href) {
        maybePush(seen.links, el.href, links, { text: text.slice(0, 240), href: el.href, title: el.title || undefined }, maxLinks);
      } else if (tag === 'IMG' && (el.currentSrc || el.src)) {
        const src = el.currentSrc || el.src;
        maybePush(seen.images, src, images, { src, alt: el.alt || '', width: el.naturalWidth || undefined, height: el.naturalHeight || undefined }, maxImages);
      } else if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
        maybePush(seen.headings, `${tag}:${text}`, headings, { level: Number(tag.slice(1)), text: text.slice(0, 300) }, 100);
      } else if (tag === 'BUTTON' || el.getAttribute('role') === 'button' || (tag === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type))) {
        maybePush(seen.buttons, `${el.id || ''}:${el.name || ''}:${text}`, buttons, {
          text: (text || el.value || el.getAttribute('aria-label') || '').slice(0, 200),
          type: el.type || 'button', id: el.id || undefined, name: el.name || undefined, disabled: Boolean(el.disabled),
        }, 150);
      } else if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        const key = `${el.id || ''}:${el.name || ''}:${el.type || tag}:${text.slice(0, 40)}`;
        maybePush(seen.inputs, key, inputs, {
          tag: tag.toLowerCase(), type: el.type || tag.toLowerCase(), id: el.id || undefined, name: el.name || undefined,
          placeholder: el.placeholder || undefined, ariaLabel: el.getAttribute('aria-label') || undefined,
          value: el.type === 'password' ? undefined : clean(el.value).slice(0, 180),
          checked: (el.type === 'checkbox' || el.type === 'radio') ? Boolean(el.checked) : undefined,
          disabled: Boolean(el.disabled), required: Boolean(el.required), options: tag === 'SELECT' ? Array.from(el.options || []).slice(0, 50).map((o) => ({ text: clean(o.text).slice(0, 100), value: o.value, selected: o.selected })) : undefined,
        }, maxInputs);
      } else if (tag === 'FORM') {
        maybePush(seen.forms, `${el.action || ''}:${el.method || ''}:${el.id || ''}`, forms, { id: el.id || undefined, name: el.name || undefined, action: el.action || undefined, method: (el.method || 'get').toLowerCase() }, 50);
      } else if (tag === 'META') {
        const key = el.getAttribute('name') || el.getAttribute('property') || el.getAttribute('http-equiv') || '';
        maybePush(seen.metas, key, metas, { name: el.getAttribute('name') || undefined, property: el.getAttribute('property') || undefined, content: clean(el.content).slice(0, 1000) }, 40);
      } else if (tag === 'SCRIPT' && String(el.type || '').toLowerCase() === 'application/ld+json') {
        jsonLd.push(String(el.textContent || '').slice(0, 8000));
      }
    }
    const children = [];
    if (includeShadow && root.shadowRoot) children.push(...root.shadowRoot.childNodes);
    if (root.childNodes) children.push(...root.childNodes);
    for (const child of children) visit(child);
    if (root.nodeType === Node.ELEMENT_NODE && root.tagName === 'IFRAME') {
      try { if (root.contentDocument) visit(root.contentDocument); } catch {}
    }
  };
  visit(document);
  const selection = clean(window.getSelection()?.toString() || '').slice(0, 3000);
  return {
    url: location.href,
    title: document.title,
    lang: document.documentElement.lang || undefined,
    description: document.querySelector('meta[name="description"]')?.content || undefined,
    text: chunks.join(' ').slice(0, maxTextChars),
    textLength: textLen,
    links, images, inputs, buttons, headings, forms, metas, jsonLd,
    selection: selection || undefined,
    viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight },
    counts: { links: links.length, images: images.length, inputs: inputs.length, buttons: buttons.length, headings: headings.length, forms: forms.length },
    via: 'scripting-extract',
    extractedAt: Date.now(),
  };
}

function describeElementInTab(el, textNeedle) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const rect = el.getBoundingClientRect();
  const style = window.getComputedStyle(el);
  const visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
  const attrs = {};
  for (const name of ['id', 'name', 'type', 'role', 'aria-label', 'placeholder', 'title', 'href', 'src', 'alt', 'data-testid', 'data-dsh-ref']) {
    const v = el.getAttribute && el.getAttribute(name);
    if (v !== null && v !== '') attrs[name] = String(v).slice(0, 500);
  }
  const fullText = clean(el.innerText || el.textContent || '');
  return {
    tag: String(el.tagName || '').toLowerCase(),
    text: textNeedle ? fullText.slice(0, 600) : fullText.slice(0, 300),
    attrs,
    visible,
    rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height), pageX: Math.round(rect.left + window.scrollX), pageY: Math.round(rect.top + window.scrollY) },
    value: (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') && el.type !== 'password' ? String(el.value || '').slice(0, 500) : undefined,
    checked: (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) ? Boolean(el.checked) : undefined,
    disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
  };
}

function queryPageInTab(opts = {}) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const ref = opts.ref ? String(opts.ref).replace(/^\[|\]$/g, '') : '';
  const selector = opts.selector || (ref ? `[data-dsh-ref="${ref.replace(/"/g, '\\"')}"]` : '');
  const textNeedle = clean(opts.text || '').toLowerCase();
  const limit = Math.min(Math.max(Number(opts.limit || 20), 1), 200);
  const includeShadow = opts.includeShadow !== false;
  if (!selector && !textNeedle) throw new Error('Berikan selector, ref, atau text.');
  if (selector) {
    try { document.createDocumentFragment().querySelector(selector); } catch { throw new Error(`Selector CSS tidak valid: ${selector}`); }
  }
  const matches = [];
  const visited = new Set();
  let visitedCount = 0;
  // Keep this helper INSIDE queryPageInTab: chrome.scripting serializes only this
  // function body, so any module-level helper would be undefined in the page.
  const describeElement = (el, needle) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
    const attrs = {};
    for (const name of ['id', 'name', 'type', 'role', 'aria-label', 'placeholder', 'title', 'href', 'src', 'alt', 'data-testid', 'data-dsh-ref']) {
      const v = el.getAttribute && el.getAttribute(name);
      if (v !== null && v !== '') attrs[name] = String(v).slice(0, 500);
    }
    const fullText = clean(el.innerText || el.textContent || '');
    return {
      tag: String(el.tagName || '').toLowerCase(),
      text: needle ? fullText.slice(0, 600) : fullText.slice(0, 300),
      attrs,
      visible,
      rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height), pageX: Math.round(rect.left + window.scrollX), pageY: Math.round(rect.top + window.scrollY) },
      value: (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') && el.type !== 'password' ? String(el.value || '').slice(0, 500) : undefined,
      checked: (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) ? Boolean(el.checked) : undefined,
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    };
  };
  const walk = (node) => {
    if (!node || visited.has(node) || visitedCount > 40000) return;
    visited.add(node);
    if (node.nodeType === Node.ELEMENT_NODE) {
      visitedCount += 1;
      const el = node;
      if (selector) {
        try { if (el.matches(selector)) matches.push(el); } catch {}
      } else if (textNeedle) {
        const t = clean(el.textContent).toLowerCase();
        if (t.includes(textNeedle)) matches.push(el);
      }
    }
    if (includeShadow && node.shadowRoot) {
      for (const c of node.shadowRoot.children || []) walk(c);
    }
    if (node.children) for (const c of node.children) walk(c);
    if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IFRAME') {
      try { if (node.contentDocument) walk(node.contentDocument.documentElement); } catch {}
    }
  };
  walk(document.documentElement);
  let candidateNodes = matches;
  if (textNeedle && !selector) {
    const set = new Set(matches);
    candidateNodes = matches.filter((n) => !Array.from(n.querySelectorAll('*')).some((d) => set.has(d)));
  }
  const total = candidateNodes.length;
  const results = candidateNodes.slice(0, limit).map((el) => describeElement(el, textNeedle));
  return {
    url: location.href,
    title: document.title,
    selector: selector || undefined,
    text: textNeedle || undefined,
    count: results.length,
    total,
    truncated: total > limit,
    matches: results,
    via: 'scripting-query',
  };
}

function highlightPageInTab(opts = {}) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const ref = opts.ref ? String(opts.ref).replace(/^\[|\]$/g, '') : '';
  const selector = opts.selector || (ref ? `[data-dsh-ref="${ref.replace(/"/g, '\\"')}"]` : '');
  const textNeedle = clean(opts.text || '').toLowerCase();
  const durationMs = Math.min(Math.max(Number(opts.durationMs || 2600), 500), 12000);
  const color = /^#[0-9a-f]{3,8}$/i.test(String(opts.color || '')) ? String(opts.color) : '#4d6bfe';
  if (!selector && !textNeedle) throw new Error('Berikan selector, ref, atau text untuk highlight.');
  if (selector) {
    try { document.createDocumentFragment().querySelector(selector); } catch { throw new Error(`Selector CSS tidak valid: ${selector}`); }
  }
  document.querySelectorAll('.dsh-script-highlight').forEach((n) => n.remove());
  const found = [];
  const visited = new Set();
  const walk = (node) => {
    if (!node || visited.has(node) || found.length >= 30) return;
    visited.add(node);
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node;
      if (selector) {
        try { if (el.matches(selector)) found.push(el); } catch {}
      } else if (textNeedle) {
        const t = clean(el.textContent).toLowerCase();
        if (t.includes(textNeedle)) found.push(el);
      }
    }
    if (node.shadowRoot) for (const c of node.shadowRoot.children || []) walk(c);
    if (node.children) for (const c of node.children) walk(c);
  };
  walk(document.documentElement);
  let targets = found;
  if (textNeedle && !selector) {
    const set = new Set(found);
    targets = found.filter((n) => !Array.from(n.querySelectorAll('*')).some((d) => set.has(d)));
  }
  targets = targets.slice(0, Math.min(Math.max(Number(opts.limit || 10), 1), 30));
  if (!targets.length) throw new Error('Elemen untuk di-highlight tidak ditemukan.');
  const created = [];
  targets.forEach((el, index) => {
    if (opts.scrollIntoView !== false) {
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' }); } catch {}
    }
    const rect = el.getBoundingClientRect();
    const box = document.createElement('div');
    box.className = 'dsh-script-highlight';
    box.setAttribute('data-dsh-highlight', String(index));
    Object.assign(box.style, {
      position: 'absolute',
      left: `${Math.round(rect.left + window.scrollX)}px`,
      top: `${Math.round(rect.top + window.scrollY)}px`,
      width: `${Math.max(2, Math.round(rect.width))}px`,
      height: `${Math.max(2, Math.round(rect.height))}px`,
      border: `2px solid ${color}`,
      background: `${color}22`,
      borderRadius: '6px',
      boxSizing: 'border-box',
      zIndex: '2147483646',
      pointerEvents: 'none',
    });
    if (opts.label && index === 0) {
      const tag = document.createElement('span');
      tag.textContent = String(opts.label).slice(0, 80);
      Object.assign(tag.style, {
        position: 'absolute', left: '0', top: '-24px', background: color, color: '#fff',
        font: '600 12px/1.4 system-ui, sans-serif', padding: '3px 7px', borderRadius: '5px', whiteSpace: 'nowrap',
      });
      box.appendChild(tag);
    }
    (document.body || document.documentElement).appendChild(box);
    created.push(box);
  });
  setTimeout(() => created.forEach((n) => n.remove()), durationMs);
  return { highlighted: targets.length, durationMs, color, via: 'scripting-highlight' };
}

function clearHighlightsInTab() {
  const nodes = document.querySelectorAll('.dsh-script-highlight');
  nodes.forEach((n) => n.remove());
  return { cleared: nodes.length, via: 'scripting-clear-highlights' };
}

async function handleScripting(params = {}) {
  const action = String(params.action || 'extract').toLowerCase();
  const tab = await deps.resolveTargetTab(params.tabId);
  if (deps.isRestrictedUrl(tab.url || '')) {
    throw new Error(`Scripting tidak tersedia pada halaman internal Chrome (${tab.url || 'unknown'}). Gunakan screenshot/CDP.`);
  }
  const target = { tabId: tab.id };
  if (params.allFrames === true) target.allFrames = true;

  if (action === 'extract') {
    const results = await chrome.scripting.executeScript({
      target,
      func: extractPageInTab,
      args: [{
        maxTextChars: params.maxTextChars,
        maxLinks: params.maxLinks,
        maxImages: params.maxImages,
        maxInputs: params.maxInputs,
        includeShadow: params.includeShadow,
      }],
    });
    const result = params.allFrames === true ? results.map((r) => r.result) : results[0]?.result;
    return result;
  }

  if (action === 'query') {
    const results = await chrome.scripting.executeScript({
      target,
      func: queryPageInTab,
      args: [{ selector: params.selector, ref: params.ref, text: params.text, limit: params.limit, includeShadow: params.includeShadow }],
    });
    return params.allFrames === true ? results.map((r) => r.result) : results[0]?.result;
  }

  if (action === 'highlight') {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: highlightPageInTab,
      args: [{ selector: params.selector, ref: params.ref, text: params.text, limit: params.limit, color: params.color, label: params.label, durationMs: params.durationMs, scrollIntoView: params.scrollIntoView }],
    });
    return results[0]?.result;
  }

  if (action === 'clear_highlights') {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: clearHighlightsInTab });
    return results[0]?.result || { cleared: 0, via: 'scripting-clear-highlights' };
  }

  if (action === 'inject_css') {
    const css = String(params.css || '').trim();
    if (!css) throw new Error('action=inject_css membutuhkan css.');
    await chrome.scripting.insertCSS({ target: { tabId: tab.id }, css });
    return { injected: true, length: css.length, tabId: tab.id, via: 'scripting.insertCSS' };
  }

  throw new Error(`Aksi scripting tidak dikenal: ${action}. Gunakan extract|query|highlight|clear_highlights|inject_css.`);
}

// ── webNavigation event buffer + waiters ─────────────────────────────────────

const NAV_EVENT_GROUPS = {
  before_navigate: ['before_navigate'],
  committed: ['committed'],
  dom_content_loaded: ['dom_content_loaded'],
  completed: ['completed'],
  history_state_updated: ['history_state_updated'],
  reference_fragment_updated: ['reference_fragment_updated'],
  error_occurred: ['error_occurred'],
  created_navigation_target: ['created_navigation_target'],
  settled: ['completed', 'history_state_updated', 'reference_fragment_updated', 'error_occurred'],
  any: ['before_navigate', 'committed', 'dom_content_loaded', 'completed', 'history_state_updated', 'reference_fragment_updated', 'error_occurred', 'created_navigation_target'],
};

const navigationEvents = [];
const navigationWaiters = new Set();
let navigationSeq = 0;

function normalizeNavEvent(value) {
  const raw = String(value || 'completed').trim().toLowerCase().replace(/-/g, '_');
  const aliases = {
    before: 'before_navigate', commit: 'committed', dom_ready: 'dom_content_loaded', complete: 'completed',
    load: 'completed', spa: 'history_state_updated', history: 'history_state_updated', history_state: 'history_state_updated',
    fragment: 'reference_fragment_updated', ref_fragment: 'reference_fragment_updated', error: 'error_occurred',
    new_target: 'created_navigation_target',
  };
  const key = aliases[raw] || raw;
  if (!NAV_EVENT_GROUPS[key]) throw new Error(`Event navigasi tidak dikenal: ${value}. Gunakan ${Object.keys(NAV_EVENT_GROUPS).join('|')}.`);
  return key;
}

function recordNavigationEvent(kind, details = {}) {
  const event = {
    seq: ++navigationSeq,
    event: kind,
    tabId: details.tabId,
    frameId: details.frameId ?? 0,
    parentFrameId: details.parentFrameId ?? -1,
    url: details.url || '',
    ...(details.error ? { error: details.error } : {}),
    ...(details.sourceTabId !== undefined ? { sourceTabId: details.sourceTabId } : {}),
    timeStamp: details.timeStamp || Date.now(),
    recordedAt: Date.now(),
  };
  navigationEvents.push(event);
  if (navigationEvents.length > 800) navigationEvents.splice(0, navigationEvents.length - 800);
  for (const waiter of [...navigationWaiters]) {
    if (matchNavigationWaiter(waiter, event)) {
      clearTimeout(waiter.timer);
      navigationWaiters.delete(waiter);
      waiter.resolve({ matched: true, timedOut: false, ...event });
    }
  }
}

function matchNavigationWaiter(waiter, event) {
  if (event.tabId !== waiter.tabId) return false;
  if (!NAV_EVENT_GROUPS[waiter.event].includes(event.event)) return false;
  const frameId = waiter.frameId;
  if (frameId !== null && frameId !== undefined) {
    if (event.frameId !== frameId) return false;
  } else if (!waiter.includeIframes && event.frameId !== 0) {
    return false;
  }
  if (waiter.urlContains && !String(event.url).toLowerCase().includes(waiter.urlContains.toLowerCase())) return false;
  if (waiter.urlRegex) {
    try { if (!waiter.urlRegex.test(event.url || '')) return false; } catch { return false; }
  }
  return true;
}

function parseSince(value) {
  if (value === undefined || value === null || value === '') return Date.now();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const num = Number(value);
  if (Number.isFinite(num)) return num;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function compileRegex(pattern) {
  if (!pattern) return null;
  try { return new RegExp(String(pattern), 'i'); } catch (err) { throw new Error(`urlRegex tidak valid: ${err.message}`); }
}

async function waitNavigation(params = {}) {
  const tab = await deps.resolveTargetTab(params.tabId);
  const tabId = tab.id;
  const event = normalizeNavEvent(params.event || 'completed');
  const timeoutMs = clampNumber(params.timeoutMs, 20_000, 500, 30_000);
  const frameId = params.frameId === undefined || params.frameId === null ? null : Number(params.frameId);
  const includeIframes = params.includeIframes === true || frameId !== null;
  const urlContains = params.urlContains ? String(params.urlContains) : '';
  const urlRegex = compileRegex(params.urlRegex);
  const since = parseSince(params.since);
  const waiter = { tabId, event, frameId, includeIframes, urlContains, urlRegex };
  const earlier = navigationEvents.find((e) => e.recordedAt >= since && matchNavigationWaiter(waiter, e));
  if (earlier) return { matched: true, timedOut: false, alreadyOccurred: true, ...earlier };

  return await new Promise((resolve) => {
    const pending = {
      ...waiter,
      resolve,
      timer: setTimeout(() => {
        navigationWaiters.delete(pending);
        resolve({
          matched: false, timedOut: true, tabId, event, timeoutMs, includeIframes, frameId: frameId ?? undefined,
          hint: 'Tidak ada sinyal webNavigation yang cocok dalam timeout. Gunakan chrome_navigation_events untuk melihat event terakhir atau coba event=history_state_updated untuk SPA.',
        });
      }, timeoutMs),
    };
    navigationWaiters.add(pending);
  });
}

async function handleNavigationEvents(params = {}) {
  const action = String(params.action || 'events').toLowerCase();
  if (action === 'clear') {
    const count = navigationEvents.length;
    navigationEvents.length = 0;
    return { action, cleared: count };
  }
  if (action === 'state') {
    const latestByTab = {};
    for (let i = navigationEvents.length - 1; i >= 0; i -= 1) {
      const e = navigationEvents[i];
      if (!(e.tabId in latestByTab)) latestByTab[e.tabId] = e;
    }
    return { action, total: navigationEvents.length, pendingWaiters: navigationWaiters.size, latestByTab, scale: 'route-priority-scale', via: 'webNavigation' };
  }
  if (action === 'events' || action === 'list') {
    const limit = clampNumber(params.limit, 50, 1, 300);
    const tabId = params.tabId === undefined || params.tabId === null ? null : Number(params.tabId);
    const includeIframes = params.includeIframes === true;
    let events = navigationEvents;
    if (tabId !== null) events = events.filter((e) => e.tabId === tabId);
    if (!includeIframes) events = events.filter((e) => e.frameId === 0);
    if (params.event) {
      const wanted = NAV_EVENT_GROUPS[normalizeNavEvent(params.event)] || [normalizeNavEvent(params.event)];
      events = events.filter((e) => wanted.includes(e.event));
    }
    return { action, total: events.length, returned: Math.min(events.length, limit), events: events.slice(-limit), via: 'webNavigation' };
  }
  throw new Error(`Aksi navigation_events tidak dikenal: ${action}. Gunakan events|state|clear.`);
}

function registerNavigationListeners() {
  if (!chrome.webNavigation) return;
  const bind = (apiEvent, kind) => {
    apiEvent?.addListener?.((details) => recordNavigationEvent(kind, {
      tabId: details.tabId,
      frameId: details.frameId,
      parentFrameId: details.parentFrameId,
      url: details.url,
      error: details.error,
      sourceTabId: details.sourceTabId,
      timeStamp: details.timeStamp,
    }));
  };
  bind(chrome.webNavigation.onBeforeNavigate, 'before_navigate');
  bind(chrome.webNavigation.onCommitted, 'committed');
  bind(chrome.webNavigation.onDOMContentLoaded, 'dom_content_loaded');
  bind(chrome.webNavigation.onCompleted, 'completed');
  bind(chrome.webNavigation.onHistoryStateUpdated, 'history_state_updated');
  bind(chrome.webNavigation.onReferenceFragmentUpdated, 'reference_fragment_updated');
  bind(chrome.webNavigation.onErrorOccurred, 'error_occurred');
  bind(chrome.webNavigation.onCreatedNavigationTarget, 'created_navigation_target');
}
registerNavigationListeners();

// ── Alarms ───────────────────────────────────────────────────────────────────

const alarmEvents = [];
const alarmWaiters = new Set();
const KEEPALIVE_ALARM_NAME = 'dsh-bridge-keepalive';

function recordAlarmEvent(alarm) {
  const event = {
    name: alarm.name,
    scheduledTime: alarm.scheduledTime,
    periodInMinutes: alarm.periodInMinutes,
    firedAt: Date.now(),
  };
  alarmEvents.push(event);
  if (alarmEvents.length > 200) alarmEvents.splice(0, alarmEvents.length - 200);
  for (const waiter of [...alarmWaiters]) {
    if (!waiter.name || waiter.name === event.name) {
      clearTimeout(waiter.timer);
      alarmWaiters.delete(waiter);
      waiter.resolve({ fired: true, timedOut: false, ...event });
    }
  }
}

chrome.alarms?.onAlarm?.addListener?.((alarm) => recordAlarmEvent(alarm));

async function waitAlarm(params = {}) {
  const timeoutMs = clampNumber(params.timeoutMs, 15_000, 500, 30_000);
  const name = params.name ? String(params.name) : '';
  const waiter = { name, resolve: null, timer: null };
  return await new Promise((resolve) => {
    waiter.resolve = resolve;
    waiter.timer = setTimeout(() => {
      alarmWaiters.delete(waiter);
      resolve({ fired: false, timedOut: true, name: name || undefined, timeoutMs });
    }, timeoutMs);
    alarmWaiters.add(waiter);
  });
}

async function handleAlarms(params = {}) {
  const action = String(params.action || 'list').toLowerCase();
  if (action === 'list') {
    const alarms = await chrome.alarms.getAll();
    return { action, count: alarms.length, alarms: alarms.sort((a, b) => a.scheduledTime - b.scheduledTime), via: 'chrome.alarms.getAll' };
  }
  if (action === 'create') {
    const name = String(params.name || `dsh-task-${Date.now()}`);
    const info = {};
    if (params.when !== undefined && Number.isFinite(Number(params.when))) {
      info.when = Number(params.when);
    } else {
      const period = params.periodInMinutes !== undefined ? Number(params.periodInMinutes) : undefined;
      const delay = params.delayInMinutes !== undefined ? Number(params.delayInMinutes) : period;
      if (!Number.isFinite(delay) || delay <= 0) throw new Error('alarm create membutuhkan when, delayInMinutes, atau periodInMinutes.');
      info.delayInMinutes = Math.max(0.5, delay);
      if (period !== undefined) info.periodInMinutes = Math.max(0.5, period);
    }
    await chrome.alarms.create(name, info);
    const alarm = await chrome.alarms.get(name);
    return { action, created: true, name, alarm, via: 'chrome.alarms.create' };
  }
  if (action === 'clear') {
    if (params.name) {
      const name = String(params.name);
      const cleared = await chrome.alarms.clear(name);
      return { action, cleared, name, via: 'chrome.alarms.clear' };
    }
    const all = await chrome.alarms.getAll();
    const cleared = [];
    for (const alarm of all) {
      if (alarm.name === KEEPALIVE_ALARM_NAME) continue;
      if (await chrome.alarms.clear(alarm.name)) cleared.push(alarm.name);
    }
    return { action, cleared: cleared.length, clearedNames: cleared, via: 'chrome.alarms.clear' };
  }
  if (action === 'events' || action === 'list_events') {
    const limit = clampNumber(params.limit, 100, 1, 200);
    const events = params.name ? alarmEvents.filter((e) => e.name === String(params.name)) : alarmEvents;
    return { action, total: events.length, events: events.slice(-limit), via: 'chrome.alarms.onAlarm' };
  }
  if (action === 'clear_events') {
    const count = alarmEvents.length;
    alarmEvents.length = 0;
    return { action, cleared: count };
  }
  if (action === 'wait') {
    return { action, ...(await waitAlarm(params)) };
  }
  throw new Error(`Aksi alarms tidak dikenal: ${action}. Gunakan list|create|clear|events|clear_events|wait.`);
}

// ── Sessions ─────────────────────────────────────────────────────────────────

function summarizeSessionItem(session) {
  if (!session) return null;
  if (session.tab) {
    const t = session.tab;
    return {
      type: 'tab', sessionId: t.sessionId, tabId: t.id, windowId: t.windowId, title: t.title || '', url: t.url || '',
      index: t.index, pinned: Boolean(t.pinned), active: Boolean(t.active),
    };
  }
  if (session.window) {
    const w = session.window;
    return {
      type: 'window', sessionId: w.sessionId, windowId: w.id, title: w.title || '', tabCount: (w.tabs || []).length,
      tabs: (w.tabs || []).map((t) => ({ tabId: t.id, title: t.title || '', url: t.url || '', sessionId: t.sessionId })),
    };
  }
  return { ...session };
}

async function handleSessions(params = {}) {
  const action = String(params.action || 'recently_closed').toLowerCase();
  const maxResults = clampNumber(params.maxResults, 10, 1, 25);
  if (action === 'recently_closed' || action === 'list') {
    const sessions = await chrome.sessions.getRecentlyClosed({ maxResults });
    const items = sessions.map(summarizeSessionItem);
    return { action, count: items.length, items, via: 'chrome.sessions.getRecentlyClosed' };
  }
  if (action === 'restore' || action === 'restore_last') {
    const sessionId = action === 'restore' && params.sessionId ? String(params.sessionId) : undefined;
    const restored = sessionId ? await chrome.sessions.restore(sessionId) : await chrome.sessions.restore();
    if (!restored) throw new Error('Tidak ada sesi yang dapat dipulihkan.');
    return { action, restored: true, item: summarizeSessionItem(restored), via: 'chrome.sessions.restore' };
  }
  if (action === 'devices') {
    const devices = await chrome.sessions.getDevices({ maxResults });
    return { action, count: devices.length, devices, via: 'chrome.sessions.getDevices' };
  }
  throw new Error(`Aksi sessions tidak dikenal: ${action}. Gunakan recently_closed|restore|restore_last|devices.`);
}

// ── Dispatcher ───────────────────────────────────────────────────────────────

export function configureAdvanced(nextDeps = {}) {
  deps = { ...deps, ...nextDeps };
}

export async function initializeAdvanced(nextDeps = {}) {
  configureAdvanced(nextDeps);
  try {
    await applyNetworkPolicy(await getNetworkPolicy());
  } catch (err) {
    console.warn('[DeepSeek in Chrome] network policy initialization:', err?.message || err);
  }
}

export async function executeAdvancedRpc(method, params = {}) {
  switch (method) {
    case 'cookies': return { handled: true, result: await handleCookies(params) };
    case 'clipboard': return { handled: true, result: await handleClipboard(params) };
    case 'network_rules': return { handled: true, result: await handleNetworkRules(params) };
    case 'scripting': return { handled: true, result: await handleScripting(params) };
    case 'navigation_events': return { handled: true, result: await handleNavigationEvents(params) };
    case 'wait_navigation': return { handled: true, result: await waitNavigation(params) };
    case 'alarms': return { handled: true, result: await handleAlarms(params) };
    case 'sessions': return { handled: true, result: await handleSessions(params) };
    case 'compress_image': return { handled: true, result: await handleCompressImage(params) };
    default: return { handled: false, result: undefined };
  }
}
