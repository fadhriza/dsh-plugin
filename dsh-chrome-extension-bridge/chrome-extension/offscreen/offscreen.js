/**
 * DeepSeek in Chrome — Offscreen Document Worker
 *
 * MV3 service workers have no DOM/canvas/navigator.clipboard. This document runs
 * offscreen and owns two background capabilities:
 *   1. Clipboard read/write (plain text, HTML, PNG/image blobs)
 *   2. Canvas-based screenshot/image compression before images are sent to the LLM
 */

const MAX_CLIPBOARD_CHARS = 2_000_000;

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, mimeType = 'application/octet-stream') {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

function dataUrlToBlob(dataUrl) {
  const [header, data] = String(dataUrl || '').split(',');
  const mimeMatch = /data:([^;]+)/.exec(header || '');
  const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  return base64ToBlob(data || '', mimeType);
}

function fallbackCopyText(text) {
  try {
    const area = document.createElement('textarea');
    area.value = String(text ?? '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function fallbackPasteText() {
  try {
    const area = document.createElement('textarea');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
    document.body.appendChild(area);
    area.focus();
    const ok = document.execCommand('paste');
    const value = area.value || '';
    area.remove();
    return ok ? value : '';
  } catch {
    return '';
  }
}

async function readClipboard() {
  let text = '';
  let html = '';
  let image = null;

  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const types = Array.from(item.types || []);
      if (types.includes('text/html') && !html) {
        try {
          const blob = await item.getType('text/html');
          html = (await blob.text()).slice(0, MAX_CLIPBOARD_CHARS);
        } catch {}
      }
      if (types.includes('text/plain') && !text) {
        try {
          const blob = await item.getType('text/plain');
          text = (await blob.text()).slice(0, MAX_CLIPBOARD_CHARS);
        } catch {}
      }
      const imageType = types.find((t) => String(t).startsWith('image/'));
      if (imageType && !image) {
        try {
          const blob = await item.getType(imageType);
          image = {
            mimeType: imageType,
            imageBase64: await blobToBase64(blob),
            bytes: blob.size,
          };
        } catch {}
      }
    }
  } catch {}

  if (!text) {
    try {
      const t = await navigator.clipboard.readText();
      if (t) text = String(t).slice(0, MAX_CLIPBOARD_CHARS);
    } catch {}
  }
  if (!text && !html && !image) {
    const pasted = fallbackPasteText();
    if (pasted) text = pasted.slice(0, MAX_CLIPBOARD_CHARS);
  }

  return {
    text,
    html,
    ...(image ? image : {}),
    length: text.length,
    hasText: Boolean(text),
    hasHtml: Boolean(html),
    hasImage: Boolean(image),
    via: 'offscreen-clipboard',
  };
}

async function writeClipboard({ text = '', html = '', imageBase64 = '', dataUrl = '', mimeType = '' } = {}) {
  const plain = String(text ?? '').slice(0, MAX_CLIPBOARD_CHARS);
  const rich = String(html ?? '').slice(0, MAX_CLIPBOARD_CHARS);
  const imageSource = dataUrl || imageBase64;

  if (imageSource) {
    const inferredMime = /^data:([^;]+)/.exec(String(dataUrl || ''))?.[1] || mimeType || 'image/png';
    const blob = dataUrl ? dataUrlToBlob(dataUrl) : base64ToBlob(imageSource, inferredMime);
    const itemData = { [blob.type || inferredMime]: blob };
    if (plain) itemData['text/plain'] = new Blob([plain], { type: 'text/plain' });
    try {
      await navigator.clipboard.write([new ClipboardItem(itemData)]);
      return { written: true, type: 'image', mimeType: blob.type || inferredMime, bytes: blob.size, length: plain.length, via: 'offscreen-clipboard' };
    } catch (err) {
      // Fall through to plain text if image ClipboardItem is not permitted.
      if (!plain) throw err;
    }
  }

  if (rich) {
    try {
      const itemData = {
        'text/html': new Blob([rich], { type: 'text/html' }),
        'text/plain': new Blob([plain || rich.replace(/<[^>]+>/g, ' ')], { type: 'text/plain' }),
      };
      await navigator.clipboard.write([new ClipboardItem(itemData)]);
      return { written: true, type: 'html', length: plain.length, htmlLength: rich.length, via: 'offscreen-clipboard' };
    } catch (err) {
      if (!plain) throw err;
    }
  }

  try {
    await navigator.clipboard.writeText(plain);
    return { written: true, type: 'text', length: plain.length, via: 'offscreen-clipboard' };
  } catch (err) {
    if (!fallbackCopyText(plain)) throw err;
    return { written: true, type: 'text', length: plain.length, via: 'offscreen-execCommand' };
  }
}

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar untuk kompresi.'));
    img.src = dataUrl;
  });
}

