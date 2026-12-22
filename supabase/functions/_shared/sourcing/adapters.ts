// Sourcing — Adapters de busca e revalidação de preços.
//
//   MercadoLivreAdapter : API pública /sites/MLB/search (credenciais via Secrets)
//   SandboxSourcingAdapter : fallback determinístico quando há limite/erro
//
// Para plugar outro fornecedor (atacado, distribuidor etc.), implemente
// SourcingAdapter e registre em resolveSourcingAdapter.

import type { PriceUpdate, SourcingOffer } from './types.ts'

export interface SourcingAdapter {
  name: string
  search(query: string, limit: number): Promise<SourcingOffer[]>
  fetchPrices(
    offers: Array<{
      external_id: string
      origin?: string
      cost_price: number
      shipping_cost: number
      available_quantity?: number | null
    }>,
  ): Promise<PriceUpdate[]>
}

const ML_API = 'https://api.mercadolibre.com'

function mlToken(): string {
  return (
    Deno.env.get('MERCADOLIVRE_ACCESS_TOKEN') ??
    Deno.env.get('ML_ACCESS_TOKEN') ??
    ''
  ).trim()
}

function reputationFromSeller(seller: Record<string, unknown> | undefined): number {
  const rep = (seller?.seller_reputation ?? {}) as Record<string, unknown>
  const status = String(rep.power_seller_status ?? '').toLowerCase()
  if (status === 'platinum') return 95
  if (status === 'gold') return 85
  if (status === 'silver') return 75
  const level = Number(rep.level_id ?? 0)
  if (level >= 4) return 82
  if (level === 3) return 72
  if (level === 2) return 62
  return 55
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Adapter real do Mercado Livre.
 * Usa MERCADOLIVRE_ACCESS_TOKEN (Secret) quando disponível; sem token a API
 * pode responder 401/429 — o orchestrator faz fallback para o sandbox.
 */
export const mercadoLivreAdapter: SourcingAdapter = {
  name: 'mercadolivre',

  async search(query: string, limit: number): Promise<SourcingOffer[]> {
    const size = Math.max(1, Math.min(limit, 50))
    const url = `${ML_API}/sites/MLB/search?q=${encodeURIComponent(query)}&limit=${size}`
    const headers: Record<string, string> = { Accept: 'application/json' }
    const token = mlToken()
    if (token) headers.Authorization = `Bearer ${token}`

    const res = await fetch(url, { headers })
    if (!res.ok) {
      throw new Error(`Mercado Livre respondeu ${res.status}`)
    }
    const payload = (await res.json()) as { results?: Array<Record<string, unknown>> }
    const results = payload.results ?? []

    return results.map((item) => {
      const shipping = (item.shipping ?? {}) as Record<string, unknown>
      const free = Boolean(shipping.free_shipping)
      const shippingCost = free ? 0 : asNumber(shipping.cost, 19.9) || 19.9
      const seller = (item.seller ?? {}) as Record<string, unknown>
      const sellerId = seller.id != null ? String(seller.id) : null
      return {
        external_id: String(item.id ?? ''),
        origin: 'mercado_livre' as const,
        title: String(item.title ?? 'Oferta'),
        category: item.category_id ? String(item.category_id) : null,
        image_url: item.thumbnail ? String(item.thumbnail).replace(/^http:/, 'https:') : null,
        permalink: item.permalink ? String(item.permalink) : null,
        sku: item.catalog_product_id ? String(item.catalog_product_id) : null,
        cost_price: asNumber(item.price, 0),
        shipping_cost: shippingCost,
        free_shipping: free,
        seller_external_id: sellerId,
        seller_nickname: seller.nickname ? String(seller.nickname) : null,
        seller_reputation: reputationFromSeller(seller),
        available_quantity: item.available_quantity != null ? asNumber(item.available_quantity, 0) : null,
        currency: String(item.currency_id ?? 'BRL'),
        raw: {
          condition: item.condition ?? null,
          logistic_type: shipping.logistic_type ?? null,
          sold_quantity: item.sold_quantity ?? null,
        },
      }
    }).filter((offer) => offer.external_id.length > 0)
  },

  async fetchPrices(offers): Promise<PriceUpdate[]> {
    const mlOffers = offers.filter((o) => (o.origin ?? 'mercado_livre') === 'mercado_livre')
    if (mlOffers.length === 0) return []
    const byId = new Map(mlOffers.map((o) => [o.external_id, o]))
    const updates: PriceUpdate[] = []
    const headers: Record<string, string> = { Accept: 'application/json' }
    const token = mlToken()
    if (token) headers.Authorization = `Bearer ${token}`

    // A API aceita até 20 ids por chamada em /items?ids=
    for (let i = 0; i < mlOffers.length; i += 20) {
      const chunk = mlOffers.slice(i, i + 20).map((o) => o.external_id)
      const res = await fetch(`${ML_API}/items?ids=${chunk.join(',')}`, { headers })
      if (!res.ok) {
        throw new Error(`Mercado Livre respondeu ${res.status}`)
      }
      const rows = (await res.json()) as Array<{
        code?: number
        body?: Record<string, unknown>
      }>
      for (const row of rows) {
        const body = row.body
        if (!body || row.code !== 200) continue
        const id = String(body.id ?? '')
        const current = byId.get(id)
        if (!current) continue
        const shipping = (body.shipping ?? {}) as Record<string, unknown>
        const free = shipping.free_shipping != null ? Boolean(shipping.free_shipping) : false
        updates.push({
          external_id: id,
          origin: 'mercado_livre',
          cost_price: asNumber(body.price, current.cost_price),
          shipping_cost: free ? 0 : asNumber(current.shipping_cost, 0),
          available_quantity: body.available_quantity != null
            ? asNumber(body.available_quantity, 0)
            : current.available_quantity ?? null,
          active: String(body.status ?? 'active') === 'active',
        })
      }
    }
    return updates
  },
}

// ---------------------------------------------------------------------------
// Sandbox determinístico
// ---------------------------------------------------------------------------
function hash(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

const MODELS = ['Pro', 'Plus', 'Max', 'Essential', 'Premium', 'Compact', 'Ultra', 'Lite']
const EDITIONS = ['Original', 'Importado', 'Kit 2un', 'Edição 2026']

export const sandboxSourcingAdapter: SourcingAdapter = {
  name: 'sandbox',

  async search(query: string, limit: number): Promise<SourcingOffer[]> {
    const size = Math.max(1, Math.min(limit, 30))
    const q = query.trim() || 'oferta'
    const offers: SourcingOffer[] = []
    for (let i = 1; i <= size; i += 1) {
      const seed = `${q.toLowerCase()}:${i}`
      const h1 = hash(seed)
      const h2 = hash(`${seed}:shipping`)
      const h0 = hash(`${seed}:id`)
      const cost = round2(18 + (h1 % 22000) / 100)
      const shipping = h2 % 3 === 0 ? 0 : round2(9 + (h2 % 2200) / 100)
      const externalId = `MLB${String((h0 % 900000000) + 100000000).padStart(9, '0')}`
      const title = `${q.charAt(0).toUpperCase()}${q.slice(1)} ${MODELS[h1 % MODELS.length]} · ${EDITIONS[h2 % EDITIONS.length]}`
      offers.push({
        external_id: externalId,
        origin: 'mercado_livre',
        title,
        category: 'Ofertas',
        image_url: null,
        permalink: `https://produto.mercadolivre.com.br/${externalId}`,
        sku: `SKU-${seed.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase()}`,
        cost_price: cost,
        shipping_cost: shipping,
        free_shipping: shipping === 0,
        seller_external_id: `SELLER${10000 + (h2 % 90000)}`,
        seller_nickname: `Vendedor ${seed.slice(0, 4).toUpperCase()}`,
        seller_reputation: 60 + (h2 % 41),
        available_quantity: 2 + (h1 % 40),
        currency: 'BRL',
        raw: { sandbox: true },
      })
    }
    return offers
  },

  async fetchPrices(offers): Promise<PriceUpdate[]> {
    const day = new Date().toISOString().slice(0, 10)
    return offers.map((offer) => {
      const h = hash(`${offer.external_id}:${day}`)
      const hAvail = hash(`${offer.external_id}:avail:${day}`)
      const multiplier = h % 3 === 0 ? 1.18 : h % 5 === 0 ? 0.95 : 1
      return {
        external_id: offer.external_id,
        origin: offer.origin ?? 'mercado_livre',
        cost_price: round2(offer.cost_price * multiplier),
        shipping_cost: offer.shipping_cost,
        available_quantity: hAvail % 13 === 0 ? 0 : offer.available_quantity ?? 10,
        active: hAvail % 13 !== 0,
      }
    })
  },
}

export function resolveSourcingAdapter(preferred?: string | null): SourcingAdapter {
  const name = (preferred ?? Deno.env.get('SOURCING_PROVIDER') ?? 'mercadolivre').toLowerCase()
  if (name === 'sandbox') return sandboxSourcingAdapter
  return mercadoLivreAdapter
}
