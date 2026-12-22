import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { errorMessage, formatCurrency, formatDateTime } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import type { TotemQueueOrder } from '../lib/types'
import { advanceTotemOrder, getTotemSettings, listTotemQueue, updateTotemSettings } from '../modules/totem/service'

type Filter = 'todos' | 'pago' | 'em_preparo' | 'pronto'

const STATUS_LABEL: Record<string, string> = {
  pago: 'Pago',
  em_preparo: 'Em preparo',
  pronto: 'Pronto',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
}

const BADGE: Record<string, string> = {
  pago: 'badge-blue',
  em_preparo: 'badge-amber',
  pronto: 'badge-green',
  entregue: 'badge-green',
  cancelado: 'badge-red',
}

export function TotemFilaPage() {
  const { company } = useAuth()
  const [orders, setOrders] = useState<TotemQueueOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('todos')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [settings, setSettings] = useState<{
    enabled: boolean
    auto_reset_seconds: number
    welcome_title: string | null
    welcome_subtitle: string | null
    kiosk_mode: boolean
  } | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const [draft, setDraft] = useState({ auto_reset_seconds: 12, welcome_title: '', welcome_subtitle: '' })

  const companyId = company?.id ?? null

  const reload = useCallback(async () => {
    if (!companyId) return
    try {
      const [list, cfg] = await Promise.all([listTotemQueue(companyId), getTotemSettings(companyId)])
      setOrders(list)
      setSettings(cfg)
      if (cfg) {
        setDraft({
          auto_reset_seconds: cfg.auto_reset_seconds,
          welcome_title: cfg.welcome_title ?? '',
          welcome_subtitle: cfg.welcome_subtitle ?? '',
        })
      }
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [companyId])

  useEffect(() => {
    void reload()
  }, [reload])

  const connected = useRealtimeRefresh({
    companyId,
    tables: ['totem_orders', 'strype_transactions'],
    onChange: () => void reload(),
  })

  const visible = useMemo(() => {
    const base =
      filter === 'todos'
        ? orders.filter((o) => o.status !== 'entregue' && o.status !== 'cancelado')
        : orders.filter((o) => o.status === filter)
    // FIFO: o pedido mais antigo (paid_at) é sempre o primeiro da fila.
    return [...base].sort((a, b) => {
      const ta = a.paid_at ? new Date(a.paid_at).getTime() : 0
      const tb = b.paid_at ? new Date(b.paid_at).getTime() : 0
      if (ta !== tb) return ta - tb
      return a.code.localeCompare(b.code)
    })
  }, [orders, filter])

  const readyCount = orders.filter((o) => o.status === 'pronto').length
  const openCount = orders.filter((o) => o.status === 'pago' || o.status === 'em_preparo').length

  async function handleAdvance(order: TotemQueueOrder, status: 'em_preparo' | 'pronto' | 'entregue') {
    setBusyId(order.id)
    try {
      await advanceTotemOrder(order.id, status)
      await reload()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  async function handleSaveConfig() {
    if (!companyId) return
    setBusyId('config')
    try {
      await updateTotemSettings(companyId, {
        auto_reset_seconds: Math.max(3, Math.min(120, Number(draft.auto_reset_seconds) || 12)),
        welcome_title: draft.welcome_title.trim() || null,
        welcome_subtitle: draft.welcome_subtitle.trim() || null,
      })
      setShowConfig(false)
      await reload()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  const kioskPath = company?.slug ? `#/totem/${company.slug}` : null

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Fila do Totem</h1>
          <p className="muted">Pedidos pagos no autoatendimento, em tempo real. Avance o status para chamar o cliente.</p>
        </div>
        <div className="page-head-actions totem-fila-actions">
          <span
            className={`badge totem-fila-status ${connected ? 'badge-green' : 'badge-amber'}`}
            aria-live="polite"
          >
            {connected ? '● Realtime ativo' : '○ Reconectando…'}
          </span>
          {kioskPath && (
            <a className="btn ghost" href={kioskPath} target="_blank" rel="noreferrer">
              Abrir totem ↗
            </a>
          )}
          <button className="btn" onClick={() => setShowConfig((v) => !v)} aria-expanded={showConfig}>
            Configurar
          </button>
        </div>
      </div>

      {showConfig && (
        <div className="card totem-config">
          <h2>Configuração do totem</h2>
          <div className="totem-config-grid">
            <label className="field">
              <span>Título de boas-vindas</span>
              <input
                className="input"
                value={draft.welcome_title}
                placeholder={company?.name}
                onChange={(e) => setDraft({ ...draft, welcome_title: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Subtítulo</span>
              <input
                className="input"
                value={draft.welcome_subtitle}
                placeholder="Escolha seus itens e pague em segundos"
                onChange={(e) => setDraft({ ...draft, welcome_subtitle: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Reiniciar após (segundos)</span>
              <input
                className="input"
                type="number"
                min={3}
                max={120}
                value={draft.auto_reset_seconds}
                onChange={(e) => setDraft({ ...draft, auto_reset_seconds: Number(e.target.value) })}
              />
            </label>
          </div>
          <button className="btn primary" disabled={busyId === 'config'} onClick={() => void handleSaveConfig()}>
            {busyId === 'config' ? 'Salvando…' : 'Salvar configuração'}
          </button>
        </div>
      )}

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">Pedidos em andamento</span>
          <span className="stat-value">{openCount}</span>
          <span className="stat-hint">Pago + Em preparo</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Prontos para retirada</span>
          <span className="stat-value">{readyCount}</span>
          <span className="stat-hint">Aguardando o cliente</span>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="totem-filters">
        {(['todos', 'pago', 'em_preparo', 'pronto'] as Filter[]).map((f) => (
          <button
            key={f}
            className={`chip${filter === f ? ' active' : ''}`}
            onClick={() => setFilter(f)}
          >
            {f === 'todos' ? 'Em andamento' : STATUS_LABEL[f]}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="card">Carregando fila…</div>
      ) : visible.length === 0 ? (
        <div className="card totem-empty">Nenhum pedido neste filtro.</div>
      ) : (
        <div className="totem-queue">
          {visible.map((order) => (
            <div className="totem-queue-card" key={order.id}>
              <div className="totem-queue-head">
                <div>
                  <span className="totem-pickup">{order.pickup_code}</span>
                  <span className={`badge ${BADGE[order.status] ?? 'badge-amber'}`}>
                    {STATUS_LABEL[order.status] ?? order.status}
                  </span>
                </div>
                <strong>{formatCurrency(order.total)}</strong>
              </div>
              <div className="totem-queue-meta">
                <span>{order.code}</span>
                <span>{order.fulfillment === 'entrega' ? 'Entrega' : 'Retirada'}</span>
                <span>{formatDateTime(order.paid_at)}</span>
                {order.customer_name && <span>{order.customer_name}</span>}
              </div>
              <ul className="totem-queue-items">
                {order.items.map((line, i) => (
                  <li key={i}>
                    <span>{line.quantity}× {line.name}</span>
                    {line.note && <em>“{line.note}”</em>}
                    {line.addons.length > 0 && <small>+ {line.addons.map((a) => a.name).join(', ')}</small>}
                  </li>
                ))}
              </ul>
              <div className="totem-queue-actions">
                {order.status === 'pago' && (
                  <button
                    className="btn"
                    disabled={busyId === order.id}
                    onClick={() => void handleAdvance(order, 'em_preparo')}
                  >
                    Iniciar preparo
                  </button>
                )}
                {(order.status === 'pago' || order.status === 'em_preparo') && (
                  <button
                    className="btn primary"
                    disabled={busyId === order.id}
                    onClick={() => void handleAdvance(order, 'pronto')}
                  >
                    Marcar pronto
                  </button>
                )}
                {order.status === 'pronto' && (
                  <button
                    className="btn primary"
                    disabled={busyId === order.id}
                    onClick={() => void handleAdvance(order, 'entregue')}
                  >
                    Entregue / retirado
                  </button>
                )}
                {order.operation === 'expedicao' && order.status === 'pronto' && (
                  <span className="muted small">Liberado para o entregador na Expedição.</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
