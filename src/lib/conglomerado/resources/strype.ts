import { supabase } from '../../supabase'
import { conglomeradoPublic, conglomeradoRequest } from '../client'
import type {
  StrypeAccount,
  StrypeCheckoutInfo,
  StrypeEventLog,
  StrypeLedgerEntry,
  StrypeMethod,
  StrypePayout,
  StrypeSplit,
  StrypeTransaction,
  StrypeWebhook,
} from '../../types'

export interface ChargeResult {
  transaction: StrypeTransaction
  adapter?: string
  sandbox?: boolean
}

// ---------------------------------------------------------------------------
// Conta
// ---------------------------------------------------------------------------
export async function getAccount(companyId: string): Promise<StrypeAccount | null> {
  try {
    const res = await conglomeradoRequest<{ account: StrypeAccount }>(companyId, '/v1/strype/account')
    return res.account
  } catch (error) {
    if ((error as Error).message.toLowerCase().includes('não encontrada')) return null
    throw error
  }
}

export async function updateAccount(
  companyId: string,
  input: { feePercent?: number | null; settlementDays?: number | null; pixKey?: string | null },
): Promise<StrypeAccount> {
  const res = await conglomeradoRequest<{ account: StrypeAccount }>(companyId, '/v1/strype/account', {
    method: 'PATCH',
    body: {
      fee_percent: input.feePercent ?? null,
      settlement_days: input.settlementDays ?? null,
      pix_key: input.pixKey ?? null,
    },
  })
  return res.account
}

export async function releaseSettlements(
  companyId: string,
): Promise<{ released_count: number; released_amount: number }> {
  return conglomeradoRequest(companyId, '/v1/strype/settlements/release', { method: 'POST', body: {} })
}

// ---------------------------------------------------------------------------
// Leituras do painel
// ---------------------------------------------------------------------------
export async function listTransactions(companyId: string, limit = 120): Promise<StrypeTransaction[]> {
  const res = await conglomeradoRequest<{ transactions: StrypeTransaction[] }>(
    companyId,
    `/v1/strype/transactions?limit=${limit}`,
  )
  return res.transactions
}

export async function listLedger(companyId: string, limit = 200): Promise<StrypeLedgerEntry[]> {
  const res = await conglomeradoRequest<{ ledger: StrypeLedgerEntry[] }>(
    companyId,
    `/v1/strype/ledger?limit=${limit}`,
  )
  return res.ledger
}

export async function listSplits(companyId: string, limit = 120): Promise<StrypeSplit[]> {
  const res = await conglomeradoRequest<{ splits: StrypeSplit[] }>(companyId, `/v1/strype/splits?limit=${limit}`)
  return res.splits
}

export async function listPayouts(companyId: string, limit = 80): Promise<StrypePayout[]> {
  const res = await conglomeradoRequest<{ payouts: StrypePayout[] }>(companyId, `/v1/strype/payouts?limit=${limit}`)
  return res.payouts
}

export async function listEventLogs(companyId: string, limit = 120): Promise<StrypeEventLog[]> {
  const res = await conglomeradoRequest<{ events: StrypeEventLog[] }>(companyId, `/v1/strype/events?limit=${limit}`)
  return res.events
}

export async function listWebhooks(companyId: string): Promise<StrypeWebhook[]> {
  const res = await conglomeradoRequest<{ webhooks: StrypeWebhook[] }>(companyId, '/v1/strype/webhooks')
  return res.webhooks
}

export async function createWebhook(
  companyId: string,
  url: string,
  description: string | null,
): Promise<StrypeWebhook> {
  const res = await conglomeradoRequest<{ webhook: StrypeWebhook }>(companyId, '/v1/strype/webhooks', {
    method: 'POST',
    body: { url, description },
  })
  return res.webhook
}

export async function deleteWebhook(companyId: string, id: string): Promise<void> {
  await conglomeradoRequest(companyId, `/v1/strype/webhooks/${id}`, { method: 'DELETE' })
}

export async function retryEvent(companyId: string, id: string): Promise<StrypeEventLog> {
  const res = await conglomeradoRequest<{ event: StrypeEventLog }>(companyId, `/v1/strype/events/${id}/retry`, {
    method: 'POST',
    body: {},
  })
  return res.event
}

// ---------------------------------------------------------------------------
// Cobranças
// ---------------------------------------------------------------------------
export interface CreateChargeInput {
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
  checkout_token?: string
  auto_confirm?: boolean
  simulate?: 'approve' | 'decline'
  card?: { token?: string; brand?: string | null; last4?: string | null }
  metadata?: Record<string, unknown>
}

