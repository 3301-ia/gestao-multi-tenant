import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatNumber } from '../lib/format'
import { getSegment } from '../lib/segments'
import type { MovementType, StockItem } from '../lib/types'
import {
  createStockItem,
  deleteStockItem,
  listStockItems,
  registerMovement,
} from '../modules/estoque/service'

const MOVEMENT_LABELS: Record<MovementType, string> = {
  entrada: 'Entrada',
  saida: 'Saída',
  quebra: 'Quebra',
  ajuste: 'Ajuste (define o saldo)',
}

export function EstoquePage() {
  const { company, role } = useAuth()
  const labels = getSegment(company?.segment).labels
  const canWrite = can(role, 'stock.write')
  const canMove = can(role, 'stock.move')

  const [items, setItems] = useState<StockItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [form, setForm] = useState({
    name: '',
    unit: 'UN',
    category: '',
    min_stock: '0',
    current_stock: '0',
  })
  const [mov, setMov] = useState({
    itemId: '',
    type: 'entrada' as MovementType,
    quantity: '1',
    reason: '',
  })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const data = await listStockItems(company.id)
      setItems(data)
      setMov((prev) => ({
        ...prev,
        itemId: prev.itemId || data[0]?.id || '',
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

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await createStockItem({
        company_id: company.id,
        name: form.name.trim(),
        unit: form.unit.trim() || 'UN',
        category: form.category.trim() || null,
        min_stock: Number(form.min_stock) || 0,
        current_stock: Number(form.current_stock) || 0,
      })
      setForm({ name: '', unit: 'UN', category: '', min_stock: '0', current_stock: '0' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleMovement(e: FormEvent) {
    e.preventDefault()
    if (!mov.itemId) return
    setBusy(true)
    setError(null)
    try {
      await registerMovement(mov.itemId, mov.type, Number(mov.quantity) || 0, mov.reason || undefined)
      setMov((prev) => ({ ...prev, quantity: '1', reason: '' }))
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(item: StockItem) {
    if (!window.confirm(`Excluir "${item.name}"?`)) return
    try {
      await deleteStockItem(item.id)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Estoque</h1>
          <p className="muted">{labels.stockSubtitle}</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      {canMove && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2>Movimentar estoque</h2>
          <form className="form row-form" onSubmit={handleMovement}>
            <label className="field">
              <span>{labels.item}</span>
              <select
                className="input"
                value={mov.itemId}
                onChange={(e) => setMov({ ...mov, itemId: e.target.value })}
                required
              >
                <option value="">Selecione…</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({formatNumber(item.current_stock)} {item.unit})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Tipo</span>
              <select
                className="input"
                value={mov.type}
                onChange={(e) => setMov({ ...mov, type: e.target.value as MovementType })}
              >
                {Object.entries(MOVEMENT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Quantidade</span>
              <input
                className="input"
                type="number"
                step="0.001"
                min="0"
                value={mov.quantity}
                onChange={(e) => setMov({ ...mov, quantity: e.target.value })}
                required
              />
            </label>
            <label className="field" style={{ flex: 2 }}>
              <span>Motivo (opcional)</span>
              <input
                className="input"
                value={mov.reason}
                onChange={(e) => setMov({ ...mov, reason: e.target.value })}
                placeholder={labels.movementReasonPlaceholder}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              Registrar
            </button>
          </form>
        </div>
      )}

      {canWrite && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2>Novo {labels.item.toLowerCase()}</h2>
          <form className="form row-form" onSubmit={handleCreate}>
            <label className="field" style={{ flex: 2 }}>
              <span>Nome</span>
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                placeholder={labels.itemPlaceholder}
              />
            </label>
            <label className="field">
              <span>Unidade</span>
              <input
                className="input"
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                placeholder="UN / KG / L"
              />
            </label>
            <label className="field">
              <span>Categoria</span>
              <input
                className="input"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder={labels.categoryPlaceholder}
              />
            </label>
            <label className="field">
              <span>Mínimo</span>
              <input
                className="input"
                type="number"
                step="0.001"
                min="0"
                value={form.min_stock}
                onChange={(e) => setForm({ ...form, min_stock: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Saldo inicial</span>
              <input
                className="input"
                type="number"
                step="0.001"
                min="0"
                value={form.current_stock}
                onChange={(e) => setForm({ ...form, current_stock: e.target.value })}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              Adicionar
            </button>
          </form>
        </div>
      )}

      <div className="card">
        <h2>{labels.items} cadastrados</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : items.length === 0 ? (
          <p className="muted">Nenhum {labels.item.toLowerCase()} cadastrado ainda.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{labels.item}</th>
                  <th>Categoria</th>
                  <th>Saldo atual</th>
                  <th>Mínimo</th>
                  <th>Situação</th>
                  {canWrite && <th></th>}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const low = Number(item.current_stock) <= Number(item.min_stock)
                  return (
                    <tr key={item.id}>
                      <td>{item.name}</td>
                      <td>{item.category ?? '—'}</td>
                      <td>
                        {formatNumber(item.current_stock)} {item.unit}
                      </td>
                      <td>
                        {formatNumber(item.min_stock)} {item.unit}
                      </td>
                      <td>
                        <span className={`badge ${low ? 'badge-red' : 'badge-green'}`}>
                          {low ? 'Abaixo do mínimo' : 'OK'}
                        </span>
                      </td>
                      {canWrite && (
                        <td>
                          <button className="btn ghost danger" onClick={() => handleDelete(item)}>
                            Excluir
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
