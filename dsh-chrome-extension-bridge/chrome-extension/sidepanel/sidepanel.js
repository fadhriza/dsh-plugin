/**
 * DeepSeek in Chrome — Minimalist Side Panel Controller
 *
 * Layout:
 *   [Logo][Deepseek In Chrome][Indicator Dot][+][↻]
 *   [Session][Model]
 *   [Title Page]
 *   [Space For Text Output]
 *   [Text Input][Stop/Exec (Condition)]
 */

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:18792';

// ── DOM Elements ─────────────────────────────────────────────────────────────

const statusDotBtn = document.getElementById('statusDotBtn');
const newSessionBtn = document.getElementById('newSessionBtn');
const refreshBtn = document.getElementById('refreshBtn');
const sessionSelect = document.getElementById('sessionSelect');
const modelSelect = document.getElementById('modelSelect');
const tabFavicon = document.getElementById('tabFavicon');
const tabTitle = document.getElementById('tabTitle');
const offlineBanner = document.getElementById('offlineBanner');
const launchAppBtn = document.getElementById('launchAppBtn');
const chatTimeline = document.getElementById('chatTimeline');
const emptyState = document.getElementById('emptyState');
const messagesList = document.getElementById('messagesList');
const composerForm = document.getElementById('composerForm');
const promptInput = document.getElementById('promptInput');
const actionBtn = document.getElementById('actionBtn');

// ── State ────────────────────────────────────────────────────────────────────

let ws = null;
let bridgeUrl = DEFAULT_BRIDGE_URL;
let reconnectTimer = null;
let reqCounter = 0;
const pendingRequests = new Map();

let currentSessionId = '';
let selectedProvider = '';
let selectedModel = '';
let modelGroups = [];
let sessions = [];

let isStreaming = false;
let activeAssistantMsg = null;

// ── Safe DOM Markdown Renderer (No innerHTML) ────────────────────────────────

function appendInlineMarkdown(container, text) {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      container.appendChild(strong);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.className = 'inline-code';
      code.textContent = token.slice(1, -1);
      container.appendChild(code);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(token);
      if (linkMatch) {
        const a = document.createElement('a');
        a.textContent = linkMatch[1];
        a.href = linkMatch[2];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        container.appendChild(a);
      } else {
        container.appendChild(document.createTextNode(token));
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      container.appendChild(em);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function renderMarkdownInto(targetEl, markdownText) {
  targetEl.textContent = '';
  const text = String(markdownText || '');
  if (!text) return;

  const lines = text.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim() || 'code';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;

      const wrap = document.createElement('div');
      wrap.className = 'code-block-wrap';
      const head = document.createElement('div');
      head.className = 'code-block-head';
      const langSpan = document.createElement('span');
      langSpan.textContent = lang;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'copy-code-btn';
      copyBtn.textContent = 'Copy';
      const codeStr = codeLines.join('\n');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(codeStr);
          copyBtn.textContent = 'Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
        } catch {}
      });
      head.append(langSpan, copyBtn);

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeStr;
      pre.appendChild(code);
      wrap.append(head, pre);
      targetEl.appendChild(wrap);
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const h = document.createElement(`h${level}`);
      appendInlineMarkdown(h, headingMatch[2]);
      targetEl.appendChild(h);
      i += 1;
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = document.createElement('ul');
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*[-*•]\s+/, ''));
        ul.appendChild(li);
        i += 1;
      }
      targetEl.appendChild(ul);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = document.createElement('ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
        ol.appendChild(li);
        i += 1;
      }
      targetEl.appendChild(ol);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const p = document.createElement('p');
    appendInlineMarkdown(p, paraLines.join(' '));
    targetEl.appendChild(p);
  }
}

// ── UI State Helpers ─────────────────────────────────────────────────────────

function setConnectionUi(mode, tooltip) {
  statusDotBtn.className = `status-dot-btn status-${mode}`;
  statusDotBtn.title = tooltip;
  offlineBanner.hidden = mode === 'connected';
}

