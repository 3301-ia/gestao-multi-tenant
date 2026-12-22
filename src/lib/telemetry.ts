import { supabase, isSupabaseConfigured } from './supabase'

/**
 * Telemetria nativa leve: coleta erros, performance, navegação e batimentos de
 * saúde em memória e envia em lote para `telemetry_events` (RLS por empresa).
 * Falhas de telemetria são silenciosas e nunca interrompem a operação.
 */

type TelemetryKind = 'error' | 'performance' | 'navigation' | 'health'

interface TelemetryEventInput {
  kind: TelemetryKind
  name: string
  value?: number | null
  path?: string | null
  metadata?: Record<string, unknown>
}

interface TelemetryContext {
  companyId: string
  userId: string | null
}

const SESSION_KEY = 'gm.telemetry.session'
const HEARTBEAT_MS = 60_000

function randomId(): string {
  return `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
}

let sessionId = ''
try {
  sessionId = sessionStorage.getItem(SESSION_KEY) ?? ''
  if (!sessionId) {
    sessionId = randomId()
    sessionStorage.setItem(SESSION_KEY, sessionId)
  }
} catch {
  sessionId = randomId()
}

let context: TelemetryContext | null = null
let queue: TelemetryEventInput[] = []
let pendingStartup: TelemetryEventInput[] = []
let flushTimer: number | null = null
let heartbeatTimer: number | null = null
let flushing = false
let initialized = false

function currentPath(): string {
  if (typeof window === 'undefined') return '/'
  return window.location.hash.replace(/^#/, '') || '/'
}

function sanitizeMetadata(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) return {}
  try {
    const json = JSON.stringify(meta)
    if (json.length > 1800) return { truncated: json.slice(0, 1700) }
    return JSON.parse(json) as Record<string, unknown>
  } catch {
    return { error: 'metadata_serialization_failed' }
  }
}

function scheduleFlush(delay = 4000) {
  if (typeof window === 'undefined' || flushTimer) return
  flushTimer = window.setTimeout(() => {
    flushTimer = null
    void flushTelemetry()
  }, delay)
}

function enqueue(event: TelemetryEventInput) {
  if (!context || !isSupabaseConfigured) return
  queue.push(event)
  if (queue.length >= 20) {
    void flushTelemetry()
  } else {
    scheduleFlush()
  }
}

async function sendBatch(ctx: TelemetryContext, batch: TelemetryEventInput[]): Promise<void> {
  if (!isSupabaseConfigured || batch.length === 0) return
  try {
    const rows = batch.map((event) => ({
      company_id: ctx.companyId,
      user_id: ctx.userId,
      kind: event.kind,
      name: event.name.slice(0, 120),
      value: event.value ?? null,
      path: (event.path ?? currentPath()).slice(0, 300),
      session_id: sessionId,
      metadata: sanitizeMetadata(event.metadata),
    }))
    const { error } = await supabase.from('telemetry_events').insert(rows)
    if (error) throw error
  } catch {
    // Observabilidade nunca deve impactar a experiência do usuário.
  }
}

export async function flushTelemetry(): Promise<void> {
  if (!context || !isSupabaseConfigured || flushing || queue.length === 0) return

  const batch = queue.splice(0, queue.length)
  const ctx = context
  flushing = true
  try {
    await sendBatch(ctx, batch)
  } finally {
    flushing = false
    if (queue.length > 0) scheduleFlush()
  }
}

function startHeartbeat() {
  if (typeof window === 'undefined' || heartbeatTimer) return
  trackHealth({ event: 'session_start' })
  heartbeatTimer = window.setInterval(() => {
    trackHealth({
      event: 'heartbeat',
      online: navigator.onLine,
      visibility: document.visibilityState,
    })
  }, HEARTBEAT_MS)
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    window.clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
}

export function setTelemetryContext(next: TelemetryContext | null): void {
  const same =
    next?.companyId === context?.companyId && next?.userId === context?.userId
  if (same) return

  const previous = context
  const previousQueue = queue
  queue = []
  if (flushTimer) {
    window.clearTimeout(flushTimer)
    flushTimer = null
  }
  if (previous && previousQueue.length > 0) {
    void sendBatch(previous, previousQueue)
  }

  context = next
  if (!next) {
    stopHeartbeat()
    return
  }

  if (pendingStartup.length > 0) {
    const startup = pendingStartup
    pendingStartup = []
    startup.forEach(enqueue)
  }
  startHeartbeat()
}

export function trackError(error: unknown, meta?: Record<string, unknown>): void {
  const err = error instanceof Error ? error : new Error(String(error))
  enqueue({
    kind: 'error',
    name: err.name || 'Error',
    value: 1,
    metadata: {
      message: err.message.slice(0, 500),
      stack: err.stack ? err.stack.slice(0, 900) : undefined,
      ...meta,
    },
  })
}

export function trackPerformance(
  name: string,
  durationMs: number,
  meta?: Record<string, unknown>,
): void {
  if (!Number.isFinite(durationMs)) return
  enqueue({
    kind: 'performance',
    name,
    value: Math.round(durationMs * 10) / 10,
    metadata: meta,
  })
}

export function trackNavigation(path: string, durationMs?: number): void {
  enqueue({
    kind: 'navigation',
    name: path,
    path,
    value: durationMs != null ? Math.round(durationMs * 10) / 10 : null,
  })
}

export function trackHealth(meta?: Record<string, unknown>): void {
  enqueue({ kind: 'health', name: 'heartbeat', value: 1, metadata: meta })
}

export function trackPageLoad(): void {
  if (typeof performance === 'undefined') return
  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined
  const duration = nav ? nav.loadEventEnd || performance.now() : performance.now()
  const event: TelemetryEventInput = {
    kind: 'performance',
    name: 'page_load',
    value: Math.round(duration),
    metadata: {
      dom_content_loaded: nav ? Math.round(nav.domContentLoadedEventEnd) : undefined,
      ttfb: nav ? Math.round(nav.responseStart) : undefined,
      transfer_size: nav?.transferSize,
    },
  }
  if (context) enqueue(event)
  else pendingStartup.push(event)
}

export async function measureRpc<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try {
    return await fn()
  } finally {
    trackPerformance(`rpc:${name}`, performance.now() - start)
  }
}

export async function measureQuery<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try {
    return await fn()
  } finally {
    trackPerformance(`query:${name}`, performance.now() - start)
  }
}

export function initTelemetry(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  window.addEventListener('error', (event) => {
    trackError(event.error ?? new Error(event.message || 'Erro de script'), {
      source: 'window',
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    })
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    trackError(reason instanceof Error ? reason : new Error(String(reason)), {
      source: 'unhandledrejection',
    })
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushTelemetry()
  })

  window.addEventListener('pagehide', () => {
    void flushTelemetry()
  })

  window.addEventListener('online', () => trackHealth({ event: 'online' }))
  window.addEventListener('offline', () => trackHealth({ event: 'offline', online: false }))
}
