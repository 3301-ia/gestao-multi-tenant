import { supabase } from '../../lib/supabase'
import type {
  DropshipOrder,
  DropshipStatus,
  ImportedOffer,
  SourcingOffer,
  SourcingSearchResult,
  SourcingSyncResult,
} from '../../lib/types'

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error)
}

/** Edge Function não publicada? Então seguimos pelo caminho RPC (sandbox). */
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

/**
 * Preço sugerido = (custo + frete) / (1 - taxa Strype% - margem desejada%).
 * Mesma fórmula do orchestrator da Edge Function.
 */
export function priceOffer(
  offer: SourcingOffer,
  feePercent: number,
  desiredMargin: number,
): SourcingOffer {
  const totalCost = round2(Math.max(Number(offer.cost_price), 0) + Math.max(Number(offer.shipping_cost), 0))
  const fee = clamp(feePercent, 0, 90)
  const margin = clamp(desiredMargin, 0, Math.max(94 - fee, 0))
  const denom = Math.max(1 - (fee + margin) / 100, 0.05)
  const suggestedPrice = round2(totalCost / denom)
  const feeAmount = round2((suggestedPrice * fee) / 100)
  const profit = round2(suggestedPrice - feeAmount - totalCost)
  return {
    ...offer,
    total_cost: totalCost,
    suggested_price: suggestedPrice,
    fee_amount: feeAmount,
    profit,
    margin_percent: suggestedPrice > 0 ? round2((profit / suggestedPrice) * 100) : 0,
    roi_percent: totalCost > 0 ? round2((profit / totalCost) * 100) : 0,
  }
}

export interface SourcingFilters {
  free_shipping?: boolean
  min_price?: number | null
  max_price?: number | null
  min_margin?: number | null
  min_reputation?: number | null
}

export type SourcingSort = 'margin' | 'price' | 'reputation' | 'cost'

export function rankOffers(
  offers: SourcingOffer[],
  filters: SourcingFilters,
  sort: SourcingSort,
): SourcingOffer[] {
  let result = offers
  if (filters.free_shipping) result = result.filter((o) => o.free_shipping)
  if (typeof filters.min_price === 'number' && Number.isFinite(filters.min_price)) {
    result = result.filter((o) => (o.suggested_price ?? 0) >= (filters.min_price as number))
  }
  if (typeof filters.max_price === 'number' && Number.isFinite(filters.max_price)) {
    result = result.filter((o) => (o.suggested_price ?? 0) <= (filters.max_price as number))
  }
  if (typeof filters.min_margin === 'number' && Number.isFinite(filters.min_margin)) {
    result = result.filter((o) => (o.margin_percent ?? 0) >= (filters.min_margin as number))
  }
  if (typeof filters.min_reputation === 'number' && Number.isFinite(filters.min_reputation)) {
    result = result.filter((o) => (o.seller_reputation ?? 0) >= (filters.min_reputation as number))
  }
  const sorted = [...result]
  if (sort === 'price') sorted.sort((a, b) => (a.suggested_price ?? 0) - (b.suggested_price ?? 0))
  else if (sort === 'reputation') sorted.sort((a, b) => (b.seller_reputation ?? 0) - (a.seller_reputation ?? 0))
  else if (sort === 'cost') sorted.sort((a, b) => (a.total_cost ?? 0) - (b.total_cost ?? 0))
  else sorted.sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0) || (b.roi_percent ?? 0) - (a.roi_percent ?? 0))
  return sorted
}

export interface SearchOffersInput {
  company_id: string
  query: string
  margin_percent?: number
  limit?: number
  filters?: SourcingFilters
  sort?: SourcingSort
}

async function fallbackSearch(input: SearchOffersInput): Promise<SourcingSearchResult> {
  const margin = clamp(Number(input.margin_percent ?? 40), 0, 90)
  const limit = clamp(Number(input.limit ?? 12), 1, 30)
  const { data: ctx, error: ctxError } = await supabase.rpc('sourcing_company_context', {
    p_company_id: input.company_id,
  })
  if (ctxError) throw ctxError
  const feePercent = Number((ctx as { platform_fee_percent?: number } | null)?.platform_fee_percent ?? 4.99)

  const { data, error } = await supabase.rpc('sourcing_sandbox_search', {
    p_company_id: input.company_id,
    p_query: input.query,
    p_limit: limit,
  })
  if (error) throw error
  const raw = ((data as SourcingOffer[] | null) ?? [])
  const priced = raw.map((o) => priceOffer(o, feePercent, margin))
  const ranked = rankOffers(priced, input.filters ?? {}, input.sort ?? 'margin')

  try {
    await supabase.rpc('sourcing_record_offers', {
      p_company_id: input.company_id,
      p_offers: raw,
    })
  } catch {
    // registro histórico é best effort
  }

  return {
    query: input.query,
    provider: 'sandbox',
    fallback: true,
    fee_percent: feePercent,
    margin_percent: margin,
    sort: input.sort ?? 'margin',
    count: ranked.length,
    offers: ranked,
    generated_at: new Date().toISOString(),
  }
}

