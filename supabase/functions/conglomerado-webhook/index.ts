import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-conglomerado-event, x-conglomerado-signature, x-conglomerado-timestamp',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return hex(signature)
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

interface WebhookEvent {
  id?: string
  type: string
  created_at?: string
  data: Record<string, unknown>
}

const DROPSHIP_FIELDS = [
  'transaction_id',
  'shipment_id',
  'shipment_code',
  'shipment_status',
  'supplier_id',
  'supplier_name',
  'supplier_external_id',
  'offer_id',
  'offer_url',
  'item_name',
  'quantity',
  'cost_amount',
  'sale_amount',
  'fee_amount',
  'profit_amount',
  'status',
  'tracking_code',
  'carrier',
  'customer_name',
  'customer_phone',
  'customer_cep',
  'customer_address',
  'notes',
  'supplier_paid_at',
  'ordered_at',
  'shipped_at',
  'delivered_at',
] as const

const SHIPMENT_FIELDS = [
  'transaction_id',
  'code',
  'status',
  'recipient_name',
  'recipient_phone',
  'address',
  'cep',
  'shipping_fee',
  'order_total',
  'tracking_code',
  'carrier',
  'notes',
  'dispatched_at',
  'delivered_at',
] as const

function pickFields(data: Record<string, unknown>, fields: readonly string[]) {
  const patch: Record<string, unknown> = {}
  for (const field of fields) {
    if (data[field] !== undefined) patch[field] = data[field]
  }
  return patch
}

/** Espelho local da ordem de dropshipping (fonte da verdade: conglomerado). */
async function upsertDropshipOrder(
  service: ReturnType<typeof createClient>,
  companyId: string,
  data: Record<string, unknown>,
) {
  const orderId = data.order_id as string | undefined
  if (!orderId) return
  const patch = {
    id: orderId,
    company_id: companyId,
    updated_at: new Date().toISOString(),
    ...pickFields(data, DROPSHIP_FIELDS),
  }
  const { error } = await service.from('dropship_orders').upsert(patch, { onConflict: 'id' })
  if (error) throw new Error(`dropship_orders: ${error.message}`)
}

/** Espelho local da expedição (Hub de Logística). */
async function upsertShipment(
  service: ReturnType<typeof createClient>,
  companyId: string,
  data: Record<string, unknown>,
) {
  const shipmentId = data.shipment_id as string | undefined
  if (!shipmentId) return
  const patch = pickFields(data, SHIPMENT_FIELDS)
  const { data: existing, error: lookupError } = await service
    .from('shipments')
    .select('id')
    .eq('conglomerado_shipment_id', shipmentId)
    .maybeSingle()
  if (lookupError) throw new Error(`shipments lookup: ${lookupError.message}`)
  if (existing?.id) {
    const { error } = await service.from('shipments').update(patch).eq('id', existing.id)
    if (error) throw new Error(`shipments update: ${error.message}`)
    return
  }
  const { error } = await service.from('shipments').insert({
    company_id: companyId,
    conglomerado_shipment_id: shipmentId,
    ...patch,
  })
  if (error) throw new Error(`shipments insert: ${error.message}`)
}