async function compressImage({ dataUrl = '', imageBase64 = '', mimeType = 'image/png', format = '', maxWidth = 1600, maxHeight = 0, quality = 82 } = {}) {
  const sourceUrl = dataUrl || `data:${mimeType || 'image/png'};base64,${imageBase64}`;
  if (!dataUrl && !imageBase64) throw new Error('Parameter dataUrl atau imageBase64 wajib diisi.');

  const img = await loadImageFromDataUrl(sourceUrl);
  const originalWidth = img.naturalWidth || img.width;
  const originalHeight = img.naturalHeight || img.height;
  if (!originalWidth || !originalHeight) throw new Error('Dimensi gambar tidak valid.');

  const widthLimit = clampNumber(maxWidth, 1600, 0, 8192);
  const heightLimit = clampNumber(maxHeight, 0, 0, 8192);
  const scaleW = widthLimit > 0 ? widthLimit / originalWidth : 1;
  const scaleH = heightLimit > 0 ? heightLimit / originalHeight : 1;
  const scale = Math.min(1, scaleW, scaleH);

  const targetWidth = Math.max(1, Math.round(originalWidth * scale));
  const targetHeight = Math.max(1, Math.round(originalHeight * scale));

  const sourceMime = (/^data:([^;]+)/.exec(sourceUrl) || [])[1] || mimeType || 'image/png';
  const requestedFormat = String(format || '').toLowerCase();
  let outputMime = sourceMime;
  if (requestedFormat === 'jpeg' || requestedFormat === 'jpg') outputMime = 'image/jpeg';
  else if (requestedFormat === 'png') outputMime = 'image/png';
  else if (requestedFormat === 'webp') outputMime = 'image/webp';
  else if (!['image/jpeg', 'image/png', 'image/webp'].includes(outputMime)) outputMime = 'image/jpeg';

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context tidak tersedia di offscreen document.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (outputMime === 'image/jpeg' && (sourceMime === 'image/png' || sourceMime === 'image/webp')) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
  }
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const q = clampNumber(quality, 82, 20, 100) / 100;
  let outputUrl = outputMime === 'image/png'
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL(outputMime, q);

  // If a PNG stayed larger than a high-quality JPEG, transcode to JPEG as a size fallback.
  if (outputMime === 'image/png' && !requestedFormat) {
    const jpegUrl = canvas.toDataURL('image/jpeg', q);
    if (jpegUrl.length * 1.15 < outputUrl.length) {
      outputUrl = jpegUrl;
      outputMime = 'image/jpeg';
    }
  }

  const comma = outputUrl.indexOf(',');
  const imageBase64Out = comma >= 0 ? outputUrl.slice(comma + 1) : outputUrl;
  return {
    compressed: scale < 1 || outputMime !== sourceMime,
    dataUrl: outputUrl,
    imageBase64: imageBase64Out,
    mimeType: outputMime,
    width: targetWidth,
    height: targetHeight,
    originalWidth,
    originalHeight,
    scale: Number(scale.toFixed(4)),
    quality: Math.round(q * 100),
    dataUrlLength: outputUrl.length,
    estimatedBytes: Math.round((imageBase64Out.length * 3) / 4),
    via: 'offscreen-canvas',
  };
}

async function handleOffscreenMessage(action, params = {}) {
  switch (action) {
    case 'ping':
      return { offscreen: true, clipboard: Boolean(navigator.clipboard), canvas: true };
    case 'clipboard_status':
      return { offscreen: true, clipboard: Boolean(navigator.clipboard), secureContext: window.isSecureContext };
    case 'clipboard_read':
      return await readClipboard();
    case 'clipboard_write':
      return await writeClipboard(params);
    case 'clipboard_clear':
      return await writeClipboard({ text: '' });
    case 'compress_image':
      return await compressImage(params);
    default:
      throw new Error(`Aksi offscreen tidak dikenal: ${action}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object' || msg.target !== 'dsh-offscreen') return false;
  (async () => {
    try {
      const result = await handleOffscreenMessage(msg.action, msg.params || {});
      sendResponse({ ok: true, result });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});
