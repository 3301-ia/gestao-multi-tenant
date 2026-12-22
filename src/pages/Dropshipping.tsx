import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import { formatCep } from '../lib/pix'
import type { DropshipOrder, DropshipStatus } from '../lib/types'
import {
  listDropshipOrders,
  paySupplier,
  setDropshipTracking,
  updateDropshipOrder,
} from '../modules/sourcing/service'

const STATUS_LABEL: Record<DropshipStatus, string> = {
  pending_purchase: 'Aguardando compra',
  ordered_at_supplier: 'Comprado no fornecedor',
  shipped: 'Enviado',
  delivered: 'Entregue',
  issue: 'Problema',
  cancelled: 'Cancelado',
}

const STATUS_BADGE: Record<DropshipStatus, string> = {
  pending_purchase: 'badge-amber',
  ordered_at_supplier: 'badge-blue',
  shipped: 'badge-blue',
  delivered: 'badge-green',
  issue: 'badge-red',
  cancelled: 'badge-gray',
}

const FILTERS: Array<{ key: DropshipStatus | 'all'; label: string }> = [
  { key: 'all', label: 'Todos' },
  { key: 'pending_purchase', label: 'Aguardando compra' },
  { key: 'ordered_at_supplier', label: 'Comprados' },
  { key: 'shipped', label: 'Enviados' },
  { key: 'delivered', label: 'Entregues' },
  { key: 'issue', label: 'Com problema' },
  { key: 'cancelled', label: 'Cancelados' },
]

const SHIPMENT_LABEL: Record<string, string> = {
  pago: 'Pago',
  em_separacao: 'Em separação',
  em_rota: 'Em rota',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
}

