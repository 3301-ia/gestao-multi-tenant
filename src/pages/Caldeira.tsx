import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatDateTime, formatNumber } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import type { CaldeiraProduction, ProductionStatus } from '../lib/types'
import {
  createProduction,
  listProduction,
  setProductionStatus,
} from '../modules/caldeira/service'

const STATUS_LABELS: Record<ProductionStatus, string> = {
  pendente: 'Pendente',
  em_producao: 'Em produção',
  pronto: 'Pronto',
  entregue: 'Entregue',
}

const STATUS_CLASS: Record<ProductionStatus, string> = {
  pendente: 'badge-amber',
  em_producao: 'badge-blue',
  pronto: 'badge-green',
  entregue: 'badge-gray',
}

const NEXT_STATUS: Partial<Record<ProductionStatus, ProductionStatus>> = {
  pendente: 'em_producao',
  em_producao: 'pronto',
  pronto: 'entregue',
}

export function CaldeiraPage() {
  const { company, role, user } = useAuth()
  const canOperate = can(role, 'caldeira.operate')

  const [list, setList] = useState<CaldeiraProduction[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [form, setForm] = useState({
    dish: '',
    quantity: '1',
    station: 'Caldeira',
    priority: '0',
  })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      setList(await listProduction(company.id))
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
    tables: ['caldeira_production'],
    onChange: () => {
      void load()
    },
  })

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!company || !user) return
    setBusy(true)
    setError(null)
    try {
      await createProduction(company.id, user.id, {
        dish: form.dish.trim(),
        quantity: Number(form.quantity) || 1,
        station: form.station.trim() || null,
        priority: Number(form.priority) || 0,
      })
      setForm({ dish: '', quantity: '1', station: 'Caldeira', priority: '0' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleStatus(id: string, status: ProductionStatus) {
    setError(null)
    try {
      await setProductionStatus(id, status)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Painel Caldeira</h1>
          <p className="muted">Fila de produção da cozinha em tempo real.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      {canOperate && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2>Adicionar prato à produção</h2>
          <form className="form row-form" onSubmit={handleCreate}>
            <label className="field" style={{ flex: 2 }}>
              <span>Prato</span>
              <input
                className="input"
                value={form.dish}
                onChange={(e) => setForm({ ...form, dish: e.target.value })}
                required
                placeholder="Ex.: Risoto de filé mignon"
              />
            </label>
            <label className="field">
              <span>Qtd.</span>
              <input
                className="input"
                type="number"
                min="1"
                step="1"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Estação</span>
              <input
                className="input"
                value={form.station}
                onChange={(e) => setForm({ ...form, station: e.target.value })}
                placeholder="Caldeira, Parrilla…"
              />
            </label>
            <label className="field">
              <span>Prioridade</span>
              <input
                className="input"
                type="number"
                step="1"
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              {busy ? 'Adicionando…' : 'Adicionar'}
            </button>
          </form>
        </div>
      )}

      <div className="card">
        <h2>Produção</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : list.length === 0 ? (
          <p className="muted">Nenhum prato na fila.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Prato</th>
                  <th>Qtd.</th>
                  <th>Estação</th>
                  <th>Prioridade</th>
                  <th>Status</th>
                  <th>Criado</th>
                  {canOperate && <th></th>}
                </tr>
              </thead>
              <tbody>
                {list.map((item) => {
                  const next = NEXT_STATUS[item.status]
                  return (
                    <tr key={item.id}>
                      <td>{item.dish}</td>
                      <td>{formatNumber(item.quantity)}</td>
                      <td>{item.station ?? '—'}</td>
                      <td>{item.priority}</td>
                      <td>
                        <span className={`badge ${STATUS_CLASS[item.status]}`}>
                          {STATUS_LABELS[item.status]}
                        </span>
                      </td>
                      <td className="muted small">{formatDateTime(item.created_at)}</td>
                      {canOperate && (
                        <td>
                          {next && (
                            <button
                              className="btn primary small"
                              onClick={() => handleStatus(item.id, next)}
                            >
                              {STATUS_LABELS[next]}
                            </button>
                          )}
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
