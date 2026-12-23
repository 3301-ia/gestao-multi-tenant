import { supabase } from '../../lib/supabase'
import { conglomeradoRequest } from '../../lib/conglomerado/client'
import {
  listDropshipOrders as apiListDropshipOrders,
  listOffers as apiListOffers,
  paySupplier as apiPaySupplier,
  searchOffers as apiSearchOffers,
  setDropshipTracking as apiSetDropshipTracking,
  syncPrices as apiSyncPrices,
  updateDropshipOrder as apiUpdateDropshipOrder,
} from '../../lib/conglomerado/resources/sourcing'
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

/**
 * Preço sugerido = (custo + frete) / (1 - taxa Strype% - margem desejada%).
 * Usado pelo simulador em tempo real; o motor no conglomerado usa a mesma fórmula.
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

/** Busca de ofertas no motor do conglomerado (adapters Mercado Livre/sandbox). */
export async function searchOffers(input: SearchOffersInput): Promise<SourcingSearchResult> {
  return apiSearchOffers(input.company_id, {
    query: input.query,
    margin_percent: input.margin_percent ?? 40,
    limit: input.limit ?? 12,
    filters: input.filters ?? {},
    sort: input.sort ?? 'margin',
  })
}

function normalizeTokens(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1)
}

/**
 * Busca primeiro no catálogo local de ofertas do tenant (já capturadas), sem
 * depender de APIs externas nem de cold start de adapters.
 */
export async function searchLocalOffers(
  companyId: string,
  query: string,
  marginPercent: number,
  feePercent = 4.99,
  limit = 24,
): Promise<SourcingSearchResult> {
  const stored = await apiListOffers(companyId, 300)
  const tokens = normalizeTokens(query)
  const matched = stored
    .filter((row) => {
      if (!row.active) return false
      if (tokens.length === 0) return true
      const haystack = normalizeTokens([row.title, row.category ?? '', row.seller_nickname ?? '', row.origin].join(' '))
      return tokens.every((token) => haystack.some((word) => word.includes(token)))
    })
    .slice(0, limit)
    .map((row) =>
      priceOffer(
        {
          external_id: row.external_id,
          origin: (row.origin || 'sandbox') as SourcingOffer['origin'],
          title: row.title,
          category: row.category,
          image_url: row.image_url,
          permalink: row.permalink,
          sku: row.sku,
          cost_price: Number(row.cost_price),
          shipping_cost: 0,
          free_shipping: false,
          seller_nickname: row.seller_nickname,
          seller_reputation: row.seller_reputation == null ? undefined : Number(row.seller_reputation),
          available_quantity: row.available_quantity,
          currency: row.currency,
        },
        feePercent,
        marginPercent,
      ),
    )

  return {
    query,
    provider: 'catalogo_local',
    fallback: false,
    fee_percent: feePercent,
    margin_percent: marginPercent,
    sort: 'margin',
    count: matched.length,
    offers: matched,
    generated_at: new Date().toISOString(),
  }
}

export interface DiscoverLiveSummary {
  run_id: string
  status: string
  offers_found: number
  products_created: number
  products_updated: number
  adapters: Array<{ adapter: string; status: string; offers: number; error: string | null }>
}

interface DiscoveryItem {
  name: string
  sector?: string | null
  category_label?: string | null
  image_url?: string | null
  best_offer?: {
    origin?: string | null
    external_id?: string | null
    title?: string | null
    url?: string | null
    image_url?: string | null
    price?: number | null
    shipping_cost?: number | null
    seller_name?: string | null
    reputation?: number | null
    stock_quantity?: number | null
    is_sandbox?: boolean | null
  } | null
}

