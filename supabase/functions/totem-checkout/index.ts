import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function randomSecret(prefix: string): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return `${prefix}${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/**
 * Checkout público do Totem.
 *
 * 1. Valida e precifica o carrinho no SaaS (totem_prepare_order — anti-tampering).
 * 2. Garante a integração da empresa com o Servidor do Conglomerado.
 * 3. Cria a cobrança Strype via API do conglomerado (chave sk_ no servidor).
 * O pedido em si só é materializado quando o webhook de aprovação chega.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const apiUrl = (Deno.env.get('CONGLOMERADO_API_URL') ?? '').replace(/\/+$/, '')
    const platformKey = Deno.env.get('CONGLOMERADO_PLATFORM_KEY') ?? ''
    if (!apiUrl || !platformKey) return json({ error: 'Integração com o conglomerado não configurada' }, 500)

    const body = (await req.json().catch(() => ({}))) as {
      slug?: string
      items?: unknown[]
      fulfillment?: string
      customer_name?: string | null
      customer_cep?: string | null
      shipping_address?: string | null
      notes?: string | null
      idempotency_key?: string | null
    }
    if (!body.slug) return json({ error: 'Totem obrigatório' }, 400)

    const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })

    const { data: prepared, error: prepError } = await service.rpc('totem_prepare_order', {
      p_slug: body.slug,
      p_items: body.items ?? [],
      p_fulfillment: body.fulfillment ?? 'retirada',
      p_customer_name: body.customer_name ?? null,
      p_customer_cep: body.customer_cep ?? null,
      p_shipping_address: body.shipping_address ?? null,
      p_notes: body.notes ?? null,
    })
    if (prepError) return json({ error: prepError.message }, 400)
    const cart = prepared as {
      company_id: string
      company_name: string
      total: number
      items: unknown[]
      fulfillment: string
      customer_name: string | null
      customer_cep: string | null
      shipping_address: string | null
      notes: string | null
    }

    // Integração da empresa (provisiona sob demanda com a chave de plataforma)
    let integration = (
      await service
        .from('company_integrations')
        .select('secret_key, webhook_secret')
        .eq('company_id', cart.company_id)
        .maybeSingle()
    ).data
    if (!integration) {
      const webhookSecret = randomSecret('whsec_')
      const res = await fetch(`${apiUrl}/v1/tenants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': platformKey },
        body: JSON.stringify({
          company_id: cart.company_id,
          name: cart.company_name,
          webhook_url: `${supabaseUrl}/functions/v1/conglomerado-webhook`,
          webhook_secret: webhookSecret,
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        tenant?: { id: string }
        keys?: { secret: string; publishable: string }
        error?: string
      }
      if (!res.ok || !payload.tenant || !payload.keys) {
        return json({ error: payload.error ?? 'Falha ao provisionar empresa no conglomerado' }, 502)
      }
      await service.from('company_integrations').insert({
        company_id: cart.company_id,
        conglomerado_tenant_id: payload.tenant.id,
        publishable_key: payload.keys.publishable,
        secret_key: payload.keys.secret,
        webhook_secret: webhookSecret,
      })
      integration = { secret_key: payload.keys.secret, webhook_secret: webhookSecret }
    }

    const key =
      (body.idempotency_key ?? '').trim() ||
      `totem-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`

    const chargeRes = await fetch(`${apiUrl}/v1/strype/charges`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': integration.secret_key },
      body: JSON.stringify({
        amount: cart.total,
        method: 'pix',
        description: `Pedido Totem · ${cart.company_name}`,
        customer_name: cart.customer_name,
        customer_cep: cart.customer_cep,
        shipping_address: cart.shipping_address,
        idempotency_key: key.startsWith('totem-') ? key : `totem-${key}`,
        metadata: {
          source: 'totem',
          fulfillment: cart.fulfillment,
          notes: cart.notes,
          items: cart.items,
        },
      }),
    })
    const charge = (await chargeRes.json().catch(() => ({}))) as {
      transaction?: Record<string, unknown>
      error?: string
    }
    if (!chargeRes.ok || !charge.transaction) {
      return json({ error: charge.error ?? 'Falha ao criar cobrança no conglomerado' }, 502)
    }
    return json(charge.transaction)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