function setActionButtonMode(streaming) {
  isStreaming = streaming;
  if (streaming) {
    actionBtn.type = 'button';
    actionBtn.className = 'action-btn mode-stop';
    actionBtn.title = 'Stop';
    actionBtn.setAttribute('aria-label', 'Stop');
    actionBtn.disabled = false;
  } else {
    actionBtn.type = 'submit';
    actionBtn.className = 'action-btn mode-exec';
    actionBtn.title = 'Kirim (Enter)';
    actionBtn.setAttribute('aria-label', 'Kirim');
    actionBtn.disabled = false;
    if (activeAssistantMsg?.mdEl) {
      activeAssistantMsg.mdEl.classList.remove('streaming-cursor');
    }
  }
}

function renderActiveTab(tab) {
  if (!tab) {
    tabTitle.textContent = 'Tidak ada tab aktif';
    tabTitle.title = '';
    tabFavicon.hidden = true;
    return;
  }
  tabTitle.textContent = tab.title || tab.url || '(Tanpa judul)';
  tabTitle.title = tab.url || tab.title || '';
  if (tab.favIconUrl && tab.favIconUrl.startsWith('http')) {
    tabFavicon.src = tab.favIconUrl;
    tabFavicon.hidden = false;
  } else {
    tabFavicon.hidden = true;
  }
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    chatTimeline.scrollTop = chatTimeline.scrollHeight;
  });
}

function showEmptyStateIfNeeded() {
  emptyState.hidden = messagesList.children.length > 0;
}

function appendUserMessage(text) {
  emptyState.hidden = true;
  const wrapper = document.createElement('article');
  wrapper.className = 'msg msg-user';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.textContent = text;
  wrapper.appendChild(bubble);
  messagesList.appendChild(wrapper);
  scrollToBottom();
  return wrapper;
}

function createAssistantMessage({ text = '', reasoning = '', toolCalls = [], streaming = false } = {}) {
  emptyState.hidden = true;
  const wrapper = document.createElement('article');
  wrapper.className = 'msg msg-assistant';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  const thinkingBox = document.createElement('details');
  thinkingBox.className = 'thinking-box';
  thinkingBox.hidden = !reasoning;
  const thinkingSummary = document.createElement('summary');
  thinkingSummary.textContent = 'Thinking';
  const thinkingContent = document.createElement('div');
  thinkingContent.className = 'thinking-content';
  thinkingContent.textContent = reasoning;
  thinkingBox.append(thinkingSummary, thinkingContent);

  const toolCardsEl = document.createElement('div');
  toolCardsEl.className = 'tool-cards';
  toolCardsEl.hidden = toolCalls.length === 0;

  const mdEl = document.createElement('div');
  mdEl.className = streaming ? 'md-body streaming-cursor' : 'md-body';
  if (text) renderMarkdownInto(mdEl, text);

  bubble.append(thinkingBox, toolCardsEl, mdEl);
  wrapper.appendChild(bubble);
  messagesList.appendChild(wrapper);

  const handle = {
    wrapper,
    thinkingBox,
    thinkingContent,
    toolCardsEl,
    mdEl,
    text,
    reasoning,
    toolsById: new Map(),
  };

  for (const tc of toolCalls) {
    upsertToolCard(handle, tc.id || `tc-${Math.random()}`, tc.name, 'running');
  }

  scrollToBottom();
  return handle;
}

function formatToolName(rawName = '') {
  return String(rawName)
    .replace(/^mcp__chrome_ext__/, 'chrome · ')
    .replace(/^mcp__cua_macos__/, 'macos · ');
}

