/**
 * DeepSeek in Chrome — Manifest V3 Service Worker (v2.0 Full Agentic)
 *
 * Bridges DeepSeek Harness (ws://127.0.0.1:18792 + Native Messaging host) with
 * full browser-level automation:
 *  - Chrome DevTools Protocol (chrome.debugger): trusted click/type/key, drag,
 *    hover, direct local file upload (<input type="file"> incl. Shadow DOM),
 *    full-page screenshots, JS evaluation, and alert/confirm dialogs
 *  - Tabs, Tab Groups ("DeepSeek"), Downloads, Bookmarks, History, Notifications
 *  - Side Panel live sync & right-click context menus
 */

import {
  cdpClick,
  cdpDrag,
  cdpEvalJs,
  cdpFullScreenshot,
  cdpHandleDialog,
  cdpHover,
  cdpPressKey,
  cdpTypeText,
  cdpUploadFile,
  detachAll,
} from './cdp.js';
import { executeAdvancedRpc, initializeAdvanced } from './advanced.js';
import { compressImageViaOffscreen } from './offscreen-client.js';
import {
  ROUTE_PRIORITY_SCALE,
  getRoutePlan,
  listRouteIntents,
  materializeRouteParams,
} from './route-priority-scale.js';

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:18792';
const NATIVE_HOST_NAME = 'com.deepseek.harness.chrome';
const KEEPALIVE_ALARM = 'dsh-bridge-keepalive';
const MENU_ASK_SELECTION = 'dsh-ask-selection';
const MENU_SUMMARIZE_PAGE = 'dsh-summarize-page';
const MENU_OPEN_PANEL = 'dsh-open-panel';

let ws = null;
let connecting = false;
let reconnectTimer = null;
let currentBridgeUrl = DEFAULT_BRIDGE_URL;
let activeRpcCount = 0;

// ── Utilities ────────────────────────────────────────────────────────────────

function isRestrictedUrl(url = '') {
  return (
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

async function getBridgeUrl() {
  try {
    const stored = await chrome.storage.local.get({ bridgeUrl: DEFAULT_BRIDGE_URL });
    const raw = String(stored.bridgeUrl || DEFAULT_BRIDGE_URL).trim();
    if (raw.startsWith('ws://127.0.0.1') || raw.startsWith('ws://localhost')) {
      return raw;
    }
  } catch {}
  return DEFAULT_BRIDGE_URL;
}

async function updateBadge(state) {
  try {
    if (state === 'active') {
      await chrome.action.setBadgeText({ text: 'ACT' });
      await chrome.action.setBadgeBackgroundColor({ color: '#4D6BFE' });
    } else if (state === 'connected') {
      await chrome.action.setBadgeText({ text: 'ON' });
      await chrome.action.setBadgeBackgroundColor({ color: '#10B981' });
    } else {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#64748B' });
    }
  } catch {}
}

async function setConnectedState(connected) {
  try {
    await chrome.storage.session.set({ bridgeConnected: connected });
  } catch {}
  await updateBadge(connected ? (activeRpcCount > 0 ? 'active' : 'connected') : 'offline');
  try {
    await chrome.runtime.sendMessage({ type: 'EXTENSION_BRIDGE_STATUS', connected });
  } catch {}
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tabs.length > 0) return tabs[0];
  const fallback = await chrome.tabs.query({ active: true });
  return fallback[0] || null;
}

async function resolveTargetTab(tabId) {
  if (typeof tabId === 'number') {
    return await chrome.tabs.get(tabId);
  }
  const active = await getActiveTab();
  if (!active) throw new Error('Tidak ada tab Google Chrome yang aktif.');
  return active;
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ['content/agent-overlay.css'],
    });
  } catch {}

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/agent-overlay.js'],
  });
}

