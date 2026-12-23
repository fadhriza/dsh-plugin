/**
 * DeepSeek Harness Cordis Plugin: "DeepSeek in Chrome" Bridge
 *
 * Mounts directly inside the DeepSeek Harness Host and bridges:
 *  1) Chrome Extension Service Worker <-> MCP tool calls (18 Chrome automation tools)
 *  2) Chrome Extension Side Panel <-> Live DeepSeek Harness Sessions (streaming text,
 *     reasoning, tool calls, model picker, workspace sessions, screenshot attachments, stop/cancel)
 *
 * Localhost loopback only (127.0.0.1:18792).
 */

import { randomUUID } from 'node:crypto'
import { createLocalBridgeServer } from './ws-server.mjs'

export const name = 'dsh-chrome-extension-bridge'
export const inject = ['sessionController', 'llm', 'workspaceRegistry']

const DEFAULT_PORT = Number(process.env.DSH_CHROME_BRIDGE_PORT || 18792)

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 32 * 1024 * 1024) {
        reject(new Error('Request body too large'))
      }
    })
    req.on('end', () => {
      if (!raw.trim()) return resolve({})
      try { resolve(JSON.parse(raw)) } catch (err) { reject(err) }
    })
    req.on('error', reject)
  })
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object') {
        if (part.type === 'text' && typeof part.text === 'string') return part.text
        if (part.type === 'thinking' && typeof part.thinking === 'string') return ''
        if (part.type === 'reasoning' && typeof part.text === 'string') return ''
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function summarizeHistoryRecord(record) {
  const ev = record?.event
  if (!ev || typeof ev !== 'object') return null
  const seq = ev.seq ?? 0
  const data = ev.data && typeof ev.data === 'object' ? ev.data : ev

  if (ev.type === 'user/message') {
    // Only render human-authored user messages (skip synthetic skill/notice/system injections)
    const sourceKind = data?.source?.kind
    if (sourceKind && sourceKind !== 'user') return null
    const content = data?.content ?? data?.message?.content
    const text = extractTextFromContent(content)
    const hasImage = Array.isArray(content) && content.some((p) => p?.type === 'image')
    if (!text && !hasImage) return null
    return { kind: 'user', seq, text, hasImage, time: ev.time ?? Date.now() }
  }

  if (ev.type === 'assistant/message') {
    const blocks = Array.isArray(data?.message?.content)
      ? data.message.content
      : (Array.isArray(data?.content) ? data.content : [])
    let text = ''
    let reasoning = ''
    const toolCalls = []
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue
      if (b.type === 'text' && typeof b.text === 'string') text += b.text
      else if ((b.type === 'reasoning' || b.type === 'thinking') && typeof (b.text ?? b.thinking) === 'string') {
        reasoning += (b.text ?? b.thinking)
      } else if (b.type === 'tool-call' || b.type === 'tool_use' || b.type === 'toolCall') {
        toolCalls.push({
          id: b.id ?? '',
          name: b.name ?? 'tool',
          input: b.arguments ?? b.input ?? '',
        })
      }
    }
    return { kind: 'assistant', seq, text, reasoning, toolCalls, time: ev.time ?? Date.now() }
  }

  if (ev.type === 'tool/call') {
    return {
      kind: 'tool_call',
      seq,
      id: data?.callId ?? data?.id ?? '',
      name: data?.name ?? 'tool',
      arguments: data?.arguments ?? '',
      time: ev.time ?? Date.now(),
    }
  }

  if (ev.type === 'tool/result') {
    const msg = data?.message ?? data
    const text = extractTextFromContent(msg?.content ?? msg?.output ?? '')
      || data?.error?.reason
      || data?.error?.code
      || ''
    return {
      kind: 'tool_result',
      seq,
      items: [{
        toolCallId: msg?.toolCallId ?? msg?.source?.callId ?? data?.callId ?? '',
        name: msg?.toolName ?? msg?.name ?? data?.name ?? '',
        isError: Boolean(msg?.isError || data?.error),
        text: String(text).slice(0, 800),
      }],
      time: ev.time ?? Date.now(),
    }
  }

  if (ev.type === 'turn/end') {
    const reason = data?.reason
    const isErr = reason?.kind === 'error'
    return {
      kind: isErr ? 'turn_error' : 'turn_end',
      seq,
      reason: reason?.kind ?? 'completed',
      error: isErr ? (reason?.error?.message || reason?.error?.code || 'Turn error') : undefined,
      time: ev.time ?? Date.now(),
    }
  }

  return null
}

