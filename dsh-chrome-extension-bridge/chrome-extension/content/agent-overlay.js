/**
 * DeepSeek in Chrome — Content Script
 *
 * Provides:
 *  - Live visual Agent Control Overlay (glowing border + floating Stop pill + click ripple)
 *  - Structured readable page snapshot & numbered interactive element refs ([e1]..[eN])
 *  - Reliable React/Vue-compatible DOM interaction (click, type, press_key, select, scroll, wait)
 *  - Structured table extraction, selection reading, runtime error ring buffer, and action toasts
 */

(() => {
  if (globalThis.__dshChromeContentLoaded) return;
  globalThis.__dshChromeContentLoaded = true;

  const MAX_CONSOLE_ENTRIES = 80;
  const consoleBuffer = [];
  let overlayHideTimer = null;
  let toastHideTimer = null;
  let refCounter = 0;
  const refMap = new Map();

  function recordLog(level, message) {
    consoleBuffer.push({
      level,
      message: String(message ?? '').slice(0, 800),
      time: new Date().toISOString(),
    });
    if (consoleBuffer.length > MAX_CONSOLE_ENTRIES) {
      consoleBuffer.shift();
    }
  }

  window.addEventListener('error', (event) => {
    const loc = event.filename ? ` (${event.filename}:${event.lineno})` : '';
    recordLog('error', `${event.message || 'Script error'}${loc}`);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
    recordLog('unhandledrejection', reason);
  });

  // ── Visual Overlay Helpers (batched via requestAnimationFrame) ──────────────

  function ensureOverlayElements() {
    let glow = document.getElementById('dsh-chrome-glow');
    if (!glow) {
      glow = document.createElement('div');
      glow.id = 'dsh-chrome-glow';
      glow.setAttribute('aria-hidden', 'true');
      document.documentElement.appendChild(glow);
    }

    let pill = document.getElementById('dsh-chrome-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'dsh-chrome-pill';
      pill.setAttribute('role', 'status');

      const dot = document.createElement('span');
      dot.className = 'dsh-pill-dot';

      const label = document.createElement('span');
      label.className = 'dsh-pill-label';
      label.textContent = 'DeepSeek sedang mengontrol tab ini…';

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'dsh-pill-stop';
      stopBtn.textContent = 'Stop';
      stopBtn.addEventListener('click', async () => {
        hideAgentOverlay();
        try {
          await chrome.runtime.sendMessage({ type: 'STOP_AGENT' });
        } catch {}
      });

      pill.append(dot, label, stopBtn);
      document.documentElement.appendChild(pill);
    }

    return { glow, pill };
  }

  function showAgentOverlay(actionLabel = 'DeepSeek sedang mengontrol tab ini…', autoHideMs = 6000) {
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }

    requestAnimationFrame(() => {
      const { glow, pill } = ensureOverlayElements();
      const labelEl = pill.querySelector('.dsh-pill-label');
      if (labelEl) labelEl.textContent = actionLabel;
      glow.classList.add('dsh-active');
      pill.classList.add('dsh-active');
    });

    if (autoHideMs > 0) {
      overlayHideTimer = setTimeout(() => {
        hideAgentOverlay();
      }, autoHideMs);
    }
  }

  function hideAgentOverlay() {
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }
    requestAnimationFrame(() => {
      const glow = document.getElementById('dsh-chrome-glow');
      const pill = document.getElementById('dsh-chrome-pill');
      if (glow) glow.classList.remove('dsh-active');
      if (pill) pill.classList.remove('dsh-active');
    });
  }

  function showElementHighlight(el, clickPoint = null) {
    requestAnimationFrame(() => {
      if (el && typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const box = document.createElement('div');
          box.className = 'dsh-chrome-highlight';
          box.style.left = `${Math.max(0, rect.left - 3)}px`;
          box.style.top = `${Math.max(0, rect.top - 3)}px`;
          box.style.width = `${rect.width + 6}px`;
          box.style.height = `${rect.height + 6}px`;
          document.documentElement.appendChild(box);
          setTimeout(() => { box.style.opacity = '0'; }, 420);
          setTimeout(() => { box.remove(); }, 760);
        }
      }

      if (clickPoint) {
        const ripple = document.createElement('div');
        ripple.className = 'dsh-chrome-ripple';
        ripple.style.left = `${clickPoint.x}px`;
        ripple.style.top = `${clickPoint.y}px`;
        document.documentElement.appendChild(ripple);
        setTimeout(() => { ripple.remove(); }, 600);
      }
    });
  }

  function showToast(message, durationMs = 2800) {
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    requestAnimationFrame(() => {
      let toast = document.getElementById('dsh-chrome-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'dsh-chrome-toast';
        toast.setAttribute('role', 'status');
        document.documentElement.appendChild(toast);
      }
      toast.textContent = message;
      toast.classList.add('dsh-visible');
    });
    toastHideTimer = setTimeout(() => {
      requestAnimationFrame(() => {
        const toast = document.getElementById('dsh-chrome-toast');
        if (toast) toast.classList.remove('dsh-visible');
      });
    }, durationMs);
  }

  // ── Element Discovery & Indexing ────────────────────────────────────────────

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  function isOwnOverlay(el) {
    if (!el || !(el instanceof Element)) return false;
    return Boolean(
      el.id === 'dsh-chrome-glow' ||
      el.id === 'dsh-chrome-pill' ||
      el.id === 'dsh-chrome-toast' ||
      el.closest('#dsh-chrome-pill') ||
      el.classList.contains('dsh-chrome-highlight') ||
      el.classList.contains('dsh-chrome-ripple'),
    );
  }

  function isElementVisible(el, viewportOnly = false) {
    if (!el || isOwnOverlay(el)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (viewportOnly) {
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
        return false;
      }
    }
    return true;
  }

  function normalizeSpace(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim();
  }

  function getAccessibleLabel(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return normalizeSpace(aria);

    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || '')
        .join(' ');
      if (normalizeSpace(joined)) return normalizeSpace(joined);
    }

    if (el.id) {
      const labelEl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (labelEl?.innerText) return normalizeSpace(labelEl.innerText);
    }

    const wrappingLabel = el.closest('label');
    if (wrappingLabel?.innerText) {
      const txt = normalizeSpace(wrappingLabel.innerText);
      if (txt) return txt.slice(0, 120);
    }

    const title = el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt');
    if (title) return normalizeSpace(title);

    if (el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'button') && el.value) {
      return normalizeSpace(el.value);
    }

    const text = normalizeSpace(el.innerText || el.textContent || '');
    return text.slice(0, 120);
  }

  function collectInteractiveElements(root, out, seen, maxElements, viewportOnly) {
    if (out.length >= maxElements) return;
    let nodes = [];
    try {
      nodes = root.querySelectorAll(INTERACTIVE_SELECTOR);
    } catch {
      return;
    }

    for (const el of nodes) {
      if (out.length >= maxElements) break;
      if (seen.has(el)) continue;
      seen.add(el);
      if (!isElementVisible(el, viewportOnly)) continue;
      out.push(el);
    }

    // Traverse open shadow roots so modern web apps (YouTube, GitHub, Chrome apps) are covered
    const allElements = root.querySelectorAll('*');
    for (const host of allElements) {
      if (out.length >= maxElements) break;
      if (host.shadowRoot) {
        collectInteractiveElements(host.shadowRoot, out, seen, maxElements, viewportOnly);
      }
    }
  }

  function extractReadableText(maxChars = 14000) {
    const root = document.querySelector('main, article, [role="main"]') || document.body;
    if (!root) return '';
    const raw = (root.innerText || '').trim();
    const cleaned = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n');
    if (cleaned.length <= maxChars) return cleaned;
    return `${cleaned.slice(0, maxChars)}\n… [terpotong, total ${cleaned.length} karakter]`;
  }

  function readPageSnapshot(params = {}) {
    const maxTextChars = Math.min(Math.max(Number(params.maxTextChars || 14000), 1000), 40000);
    const maxElements = Math.min(Math.max(Number(params.maxElements || 250), 10), 500);
    const viewportOnly = Boolean(params.viewportOnly);

    refMap.clear();
    refCounter = 0;

    const rawElements = [];
    collectInteractiveElements(document, rawElements, new Set(), maxElements, viewportOnly);

    const elements = rawElements.map((el) => {
      refCounter += 1;
      const ref = `e${refCounter}`;
      refMap.set(ref, el);
      try { el.setAttribute('data-dsh-ref', ref); } catch {}

      const rect = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();
      const item = {
        ref,
        tag,
        role: el.getAttribute('role') || undefined,
        type: tag === 'input' ? (el.type || 'text') : undefined,
        label: getAccessibleLabel(el),
        placeholder: el.getAttribute('placeholder') || undefined,
        href: tag === 'a' ? (el.getAttribute('href') || '').slice(0, 180) : undefined,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true') || undefined,
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
      };

      if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
        item.checked = Boolean(el.checked);
      } else if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (el.type !== 'password') {
          const val = String(el.value ?? '').slice(0, 120);
          if (val) item.value = val;
        }
      }
      return item;
    });

    const selection = normalizeSpace(window.getSelection()?.toString() || '').slice(0, 2000);

    return {
      url: location.href,
      title: document.title,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        scrollHeight: document.documentElement.scrollHeight,
      },
      selection: selection || undefined,
      text: extractReadableText(maxTextChars),
      elements,
    };
  }

  function resolveElement({ ref, selector, text }) {
    if (ref) {
      const cleanRef = String(ref).replace(/^\[|\]$/g, '');
      const fromMap = refMap.get(cleanRef);
      if (fromMap && fromMap.isConnected) return fromMap;
      const fromAttr = document.querySelector(`[data-dsh-ref="${CSS.escape(cleanRef)}"]`);
      if (fromAttr) return fromAttr;
    }

    if (selector) {
      try {
        const found = document.querySelector(selector);
        if (found) return found;
      } catch {
        throw new Error(`Selector CSS tidak valid: ${selector}`);
      }
    }

    if (text) {
      const needle = normalizeSpace(text).toLowerCase();
      const candidates = [];
      collectInteractiveElements(document, candidates, new Set(), 400, false);
      const exact = candidates.find((el) => getAccessibleLabel(el).toLowerCase() === needle);
      if (exact) return exact;
      const partial = candidates.find((el) => getAccessibleLabel(el).toLowerCase().includes(needle));
      if (partial) return partial;
    }

    return null;
  }

  // ── DOM Action Handlers ─────────────────────────────────────────────────────

  async function handleClick(params = {}) {
    let target = null;
    let cx = typeof params.x === 'number' ? params.x : null;
    let cy = typeof params.y === 'number' ? params.y : null;

    if (params.ref || params.selector || params.text) {
      target = resolveElement(params);
      if (!target) {
        throw new Error(`Elemen tidak ditemukan (${JSON.stringify({ ref: params.ref, selector: params.selector, text: params.text })}). Panggil chrome_read_page terlebih dahulu.`);
      }
      target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      const rect = target.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
    } else if (cx !== null && cy !== null) {
      target = document.elementFromPoint(cx, cy);
      if (!target) {
        throw new Error(`Tidak ada elemen pada koordinat (${cx}, ${cy}).`);
      }
    } else {
      throw new Error('Berikan salah satu: ref, selector, text, atau koordinat (x, y).');
    }

    const label = getAccessibleLabel(target) || target.tagName.toLowerCase();
    showAgentOverlay(`DeepSeek mengklik "${label.slice(0, 36)}"…`);
    showElementHighlight(target, { x: cx, y: cy });

    const mouseInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: 0,
      buttons: 1,
    };

    try { target.focus?.({ preventScroll: true }); } catch {}
    target.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerId: 1, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', mouseInit));
    target.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, pointerId: 1, pointerType: 'mouse', buttons: 0 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
    target.click();

    if (params.doubleClick) {
      target.dispatchEvent(new MouseEvent('dblclick', { ...mouseInit, detail: 2, buttons: 0 }));
    }

    return {
      clicked: true,
      tag: target.tagName.toLowerCase(),
      label,
      point: { x: Math.round(cx), y: Math.round(cy) },
      url: location.href,
    };
  }

  async function handleHover(params = {}) {
    let target = null;
    let cx = typeof params.x === 'number' ? params.x : null;
    let cy = typeof params.y === 'number' ? params.y : null;

    if (params.ref || params.selector || params.text) {
      target = resolveElement(params);
      if (!target) throw new Error('Elemen untuk hover tidak ditemukan.');
      target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      const rect = target.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
    } else if (cx !== null && cy !== null) {
      target = document.elementFromPoint(cx, cy);
      if (!target) throw new Error(`Tidak ada elemen pada koordinat (${cx}, ${cy}).`);
    } else {
      throw new Error('Berikan salah satu: ref, selector, text, atau koordinat (x, y).');
    }

    const label = getAccessibleLabel(target) || target.tagName.toLowerCase();
    showAgentOverlay(`DeepSeek mengarahkan kursor ke "${label.slice(0, 36)}"…`);
    showElementHighlight(target, { x: cx, y: cy });

    const init = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: 0,
      buttons: 0,
    };
    target.dispatchEvent(new PointerEvent('pointerover', { ...init, pointerId: 1, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseover', init));
    target.dispatchEvent(new PointerEvent('pointerenter', { ...init, bubbles: false, pointerId: 1, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseenter', { ...init, bubbles: false }));
    target.dispatchEvent(new PointerEvent('pointermove', { ...init, pointerId: 1, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousemove', init));

    return {
      hovered: true,
      tag: target.tagName.toLowerCase(),
      label,
      point: { x: Math.round(cx), y: Math.round(cy) },
      url: location.href,
      via: 'dom-hover',
    };
  }

  async function handleDrag(params = {}) {
    const resolvePoint = (ref, selector, x, y, type) => {
      if (typeof x === 'number' && typeof y === 'number') {
        const el = document.elementFromPoint(x, y);
        return { x, y, el, label: el ? (getAccessibleLabel(el) || el.tagName.toLowerCase()) : type };
      }
      if (ref || selector) {
        const el = resolveElement({ ref, selector });
        if (!el) throw new Error(`Elemen ${type} untuk drag tidak ditemukan.`);
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, el, label: getAccessibleLabel(el) || el.tagName.toLowerCase() };
      }
      throw new Error(`Koordinat atau elemen ${type} untuk drag wajib diisi.`);
    };

    const from = resolvePoint(params.fromRef, params.fromSelector, params.fromX, params.fromY, 'awal');
    const to = resolvePoint(params.toRef, params.toSelector, params.toX, params.toY, 'tujuan');
    const steps = Math.min(Math.max(Number(params.steps || 12), 2), 40);
    showAgentOverlay('DeepSeek melakukan drag-and-drop…');
    showElementHighlight(from.el, { x: from.x, y: from.y });

    const base = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
    };
    from.el?.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: from.x, clientY: from.y, buttons: 1, pointerId: 1, pointerType: 'mouse' }));
    from.el?.dispatchEvent(new MouseEvent('mousedown', { ...base, clientX: from.x, clientY: from.y, buttons: 1 }));

    for (let i = 1; i <= steps; i += 1) {
      const tx = from.x + ((to.x - from.x) * i) / steps;
      const ty = from.y + ((to.y - from.y) * i) / steps;
      const moveTarget = i === steps ? (to.el || document) : document;
      moveTarget.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: tx, clientY: ty, buttons: 1, pointerId: 1, pointerType: 'mouse' }));
      moveTarget.dispatchEvent(new MouseEvent('mousemove', { ...base, clientX: tx, clientY: ty, buttons: 1 }));
      if (i < steps) await new Promise((r) => setTimeout(r, 12));
    }

    const endTarget = to.el || document;
    endTarget.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: to.x, clientY: to.y, buttons: 0, pointerId: 1, pointerType: 'mouse' }));
    endTarget.dispatchEvent(new MouseEvent('mouseup', { ...base, clientX: to.x, clientY: to.y, buttons: 0 }));

    return {
      dragged: true,
      from: { x: Math.round(from.x), y: Math.round(from.y), label: from.label },
      to: { x: Math.round(to.x), y: Math.round(to.y), label: to.label },
      steps,
      url: location.href,
      via: 'dom-drag',
    };
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  async function handleType(params = {}) {
    const text = String(params.text ?? '');
    const clear = params.clear !== false;
    let target = (params.ref || params.selector)
      ? resolveElement(params)
      : document.activeElement;

    if (!target || target === document.body) {
      throw new Error('Target input tidak ditemukan. Berikan ref atau selector dari chrome_read_page.');
    }

    target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    const label = getAccessibleLabel(target) || target.tagName.toLowerCase();
    showAgentOverlay(`DeepSeek mengetik di "${label.slice(0, 36)}"…`);
    const rect = target.getBoundingClientRect();
    showElementHighlight(target, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });

    target.focus();

    if (target.isContentEditable) {
      if (clear) {
        target.textContent = '';
      }
      target.textContent = clear ? text : `${target.textContent || ''}${text}`;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    } else if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      const nextValue = clear ? text : `${target.value || ''}${text}`;
      setNativeValue(target, nextValue);
      target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      throw new Error(`Elemen <${target.tagName.toLowerCase()}> tidak bisa diisi teks.`);
    }

    if (params.pressEnter) {
      await handlePressKey({ key: 'Enter' }, target);
    }

    return {
      typed: true,
      tag: target.tagName.toLowerCase(),
      label,
      length: text.length,
      pressedEnter: Boolean(params.pressEnter),
    };
  }

  async function handlePressKey(params = {}, explicitTarget = null) {
    const key = String(params.key || '');
    if (!key) throw new Error('Parameter key wajib diisi.');

    const target = explicitTarget || document.activeElement || document.body;
    showAgentOverlay(`DeepSeek menekan tombol "${key}"…`);

    const init = {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      bubbles: true,
      cancelable: true,
      ctrlKey: Boolean(params.ctrlKey),
      metaKey: Boolean(params.metaKey),
      shiftKey: Boolean(params.shiftKey),
      altKey: Boolean(params.altKey),
    };

    const downOk = target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));

    if (key === 'Enter' && downOk && target.form) {
      if (typeof target.form.requestSubmit === 'function') {
        try { target.form.requestSubmit(); } catch {}
      } else {
        target.form.submit();
      }
    }

    return { pressed: true, key, targetTag: target.tagName?.toLowerCase() || 'document' };
  }

  async function handleSelectOption(params = {}) {
    const target = resolveElement(params);
    if (!target || target.tagName !== 'SELECT') {
      throw new Error('Elemen <select> tidak ditemukan.');
    }

    showAgentOverlay('DeepSeek memilih opsi dropdown…');
    showElementHighlight(target);

    const options = Array.from(target.options);
    let chosen = null;
    if (params.value !== undefined) {
      chosen = options.find((opt) => opt.value === String(params.value));
    }
    if (!chosen && params.label !== undefined) {
      const needle = normalizeSpace(params.label).toLowerCase();
      chosen = options.find((opt) => normalizeSpace(opt.textContent).toLowerCase() === needle)
        || options.find((opt) => normalizeSpace(opt.textContent).toLowerCase().includes(needle));
    }
    if (!chosen) {
      throw new Error(`Opsi tidak ditemukan. Opsi tersedia: ${options.slice(0, 20).map((o) => `${o.value} (${normalizeSpace(o.textContent)})`).join(', ')}`);
    }

    target.value = chosen.value;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));

    return {
      selected: true,
      value: chosen.value,
      label: normalizeSpace(chosen.textContent),
    };
  }

  async function handleScroll(params = {}) {
    showAgentOverlay('DeepSeek menggulir halaman…');

    if (params.ref || params.selector) {
      const target = resolveElement(params);
      if (!target) throw new Error('Elemen tujuan scroll tidak ditemukan.');
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      showElementHighlight(target);
      return { scrolledToElement: true, label: getAccessibleLabel(target) };
    }

    const direction = params.direction || 'down';
    const amount = Number(params.amount || 600);

    if (direction === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (direction === 'bottom') {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    } else if (direction === 'up') {
      window.scrollBy({ top: -Math.abs(amount), behavior: 'smooth' });
    } else {
      window.scrollBy({ top: Math.abs(amount), behavior: 'smooth' });
    }

    return {
      scrolled: true,
      direction,
      scrollY: Math.round(window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
    };
  }

  async function handleWait(params = {}) {
    if (typeof params.ms === 'number' && !params.selector && !params.text) {
      const ms = Math.min(Math.max(params.ms, 50), 15000);
      await new Promise((r) => setTimeout(r, ms));
      return { waitedMs: ms };
    }

    const timeoutMs = Math.min(Math.max(Number(params.timeoutMs || 8000), 200), 20000);
    const selector = params.selector || null;
    const textNeedle = params.text ? normalizeSpace(params.text).toLowerCase() : null;

    const isMatched = () => {
      if (selector) {
        try {
          const el = document.querySelector(selector);
          if (el && isElementVisible(el)) return true;
        } catch {
          return false;
        }
      }
      if (textNeedle) {
        const bodyText = (document.body?.innerText || '').toLowerCase();
        if (bodyText.includes(textNeedle)) return true;
      }
      return false;
    };

    if (isMatched()) return { matched: true, elapsedMs: 0 };

    const started = Date.now();
    return await new Promise((resolve, reject) => {
      let finished = false;
      const done = (ok, err) => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        clearInterval(intervalId);
        clearTimeout(timerId);
        if (ok) resolve({ matched: true, elapsedMs: Date.now() - started });
        else reject(new Error(err));
      };

      const observer = new MutationObserver(() => {
        if (isMatched()) done(true);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

      const intervalId = setInterval(() => {
        if (isMatched()) done(true);
      }, 250);

      const timerId = setTimeout(() => {
        done(false, `Timeout menunggu ${selector || textNeedle} setelah ${timeoutMs}ms`);
      }, timeoutMs);
    });
  }

  function handleExtractTable(params = {}) {
    const maxRows = Math.min(Math.max(Number(params.maxRows || 100), 1), 500);
    const tables = params.selector
      ? Array.from(document.querySelectorAll(params.selector))
      : Array.from(document.querySelectorAll('table, [role="table"], [role="grid"]'));

    const extracted = [];
    for (const table of tables.slice(0, 12)) {
      if (!isElementVisible(table)) continue;
      if (table.tagName === 'TABLE') {
        const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
        const headers = headerCells.map((cell) => normalizeSpace(cell.innerText));
        const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
        const allRows = bodyRows.length > 0 ? bodyRows : Array.from(table.querySelectorAll('tr')).slice(headers.length ? 1 : 0);
        const rows = allRows.slice(0, maxRows).map((tr) =>
          Array.from(tr.querySelectorAll('td, th')).map((cell) => normalizeSpace(cell.innerText)),
        ).filter((r) => r.some(Boolean));

        if (headers.length > 0 || rows.length > 0) {
          extracted.push({
            caption: normalizeSpace(table.querySelector('caption')?.innerText || '') || undefined,
            headers,
            rowCount: rows.length,
            rows,
          });
        }
      } else {
        const rows = Array.from(table.querySelectorAll('[role="row"]')).slice(0, maxRows).map((row) =>
          Array.from(row.querySelectorAll('[role="columnheader"], [role="gridcell"], [role="cell"]'))
            .map((cell) => normalizeSpace(cell.innerText)),
        ).filter((r) => r.some(Boolean));
        if (rows.length > 0) {
          extracted.push({
            role: table.getAttribute('role'),
            headers: rows[0],
            rowCount: Math.max(0, rows.length - 1),
            rows: rows.slice(1),
          });
        }
      }
    }

    return {
      url: location.href,
      title: document.title,
      tableCount: extracted.length,
      tables: extracted,
    };
  }

  function handleReadConsole(params = {}) {
    const limit = Math.min(Math.max(Number(params.limit || 40), 1), MAX_CONSOLE_ENTRIES);
    const resources = performance.getEntriesByType('resource').slice(-25).map((r) => ({
      name: r.name.slice(0, 160),
      initiatorType: r.initiatorType,
      durationMs: Math.round(r.duration),
      transferSize: r.transferSize ?? 0,
    }));
    return {
      url: location.href,
      entries: consoleBuffer.slice(-limit),
      recentResources: resources,
    };
  }

  // ── Message Listener (Service Worker -> Content Script) ─────────────────────

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'DSH_OVERLAY_SHOW') {
      showAgentOverlay(msg.label || 'DeepSeek sedang mengontrol tab ini…', msg.autoHideMs ?? 6000);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'DSH_OVERLAY_HIDE') {
      hideAgentOverlay();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'DSH_TOAST') {
      showToast(msg.message || 'Dikirim ke DeepSeek in Chrome');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type !== 'DSH_DOM_ACTION') return false;

    (async () => {
      try {
        const { action, params = {} } = msg;
        let result;
        switch (action) {
          case 'read_page':
            if (params.showOverlay !== false) showAgentOverlay('DeepSeek membaca halaman ini…', 2500);
            result = readPageSnapshot(params);
            break;
          case 'click':
            result = await handleClick(params);
            break;
          case 'hover':
            result = await handleHover(params);
            break;
          case 'drag':
            result = await handleDrag(params);
            break;
          case 'type':
            result = await handleType(params);
            break;
          case 'press_key':
            result = await handlePressKey(params);
            break;
          case 'select_option':
            result = await handleSelectOption(params);
            break;
          case 'scroll':
            result = await handleScroll(params);
            break;
          case 'wait':
            result = await handleWait(params);
            break;
          case 'get_selection':
            result = {
              url: location.href,
              title: document.title,
              selection: normalizeSpace(window.getSelection()?.toString() || ''),
            };
            break;
          case 'extract_table':
            showAgentOverlay('DeepSeek mengekstrak tabel halaman…', 2500);
            result = handleExtractTable(params);
            break;
          case 'read_console':
            result = handleReadConsole(params);
            break;
          case 'locate_element': {
            const target = resolveElement(params);
            if (!target) {
              throw new Error(`Elemen tidak ditemukan (${JSON.stringify({ ref: params.ref, selector: params.selector, text: params.text })}).`);
            }
            target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
            const rect = target.getBoundingClientRect();
            const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            const label = getAccessibleLabel(target) || target.tagName.toLowerCase();
            if (params.overlayLabel) showAgentOverlay(params.overlayLabel);
            if (params.highlight !== false) showElementHighlight(target, params.ripple ? point : null);
            result = {
              found: true,
              tag: target.tagName.toLowerCase(),
              label,
              x: point.x,
              y: point.y,
              rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
            };
            break;
          }
          case 'visual_feedback': {
            if (params.label) showAgentOverlay(params.label);
            if (typeof params.x === 'number' && typeof params.y === 'number') {
              showElementHighlight(null, { x: params.x, y: params.y });
            }
            result = { ok: true };
            break;
          }
          default:
            throw new Error(`Aksi DOM tidak dikenal: ${action}`);
        }
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();

    return true;
  });
})();
