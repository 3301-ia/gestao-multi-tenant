import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { getSegment } from '../lib/segments'
import { useRealtimeRefresh } from '../lib/realtime'
import type { OrderStatus, PdvItem, PdvOrder } from '../lib/types'
import {
  createPdvItem,
  createPdvOrder,
  deletePdvItem,
  listPdvItems,
  listPdvOrders,
  setPdvOrderStatus,
} from '../modules/pdv/service'

const STATUS_LABELS: Record<OrderStatus, string> = {
  aberto: 'Aberto',
  em_preparo: 'Em andamento',
  pronto: 'Pronto',
  entregue: 'Concluído',
  cancelado: 'Cancelado',
}

const STATUS_CLASS: Record<OrderStatus, string> = {
  aberto: 'badge-amber',
  em_preparo: 'badge-blue',
  pronto: 'badge-green',
  entregue: 'badge-gray',
  cancelado: 'badge-red',
}

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  aberto: 'em_preparo',
  em_preparo: 'pronto',
  pronto: 'entregue',
}

const NEXT_LABEL: Partial<Record<OrderStatus, string>> = {
  em_preparo: 'Iniciar',
  pronto: 'Marcar pronto',
  entregue: 'Concluir',
}

interface Line {
  itemId: string
  quantity: string
}

