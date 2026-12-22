import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { ConfigWarning } from '../components/ProtectedRoute'

export function LoginPage() {
  const { session, configured, loading, signIn, signUp } = useAuth()
  const navigate = useNavigate()

  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!configured) return <ConfigWarning />
  if (!loading && session) return <Navigate to="/" replace />

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setInfo(null)
    setBusy(true)
    try {
      if (mode === 'login') {
        const { error: err } = await signIn(email.trim(), password)
        if (err) setError(err)
        else navigate('/')
      } else {
        const { error: err, needsConfirmation } = await signUp(
          email.trim(),
          password,
          fullName.trim(),
        )
        if (err) setError(err)
        else if (needsConfirmation)
          setInfo('Conta criada! Confirme seu e-mail pelo link enviado e depois faça login.')
        else navigate('/onboarding')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="center-screen">
      <div className="card auth-card">
        <div className="auth-brand">
          <span className="brand-mark">◆</span>
          <h1>Gestão Multi-Segmento</h1>
          <p className="muted">Multiempresa · multi-segmento</p>
        </div>

        <div className="tabs">
          <button
            type="button"
            className={`tab${mode === 'login' ? ' active' : ''}`}
            onClick={() => setMode('login')}
          >
            Entrar
          </button>
          <button
            type="button"
            className={`tab${mode === 'signup' ? ' active' : ''}`}
            onClick={() => setMode('signup')}
          >
            Criar conta
          </button>
        </div>

        <form onSubmit={handleSubmit} className="form">
          {mode === 'signup' && (
            <label className="field">
              <span>Nome completo</span>
              <input
                className="input"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                placeholder="Seu nome"
              />
            </label>
          )}

          <label className="field">
            <span>E-mail</span>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="voce@empresa.com"
              autoComplete="email"
            />
          </label>

          <label className="field">
            <span>Senha</span>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              placeholder="••••••••"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />
          </label>

          {error && <div className="alert error">{error}</div>}
          {info && <div className="alert info">{info}</div>}

          <button className="btn primary full" disabled={busy}>
            {busy ? 'Aguarde…' : mode === 'login' ? 'Entrar' : 'Criar conta'}
          </button>
        </form>

        <p className="muted small" style={{ marginTop: 16 }}>
          Autenticação real via Supabase Auth. O acesso aos dados é isolado por empresa via
          RLS.
        </p>
      </div>
    </div>
  )
}
