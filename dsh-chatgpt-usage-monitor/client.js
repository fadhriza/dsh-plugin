window.__ModuleLoader__.load({
  id: 'dsh-chatgpt-usage-monitor',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')

    const {
      createElement: h,
      Fragment,
      memo,
      useCallback,
      useEffect,
      useRef,
      useState,
      useSyncExternalStore,
    } = React
    const { Tooltip, useDismissOnOutsidePointer } = primitives

    const API_URL = '/api/chatgpt-usage'
    const POLL_INTERVAL_MS = 60_000
    const COUNTDOWN_TICK_MS = 30_000
    const RING_RADIUS = 5.5
    const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
    const STYLE_ID = 'dsh-chatgpt-usage-monitor-style'

    const CSS_TEXT = `
.dsh-cgpt-root {
  display: inline-flex;
  flex: none;
  order: 10;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.dsh-cgpt-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #8b909a);
  font-family: inherit;
  font-size: inherit;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.dsh-cgpt-trigger[aria-expanded='true'],
.dsh-cgpt-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06));
  color: var(--dsw-alias-label-secondary, #c6cbd6);
}
.dsh-cgpt-metric {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsh-cgpt-ring {
  flex: none;
  display: block;
}
.dsh-cgpt-track {
  fill: none;
  stroke: var(--dsw-alias-border-l3, rgba(255,255,255,0.16));
  stroke-width: 2;
}
.dsh-cgpt-fill {
  fill: none;
  stroke: var(--dsw-alias-label-tertiary, #8b909a);
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke-dasharray 240ms ease, stroke 200ms ease;
}
.dsh-cgpt-fill-warn {
  stroke: #d99b26;
}
.dsh-cgpt-fill-crit {
  stroke: #e05d5d;
}
.dsh-cgpt-reset {
  opacity: 0.72;
}
.dsh-cgpt-sep {
  color: var(--dsw-alias-separator-primary, rgba(255,255,255,0.22));
  margin: 0 1px;
}
.dsh-cgpt-panel {
  position: fixed;
  z-index: 1200;
  box-sizing: border-box;
  width: min(296px, calc(100vw - 24px));
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, #1e2025);
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,0.45));
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #c6cbd6);
  font-variant-numeric: tabular-nums;
  cursor: default;
}
.dsh-cgpt-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.dsh-cgpt-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #f0f2f6);
}
.dsh-cgpt-badge {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  color: var(--dsw-alias-label-secondary, #c6cbd6);
}
.dsh-cgpt-refresh {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #8b909a);
  cursor: pointer;
  padding: 0;
}
.dsh-cgpt-refresh:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08));
  color: var(--dsw-alias-label-primary, #f0f2f6);
}
.dsh-cgpt-refresh-spin svg {
  animation: dsh-cgpt-spin 700ms linear infinite;
}
@keyframes dsh-cgpt-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.dsh-cgpt-rule {
  height: 1px;
  background: var(--dsw-alias-border-l1, rgba(255,255,255,0.08));
  margin: 8px 0 10px;
}
.dsh-cgpt-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 10px;
}
.dsh-cgpt-section:last-of-type {
  margin-bottom: 0;
}
.dsh-cgpt-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.dsh-cgpt-row-label {
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #f0f2f6);
}
.dsh-cgpt-row-val {
  color: var(--dsw-alias-label-secondary, #c6cbd6);
}
.dsh-cgpt-bar {
  height: 4px;
  width: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3, rgba(255,255,255,0.12));
  overflow: hidden;
}
.dsh-cgpt-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-label-secondary, #9aa4b2);
  transition: width 260ms ease;
}
.dsh-cgpt-bar-warn {
  background: #d99b26;
}
.dsh-cgpt-bar-crit {
  background: #e05d5d;
}
.dsh-cgpt-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #8b909a);
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.dsh-cgpt-foot {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.08));
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #8b909a);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.dsh-cgpt-err {
  color: #e05d5d;
  font-size: 11px;
  line-height: 16px;
}
`

    function ensureStyleInjected() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS_TEXT
      document.head.appendChild(style)
    }

    // Shared singleton usage store across sessions so switching tabs/sessions never spams ChatGPT
    const usageStore = (() => {
      let state = {
        loading: false,
        refreshing: false,
        data: null,
        error: null,
        eligibleProviders: ['openai-codex'],
        lastFetchAt: 0,
      }
      const listeners = new Set()
      let inFlight = null

      function emit() {
        for (const fn of listeners) {
          try { fn() } catch {}
        }
      }

      function setState(patch) {
        state = { ...state, ...patch }
        emit()
      }

      async function refresh({ force = false } = {}) {
        const now = Date.now()
        if (!force && state.lastFetchAt > 0 && now - state.lastFetchAt < 15_000) {
          return state.data
        }
        if (inFlight) return inFlight

        setState({
          loading: state.data === null,
          refreshing: true,
        })

        inFlight = (async () => {
          try {
            const url = force ? `${API_URL}?force=1` : API_URL
            const resp = await fetch(url, {
              method: 'GET',
              credentials: 'same-origin',
              headers: { Accept: 'application/json' },
            })
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}`)
            }
            const json = await resp.json()
            const eligible = Array.isArray(json.eligibleProviders) && json.eligibleProviders.length > 0
              ? json.eligibleProviders
              : state.eligibleProviders

            if (json.ok) {
              setState({
                loading: false,
                refreshing: false,
                data: json,
                error: null,
                eligibleProviders: eligible,
                lastFetchAt: Date.now(),
              })
            } else {
              setState({
                loading: false,
                refreshing: false,
                data: json.stale || state.data,
                error: json.error || json.status || 'Unavailable',
                eligibleProviders: eligible,
                lastFetchAt: Date.now(),
              })
            }
            return json
          } catch (err) {
            setState({
              loading: false,
              refreshing: false,
              error: String(err?.message || err),
              lastFetchAt: Date.now(),
            })
            return null
          } finally {
            inFlight = null
          }
        })()

        return inFlight
      }

      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        refresh,
      }
    })()

    function formatWindowShortName(limitSeconds, fallbackLabel) {
      if (!Number.isFinite(limitSeconds) || limitSeconds <= 0) return fallbackLabel
      if (limitSeconds % 86400 === 0) return `${limitSeconds / 86400}d`
      if (limitSeconds % 3600 === 0) return `${limitSeconds / 3600}h`
      if (limitSeconds % 60 === 0) return `${limitSeconds / 60}m`
      return fallbackLabel
    }

    function formatWindowFullName(limitSeconds, fallbackLabel) {
      if (!Number.isFinite(limitSeconds) || limitSeconds <= 0) return fallbackLabel
      const days = Math.round(limitSeconds / 86400)
      if (limitSeconds >= 86400 && limitSeconds % 86400 === 0) {
        return days === 7 ? 'Weekly (7d)' : `${days}-day limit`
      }
      const hours = Math.round(limitSeconds / 3600)
      if (limitSeconds >= 3600 && limitSeconds % 3600 === 0) {
        return hours === 1 ? 'Hourly (1h)' : `Hourly (${hours}h)`
      }
      return fallbackLabel
    }

    function remainingSecondsFor(win, nowMs) {
      if (!win) return null
      if (Number.isFinite(win.resetAt) && win.resetAt > 0) {
        return Math.max(0, Math.round(win.resetAt - nowMs / 1000))
      }
      if (Number.isFinite(win.resetAfterSeconds)) {
        return Math.max(0, Math.round(win.resetAfterSeconds))
      }
      return null
    }

    function formatCountdownCompact(seconds) {
      if (seconds === null || !Number.isFinite(seconds)) return ''
      if (seconds <= 60) return '<1m'
      const totalMins = Math.floor(seconds / 60)
      const days = Math.floor(totalMins / 1440)
      const hours = Math.floor((totalMins % 1440) / 60)
      const mins = totalMins % 60
      if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
      if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
      return `${mins}m`
    }

    function formatResetClock(resetAtSec, showDate) {
      if (!Number.isFinite(resetAtSec) || resetAtSec <= 0) return ''
      const dt = new Date(resetAtSec * 1000)
      try {
        if (showDate) {
          return new Intl.DateTimeFormat(undefined, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(dt)
        }
        return new Intl.DateTimeFormat(undefined, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(dt)
      } catch {
        return dt.toLocaleString()
      }
    }

    function formatUpdatedAgo(tsMs, nowMs) {
      if (!tsMs) return ''
      const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000))
      if (diffSec < 15) return 'Updated just now'
      if (diffSec < 60) return `Updated ${diffSec}s ago`
      const mins = Math.floor(diffSec / 60)
      return `Updated ${mins}m ago`
    }

    function toneClass(percent, limitReached, kind) {
      if (limitReached || percent >= 90) return kind === 'ring' ? 'dsh-cgpt-fill-crit' : 'dsh-cgpt-bar-crit'
      if (percent >= 70) return kind === 'ring' ? 'dsh-cgpt-fill-warn' : 'dsh-cgpt-bar-warn'
      return ''
    }

    function MiniRing({ percent, limitReached }) {
      const clamped = Math.max(0, Math.min(100, Number(percent) || 0))
      const dash = `${(RING_CIRCUMFERENCE * clamped) / 100} ${RING_CIRCUMFERENCE}`
      const extra = toneClass(clamped, limitReached, 'ring')
      return h(
        'svg',
        { className: 'dsh-cgpt-ring', viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': true },
        h('circle', { className: 'dsh-cgpt-track', cx: 7, cy: 7, r: RING_RADIUS }),
        h('circle', {
          className: `dsh-cgpt-fill ${extra}`,
          cx: 7,
          cy: 7,
          r: RING_RADIUS,
          strokeDasharray: dash,
          transform: 'rotate(-90 7 7)',
        }),
      )
    }

    function RefreshIcon() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.35-3.6' }),
        h('path', { d: 'M13.5 2.5v2.75h-2.75' }),
      )
    }

    function useActiveModelProvider(ctx, sessionId, useProjection) {
      const projected = useProjection('modelSelection')

      const directory = (() => {
        try {
          const resolver = ctx.get?.('modelDirectories')
          if (resolver && typeof resolver.directoryFor === 'function' && sessionId !== undefined) {
            return resolver.directoryFor(sessionId)
          }
        } catch {
          // Directory not ready for this session yet
        }
        return null
      })()

      const dirState = useSyncExternalStore(
        useCallback((cb) => (directory?.store ? directory.store.subscribe(cb) : () => {}), [directory]),
        () => (directory?.store ? directory.store.getSnapshot() : null),
        () => null,
      )

      // Strict priority: pending selection -> resolved directory current (includes default model!) -> session projection
      const provider =
        dirState?.pending?.provider
        ?? dirState?.current?.provider
        ?? projected?.next?.provider
        ?? projected?.lastUsed?.provider
        ?? null

      return typeof provider === 'string' && provider.trim() ? provider.trim() : null
    }

    function isChatGptProvider(providerId, eligibleProviders) {
      if (!providerId) return false
      const norm = providerId.toLowerCase()
      // Explicit hard exclusions so non-ChatGPT providers can NEVER display this widget
      if (
        norm.includes('openrouter')
        || norm.includes('deepseek')
        || norm.includes('anthropic')
        || norm.includes('google')
      ) {
        return false
      }
      if (norm === 'openai-codex') return true
      if (Array.isArray(eligibleProviders)) {
        return eligibleProviders.some((p) => String(p).toLowerCase() === norm)
      }
      return false
    }

    function createChatGptUsagePill(ctx) {
      return memo(function ChatGptUsagePill(props) {
        const { sessionId, useProjection, useDocumentPortal, useChat } = props
        const Portal = useDocumentPortal()

        const activeProvider = useActiveModelProvider(ctx, sessionId, useProjection)
        const storeState = useSyncExternalStore(
          usageStore.subscribe,
          usageStore.getSnapshot,
          usageStore.getSnapshot,
        )

        // Track completed assistant step count so usage refreshes shortly after a ChatGPT reply finishes
        const assistantSteps = typeof useChat === 'function'
          ? useChat((s) => (Array.isArray(s?.legacy?.nodes) ? s.legacy.nodes.length : 0))
          : 0

        const isActive = isChatGptProvider(activeProvider, storeState.eligibleProviders)

        const [open, setOpen] = useState(false)
        const [nowMs, setNowMs] = useState(() => Date.now())
        const [panelStyle, setPanelStyle] = useState({ left: 12, bottom: 56 })
        const rootRef = useRef(null)
        const panelRef = useRef(null)
        const prevStepsRef = useRef(assistantSteps)

        useDismissOnOutsidePointer(rootRef, open && isActive, setOpen, panelRef)

        useEffect(() => {
          ensureStyleInjected()
        }, [])

        // Close popover immediately if user switches away from OpenAI ChatGPT
        useEffect(() => {
          if (!isActive && open) setOpen(false)
        }, [isActive, open])

        // Initial load + 60s background poll ONLY while OpenAI ChatGPT is active
        useEffect(() => {
          if (!isActive) return undefined
          void usageStore.refresh({ force: false })
          const pollTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            void usageStore.refresh({ force: false })
          }, POLL_INTERVAL_MS)
          const tickTimer = setInterval(() => {
            setNowMs(Date.now())
          }, COUNTDOWN_TICK_MS)
          return () => {
            clearInterval(pollTimer)
            clearInterval(tickTimer)
          }
        }, [isActive])

        // Gentle refresh after a turn completes on an OpenAI ChatGPT session
        useEffect(() => {
          if (!isActive) {
            prevStepsRef.current = assistantSteps
            return undefined
          }
          if (assistantSteps > prevStepsRef.current) {
            prevStepsRef.current = assistantSteps
            const t = setTimeout(() => {
              void usageStore.refresh({ force: true })
            }, 1800)
            return () => clearTimeout(t)
          }
          prevStepsRef.current = assistantSteps
          return undefined
        }, [assistantSteps, isActive])

        const updatePanelPosition = useCallback(() => {
          const el = rootRef.current
          if (!el || typeof window === 'undefined') return
          const rect = el.getBoundingClientRect()
          const panelWidth = Math.min(296, window.innerWidth - 24)
          const idealLeft = rect.left + rect.width / 2 - panelWidth / 2
          const clampedLeft = Math.max(12, Math.min(idealLeft, window.innerWidth - panelWidth - 12))
          const bottom = Math.max(12, window.innerHeight - rect.top + 8)
          setPanelStyle({ left: Math.round(clampedLeft), bottom: Math.round(bottom) })
        }, [])

        useEffect(() => {
          if (!open) return undefined
          updatePanelPosition()
          const onResize = () => updatePanelPosition()
          window.addEventListener('resize', onResize)
          return () => window.removeEventListener('resize', onResize)
        }, [open, updatePanelPosition])

        const closeOnEscape = useCallback((e) => {
          if (e.key === 'Escape') setOpen(false)
        }, [])

        // HARD VISIBILITY GATE: render NOTHING if active model is NOT OpenAI ChatGPT
        if (!isActive) return null

        const data = storeState.data
        const primary = data?.primaryWindow || null
        const secondary = data?.secondaryWindow || null
        const limitReached = Boolean(data?.limitReached)
        const planType = data?.planType || 'ChatGPT'

        const primaryLabel = formatWindowShortName(primary?.limitWindowSeconds, '5h')
        const secondaryLabel = formatWindowShortName(secondary?.limitWindowSeconds, '7d')
        const primaryRem = remainingSecondsFor(primary, nowMs)
        const secondaryRem = remainingSecondsFor(secondary, nowMs)
        const primaryResetCompact = formatCountdownCompact(primaryRem)
        const secondaryResetCompact = formatCountdownCompact(secondaryRem)

        const tooltipParts = [`ChatGPT ${planType}`]
        if (primary) {
          const clock = formatResetClock(primary.resetAt, false)
          tooltipParts.push(
            `${primaryLabel}: ${primary.usedPercent}%${primaryResetCompact ? ` (resets in ${primaryResetCompact}${clock ? `, ${clock}` : ''})` : ''}`,
          )
        }
        if (secondary) {
          const clock = formatResetClock(secondary.resetAt, true)
          tooltipParts.push(
            `${secondaryLabel}: ${secondary.usedPercent}%${secondaryResetCompact ? ` (resets in ${secondaryResetCompact}${clock ? `, ${clock}` : ''})` : ''}`,
          )
        }
        if (!primary && !secondary && storeState.error) {
          tooltipParts.push(storeState.error)
        }
        const tooltipText = tooltipParts.join(' · ')

        const triggerChildren = []
        if (primary) {
          triggerChildren.push(
            h(
              'span',
              { key: 'primary', className: 'dsh-cgpt-metric' },
              h(MiniRing, { percent: primary.usedPercent, limitReached }),
              h('span', null, `${primaryLabel} ${primary.usedPercent}%`),
              primaryResetCompact
                ? h('span', { className: 'dsh-cgpt-reset' }, `(${primaryResetCompact})`)
                : null,
            ),
          )
        }
        if (primary && secondary) {
          triggerChildren.push(
            h('span', { key: 'sep', className: 'dsh-cgpt-sep', 'aria-hidden': true }, '·'),
          )
        }
        if (secondary) {
          triggerChildren.push(
            h(
              'span',
              { key: 'secondary', className: 'dsh-cgpt-metric' },
              h(MiniRing, { percent: secondary.usedPercent, limitReached }),
              h('span', null, `${secondaryLabel} ${secondary.usedPercent}%`),
              secondaryResetCompact
                ? h('span', { className: 'dsh-cgpt-reset' }, `(${secondaryResetCompact})`)
                : null,
            ),
          )
        }
        if (triggerChildren.length === 0) {
          triggerChildren.push(
            h(
              'span',
              { key: 'fallback', className: 'dsh-cgpt-metric' },
              h(MiniRing, { percent: 0, limitReached: false }),
              h('span', null, storeState.loading ? 'ChatGPT…' : 'ChatGPT usage'),
            ),
          )
        }

        const renderWindowDetail = (win, fallbackFull, showDate) => {
          if (!win) return null
          const rem = remainingSecondsFor(win, nowMs)
          const compact = formatCountdownCompact(rem)
          const clock = formatResetClock(win.resetAt, showDate)
          const barTone = toneClass(win.usedPercent, limitReached, 'bar')
          return h(
            'div',
            { className: 'dsh-cgpt-section' },
            h(
              'div',
              { className: 'dsh-cgpt-row' },
              h('span', { className: 'dsh-cgpt-row-label' }, formatWindowFullName(win.limitWindowSeconds, fallbackFull)),
              h('span', { className: 'dsh-cgpt-row-val' }, `${win.usedPercent}% used`),
            ),
            h(
              'div',
              { className: 'dsh-cgpt-bar' },
              h('div', {
                className: `dsh-cgpt-bar-fill ${barTone}`,
                style: { width: `${Math.max(0, Math.min(100, win.usedPercent))}%` },
              }),
            ),
            h(
              'div',
              { className: 'dsh-cgpt-sub' },
              h('span', null, `${win.remainingPercent}% left`),
              h(
                'span',
                null,
                compact
                  ? `Resets in ${compact}${clock ? ` · ${clock}` : ''}`
                  : clock
                    ? `Resets ${clock}`
                    : 'Reset time unavailable',
              ),
            ),
          )
        }

        return h(
          'span',
          {
            ref: rootRef,
            className: 'dsh-cgpt-root',
            'data-chatgpt-usage-monitor': 'active',
          },
          h(
            Tooltip,
            { label: tooltipText, side: 'top', delayMs: 200, disabled: open, portal: true },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-cgpt-trigger',
                'aria-label': tooltipText,
                'aria-haspopup': 'dialog',
                'aria-expanded': open,
                onClick: () => {
                  const next = !open
                  setOpen(next)
                  if (next) {
                    setNowMs(Date.now())
                    updatePanelPosition()
                  }
                },
              },
              ...triggerChildren,
            ),
          ),
          open
            ? h(
                Portal,
                { onKeyDown: closeOnEscape },
                h(
                  'div',
                  {
                    ref: panelRef,
                    className: 'dsh-cgpt-panel',
                    style: panelStyle,
                    role: 'dialog',
                    'aria-label': 'ChatGPT Usage',
                  },
                  h(
                    'div',
                    { className: 'dsh-cgpt-head' },
                    h('span', { className: 'dsh-cgpt-title' }, 'ChatGPT Usage'),
                    data?.planType
                      ? h('span', { className: 'dsh-cgpt-badge' }, data.planType)
                      : null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `dsh-cgpt-refresh${storeState.refreshing ? ' dsh-cgpt-refresh-spin' : ''}`,
                        title: 'Refresh usage now',
                        'aria-label': 'Refresh usage now',
                        onClick: () => {
                          setNowMs(Date.now())
                          void usageStore.refresh({ force: true })
                        },
                      },
                      h(RefreshIcon),
                    ),
                  ),
                  h('div', { className: 'dsh-cgpt-rule', 'aria-hidden': true }),
                  renderWindowDetail(primary, 'Hourly (5h)', false),
                  renderWindowDetail(secondary, 'Weekly (7d)', true),
                  storeState.error
                    ? h('div', { className: 'dsh-cgpt-err', style: { marginTop: primary || secondary ? 8 : 0 } }, storeState.error)
                    : null,
                  h(
                    'div',
                    { className: 'dsh-cgpt-foot' },
                    h('span', null, limitReached ? 'Limit reached' : 'OpenAI ChatGPT'),
                    h('span', null, formatUpdatedAgo(data?.fetchedAt || storeState.lastFetchAt, nowMs)),
                  ),
                ),
              )
            : null,
        )
      })
    }

    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      const ChatGptUsagePill = createChatGptUsagePill(ctx)
      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'chatgpt-usage',
            order: 20,
            label: 'ChatGPT Usage',
          },
          ChatGptUsagePill,
        ),
      )
    }

    return module.exports
  },
})