async function sendDomAction(tab, action, params = {}) {
  if (isRestrictedUrl(tab.url)) {
    throw new Error(`Halaman internal Chrome tidak dapat diotomatisasi (${tab.url || 'unknown'}). Buka halaman web biasa (http/https).`);
  }

  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'DSH_DOM_ACTION', action, params });
    if (res && typeof res === 'object') {
      if (res.ok) return res.result;
      throw new Error(res.error || `Gagal menjalankan ${action}`);
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (!msg.includes('Receiving end does not exist') && !msg.includes('Could not establish connection')) {
      throw err;
    }
  }

  await ensureContentScript(tab.id);
  const retry = await chrome.tabs.sendMessage(tab.id, { type: 'DSH_DOM_ACTION', action, params });
  if (retry?.ok) return retry.result;
  throw new Error(retry?.error || `Gagal menjalankan ${action} pada tab ${tab.id}`);
}

async function safeVisualFeedback(tab, label, x = null, y = null) {
  if (isRestrictedUrl(tab.url)) return;
  try {
    await sendDomAction(tab, 'visual_feedback', { label, x, y });
  } catch {}
}

async function resolvePointForCdp(tab, params, overlayLabel, ripple = false) {
  if (typeof params.x === 'number' && typeof params.y === 'number') {
    await safeVisualFeedback(tab, overlayLabel, params.x, params.y);
    return { x: params.x, y: params.y, label: `(${Math.round(params.x)}, ${Math.round(params.y)})` };
  }
  if (params.ref || params.selector || params.text) {
    const located = await sendDomAction(tab, 'locate_element', {
      ref: params.ref,
      selector: params.selector,
      text: params.text,
      overlayLabel,
      ripple,
    });
    return { x: located.x, y: located.y, label: located.label };
  }
  throw new Error('Berikan salah satu: ref, selector, text, atau koordinat (x, y).');
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const current = await chrome.tabs.get(tabId);
  if (current.status === 'complete') return current;

  return await new Promise((resolve) => {
    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      try {
        resolve(await chrome.tabs.get(tabId));
      } catch {
        resolve(current);
      }
    };

    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        void finish();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    const timer = setTimeout(() => { void finish(); }, timeoutMs);
  });
}

async function compressScreenshotPayload(payload, params = {}) {
  if (params.compress === false) {
    return { ...payload, compression: { enabled: false, via: 'raw-screenshot' } };
  }
  try {
    const compressed = await compressImageViaOffscreen({
      imageBase64: payload.imageBase64,
      mimeType: payload.mimeType,
      maxWidth: params.maxWidth ?? 1600,
      maxHeight: params.maxHeight ?? 0,
      quality: params.compressQuality ?? params.quality ?? 82,
      format: params.compressFormat || undefined,
    });
    return {
      ...payload,
      imageBase64: compressed.imageBase64,
      mimeType: compressed.mimeType,
      compression: {
        enabled: true,
        compressed: compressed.compressed,
        width: compressed.width,
        height: compressed.height,
        originalWidth: compressed.originalWidth,
        originalHeight: compressed.originalHeight,
        scale: compressed.scale,
        quality: compressed.quality,
        estimatedBytes: compressed.estimatedBytes,
        via: compressed.via,
      },
    };
  } catch (err) {
    return {
      ...payload,
      compression: {
        enabled: true,
        compressed: false,
        error: String(err?.message || err),
        fallback: 'raw-screenshot',
      },
    };
  }
}

async function findOrAddToDeepSeekGroup(tabIds, title = 'DeepSeek', color = 'blue') {
  const ids = Array.isArray(tabIds) ? tabIds.filter((n) => typeof n === 'number') : [];
  if (ids.length === 0) throw new Error('Minimal satu tabId diperlukan.');

  let targetGroupId = null;
  try {
    const groups = await chrome.tabGroups.query({ title });
    if (groups.length > 0) {
      targetGroupId = groups[0].id;
    }
  } catch {}

  const groupId = targetGroupId !== null
    ? await chrome.tabs.group({ groupId: targetGroupId, tabIds: ids })
    : await chrome.tabs.group({ tabIds: ids });

  try {
    await chrome.tabGroups.update(groupId, { title, color });
  } catch {}

  return groupId;
}

