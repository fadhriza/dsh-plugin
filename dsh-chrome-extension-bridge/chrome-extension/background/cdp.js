/**
 * DeepSeek in Chrome — Chrome DevTools Protocol (chrome.debugger) Engine
 *
 * Powers full browser-level agentic capabilities:
 *  - isTrusted: true mouse click, right-click, double-click, hover, and smooth drag
 *  - Trusted keyboard input & macOS/Windows shortcuts (Input.insertText / dispatchKeyEvent)
 *  - Direct local file upload to <input type="file"> including hidden/Shadow-DOM inputs
 *    (YouTube Studio, Canva, Photopea, forms) via DOM.setFileInputFiles
 *  - Full-page scrolling screenshots via Page.captureScreenshot
 *  - Webpage JS evaluation via Runtime.evaluate & alert/confirm/prompt handling
 */

const CDP_VERSION = '1.3';
const attachedTabs = new Set();

chrome.debugger.onDetach.addListener((source) => {
  if (typeof source?.tabId === 'number') {
    attachedTabs.delete(source.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
});

export async function ensureAttached(tabId) {
  if (attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, CDP_VERSION);
    attachedTabs.add(tabId);
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('Another debugger is already attached') || msg.includes('already attached')) {
      attachedTabs.add(tabId);
      return;
    }
    throw new Error(`Gagal menghubungkan Chrome Debugger ke tab ${tabId}: ${msg}`);
  }
}

export async function detachTab(tabId) {
  if (!attachedTabs.has(tabId)) return;
  attachedTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
}

export async function detachAll() {
  const ids = Array.from(attachedTabs);
  attachedTabs.clear();
  for (const tabId of ids) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {}
  }
}

async function sendCdp(tabId, method, params = {}) {
  await ensureAttached(tabId);
  try {
    return await chrome.debugger.sendCommand({ tabId }, method, params);
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('Debugger is not attached') || msg.includes('Target closed')) {
      attachedTabs.delete(tabId);
      await ensureAttached(tabId);
      return await chrome.debugger.sendCommand({ tabId }, method, params);
    }
    throw err;
  }
}

function buildModifiersBitmask({ altKey, ctrlKey, metaKey, shiftKey } = {}) {
  let mask = 0;
  if (altKey) mask |= 1;
  if (ctrlKey) mask |= 2;
  if (metaKey) mask |= 4;
  if (shiftKey) mask |= 8;
  return mask;
}

const SPECIAL_KEY_MAP = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

export async function cdpClick(tabId, { x, y, button = 'left', clickCount = 1, modifiers = 0 }) {
  const buttonsMask = button === 'right' ? 2 : (button === 'middle' ? 4 : 1);

  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    modifiers,
  });

  for (let i = 1; i <= clickCount; i += 1) {
    await sendCdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: buttonsMask,
      clickCount: i,
      modifiers,
    });
    await sendCdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: 0,
      clickCount: i,
      modifiers,
    });
  }

  return { clicked: true, trusted: true, button, clickCount, point: { x: Math.round(x), y: Math.round(y) } };
}

export async function cdpHover(tabId, { x, y }) {
  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
  });
  return { hovered: true, point: { x: Math.round(x), y: Math.round(y) } };
}

export async function cdpDrag(tabId, { fromX, fromY, toX, toY, steps = 16, button = 'left' }) {
  const clampedSteps = Math.min(Math.max(Number(steps || 16), 2), 60);
  const buttonsMask = button === 'right' ? 2 : 1;

  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: fromX,
    y: fromY,
  });

  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: fromX,
    y: fromY,
    button,
    buttons: buttonsMask,
    clickCount: 1,
  });

  for (let i = 1; i <= clampedSteps; i += 1) {
    const t = i / clampedSteps;
    const curX = fromX + (toX - fromX) * t;
    const curY = fromY + (toY - fromY) * t;
    await sendCdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: curX,
      y: curY,
      button,
      buttons: buttonsMask,
    });
    await new Promise((r) => setTimeout(r, 12));
  }

  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: toX,
    y: toY,
    button,
    buttons: 0,
    clickCount: 1,
  });

  return {
    dragged: true,
    from: { x: Math.round(fromX), y: Math.round(fromY) },
    to: { x: Math.round(toX), y: Math.round(toY) },
    steps: clampedSteps,
  };
}

export async function cdpPressKey(tabId, { key, ctrlKey, metaKey, shiftKey, altKey }) {
  const modifiers = buildModifiersBitmask({ altKey, ctrlKey, metaKey, shiftKey });
  const mapped = SPECIAL_KEY_MAP[key];

  const keyName = mapped ? mapped.key : String(key);
  const code = mapped ? mapped.code : (keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName);
  const keyCode = mapped ? mapped.keyCode : (keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0);
  const text = mapped?.text ?? (keyName.length === 1 && !ctrlKey && !metaKey && !altKey ? keyName : undefined);

  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key: keyName,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
    ...(text ? { text, unmodifiedText: text } : {}),
  });

  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: keyName,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
  });

  return { pressed: true, trusted: true, key: keyName, modifiers };
}