function upsertToolCard(handle, id, name, status = 'running', resultText = '') {
  handle.toolCardsEl.hidden = false;
  let card = handle.toolsById.get(id);
  if (!card) {
    const el = document.createElement('div');
    el.className = 'tool-card';
    const head = document.createElement('div');
    head.className = 'tool-card-head';
    const nameEl = document.createElement('span');
    nameEl.className = 'tool-name';
    const statusEl = document.createElement('span');
    statusEl.className = 'tool-status';
    head.append(nameEl, statusEl);
    const resEl = document.createElement('div');
    resEl.className = 'tool-result';
    resEl.hidden = true;
    el.append(head, resEl);
    handle.toolCardsEl.appendChild(el);
    card = { el, nameEl, statusEl, resEl };
    handle.toolsById.set(id, card);
  }

  if (name) card.nameEl.textContent = formatToolName(name);
  if (status === 'done') {
    card.statusEl.textContent = '✓';
    card.statusEl.className = 'tool-status done';
  } else if (status === 'error') {
    card.statusEl.textContent = '✕';
    card.statusEl.className = 'tool-status err';
  } else {
    card.statusEl.textContent = '…';
    card.statusEl.className = 'tool-status';
  }

  if (resultText) {
    card.resEl.textContent = resultText.slice(0, 260);
    card.resEl.hidden = false;
  }

  scrollToBottom();
}

function appendErrorBanner(errorMessage) {
  emptyState.hidden = true;
  const wrapper = document.createElement('article');
  wrapper.className = 'msg msg-assistant msg-error';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.textContent = errorMessage;
  wrapper.appendChild(bubble);
  messagesList.appendChild(wrapper);
  scrollToBottom();
}

function ensureActiveAssistantMessage() {
  if (!activeAssistantMsg) {
    activeAssistantMsg = createAssistantMessage({ streaming: true });
  }
  return activeAssistantMsg;
}

// ── Bridge WebSocket RPC ─────────────────────────────────────────────────────

function sendBridgeRequest(type, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reject(new Error('DeepSeek Harness lokal belum terhubung.'));
      return;
    }
    reqCounter += 1;
    const reqId = `sp-${reqCounter}`;
    const timer = setTimeout(() => {
      pendingRequests.delete(reqId);
      reject(new Error(`Timeout permintaan "${type}"`));
    }, 25000);

    pendingRequests.set(reqId, {
      resolve: (data) => { clearTimeout(timer); resolve(data); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });

    ws.send(JSON.stringify({ ...payload, type, reqId }));
  });
}

function populateModels(groups, sessionModel = null) {
  modelGroups = groups || [];
  modelSelect.textContent = '';

  let preferredKey = selectedProvider && selectedModel ? `${selectedProvider}::${selectedModel}` : '';
  if (sessionModel?.provider && sessionModel?.model) {
    preferredKey = `${sessionModel.provider}::${sessionModel.model}`;
  }

  let hasMatch = false;
  let firstValue = '';

  for (const group of modelGroups) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.providerName || group.providerId;
    for (const m of group.models || []) {
      const opt = document.createElement('option');
      const val = `${group.providerId}::${m.id}`;
      opt.value = val;
      opt.textContent = m.name || m.id;
      if (!firstValue) firstValue = val;
      if (val === preferredKey) hasMatch = true;
      optgroup.appendChild(opt);
    }
    if (optgroup.children.length > 0) {
      modelSelect.appendChild(optgroup);
    }
  }

  if (modelSelect.options.length === 0) {
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = 'Model';
    modelSelect.appendChild(emptyOpt);
    return;
  }

  const chosen = hasMatch ? preferredKey : firstValue;
  modelSelect.value = chosen;
  const [prov, ...rest] = chosen.split('::');
  selectedProvider = prov || '';
  selectedModel = rest.join('::');
}

function populateSessions(list) {
  sessions = list || [];
  sessionSelect.textContent = '';

  const newOpt = document.createElement('option');
  newOpt.value = '';
  newOpt.textContent = 'New Session';
  sessionSelect.appendChild(newOpt);

  for (const s of sessions) {
    const opt = document.createElement('option');
    opt.value = s.sessionId;
    const title = String(s.title || 'Untitled').replace(/\s+/g, ' ').trim();
    opt.textContent = title.length > 36 ? `${title.slice(0, 36)}…` : title;
    sessionSelect.appendChild(opt);
  }

  sessionSelect.value = currentSessionId || '';
}

