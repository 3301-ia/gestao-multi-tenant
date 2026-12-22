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

export type ForecastRisk = 'critico' | 'atencao' | 'ok' | 'sem_dados'

export interface ForecastItem {
  id: string
  name: string
  unit: string
  category: string | null
  current_stock: number
  min_stock: number
  unit_cost: number | null
  stock_value: number | null
  movements_count: number
  total_out: number
  total_breakage: number
  breakage_rate: number
  avg_daily_out: number
  days_remaining: number | null
  days_to_min: number | null
  reorder_point: number
  suggested_qty: number
  suggested_cost: number | null
  confidence: number
  trend_pct: number | null
  last_movement_at: string | null
  projected_stockout_at: string | null
  risk: ForecastRisk
}

export interface ForecastSummary {
  items: number
  critical: number
  warning: number
  out_of_stock_soon: number
  reorder_estimated_cost: number
  stock_value: number
  avg_confidence: number
}

export interface InventoryForecast {
  generated_at: string
  window_days: number
  summary: ForecastSummary
  items: ForecastItem[]
}

export interface TelemetryEvent {
  id: string
  company_id: string
  user_id: string | null
  kind: 'error' | 'performance' | 'navigation' | 'health'
  name: string
  value: number | null
  path: string | null
  session_id: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export interface ObservabilityTotals {
  events: number
  errors: number
  performance_events: number
  navigations: number
  health_checks: number
  active_sessions: number
  avg_latency_ms: number | null
  p95_latency_ms: number | null
  avg_page_load_ms: number | null
  avg_rpc_ms: number | null
}

export interface ObservabilitySlowOp {
  name: string
  calls: number
  avg_ms: number | null
  p95_ms: number | null
  max_ms: number | null
}

export interface ObservabilityRoute {
  path: string
  views: number
}

export interface ObservabilitySnapshot {
  generated_at: string
  window_hours: number
  totals: ObservabilityTotals
  slow_operations: ObservabilitySlowOp[]
  routes: ObservabilityRoute[]
  recent_errors: {
    id: string
    name: string
    path: string | null
    metadata: Record<string, unknown> | null
    created_at: string
  }[]
  health: {
    created_at: string
    value: number | null
    metadata: Record<string, unknown> | null
  } | null
}

export interface SecurityStatus {
  tenant_isolation: boolean
  rls_tables: number
  total_tables: number
  policies: number
  encrypted_columns: string[]
  encryption_algorithm: string
  key_created_at: string | null
  key_rotated_at: string | null
  key_fingerprint: string | null
}

// ---------------------------------------------------------------------------
// Strype — motor de pagamentos e liquidação
// ---------------------------------------------------------------------------
export type StrypeMethod = 'pix' | 'card' | 'payment_link'
export type StrypeTransactionStatus =
  | 'created'
  | 'processing'
  | 'approved'
  | 'failed'
  | 'refunded'
export type StrypePayoutStatus =
  | 'requested'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
export type StrypeLedgerDirection = 'credit' | 'debit'
export type StrypeLedgerBucket =
  | 'company_available'
  | 'company_pending'
  | 'platform_revenue'
  | 'clearing'
  | 'payout_payable'

export interface StrypeAccount {
  id: string
  company_id: string
  available_balance: number
  pending_balance: number
  supplier_payable_balance?: number
  platform_fee_percent: number
  settlement_days: number
  status: 'active' | 'suspended'
  pix_key: string | null
  provider: string
  created_at: string
  updated_at: string
}

export interface StrypeTransaction {
  id: string
  company_id: string
  account_id: string
  code: string
  status: StrypeTransactionStatus
  method: StrypeMethod
  amount: number
  platform_fee_percent: number
  fee_amount: number
  net_amount: number
  description: string | null
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  customer_cep: string | null
  shipping_address: string | null
  idempotency_key: string
  checkout_token: string
  pix_code: string | null
  pix_expires_at: string | null
  card_brand: string | null
  card_last4: string | null
  provider: string
  provider_reference: string | null
  failure_reason: string | null
  metadata: Record<string, unknown> | null
  available_at: string | null
  paid_at: string | null
  refunded_at: string | null
  settled_at: string | null
  created_at: string
  updated_at: string
}

export interface StrypeLedgerEntry {
  id: string
  company_id: string
  account_id: string
  entry_group: string
  direction: StrypeLedgerDirection
  bucket: StrypeLedgerBucket
  amount: number
  balance_after: number | null
  description: string
  reference_type: string
  reference_id: string | null
  metadata: Record<string, unknown> | null
  created_by: string | null
  created_at: string
}

export interface StrypeSplit {
  id: string
  company_id: string
  transaction_id: string
  account_id: string
  gross_amount: number
  platform_fee_percent: number
  platform_amount: number
  company_amount: number
  status: 'pending' | 'settled' | 'reversed'
  created_at: string
  settled_at: string | null
}

export interface StrypePayout {
  id: string
  company_id: string
  account_id: string
  code: string
  amount: number
  status: StrypePayoutStatus
  pix_key: string | null
  bank_details: Record<string, unknown> | null
  idempotency_key: string
  provider: string
  provider_reference: string | null
  failure_reason: string | null
  requested_by: string | null
  processed_at: string | null
  created_at: string
  updated_at: string
}

export interface StrypeWebhook {
  id: string
  company_id: string
  url: string
  secret: string
  events: string[]
  active: boolean
  description: string | null
  created_at: string
  updated_at: string
}

export interface StrypeEventLog {
  id: string
  company_id: string
  event_type: string
  reference_type: string | null
  reference_id: string | null
  payload: Record<string, unknown> | null
  status: 'pending' | 'delivered' | 'failed'
  attempts: number
  max_attempts: number
  last_error: string | null
  next_attempt_at: string | null
  delivered_at: string | null
  created_at: string
  updated_at: string
}

export interface StrypeCheckoutInfo {
  token: string
  status: StrypeTransactionStatus
  method: StrypeMethod
  amount: number
  description: string | null
  code: string
  customer_name: string | null
  pix_code: string | null
  pix_expires_at: string | null
  card_brand: string | null
  card_last4: string | null
  failure_reason: string | null
  paid_at: string | null
  created_at: string
  provider: string
  company: {
    name: string
    slug: string
    logo_url: string | null
    primary_color: string
    secondary_color: string
    accent_color: string
  }
}

// ---------------------------------------------------------------------------
// Logística integrada (expedições e zonas de entrega)
// ---------------------------------------------------------------------------
export type ShipmentStatus = 'pago' | 'em_separacao' | 'em_rota' | 'entregue' | 'cancelado'

export interface DeliveryZone {
  id: string
  company_id: string
  name: string
  cep_start: string
  cep_end: string
  fee: number
  delivery_days: number
  active: boolean
  created_at: string
  updated_at: string
}

export interface Shipment {
  id: string
  company_id: string
  transaction_id: string | null
  code: string
  status: ShipmentStatus
  recipient_name: string | null
  recipient_phone: string | null
  address: string | null
  cep: string | null
  zone_id: string | null
  zone_name: string | null
  shipping_fee: number
  order_total: number
  tracking_code: string | null
  notes: string | null
  dispatched_at: string | null
  delivered_at: string | null
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// Totem de autoatendimento (quiosque + cruzamento ponta a ponta)
// ---------------------------------------------------------------------------
export interface TotemAddon {
  name: string
  price: number
}

export interface TotemCatalogItem {
  id: string
  name: string
  category: string | null
  description: string | null
  price: number
  image_url: string | null
  addons: TotemAddon[]
  has_stock: boolean
  allow_note: boolean
  sort_order: number
  fulfillment_type?: 'local' | 'dropshipping'
}

export interface TotemStore {
  company: {
    id: string
    name: string
    slug: string
    segment: string
    logo_url: string | null
    primary_color: string
    secondary_color: string
    accent_color: string
    welcome_video_url: string | null
  }
  settings: {
    auto_reset_seconds: number
    welcome_title: string | null
    welcome_subtitle: string | null
    kiosk_mode: boolean
  }
  catalog: TotemCatalogItem[]
}

export interface TotemCartLine {
  id: string
  name: string
  category: string | null
  quantity: number
  unit_price: number
  addons: TotemAddon[]
  note: string | null
  stock_item_ids: string[]
}

export interface TotemOrder {
  id: string
  code: string
  pickup_code: string
  status: 'pago' | 'em_preparo' | 'pronto' | 'entregue' | 'cancelado'
  fulfillment: 'retirada' | 'entrega'
  total: number
  items: TotemCartLine[]
  operation: 'pdv' | 'lanchonete' | 'caldeira' | 'expedicao'
  paid_at: string
  ready_at: string | null
  created_at: string
  company: {
    name: string
    logo_url: string | null
    primary_color: string
    secondary_color: string
    accent_color: string
  }
}

export interface TotemQueueOrder {
  id: string
  code: string
  pickup_code: string
  status: TotemOrder['status']
  fulfillment: TotemOrder['fulfillment']
  total: number
  customer_name: string | null
  items: TotemCartLine[]
  operation: TotemOrder['operation']
  paid_at: string
  ready_at: string | null
}


// ---------------------------------------------------------------------------
// Busca de Ofertas e Dropshipping (Sourcing)
// ---------------------------------------------------------------------------
export type SourcingOrigin = 'mercado_livre' | 'atacado' | 'manual'

export interface SourcingOffer {
  external_id: string
  origin: SourcingOrigin
  title: string
  category?: string | null
  image_url?: string | null
  permalink?: string | null
  sku?: string | null
  cost_price: number
  shipping_cost: number
  free_shipping: boolean
  seller_external_id?: string | null
  seller_nickname?: string | null
  seller_reputation?: number
  available_quantity?: number | null
  currency?: string
  raw?: Record<string, unknown>
  // campos calculados pelo motor de precificação
  total_cost?: number
  suggested_price?: number
  fee_amount?: number
  profit?: number
  margin_percent?: number
  roi_percent?: number
}

export interface SourcingSearchResult {
  query: string
  provider: string
  fallback: boolean
  fee_percent: number
  margin_percent: number
  sort: string
  count: number
  offers: SourcingOffer[]
  generated_at: string
}

export interface SourcingSyncItemResult {
  product_id: string
  external_id: string
  cost_price: number
  shipping_cost: number
  total_cost: number
  available_quantity: number | null
  active: boolean
  sale_price: number
  new_price: number | null
  margin_percent: number
  action: 'unchanged' | 'repriced' | 'alert' | 'paused' | 'unavailable'
}

export interface SourcingSyncResult {
  provider: string
  fallback: boolean
  checked: number
  changed: number
  repriced: number
  alerts: number
  paused: number
  items?: SourcingSyncItemResult[]
  generated_at?: string
}

export interface ImportedOffer {
  id: string
  name: string
  category: string | null
  image_url: string | null
  price: number
  cost_price: number | null
  markup_percent: number | null
  auto_sync_price: boolean
  active: boolean
  sync_alert: string | null
  sync_alert_at: string | null
  last_price_sync_at: string | null
  supplier_external_id: string | null
  fulfillment_type: 'local' | 'dropshipping'
}

export type DropshipStatus =
  | 'pending_purchase'
  | 'ordered_at_supplier'
  | 'shipped'
  | 'delivered'
  | 'issue'
  | 'cancelled'

export interface DropshipOrder {
  id: string
  company_id: string
  transaction_id: string
  shipment_id: string | null
  shipment_code: string | null
  shipment_status: string | null
  supplier_id: string | null
  supplier_name: string | null
  supplier_external_id: string | null
  offer_id: string | null
  offer_url: string | null
  item_name: string | null
  quantity: number
  cost_amount: number
  sale_amount: number
  fee_amount: number
  profit_amount: number
  status: DropshipStatus
  tracking_code: string | null
  carrier: string | null
  customer_name: string | null
  customer_phone: string | null
  customer_cep: string | null
  customer_address: string | null
  notes: string | null
  supplier_paid_at: string | null
  ordered_at: string | null
  shipped_at: string | null
  delivered_at: string | null
  created_at: string
}
