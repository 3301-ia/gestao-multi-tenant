import { supabase } from '../../lib/supabase'
import type { InventoryForecast } from '../../lib/types'
import { measureRpc } from '../../lib/telemetry'
import { getAccount } from '../strype/service'

export interface DashboardStats {
  stock_items: number
  low_stock: number
  pending_requisitions: number
  open_checklists: number
  open_orders: number
  active_production: number
  open_pdv: number
  generated_at: string
  // KPIs em tempo real do cruzamento Strype -> Totem -> Operação
  today_revenue?: number
  today_sales?: number
  avg_ticket?: number
  strype_available?: number
  strype_pending?: number
  totem_open?: number
  totem_ready?: number
  stock_turnover?: number
  supplier_payable?: number
  dropship_open?: number
  dropship_profit_today?: number
}

export async function getDashboardStats(companyId: string): Promise<DashboardStats> {
  const stats = await measureRpc('get_dashboard_stats', async () => {
    const { data, error } = await supabase.rpc('get_dashboard_stats', {
      p_company_id: companyId,
    })
    if (error) throw error
    return data as DashboardStats
  })
  // Saldos Strype vêm do Servidor do Conglomerado (o SaaS não guarda a conta)
  try {
    const account = await getAccount(companyId)
    if (account) {
      stats.strype_available = account.available_balance
      stats.strype_pending = account.pending_balance
      stats.supplier_payable = account.supplier_payable_balance
    }
  } catch {
    // dashboard segue com os KPIs locais se o conglomerado estiver indisponível
  }
  return stats
}

export async function getDashboardForecast(companyId: string): Promise<InventoryForecast> {
  return measureRpc('get_inventory_forecast', async () => {
    const { data, error } = await supabase.rpc('get_inventory_forecast', {
      p_company_id: companyId,
      p_window_days: 30,
    })
    if (error) throw error
    return data as InventoryForecast
  })
}