function stripInjectedContextHeader(fullText) {
  const marker = '\n[USER_PROMPT]\n';
  const idx = fullText.indexOf(marker);
  if (idx >= 0) return fullText.slice(idx + marker.length).trim();
  return fullText;
}

function renderSessionHistory(history = []) {
  messagesList.textContent = '';
  activeAssistantMsg = null;

  let lastAssistant = null;
  for (const item of history) {
    if (item.kind === 'user') {
      appendUserMessage(stripInjectedContextHeader(item.text || ''));
      lastAssistant = null;
    } else if (item.kind === 'assistant') {
      lastAssistant = createAssistantMessage({
        text: item.text || '',
        reasoning: item.reasoning || '',
        toolCalls: item.toolCalls || [],
        streaming: false,
      });
    } else if (item.kind === 'tool_call') {
      if (!lastAssistant) lastAssistant = createAssistantMessage({ streaming: false });
      upsertToolCard(lastAssistant, item.id || item.name, item.name, 'running');
    } else if (item.kind === 'tool_result' && lastAssistant) {
      for (const res of item.items || []) {
        upsertToolCard(
          lastAssistant,
          res.toolCallId || res.name || `res-${Math.random()}`,
          res.name,
          res.isError ? 'error' : 'done',
          res.text || '',
        );
      }
    } else if (item.kind === 'turn_error' && item.error) {
      appendErrorBanner(item.error);
    }
  }

  showEmptyStateIfNeeded();
}

function handleBridgeMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'response' && msg.reqId) {
    const pending = pendingRequests.get(msg.reqId);
    if (pending) {
      pendingRequests.delete(msg.reqId);
      if (msg.ok) pending.resolve(msg.data);
      else pending.reject(new Error(msg.error || 'Permintaan gagal'));
    }
    return;
  }

  if (msg.type === 'hello_ack') {
    setConnectionUi('connected', msg.extensionConnected ? 'Terhubung · DeepSeek Harness aktif' : 'Terhubung ke Host');
    void loadBridgeState();
    return;
  }

  if (msg.type === 'bridge_status') {
    setConnectionUi('connected', msg.extensionConnected ? 'Terhubung · DeepSeek Harness aktif' : 'Terhubung ke Host');
    return;
  }

  if (msg.type === 'session_snapshot') {
    if (msg.sessionId) currentSessionId = msg.sessionId;
    if (msg.model?.provider && msg.model?.model) {
      populateModels(modelGroups, msg.model);
    }
    renderSessionHistory(msg.history || []);
    return;
  }

  if (msg.type === 'stream_start') {
    setActionButtonMode(true);
    ensureActiveAssistantMessage();
    return;
  }

  if (msg.type === 'stream_reasoning_delta') {
    const h = ensureActiveAssistantMessage();
    h.reasoning += msg.text || '';
    h.thinkingBox.hidden = false;
    h.thinkingContent.textContent = h.reasoning;
    scrollToBottom();
    return;
  }

  if (msg.type === 'stream_text_delta') {
    const h = ensureActiveAssistantMessage();
    h.text += msg.text || '';
    renderMarkdownInto(h.mdEl, h.text);
    scrollToBottom();
    return;
  }

  if (msg.type === 'stream_tool_delta' || msg.type === 'stream_tool_ready') {
    const h = ensureActiveAssistantMessage();
    if (msg.id || msg.name) {
      upsertToolCard(h, msg.id || msg.name, msg.name, 'running');
    }
    return;
  }

  if (msg.type === 'session_event' && msg.event) {
    const ev = msg.event;
    if (ev.kind === 'tool_call') {
      const h = ensureActiveAssistantMessage();
      upsertToolCard(h, ev.id || ev.name, ev.name, 'running');
    } else if (ev.kind === 'tool_result') {
      const h = ensureActiveAssistantMessage();
      for (const r of ev.items || []) {
        upsertToolCard(
          h,
          r.toolCallId || r.name || 'tool',
          r.name,
          r.isError ? 'error' : 'done',
          r.text || '',
        );
      }
    } else if (ev.kind === 'assistant') {
      const h = ensureActiveAssistantMessage();
      if (ev.text && !h.text) {
        h.text = ev.text;
        renderMarkdownInto(h.mdEl, h.text);
      }
      if (ev.reasoning && !h.reasoning) {
        h.reasoning = ev.reasoning;
        h.thinkingBox.hidden = false;
        h.thinkingContent.textContent = h.reasoning;
      }
      for (const tc of ev.toolCalls || []) {
        upsertToolCard(h, tc.id || tc.name, tc.name, 'running');
      }
    } else if (ev.kind === 'turn_end') {
      if (activeAssistantMsg?.mdEl) {
        activeAssistantMsg.mdEl.classList.remove('streaming-cursor');
      }
      activeAssistantMsg = null;
      setActionButtonMode(false);
      void refreshSessionsList();
    } else if (ev.kind === 'turn_error') {
      if (ev.error) appendErrorBanner(ev.error);
      activeAssistantMsg = null;
      setActionButtonMode(false);
    }
    return;
  }

  if (msg.type === 'stream_end') {
    if (activeAssistantMsg?.mdEl) {
      activeAssistantMsg.mdEl.classList.remove('streaming-cursor');
    }
    return;
  }

  if (msg.type === 'agent_stopped_from_page') {
    if (activeAssistantMsg?.mdEl) {
      activeAssistantMsg.mdEl.classList.remove('streaming-cursor');
    }
    activeAssistantMsg = null;
    setActionButtonMode(false);
    return;
  }

  if (msg.type === 'session_error') {
    appendErrorBanner(msg.error || 'Terjadi kesalahan sesi');
    activeAssistantMsg = null;
    setActionButtonMode(false);
  }
}

function scheduleReconnect(delayMs = 2500) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectBridge();
  }, delayMs);
}

async function connectBridge() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  setConnectionUi('connecting', 'Menghubungkan ke DeepSeek Harness…');
  try {
    const socket = new WebSocket(bridgeUrl);
    ws = socket;

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'hello', role: 'sidepanel' }));
    });

    socket.addEventListener('message', (event) => {
      try {
        handleBridgeMessage(JSON.parse(String(event.data)));
      } catch {}
    });

    socket.addEventListener('close', () => {
      if (ws === socket) ws = null;
      for (const [id, p] of pendingRequests) {
        p.reject(new Error('Koneksi bridge terputus'));
        pendingRequests.delete(id);
      }
      setConnectionUi('offline', 'DeepSeek Harness offline — klik untuk coba lagi');
      scheduleReconnect(2500);
    });

    socket.addEventListener('error', () => {
      try { socket.close(); } catch {}
    });
  } catch {
    setConnectionUi('offline', 'DeepSeek Harness offline — klik untuk coba lagi');
    scheduleReconnect(3000);
  }
}

async function loadBridgeState() {
  try {
    const state = await sendBridgeRequest('get_state');
    populateModels(state.models || []);
    populateSessions(state.sessions || []);
    await consumePendingQuickPrompt();
  } catch {}
}

async function refreshSessionsList() {
  try {
    const state = await sendBridgeRequest('get_state');
    populateSessions(state.sessions || []);
  } catch {}
}

// ── Active Tab Context & Sending Prompts ─────────────────────────────────────