export async function apply(ctx, config = {}) {
  const port = Number(process.env.DSH_CHROME_BRIDGE_PORT || config?.port || DEFAULT_PORT)
  const logger = ctx.logger?.('chrome-bridge') ?? console

  /** Connected Chrome Extension service worker socket (latest wins). */
  let extensionSocket = null
  let extensionInfo = null
  const sidePanels = new Set()
  /** Pending RPC requests from MCP server -> Chrome Extension. */
  const pendingRpc = new Map()
  /** Active follow streams per sidepanel client. */
  const activeFollows = new Map()
  /** Track the latest active session controlled from Chrome so the on-page Stop button can cancel it. */
  let latestActiveSessionId = null

  function broadcastStatus() {
    const payload = {
      type: 'bridge_status',
      extensionConnected: Boolean(extensionSocket && !extensionSocket.closed),
      extensionInfo,
    }
    for (const sp of sidePanels) sp.sendJSON(payload)
  }

  function callChromeExtension(method, params = {}, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      if (!extensionSocket || extensionSocket.closed) {
        reject(new Error('Ekstensi "DeepSeek in Chrome" belum terhubung. Pastikan ekstensi sudah dimuat di chrome://extensions dan Google Chrome sedang terbuka.'))
        return
      }
      const id = `rpc-${randomUUID()}`
      const timer = setTimeout(() => {
        pendingRpc.delete(id)
        reject(new Error(`Timeout (${timeoutMs}ms) menunggu respons Chrome Extension untuk "${method}"`))
      }, timeoutMs)

      pendingRpc.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (err) => { clearTimeout(timer); reject(err) },
      })

      const sent = extensionSocket.sendJSON({ type: 'rpc_request', id, method, params })
      if (!sent) {
        clearTimeout(timer)
        pendingRpc.delete(id)
        reject(new Error('Gagal mengirim perintah ke Chrome Extension (koneksi terputus)'))
      }
    })
  }

  async function listAvailableModels() {
    const providers = ctx.llm.listProviders()
    const groups = []
    for (const p of providers) {
      try {
        const models = await ctx.llm.listModels(p.id)
        if (models.length > 0) {
          groups.push({
            providerId: p.id,
            providerName: p.displayName ?? p.name ?? p.id,
            models: models.map((m) => ({
              id: m.id,
              name: m.name ?? m.id,
              inputModalities: m.inputModalities ?? ['text'],
              reasoning: Boolean(m.reasoning),
              reasoningLevels: m.reasoningLevels ?? undefined,
            })),
          })
        }
      } catch {}
    }
    return groups
  }

  async function listRecentSessions() {
    const ac = new AbortController()
    const res = await ctx.sessionController.list({}, ac.signal)
    const items = Array.isArray(res?.items) ? res.items : (Array.isArray(res) ? res : [])
    return items
      .filter((s) => s.origin !== 'subagent')
      .slice(0, 30)
      .map((s) => {
        const vals = s.projections?.values || {}
        const modelSel = vals.modelSelection?.next ?? vals.modelSelection?.lastUsed ?? undefined
        return {
          sessionId: s.sessionId ?? s.id,
          title: vals.title || s.title || `Session ${(s.sessionId ?? '').slice(0, 12)}`,
          updatedAt: s.updatedAt ?? s.createdAt ?? 0,
          model: modelSel,
          running: Boolean(s.running),
        }
      })
  }

  function pickDefaultWorkspaceId() {
    try {
      const workspaces = ctx.workspaceRegistry.list()
      if (workspaces.length > 0) {
        return workspaces[0].id
      }
    } catch {}
    return undefined
  }

  function stopFollowForClient(client) {
    const prev = activeFollows.get(client)
    if (prev) {
      prev.abort()
      activeFollows.delete(client)
    }
  }

  function startFollowForClient(client, sessionId) {
    stopFollowForClient(client)
    const ac = new AbortController()
    activeFollows.set(client, ac)
    latestActiveSessionId = sessionId

    ;(async () => {
      try {
        const stream = ctx.sessionController.follow(
          {
            address: { kind: 'session', sessionId },
            activate: true,
            assistantStream: true,
          },
          ac.signal,
        )

        for await (const frame of stream) {
          if (ac.signal.aborted || client.closed) break

          if (frame.type === 'snapshot') {
            const history = (frame.records || []).map(summarizeHistoryRecord).filter(Boolean)
            const vals = frame.projections?.values || {}
            const modelProj = vals.modelSelection?.next ?? vals.modelSelection?.lastUsed ?? vals.model ?? undefined
            client.sendJSON({
              type: 'session_snapshot',
              sessionId,
              model: modelProj,
              history,
            })
          } else if (frame.type === 'event') {
            const summary = summarizeHistoryRecord(frame)
            if (summary) {
              client.sendJSON({
                type: 'session_event',
                sessionId,
                event: summary,
              })
              if ((summary.kind === 'turn_end' || summary.kind === 'turn_error') && extensionSocket && !extensionSocket.closed) {
                extensionSocket.sendJSON({ type: 'agent_idle', sessionId })
              }
            }
          } else if (frame.type === 'assistant-stream') {
            const sf = frame.frame
            if (sf?.type === 'start') {
              client.sendJSON({ type: 'stream_start', sessionId, attemptId: sf.attemptId })
            } else if (sf?.type === 'chunk') {
              const ch = sf.chunk
              if (ch && typeof ch === 'object') {
                if (ch.type === 'text-delta') {
                  client.sendJSON({ type: 'stream_text_delta', sessionId, text: ch.text ?? '' })
                } else if (ch.type === 'reasoning-delta') {
                  client.sendJSON({ type: 'stream_reasoning_delta', sessionId, text: ch.text ?? '' })
                } else if (ch.type === 'tool-call-delta') {
                  client.sendJSON({
                    type: 'stream_tool_delta',
                    sessionId,
                    id: ch.id,
                    name: ch.name,
                    argumentsDelta: ch.argumentsDelta ?? '',
                  })
                } else if (ch.type === 'block-end' && ch.block) {
                  if (ch.block.type === 'tool_use' || ch.block.type === 'tool-call' || ch.block.type === 'toolCall') {
                    client.sendJSON({
                      type: 'stream_tool_ready',
                      sessionId,
                      id: ch.block.id,
                      name: ch.block.name,
                      input: ch.block.input ?? ch.block.arguments ?? {},
                    })
                  }
                } else if (ch.type === 'usage' && ch.usage) {
                  client.sendJSON({ type: 'stream_usage', sessionId, usage: ch.usage })
                }
              }
            } else if (sf?.type === 'end') {
              client.sendJSON({ type: 'stream_end', sessionId, outcome: sf.outcome })
            }
          }
        }
      } catch (err) {
        if (!ac.signal.aborted && !client.closed) {
          client.sendJSON({
            type: 'session_error',
            sessionId,
            error: String(err?.message || err),
          })
        }
      }
    })()
  }

  async function handleSidePanelMessage(client, msg) {
    const reqId = msg.reqId
    const reply = (ok, payload) => {
      if (reqId) client.sendJSON({ type: 'response', reqId, ok, ...(ok ? { data: payload } : { error: payload }) })
    }

    try {
      switch (msg.type) {
        case 'get_state': {
          const [models, sessions] = await Promise.all([listAvailableModels(), listRecentSessions()])
          reply(true, {
            extensionConnected: Boolean(extensionSocket && !extensionSocket.closed),
            extensionInfo,
            models,
            sessions,
          })
          return
        }
        case 'create_session': {
          const workspaceId = pickDefaultWorkspaceId()
          const created = await ctx.sessionController.create(
            workspaceId ? { workspaceId } : { cwd: process.env.HOME || process.cwd() },
          )
          if (msg.provider && msg.model) {
            try {
              await ctx.sessionController.selectModel({
                sessionId: created.sessionId,
                provider: msg.provider,
                model: msg.model,
                ...(msg.reasoningEffort ? { reasoningEffort: msg.reasoningEffort } : {}),
              })
            } catch {}
          }
          startFollowForClient(client, created.sessionId)
          reply(true, { sessionId: created.sessionId })
          return
        }
        case 'follow_session': {
          if (!msg.sessionId) throw new Error('sessionId required')
          startFollowForClient(client, msg.sessionId)
          reply(true, { sessionId: msg.sessionId })
          return
        }
        case 'select_model': {
          if (!msg.sessionId || !msg.provider || !msg.model) {
            throw new Error('sessionId, provider, and model are required')
          }
          const selected = await ctx.sessionController.selectModel({
            sessionId: msg.sessionId,
            provider: msg.provider,
            model: msg.model,
            ...(msg.reasoningEffort ? { reasoningEffort: msg.reasoningEffort } : {}),
          })
          reply(true, selected)
          return
        }
        case 'send_prompt': {
          let sessionId = msg.sessionId
          if (!sessionId) {
            const workspaceId = pickDefaultWorkspaceId()
            const created = await ctx.sessionController.create(
              workspaceId ? { workspaceId } : { cwd: process.env.HOME || process.cwd() },
            )
            sessionId = created.sessionId
            if (msg.provider && msg.model) {
              try {
                await ctx.sessionController.selectModel({
                  sessionId,
                  provider: msg.provider,
                  model: msg.model,
                  ...(msg.reasoningEffort ? { reasoningEffort: msg.reasoningEffort } : {}),
                })
              } catch {}
            }
            startFollowForClient(client, sessionId)
          } else {
            latestActiveSessionId = sessionId
          }

          const content = []
          if (msg.screenshotBase64) {
            content.push({
              type: 'image',
              mediaType: msg.screenshotMimeType || 'image/png',
              data: msg.screenshotBase64,
              name: 'chrome-tab.png',
            })
          }
          const promptParts = []
          if (msg.pageContext) {
            promptParts.push(msg.pageContext)
          }
          if (msg.text) {
            promptParts.push(msg.text)
          }
          content.push({ type: 'text', text: promptParts.join('\n\n') })

          const ac = new AbortController()
          await ctx.sessionController.prompt(
            {
              requestId: `chrome-${randomUUID()}`,
              sessionId,
              mode: 'steer',
              content,
              clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            ac.signal,
          )
          reply(true, { sessionId, accepted: true })
          return
        }
        case 'cancel_turn': {
          const targetId = msg.sessionId || latestActiveSessionId
          if (targetId) {
            ctx.sessionController.cancel({ sessionId: targetId })
          }
          if (extensionSocket && !extensionSocket.closed) {
            extensionSocket.sendJSON({ type: 'agent_idle', sessionId: targetId })
          }
          reply(true, { cancelled: Boolean(targetId), sessionId: targetId })
          return
        }
        default:
          reply(false, `Unknown sidepanel message: ${msg.type}`)
      }
    } catch (err) {
      reply(false, String(err?.message || err))
    }
  }

  const bridge = createLocalBridgeServer({
    host: '127.0.0.1',
    port,
    async onHttpRequest(req, res) {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          extensionConnected: Boolean(extensionSocket && !extensionSocket.closed),
          extensionInfo,
          sidePanels: sidePanels.size,
          port,
        }))
        return
      }

      if (req.method === 'POST' && url.pathname === '/rpc') {
        const body = await readJsonBody(req)
        const { method, params = {}, timeoutMs = 30_000 } = body
        if (!method) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'Missing method' }))
          return
        }
        try {
          const result = await callChromeExtension(method, params, timeoutMs)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, result }))
        } catch (err) {
          res.writeHead(502, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }))
        }
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'Not found' }))
    },
    onConnection(client) {
      client.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return

        if (msg.type === 'hello') {
          client.role = msg.role || 'unknown'
          if (client.role === 'extension') {
            extensionSocket = client
            extensionInfo = {
              version: msg.version || '1.0.0',
              userAgent: msg.userAgent || 'Chrome',
              connectedAt: new Date().toISOString(),
            }
            logger.info?.('Chrome Extension "DeepSeek in Chrome" connected')
            client.sendJSON({ type: 'hello_ack', host: 'deepseek-harness', port })
            broadcastStatus()
          } else if (client.role === 'sidepanel') {
            sidePanels.add(client)
            client.sendJSON({
              type: 'hello_ack',
              host: 'deepseek-harness',
              extensionConnected: Boolean(extensionSocket && !extensionSocket.closed),
              extensionInfo,
            })
          }
          return
        }

        if (client.role === 'extension') {
          if (msg.type === 'rpc_response' && msg.id) {
            const pending = pendingRpc.get(msg.id)
            if (pending) {
              pendingRpc.delete(msg.id)
              if (msg.ok) pending.resolve(msg.result)
              else pending.reject(new Error(msg.error || 'Chrome Extension error'))
            }
          } else if (msg.type === 'stop_agent') {
            if (latestActiveSessionId) {
              try { ctx.sessionController.cancel({ sessionId: latestActiveSessionId }) } catch {}
            }
            for (const sp of sidePanels) {
              sp.sendJSON({ type: 'agent_stopped_from_page', sessionId: latestActiveSessionId })
            }
          } else if (msg.type === 'quick_prompt') {
            for (const sp of sidePanels) {
              sp.sendJSON(msg)
            }
          }
          return
        }

        if (client.role === 'sidepanel') {
          void handleSidePanelMessage(client, msg)
        }
      })

      client.on('close', () => {
        if (client === extensionSocket) {
          extensionSocket = null
          extensionInfo = null
          for (const [id, pending] of pendingRpc) {
            pending.reject(new Error('Chrome Extension disconnected'))
            pendingRpc.delete(id)
          }
          broadcastStatus()
        }
        if (sidePanels.has(client)) {
          sidePanels.delete(client)
          stopFollowForClient(client)
        }
      })
    },
  })

  try {
    await bridge.listen()
    logger.info?.(`DeepSeek in Chrome bridge listening on ws://127.0.0.1:${port}`)
  } catch (err) {
    logger.warn?.(`DeepSeek in Chrome bridge could not bind port ${port}: ${err?.message || err}`)
  }

  ctx.effect(() => () => {
    for (const ac of activeFollows.values()) ac.abort()
    activeFollows.clear()
    return bridge.close()
  }, 'dsh-chrome-extension-bridge.server')
}