export async function cdpTypeText(tabId, { text, clear = false, pressEnter = false }) {
  if (clear) {
    // Select all using Meta+A (macOS) and Ctrl+A fallback, then Backspace
    await cdpPressKey(tabId, { key: 'a', metaKey: true });
    await cdpPressKey(tabId, { key: 'Backspace' });
  }

  const str = String(text ?? '');
  if (str.length > 0) {
    await sendCdp(tabId, 'Input.insertText', { text: str });
  }

  if (pressEnter) {
    await cdpPressKey(tabId, { key: 'Enter' });
  }

  return { typed: true, trusted: true, length: str.length, pressedEnter: Boolean(pressEnter) };
}

function findFileInputNodeInTree(node, selectorHint = '') {
  if (!node || typeof node !== 'object') return null;

  if (node.nodeName === 'INPUT' && Array.isArray(node.attributes)) {
    const attrs = {};
    for (let i = 0; i < node.attributes.length; i += 2) {
      attrs[node.attributes[i]] = node.attributes[i + 1];
    }
    if ((attrs.type || '').toLowerCase() === 'file') {
      if (!selectorHint) return node.nodeId;
      if (attrs['data-dsh-ref'] === selectorHint || attrs.id === selectorHint || attrs.name === selectorHint) {
        return node.nodeId;
      }
    }
  }

  if (Array.isArray(node.shadowRoots)) {
    for (const sr of node.shadowRoots) {
      const hit = findFileInputNodeInTree(sr, selectorHint);
      if (hit) return hit;
    }
  }
  if (node.contentDocument) {
    const hit = findFileInputNodeInTree(node.contentDocument, selectorHint);
    if (hit) return hit;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findFileInputNodeInTree(child, selectorHint);
      if (hit) return hit;
    }
  }
  return null;
}

export async function cdpUploadFile(tabId, { selector, ref, files }) {
  const fileList = Array.isArray(files) ? files.map(String).filter(Boolean) : (files ? [String(files)] : []);
  if (fileList.length === 0) {
    throw new Error('Parameter files (array path file lokal) wajib diisi.');
  }

  await sendCdp(tabId, 'DOM.enable');
  const { root } = await sendCdp(tabId, 'DOM.getDocument', { depth: -1, pierce: true });

  let targetNodeId = null;

  if (ref) {
    const cleanRef = String(ref).replace(/^\[|\]$/g, '');
    try {
      const found = await sendCdp(tabId, 'DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `[data-dsh-ref="${cleanRef}"]`,
      });
      if (found?.nodeId) targetNodeId = found.nodeId;
    } catch {}
    if (!targetNodeId) {
      targetNodeId = findFileInputNodeInTree(root, cleanRef);
    }
  }

  if (!targetNodeId && selector) {
    try {
      const found = await sendCdp(tabId, 'DOM.querySelector', {
        nodeId: root.nodeId,
        selector,
      });
      if (found?.nodeId) targetNodeId = found.nodeId;
    } catch {}
  }

  // Automatic fallback: pierce Shadow DOM & iframes to locate any <input type="file"> (works on YouTube Studio, Canva, Photopea!)
  if (!targetNodeId) {
    targetNodeId = findFileInputNodeInTree(root, '');
  }

  if (!targetNodeId) {
    throw new Error('Tidak menemukan elemen <input type="file"> di halaman (termasuk di dalam Shadow DOM). Klik tombol Upload / Select Files di halaman terlebih dahulu atau berikan selector.');
  }

  await sendCdp(tabId, 'DOM.setFileInputFiles', {
    nodeId: targetNodeId,
    files: fileList,
  });

  return {
    uploaded: true,
    nodeId: targetNodeId,
    files: fileList,
  };
}

export async function cdpEvalJs(tabId, { expression }) {
  if (!expression || !String(expression).trim()) {
    throw new Error('Parameter expression wajib diisi.');
  }
  await sendCdp(tabId, 'Runtime.enable');
  const res = await sendCdp(tabId, 'Runtime.evaluate', {
    expression: String(expression),
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });

  if (res?.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS exception';
    throw new Error(desc);
  }

  return {
    type: res?.result?.type,
    value: res?.result?.value ?? res?.result?.description ?? null,
  };
}

export async function cdpHandleDialog(tabId, { accept = true, promptText }) {
  await sendCdp(tabId, 'Page.enable');
  await sendCdp(tabId, 'Page.handleJavaScriptDialog', {
    accept: Boolean(accept),
    ...(promptText !== undefined ? { promptText: String(promptText) } : {}),
  });
  return { handled: true, accept: Boolean(accept) };
}

export async function cdpFullScreenshot(tabId, { format = 'jpeg', quality = 80, fullPage = true }) {
  await sendCdp(tabId, 'Page.enable');
  const fmt = format === 'png' ? 'png' : 'jpeg';
  const params = {
    format: fmt,
    captureBeyondViewport: Boolean(fullPage),
    fromSurface: true,
  };
  if (fmt === 'jpeg') {
    params.quality = Math.min(Math.max(Number(quality || 80), 20), 100);
  }
  const { data } = await sendCdp(tabId, 'Page.captureScreenshot', params);
  return {
    mimeType: fmt === 'png' ? 'image/png' : 'image/jpeg',
    imageBase64: data,
    fullPage: Boolean(fullPage),
  };
}
