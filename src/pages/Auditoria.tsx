import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { errorMessage, formatDateTime } from '../lib/format'
import type { AuditLog } from '../lib/types'
import { getSegment } from '../lib/segments'
import { listAuditLogs } from '../modules/auditoria/service'

const ENTITY_LABELS: Record<string, string> = {
  stock_items: 'Estoque',
  requisitions: 'Requisição',
  checklist_runs: 'Checklist',
  lanchonete_orders: 'Lanchonete',
  caldeira_production: 'Painel Caldeira',
  pdv_orders: 'PDV / Serviços',
  company_members: 'Usuários',
  company_modules: 'Configurações',
}

export function AuditoriaPage() {
  const { company } = useAuth()
  const labels = getSegment(company?.segment).labels
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      setLogs(await listAuditLogs(company.id))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Auditoria</h1>
          <p className="muted">Registro automático das alterações feitas na empresa.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card">
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : logs.length === 0 ? (
          <p className="muted">Nenhum registro de auditoria ainda.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Quando</th>
                  <th>Entidade</th>
                  <th>Ação</th>
                  <th>Registro</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="muted small">{formatDateTime(log.created_at)}</td>
                    <td>
                      {log.entity === 'pdv_orders'
                        ? labels.pdvTitle
                        : (ENTITY_LABELS[log.entity] ?? log.entity)}
                    </td>
                    <td>
                      <span className="badge badge-gray">{log.action}</span>
                    </td>
                    <td className="muted small">{log.entity_id?.slice(0, 8) ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
