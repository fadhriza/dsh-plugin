/**
 * DeepSeek Harness Cordis Host Plugin: ChatGPT Usage Monitor (`dsh-chatgpt-usage-monitor`)
 *
 * Dual-face ("Everything is a Plugin") package:
 *   - Host half (`index.mjs`): Exposes `GET /api/chatgpt-usage` on DeepSeek Harness's
 *     built-in `ctx.webServer`, resolves live ChatGPT (`openai-codex`) usage via
 *     `ctx.credentials`, identifies which configured providers are genuine OpenAI ChatGPT
 *     routes (NEVER OpenRouter, Anthropic, Google, or other third-party providers), and invalidates
 *     cache automatically when a ChatGPT turn finishes.
 *   - Browser half (`client.js`, auto-loaded via `dsh.client`): Injects a compact hourly +
 *     weekly usage & reset indicator into `conversation.composer.dock` right beside Context Used,
 *     visible IF AND ONLY IF the active model belongs to OpenAI ChatGPT.
 */

import { ChatGptUsageClient } from './usage-client.mjs'

export const name = 'dsh-chatgpt-usage-monitor'

const ROUTE_PATH = '/api/chatgpt-usage'
const CHATGPT_HOSTS = new Set(['chatgpt.com', 'chat.openai.com'])

function isChatGptHostUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false
  try {
    const parsed = new URL(urlStr.trim())
    return CHATGPT_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * Determine which provider IDs in the live Harness configuration are genuine OpenAI ChatGPT
 * backend routes (e.g., `openai-codex` or any route targeting `chatgpt.com/backend-api`).
 * OpenRouter, Anthropic, Google, DeepSeek, custom gateways, plain OpenAI API (`api.openai.com`), etc. are NEVER included.
 */
export function resolveEligibleChatGptProviders(ctx) {
  const eligible = new Set(['openai-codex'])

  try {
    const settings = ctx.get?.('settings')
    if (settings && typeof settings.describe === 'function') {
      const descriptors = settings.describe({ redactSecrets: true })
      for (const desc of descriptors) {
        const val = desc?.value
        if (!val || typeof val !== 'object') continue
        if (val.providers && typeof val.providers === 'object') {
          for (const [providerId, cfg] of Object.entries(val.providers)) {
            if (isChatGptHostUrl(cfg?.baseURL)) {
              eligible.add(providerId)
            }
          }
        }
        if (typeof val.provider === 'string' && isChatGptHostUrl(val.baseURL)) {
          eligible.add(val.provider)
        }
      }
    }
  } catch {
    // Keep default ['openai-codex']
  }

  try {
    const llm = ctx.get?.('llm')
    if (llm && typeof llm.listConfigurableProviders === 'function') {
      for (const entry of llm.listConfigurableProviders()) {
        if (entry?.provider && isChatGptHostUrl(entry.defaultBaseURL)) {
          eligible.add(entry.provider)
        }
      }
    }
  } catch {
    // Best-effort lookup
  }

  return [...eligible]
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger?.('chatgpt-usage-monitor') ?? console
  const cacheTtlMs = Number.isFinite(config.cacheTtlMs) && config.cacheTtlMs >= 5000
    ? config.cacheTtlMs
    : 45_000

  const client = new ChatGptUsageClient({ cacheTtlMs })

  // Register same-origin HTTP endpoint on DeepSeek Harness's native webServer
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () => webCtx.webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
            return
          }
          try {
            const url = new URL(req.url ?? ROUTE_PATH, 'http://dsh.local')
            const force = url.searchParams.get('force') === '1' || url.searchParams.get('refresh') === '1'
            const eligibleProviders = resolveEligibleChatGptProviders(ctx)
            const payload = await client.getUsage(ctx, { force, eligibleProviders })
            sendJson(res, 200, payload)
          } catch (err) {
            logger.warn?.('chatgpt-usage-monitor: request failed', err?.message || err)
            sendJson(res, 200, {
              ok: false,
              status: 'error',
              error: String(err?.message || err),
              eligibleProviders: resolveEligibleChatGptProviders(ctx),
              fetchedAt: Date.now(),
            })
          }
        },
      }),
      'dsh-chatgpt-usage-monitor: route',
    )
    logger.info?.(`dsh-chatgpt-usage-monitor mounted on ${ROUTE_PATH}`)
  })

  // Refresh usage cache cleanly right after an agent turn completes or credentials change
  const invalidate = () => { client.invalidate() }
  ctx.on('agent/turn-stopping', invalidate)
  ctx.on('credentials/record-updated', invalidate)
}