export function PdvPage() {
  const { company, role, user } = useAuth()
  const labels = getSegment(company?.segment).labels
  const canManage = can(role, 'pdv.manage')
  const canSell = can(role, 'pdv.sell')

  const [catalog, setCatalog] = useState<PdvItem[]>([])
  const [orders, setOrders] = useState<PdvOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [itemForm, setItemForm] = useState({ name: '', category: '', price: '0' })
  const [orderForm, setOrderForm] = useState({
    customer: '',
    professional: '',
    lines: [{ itemId: '', quantity: '1' }] as Line[],
  })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [items, list] = await Promise.all([
        listPdvItems(company.id),
        listPdvOrders(company.id),
      ])
      setCatalog(items)
      setOrders(list)
      setOrderForm((prev) => ({
        ...prev,
        lines: prev.lines.map((line, i) =>
          i === 0 && !line.itemId ? { ...line, itemId: items[0]?.id ?? '' } : line,
        ),
      }))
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
    tables: ['pdv_items', 'pdv_orders', 'pdv_order_items'],
    onChange: () => {
      void load()
    },
  })

  async function handleCreateItem(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await createPdvItem({
        company_id: company.id,
        name: itemForm.name.trim(),
        category: itemForm.category.trim() || null,
        price: Number(itemForm.price) || 0,
      })
      setItemForm({ name: '', category: '', price: '0' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteItem(item: PdvItem) {
    if (!window.confirm(`Excluir "${item.name}" do catálogo?`)) return
    setError(null)
    try {
      await deletePdvItem(item.id)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  function updateLine(index: number, patch: Partial<Line>) {
    setOrderForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    }))
  }

  async function handleCreateOrder(e: FormEvent) {
    e.preventDefault()
    if (!company || !user) return
    const selected = orderForm.lines
      .filter((line) => line.itemId)
      .map((line) => {
        const item = catalog.find((c) => c.id === line.itemId)
        return item ? { item, quantity: Number(line.quantity) || 1 } : null
      })
      .filter((line): line is { item: PdvItem; quantity: number } => line !== null)

    if (selected.length === 0) {
      setError('Selecione pelo menos um item do catálogo.')
      return
    }

    setBusy(true)
    setError(null)
    try {
      await createPdvOrder(company.id, user.id, {
        customerName: orderForm.customer.trim() || null,
        professional: orderForm.professional.trim() || null,
        items: selected,
      })
      setOrderForm({
        customer: '',
        professional: '',
        lines: [{ itemId: catalog[0]?.id ?? '', quantity: '1' }],
      })
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleStatus(orderId: string, status: OrderStatus) {
    setError(null)
    try {
      await setPdvOrderStatus(orderId, status)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>{labels.pdvTitle}</h1>
          <p className="muted">{labels.pdvSubtitle}</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="grid-2">
        {canSell && (
          <div className="card">
            <h2>{labels.pdvOrderTitle}</h2>
            <form className="form" onSubmit={handleCreateOrder}>
              <div className="form-two">
                <label className="field">
                  <span>{labels.pdvCustomerLabel}</span>
                  <input
                    className="input"
                    value={orderForm.customer}
                    onChange={(e) => setOrderForm({ ...orderForm, customer: e.target.value })}
                    placeholder={labels.pdvCustomerPlaceholder}
                  />
                </label>
                <label className="field">
                  <span>{labels.pdvProfessionalLabel}</span>
                  <input
                    className="input"
                    value={orderForm.professional}
                    onChange={(e) => setOrderForm({ ...orderForm, professional: e.target.value })}
                    placeholder={labels.pdvProfessionalPlaceholder}
                  />
                </label>
              </div>

              <div className="lines">
                {orderForm.lines.map((line, index) => (
                  <div className="line-row" key={index}>
                    <select
                      className="input"
                      value={line.itemId}
                      onChange={(e) => updateLine(index, { itemId: e.target.value })}
                      required
                    >
                      <option value="">Selecione…</option>
                      {catalog.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} — {formatCurrency(item.price)}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input qty"
                      type="number"
                      min="1"
                      step="1"
                      value={line.quantity}
                      onChange={(e) => updateLine(index, { quantity: e.target.value })}
                      required
                    />
                    {orderForm.lines.length > 1 && (
                      <button
                        type="button"
                        className="btn ghost danger"
                        onClick={() =>
                          setOrderForm((prev) => ({
                            ...prev,
                            lines: prev.lines.filter((_, i) => i !== index),
                          }))
                        }
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setOrderForm((prev) => ({
                      ...prev,
                      lines: [...prev.lines, { itemId: catalog[0]?.id ?? '', quantity: '1' }],
                    }))
                  }
                >
                  + Adicionar item
                </button>
                <button className="btn primary" disabled={busy || catalog.length === 0}>
                  {busy ? 'Registrando…' : labels.pdvOrderButton}
                </button>
              </div>
            </form>
          </div>
        )}

        {canManage && (
          <div className="card">
            <h2>{labels.pdvCatalogTitle}</h2>
            <form className="form" onSubmit={handleCreateItem}>
              <label className="field">
                <span>{labels.pdvItemLabel}</span>
                <input
                  className="input"
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  required
                  placeholder={labels.pdvItemPlaceholder}
                />
              </label>
              <div className="form-two">
                <label className="field">
                  <span>Categoria</span>
                  <input
                    className="input"
                    value={itemForm.category}
                    onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                    placeholder={labels.pdvCategoryPlaceholder}
                  />
                </label>
                <label className="field">
                  <span>Preço (R$)</span>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={itemForm.price}
                    onChange={(e) => setItemForm({ ...itemForm, price: e.target.value })}
                    required
                  />
                </label>
              </div>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Salvando…' : 'Adicionar ao catálogo'}
              </button>
            </form>

            {catalog.length > 0 && (
              <ul className="catalog-list">
                {catalog.map((item) => (
                  <li key={item.id}>
                    <span>
                      <strong>{item.name}</strong>
                      {item.category ? <span className="muted small"> · {item.category}</span> : null}
                    </span>
                    <span className="catalog-item-right">
                      <span>{formatCurrency(item.price)}</span>
                      <button
                        type="button"
                        className="btn ghost danger small"
                        onClick={() => handleDeleteItem(item)}
                      >
                        Excluir
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2>{labels.pdvOrdersTitle}</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : orders.length === 0 ? (
          <p className="muted">{labels.pdvEmptyOrders}</p>
        ) : (
          <div className="stack">
            {orders.map((order) => {
              const next = NEXT_STATUS[order.status]
              return (
                <div className="subcard" key={order.id}>
                  <div className="subcard-head">
                    <div>
                      <strong>{order.code}</strong>{' '}
                      <span className={`badge ${STATUS_CLASS[order.status]}`}>
                        {STATUS_LABELS[order.status]}
                      </span>
                      <div className="muted small">
                        {order.customer_name ? `${order.customer_name} · ` : ''}
                        {order.professional ? `${order.professional} · ` : ''}
                        {formatDateTime(order.created_at)} · {formatCurrency(order.total)}
                      </div>
                    </div>
                    {canSell && order.status !== 'entregue' && order.status !== 'cancelado' && (
                      <div className="actions">
                        {next && (
                          <button
                            className="btn primary small"
                            onClick={() => handleStatus(order.id, next)}
                          >
                            {NEXT_LABEL[next] ?? STATUS_LABELS[next]}
                          </button>
                        )}
                        <button
                          className="btn ghost danger small"
                          onClick={() => handleStatus(order.id, 'cancelado')}
                        >
                          Cancelar
                        </button>
                      </div>
                    )}
                  </div>
                  <ul className="simple-list">
                    {(order.pdv_order_items ?? []).map((item) => (
                      <li key={item.id}>
                        {formatNumber(item.quantity)}× {item.item_name} —{' '}
                        {formatCurrency(Number(item.unit_price) * Number(item.quantity))}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
