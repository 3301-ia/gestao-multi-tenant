import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { errorMessage } from '../lib/format'
import {
  SEGMENTS,
  getSegment,
  moduleLabel,
  modulesForSegment,
  type ModuleKey,
  type SegmentKey,
} from '../lib/segments'
import { updateCompanySettings } from '../modules/configuracoes/service'

export function ConfiguracoesPage() {
  const { company, modules, refresh } = useAuth()

  const [name, setName] = useState(company?.name ?? '')
  const [segment, setSegment] = useState<SegmentKey>(company?.segment ?? 'alimentacao')
  const [selectedModules, setSelectedModules] = useState<ModuleKey[]>(modules)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!company) return
    setName(company.name)
    setSegment(company.segment ?? 'alimentacao')
    setSelectedModules(modules)
    setSuccess(null)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id])

  const modulesKey = modules.join('|')
  useEffect(() => {
    setSelectedModules(modules)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modulesKey])

  if (!company) return null

  const availableModules = modulesForSegment(segment)

  function chooseSegment(next: SegmentKey) {
    setSegment(next)
    setSelectedModules(getSegment(next).defaultModules)
    setSuccess(null)
  }

  function toggleModule(key: ModuleKey) {
    setSelectedModules((prev) =>
      prev.includes(key) ? prev.filter((m) => m !== key) : [...prev, key],
    )
    setSuccess(null)
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const allowed = availableModules.map((m) => m.key)
      const filtered = selectedModules.filter((m) => allowed.includes(m))
      await updateCompanySettings({
        companyId: company.id,
        name: name.trim(),
        segment,
        modules: filtered,
      })
      await refresh()
      setSuccess('Configurações salvas. O menu e os módulos já foram atualizados.')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Configurações</h1>
          <p className="muted">Segmento, nomenclatura e módulos ativos da empresa.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {success && <div className="alert success">{success}</div>}

      <form className="form" onSubmit={handleSave}>
        <div className="card">
          <h2>Dados da empresa</h2>
          <div className="form" style={{ gap: 16 }}>
            <label className="field">
              <span>Nome da empresa</span>
              <input
                className="input"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setSuccess(null)
                }}
                required
              />
            </label>

            <div className="field">
              <span>Segmento</span>
              <div className="segment-grid">
                {SEGMENTS.map((seg) => (
                  <button
                    type="button"
                    key={seg.key}
                    className={`segment-option${segment === seg.key ? ' active' : ''}`}
                    onClick={() => chooseSegment(seg.key)}
                    aria-pressed={segment === seg.key}
                  >
                    <span className="segment-option-title">{seg.label}</span>
                    <span className="segment-option-desc">{seg.description}</span>
                  </button>
                ))}
              </div>
              <span className="muted small">
                O segmento define a nomenclatura das telas e quais módulos ficam disponíveis.
                Ao trocar de segmento, os módulos voltam para a seleção padrão.
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <h2>Módulos ativos</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>
            Escolha o que aparece no menu da empresa. Módulos desativados continuam com os
            dados salvos e podem ser reativados a qualquer momento.
          </p>
          <div className="module-picker">
            {availableModules.map((mod) => (
              <label className="module-toggle" key={mod.key}>
                <input
                  type="checkbox"
                  checked={selectedModules.includes(mod.key)}
                  onChange={() => toggleModule(mod.key)}
                />
                <span className="module-toggle-text">
                  <strong>{moduleLabel(mod.key, segment)}</strong>
                  <span className="muted small">{mod.description}</span>
                </span>
              </label>
            ))}
          </div>
          {segment !== 'alimentacao' && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Lanchonete e Painel Caldeira são módulos exclusivos do segmento Alimentação e
              por isso não aparecem aqui.
            </p>
          )}
        </div>

        <div className="actions">
          <button className="btn primary" disabled={busy}>
            {busy ? 'Salvando…' : 'Salvar configurações'}
          </button>
        </div>
      </form>
    </div>
  )
}
