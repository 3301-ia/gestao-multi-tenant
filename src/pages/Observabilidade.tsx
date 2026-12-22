import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatDateTime, formatNumber } from '../lib/format'
import { useRealtimeConnected, useRealtimeRefresh } from '../lib/realtime'
import type { ObservabilitySnapshot } from '../lib/types'
import {
  getObservability,
  purgeTelemetry,
} from '../modules/observabilidade/service'

const WINDOWS = [
  { value: 24, label: '24 horas' },
  { value: 72, label: '72 horas' },
  { value: 168, label: '7 dias' },
]

type HealthLevel = 'operacional' | 'atencao' | 'degradado'

function healthLevel(snapshot: ObservabilitySnapshot | null): HealthLevel {
  if (!snapshot) return 'operacional'
  const { errors, p95_latency_ms } = snapshot.totals
  if (errors >= 25 || (p95_latency_ms ?? 0) >= 3000) return 'degradado'
  if (errors >= 5 || (p95_latency_ms ?? 0) >= 1200) return 'atencao'
  return 'operacional'
}

const HEALTH_LABELS: Record<HealthLevel, string> = {
  operacional: 'Operacional',
  atencao: 'Atenção',
  degradado: 'Degradado',
}

export function ObservabilidadePage() {
  const { company, role } = useAuth()
  const realtimeConnected = useRealtimeConnected()
  const canPurge = can(role, 'company.manage')

  const [hours, setHours] = useState(24)
  const [snapshot, setSnapshot] = useState<ObservabilitySnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    async (windowHours: number, silent = false) => {
      if (!company) return
      try {
        if (!silent) setError(null)
        setSnapshot(await getObservability(company.id, windowHours))
      } catch (e) {
        if (!silent) setError(errorMessage(e))
      } finally {
        setLoading(false)
      }
    },
    [company],
  )

  useEffect(() => {
    void load(hours)
  }, [load, hours])

  useEffect(() => {
    if (!company) return
    const timer = window.setInterval(() => {
      void load(hours, true)
    }, 30000)
    return () => window.clearInterval(timer)
  }, [company, hours, load])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: ['telemetry_events'],
    debounceMs: 800,
    onChange: () => {
      void load(hours, true)
    },
  })

  async function handlePurge() {
    if (!company) return
    if (!window.confirm('Remover eventos de telemetria com mais de 30 dias?')) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const removed = await purgeTelemetry(company.id, 30)
      setNotice(`${removed} evento(s) antigo(s) removido(s).`)
      await load(hours, true)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (!company) return null

  const totals = snapshot?.totals
  const level = healthLevel(snapshot)
  const hasData = (totals?.events ?? 0) > 0

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Observabilidade</h1>
          <p className="muted">
            Saúde do sistema, gargalos de uso e erros em tempo real — coletados em
            segundo plano, sem interferir na operação.
          </p>
        </div>
        <div className="page-head-actions">
          <label className="field inline-field">
            <span>Janela</span>
            <select
              className="input compact"
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
            >
              {WINDOWS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button className="btn small" onClick={() => void load(hours)}>
            Atualizar
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className={`health-banner health-${level}`}>
        <span className="health-dot" />
        <div>
          <strong>Status: {HEALTH_LABELS[level]}</strong>
          <div className="muted small">
            {totals
              ? `${totals.events} eventos na janela · ${totals.errors} erro(s) · latência p95 ${
                  totals.p95_latency_ms != null
                    ? `${formatNumber(totals.p95_latency_ms, 0)} ms`
                    : '—'
                }`
              : 'Carregando indicadores…'}
          </div>
        </div>
        <span className={`live-pill${realtimeConnected ? ' on' : ''}`}>
          <span className="live-dot" />
          {realtimeConnected ? 'Tempo real ativo' : 'Realtime reconectando'}
        </span>
      </div>

      {loading && !snapshot ? (
        <div className="card">
          <p className="muted">Carregando telemetria…</p>
        </div>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat-card static">
              <span className="stat-label">Eventos coletados</span>
              <span className="stat-value">{totals?.events ?? 0}</span>
              <span className="stat-hint">
                {totals?.navigations ?? 0} navegações · {totals?.health_checks ?? 0} batimentos
              </span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Erros</span>
              <span className="stat-value">{totals?.errors ?? 0}</span>
              <span className="stat-hint">capturados no cliente</span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Latência p95</span>
              <span className="stat-value stat-value-sm">
                {totals?.p95_latency_ms != null
                  ? `${formatNumber(totals.p95_latency_ms, 0)} ms`
                  : '—'}
              </span>
              <span className="stat-hint">
                média{' '}
                {totals?.avg_latency_ms != null
                  ? `${formatNumber(totals.avg_latency_ms, 0)} ms`
                  : '—'}
              </span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Sessões ativas</span>
              <span className="stat-value">{totals?.active_sessions ?? 0}</span>
              <span className="stat-hint">últimos 5 minutos</span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Carregamento de página</span>
              <span className="stat-value stat-value-sm">
                {totals?.avg_page_load_ms != null
                  ? `${formatNumber(totals.avg_page_load_ms, 0)} ms`
                  : '—'}
              </span>
              <span className="stat-hint">média do bootstrap do app</span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">RPCs (média)</span>
              <span className="stat-value stat-value-sm">
                {totals?.avg_rpc_ms != null
                  ? `${formatNumber(totals.avg_rpc_ms, 0)} ms`
                  : '—'}
              </span>
              <span className="stat-hint">chamadas analíticas e de dados</span>
            </div>
          </div>

          {!hasData && (
            <div className="card" style={{ marginTop: 20 }}>
              <p className="muted">
                Ainda não há eventos na janela selecionada. A telemetria é enviada em
                lote a cada poucos segundos enquanto o sistema é usado.
              </p>
            </div>
          )}

          <div className="grid-2" style={{ marginTop: 20 }}>
            <div className="card">
              <h2>Operações mais lentas</h2>
              {snapshot?.slow_operations.length ? (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Operação</th>
                        <th>Chamadas</th>
                        <th>Média</th>
                        <th>P95</th>
                        <th>Máx.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.slow_operations.map((op) => (
                        <tr key={op.name}>
                          <td>
                            <code className="inline-code">{op.name}</code>
                          </td>
                          <td className="nowrap">{op.calls}</td>
                          <td className="nowrap">{op.avg_ms != null ? `${formatNumber(op.avg_ms, 0)} ms` : '—'}</td>
                          <td className="nowrap">{op.p95_ms != null ? `${formatNumber(op.p95_ms, 0)} ms` : '—'}</td>
                          <td className="nowrap">{op.max_ms != null ? `${formatNumber(op.max_ms, 0)} ms` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted small" style={{ marginTop: 12 }}>
                  Sem amostras de performance na janela.
                </p>
              )}
            </div>

            <div className="card">
              <h2>Rotas mais acessadas</h2>
              {snapshot?.routes.length ? (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Rota</th>
                        <th>Visualizações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.routes.map((route) => (
                        <tr key={route.path}>
                          <td>
                            <code className="inline-code">{route.path}</code>
                          </td>
                          <td>{route.views}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted small" style={{ marginTop: 12 }}>
                  Sem navegações registradas na janela.
                </p>
              )}
            </div>
          </div>

          <div className="card" style={{ marginTop: 20 }}>
            <h2>Erros recentes</h2>
            {snapshot?.recent_errors.length ? (
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Quando</th>
                      <th>Erro</th>
                      <th>Rota</th>
                      <th>Detalhe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.recent_errors.map((err) => {
                      const message =
                        typeof err.metadata?.message === 'string'
                          ? err.metadata.message
                          : ''
                      return (
                        <tr key={err.id}>
                          <td>{formatDateTime(err.created_at)}</td>
                          <td>
                            <strong>{err.name}</strong>
                          </td>
                          <td>
                            <code className="inline-code">{err.path ?? '—'}</code>
                          </td>
                          <td className="error-detail">{message || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted small" style={{ marginTop: 12 }}>
                Nenhum erro capturado na janela selecionada.
              </p>
            )}
          </div>

          <div className="observability-footer">
            <span className="muted small">
              Último evento de saúde:{' '}
              {snapshot?.health ? formatDateTime(snapshot.health.created_at) : '—'}
            </span>
            {canPurge && (
              <button
                className="btn ghost danger small"
                onClick={() => void handlePurge()}
                disabled={busy}
              >
                {busy ? 'Limpando…' : 'Limpar telemetria com mais de 30 dias'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
