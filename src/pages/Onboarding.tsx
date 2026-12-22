import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/format'
import {
  SEGMENTS,
  getSegment,
  moduleLabel,
  modulesForSegment,
  type ModuleKey,
  type SegmentKey,
} from '../lib/segments'

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

export function OnboardingPage() {
  const { company, refresh } = useAuth()
  const navigate = useNavigate()

  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [segment, setSegment] = useState<SegmentKey>('alimentacao')
  const [selectedModules, setSelectedModules] = useState<ModuleKey[]>(
    getSegment('alimentacao').defaultModules,
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const segmentConfig = getSegment(segment)
  const availableModules = modulesForSegment(segment)

  function chooseSegment(next: SegmentKey) {
    setSegment(next)
    setSelectedModules(getSegment(next).defaultModules)
  }

  function toggleModule(key: ModuleKey) {
    setSelectedModules((prev) =>
      prev.includes(key) ? prev.filter((m) => m !== key) : [...prev, key],
    )
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const finalSlug = slug.trim() || slugify(name)
      const { error: err } = await supabase.rpc('create_company', {
        p_name: name.trim(),
        p_slug: finalSlug,
        p_segment: segment,
        p_modules: selectedModules,
      })
      if (err) {
        setError(errorMessage(err))
        return
      }
      await refresh()
      navigate('/')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="center-screen">
      <div className="card auth-card wide">
        <h1>Criar sua empresa</h1>
        <p className="muted">
          Você ainda não está vinculado a nenhuma empresa. Escolha o segmento do seu negócio —
          o sistema adapta os módulos e a nomenclatura para a sua operação.
        </p>

        {company ? (
          <div style={{ marginTop: 16 }}>
            <div className="alert info">Você já está na empresa {company.name}.</div>
            <Link className="btn primary full" to="/">
              Ir para o dashboard
            </Link>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="form" style={{ marginTop: 16 }}>
            <div className="form-two">
              <label className="field">
                <span>Nome da empresa</span>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value)
                    if (!slug) setSlug(slugify(e.target.value))
                  }}
                  required
                  placeholder="Ex.: Studio Bella"
                />
              </label>

              <label className="field">
                <span>Slug (identificador único)</span>
                <input
                  className="input"
                  value={slug}
                  onChange={(e) => setSlug(slugify(e.target.value))}
                  required
                  placeholder="studio-bella"
                />
              </label>
            </div>

            <div className="field">
              <span>Segmento da empresa</span>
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
            </div>

            <div className="field">
              <span>Módulos iniciais</span>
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
              <span className="muted small">
                Você poderá ativar ou desativar módulos depois em Configurações. Módulos
                exclusivos de alimentação aparecem apenas para o segmento Alimentação.
              </span>
            </div>

            {error && <div className="alert error">{error}</div>}

            <button className="btn primary full" disabled={busy}>
              {busy ? 'Criando…' : `Criar empresa de ${segmentConfig.label.split(' / ')[0]}`}
            </button>
          </form>
        )}

        <p className="muted small" style={{ marginTop: 16 }}>
          Para entrar em uma empresa já existente, peça a um administrador para adicionar o
          seu e-mail em <strong>Usuários</strong>.
        </p>
      </div>
    </div>
  )
}
