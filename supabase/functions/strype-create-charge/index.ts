// Strype — Endpoint proprietário: cria cobrança (Pix, Cartão ou Link de Pagamento)
// ou prepara a cobrança de um link existente no checkout público.
// Deploy: supabase functions deploy strype-create-charge --no-verify-jwt
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import {
  buildContext,
  createStrypeClient,
  getStrypeUser,
  StrypeOrchestrator,
} from '../_shared/strype/orchestrator.ts'
import { corsHeaders, errorResponse, json, readJson } from '../_shared/strype/http.ts'
import type { ChargeInput } from '../_shared/strype/types.ts'

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    const body = await readJson(req)
    const supabase = createStrypeClient(authHeader)

    const checkoutToken = typeof body.checkout_token === 'string' ? body.checkout_token : undefined
    const user = await getStrypeUser(supabase, authHeader)

    // Cobranças diretas exigem usuário autenticado; checkout público usa o token
    if (!checkoutToken && !user) return json({ error: 'unauthorized' }, 401)

    const idempotencyKey =
      (typeof body.idempotency_key === 'string' && body.idempotency_key) ||
      req.headers.get('x-idempotency-key') ||
      undefined

    const input: ChargeInput = {
      company_id: typeof body.company_id === 'string' ? body.company_id : undefined,
      amount: body.amount !== undefined ? Number(body.amount) : undefined,
      method: (body.method as ChargeInput['method']) ?? (checkoutToken ? undefined : 'pix'),
      description: (body.description as string | null) ?? null,
      customer_name: (body.customer_name as string | null) ?? null,
      customer_email: (body.customer_email as string | null) ?? null,
      customer_phone: (body.customer_phone as string | null) ?? null,
      customer_cep: (body.customer_cep as string | null) ?? null,
      shipping_address: (body.shipping_address as string | null) ?? null,
      idempotency_key: idempotencyKey,
      metadata:
        body.metadata && typeof body.metadata === 'object'
          ? (body.metadata as Record<string, unknown>)
          : {},
      checkout_token: checkoutToken,
      auto_confirm: body.auto_confirm !== false,
      simulate: body.simulate === 'decline' ? 'decline' : body.simulate === 'approve' ? 'approve' : undefined,
      card:
        body.card && typeof body.card === 'object'
          ? (body.card as ChargeInput['card'])
          : undefined,
    }

    const ctx = buildContext(supabase)
    const result = await StrypeOrchestrator.createCharge(ctx, input)

    return json({
      ...result,
      mode: ctx.adapter.name,
      sandbox: ctx.adapter.name === 'sandbox',
    })
  } catch (error) {
    return errorResponse(error)
  }
})
