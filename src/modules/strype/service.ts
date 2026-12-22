import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/format'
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
} from '../../lib/types'
import { measureRpc } from '../../lib/telemetry'

function randomKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${rand}`
}

export function newIdempotencyKey(prefix = 'charge'): string {
  return randomKey(prefix)
}

/** A Edge Function não está publicada? Então seguimos pelo caminho RPC. */
function isFunctionUnavailable(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name ?? ''
  if (name === 'FunctionsFetchError' || name === 'FunctionsRelayError') return true
  const status = (error as { context?: { status?: number } } | null)?.context?.status
  if (status === 404) return true
  const msg = errorMessage(error).toLowerCase()
  return (
    msg.includes('failed to send a request') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('function not found') ||
    msg.includes('relay error')
  )
}

async function invokeFunction<T>(name: string, body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    const ctx = (error as { context?: { status?: number; json?: () => Promise<unknown> } }).context
    if (ctx && ctx.status && ctx.status !== 404 && typeof ctx.json === 'function') {
      try {
        const payload = (await ctx.json()) as { error?: string } | null
        if (payload?.error) throw new Error(String(payload.error))
      } catch (inner) {
        if (inner instanceof Error && !(inner instanceof SyntaxError)) throw inner
      }
    }
    throw error
  }
  if (data && typeof data === 'object' && 'error' in (data as Record<string, unknown>)) {
    throw new Error(String((data as Record<string, unknown>).error))
  }
  return data as T
}

function sandboxRef(prefix: string): string {
  return `sbx_${prefix}_${randomKey('ref').slice(-12)}`
}

// ---------------------------------------------------------------------------
// Conta e configurações
// ---------------------------------------------------------------------------
export async function getAccount(companyId: string): Promise<StrypeAccount | null> {
  const { data, error } = await supabase
    .from('strype_accounts')
    .select('*')
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw error
  return (data as StrypeAccount | null) ?? null
}

export async function updateAccount(
  companyId: string,
  input: { feePercent?: number | null; settlementDays?: number | null; pixKey?: string | null },
): Promise<StrypeAccount> {
  return measureRpc('strype_update_account', async () => {
    const { data, error } = await supabase.rpc('strype_update_account', {
      p_company_id: companyId,
      p_platform_fee_percent: input.feePercent ?? null,
      p_settlement_days: input.settlementDays ?? null,
      p_pix_key: input.pixKey ?? null,
    })
    if (error) throw error
    return data as StrypeAccount
  })
}

export async function releaseSettlements(companyId: string): Promise<{
  released_count: number
  released_amount: number
}> {
  const { data, error } = await supabase.rpc('strype_release_settlements', {
    p_company_id: companyId,
  })
  if (error) throw error
  return data as { released_count: number; released_amount: number }
}

// ---------------------------------------------------------------------------
// Leituras do painel financeiro
// ---------------------------------------------------------------------------
export async function listTransactions(companyId: string, limit = 120): Promise<StrypeTransaction[]> {
  const { data, error } = await supabase
    .from('strype_transactions')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as StrypeTransaction[]
}

export async function listLedger(companyId: string, limit = 200): Promise<StrypeLedgerEntry[]> {
  const { data, error } = await supabase
    .from('strype_ledger')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as StrypeLedgerEntry[]
}

export async function listSplits(companyId: string, limit = 120): Promise<StrypeSplit[]> {
  const { data, error } = await supabase
    .from('strype_splits')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as StrypeSplit[]
}

export async function listPayouts(companyId: string, limit = 80): Promise<StrypePayout[]> {
  const { data, error } = await supabase
    .from('strype_payouts')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as StrypePayout[]
}

export async function listEventLogs(companyId: string, limit = 120): Promise<StrypeEventLog[]> {
  const { data, error } = await supabase
    .from('strype_event_logs')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as StrypeEventLog[]
}

export async function listWebhooks(companyId: string): Promise<StrypeWebhook[]> {
  const { data, error } = await supabase
    .from('strype_webhooks')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as StrypeWebhook[]
}

export async function createWebhook(
  companyId: string,
  url: string,
  description: string | null,
): Promise<StrypeWebhook> {
  const { data, error } = await supabase
    .from('strype_webhooks')
    .insert({ company_id: companyId, url, description })
    .select()
    .single()
  if (error) throw error
  return data as StrypeWebhook
}

export async function deleteWebhook(id: string): Promise<void> {
  const { error } = await supabase.from('strype_webhooks').delete().eq('id', id)
  if (error) throw error
}

export async function retryEvent(id: string): Promise<StrypeEventLog> {
  const { data, error } = await supabase.rpc('strype_retry_event', { p_event_id: id })
  if (error) throw error
  return data as StrypeEventLog
}

// ---------------------------------------------------------------------------
// Cobranças (Edge Function → fallback RPC sandbox)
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
}

export interface ChargeResult {
  transaction: StrypeTransaction
  adapter?: string
  sandbox?: boolean
}

async function createChargeDirect(input: CreateChargeInput): Promise<ChargeResult> {
  const { data, error } = await supabase.rpc('strype_create_charge', {
    p_company_id: input.company_id ?? null,
    p_amount: input.amount ?? null,
    p_method: input.method ?? 'pix',
    p_description: input.description ?? null,
    p_customer_name: input.customer_name ?? null,
    p_customer_email: input.customer_email ?? null,
    p_customer_phone: input.customer_phone ?? null,
    p_customer_cep: input.customer_cep ?? null,
    p_shipping_address: input.shipping_address ?? null,
    p_idempotency_key: input.idempotency_key ?? null,
    p_metadata: {},
    p_checkout_token: input.checkout_token ?? null,
  })
  if (error) throw error
  let transaction = data as StrypeTransaction

  if (transaction.status === 'created') {
    const { data: procData, error: procError } = await supabase.rpc('strype_mark_processing', {
      p_transaction_id: transaction.id,
      p_provider: 'sandbox',
      p_provider_reference: sandboxRef('ch'),
      p_checkout_token: input.checkout_token ?? null,
    })
    if (procError) throw procError
    transaction = procData as StrypeTransaction
  }

  if (input.auto_confirm !== false && transaction.method === 'card' && transaction.status === 'processing') {
    return confirmChargeDirect({
      transaction_id: input.checkout_token ? undefined : transaction.id,
      checkout_token: input.checkout_token,
      outcome: input.simulate === 'decline' ? 'failed' : 'approved',
      simulate: input.simulate,
      card: input.card,
    })
  }

  return { transaction, adapter: 'sandbox', sandbox: true }
}

export async function createCharge(input: CreateChargeInput): Promise<ChargeResult> {
  try {
    const res = await invokeFunction<ChargeResult>('strype-create-charge', {
      ...input,
      idempotency_key: input.idempotency_key ?? newIdempotencyKey(input.checkout_token ? 'checkout' : 'charge'),
    })
    return res
  } catch (e) {
    if (!isFunctionUnavailable(e)) throw e
    return createChargeDirect(input)
  }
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

async function confirmChargeDirect(input: ConfirmChargeInput): Promise<ChargeResult> {
  const declined =
    input.outcome === 'failed' ||
    input.simulate === 'decline' ||
    input.card?.last4 === '0000'
  const { data, error } = await supabase.rpc('strype_confirm_charge', {
    p_transaction_id: input.transaction_id ?? null,
    p_outcome: declined ? 'failed' : 'approved',
    p_failure_reason: declined ? input.failure_reason ?? 'Pagamento recusado (simulação sandbox)' : null,
    p_checkout_token: input.checkout_token ?? null,
    p_provider_reference: sandboxRef('cf'),
    p_method: input.method ?? null,
    p_card_token: input.card?.token ?? null,
    p_card_brand: input.card?.brand ?? null,
    p_card_last4: input.card?.last4 ?? null,
  })
  if (error) throw error
  return { transaction: data as StrypeTransaction, adapter: 'sandbox', sandbox: true }
}

export async function confirmCharge(input: ConfirmChargeInput): Promise<ChargeResult> {
  try {
    const res = await invokeFunction<ChargeResult>('strype-confirm-charge', input)
    return res
  } catch (e) {
    if (!isFunctionUnavailable(e)) throw e
    return confirmChargeDirect(input)
  }
}

export async function refundTransaction(
  transactionId: string,
  reason: string | null,
): Promise<ChargeResult> {
  try {
    const res = await invokeFunction<ChargeResult>('strype-refund', {
      transaction_id: transactionId,
      reason,
    })
    return res
  } catch (e) {
    if (!isFunctionUnavailable(e)) throw e
    const { data, error } = await supabase.rpc('strype_refund', {
      p_transaction_id: transactionId,
      p_reason: reason,
      p_provider_reference: sandboxRef('rf'),
    })
    if (error) throw error
    return { transaction: data as StrypeTransaction, adapter: 'sandbox', sandbox: true }
  }
}

export interface RequestPayoutInput {
  company_id: string
  amount: number
  pix_key?: string | null
  idempotency_key?: string
  simulate?: 'approve' | 'fail'
}

async function requestPayoutDirect(input: RequestPayoutInput): Promise<StrypePayout> {
  const { data, error } = await supabase.rpc('strype_request_payout', {
    p_company_id: input.company_id,
    p_amount: input.amount,
    p_pix_key: input.pix_key ?? null,
    p_idempotency_key: input.idempotency_key ?? newIdempotencyKey('payout'),
  })
  if (error) throw error
  let payout = data as StrypePayout
  if (payout.status === 'requested' || payout.status === 'processing') {
    const failed = input.simulate === 'fail' || /falha/i.test(payout.pix_key ?? '')
    const { data: done, error: doneError } = await supabase.rpc('strype_complete_payout', {
      p_payout_id: payout.id,
      p_success: !failed,
      p_provider_reference: sandboxRef('po'),
      p_failure_reason: failed ? 'Repasse recusado pelo banco liquidante (sandbox)' : null,
    })
    if (doneError) throw doneError
    payout = done as StrypePayout
  }
  return payout
}

export async function requestPayout(input: RequestPayoutInput): Promise<StrypePayout> {
  const idempotencyKey = input.idempotency_key ?? newIdempotencyKey('payout')
  try {
    const res = await invokeFunction<{ payout: StrypePayout }>('strype-request-payout', {
      ...input,
      idempotency_key: idempotencyKey,
    })
    return res.payout
  } catch (e) {
    if (!isFunctionUnavailable(e)) throw e
    return requestPayoutDirect({ ...input, idempotency_key: idempotencyKey })
  }
}

// ---------------------------------------------------------------------------
// Checkout público
// ---------------------------------------------------------------------------
export async function getCheckout(token: string): Promise<StrypeCheckoutInfo | null> {
  const { data, error } = await supabase.rpc('strype_get_checkout', { p_token: token })
  if (error) throw error
  return (data as StrypeCheckoutInfo | null) ?? null
}

export function checkoutUrl(token: string): string {
  const base = window.location.href.split('#')[0]
  return `${base}#/checkout/${token}`
}
