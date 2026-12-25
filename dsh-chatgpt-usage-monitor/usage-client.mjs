/**
 * OpenAI ChatGPT (`openai-codex`) usage fetcher.
 *
 * Reads the authenticated `llm-pi-ai/openai-codex` OAuth grant through DeepSeek Harness's
 * official `ctx.credentials.readRecord(...)` seam (with owner-only fallback to
 * `$DSH_HOME/.credentials.yaml`), queries `GET https://chatgpt.com/backend-api/wham/usage`,
 * and returns ONLY sanitized rate-limit metrics (never tokens, emails, user IDs, or account IDs).
 */

import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CHATGPT_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const CODEX_RECORD_KEY = 'llm-pi-ai/openai-codex'
const DEFAULT_CACHE_TTL_MS = 45_000
const DEFAULT_RUNTIME_DIR = join(
  homedir(),
  'Library',
  'Application Support',
  'DeepSeekHarness',
  'runtime',
)

let cachedParser = null
let parserLoaded = false

async function loadCredentialsParser() {
  if (parserLoaded) return cachedParser
  parserLoaded = true
  const runtimeDir = process.env.DSH_RUNTIME_DIR || DEFAULT_RUNTIME_DIR
  const candidate = join(runtimeDir, 'packages/credentials/credentials-local/lib/index.js')
  if (!existsSync(candidate)) return null
  try {
    const mod = await import(pathToFileURL(candidate).href)
    if (typeof mod.parseCredentialsDocument === 'function') {
      cachedParser = mod.parseCredentialsDocument
    }
  } catch {
    cachedParser = null
  }
  return cachedParser
}

function extractGrantPayload(record) {
  if (!record || typeof record !== 'object') return null
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : record
  const access = typeof payload.access === 'string' ? payload.access.trim() : ''
  if (!access) return null
  const accountId = typeof payload.accountId === 'string' && payload.accountId.trim()
    ? payload.accountId.trim()
    : typeof payload.account_id === 'string' && payload.account_id.trim()
      ? payload.account_id.trim()
      : ''
  const expires = typeof payload.expires === 'number' ? payload.expires : null
  return { access, accountId, expires }
}

async function readCodexGrant(ctx) {
  // 1. Official DeepSeek Harness credential seam
  try {
    const credentials = ctx?.get?.('credentials')
    if (credentials && typeof credentials.readRecord === 'function') {
      const rec = await credentials.readRecord(CODEX_RECORD_KEY)
      const grant = extractGrantPayload(rec)
      if (grant) return grant
    }
  } catch {
    // Fall back to local credentials document read below
  }

  // 2. Fallback: read ~/.dsh/.credentials.yaml using official parser (strict 0600 check)
  try {
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
    const credsPath = join(dshHome, '.credentials.yaml')
    if (!existsSync(credsPath)) return null
    if (process.platform !== 'win32') {
      const st = await stat(credsPath)
      if ((st.mode & 0o077) !== 0) return null
    }
    const parseCredentialsDocument = await loadCredentialsParser()
    if (!parseCredentialsDocument) return null
    const raw = await readFile(credsPath, 'utf8')
    const doc = parseCredentialsDocument(raw, credsPath)
    const rec = doc?.records?.get?.(CODEX_RECORD_KEY)
    return extractGrantPayload(rec)
  } catch {
    return null
  }
}

function normalizeWindow(raw) {
  if (!raw || typeof raw !== 'object') return null
  const usedPercent = Number(raw.used_percent)
  const limitWindowSeconds = Number(raw.limit_window_seconds)
  const resetAfterSeconds = Number(raw.reset_after_seconds)
  const resetAt = Number(raw.reset_at)
  if (!Number.isFinite(usedPercent)) return null

  const nowSec = Math.floor(Date.now() / 1000)
  const normalizedResetAt = Number.isFinite(resetAt) && resetAt > 0
    ? resetAt
    : Number.isFinite(resetAfterSeconds)
      ? nowSec + Math.max(0, Math.round(resetAfterSeconds))
      : null

  return {
    usedPercent: Math.max(0, Math.min(100, Math.round(usedPercent))),
    remainingPercent: Math.max(0, Math.min(100, Math.round(100 - usedPercent))),
    limitWindowSeconds: Number.isFinite(limitWindowSeconds) && limitWindowSeconds > 0 ? limitWindowSeconds : null,
    resetAfterSeconds: Number.isFinite(resetAfterSeconds) && resetAfterSeconds >= 0 ? Math.round(resetAfterSeconds) : null,
    resetAt: normalizedResetAt,
  }
}

