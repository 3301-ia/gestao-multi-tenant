import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { resolveStrypeAdapter, type StrypeAdapter } from './adapters.ts'
import type {
  ChargeInput,
  StrypePayout,
  StrypeTransaction,
} from './types.ts'

export interface StrypeContext {
  supabase: SupabaseClient
  adapter: StrypeAdapter
}

export interface StrypeUser {
  id: string
  email?: string | null
}

export function createStrypeClient(authHeader: string | null): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
  return createClient(url, anonKey, {
    global: authHeader ? { headers: { Authorization: authHeader } } : undefined,
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export async function getStrypeUser(
  supabase: SupabaseClient,
  authHeader: string | null,
): Promise<StrypeUser | null> {
  if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) return null
  const token = authHeader.slice(7).trim()
  // Chave anônima/publishable não é um usuário autenticado
  if (!token || token === Deno.env.get('SUPABASE_ANON_KEY')) return null
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) return null
  return { id: data.user.id, email: data.user.email }
}

function unwrap<T>(data: unknown, error: { message: string } | null, label: string): T {
  if (error) throw new Error(error.message || `Falha em ${label}`)
  return data as T
}

function normalizeOutcome(value: unknown): 'approved' | 'failed' | undefined {
  if (value === 'approved' || value === 'approve' || value === 'paid') return 'approved'
  if (value === 'failed' || value === 'decline' || value === 'declined' || value === 'refused') {
    return 'failed'
  }
  return undefined
}

/**
 * Strype Orchestrator — núcleo de execução.
 *
 * Responsabilidades:
 *  1. Chamar o adapter da conta (sandbox ou liquidante real) para simular/executar.
 *  2. Persistir o resultado exclusivamente via RPCs transacionais do banco
 *     (ledger de dupla entrada, split, repasse, eventos e expedição).
 *  3. Garantir idempotência ponta a ponta (chave por empresa nas RPCs).
 */
