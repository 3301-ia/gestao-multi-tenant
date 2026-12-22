import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatDateTime, formatNumber } from '../lib/format'
import { getSegment } from '../lib/segments'
import { useRealtimeRefresh } from '../lib/realtime'
import type { Requisition, RequisitionStatus } from '../lib/types'
import {
  createRequisition,
  listRequisitions,
  setRequisitionStatus,
} from '../modules/requisicao/service'

const STATUS_LABELS: Record<RequisitionStatus, string> = {
  rascunho: 'Rascunho',
  pendente: 'Pendente',
  aprovada: 'Aprovada',
  recusada: 'Recusada',
  entregue: 'Entregue',
  cancelada: 'Cancelada',
}

const STATUS_CLASS: Record<RequisitionStatus, string> = {
  rascunho: 'badge-gray',
  pendente: 'badge-amber',
  aprovada: 'badge-green',
  recusada: 'badge-red',
  entregue: 'badge-blue',
  cancelada: 'badge-gray',
}

interface Line {
  description: string
  quantity: string
  unit: string
}

export function RequisicaoPage() {
  const { company, role, user } = useAuth()
  const labels = getSegment(company?.segment).labels
  const canCreate = can(role, 'requisition.create')
  const canApprove = can(role, 'requisition.approve')

  const [list, setList] = useState<Requisition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: '1', unit: 'UN' }])

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      setList(await listRequisitions(company.id))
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
    tables: ['requisitions', 'requisition_items'],
    onChange: () => {
      void load()
    },
  })

  function updateLine(index: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)))
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!company || !user) return
    const items = lines
      .filter((l) => l.description.trim() !== '')
      .map((l) => ({
        description: l.description.trim(),
        quantity: Number(l.quantity) || 1,
        unit: l.unit.trim() || 'UN',
      }))
    if (items.length === 0) {
      setError('Adicione pelo menos um item à requisição.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await createRequisition(company.id, user.id, notes.trim() || null, items)
      setNotes('')
      setLines([{ description: '', quantity: '1', unit: 'UN' }])
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleStatus(id: string, status: RequisitionStatus) {
    setError(null)
    try {
      await setRequisitionStatus(id, status, user?.id)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Requisições</h1>
          <p className="muted">{labels.requisitionSubtitle}</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      {canCreate && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2>Nova requisição</h2>
          <form className="form" onSubmit={handleCreate}>
            <label className="field">
              <span>Observações</span>
              <input
                className="input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ex.: reposição da semana"
              />
            </label>

            <div className="lines">
              {lines.map((line, index) => (
                <div className="line-row" key={index}>
                  <input
                    className="input"
                    placeholder={`${labels.item} / descrição`}
                    value={line.description}
                    onChange={(e) => updateLine(index, { description: e.target.value })}
                    required
                  />
                  <input
                    className="input qty"
                    type="number"
                    step="0.001"
                    min="0.001"
                    value={line.quantity}
                    onChange={(e) => updateLine(index, { quantity: e.target.value })}
                    required
                  />
                  <input
                    className="input unit"
                    placeholder="UN"
                    value={line.unit}
                    onChange={(e) => updateLine(index, { unit: e.target.value })}
                  />
                  {lines.length > 1 && (
                    <button
                      type="button"
                      className="btn ghost danger"
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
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
                onClick={() => setLines((prev) => [...prev, { description: '', quantity: '1', unit: 'UN' }])}
              >
                + Adicionar item
              </button>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Enviando…' : 'Enviar requisição'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="card">
        <h2>Requisições</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : list.length === 0 ? (
          <p className="muted">Nenhuma requisição registrada.</p>
        ) : (
          <div className="stack">
            {list.map((req) => (
              <div className="subcard" key={req.id}>
                <div className="subcard-head">
                  <div>
                    <strong>{req.code}</strong>{' '}
                    <span className={`badge ${STATUS_CLASS[req.status]}`}>
                      {STATUS_LABELS[req.status]}
                    </span>
                    <div className="muted small">{formatDateTime(req.created_at)}</div>
                  </div>
                  <div className="actions">
                    {canApprove && req.status === 'pendente' && (
                      <>
                        <button
                          className="btn primary small"
                          onClick={() => handleStatus(req.id, 'aprovada')}
                        >
                          Aprovar
                        </button>
                        <button
                          className="btn ghost danger small"
                          onClick={() => handleStatus(req.id, 'recusada')}
                        >
                          Recusar
                        </button>
                      </>
                    )}
                    {canApprove && req.status === 'aprovada' && (
                      <button
                        className="btn small"
                        onClick={() => handleStatus(req.id, 'entregue')}
                      >
                        Marcar entregue
                      </button>
                    )}
                  </div>
                </div>

                {req.notes && <p className="muted small">{req.notes}</p>}

                <ul className="simple-list">
                  {(req.requisition_items ?? []).map((item) => (
                    <li key={item.id}>
                      {item.description} — <strong>{formatNumber(item.quantity)} {item.unit}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
