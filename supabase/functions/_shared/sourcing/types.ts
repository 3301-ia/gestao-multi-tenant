// Sourcing — tipos compartilhados entre adapters, orchestrator e endpoints.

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
}

export interface PricedOffer extends SourcingOffer {
  total_cost: number
  suggested_price: number
  fee_amount: number
  profit: number
  margin_percent: number
  roi_percent: number
}

export interface PriceUpdate {
  external_id: string
  origin?: string
  cost_price: number
  shipping_cost: number
  available_quantity: number | null
  active?: boolean
}

export interface SyncCandidate {
  offer_id: string
  origin: SourcingOrigin
  external_id: string
  title: string
  cost_price: number
  shipping_cost: number
  available_quantity: number | null
}

export interface SearchFilters {
  free_shipping?: boolean
  min_price?: number | null
  max_price?: number | null
  min_margin?: number | null
  min_reputation?: number | null
}

export type SourcingSort = 'margin' | 'price' | 'reputation' | 'cost'