export function sanitizeWhamUsagePayload(json) {
  const rateLimit = json?.rate_limit && typeof json.rate_limit === 'object' ? json.rate_limit : null
  const primary = normalizeWindow(rateLimit?.primary_window)
  const secondary = normalizeWindow(rateLimit?.secondary_window)
  const codeReview = normalizeWindow(json?.code_review_rate_limit?.primary_window)

  return {
    planType: typeof json?.plan_type === 'string' ? json.plan_type : null,
    allowed: rateLimit?.allowed !== false,
    limitReached: Boolean(rateLimit?.limit_reached),
    primaryWindow: primary,
    secondaryWindow: secondary,
    codeReviewWindow: codeReview,
  }
}

export class ChatGptUsageClient {
  constructor({ cacheTtlMs = DEFAULT_CACHE_TTL_MS, timeoutMs = 12_000 } = {}) {
    this.cacheTtlMs = cacheTtlMs
    this.timeoutMs = timeoutMs
    this.cache = null
    this.cacheExpiresAt = 0
    this.inFlight = null
  }

  invalidate() {
    this.cacheExpiresAt = 0
  }

  async getUsage(ctx, { force = false, eligibleProviders = ['openai-codex'] } = {}) {
    const now = Date.now()
    if (!force && this.cache && now < this.cacheExpiresAt) {
      return {
        ...this.cache,
        eligibleProviders,
        cached: true,
      }
    }

    if (this.inFlight) {
      const shared = await this.inFlight
      return { ...shared, eligibleProviders }
    }

    this.inFlight = this._fetchFresh(ctx, eligibleProviders).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  async _fetchFresh(ctx, eligibleProviders) {
    const fetchedAt = Date.now()
    const grant = await readCodexGrant(ctx)
    if (!grant) {
      return {
        ok: false,
        status: 'unauthenticated',
        error: 'OpenAI ChatGPT (openai-codex) belum login.',
        eligibleProviders,
        fetchedAt,
        cached: false,
      }
    }

    const headers = {
      Authorization: `Bearer ${grant.access}`,
      Accept: 'application/json',
      'User-Agent': 'CodexCLI/1.0',
    }
    if (grant.accountId) {
      headers['ChatGPT-Account-Id'] = grant.accountId
    }

    try {
      const resp = await fetch(CHATGPT_USAGE_URL, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      })

      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          status: 'auth_expired',
          error: `Sesi ChatGPT kedaluwarsa (${resp.status}). Jalankan dsh-oauth-login openai-codex atau kirim satu pesan untuk refresh token.`,
          eligibleProviders,
          fetchedAt,
          cached: false,
          stale: this.cache ? { ...this.cache } : null,
        }
      }

      if (!resp.ok) {
        return {
          ok: false,
          status: 'upstream_error',
          error: `ChatGPT usage endpoint merespons ${resp.status}.`,
          eligibleProviders,
          fetchedAt,
          cached: false,
          stale: this.cache ? { ...this.cache } : null,
        }
      }

      const json = await resp.json()
      const sanitized = sanitizeWhamUsagePayload(json)
      const result = {
        ok: true,
        status: 'ok',
        ...sanitized,
        eligibleProviders,
        fetchedAt,
        cached: false,
      }
      this.cache = result
      this.cacheExpiresAt = fetchedAt + this.cacheTtlMs
      return result
    } catch (err) {
      return {
        ok: false,
        status: 'network_error',
        error: String(err?.message || err),
        eligibleProviders,
        fetchedAt,
        cached: false,
        stale: this.cache ? { ...this.cache } : null,
      }
    }
  }
}