async function wakeNativeHost() {
  try {
    const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { action: 'launch_host' });
    return { ok: true, response };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

// ── 30 Full Agentic Chrome RPC Handlers ──────────────────────────────────────

async function executeRpc(method, params = {}) {
  switch (method) {
    case 'status': {
      const [windows, activeTab, allTabs] = await Promise.all([
        chrome.windows.getAll({ populate: false }),
        getActiveTab(),
        chrome.tabs.query({}),
      ]);
      return {
        connected: true,
        extensionVersion: chrome.runtime.getManifest().version,
        capabilities: [
          'debugger_cdp',
          'file_upload',
          'drag_hover',
          'trusted_input',
          'downloads',
          'bookmarks',
          'history',
          'notifications',
          'native_messaging',
          'tab_groups',
          'cookies',
          'clipboard',
          'declarative_net_request',
          'offscreen_canvas',
          'scripting_dom',
          'webnavigation_events',
          'alarms',
          'sessions',
          'route_priority_scale',
          'fallback_router',
        ],
        permissions: chrome.runtime.getManifest().permissions || [],
        routePriorityScale: ROUTE_PRIORITY_SCALE,
        routeIntents: listRouteIntents(),
        windowCount: windows.length,
        tabCount: allTabs.length,
        activeTab: activeTab
          ? {
              tabId: activeTab.id,
              windowId: activeTab.windowId,
              title: activeTab.title || '',
              url: activeTab.url || '',
              restricted: isRestrictedUrl(activeTab.url),
            }
          : null,
      };
    }

    case 'list_tabs': {
      const query = params.currentWindowOnly ? { lastFocusedWindow: true } : {};
      const tabs = await chrome.tabs.query(query);
      return {
        count: tabs.length,
        tabs: tabs.map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          index: t.index,
          title: t.title || '',
          url: t.url || '',
          active: Boolean(t.active),
          pinned: Boolean(t.pinned),
          groupId: t.groupId ?? -1,
        })),
      };
    }

    case 'open_tab': {
      let url = String(params.url || '').trim();
      if (!url) throw new Error('Parameter url wajib diisi.');
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
        url = `https://${url}`;
      }
      const active = params.active !== false;
      const tab = await chrome.tabs.create({ url, active });
      let groupId = -1;
      if (params.groupWithDeepSeek !== false && typeof tab.id === 'number') {
        try {
          groupId = await findOrAddToDeepSeekGroup([tab.id], 'DeepSeek', 'blue');
        } catch {}
      }
      const loaded = await waitForTabComplete(tab.id, 12000);
      return {
        tabId: loaded.id,
        windowId: loaded.windowId,
        url: loaded.url || url,
        title: loaded.title || '',
        groupId,
      };
    }

    case 'switch_tab': {
      const tab = await chrome.tabs.update(params.tabId, { active: true });
      if (tab?.windowId) {
        try { await chrome.windows.update(tab.windowId, { focused: true }); } catch {}
      }
      return { switched: true, tabId: tab.id, title: tab.title || '', url: tab.url || '' };
    }

    case 'close_tab': {
      await chrome.tabs.remove(params.tabId);
      return { closed: true, tabId: params.tabId };
    }

    case 'navigate': {
      const tab = await resolveTargetTab(params.tabId);
      const action = params.action || 'goto';
      if (action === 'back') {
        await chrome.tabs.goBack(tab.id);
      } else if (action === 'forward') {
        await chrome.tabs.goForward(tab.id);
      } else if (action === 'reload') {
        await chrome.tabs.reload(tab.id);
      } else {
        let url = String(params.url || '').trim();
        if (!url) throw new Error('Parameter url wajib diisi untuk action=goto.');
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
          url = `https://${url}`;
        }
        await chrome.tabs.update(tab.id, { url });
      }
      const updated = params.waitForLoad === false
        ? await chrome.tabs.get(tab.id)
        : await waitForTabComplete(tab.id, 15000);
      return {
        navigated: true,
        action,
        tabId: updated.id,
        url: updated.url || '',
        title: updated.title || '',
      };
    }

    case 'screenshot': {
      const tab = await resolveTargetTab(params.tabId);
      if (!tab.active) {
        await chrome.tabs.update(tab.id, { active: true });
        await new Promise((r) => setTimeout(r, 180));
      }
      const format = params.format === 'png' ? 'png' : 'jpeg';
      const quality = Math.min(Math.max(Number(params.quality || 82), 20), 100);
      const captureOpts = format === 'jpeg' ? { format, quality } : { format };
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, captureOpts);
      const commaIdx = dataUrl.indexOf(',');
      const imageBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
      return await compressScreenshotPayload({
        tabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
        imageBase64,
      }, params);
    }

    case 'full_screenshot': {
      const tab = await resolveTargetTab(params.tabId);
      if (isRestrictedUrl(tab.url)) {
        throw new Error('Full screenshot CDP tidak didukung pada halaman internal Chrome.');
      }
      const shot = await cdpFullScreenshot(tab.id, {
        format: params.format || 'jpeg',
        quality: params.quality || 78,
        fullPage: params.fullPage !== false,
      });
      return await compressScreenshotPayload({
        tabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        ...shot,
      }, params);
    }

    case 'click': {
      const tab = await resolveTargetTab(params.tabId);
      const useCdp = params.trusted !== false && !isRestrictedUrl(tab.url);
      if (useCdp) {
        const pt = await resolvePointForCdp(tab, params, 'DeepSeek mengklik elemen…', true);
        const res = await cdpClick(tab.id, {
          x: pt.x,
          y: pt.y,
          button: params.button || 'left',
          clickCount: params.doubleClick ? 2 : (params.tripleClick ? 3 : 1),
        });
        return { ...res, label: pt.label, url: tab.url || '' };
      }
      return await sendDomAction(tab, 'click', params);
    }

    case 'hover': {
      const tab = await resolveTargetTab(params.tabId);
      if (params.trusted === false) return await sendDomAction(tab, 'hover', params);
      const pt = await resolvePointForCdp(tab, params, 'DeepSeek mengarahkan kursor…', false);
      const res = await cdpHover(tab.id, { x: pt.x, y: pt.y });
      return { ...res, label: pt.label };
    }

    case 'drag': {
      const tab = await resolveTargetTab(params.tabId);
      if (params.trusted === false) return await sendDomAction(tab, 'drag', params);
      const fromPt = (typeof params.fromX === 'number' && typeof params.fromY === 'number')
        ? { x: params.fromX, y: params.fromY }
        : await resolvePointForCdp(tab, { ref: params.fromRef, selector: params.fromSelector }, 'DeepSeek menyeret elemen…', true);
      const toPt = (typeof params.toX === 'number' && typeof params.toY === 'number')
        ? { x: params.toX, y: params.toY }
        : await resolvePointForCdp(tab, { ref: params.toRef, selector: params.toSelector }, 'DeepSeek melepaskan seretan…', false);
      await safeVisualFeedback(tab, 'DeepSeek melakukan drag-and-drop…', fromPt.x, fromPt.y);
      return await cdpDrag(tab.id, {
        fromX: fromPt.x,
        fromY: fromPt.y,
        toX: toPt.x,
        toY: toPt.y,
        steps: params.steps || 18,
        button: params.button || 'left',
      });
    }

    case 'type': {
      const tab = await resolveTargetTab(params.tabId);
      if (params.trusted === true && !isRestrictedUrl(tab.url)) {
        if (params.ref || params.selector || (typeof params.x === 'number' && typeof params.y === 'number')) {
          const pt = await resolvePointForCdp(tab, params, 'DeepSeek mengetik teks…', true);
          await cdpClick(tab.id, { x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 60));
        } else {
          await safeVisualFeedback(tab, 'DeepSeek mengetik teks…');
        }
        return await cdpTypeText(tab.id, {
          text: params.text ?? '',
          clear: params.clear === true,
          pressEnter: Boolean(params.pressEnter),
        });
      }
      return await sendDomAction(tab, 'type', params);
    }

    case 'press_key': {
      const tab = await resolveTargetTab(params.tabId);
      if (params.trusted !== false && !isRestrictedUrl(tab.url)) {
        await safeVisualFeedback(tab, `DeepSeek menekan tombol "${params.key}"…`);
        return await cdpPressKey(tab.id, params);
      }
      return await sendDomAction(tab, 'press_key', params);
    }

    case 'upload_file': {
      const tab = await resolveTargetTab(params.tabId);
      if (isRestrictedUrl(tab.url)) {
        throw new Error('Upload file tidak dapat dilakukan pada halaman internal Chrome.');
      }
      await safeVisualFeedback(tab, 'DeepSeek mengunggah file lokal ke halaman…');
      return await cdpUploadFile(tab.id, params);
    }

    case 'eval_js': {
      const tab = await resolveTargetTab(params.tabId);
      if (isRestrictedUrl(tab.url)) {
        throw new Error('Evaluasi JS tidak didukung pada halaman internal Chrome.');
      }
      return await cdpEvalJs(tab.id, params);
    }

    case 'handle_dialog': {
      const tab = await resolveTargetTab(params.tabId);
      return await cdpHandleDialog(tab.id, params);
    }

    case 'group_tabs': {
      const groupId = await findOrAddToDeepSeekGroup(
        params.tabIds,
        params.title || 'DeepSeek',
        params.color || 'blue',
      );
      return { grouped: true, groupId, tabIds: params.tabIds };
    }

    case 'download': {
      const url = String(params.url || '').trim();
      if (!url) throw new Error('Parameter url wajib diisi untuk download.');
      const opts = { url, conflictAction: 'uniquify' };
      if (params.filename) opts.filename = String(params.filename);
      const downloadId = await chrome.downloads.download(opts);
      await new Promise((r) => setTimeout(r, 350));
      const [item] = await chrome.downloads.search({ id: downloadId });
      return {
        downloadId,
        url,
        filename: item?.filename || '',
        state: item?.state || 'in_progress',
        totalBytes: item?.totalBytes ?? -1,
      };
    }

    case 'list_downloads': {
      const limit = Math.min(Math.max(Number(params.limit || 20), 1), 100);
      const query = { limit, orderBy: ['-startTime'] };
      if (params.query) query.query = [String(params.query)];
      if (params.state) query.state = String(params.state);
      const items = await chrome.downloads.search(query);
      return {
        count: items.length,
        downloads: items.map((d) => ({
          id: d.id,
          filename: d.filename,
          url: d.url,
          mime: d.mime,
          state: d.state,
          bytesReceived: d.bytesReceived,
          totalBytes: d.totalBytes,
          startTime: d.startTime,
        })),
      };
    }

    case 'search_bookmarks': {
      const limit = Math.min(Math.max(Number(params.limit || 25), 1), 100);
      const nodes = params.query
        ? await chrome.bookmarks.search(String(params.query))
        : await chrome.bookmarks.getRecent(limit);
      return {
        count: Math.min(nodes.length, limit),
        bookmarks: nodes.slice(0, limit).map((b) => ({
          id: b.id,
          title: b.title || '',
          url: b.url || '',
          parentId: b.parentId || '',
        })),
      };
    }

    case 'add_bookmark': {
      let url = String(params.url || '').trim();
      let title = String(params.title || '').trim();
      if (!url) {
        const active = await getActiveTab();
        if (!active?.url) throw new Error('Berikan url atau buka tab aktif terlebih dahulu.');
        url = active.url;
        if (!title) title = active.title || url;
      }
      const created = await chrome.bookmarks.create({
        title: title || url,
        url,
        ...(params.parentId ? { parentId: String(params.parentId) } : {}),
      });
      return { created: true, id: created.id, title: created.title, url: created.url };
    }

    case 'search_history': {
      const maxResults = Math.min(Math.max(Number(params.limit || 25), 1), 100);
      const daysBack = Math.min(Math.max(Number(params.daysBack || 14), 1), 365);
      const startTime = Date.now() - daysBack * 24 * 60 * 60 * 1000;
      const items = await chrome.history.search({
        text: String(params.query || ''),
        maxResults,
        startTime,
      });
      return {
        count: items.length,
        history: items.map((h) => ({
          id: h.id,
          title: h.title || '',
          url: h.url || '',
          visitCount: h.visitCount ?? 0,
          lastVisitTime: h.lastVisitTime ? new Date(h.lastVisitTime).toISOString() : '',
        })),
      };
    }

    case 'notify': {
      const title = String(params.title || 'DeepSeek in Chrome').slice(0, 120);
      const message = String(params.message || '').slice(0, 400);
      if (!message) throw new Error('Parameter message wajib diisi untuk notifikasi.');
      const notifId = `dsh-notif-${Date.now()}`;
      await chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
        title,
        message,
        priority: 2,
      });
      return { notified: true, id: notifId, title, message };
    }

    case 'read_page':
    case 'select_option':
    case 'scroll':
    case 'wait':
    case 'get_selection':
    case 'extract_table':
    case 'read_console': {
      const tab = await resolveTargetTab(params.tabId);
      return await sendDomAction(tab, method, params);
    }

    case 'wait_tab_complete': {
      const tab = await resolveTargetTab(params.tabId);
      const timeoutMs = Math.min(Math.max(Number(params.timeoutMs || 15000), 500), 30000);
      const updated = await waitForTabComplete(tab.id, timeoutMs);
      return {
        tabId: updated.id,
        status: updated.status || 'unknown',
        url: updated.url || '',
        title: updated.title || '',
        timedOut: updated.status !== 'complete',
        timeoutMs,
        via: 'tabs.wait_complete',
      };
    }

    case 'route': {
      if (!params.intent) {
        return {
          routed: false,
          scale: ROUTE_PRIORITY_SCALE.name,
          intents: listRouteIntents(),
          hint: 'Kirim intent (mis. read/click/type/screenshot/cookies_read/cookies_write/clipboard_read/wait_navigation) dan params opsional.',
        };
      }
      const receivedParams = params.params && typeof params.params === 'object' ? params.params : {};
      const plan = getRoutePlan(params.intent, receivedParams);
      const attempts = [];
      for (const candidate of plan.candidates) {
        const candidateParams = materializeRouteParams(candidate, receivedParams);
        try {
          const result = await executeRpc(candidate.rpc, candidateParams);
          if (result === undefined) throw new Error('RPC mengembalikan undefined.');
          if (result && result.timedOut === true) {
            throw new Error(`Rute ${candidate.route} timeout setelah ${result.timeoutMs ?? 'batas waktu'}ms.`);
          }
          if (candidate.rpc === 'scripting' && candidateParams.action === 'query' && (!result || result.count === 0)) {
            throw new Error('Tidak ada elemen yang cocok; beralih ke snapshots DOM cadangan.');
          }
          attempts.push({
            route: candidate.route,
            rpc: candidate.rpc,
            tier: candidate.tier,
            priority: candidate.priority,
            ok: true,
          });
          return {
            routed: true,
            intent: plan.intent,
            requestedIntent: plan.requestedIntent,
            scale: plan.scale,
            order: plan.order,
            selected: {
              route: candidate.route,
              rpc: candidate.rpc,
              tier: candidate.tier,
              priority: candidate.priority,
            },
            priority: candidate.priority,
            attempts,
            result,
          };
        } catch (err) {
          attempts.push({
            route: candidate.route,
            rpc: candidate.rpc,
            tier: candidate.tier,
            priority: candidate.priority,
            ok: false,
            error: String(err?.message || err),
          });
        }
      }
      throw new Error(
        `Semua rute gagal untuk intent "${plan.intent}" (${plan.scale}): ` +
        attempts.map((a) => `${a.route}[${a.tier}/${a.priority}]: ${a.error}`).join(' | '),
      );
    }

    default: {
      const advanced = await executeAdvancedRpc(method, params);
      if (advanced.handled) return advanced.result;
      throw new Error(`RPC method tidak didukung: ${method}`);
    }
  }
}