function formatPageContext(snapshot) {
  if (!snapshot) return '';
  const lines = [
    '[CHROME_ACTIVE_TAB_CONTEXT]',
    `Title: ${snapshot.title || ''}`,
    `URL: ${snapshot.url || ''}`,
  ];
  if (snapshot.selection) {
    lines.push(`Selected Text: ${snapshot.selection}`);
  }
  lines.push('Browser Control: ENABLED (v2.0 Full Agentic via Chrome Debugger CDP). Gunakan 30 MCP tools `mcp__chrome_ext__*` (chrome_read_page, chrome_screenshot, chrome_click, chrome_hover, chrome_drag, chrome_type, chrome_press_key, chrome_upload_file, chrome_eval_js, chrome_handle_dialog, chrome_download, chrome_list_downloads, chrome_search_bookmarks, chrome_search_history, chrome_notify, chrome_group_tabs, dll.) bila perlu mengontrol Chrome.');
  if (!snapshot.restricted) {
    if (snapshot.text) {
      lines.push('\n--- Readable Page Content ---');
      lines.push(snapshot.text.slice(0, 9000));
    }
    if (Array.isArray(snapshot.elements) && snapshot.elements.length > 0) {
      lines.push('\n--- Interactive Elements ([ref] tag "label") ---');
      const compact = snapshot.elements.slice(0, 90).map((el) => {
        const extra = [];
        if (el.type) extra.push(el.type);
        if (el.role) extra.push(`role=${el.role}`);
        if (el.value) extra.push(`val="${el.value}"`);
        if (el.checked !== undefined) extra.push(`checked=${el.checked}`);
        const suffix = extra.length ? ` (${extra.join(', ')})` : '';
        return `[${el.ref}] <${el.tag}> "${el.label || el.placeholder || ''}"${suffix}`;
      });
      lines.push(compact.join('\n'));
    }
  }
  lines.push('[/CHROME_ACTIVE_TAB_CONTEXT]');
  return lines.join('\n');
}

async function sendPromptText(rawText) {
  const text = String(rawText || '').trim();
  if (!text || isStreaming) return;

  if (!ws || ws.readyState !== WebSocket.OPEN) {
    appendErrorBanner('DeepSeek Harness lokal belum terhubung.');
    return;
  }

  let pageContext = '';
  try {
    const ctxRes = await chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB_CONTEXT' });
    if (ctxRes?.ok && ctxRes.snapshot) {
      pageContext = formatPageContext(ctxRes.snapshot);
    }
  } catch {}

  appendUserMessage(text);
  setActionButtonMode(true);
  activeAssistantMsg = createAssistantMessage({ streaming: true });

  try {
    const finalText = pageContext ? `${pageContext}\n[USER_PROMPT]\n${text}` : text;
    const res = await sendBridgeRequest('send_prompt', {
      sessionId: currentSessionId || undefined,
      provider: selectedProvider || undefined,
      model: selectedModel || undefined,
      text: finalText,
    });
    if (res?.sessionId && res.sessionId !== currentSessionId) {
      currentSessionId = res.sessionId;
      void refreshSessionsList();
    }
  } catch (err) {
    appendErrorBanner(String(err?.message || err));
    activeAssistantMsg = null;
    setActionButtonMode(false);
  }
}

async function stopExecution() {
  try {
    await sendBridgeRequest('cancel_turn', { sessionId: currentSessionId || undefined });
  } catch {}
  try {
    await chrome.runtime.sendMessage({ type: 'STOP_AGENT' });
  } catch {}
  activeAssistantMsg = null;
  setActionButtonMode(false);
}

async function consumePendingQuickPrompt() {
  try {
    const data = await chrome.storage.session.get('pendingQuickPrompt');
    const payload = data?.pendingQuickPrompt;
    if (!payload || !payload.text) return;
    await chrome.storage.session.remove('pendingQuickPrompt');
    if (payload.autoSend && ws && ws.readyState === WebSocket.OPEN) {
      await sendPromptText(payload.text);
    } else {
      promptInput.value = payload.text;
      autoResizeTextarea();
      promptInput.focus();
    }
  } catch {}
}

