import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/format'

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
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const finalSlug = slug.trim() || slugify(name)
      const { error: err } = await supabase.rpc('create_company', {
        p_name: name.trim(),
        p_slug: finalSlug,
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
      <div className="card auth-card">
        <h1>Criar sua empresa</h1>
        <p className="muted">
          Você ainda não está vinculado a nenhuma empresa. Crie uma agora — você será o
          administrador dela.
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
                placeholder="Ex.: Caldeira Gourmet"
              />
            </label>

            <label className="field">
              <span>Slug (identificador único)</span>
              <input
                className="input"
                value={slug}
                onChange={(e) => setSlug(slugify(e.target.value))}
                required
                placeholder="caldeira-gourmet"
              />
            </label>

            {error && <div className="alert error">{error}</div>}

            <button className="btn primary full" disabled={busy}>
              {busy ? 'Criando…' : 'Criar empresa'}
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
