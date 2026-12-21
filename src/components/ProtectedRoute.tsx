import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { can, type Permission } from '../lib/rbac'

export function ConfigWarning() {
  return (
    <div className="center-screen">
      <div className="card" style={{ maxWidth: 560 }}>
        <h2>Supabase não configurado</h2>
        <p>
          Crie um arquivo <code>.env</code> na raiz do projeto (copie de{' '}
          <code>.env.example</code>) com:
        </p>
        <pre className="code-block">
          VITE_SUPABASE_URL=https://seu-projeto.supabase.co{'\n'}
          VITE_SUPABASE_ANON_KEY=sua-chave-anon
        </pre>
        <p>
          Depois rode as migrations em <code>supabase/migrations/</code> no SQL Editor do
          Supabase e reinicie o <code>npm run dev</code>.
        </p>
      </div>
    </div>
  )
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading, configured } = useAuth()
  const location = useLocation()

  if (!configured) return <ConfigWarning />
  if (loading) return <div className="center-screen">Carregando…</div>
  if (!session) return <Navigate to="/login" replace state={{ from: location }} />
  return <>{children}</>
}

export function RequireCompany({ children }: { children: ReactNode }) {
  const { company, loading } = useAuth()
  if (loading) return <div className="center-screen">Carregando…</div>
  if (!company) return <Navigate to="/onboarding" replace />
  return <>{children}</>
}

export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission
  children: ReactNode
}) {
  const { role } = useAuth()
  if (!can(role, permission)) {
    return (
      <div className="card">
        <h2>Acesso restrito</h2>
        <p>Seu perfil não tem permissão para acessar esta área.</p>
      </div>
    )
  }
  return <>{children}</>
}