/**
 * Recebe os webhooks do Servidor do Conglomerado, valida a assinatura HMAC
 * (x-conglomerado-signature = sha256=hex(hmac(secret, "<timestamp>.<body>"))),
 * atualiza o espelho local de pagamentos e materializa os pedidos do Totem.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  try {
    const rawBody = await req.text()
    const eventHeader = req.headers.get('x-conglomerado-event') ?? ''
    const signature = req.headers.get('x-conglomerado-signature') ?? ''
    const timestamp = req.headers.get('x-conglomerado-timestamp') ?? ''
    if (!signature || !timestamp) return json({ error: 'Assinatura ausente' }, 401)

    const ts = Number(timestamp)
    if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
      return json({ error: 'Timestamp expirado' }, 401)
    }

    let event: WebhookEvent
    try {
      event = JSON.parse(rawBody) as WebhookEvent
    } catch {
      return json({ error: 'JSON inválido' }, 400)
    }
    const data = (event.data ?? {}) as Record<string, unknown>
    const companyId = (data.company_id ?? data.companyId) as string | undefined
    if (!event?.type || !companyId) return json({ ok: true, ignored: 'evento sem company_id' })

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const service = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false },
    })

    const { data: integration } = await service
      .from('company_integrations')
      .select('webhook_secret')
      .eq('company_id', companyId)
      .maybeSingle()
    if (!integration?.webhook_secret) return json({ error: 'Empresa sem integração' }, 404)

    const expected = await hmacHex(integration.webhook_secret as string, `${timestamp}.${rawBody}`)
    const provided = signature.replace(/^sha256=/, '')
    if (!safeEqual(expected, provided)) return json({ error: 'Assinatura inválida' }, 401)

    const type = event.type || eventHeader

    if (type === 'strype.payment.approved') {
      const metadata = (data.metadata ?? {}) as Record<string, unknown>
      const { error: paymentApprovedError } = await service.from('payments').upsert(
        {
          company_id: companyId,
          conglomerado_transaction_id: data.transaction_id,
          code: data.code ?? null,
          status: 'approved',
          method: data.method ?? null,
          amount: Number(data.amount ?? 0),
          fee_amount: Number(data.fee_amount ?? 0),
          net_amount: Number(data.net_amount ?? 0),
          customer_name: (data.customer_name as string | null) ?? null,
          metadata,
          paid_at: (data.paid_at as string | null) ?? new Date().toISOString(),
        },
        { onConflict: 'conglomerado_transaction_id' },
      )
      if (paymentApprovedError) throw new Error(`payments upsert (approved): ${paymentApprovedError.message}`)

      if (metadata.source === 'totem') {
        const { error } = await service.rpc('totem_on_payment_approved', {
          p_company_id: companyId,
          p_transaction_id: data.transaction_id,
          p_checkout_token: data.checkout_token ?? null,
          p_code: data.code ?? null,
          p_customer_name: data.customer_name ?? null,
          p_customer_cep: data.customer_cep ?? null,
          p_amount: Number(data.amount ?? 0),
          p_metadata: metadata,
        })
        if (error) throw new Error(`totem_on_payment_approved: ${error.message}`)
      }
    } else if (type === 'strype.payment.failed') {
      const { error: paymentFailedError } = await service.from('payments').upsert(
        {
          company_id: companyId,
          conglomerado_transaction_id: data.transaction_id,
          code: data.code ?? null,
          status: 'failed',
          method: data.method ?? null,
          amount: Number(data.amount ?? 0),
          metadata: (data.metadata ?? {}) as Record<string, unknown>,
        },
        { onConflict: 'conglomerado_transaction_id' },
      )
      if (paymentFailedError) throw new Error(`payments upsert (failed): ${paymentFailedError.message}`)
    } else if (type === 'strype.payment.refunded') {
      const { error: paymentRefundedError } = await service
        .from('payments')
        .update({ status: 'refunded', refunded_at: new Date().toISOString() })
        .eq('company_id', companyId)
        .eq('conglomerado_transaction_id', data.transaction_id)
      if (paymentRefundedError) throw new Error(`payments update (refunded): ${paymentRefundedError.message}`)
      const { error } = await service.rpc('totem_on_payment_refunded', {
        p_company_id: companyId,
        p_transaction_id: data.transaction_id,
      })
      if (error) throw new Error(`totem_on_payment_refunded: ${error.message}`)
    } else if (
      type === 'dropship.order.created' ||
      type === 'dropship.order.status_changed' ||
      type === 'dropship.order.tracking' ||
      type === 'dropship.supplier.paid'
    ) {
      await upsertDropshipOrder(service, companyId, data)
    } else if (
      type === 'logistics.shipment.created' ||
      type === 'logistics.shipment.status_changed' ||
      type === 'logistics.shipment.tracking'
    ) {
      await upsertShipment(service, companyId, data)
      if (data.shipment_id) {
        // Mantém o espelho da ordem de dropshipping coerente com a expedição
        const { error: dropshipSyncError } = await service
          .from('dropship_orders')
          .update({
            shipment_status: data.status ?? undefined,
            tracking_code: data.tracking_code ?? undefined,
            carrier: data.carrier ?? undefined,
          })
          .eq('company_id', companyId)
          .eq('shipment_id', data.shipment_id)
        if (dropshipSyncError) throw new Error(`dropship_orders update (shipment): ${dropshipSyncError.message}`)
      }
    }

    return json({ ok: true, type })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
