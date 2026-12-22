import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatDateTime } from '../lib/format'
import { getSegment } from '../lib/segments'
import { useRealtimeRefresh } from '../lib/realtime'
import type { ChecklistRun, ChecklistTemplate } from '../lib/types'
import {
  createTemplate,
  finishRun,
  listRuns,
  listTemplates,
  startRun,
  toggleRunItem,
} from '../modules/checklist/service'

export function ChecklistPage() {
  const { company, role, user } = useAuth()
  const labels = getSegment(company?.segment).labels
  const defaultModule = labels.checklistModules[0]?.value ?? 'geral'
  const canManage = can(role, 'checklist.manage')
  const canExecute = can(role, 'checklist.execute')

  const [templates, setTemplates] = useState<ChecklistTemplate[]>([])
  const [runs, setRuns] = useState<ChecklistRun[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [tpl, setTpl] = useState({ name: '', module: '', itemsText: '' })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [t, r] = await Promise.all([listTemplates(company.id), listRuns(company.id)])
      setTemplates(t)
      setRuns(r)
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
    tables: ['checklist_templates', 'checklist_runs', 'checklist_run_items'],
    onChange: () => {
      void load()
    },
  })

  async function handleCreateTemplate(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    const labels = tpl.itemsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    if (labels.length === 0) {
      setError('Informe pelo menos um item (uma linha por item).')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await createTemplate(company.id, tpl.name.trim(), tpl.module.trim() || defaultModule, labels)
      setTpl({ name: '', module: '', itemsText: '' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleStart(template: ChecklistTemplate) {
    if (!company || !user) return
    setError(null)
    try {
      await startRun(company.id, user.id, template)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  async function handleToggle(itemId: string, checked: boolean) {
    setError(null)
    try {
      await toggleRunItem(itemId, checked)
      setRuns((prev) =>
        prev.map((run) => ({
          ...run,
          checklist_run_items: (run.checklist_run_items ?? []).map((item) =>
            item.id === itemId ? { ...item, checked } : item,
          ),
        })),
      )
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  async function handleFinish(runId: string) {
    setError(null)
    try {
      await finishRun(runId)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Checklists</h1>
          <p className="muted">{labels.checklistSubtitle}</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      {canManage && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h2>Novo modelo de checklist</h2>
          <form className="form" onSubmit={handleCreateTemplate}>
            <div className="row-form">
              <label className="field" style={{ flex: 2 }}>
                <span>Nome</span>
                <input
                  className="input"
                  value={tpl.name}
                  onChange={(e) => setTpl({ ...tpl, name: e.target.value })}
                  required
                  placeholder={labels.checklistPlaceholder}
                />
              </label>
              <label className="field">
                <span>Módulo</span>
                <select
                  className="input"
                  value={tpl.module || defaultModule}
                  onChange={(e) => setTpl({ ...tpl, module: e.target.value })}
                >
                  {labels.checklistModules.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              <span>Itens (um por linha)</span>
              <textarea
                className="input"
                rows={4}
                value={tpl.itemsText}
                onChange={(e) => setTpl({ ...tpl, itemsText: e.target.value })}
                placeholder={labels.checklistItemsPlaceholder}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              {busy ? 'Salvando…' : 'Criar modelo'}
            </button>
          </form>
        </div>
      )}

      <div className="card" style={{ marginBottom: 20 }}>
        <h2>Modelos</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : templates.length === 0 ? (
          <p className="muted">Nenhum modelo cadastrado.</p>
        ) : (
          <div className="stack">
            {templates.map((template) => (
              <div className="subcard" key={template.id}>
                <div className="subcard-head">
                  <div>
                    <strong>{template.name}</strong>{' '}
                    <span className="badge badge-gray">
                      {labels.checklistModules.find((o) => o.value === template.module)?.label ??
                        template.module}
                    </span>
                    <div className="muted small">
                      {Array.isArray(template.items) ? template.items.length : 0} itens
                    </div>
                  </div>
                  {canExecute && (
                    <button className="btn primary small" onClick={() => handleStart(template)}>
                      Iniciar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h2>Execuções</h2>
        {runs.length === 0 ? (
          <p className="muted">Nenhuma execução ainda.</p>
        ) : (
          <div className="stack">
            {runs.map((run) => {
              const items = run.checklist_run_items ?? []
              const done = items.filter((i) => i.checked).length
              return (
                <div className="subcard" key={run.id}>
                  <div className="subcard-head">
                    <div>
                      <strong>{run.title}</strong>{' '}
                      <span
                        className={`badge ${
                          run.status === 'concluido' ? 'badge-green' : 'badge-amber'
                        }`}
                      >
                        {run.status === 'concluido' ? 'Concluído' : 'Em andamento'}
                      </span>
                      <div className="muted small">
                        {formatDateTime(run.started_at)} · {done}/{items.length} marcados
                      </div>
                    </div>
                    {canExecute && run.status !== 'concluido' && (
                      <button className="btn small" onClick={() => handleFinish(run.id)}>
                        Concluir
                      </button>
                    )}
                  </div>

                  <ul className="check-list">
                    {items.map((item) => (
                      <li key={item.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={item.checked}
                            disabled={!canExecute || run.status === 'concluido'}
                            onChange={(e) => handleToggle(item.id, e.target.checked)}
                          />
                          <span className={item.checked ? 'done' : ''}>{item.label}</span>
                        </label>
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
