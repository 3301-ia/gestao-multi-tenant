import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { ROLE_DESCRIPTIONS, ROLE_LABELS, can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatNumber } from '../lib/format'
import { getSegment } from '../lib/segments'
import { useRealtimeRefresh } from '../lib/realtime'
import type { InventoryForecast } from '../lib/types'
import {
  getDashboardForecast,
  getDashboardStats,
  type DashboardStats,
} from '../modules/dashboard/service'
import { getAccount } from '../modules/strype/service'
import { countOpenShipments } from '../modules/logistica/service'
import type { StrypeAccount } from '../lib/types'

export function DashboardPage() {
  const { company, role, profile, hasModule } = useAuth()
  const segment = getSegment(company?.segment)
  const labels = segment.labels

  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [forecast, setForecast] = useState<InventoryForecast | null>(null)
  const [strypeAccount, setStrypeAccount] = useState<StrypeAccount | null>(null)
  const [openShipments, setOpenShipments] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const showStock = hasModule('estoque') && can(role, 'stock.read')
  const showRequisitions = hasModule('requisicoes') && can(role, 'requisition.read')
  const showChecklists = hasModule('checklists') && can(role, 'checklist.read')
  const showPdv = hasModule('pdv_servicos') && can(role, 'pdv.read')
  const showLanchonete = hasModule('lanchonete') && can(role, 'lanchonete.read')
  const showCaldeira = hasModule('caldeira') && can(role, 'caldeira.read')
  const showStrype = can(role, 'finance.read')
  const showLogistics = can(role, 'logistics.read')
  const hasAnyCard =
    showStock ||
    showRequisitions ||
    showChecklists ||
    showPdv ||
    showLanchonete ||
    showCaldeira ||
    showStrype ||
    showLogistics

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [statsData, forecastData, accountData, shipmentsData] = await Promise.all([
        getDashboardStats(company.id),
        showStock ? getDashboardForecast(company.id).catch(() => null) : Promise.resolve(null),
        showStrype ? getAccount(company.id).catch(() => null) : Promise.resolve(null),
        showLogistics ? countOpenShipments(company.id).catch(() => null) : Promise.resolve(null),
      ])
      setStats(statsData)
      setForecast(forecastData)
      setStrypeAccount(accountData)
      setOpenShipments(shipmentsData)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [company, showStock, showStrype, showLogistics])

  useEffect(() => {
    void load()
  }, [load])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: [
      'stock_items',
      'stock_movements',
      'requisitions',
      'checklist_runs',
      'pdv_orders',
      'lanchonete_orders',
      'caldeira_production',
      'strype_accounts',
      'strype_transactions',
      'shipments',
      'totem_orders',
      'dropship_orders',
    ],
    onChange: () => {
      void load()
    },
  })

  if (!company) return null

  const riskItems = (forecast?.items ?? [])
    .filter((item) => item.risk === 'critico' || item.risk === 'atencao')
    .slice(0, 4)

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

      {showStrype && (
        <div className="card totem-revenue-card">
          <div>
            <span className="stat-label">Faturamento de hoje</span>
            <div className="totem-revenue-value">{formatCurrency(stats?.today_revenue ?? 0)}</div>
            <span className="stat-hint">
              {stats?.today_sales ?? 0} vendas · ticket médio {formatCurrency(stats?.avg_ticket ?? 0)}
            </span>
          </div>
          <div className="totem-revenue-side">
            <div>
              <span className="stat-label">Giro de estoque</span>
              <strong>{formatNumber(stats?.stock_turnover ?? 0, 2)}</strong>
            </div>
            <div>
              <span className="stat-label">Pedidos em andamento</span>
              <strong>{stats?.totem_open ?? 0}</strong>
              {stats?.totem_ready ? <em className="badge badge-green">{stats.totem_ready} prontos</em> : null}
            </div>
            <div>
              <span className="stat-label">Dropshipping</span>
              <strong>{stats?.dropship_open ?? 0}</strong>
              {stats?.supplier_payable ? (
                <em className="badge badge-amber">
                  fornecedor {formatCurrency(Number(stats.supplier_payable))}
                </em>
              ) : null}
            </div>
          </div>
        </div>
      )}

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
              <span className="stat-value">{stats?.stock_items ?? '—'}</span>
              <span className="stat-hint">
                {stats ? `${stats.low_stock} abaixo do mínimo` : 'carregando…'}
              </span>
            </Link>
          )}
          {showRequisitions && (
            <Link to="/requisicoes" className="stat-card">
              <span className="stat-label">Requisições pendentes</span>
              <span className="stat-value">{stats?.pending_requisitions ?? '—'}</span>
              <span className="stat-hint">aguardando aprovação</span>
            </Link>
          )}
          {showChecklists && (
            <Link to="/checklists" className="stat-card">
              <span className="stat-label">Checklists em aberto</span>
              <span className="stat-value">{stats?.open_checklists ?? '—'}</span>
              <span className="stat-hint">em andamento</span>
            </Link>
          )}
          {showPdv && (
            <Link to="/pdv" className="stat-card">
              <span className="stat-label">{labels.pdvOrdersTitle} em aberto</span>
              <span className="stat-value">{stats?.open_pdv ?? '—'}</span>
              <span className="stat-hint">{labels.pdvTitle}</span>
            </Link>
          )}
          {showLanchonete && (
            <Link to="/lanchonete" className="stat-card">
              <span className="stat-label">Pedidos abertos</span>
              <span className="stat-value">{stats?.open_orders ?? '—'}</span>
              <span className="stat-hint">Lanchonete</span>
            </Link>
          )}
          {showCaldeira && (
            <Link to="/caldeira" className="stat-card">
              <span className="stat-label">Produção ativa</span>
              <span className="stat-value">{stats?.active_production ?? '—'}</span>
              <span className="stat-hint">Painel Caldeira</span>
            </Link>
          )}
          {showStrype && (
            <Link to="/strype" className="stat-card">
              <span className="stat-label">Saldo Strype disponível</span>
              <span className="stat-value">{formatCurrency(strypeAccount?.available_balance ?? 0)}</span>
              <span className="stat-hint">
                a liberar {formatCurrency(strypeAccount?.pending_balance ?? 0)}
              </span>
            </Link>
          )}
          {showLogistics && (
            <Link to="/logistica" className="stat-card">
              <span className="stat-label">Expedições em aberto</span>
              <span className="stat-value">{openShipments ?? '—'}</span>
              <span className="stat-hint">Pago → Em Separação → Em Rota</span>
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

      {showStock && forecast && (
        <div className="card forecast-teaser">
          <div className="forecast-teaser-head">
            <div>
              <h2>Previsão de reposição</h2>
              <p className="muted small">
                Análise dos últimos {forecast.window_days} dias · confiança média{' '}
                {Math.round((forecast.summary.avg_confidence ?? 0) * 100)}%
              </p>
            </div>
            <Link to="/inteligencia" className="btn small">
              Ver análise completa
            </Link>
          </div>

          {riskItems.length === 0 ? (
            <p className="muted small" style={{ marginTop: 12 }}>
              Nenhum {labels.item.toLowerCase()} em risco de ruptura na janela analisada.
            </p>
          ) : (
            <ul className="forecast-mini-list">
              {riskItems.map((item) => (
                <li key={item.id}>
                  <span className="forecast-mini-name">
                    <strong>{item.name}</strong>
                    <span className="muted small">
                      {' '}
                      · {formatNumber(item.current_stock)} {item.unit} em saldo
                    </span>
                  </span>
                  <span className="forecast-mini-meta">
                    {item.days_remaining != null && (
                      <span className="muted small">
                        ruptura em {formatNumber(item.days_remaining, 1)} d
                      </span>
                    )}
                    <span
                      className={`badge ${
                        item.risk === 'critico' ? 'badge-red' : 'badge-amber'
                      }`}
                    >
                      {item.risk === 'critico' ? 'Crítico' : 'Atenção'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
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
