// Sourcing — Orchestrator: busca, precificação (custo + frete + taxa Strype +
// margem desejada) e revalidação de preços com fallback sandbox.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  resolveSourcingAdapter,
  sandboxSourcingAdapter,
  type SourcingAdapter,
} from './adapters.ts'
import type {
  PricedOffer,
  SearchFilters,
  SourcingOffer,
  SourcingSort,
  SyncCandidate,
} from './types.ts'

export function createSourcingClient(authHeader: string | null): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
  return createClient(url, anonKey, {
    global: authHeader ? { headers: { Authorization: authHeader } } : undefined,
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max)
}

/**
 * Preço sugerido = (custo + frete) / (1 - taxa Strype% - margem desejada%).
 * Garante que, após a taxa da plataforma, a margem líquida desejada sobre o
 * preço de venda seja preservada.
 */
export function priceOffer(
  offer: SourcingOffer,
  feePercent: number,
  desiredMargin: number,
): PricedOffer {
  const totalCost = round2(Math.max(offer.cost_price, 0) + Math.max(offer.shipping_cost, 0))
  const fee = clamp(feePercent, 0, 90)
  const margin = clamp(desiredMargin, 0, Math.max(94 - fee, 0))
  const denom = Math.max(1 - (fee + margin) / 100, 0.05)
  const suggestedPrice = round2(totalCost / denom)
  const feeAmount = round2(suggestedPrice * fee / 100)
  const profit = round2(suggestedPrice - feeAmount - totalCost)
  const marginPercent = suggestedPrice > 0 ? round2((profit / suggestedPrice) * 100) : 0
  const roiPercent = totalCost > 0 ? round2((profit / totalCost) * 100) : 0

  return {
    ...offer,
    total_cost: totalCost,
    suggested_price: suggestedPrice,
    fee_amount: feeAmount,
    profit,
    margin_percent: marginPercent,
    roi_percent: roiPercent,
  }
}

export function rankOffers(
  offers: PricedOffer[],
  filters: SearchFilters,
  sort: SourcingSort,
): PricedOffer[] {
  let result = offers
  if (filters.free_shipping) result = result.filter((o) => o.free_shipping)
  if (typeof filters.min_price === 'number' && Number.isFinite(filters.min_price)) {
    result = result.filter((o) => o.suggested_price >= (filters.min_price as number))
  }
  if (typeof filters.max_price === 'number' && Number.isFinite(filters.max_price)) {
    result = result.filter((o) => o.suggested_price <= (filters.max_price as number))
  }
  if (typeof filters.min_margin === 'number' && Number.isFinite(filters.min_margin)) {
    result = result.filter((o) => o.margin_percent >= (filters.min_margin as number))
  }
  if (typeof filters.min_reputation === 'number' && Number.isFinite(filters.min_reputation)) {
    result = result.filter((o) => (o.seller_reputation ?? 0) >= (filters.min_reputation as number))
  }

  const sorted = [...result]
  if (sort === 'price') {
    sorted.sort((a, b) => a.suggested_price - b.suggested_price)
  } else if (sort === 'reputation') {
    sorted.sort((a, b) => (b.seller_reputation ?? 0) - (a.seller_reputation ?? 0))
  } else if (sort === 'cost') {
    sorted.sort((a, b) => a.total_cost - b.total_cost)
  } else {
    // Melhor margem líquida (lucro por venda) e, no empate, maior ROI.
    sorted.sort((a, b) => b.profit - a.profit || b.roi_percent - a.roi_percent)
  }
  return sorted
}

async function runWithFallback<T>(
  primary: SourcingAdapter,
  action: (adapter: SourcingAdapter) => Promise<T>,
): Promise<{ data: T; adapter: string; fallback: boolean }> {
  try {
    const data = await action(primary)
    return { data, adapter: primary.name, fallback: false }
  } catch (_error) {
    const data = await action(sandboxSourcingAdapter)
    return { data, adapter: sandboxSourcingAdapter.name, fallback: true }
  }
}

export interface SearchInput {
  company_id: string
  query: string
  limit?: number
  margin_percent?: number
  filters?: SearchFilters
  sort?: SourcingSort
  provider?: string | null
}

export async function searchOffers(supabase: SupabaseClient, input: SearchInput) {
  const { data: ctx, error: ctxError } = await supabase.rpc('sourcing_company_context', {
    p_company_id: input.company_id,
  })
  if (ctxError) throw new Error(ctxError.message)
  const context = (ctx ?? {}) as Record<string, unknown>
  const feePercent = Number(context.platform_fee_percent ?? 4.99)
  const margin = clamp(Number(input.margin_percent ?? 40), 0, 90)
  const limit = clamp(Number(input.limit ?? 12), 1, 30)

  const primary = resolveSourcingAdapter(input.provider)
  const run = await runWithFallback(primary, (adapter) => adapter.search(input.query, limit))

  const priced = run.data.map((offer) => priceOffer(offer, feePercent, margin))
  const ranked = rankOffers(priced, input.filters ?? {}, input.sort ?? 'margin')

  // Persiste as ofertas/fornecedores para revalidação posterior (best effort)
  try {
    await supabase.rpc('sourcing_record_offers', {
      p_company_id: input.company_id,
      p_offers: run.data,
    })
  } catch (_error) {
    // A busca não deve falhar por causa do registro histórico.
  }

  return {
    query: input.query,
    provider: run.adapter,
    fallback: run.fallback,
    fee_percent: feePercent,
    margin_percent: margin,
    sort: input.sort ?? 'margin',
    count: ranked.length,
    offers: ranked,
    generated_at: new Date().toISOString(),
  }
}

export interface SyncInput {
  company_id: string
  provider?: string | null
}

export async function syncPrices(supabase: SupabaseClient, input: SyncInput) {
  const { data, error } = await supabase.rpc('sourcing_sync_candidates', {
    p_company_id: input.company_id,
  })
  if (error) throw new Error(error.message)
  const candidates = ((data ?? []) as SyncCandidate[]).filter((c) => c.external_id)

  if (candidates.length === 0) {
    return {
      provider: resolveSourcingAdapter(input.provider).name,
      fallback: false,
      checked: 0,
      changed: 0,
      repriced: 0,
      alerts: 0,
      paused: 0,
      items: [],
      generated_at: new Date().toISOString(),
    }
  }

  const primary = resolveSourcingAdapter(input.provider)
  const run = await runWithFallback(primary, (adapter) => adapter.fetchPrices(candidates))

  const { data: summaryData, error: applyError } = await supabase.rpc(
    'sourcing_apply_price_sync',
    {
      p_company_id: input.company_id,
      p_results: run.data,
    },
  )
  if (applyError) throw new Error(applyError.message)
  const summary = (summaryData ?? {}) as Record<string, unknown>

  return {
    provider: run.adapter,
    fallback: run.fallback,
    checked: Number(summary.checked ?? 0),
    changed: Number(summary.changed ?? 0),
    repriced: Number(summary.repriced ?? 0),
    alerts: Number(summary.alerts ?? 0),
    paused: Number(summary.paused ?? 0),
    items: candidates.map((c) => ({
      catalog_id: c.offer_id,
      name: c.title,
      external_id: c.external_id,
      cost_price: c.cost_price,
      shipping_cost: c.shipping_cost,
    })),
    generated_at: new Date().toISOString(),
  }
}