export function randomKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${rand}`
}

export async function createCharge(input: CreateChargeInput): Promise<ChargeResult> {
  // Checkout público: token como capacidade (sem API key/sessão)
  if (input.checkout_token && !input.company_id) {
    return conglomeradoPublic<ChargeResult>(`/v1/checkout/${input.checkout_token}/charge`, {
      method: 'POST',
      body: { method: input.method ?? 'pix' },
    })
  }
  if (!input.company_id) throw new Error('Empresa obrigatória para criar cobranças')
  return conglomeradoRequest<ChargeResult>(input.company_id, '/v1/strype/charges', {
    method: 'POST',
    body: {
      amount: input.amount,
      method: input.method,
      description: input.description,
      customer_name: input.customer_name,
      customer_email: input.customer_email,
      customer_phone: input.customer_phone,
      customer_cep: input.customer_cep,
      shipping_address: input.shipping_address,
      idempotency_key: input.idempotency_key ?? randomKey('charge'),
      auto_confirm: input.auto_confirm,
      simulate: input.simulate,
      card: input.card,
      metadata: input.metadata ?? {},
    },
  })
}

export interface ConfirmChargeInput {
  transaction_id?: string
  checkout_token?: string
  outcome?: 'approved' | 'failed'
  simulate?: 'approve' | 'decline'
  failure_reason?: string | null
  method?: 'pix' | 'card'
  card?: { token?: string; brand?: string | null; last4?: string | null }
}

export async function confirmCharge(input: ConfirmChargeInput, companyId?: string): Promise<ChargeResult> {
  if (input.checkout_token && !input.transaction_id) {
    return conglomeradoPublic<ChargeResult>(`/v1/checkout/${input.checkout_token}/confirm`, {
      method: 'POST',
      body: {
        outcome: input.outcome,
        simulate: input.simulate,
        method: input.method,
        card: input.card,
      },
    })
  }
  if (!companyId) throw new Error('Empresa obrigatória para confirmar cobranças')
  if (!input.transaction_id) throw new Error('Cobrança obrigatória')
  return conglomeradoRequest<ChargeResult>(companyId, `/v1/strype/charges/${input.transaction_id}/confirm`, {
    method: 'POST',
    body: {
      outcome: input.outcome,
      simulate: input.simulate,
      failure_reason: input.failure_reason,
      method: input.method,
      card: input.card,
    },
  })
}

export async function refundTransaction(
  companyId: string,
  transactionId: string,
  reason: string | null,
): Promise<ChargeResult> {
  return conglomeradoRequest<ChargeResult>(companyId, `/v1/strype/charges/${transactionId}/refund`, {
    method: 'POST',
    body: { reason },
  })
}

export interface RequestPayoutInput {
  company_id: string
  amount: number
  pix_key?: string | null
  idempotency_key?: string
  simulate?: 'approve' | 'fail'
}

export async function requestPayout(input: RequestPayoutInput): Promise<StrypePayout> {
  const res = await conglomeradoRequest<{ payout: StrypePayout }>(input.company_id, '/v1/strype/payouts', {
    method: 'POST',
    body: {
      amount: input.amount,
      pix_key: input.pix_key ?? null,
      idempotency_key: input.idempotency_key ?? randomKey('payout'),
      simulate: input.simulate,
    },
  })
  return res.payout
}

// ---------------------------------------------------------------------------
// Checkout público
// ---------------------------------------------------------------------------
export async function getCheckout(token: string): Promise<StrypeCheckoutInfo | null> {
  try {
    const res = await conglomeradoPublic<{ checkout: Omit<StrypeCheckoutInfo, 'company'> & { company_id: string } }>(
      `/v1/checkout/${token}`,
    )
    const checkout = res.checkout
    // Branding white-label vem do SaaS (dados públicos da empresa)
    const { data: branding } = await supabase.rpc('get_public_branding', { p_company_id: checkout.company_id })
    const company = (branding ?? {}) as StrypeCheckoutInfo['company']
    return {
      token: checkout.token,
      status: checkout.status,
      method: checkout.method,
      amount: checkout.amount,
      description: checkout.description,
      code: checkout.code,
      customer_name: checkout.customer_name,
      pix_code: checkout.pix_code,
      pix_expires_at: checkout.pix_expires_at,
      card_brand: checkout.card_brand,
      card_last4: checkout.card_last4,
      failure_reason: checkout.failure_reason,
      paid_at: checkout.paid_at,
      created_at: checkout.created_at,
      provider: checkout.provider,
      company: {
        name: company.name ?? '',
        slug: company.slug ?? '',
        logo_url: company.logo_url ?? null,
        primary_color: company.primary_color ?? '#1c1813',
        secondary_color: company.secondary_color ?? '#ffffff',
        accent_color: company.accent_color ?? '#c9a227',
      },
    }
  } catch (error) {
    if ((error as Error).message.toLowerCase().includes('não encontrada')) return null
    throw error
  }
}