async function hideAllOverlays() {
  try {
    const tabs = await chrome.tabs.query({ active: true });
    for (const tab of tabs) {
      if (tab.id && !isRestrictedUrl(tab.url)) {
        try {
          await chrome.tabs.sendMessage(tab.id, { type: 'DSH_OVERLAY_HIDE' });
        } catch {}
      }
    }
  } catch {}
}

// ── Bridge WebSocket Lifecycle ───────────────────────────────────────────────

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void ensureBridgeConnected();
  }, delayMs);
}

async function ensureBridgeConnected() {
  if (ws && ws.readyState === WebSocket.OPEN) return;
  if (connecting) return;

  connecting = true;
  currentBridgeUrl = await getBridgeUrl();

  try {
    const socket = new WebSocket(currentBridgeUrl);
    ws = socket;

    socket.addEventListener('open', async () => {
      connecting = false;
      const manifest = chrome.runtime.getManifest();
      socket.send(JSON.stringify({
        type: 'hello',
        role: 'extension',
        version: manifest.version,
        userAgent: navigator.userAgent,
      }));
      await setConnectedState(true);
    });

    socket.addEventListener('message', async (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }

      if (msg.type === 'rpc_request' && msg.id) {
        activeRpcCount += 1;
        await updateBadge('active');
        try {
          const result = await executeRpc(msg.method, msg.params || {});
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'rpc_response', id: msg.id, ok: true, result }));
          }
        } catch (err) {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
              type: 'rpc_response',
              id: msg.id,
              ok: false,
              error: String(err?.message || err),
            }));
          }
        } finally {
          activeRpcCount = Math.max(0, activeRpcCount - 1);
          await updateBadge(socket.readyState === WebSocket.OPEN ? (activeRpcCount > 0 ? 'active' : 'connected') : 'offline');
        }
        return;
      }

      if (msg.type === 'agent_idle') {
        await hideAllOverlays();
        await detachAll();
      }
    });

    socket.addEventListener('close', async () => {
      connecting = false;
      if (ws === socket) ws = null;
      await setConnectedState(false);
      await detachAll();
      scheduleReconnect(3000);
    });

    socket.addEventListener('error', () => {
      connecting = false;
      try { socket.close(); } catch {}
    });
  } catch {
    connecting = false;
    await setConnectedState(false);
    scheduleReconnect(4000);
  }
}

