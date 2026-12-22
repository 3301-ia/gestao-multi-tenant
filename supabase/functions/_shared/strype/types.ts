// Tipos compartilhados do motor Strype (Edge Functions / Deno).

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

export interface StrypeTransaction {
  id: string
  company_id: string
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
  checkout_token: string
  pix_code: string | null
  card_brand: string | null
  card_last4: string | null
  provider: string
  provider_reference: string | null
  failure_reason: string | null
  paid_at: string | null
  created_at: string
}

export interface StrypePayout {
  id: string
  company_id: string
  code: string
  amount: number
  status: StrypePayoutStatus
  pix_key: string | null
  provider: string
  provider_reference: string | null
  failure_reason: string | null
  created_at: string
}

export interface ChargeInput {
  company_id?: string
  amount?: number
  method?: StrypeMethod
  description?: string | null
  customer_name?: string | null
  customer_email?: string | null
  customer_phone?: string | null
  customer_cep?: string | null
  shipping_address?: string | null
  idempotency_key?: string
  metadata?: Record<string, unknown>
  checkout_token?: string
  /** Confirma automaticamente cobranças de cartão (padrão: true) */
  auto_confirm?: boolean
  simulate?: 'approve' | 'decline'
  card?: {
    token?: string
    brand?: string | null
    last4?: string | null
  }
}

export interface AdapterChargeInput {
  amount: number
  method: StrypeMethod
  description?: string | null
  customer?: {
    name?: string | null
    email?: string | null
    phone?: string | null
  }
  card?: {
    token?: string
    brand?: string | null
    last4?: string | null
  }
}

export interface AdapterChargeResult {
  provider_reference: string
  status: 'processing' | 'approved' | 'failed'
  failure_reason?: string | null
}

export interface AdapterConfirmInput {
  transaction_id: string
  amount: number
  method: StrypeMethod
  card_last4?: string | null
  simulate?: 'approve' | 'decline'
  /** Resultado explícito vindo do painel (aprovar/recusar) */
  outcome?: 'approved' | 'failed'
}

export interface AdapterConfirmResult {
  approved: boolean
  provider_reference: string
  failure_reason?: string | null
}

export interface AdapterRefundInput {
  transaction_id: string
  amount: number
  reason?: string | null
}

export interface AdapterRefundResult {
  refunded: boolean
  provider_reference: string
  failure_reason?: string | null
}

export interface AdapterPayoutInput {
  payout_id: string
  amount: number
  pix_key: string
  simulate?: 'approve' | 'fail'
}

export interface AdapterPayoutResult {
  /** instant = liquida na hora (sandbox); async = fica na fila do liquidante */
  mode: 'instant' | 'async'
  success: boolean
  provider_reference?: string | null
  failure_reason?: string | null
}
