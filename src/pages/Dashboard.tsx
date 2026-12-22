import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { ROLE_DESCRIPTIONS, ROLE_LABELS, can } from '../lib/rbac'
import { getSegment } from '../lib/segments'

interface Stats {
  stockItems: number
  lowStock: number
  pendingRequisitions: number
  openChecklists: number
  openOrders: number
  activeProduction: number
  openPdv: number
}

export function DashboardPage() {
  const { company, role, profile, hasModule } = useAuth()
  const segment = getSegment(company?.segment)
  const labels = segment.labels

  const [stats, setStats] = useState<Stats | null>(null)
  const [error, setError] = useState<string | null>(null)

  const showStock = hasModule('estoque') && can(role, 'stock.read')
  const showRequisitions = hasModule('requisicoes') && can(role, 'requisition.read')
  const showChecklists = hasModule('checklists') && can(role, 'checklist.read')
  const showPdv = hasModule('pdv_servicos') && can(role, 'pdv.read')
  const showLanchonete = hasModule('lanchonete') && can(role, 'lanchonete.read')
  const showCaldeira = hasModule('caldeira') && can(role, 'caldeira.read')
  const hasAnyCard =
    showStock || showRequisitions || showChecklists || showPdv || showLanchonete || showCaldeira

  useEffect(() => {
    if (!company) return
    let active = true
    void (async () => {
      try {
        const [itemsRes, reqRes, runRes, orderRes, prodRes, pdvRes] = await Promise.all([
          showStock
            ? supabase
                .from('stock_items')
                .select('current_stock, min_stock')
                .eq('company_id', company.id)
            : Promise.resolve(null),
          showRequisitions
            ? supabase
                .from('requisitions')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', company.id)
                .eq('status', 'pendente')
            : Promise.resolve(null),
          showChecklists
            ? supabase
                .from('checklist_runs')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', company.id)
                .neq('status', 'concluido')
            : Promise.resolve(null),
          showLanchonete
            ? supabase
                .from('lanchonete_orders')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', company.id)
                .not('status', 'in', '("entregue","cancelado")')
            : Promise.resolve(null),
          showCaldeira
            ? supabase
                .from('caldeira_production')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', company.id)
                .not('status', 'in', '("pronto","entregue")')
            : Promise.resolve(null),
          showPdv
            ? supabase
                .from('pdv_orders')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', company.id)
                .not('status', 'in', '("entregue","cancelado")')
            : Promise.resolve(null),
        ])

        const items = (itemsRes?.data ?? []) as { current_stock: number; min_stock: number }[]
        if (!active) return
        setStats({
          stockItems: items.length,
          lowStock: items.filter((i) => Number(i.current_stock) <= Number(i.min_stock)).length,
          pendingRequisitions: reqRes?.count ?? 0,
          openChecklists: runRes?.count ?? 0,
          openOrders: orderRes?.count ?? 0,
          activeProduction: prodRes?.count ?? 0,
          openPdv: pdvRes?.count ?? 0,
        })
      } catch (e) {
        if (active) setError(String(e))
      }
    })()
    return () => {
      active = false
    }
  }, [company, showStock, showRequisitions, showChecklists, showLanchonete, showCaldeira, showPdv])

  if (!company) return null

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Olá{profile?.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}</h1>
          <p className="muted">
            Empresa <strong>{company.name}</strong> · {segment.label} · Perfil{' '}
            <strong>{role ? ROLE_LABELS[role] : '—'}</strong>
          </p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      {company.welcome_video_url && (
        <div className="card welcome-card">
          <h2>Boas-vindas</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>
            Vídeo personalizado de {company.name}
          </p>
          <video
            key={company.welcome_video_url}
            className="welcome-video"
            src={company.welcome_video_url}
            controls
            playsInline
            preload="metadata"
          />
        </div>
      )}

      {hasAnyCard ? (
        <div className="stat-grid">
          {showStock && (
            <Link to="/estoque" className="stat-card">
              <span className="stat-label">{labels.items} em estoque</span>
              <span className="stat-value">{stats?.stockItems ?? '—'}</span>
              <span className="stat-hint">
                {stats ? `${stats.lowStock} abaixo do mínimo` : 'carregando…'}
              </span>
            </Link>
          )}
          {showRequisitions && (
            <Link to="/requisicoes" className="stat-card">
              <span className="stat-label">Requisições pendentes</span>
              <span className="stat-value">{stats?.pendingRequisitions ?? '—'}</span>
              <span className="stat-hint">aguardando aprovação</span>
            </Link>
          )}
          {showChecklists && (
            <Link to="/checklists" className="stat-card">
              <span className="stat-label">Checklists em aberto</span>
              <span className="stat-value">{stats?.openChecklists ?? '—'}</span>
              <span className="stat-hint">em andamento</span>
            </Link>
          )}
          {showPdv && (
            <Link to="/pdv" className="stat-card">
              <span className="stat-label">{labels.pdvOrdersTitle} em aberto</span>
              <span className="stat-value">{stats?.openPdv ?? '—'}</span>
              <span className="stat-hint">{labels.pdvTitle}</span>
            </Link>
          )}
          {showLanchonete && (
            <Link to="/lanchonete" className="stat-card">
              <span className="stat-label">Pedidos abertos</span>
              <span className="stat-value">{stats?.openOrders ?? '—'}</span>
              <span className="stat-hint">Lanchonete</span>
            </Link>
          )}
          {showCaldeira && (
            <Link to="/caldeira" className="stat-card">
              <span className="stat-label">Produção ativa</span>
              <span className="stat-value">{stats?.activeProduction ?? '—'}</span>
              <span className="stat-hint">Painel Caldeira</span>
            </Link>
          )}
        </div>
      ) : (
        <div className="card">
          <h2>Nenhum módulo ativo</h2>
          <p className="muted">
            {can(role, 'company.manage')
              ? 'Ative os módulos desejados em Configurações para começar a usar o sistema.'
              : 'Peça a um administrador para ativar os módulos da empresa em Configurações.'}
          </p>
          {can(role, 'company.manage') && (
            <Link className="btn primary" to="/configuracoes">
              Ir para Configurações
            </Link>
          )}
        </div>
      )}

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