export function DropshippingPage() {
  const { company, role } = useAuth()
  const canOperate = can(role, 'dropship.operate')
  const canPaySupplier = can(role, 'finance.manage')

  const [orders, setOrders] = useState<DropshipOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<DropshipStatus | 'all'>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [trackingDrafts, setTrackingDrafts] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const rows = await listDropshipOrders(company.id)
      setOrders(rows)
      setTrackingDrafts((prev) => {
        const next: Record<string, string> = {}
        for (const row of rows) {
          next[row.id] = prev[row.id] ?? row.tracking_code ?? ''
        }
        return next
      })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company])

  useEffect(() => {
    void load()
  }, [load])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: ['dropship_orders', 'shipments', 'strype_transactions'],
    onChange: () => {
      void load()
    },
  })

  const active = useMemo(() => orders.filter((o) => o.status !== 'cancelled'), [orders])

  const summary = useMemo(() => {
    const pending = active.filter((o) => o.status === 'pending_purchase').length
    const transit = active.filter(
      (o) => o.status === 'ordered_at_supplier' || o.status === 'shipped',
    ).length
    const sale = active.reduce((acc, o) => acc + Number(o.sale_amount), 0)
    const profit = active.reduce((acc, o) => acc + Number(o.profit_amount), 0)
    const payable = active
      .filter((o) => !o.supplier_paid_at)
      .reduce((acc, o) => acc + Number(o.cost_amount), 0)
    return {
      pending,
      transit,
      profit,
      payable,
      margin: sale > 0 ? (profit / sale) * 100 : 0,
    }
  }, [active])

  const filtered = useMemo(
    () => (filter === 'all' ? orders : orders.filter((o) => o.status === filter)),
    [orders, filter],
  )

  if (!company) return null

  function flash(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice((prev) => (prev === message ? null : prev)), 4500)
  }

  async function run(order: DropshipOrder, action: () => Promise<void>, success: string) {
    setBusy(order.id)
    setError(null)
    try {
      await action()
      flash(success)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  async function handleAdvance(order: DropshipOrder, next: DropshipStatus) {
    if (!company) return
    const tracking = trackingDrafts[order.id]?.trim() || order.tracking_code || null
    await run(
      order,
      () => updateDropshipOrder(company.id, order.id, next, tracking),
      `${order.item_name ?? 'Pedido'} → ${STATUS_LABEL[next]}.`,
    )
  }

  async function handleSaveTracking(order: DropshipOrder) {
    if (!company) return
    const tracking = trackingDrafts[order.id]?.trim()
    if (!tracking) {
      setError('Informe o código de rastreio.')
      return
    }
    await run(
      order,
      () => setDropshipTracking(company.id, order.id, tracking, order.carrier),
      `Rastreio ${tracking} vinculado à expedição ${order.shipment_code ?? ''}.`,
    )
  }

  async function handlePaySupplier(order: DropshipOrder) {
    if (!company) return
    if (!window.confirm(`Confirmar pagamento de ${formatCurrency(Number(order.cost_amount))} ao fornecedor ${order.supplier_name ?? ''}?`)) {
      return
    }
    await run(
      order,
      () => paySupplier(company.id, order.id),
      `Custo de ${formatCurrency(Number(order.cost_amount))} liberado do saldo do fornecedor.`,
    )
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Pedidos Dropshipping</h1>
          <p className="muted">
            Ordens pagas na Strype com itens <strong>dropshipping</strong>: o custo do fornecedor
            fica reservado no split triplo e o pedido entra automaticamente na fila de expedição.
          </p>
        </div>
        <div className="page-head-actions">
          <span className="badge badge-amber">{summary.pending} aguardando compra</span>
          <span className="badge badge-blue">{summary.transit} em andamento</span>
          <button className="btn small" onClick={() => void load()} disabled={busy !== null}>
            Atualizar
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dropship-stats">
        <div className="card dropship-stat">
          <span className="stat-label">Aguardando compra no fornecedor</span>
          <strong>{summary.pending}</strong>
          <span className="stat-hint">pedidos pagos para comprar agora</span>
        </div>
        <div className="card dropship-stat">
          <span className="stat-label">Margem consolidada</span>
          <strong className="dropship-profit">{formatCurrency(summary.profit)}</strong>
          <span className="stat-hint">{formatNumber(summary.margin, 1)}% sobre as vendas</span>
        </div>
        <div className="card dropship-stat">
          <span className="stat-label">Custo reservado a pagar</span>
          <strong>{formatCurrency(summary.payable)}</strong>
          <span className="stat-hint">saldo supplier_payable na conta Strype</span>
        </div>
        <div className="card dropship-stat">
          <span className="stat-label">Pedidos ativos</span>
          <strong>{active.length}</strong>
          <span className="stat-hint">{summary.transit} em trânsito / produção</span>
        </div>
      </div>

      <div className="totem-filters">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            className={`chip ${filter === f.key ? 'active' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
            {f.key !== 'all' && (
              <span> · {orders.filter((o) => o.status === f.key).length}</span>
            )}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="card">Carregando pedidos de dropshipping…</div>
      ) : filtered.length === 0 ? (
        <div className="card">
          <p className="muted">
            Nenhum pedido de dropshipping neste filtro. Importe uma oferta no Radar de Ofertas e
            venda pelo Totem/Checkout para ver o fluxo automático.
          </p>
        </div>
      ) : (
        <div className="dropship-grid">
          {filtered.map((order) => {
            const margin =
              Number(order.sale_amount) > 0
                ? (Number(order.profit_amount) / Number(order.sale_amount)) * 100
                : 0
            const isBusy = busy === order.id
            return (
              <article key={order.id} className="card dropship-card">
                <header className="dropship-card-head">
                  <div>
                    <strong>{order.item_name ?? 'Item dropshipping'}</strong>
                    <div className="muted small">
                      {order.supplier_name ?? 'Fornecedor'}
                      {order.supplier_external_id ? ` · ${order.supplier_external_id}` : ''}
                      {order.quantity > 1 ? ` · ${order.quantity} un` : ''}
                    </div>
                  </div>
                  <span className={`badge ${STATUS_BADGE[order.status]}`}>
                    {STATUS_LABEL[order.status]}
                  </span>
                </header>

                <div className="dropship-meta">
                  <span className="badge badge-gray">
                    Pedido pago em {formatDateTime(order.created_at)}
                  </span>
                  {order.shipment_code && (
                    <span className="badge badge-blue">
                      {order.shipment_code} ·{' '}
                      {order.shipment_status
                        ? SHIPMENT_LABEL[order.shipment_status] ?? order.shipment_status
                        : '—'}
                    </span>
                  )}
                  {order.tracking_code && (
                    <span className="badge badge-green">Rastreio {order.tracking_code}</span>
                  )}
                  {order.supplier_paid_at ? (
                    <span className="badge badge-green">Fornecedor pago</span>
                  ) : (
                    <span className="badge badge-amber">Fornecedor a pagar</span>
                  )}
                </div>

                <div className="dropship-money">
                  <div>
                    <span>Venda</span>
                    <strong>{formatCurrency(Number(order.sale_amount))}</strong>
                  </div>
                  <div>
                    <span>Custo travado</span>
                    <strong>{formatCurrency(Number(order.cost_amount))}</strong>
                  </div>
                  <div>
                    <span>Taxa Strype</span>
                    <strong>− {formatCurrency(Number(order.fee_amount))}</strong>
                  </div>
                  <div>
                    <span>Lucro líquido</span>
                    <strong className="dropship-profit">
                      {formatCurrency(Number(order.profit_amount))} · {formatNumber(margin, 1)}%
                    </strong>
                  </div>
                </div>

                <div className="dropship-customer">
                  <strong>{order.customer_name ?? 'Cliente não informado'}</strong>
                  <span className="muted small">
                    {order.customer_cep ? `CEP ${formatCep(order.customer_cep)}` : 'Sem CEP'}
                    {order.customer_address ? ` · ${order.customer_address}` : ''}
                  </span>
                </div>

                {(order.status === 'ordered_at_supplier' ||
                  order.status === 'shipped' ||
                  order.status === 'issue' ||
                  order.status === 'delivered') && (
                  <div className="dropship-tracking">
                    <input
                      className="input"
                      placeholder="Código de rastreio (ex.: BR123456789BR)"
                      value={trackingDrafts[order.id] ?? ''}
                      onChange={(e) =>
                        setTrackingDrafts((prev) => ({ ...prev, [order.id]: e.target.value }))
                      }
                      disabled={!canOperate || isBusy || order.status === 'delivered'}
                    />
                    <button
                      className="btn small ghost"
                      onClick={() => void handleSaveTracking(order)}
                      disabled={!canOperate || isBusy || order.status === 'delivered'}
                    >
                      Vincular rastreio
                    </button>
                  </div>
                )}

                <div className="dropship-actions">
                  {canOperate && order.status === 'pending_purchase' && (
                    <button
                      className="btn small primary"
                      onClick={() => void handleAdvance(order, 'ordered_at_supplier')}
                      disabled={isBusy}
                    >
                      Marcar comprado no fornecedor
                    </button>
                  )}
                  {canOperate && order.status === 'ordered_at_supplier' && (
                    <button
                      className="btn small primary"
                      onClick={() => void handleAdvance(order, 'shipped')}
                      disabled={isBusy}
                    >
                      Despachar (enviado)
                    </button>
                  )}
                  {canOperate && order.status === 'shipped' && (
                    <button
                      className="btn small primary"
                      onClick={() => void handleAdvance(order, 'delivered')}
                      disabled={isBusy}
                    >
                      Marcar entregue
                    </button>
                  )}
                  {canOperate && order.status === 'issue' && (
                    <button
                      className="btn small primary"
                      onClick={() => void handleAdvance(order, 'ordered_at_supplier')}
                      disabled={isBusy}
                    >
                      Reabrir pedido
                    </button>
                  )}
                  {canOperate &&
                    order.status !== 'cancelled' &&
                    order.status !== 'delivered' &&
                    order.status !== 'issue' && (
                      <button
                        className="btn small ghost"
                        onClick={() => void handleAdvance(order, 'issue')}
                        disabled={isBusy}
                      >
                        Registrar problema
                      </button>
                    )}
                  {canPaySupplier && !order.supplier_paid_at && order.status !== 'cancelled' && (
                    <button
                      className="btn small ghost"
                      onClick={() => void handlePaySupplier(order)}
                      disabled={isBusy}
                    >
                      Pagar fornecedor
                    </button>
                  )}
                  {order.offer_url && (
                    <a
                      className="btn small ghost"
                      href={order.offer_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Abrir oferta do fornecedor
                    </a>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