export async function searchOffers(input: SearchOffersInput): Promise<SourcingSearchResult> {
  try {
    return await invokeFunction<SourcingSearchResult>('sourcing-search', {
      company_id: input.company_id,
      query: input.query,
      margin_percent: input.margin_percent ?? 40,
      limit: input.limit ?? 12,
      filters: input.filters ?? {},
      sort: input.sort ?? 'margin',
    })
  } catch (error) {
    if (!isFunctionUnavailable(error)) throw error
    return fallbackSearch(input)
  }
}

export interface ImportOfferResult {
  catalog_id: string
  created: boolean
  name: string
  price: number
  cost_price: number
  markup_percent: number
  auto_sync_price: boolean
  fulfillment_type: string
  active: boolean
  supplier_id: string | null
}

export async function importOffer(
  companyId: string,
  offer: SourcingOffer,
  markupPercent: number,
  autoSyncPrice: boolean,
): Promise<ImportOfferResult> {
  const { data, error } = await supabase.rpc('sourcing_import_offer', {
    p_company_id: companyId,
    p_offer: { ...offer, auto_sync_price: autoSyncPrice },
    p_markup_percent: markupPercent,
    p_publish: true,
  })
  if (error) throw error
  return data as ImportOfferResult
}

export async function listImportedOffers(companyId: string): Promise<ImportedOffer[]> {
  const { data, error } = await supabase
    .from('totem_catalog')
    .select(
      'id, name, category, image_url, price, cost_price, markup_percent, auto_sync_price, active, sync_alert, sync_alert_at, last_price_sync_at, supplier_external_id, fulfillment_type',
    )
    .eq('company_id', companyId)
    .eq('fulfillment_type', 'dropshipping')
    .order('name')
  if (error) throw error
  return (data ?? []) as ImportedOffer[]
}

export async function syncPrices(companyId: string): Promise<SourcingSyncResult> {
  try {
    return await invokeFunction<SourcingSyncResult>('sourcing-sync-prices', {
      company_id: companyId,
    })
  } catch (error) {
    if (!isFunctionUnavailable(error)) throw error
    const { data, error: rpcError } = await supabase.rpc('sourcing_sandbox_sync', {
      p_company_id: companyId,
    })
    if (rpcError) throw rpcError
    const summary = (data ?? {}) as Record<string, unknown>
    return {
      provider: 'sandbox',
      fallback: true,
      checked: Number(summary.checked ?? 0),
      changed: Number(summary.changed ?? 0),
      repriced: Number(summary.repriced ?? 0),
      alerts: Number(summary.alerts ?? 0),
      paused: Number(summary.paused ?? 0),
      generated_at: new Date().toISOString(),
    }
  }
}

// ---------------------------------------------------------------------------
// Pedidos de dropshipping
// ---------------------------------------------------------------------------
export async function listDropshipOrders(
  companyId: string,
  limit = 100,
): Promise<DropshipOrder[]> {
  const { data, error } = await supabase.rpc('list_dropship_orders', {
    p_company_id: companyId,
    p_limit: limit,
  })
  if (error) throw error
  return ((data as DropshipOrder[] | null) ?? []) as DropshipOrder[]
}

export async function updateDropshipOrder(
  orderId: string,
  status: DropshipStatus,
  trackingCode?: string | null,
  carrier?: string | null,
  notes?: string | null,
): Promise<void> {
  const { error } = await supabase.rpc('dropship_update_order', {
    p_order_id: orderId,
    p_status: status,
    p_tracking_code: trackingCode ?? null,
    p_carrier: carrier ?? null,
    p_notes: notes ?? null,
  })
  if (error) throw error
}

export async function setDropshipTracking(
  orderId: string,
  trackingCode: string,
  carrier?: string | null,
): Promise<void> {
  const { error } = await supabase.rpc('dropship_set_tracking', {
    p_order_id: orderId,
    p_tracking_code: trackingCode,
    p_carrier: carrier ?? null,
  })
  if (error) throw error
}

export async function paySupplier(orderId: string): Promise<void> {
  const { error } = await supabase.rpc('dropship_pay_supplier', {
    p_order_id: orderId,
  })
  if (error) throw error
}
