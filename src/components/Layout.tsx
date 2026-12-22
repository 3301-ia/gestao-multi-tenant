import { useEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { can, ROLE_LABELS, type Permission } from '../lib/rbac'
import { getSegment, moduleLabel, type ModuleKey } from '../lib/segments'
import { useRealtimeConnected } from '../lib/realtime'
import { trackNavigation } from '../lib/telemetry'

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

const ICONS = {
  salon: (
    <Icon>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M8 7.5 20 18M8 16.5 20 6" />
    </Icon>
  ),
  dashboard: (
    <Icon>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </Icon>
  ),
  stock: (
    <Icon>
      <path d="M21 8.5 12 3 3 8.5v7L12 21l9-5.5v-7Z" />
      <path d="M3 8.5 12 14l9-5.5" />
      <path d="M12 14v7" />
    </Icon>
  ),
  requisition: (
    <Icon>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" />
      <path d="M14 3v6h6" />
      <path d="M8 13h8M8 17h5" />
    </Icon>
  ),
  checklist: (
    <Icon>
      <rect x="3" y="4" width="18" height="17" rx="2.5" />
      <path d="m8 12 2.5 2.5L16 9" />
    </Icon>
  ),
  lanchonete: (
    <Icon>
      <path d="M4 10h16a8 8 0 0 0-16 0Z" />
      <path d="M3 14h18" />
      <path d="M5 17h14a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3Z" />
    </Icon>
  ),
  caldeira: (
    <Icon>
      <path d="M12 3c.6 3.2-2.5 4.4-2.5 7.5A2.5 2.5 0 0 0 12 13a2.5 2.5 0 0 0 2.5-2.5C14.5 7.4 11.4 6.2 12 3Z" />
      <path d="M8.5 13.5C7 15 6 16.6 6 18a6 6 0 0 0 12 0c0-1.4-1-3-2.5-4.5" />
    </Icon>
  ),
  pdv: (
    <Icon>
      <path d="M5 7h14l-1.2 12.2a1 1 0 0 1-1 .8H7.2a1 1 0 0 1-1-.8L5 7Z" />
      <path d="M9 7a3 3 0 0 1 6 0" />
    </Icon>
  ),
  settings: (
    <Icon>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </Icon>
  ),
  intelligence: (
    <Icon>
      <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z" />
      <path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z" />
    </Icon>
  ),
  observability: (
    <Icon>
      <path d="M3 12h4l2.5-7 4 14 2.5-7h5" />
    </Icon>
  ),
  users: (
    <Icon>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M16 5.2a3.2 3.2 0 0 1 0 6.1" />
      <path d="M17.5 14.4A6.5 6.5 0 0 1 21.5 20" />
    </Icon>
  ),
  audit: (
    <Icon>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 5 5" />
    </Icon>
  ),
  totem: (
    <Icon>
      <rect x="6" y="2.5" width="12" height="19" rx="2" />
      <path d="M9 6h6" />
      <circle cx="12" cy="17.5" r="1.4" />
    </Icon>
  ),
  strype: (
    <Icon>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 9.5h19" />
      <path d="M6.5 14.5h4" />
    </Icon>
  ),
  logistics: (
    <Icon>
      <path d="M3 6.5h11v10H3z" />
      <path d="M14 9.5h3.6l2.9 3.2v3.8H14" />
      <circle cx="7" cy="18" r="1.8" />
      <circle cx="17" cy="18" r="1.8" />
    </Icon>
  ),
  sourcing: (
    <Icon>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 5 5" />
      <path d="M8.5 11h5M11 8.5v5" />
    </Icon>
  ),
  dropship: (
    <Icon>
      <path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z" />
      <path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" />
    </Icon>
  ),
}

const NAV_ITEMS: {
  to: string
  label: string
  icon: ReactNode
  permission?: Permission
  module?: ModuleKey
  segmentLabel?: boolean
}[] = [
  { to: '/', label: 'Dashboard', icon: ICONS.dashboard },
  { to: '/estoque', label: 'Estoque', icon: ICONS.stock, permission: 'stock.read', module: 'estoque' },
  { to: '/requisicoes', label: 'Requisições', icon: ICONS.requisition, permission: 'requisition.read', module: 'requisicoes' },
  { to: '/checklists', label: 'Checklists', icon: ICONS.checklist, permission: 'checklist.read', module: 'checklists' },
  { to: '/inteligencia', label: 'Inteligência', icon: ICONS.intelligence, permission: 'stock.read', module: 'estoque' },
  { to: '/strype', label: 'Strype', icon: ICONS.strype, permission: 'finance.read' },
  { to: '/logistica', label: 'Expedição', icon: ICONS.logistics, permission: 'logistics.read' },
  { to: '/salao', label: 'Salão & Barbearia', icon: ICONS.salon },
  { to: '/totem-fila', label: 'Fila do Totem', icon: ICONS.totem, permission: 'pdv.read' },
  { to: '/sourcing', label: 'Radar de Ofertas', icon: ICONS.sourcing, permission: 'sourcing.read' },
  { to: '/dropshipping', label: 'Dropshipping', icon: ICONS.dropship, permission: 'dropship.read' },
  { to: '/pdv', label: 'PDV', icon: ICONS.pdv, permission: 'pdv.read', module: 'pdv_servicos', segmentLabel: true },
  { to: '/lanchonete', label: 'Lanchonete', icon: ICONS.lanchonete, permission: 'lanchonete.read', module: 'lanchonete' },
  { to: '/caldeira', label: 'Painel Caldeira', icon: ICONS.caldeira, permission: 'caldeira.read', module: 'caldeira' },
  { to: '/usuarios', label: 'Usuários', icon: ICONS.users, permission: 'users.manage' },
  { to: '/auditoria', label: 'Auditoria', icon: ICONS.audit, permission: 'audit.read' },
  { to: '/observabilidade', label: 'Observabilidade', icon: ICONS.observability, permission: 'observability.read' },
  { to: '/configuracoes', label: 'Configurações', icon: ICONS.settings, permission: 'company.manage' },
]

function initials(value: string) {
  const parts = value.trim().split(/[\s@._-]+/).filter(Boolean)
  const first = parts[0]?.[0] ?? '?'
  const second = parts.length > 1 ? parts[1]?.[0] : parts[0]?.[1]
  return `${first}${second ?? ''}`.toUpperCase()
}

export function Layout() {
  const { company, role, profile, user, memberships, selectCompany, signOut, hasModule } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const realtimeConnected = useRealtimeConnected()
  const segment = getSegment(company?.segment)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    setMenuOpen(false)
  }, [location.pathname])

  useEffect(() => {
    document.body.classList.toggle('menu-open', menuOpen)
    if (!menuOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.classList.remove('menu-open')
    }
  }, [menuOpen])

  const navStartRef = useRef(typeof performance !== 'undefined' ? performance.now() : 0)
  useEffect(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const duration = now - navStartRef.current
    navStartRef.current = now
    trackNavigation(location.pathname, duration)
  }, [location.pathname])

  const visibleNav = NAV_ITEMS.filter(
    (item) =>
      (!item.permission || can(role, item.permission)) &&
      (!item.module || hasModule(item.module)),
  )

  async function handleSignOut() {
    await signOut()
    navigate('/login')
  }

  return (
    <div className="app-shell">
      <aside id="menu-lateral" className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="brand">
          <span className={`brand-mark${company?.logo_url ? ' has-logo' : ''}`}>
            {company?.logo_url ? (
              <img
                src={company.logo_url}
                alt={`Logotipo de ${company.name}`}
                className="brand-logo"
              />
            ) : (
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
                <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
                <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
                <path d="M17.25 13.5v7.5M13.5 17.25H21" />
              </svg>
            )}
          </span>
          <div>
            <div className="brand-title">Gestão</div>
            <div className="brand-sub">multi-segmento</div>
          </div>
          <button
            type="button"
            className="sidebar-close"
            aria-label="Fechar menu"
            onClick={() => setMenuOpen(false)}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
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
              <span className="nav-label">
                {item.segmentLabel && item.module
                  ? moduleLabel(item.module, company?.segment)
                  : item.label}
              </span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-segment">{segment.label}</div>
          <div className="muted small">Perfil</div>
          <div className={`role-badge role-${role ?? 'none'}`}>
            {role ? ROLE_LABELS[role] : '—'}
          </div>
        </div>
      </aside>
      <div
        className={`sidebar-backdrop${menuOpen ? ' open' : ''}`}
        onClick={() => setMenuOpen(false)}
        aria-hidden="true"
      />

      <div className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="menu-toggle"
            aria-label="Abrir menu"
            aria-controls="menu-lateral"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          <div className="company-box">
            {memberships.length > 1 ? (
              <select
                className="input compact"
                value={company?.id ?? ''}
                onChange={(e) => selectCompany(e.target.value)}
                title={`Empresa ativa: ${company?.name ?? ''}`}
                aria-label="Empresa ativa"
              >
                {memberships.map((m) => (
                  <option key={m.company_id} value={m.company_id}>
                    {m.company?.name ?? m.company_id}
                  </option>
                ))}
              </select>
            ) : (
              <div className="company-name-box">
                <strong>{company?.name ?? 'Sem empresa'}</strong>
                <span className="muted small">{segment.label}</span>
              </div>
            )}
          </div>

          <div className="user-box">
            <span
              className={`live-pill${realtimeConnected ? ' on' : ''}`}
              title={
                realtimeConnected
                  ? 'Sincronização em tempo real ativa'
                  : 'Conectando ao canal de tempo real…'
              }
            >
              <span className="live-dot" />
              <span className="live-text">
                {realtimeConnected ? 'Tempo real' : 'Conectando'}
              </span>
            </span>
            <span className="avatar" aria-hidden="true">
              {initials(profile?.full_name || user?.email || '?')}
            </span>
            <span className="muted small user-name">{profile?.full_name || user?.email}</span>
            <button className="btn ghost" onClick={handleSignOut}>
              Sair
            </button>
          </div>
        </header>

        <main className="content" key={company?.id ?? 'sem-empresa'}>
          <Outlet />
        </main>
      </div>
    </div>
  )
}
