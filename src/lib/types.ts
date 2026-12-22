import type { SegmentKey } from './segments'

export type Role = 'admin' | 'gestor' | 'operador' | 'auditor'
export type MovementType = 'entrada' | 'saida' | 'ajuste' | 'quebra'
export type RequisitionStatus =
  | 'rascunho'
  | 'pendente'
  | 'aprovada'
  | 'recusada'
  | 'entregue'
  | 'cancelada'
export type ChecklistStatus = 'aberto' | 'em_andamento' | 'concluido' | 'cancelado'
export type OrderStatus = 'aberto' | 'em_preparo' | 'pronto' | 'entregue' | 'cancelado'
export type ProductionStatus = 'pendente' | 'em_producao' | 'pronto' | 'entregue'

export interface Company {
  id: string
  name: string
  slug: string
  segment: SegmentKey
  logo_url: string | null
  primary_color: string
  secondary_color: string
  accent_color: string
  welcome_video_url: string | null
  created_at: string
}

export interface CompanyModule {
  company_id: string
  module_key: string
  enabled: boolean
}

export interface Membership {
  company_id: string
  user_id: string
  role: Role
  company: Company | null
}

export interface Profile {
  id: string
  full_name: string | null
  email: string | null
}

export interface StockItem {
  id: string
  company_id: string
  name: string
  unit: string
  category: string | null
  min_stock: number
  current_stock: number
  active: boolean
  created_at: string
}

export interface StockMovement {
  id: string
  company_id: string
  item_id: string
  type: MovementType
  quantity: number
  reason: string | null
  created_by: string | null
  created_at: string
}

export interface RequisitionItem {
  id: string
  company_id: string
  requisition_id: string
  item_id: string | null
  description: string
  quantity: number
  unit: string
  notes: string | null
}

export interface Requisition {
  id: string
  company_id: string
  code: string
  status: RequisitionStatus
  notes: string | null
  requested_by: string | null
  approved_by: string | null
  approved_at: string | null
  created_at: string
  requisition_items: RequisitionItem[]
}

export interface ChecklistTemplateItem {
  label: string
}

export interface ChecklistTemplate {
  id: string
  company_id: string
  name: string
  module: string
  items: ChecklistTemplateItem[]
  active: boolean
}

export interface ChecklistRunItem {
  id: string
  company_id: string
  run_id: string
  label: string
  checked: boolean
  value: string | null
  notes: string | null
  sort_order: number
}

export interface ChecklistRun {
  id: string
  company_id: string
  template_id: string | null
  title: string
  status: ChecklistStatus
  executed_by: string | null
  started_at: string
  finished_at: string | null
  notes: string | null
  checklist_run_items: ChecklistRunItem[]
}

export interface LanchoneteProduct {
  id: string
  company_id: string
  name: string
  category: string | null
  price: number
  active: boolean
}

export interface LanchoneteOrderItem {
  id: string
  company_id: string
  order_id: string
  product_id: string | null
  product_name: string
  quantity: number
  unit_price: number
  notes: string | null
}

export interface LanchoneteOrder {
  id: string
  company_id: string
  code: string
  status: OrderStatus
  customer_name: string | null
  total: number
  created_by: string | null
  created_at: string
  lanchonete_order_items: LanchoneteOrderItem[]
}

export interface CaldeiraProduction {
  id: string
  company_id: string
  dish: string
  quantity: number
  station: string | null
  status: ProductionStatus
  priority: number
  responsible: string | null
  notes: string | null
  created_at: string
}

export interface AuditLog {
  id: string
  company_id: string
  user_id: string | null
  action: string
  entity: string
  entity_id: string | null
  details: Record<string, unknown> | null
  created_at: string
}

export interface PdvItem {
  id: string
  company_id: string
  name: string
  category: string | null
  price: number
  active: boolean
  created_at: string
}

export interface PdvOrderItem {
  id: string
  company_id: string
  order_id: string
  item_id: string | null
  item_name: string
  quantity: number
  unit_price: number
  notes: string | null
}

export interface PdvOrder {
  id: string
  company_id: string
  code: string
  status: OrderStatus
  customer_name: string | null
  professional: string | null
  notes: string | null
  total: number
  created_by: string | null
  created_at: string
  pdv_order_items: PdvOrderItem[]
}