// ── Extension Setup & Context Menus ──────────────────────────────────────────

async function setupExtension() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {}

  try {
    await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {}

  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_ASK_SELECTION,
      title: 'Tanya DeepSeek tentang "%s"',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_SUMMARIZE_PAGE,
      title: 'Ringkas halaman ini dengan DeepSeek',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_OPEN_PANEL,
      title: 'Buka DeepSeek in Chrome',
      contexts: ['page', 'selection'],
    });
  } catch {}

  await ensureBridgeConnected();
}

async function broadcastActiveTabChanged() {
  const tab = await getActiveTab();
  if (!tab) return;
  try {
    await chrome.runtime.sendMessage({
      type: 'ACTIVE_TAB_UPDATED',
      tab: {
        tabId: tab.id,
        windowId: tab.windowId,
        title: tab.title || '',
        url: tab.url || '',
        favIconUrl: tab.favIconUrl || '',
        restricted: isRestrictedUrl(tab.url),
      },
    });
  } catch {}
}

// ── Top-Level Synchronous Event Listeners ────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  void setupExtension();
});

chrome.runtime.onStartup.addListener(() => {
  void setupExtension();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    void ensureBridgeConnected();
  }
});

chrome.tabs.onActivated.addListener(() => {
  void broadcastActiveTabChanged();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === 'complete' || changeInfo.title || changeInfo.url)) {
    void broadcastActiveTabChanged();
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const openPromise = tab?.windowId
    ? chrome.sidePanel.open({ windowId: tab.windowId })
    : Promise.resolve();

  void (async () => {
    try { await openPromise; } catch {}

    let promptPayload = null;
    if (info.menuItemId === MENU_ASK_SELECTION && info.selectionText) {
      promptPayload = {
        id: `ctx-${Date.now()}`,
        text: `Jelaskan atau analisis teks yang saya pilih berikut ini:\n\n"${info.selectionText.slice(0, 3000)}"`,
        includePage: true,
        autoSend: true,
      };
    } else if (info.menuItemId === MENU_SUMMARIZE_PAGE) {
      promptPayload = {
        id: `ctx-${Date.now()}`,
        text: 'Ringkas halaman web ini dalam poin-poin utama yang jelas dan terstruktur.',
        includePage: true,
        autoSend: true,
      };
    }

    if (promptPayload) {
      await chrome.storage.session.set({ pendingQuickPrompt: promptPayload });
      try {
        await chrome.runtime.sendMessage({ type: 'QUICK_PROMPT', payload: promptPayload });
      } catch {}

      if (tab?.id && !isRestrictedUrl(tab.url)) {
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'DSH_TOAST',
            message: 'Dikirim ke side panel DeepSeek in Chrome…',
          });
        } catch {}
      }
    }
  })();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.target === 'dsh-offscreen') return false;

  if (msg.type === 'STOP_AGENT') {
    void (async () => {
      await hideAllOverlays();
      await detachAll();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'stop_agent' }));
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'WAKE_NATIVE_HOST') {
    void (async () => {
      const res = await wakeNativeHost();
      if (res.ok) {
        setTimeout(() => { void ensureBridgeConnected(); }, 1800);
      }
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === 'GET_ACTIVE_TAB') {
    void (async () => {
      try {
        const tab = await getActiveTab();
        sendResponse({
          ok: true,
          tab: tab
            ? {
                tabId: tab.id,
                windowId: tab.windowId,
                title: tab.title || '',
                url: tab.url || '',
                favIconUrl: tab.favIconUrl || '',
                restricted: isRestrictedUrl(tab.url),
              }
            : null,
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CAPTURE_ACTIVE_TAB_CONTEXT') {
    void (async () => {
      try {
        const tab = await getActiveTab();
        if (!tab) throw new Error('Tidak ada tab aktif.');
        if (isRestrictedUrl(tab.url)) {
          sendResponse({
            ok: true,
            snapshot: {
              url: tab.url || '',
              title: tab.title || '',
              restricted: true,
              text: '',
              elements: [],
            },
          });
          return;
        }
        const snapshot = await sendDomAction(tab, 'read_page', {
          maxTextChars: 10000,
          maxElements: 120,
          showOverlay: false,
        });
        sendResponse({ ok: true, snapshot });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CAPTURE_ACTIVE_TAB_SCREENSHOT') {
    void (async () => {
      try {
        const shot = await executeRpc('screenshot', { format: 'jpeg', quality: 80 });
        sendResponse({ ok: true, shot });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  }

  if (msg.type === 'BRIDGE_CONFIG_UPDATED') {
    void (async () => {
      if (ws) {
        try { ws.close(); } catch {}
        ws = null;
      }
      await ensureBridgeConnected();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'PING_BRIDGE') {
    void (async () => {
      await ensureBridgeConnected();
      sendResponse({ ok: true, connected: Boolean(ws && ws.readyState === WebSocket.OPEN) });
    })();
    return true;
  }

  return false;
});

void initializeAdvanced({ resolveTargetTab, isRestrictedUrl, waitForTabComplete });
void ensureBridgeConnected();