function autoResizeTextarea() {
  promptInput.style.height = 'auto';
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 120)}px`;
}

// ── Event Bindings ───────────────────────────────────────────────────────────

composerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (isStreaming) {
    await stopExecution();
    return;
  }
  const value = promptInput.value.trim();
  if (!value) return;
  promptInput.value = '';
  autoResizeTextarea();
  await sendPromptText(value);
});

actionBtn.addEventListener('click', async (event) => {
  if (isStreaming) {
    event.preventDefault();
    await stopExecution();
  }
});

promptInput.addEventListener('input', autoResizeTextarea);

promptInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!isStreaming) {
      composerForm.requestSubmit();
    }
  }
});

newSessionBtn.addEventListener('click', () => {
  currentSessionId = '';
  sessionSelect.value = '';
  messagesList.textContent = '';
  activeAssistantMsg = null;
  setActionButtonMode(false);
  showEmptyStateIfNeeded();
  promptInput.focus();
});

refreshBtn.addEventListener('click', async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'PING_BRIDGE' });
  } catch {}
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    await connectBridge();
  } else {
    await loadBridgeState();
  }
  try {
    const tabRes = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_TAB' });
    if (tabRes?.ok) renderActiveTab(tabRes.tab);
  } catch {}
});

statusDotBtn.addEventListener('click', async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'PING_BRIDGE' });
  } catch {}
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    await connectBridge();
  }
});

launchAppBtn.addEventListener('click', async () => {
  launchAppBtn.disabled = true;
  launchAppBtn.textContent = 'Membuka…';
  try {
    await chrome.runtime.sendMessage({ type: 'WAKE_NATIVE_HOST' });
  } catch {}
  setTimeout(async () => {
    launchAppBtn.disabled = false;
    launchAppBtn.textContent = 'Buka App';
    await connectBridge();
  }, 2400);
});

sessionSelect.addEventListener('change', async () => {
  const chosenId = sessionSelect.value;
  if (!chosenId) {
    currentSessionId = '';
    messagesList.textContent = '';
    activeAssistantMsg = null;
    showEmptyStateIfNeeded();
    return;
  }
  currentSessionId = chosenId;
  messagesList.textContent = '';
  activeAssistantMsg = null;
  try {
    await sendBridgeRequest('follow_session', { sessionId: chosenId });
  } catch (err) {
    appendErrorBanner(String(err?.message || err));
  }
});

modelSelect.addEventListener('change', async () => {
  const val = modelSelect.value;
  if (!val) return;
  const [prov, ...rest] = val.split('::');
  selectedProvider = prov || '';
  selectedModel = rest.join('::');
  await chrome.storage.local.set({ selectedProvider, selectedModel });

  if (currentSessionId && selectedProvider && selectedModel) {
    try {
      await sendBridgeRequest('select_model', {
        sessionId: currentSessionId,
        provider: selectedProvider,
        model: selectedModel,
      });
    } catch {}
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'ACTIVE_TAB_UPDATED') {
    renderActiveTab(msg.tab);
  } else if (msg.type === 'QUICK_PROMPT' && msg.payload) {
    void consumePendingQuickPrompt();
  }
  return false;
});

// ── Boot ─────────────────────────────────────────────────────────────────────

async function init() {
  const stored = await chrome.storage.local.get({
    bridgeUrl: DEFAULT_BRIDGE_URL,
    selectedProvider: '',
    selectedModel: '',
  });
  bridgeUrl = stored.bridgeUrl || DEFAULT_BRIDGE_URL;
  selectedProvider = stored.selectedProvider || '';
  selectedModel = stored.selectedModel || '';

  setActionButtonMode(false);

  try {
    const tabRes = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_TAB' });
    if (tabRes?.ok) renderActiveTab(tabRes.tab);
  } catch {}

  await connectBridge();
}

void init();
