/**
 * Service-worker side client for the MV3 offscreen document.
 * Serializes document creation and routes clipboard/canvas work over runtime messaging.
 */

const OFFSCREEN_PATH = 'offscreen/offscreen.html';
const OFFSCREEN_URL = chrome.runtime.getURL(OFFSCREEN_PATH);

let creatingPromise = null;

async function hasOffscreenDocument() {
  try {
    if (typeof chrome.runtime.getContexts === 'function') {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [OFFSCREEN_URL],
      });
      return contexts.length > 0;
    }
  } catch {}
  return false;
}

export async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingPromise) return creatingPromise;

  creatingPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['CLIPBOARD'],
        justification: 'DeepSeek in Chrome background clipboard access and screenshot compression.',
      });
    } catch (err) {
      const msg = String(err?.message || err);
      if (!msg.includes('single offscreen') && !msg.includes('Only a single offscreen document')) {
        if (!(await hasOffscreenDocument())) throw err;
      }
    }
  })().finally(() => {
    creatingPromise = null;
  });
  return creatingPromise;
}

export async function requestOffscreen(action, params = {}, timeoutMs = 20_000) {
  await ensureOffscreenDocument();
  return await new Promise((resolve, reject) => {
    const requestId = `dsh-off-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => reject(new Error(`Timeout menunggu offscreen document untuk "${action}".`)), timeoutMs);
    try {
      chrome.runtime.sendMessage(
        { target: 'dsh-offscreen', requestId, action, params },
        (response) => {
          clearTimeout(timer);
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            reject(new Error(String(lastError.message || lastError)));
            return;
          }
          if (!response || typeof response !== 'object') {
            reject(new Error(`Offscreen document tidak memberi respons untuk "${action}".`));
            return;
          }
          if (!response.ok) {
            reject(new Error(response.error || `Offscreen action "${action}" gagal.`));
            return;
          }
          resolve(response.result);
        },
      );
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

export async function clipboardViaOffscreen(action, params = {}) {
  const mapped = action === 'read' || action === 'write' || action === 'clear'
    ? `clipboard_${action}`
    : action;
  return await requestOffscreen(mapped, params);
}

export async function compressImageViaOffscreen(params = {}) {
  return await requestOffscreen('compress_image', params, 25_000);
}
