import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import type { LanchoneteOrder, LanchoneteProduct, OrderStatus } from '../lib/types'
import {
  createOrder,
  createProduct,
  listOrders,
  listProducts,
  setOrderStatus,
} from '../modules/lanchonete/service'

const ORDER_LABELS: Record<OrderStatus, string> = {
  aberto: 'Aberto',
  em_preparo: 'Em preparo',
  pronto: 'Pronto',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
}

const ORDER_CLASS: Record<OrderStatus, string> = {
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

export function LanchonetePage() {
  const { company, role, user } = useAuth()
  const canManage = can(role, 'lanchonete.manage')
  const canSell = can(role, 'lanchonete.sell')

  const [products, setProducts] = useState<LanchoneteProduct[]>([])
  const [orders, setOrders] = useState<LanchoneteOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [prodForm, setProdForm] = useState({ name: '', category: '', price: '0' })
  const [orderForm, setOrderForm] = useState({ customer: '', productId: '', quantity: '1' })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [p, o] = await Promise.all([listProducts(company.id), listOrders(company.id)])
      setProducts(p)
      setOrders(o)
      setOrderForm((prev) => ({ ...prev, productId: prev.productId || p[0]?.id || '' }))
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
    tables: ['lanchonete_orders', 'lanchonete_order_items'],
    onChange: () => {
      void load()
    },
  })

  async function handleCreateProduct(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await createProduct({
        company_id: company.id,
        name: prodForm.name.trim(),
        category: prodForm.category.trim() || null,
        price: Number(prodForm.price) || 0,
      })
      setProdForm({ name: '', category: '', price: '0' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateOrder(e: FormEvent) {
    e.preventDefault()
    if (!company || !user) return
    const product = products.find((p) => p.id === orderForm.productId)
    if (!product) {
      setError('Selecione um produto.')
      return
    }
    const qty = Number(orderForm.quantity) || 1
    setBusy(true)
    setError(null)
    try {
      await createOrder(company.id, user.id, orderForm.customer.trim() || null, product, qty)
      setOrderForm({ customer: '', productId: product.id, quantity: '1' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleStatus(orderId: string, status: OrderStatus) {
    setError(null)
    try {
      await setOrderStatus(orderId, status)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Lanchonete</h1>
          <p className="muted">Cardápio e pedidos do balcão.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="grid-2">
        {canSell && (
          <div className="card">
            <h2>Novo pedido</h2>
            <form className="form" onSubmit={handleCreateOrder}>
              <label className="field">
                <span>Cliente (opcional)</span>
                <input
                  className="input"
                  value={orderForm.customer}
                  onChange={(e) => setOrderForm({ ...orderForm, customer: e.target.value })}
                  placeholder="Nome ou mesa"
                />
              </label>
              <label className="field">
                <span>Produto</span>
                <select
                  className="input"
                  value={orderForm.productId}
                  onChange={(e) => setOrderForm({ ...orderForm, productId: e.target.value })}
                  required
                >
                  <option value="">Selecione…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatCurrency(p.price)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Quantidade</span>
                <input
                  className="input"
                  type="number"
                  min="1"
                  step="1"
                  value={orderForm.quantity}
                  onChange={(e) => setOrderForm({ ...orderForm, quantity: e.target.value })}
                  required
                />
              </label>
              <button className="btn primary" disabled={busy || products.length === 0}>
                {busy ? 'Registrando…' : 'Registrar pedido'}
              </button>
            </form>
          </div>
        )}

        {canManage && (
          <div className="card">
            <h2>Novo produto</h2>
            <form className="form" onSubmit={handleCreateProduct}>
              <label className="field">
                <span>Nome</span>
                <input
                  className="input"
                  value={prodForm.name}
                  onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
                  required
                  placeholder="Ex.: X-Burger artesanal"
                />
              </label>
              <label className="field">
                <span>Categoria</span>
                <input
                  className="input"
                  value={prodForm.category}
                  onChange={(e) => setProdForm({ ...prodForm, category: e.target.value })}
                  placeholder="Lanches, Bebidas…"
                />
              </label>
              <label className="field">
                <span>Preço (R$)</span>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0"
                  value={prodForm.price}
                  onChange={(e) => setProdForm({ ...prodForm, price: e.target.value })}
                  required
                />
              </label>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Salvando…' : 'Adicionar produto'}
              </button>
            </form>
          </div>
        )}
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2>Pedidos</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : orders.length === 0 ? (
          <p className="muted">Nenhum pedido ainda.</p>
        ) : (
          <div className="stack">
            {orders.map((order) => {
              const next = NEXT_STATUS[order.status]
              return (
                <div className="subcard" key={order.id}>
                  <div className="subcard-head">
                    <div>
                      <strong>{order.code}</strong>{' '}
                      <span className={`badge ${ORDER_CLASS[order.status]}`}>
                        {ORDER_LABELS[order.status]}
                      </span>
                      <div className="muted small">
                        {order.customer_name ? `${order.customer_name} · ` : ''}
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
                            {ORDER_LABELS[next]}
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
                    {(order.lanchonete_order_items ?? []).map((item) => (
                      <li key={item.id}>
                        {formatNumber(item.quantity)}× {item.product_name} —{' '}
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
