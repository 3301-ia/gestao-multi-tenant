import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { getSegment } from '../lib/segments'
import { useRealtimeRefresh } from '../lib/realtime'
import type { ForecastRisk, InventoryForecast } from '../lib/types'
import {
  buildLocalInsights,
  getForecast,
  requestRemoteInsights,
  type AiInsightResult,
} from '../modules/inteligencia/service'
import { createRequisition } from '../modules/requisicao/service'

const RISK_LABELS: Record<ForecastRisk, string> = {
  critico: 'Crítico',
  atencao: 'Atenção',
  ok: 'OK',
  sem_dados: 'Sem histórico',
}

const RISK_CLASS: Record<ForecastRisk, string> = {
  critico: 'badge-red',
  atencao: 'badge-amber',
  ok: 'badge-green',
  sem_dados: 'badge-gray',
}

const WINDOWS = [14, 30, 60, 90]

export function InteligenciaPage() {
  const { company, role, user, hasModule } = useAuth()
  const navigate = useNavigate()
  const labels = getSegment(company?.segment).labels
  const canCreateRequisition =
    hasModule('requisicoes') && can(role, 'requisition.create')

  const [windowDays, setWindowDays] = useState(30)
  const [forecast, setForecast] = useState<InventoryForecast | null>(null)
  const [insight, setInsight] = useState<AiInsightResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [aiNotice, setAiNotice] = useState<string | null>(null)
  const [insightLoading, setInsightLoading] = useState(false)
  const [busyRequisition, setBusyRequisition] = useState(false)
  const [success, setSuccess] = useState<string | null>(null)

  const load = useCallback(
    async (days: number, fromRealtime = false) => {
      if (!company) return
      try {
        if (!fromRealtime) setError(null)
        const data = await getForecast(company.id, days)
        setForecast(data)
        setInsight((prev) => {
          if (fromRealtime && prev?.source === 'ia') return prev
          return buildLocalInsights(data)
        })
      } catch (e) {
        if (!fromRealtime) setError(errorMessage(e))
      } finally {
        setLoading(false)
      }
    },
    [company],
  )

  useEffect(() => {
    setInsight(null)
    setAiNotice(null)
    void load(windowDays)
  }, [load, windowDays])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: ['stock_items', 'stock_movements'],
    debounceMs: 600,
    onChange: () => {
      void load(windowDays, true)
    },
  })

  async function handleAiAnalyze() {
    if (!forecast) return
    setInsightLoading(true)
    setAiNotice(null)
    const result = await requestRemoteInsights(
      forecast,
      getSegment(company?.segment).label,
    )
    if (result) {
      setInsight(result)
    } else {
      setAiNotice(
        'A análise generativa externa não está disponível (Edge Function não publicada ou sem chave configurada). Mantivemos o motor analítico local.',
      )
    }
    setInsightLoading(false)
  }

  async function handleCreateRequisition() {
    if (!company || !user || !forecast) return
    const items = forecast.items
      .filter(
        (item) =>
          item.suggested_qty > 0 && (item.risk === 'critico' || item.risk === 'atencao'),
      )
      .map((item) => ({
        description: item.name,
        quantity: Math.max(1, Math.round(item.suggested_qty)),
        unit: item.unit,
      }))
    if (items.length === 0) {
      setError('Nenhum item com reposição sugerida para a janela atual.')
      return
    }
    setBusyRequisition(true)
    setError(null)
    setSuccess(null)
    try {
      await createRequisition(
        company.id,
        user.id,
        `Reposição sugerida · previsão de ${windowDays} dias`,
        items,
      )
      setSuccess('Requisição criada com os itens sugeridos.')
      navigate('/requisicoes')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusyRequisition(false)
    }
  }

  if (!company) return null

  const summary = forecast?.summary
  const riskCount = (summary?.critical ?? 0) + (summary?.warning ?? 0)

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Inteligência preditiva</h1>
          <p className="muted">
            Previsão de reposição de {labels.items.toLowerCase()} com base em consumo,
            quebras e frequência de movimentações.
          </p>
        </div>
        <div className="page-head-actions">
          <label className="field inline-field">
            <span>Janela</span>
            <select
              className="input compact"
              value={windowDays}
              onChange={(e) => setWindowDays(Number(e.target.value))}
            >
              {WINDOWS.map((days) => (
                <option key={days} value={days}>
                  {days} dias
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {success && <div className="alert success">{success}</div>}

      {loading && !forecast ? (
        <div className="card">
          <p className="muted">Analisando histórico…</p>
        </div>
      ) : !forecast ? null : (
        <>
          <div className="stat-grid">
            <div className="stat-card static">
              <span className="stat-label">Itens monitorados</span>
              <span className="stat-value">{summary?.items ?? 0}</span>
              <span className="stat-hint">janela de {forecast.window_days} dias</span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Em risco</span>
              <span className="stat-value">{riskCount}</span>
              <span className="stat-hint">
                {summary?.critical ?? 0} críticos · {summary?.warning ?? 0} em atenção
              </span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Ruptura em até 3 dias</span>
              <span className="stat-value">{summary?.out_of_stock_soon ?? 0}</span>
              <span className="stat-hint">projeção pelo consumo médio</span>
            </div>
            <div className="stat-card static">
              <span className="stat-label">Reposição estimada</span>
              <span className="stat-value stat-value-sm">
                {summary && summary.reorder_estimated_cost > 0
                  ? formatCurrency(summary.reorder_estimated_cost)
                  : '—'}
              </span>
              <span className="stat-hint">
                {summary && summary.stock_value > 0
                  ? `estoque atual: ${formatCurrency(summary.stock_value)}`
                  : 'cadastre custos para estimar'}
              </span>
            </div>
          </div>

          <div className="card insight-card">
            <div className="insight-head">
              <div>
                <h2>Análise inteligente</h2>
                <p className="muted small">
                  {insight?.source === 'ia'
                    ? 'Narrativa gerada por IA a partir do histórico da empresa.'
                    : 'Motor analítico local: heurística de consumo, quebras e tendência.'}
                </p>
              </div>
              <div className="insight-head-actions">
                <span
                  className={`badge ${
                    insight?.source === 'ia' ? 'badge-blue' : 'badge-gray'
                  }`}
                >
                  {insight?.source === 'ia' ? 'IA generativa' : 'Motor local'}
                </span>
                <button
                  className="btn small"
                  onClick={() => void handleAiAnalyze()}
                  disabled={insightLoading}
                  title="Requer a Edge Function ai-insights publicada com AI_API_KEY"
                >
                  {insightLoading ? 'Analisando…' : 'Analisar com IA'}
                </button>
              </div>
            </div>

            {insight && (
              <>
                <p className="insight-narrative">{insight.narrative}</p>
                <ul className="insight-bullets">
                  {insight.bullets.map((bullet, index) => (
                    <li key={index}>{bullet}</li>
                  ))}
                </ul>
                <p className="muted small">
                  Gerado em {formatDateTime(insight.generated_at)}
                  {insight.model ? ` · modelo ${insight.model}` : ''}
                </p>
              </>
            )}

            {aiNotice && (
              <div className="alert info" style={{ marginTop: 12 }}>
                {aiNotice}
              </div>
            )}
          </div>

          <div className="card" style={{ marginTop: 20 }}>
            <div className="forecast-teaser-head">
              <div>
                <h2>Previsão por {labels.item.toLowerCase()}</h2>
                <p className="muted small">
                  Consumo diário médio, cobertura estimada e sugestão de reposição.
                </p>
              </div>
              {canCreateRequisition && (
                <button
                  className="btn primary small"
                  onClick={() => void handleCreateRequisition()}
                  disabled={busyRequisition || riskCount === 0}
                >
                  {busyRequisition ? 'Gerando…' : 'Gerar requisição de reposição'}
                </button>
              )}
            </div>

            {forecast.items.length === 0 ? (
              <p className="muted" style={{ marginTop: 14 }}>
                Nenhum {labels.item.toLowerCase()} ativo cadastrado para analisar.
              </p>
            ) : (
              <div className="table-wrap" style={{ marginTop: 14 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>{labels.item}</th>
                      <th>Saldo</th>
                      <th>Consumo/dia</th>
                      <th>Cobertura</th>
                      <th>Quebras</th>
                      <th>Tendência</th>
                      <th>Confiança</th>
                      <th>Sugestão</th>
                      <th>Risco</th>
                    </tr>
                  </thead>
                  <tbody>
                    {forecast.items.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.name}</strong>
                          {item.category ? (
                            <div className="muted small">{item.category}</div>
                          ) : null}
                        </td>
                        <td>
                          {formatNumber(item.current_stock)} {item.unit}
                          <div className="muted small">
                            mín. {formatNumber(item.min_stock)}
                          </div>
                        </td>
                        <td>{formatNumber(item.avg_daily_out, 3)}</td>
                        <td>
                          {item.days_remaining != null ? (
                            <>
                              {formatNumber(item.days_remaining, 1)} dias
                              {item.projected_stockout_at && (
                                <div className="muted small">
                                  ruptura ~{formatDateTime(item.projected_stockout_at)}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {item.total_out > 0
                            ? `${Math.round(item.breakage_rate * 100)}%`
                            : '—'}
                        </td>
                        <td>
                          {item.trend_pct == null ? (
                            <span className="muted">—</span>
                          ) : (
                            <span
                              className={
                                item.trend_pct > 0 ? 'trend-up' : 'trend-down'
                              }
                            >
                              {item.trend_pct > 0 ? '↑' : '↓'}{' '}
                              {formatNumber(Math.abs(item.trend_pct), 0)}%
                            </span>
                          )}
                        </td>
                        <td>
                          <span className="confidence">
                            <span className="confidence-bar">
                              <span
                                style={{
                                  width: `${Math.round((item.confidence ?? 0) * 100)}%`,
                                }}
                              />
                            </span>
                            <span className="muted small">
                              {Math.round((item.confidence ?? 0) * 100)}%
                            </span>
                          </span>
                        </td>
                        <td>
                          {item.suggested_qty > 0 ? (
                            <>
                              <strong>
                                {formatNumber(item.suggested_qty, 0)} {item.unit}
                              </strong>
                              {item.suggested_cost != null && (
                                <div className="muted small">
                                  {formatCurrency(item.suggested_cost)}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          <span className={`badge ${RISK_CLASS[item.risk]}`}>
                            {RISK_LABELS[item.risk]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