/** Dispara captura ao vivo (/v1/sourcing/discover) e devolve ofertas prontas para o radar. */
export async function discoverLiveOffers(
  companyId: string,
  query: string,
  marginPercent: number,
  feePercent = 4.99,
  limit = 24,
): Promise<{ result: SourcingSearchResult; summary: DiscoverLiveSummary }> {
  const raw = await conglomeradoRequest<{
    run_id: string
    status: string
    offers_found: number
    products_created: number
    products_updated: number
    adapters: Array<{ adapter: string; status: string; offers: number; error: string | null }>
    items: DiscoveryItem[]
  }>(companyId, '/v1/sourcing/discover', {
    method: 'POST',
    body: { query, limit: Math.min(Math.max(limit, 2), 40) },
  })

  const offers = raw.items
    .filter((item) => Boolean(item.best_offer))
    .map((item) => {
      const best = item.best_offer!
      return priceOffer(
        {
          external_id: best.external_id ?? item.name,
          origin: (best.origin ?? 'sandbox') as SourcingOffer['origin'],
          title: best.title ?? item.name,
          category: item.category_label ?? item.sector ?? null,
          image_url: best.image_url ?? item.image_url ?? null,
          permalink: best.url ?? null,
          sku: null,
          cost_price: Number(best.price ?? 0),
          shipping_cost: Number(best.shipping_cost ?? 0),
          free_shipping: Number(best.shipping_cost ?? 0) === 0,
          seller_nickname: best.seller_name ?? null,
          seller_reputation: best.reputation == null ? undefined : Number(best.reputation),
          available_quantity: best.stock_quantity == null ? null : Number(best.stock_quantity),
          currency: 'BRL',
        },
        feePercent,
        marginPercent,
      )
    })

  return {
    summary: {
      run_id: raw.run_id,
      status: raw.status,
      offers_found: raw.offers_found,
      products_created: raw.products_created,
      products_updated: raw.products_updated,
      adapters: raw.adapters,
    },
    result: {
      query,
      provider: 'captura_ao_vivo',
      fallback: false,
      fee_percent: feePercent,
      margin_percent: marginPercent,
      sort: 'margin',
      count: offers.length,
      offers,
      generated_at: new Date().toISOString(),
    },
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

/**
 * Importação em 1 clique: publica a oferta no catálogo do Totem/Checkout.
 * O catálogo é operação do SaaS; custo/markup seguem para o motor no
 * conglomerado, que revalida preço e disponibilidade em `sourcing-sync-prices`.
 */
export async function importOffer(
  companyId: string,
  offer: SourcingOffer,
  markupPercent: number,
  autoSyncPrice: boolean,
): Promise<ImportOfferResult> {
  const cost = round2(Math.max(Number(offer.cost_price), 0))
  const suggested =
    Number(offer.suggested_price) > 0
      ? round2(Number(offer.suggested_price))
      : round2((cost + Math.max(Number(offer.shipping_cost), 0)) / Math.max(1 - markupPercent / 100, 0.05))
  const payload = {
    company_id: companyId,
    source_type: 'manual' as const,
    name: offer.title,
    category: offer.category ?? 'Ofertas',
    price: suggested,
    image_url: offer.image_url ?? null,
    active: true,
    fulfillment_type: 'dropshipping' as const,
    supplier_external_id: offer.seller_external_id ?? null,
    cost_price: cost,
    markup_percent: markupPercent,
    auto_sync_price: autoSyncPrice,
    offer_url: offer.permalink ?? null,
    offer_origin: offer.origin,
  }

  const existing = await supabase
    .from('totem_catalog')
    .select('id')
    .eq('company_id', companyId)
    .eq('fulfillment_type', 'dropshipping')
    .eq('name', offer.title)
    .limit(1)
    .maybeSingle()

  if (existing.error) throw existing.error

  if (existing.data?.id) {
    const { data, error } = await supabase
      .from('totem_catalog')
      .update({
        price: suggested,
        cost_price: cost,
        markup_percent: markupPercent,
        auto_sync_price: autoSyncPrice,
        image_url: payload.image_url,
        offer_url: payload.offer_url,
        offer_origin: payload.offer_origin,
        supplier_external_id: payload.supplier_external_id,
        active: true,
        sync_alert: null,
        sync_alert_at: null,
      })
      .eq('id', existing.data.id)
      .select('id, name, price, cost_price, markup_percent, auto_sync_price, fulfillment_type, active, supplier_id')
      .single()
    if (error) throw error
    return {
      catalog_id: data.id as string,
      created: false,
      name: data.name as string,
      price: Number(data.price),
      cost_price: Number(data.cost_price ?? cost),
      markup_percent: Number(data.markup_percent ?? markupPercent),
      auto_sync_price: Boolean(data.auto_sync_price),
      fulfillment_type: String(data.fulfillment_type),
      active: Boolean(data.active),
      supplier_id: (data.supplier_id as string | null) ?? null,
    }
  }

  const { data, error } = await supabase
    .from('totem_catalog')
    .insert(payload)
    .select('id, name, price, cost_price, markup_percent, auto_sync_price, fulfillment_type, active, supplier_id')
    .single()
  if (error) throw error
  return {
    catalog_id: data.id as string,
    created: true,
    name: data.name as string,
    price: Number(data.price),
    cost_price: Number(data.cost_price ?? cost),
    markup_percent: Number(data.markup_percent ?? markupPercent),
    auto_sync_price: Boolean(data.auto_sync_price),
    fulfillment_type: String(data.fulfillment_type),
    active: Boolean(data.active),
    supplier_id: (data.supplier_id as string | null) ?? null,
  }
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

/**
 * Revalida preço e disponibilidade no conglomerado e aplica o resultado no
 * catálogo: repreça itens com `auto_sync_price`, pausa indisponíveis/margem
 * negativa e sinaliza alertas de margem apertada.
 */
export async function syncPrices(companyId: string): Promise<SourcingSyncResult> {
  const { data: rows, error } = await supabase
    .from('totem_catalog')
    .select('id, price, markup_percent, auto_sync_price, supplier_external_id')
    .eq('company_id', companyId)
    .eq('fulfillment_type', 'dropshipping')
    .eq('active', true)
  if (error) throw error

  const catalog = (rows ?? []) as Array<{
    id: string
    price: number
    markup_percent: number | null
    auto_sync_price: boolean
    supplier_external_id: string | null
  }>
  const items = catalog
    .filter((row) => Boolean(row.supplier_external_id))
    .map((row) => ({
      product_id: row.id,
      external_id: row.supplier_external_id as string,
      sale_price: Number(row.price),
      markup_percent: row.markup_percent == null ? null : Number(row.markup_percent),
      auto_sync_price: Boolean(row.auto_sync_price),
    }))

  if (items.length === 0) {
    return {
      provider: 'sandbox',
      fallback: false,
      checked: 0,
      changed: 0,
      repriced: 0,
      alerts: 0,
      paused: 0,
      generated_at: new Date().toISOString(),
    }
  }

  const summary = await apiSyncPrices(companyId, items)
  const now = new Date().toISOString()

  for (const result of summary.items ?? []) {
    const patch: Record<string, unknown> = {
      cost_price: result.cost_price,
      last_price_sync_at: now,
    }
    if (result.action === 'repriced' && result.new_price != null) {
      patch.price = result.new_price
      patch.sync_alert = null
      patch.sync_alert_at = null
    } else if (result.action === 'unavailable') {
      patch.active = false
      patch.sync_alert = 'Oferta indisponível no fornecedor — item pausado'
      patch.sync_alert_at = now
    } else if (result.action === 'paused') {
      patch.active = false
      patch.sync_alert = `Margem negativa (${result.margin_percent}%) — item pausado`
      patch.sync_alert_at = now
    } else if (result.action === 'alert') {
      patch.sync_alert = `Margem apertada: ${result.margin_percent}% após mudança de custo`
      patch.sync_alert_at = now
    } else {
      patch.sync_alert = null
      patch.sync_alert_at = null
    }
    const { error: updateError } = await supabase.from('totem_catalog').update(patch).eq('id', result.product_id)
    if (updateError) throw updateError
  }

  return {
    provider: summary.provider,
    fallback: summary.fallback,
    checked: summary.checked,
    changed: summary.changed,
    repriced: summary.repriced,
    alerts: summary.alerts,
    paused: summary.paused,
    generated_at: summary.generated_at,
  }
}

// ---------------------------------------------------------------------------
// Pedidos de dropshipping (API do conglomerado)
// ---------------------------------------------------------------------------
export async function listDropshipOrders(companyId: string, limit = 100): Promise<DropshipOrder[]> {
  return apiListDropshipOrders(companyId, limit)
}

export async function updateDropshipOrder(
  companyId: string,
  orderId: string,
  status: DropshipStatus,
  trackingCode?: string | null,
  carrier?: string | null,
  notes?: string | null,
): Promise<void> {
  await apiUpdateDropshipOrder(companyId, orderId, {
    status,
    tracking_code: trackingCode ?? null,
    carrier: carrier ?? null,
    notes: notes ?? null,
  })
}

export async function setDropshipTracking(
  companyId: string,
  orderId: string,
  trackingCode: string,
  carrier?: string | null,
): Promise<void> {
  await apiSetDropshipTracking(companyId, orderId, trackingCode, carrier ?? null)
}

export async function paySupplier(companyId: string, orderId: string): Promise<void> {
  await apiPaySupplier(companyId, orderId)
}
