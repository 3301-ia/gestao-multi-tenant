import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '../lib/rbac'

interface Stats {
  stockItems: number
  lowStock: number
  pendingRequisitions: number
  openChecklists: number
  openOrders: number
  activeProduction: number
}

export function DashboardPage() {
  const { company, role, profile } = useAuth()
  const [stats, setStats] = useState<Stats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!company) return
    let active = true
    void (async () => {
      try {
        const [itemsRes, reqRes, runRes, orderRes, prodRes] = await Promise.all([
          supabase.from('stock_items').select('current_stock, min_stock').eq('company_id', company.id),
          supabase
            .from('requisitions')
            .select('id', { count: 'exact', head: true })
            .eq('company_id', company.id)
            .eq('status', 'pendente'),
          supabase
            .from('checklist_runs')
            .select('id', { count: 'exact', head: true })
            .eq('company_id', company.id)
            .neq('status', 'concluido'),
          supabase
            .from('lanchonete_orders')
            .select('id', { count: 'exact', head: true })
            .eq('company_id', company.id)
            .not('status', 'in', '("entregue","cancelado")'),
          supabase
            .from('caldeira_production')
            .select('id', { count: 'exact', head: true })
            .eq('company_id', company.id)
            .not('status', 'in', '("pronto","entregue")'),
        ])

        const items = (itemsRes.data ?? []) as { current_stock: number; min_stock: number }[]
        if (!active) return
        setStats({
          stockItems: items.length,
          lowStock: items.filter((i) => Number(i.current_stock) <= Number(i.min_stock)).length,
          pendingRequisitions: reqRes.count ?? 0,
          openChecklists: runRes.count ?? 0,
          openOrders: orderRes.count ?? 0,
          activeProduction: prodRes.count ?? 0,
        })
      } catch (e) {
        if (active) setError(String(e))
      }
    })()
    return () => {
      active = false
    }
  }, [company])

  if (!company) return null

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Olá{profile?.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''} 👋</h1>
          <p className="muted">
            Empresa <strong>{company.name}</strong> · Perfil{' '}
            <strong>{role ? ROLE_LABELS[role] : '—'}</strong>
          </p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="stat-grid">
        <Link to="/estoque" className="stat-card">
          <span className="stat-label">Itens no estoque</span>
          <span className="stat-value">{stats?.stockItems ?? '—'}</span>
          <span className="stat-hint">
            {stats ? `${stats.lowStock} abaixo do mínimo` : 'carregando…'}
          </span>
        </Link>
        <Link to="/requisicoes" className="stat-card">
          <span className="stat-label">Requisições pendentes</span>
          <span className="stat-value">{stats?.pendingRequisitions ?? '—'}</span>
          <span className="stat-hint">aguardando aprovação</span>
        </Link>
        <Link to="/checklists" className="stat-card">
          <span className="stat-label">Checklists em aberto</span>
          <span className="stat-value">{stats?.openChecklists ?? '—'}</span>
          <span className="stat-hint">em andamento</span>
        </Link>
        <Link to="/lanchonete" className="stat-card">
          <span className="stat-label">Pedidos abertos</span>
          <span className="stat-value">{stats?.openOrders ?? '—'}</span>
          <span className="stat-hint">lanchonete</span>
        </Link>
        <Link to="/caldeira" className="stat-card">
          <span className="stat-label">Produção ativa</span>
          <span className="stat-value">{stats?.activeProduction ?? '—'}</span>
          <span className="stat-hint">Painel Caldeira</span>
        </Link>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h2>Seu perfil: {role ? ROLE_LABELS[role] : '—'}</h2>
        <p className="muted">{role ? ROLE_DESCRIPTIONS[role] : ''}</p>
        <p className="muted small">
          As permissões são aplicadas em duas camadas: na interface (rotas e botões) e no
          banco de dados (políticas de RLS por empresa e por perfil).
        </p>
      </div>
    </div>
  )
}
