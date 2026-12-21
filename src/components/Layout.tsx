import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { can, ROLE_LABELS, type Permission } from '../lib/rbac'

const NAV_ITEMS: { to: string; label: string; icon: string; permission?: Permission }[] = [
  { to: '/', label: 'Dashboard', icon: '📊' },
  { to: '/estoque', label: 'Estoque', icon: '📦', permission: 'stock.read' },
  { to: '/requisicoes', label: 'Requisições', icon: '📝', permission: 'requisition.read' },
  { to: '/checklists', label: 'Checklists', icon: '✅', permission: 'checklist.read' },
  { to: '/lanchonete', label: 'Lanchonete', icon: '🍔', permission: 'lanchonete.read' },
  { to: '/caldeira', label: 'Painel Caldeira', icon: '🔥', permission: 'caldeira.read' },
  { to: '/usuarios', label: 'Usuários', icon: '👥', permission: 'users.manage' },
  { to: '/auditoria', label: 'Auditoria', icon: '🔍', permission: 'audit.read' },
]

export function Layout() {
  const { company, role, profile, user, memberships, selectCompany, signOut } = useAuth()
  const navigate = useNavigate()

  const visibleNav = NAV_ITEMS.filter((item) => !item.permission || can(role, item.permission))

  async function handleSignOut() {
    await signOut()
    navigate('/login')
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <div>
            <div className="brand-title">Gestão</div>
            <div className="brand-sub">multi-tenant</div>
          </div>
        </div>

        <nav className="nav">
          {visibleNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="muted small">Perfil</div>
          <div className={`role-badge role-${role ?? 'none'}`}>
            {role ? ROLE_LABELS[role] : '—'}
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="company-box">
            {memberships.length > 1 ? (
              <select
                className="input compact"
                value={company?.id ?? ''}
                onChange={(e) => selectCompany(e.target.value)}
                title="Empresa ativa"
              >
                {memberships.map((m) => (
                  <option key={m.company_id} value={m.company_id}>
                    {m.company?.name ?? m.company_id}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{company?.name ?? 'Sem empresa'}</strong>
            )}
          </div>

          <div className="user-box">
            <span className="muted small">{profile?.full_name || user?.email}</span>
            <button className="btn ghost" onClick={handleSignOut}>
              Sair
            </button>
          </div>
        </header>

        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
