import { conglomeradoRequest } from '../client'
import type {
  DropshipOrder,
  DropshipStatus,
  SourcingOffer,
  SourcingSearchResult,
  SourcingSyncResult,
} from '../../types'

export interface SearchOffersInput {
  query: string
  margin_percent?: number
  limit?: number
  filters?: {
    free_shipping?: boolean
    min_price?: number | null
    max_price?: number | null
    min_margin?: number | null
    min_reputation?: number | null
  }
  sort?: 'margin' | 'price' | 'reputation' | 'cost'
  provider?: string | null
}

export async function searchOffers(
  companyId: string,
  input: SearchOffersInput,
): Promise<SourcingSearchResult> {
  return conglomeradoRequest<SourcingSearchResult>(companyId, '/v1/sourcing/search', {
    method: 'POST',
    body: input,
  })
}

export interface StoredOffer {
  offer_id: string
  external_id: string
  origin: string
  title: string
  category: string | null
  image_url: string | null
  permalink: string | null
  sku: string | null
  cost_price: number
  shipping_cost: number
  free_shipping: boolean
  seller_nickname: string | null
  seller_reputation: number | null
  available_quantity: number | null
  currency: string
  active: boolean
  previous_cost_price: number | null
  price_change_percent: number | null
  last_scanned_at: string | null
}

export async function listOffers(companyId: string, limit = 60): Promise<StoredOffer[]> {
  const res = await conglomeradoRequest<{ offers: StoredOffer[] }>(
    companyId,
    `/v1/sourcing/offers?limit=${limit}`,
  )
  return res.offers
}

export interface SyncCandidateInput {
  product_id: string
  external_id: string
  origin?: string | null
  sale_price: number
  markup_percent?: number | null
  auto_sync_price?: boolean
}

export async function syncPrices(
  companyId: string,
  items: SyncCandidateInput[],
): Promise<SourcingSyncResult> {
  return conglomeradoRequest<SourcingSyncResult>(companyId, '/v1/sourcing/sync-prices', {
    method: 'POST',
    body: { items },
  })
}

// ---------------------------------------------------------------------------
// Pedidos de dropshipping
// ---------------------------------------------------------------------------
export async function listDropshipOrders(companyId: string, limit = 100): Promise<DropshipOrder[]> {
  const res = await conglomeradoRequest<{ orders: DropshipOrder[] }>(
    companyId,
    `/v1/dropship/orders?limit=${limit}`,
  )
  return res.orders
}

export async function updateDropshipOrder(
  companyId: string,
  orderId: string,
  patch: {
    status: DropshipStatus
    tracking_code?: string | null
    carrier?: string | null
    notes?: string | null
  },
): Promise<DropshipOrder> {
  const res = await conglomeradoRequest<{ order: DropshipOrder }>(
    companyId,
    `/v1/dropship/orders/${orderId}`,
    { method: 'PATCH', body: patch },
  )
  return res.order
}

export async function setDropshipTracking(
  companyId: string,
  orderId: string,
  trackingCode: string,
  carrier?: string | null,
): Promise<DropshipOrder> {
  const res = await conglomeradoRequest<{ order: DropshipOrder }>(
    companyId,
    `/v1/dropship/orders/${orderId}/tracking`,
    { method: 'POST', body: { tracking_code: trackingCode, carrier: carrier ?? null } },
  )
  return res.order
}

export async function paySupplier(companyId: string, orderId: string): Promise<DropshipOrder> {
  const res = await conglomeradoRequest<{ order: DropshipOrder }>(
    companyId,
    `/v1/dropship/orders/${orderId}/pay-supplier`,
    { method: 'POST', body: {} },
  )
  return res.order
}

// ---------------------------------------------------------------------------
// Logística (Hub de expedições)
// ---------------------------------------------------------------------------
export interface ConglomeradoShipment {
  id: string
  company_id: string
  transaction_id: string | null
  code: string
  status: string
  fulfillment_type: 'local' | 'dropshipping'
  recipient_name: string | null
  recipient_phone: string | null
  address: string | null
  cep: string | null
  shipping_fee: number
  order_total: number
  tracking_code: string | null
  carrier: string | null
  notes: string | null
  dispatched_at: string | null
  delivered_at: string | null
  created_at: string
}

export async function listShipments(companyId: string, limit = 120): Promise<ConglomeradoShipment[]> {
  const res = await conglomeradoRequest<{ shipments: ConglomeradoShipment[] }>(
    companyId,
    `/v1/logistics/shipments?limit=${limit}`,
  )
  return res.shipments
}

export async function updateShipmentStatus(
  companyId: string,
  shipmentId: string,
  status: string,
): Promise<ConglomeradoShipment> {
  const res = await conglomeradoRequest<{ shipment: ConglomeradoShipment }>(
    companyId,
    `/v1/logistics/shipments/${shipmentId}/status`,
    { method: 'PATCH', body: { status } },
  )
  return res.shipment
}

export async function setShipmentTracking(
  companyId: string,
  shipmentId: string,
  trackingCode: string,
  carrier?: string | null,
): Promise<ConglomeradoShipment> {
  const res = await conglomeradoRequest<{ shipment: ConglomeradoShipment }>(
    companyId,
    `/v1/logistics/shipments/${shipmentId}/tracking`,
    { method: 'POST', body: { tracking_code: trackingCode, carrier: carrier ?? null } },
  )
  return res.shipment
}

export type { SourcingOffer }