export const StrypeOrchestrator = {
  /**
   * Cria uma cobrança (Pix, Cartão ou Link de Pagamento) ou prepara a
   * cobrança de um link existente durante o checkout público.
   */
  async createCharge(ctx: StrypeContext, input: ChargeInput) {
    const { data, error } = await ctx.supabase.rpc('strype_create_charge', {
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
      p_metadata: input.metadata ?? {},
      p_checkout_token: input.checkout_token ?? null,
    })
    let transaction = unwrap<StrypeTransaction>(data, error, 'strype_create_charge')

    if (transaction.status !== 'created') {
      return { transaction, adapter: ctx.adapter.name }
    }

    // Passa pelo adapter para obter a referência do provedor
    const chargeResult = await ctx.adapter.createCharge({
      amount: Number(transaction.amount),
      method: transaction.method,
      description: transaction.description,
      customer: {
        name: transaction.customer_name,
        email: transaction.customer_email,
        phone: transaction.customer_phone,
      },
      card: input.card,
    })

    if (chargeResult.status === 'failed') {
      const { data: failedData, error: failedError } = await ctx.supabase.rpc(
        'strype_confirm_charge',
        {
          p_transaction_id: transaction.id,
          p_outcome: 'failed',
          p_failure_reason: chargeResult.failure_reason ?? 'Cobrança recusada na criação',
          p_checkout_token: input.checkout_token ?? null,
          p_provider_reference: chargeResult.provider_reference,
        },
      )
      return {
        transaction: unwrap<StrypeTransaction>(failedData, failedError, 'strype_confirm_charge'),
        adapter: ctx.adapter.name,
      }
    }

    const { data: procData, error: procError } = await ctx.supabase.rpc('strype_mark_processing', {
      p_transaction_id: transaction.id,
      p_provider: ctx.adapter.name,
      p_provider_reference: chargeResult.provider_reference,
      p_checkout_token: input.checkout_token ?? null,
    })
    transaction = unwrap<StrypeTransaction>(procData, procError, 'strype_mark_processing')

    // Cartão com confirmação automática (checkout em uma etapa)
    const autoConfirm = input.auto_confirm !== false
    if (
      autoConfirm &&
      transaction.method === 'card' &&
      (transaction.status === 'created' || transaction.status === 'processing')
    ) {
      const confirmResult = await ctx.adapter.confirmCharge({
        transaction_id: transaction.id,
        amount: Number(transaction.amount),
        method: 'card',
        card_last4: input.card?.last4 ?? transaction.card_last4 ?? null,
        simulate: input.simulate,
        outcome: input.simulate === 'decline' ? 'failed' : undefined,
      })
      const { data: confirmedData, error: confirmedError } = await ctx.supabase.rpc(
        'strype_confirm_charge',
        {
          p_transaction_id: transaction.id,
          p_outcome: confirmResult.approved ? 'approved' : 'failed',
          p_failure_reason: confirmResult.failure_reason ?? null,
          p_checkout_token: input.checkout_token ?? null,
          p_provider_reference: confirmResult.provider_reference,
          p_method: 'card',
          p_card_token: input.card?.token ?? null,
          p_card_brand: input.card?.brand ?? null,
          p_card_last4: input.card?.last4 ?? null,
        },
      )
      return {
        transaction: unwrap<StrypeTransaction>(
          confirmedData,
          confirmedError,
          'strype_confirm_charge',
        ),
        adapter: ctx.adapter.name,
      }
    }

    return { transaction, adapter: ctx.adapter.name }
  },

  /** Confirma (aprova/recusa) uma cobrança via adapter + RPC transacional. */
  async confirmCharge(
    ctx: StrypeContext,
    input: {
      transaction_id?: string
      checkout_token?: string
      outcome?: string
      simulate?: 'approve' | 'decline'
      failure_reason?: string | null
      method?: 'pix' | 'card'
      card?: { token?: string; brand?: string | null; last4?: string | null }
    },
  ) {
    let transaction: Partial<StrypeTransaction> | null = null

    // Checkout público usa o token (não exige sessão nem leitura da tabela)
    if (input.checkout_token) {
      const { data, error } = await ctx.supabase.rpc('strype_get_checkout', {
        p_token: input.checkout_token,
      })
      if (error) throw new Error(error.message)
      const checkout = data as Record<string, unknown> | null
      if (checkout) {
        transaction = {
          id: input.transaction_id,
          amount: Number(checkout.amount),
          method: checkout.method as StrypeTransaction['method'],
          status: checkout.status as StrypeTransaction['status'],
          checkout_token: String(checkout.token),
        }
      }
    } else if (input.transaction_id) {
      const { data, error } = await ctx.supabase
        .from('strype_transactions')
        .select('id, amount, method, status, card_last4, checkout_token, provider')
        .eq('id', input.transaction_id)
        .maybeSingle()
      if (error) throw new Error(error.message)
      transaction = data as Partial<StrypeTransaction> | null
    }

    if (!transaction) throw new Error('Cobrança não encontrada')

    const explicitOutcome = normalizeOutcome(input.outcome)
    const adapterResult = await ctx.adapter.confirmCharge({
      transaction_id: input.transaction_id ?? transaction.checkout_token ?? '',
      amount: Number(transaction.amount ?? 0),
      method: (input.method ?? transaction.method ?? 'pix') as StrypeTransaction['method'],
      card_last4: input.card?.last4 ?? transaction.card_last4 ?? null,
      simulate: input.simulate,
      outcome: explicitOutcome,
    })

    const { data, error } = await ctx.supabase.rpc('strype_confirm_charge', {
      p_transaction_id: input.transaction_id ?? null,
      p_outcome: adapterResult.approved ? 'approved' : 'failed',
      p_failure_reason:
        adapterResult.failure_reason ?? input.failure_reason ?? null,
      p_checkout_token: input.checkout_token ?? null,
      p_provider_reference: adapterResult.provider_reference,
      p_method: input.method ?? null,
      p_card_token: input.card?.token ?? null,
      p_card_brand: input.card?.brand ?? null,
      p_card_last4: input.card?.last4 ?? null,
    })

    return {
      transaction: unwrap<StrypeTransaction>(data, error, 'strype_confirm_charge'),
      adapter: ctx.adapter.name,
    }
  },

  /** Estorna uma cobrança aprovada via adapter + RPC (ledger reverso). */
  async refund(
    ctx: StrypeContext,
    input: { transaction_id: string; reason?: string | null },
  ) {
    const { data: txData, error: txError } = await ctx.supabase
      .from('strype_transactions')
      .select('id, amount, status')
      .eq('id', input.transaction_id)
      .maybeSingle()
    if (txError) throw new Error(txError.message)
    if (!txData) throw new Error('Cobrança não encontrada')

    const adapterResult = await ctx.adapter.refund({
      transaction_id: input.transaction_id,
      amount: Number(txData.amount),
      reason: input.reason ?? null,
    })

    if (!adapterResult.refunded) {
      throw new Error(adapterResult.failure_reason ?? 'Estorno recusado pelo provedor')
    }

    const { data, error } = await ctx.supabase.rpc('strype_refund', {
      p_transaction_id: input.transaction_id,
      p_reason: input.reason ?? null,
      p_provider_reference: adapterResult.provider_reference,
    })

    return {
      transaction: unwrap<StrypeTransaction>(data, error, 'strype_refund'),
      adapter: ctx.adapter.name,
    }
  },

  /** Solicita um repasse (reserva saldo no ledger) e executa no adapter. */
  async requestPayout(
    ctx: StrypeContext,
    input: {
      company_id: string
      amount: number
      pix_key?: string | null
      idempotency_key: string
      simulate?: 'approve' | 'fail'
    },
  ) {
    const { data, error } = await ctx.supabase.rpc('strype_request_payout', {
      p_company_id: input.company_id,
      p_amount: input.amount,
      p_pix_key: input.pix_key ?? null,
      p_idempotency_key: input.idempotency_key,
    })
    let payout = unwrap<StrypePayout>(data, error, 'strype_request_payout')

    if (payout.status !== 'requested' && payout.status !== 'processing') {
      return { payout, adapter: ctx.adapter.name }
    }

    const adapterResult = await ctx.adapter.payout({
      payout_id: payout.id,
      amount: Number(payout.amount),
      pix_key: payout.pix_key ?? input.pix_key ?? '',
      simulate: input.simulate,
    })

    if (adapterResult.mode === 'async') {
      // Liquidante real: repasse permanece na fila até a confirmação (webhook)
      return { payout, adapter: ctx.adapter.name }
    }

    const { data: doneData, error: doneError } = await ctx.supabase.rpc(
      'strype_complete_payout',
      {
        p_payout_id: payout.id,
        p_success: adapterResult.success,
        p_provider_reference: adapterResult.provider_reference ?? null,
        p_failure_reason: adapterResult.failure_reason ?? null,
      },
    )
    payout = unwrap<StrypePayout>(doneData, doneError, 'strype_complete_payout')

    return { payout, adapter: ctx.adapter.name }
  },
}

export function buildContext(
  supabase: SupabaseClient,
  provider?: string | null,
): StrypeContext {
  return { supabase, adapter: resolveStrypeAdapter(provider) }
}
