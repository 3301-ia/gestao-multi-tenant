// Strype — Endpoint proprietário: confirma (aprova/recusa) uma cobrança.
// No checkout público, opera pelo checkout_token (apenas adapter sandbox);
// no painel financeiro, exige usuário autenticado com permissão.
// Deploy: supabase functions deploy strype-confirm-charge --no-verify-jwt
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import {
  buildContext,
  createStrypeClient,
  getStrypeUser,
  StrypeOrchestrator,
} from '../_shared/strype/orchestrator.ts'
import { corsHeaders, errorResponse, json, readJson } from '../_shared/strype/http.ts'

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    const body = await readJson(req)
    const supabase = createStrypeClient(authHeader)

    const transactionId =
      typeof body.transaction_id === 'string' ? body.transaction_id : undefined
    const checkoutToken =
      typeof body.checkout_token === 'string' ? body.checkout_token : undefined

    if (!transactionId && !checkoutToken) {
      return json({ error: 'Informe transaction_id ou checkout_token' }, 400)
    }

    if (!checkoutToken) {
      const user = await getStrypeUser(supabase, authHeader)
      if (!user) return json({ error: 'unauthorized' }, 401)
    }

    const ctx = buildContext(supabase)
    const result = await StrypeOrchestrator.confirmCharge(ctx, {
      transaction_id: transactionId,
      checkout_token: checkoutToken,
      outcome: typeof body.outcome === 'string' ? body.outcome : undefined,
      simulate:
        body.simulate === 'decline'
          ? 'decline'
          : body.simulate === 'approve'
            ? 'approve'
            : undefined,
      failure_reason: (body.failure_reason as string | null) ?? null,
      method: body.method === 'card' ? 'card' : body.method === 'pix' ? 'pix' : undefined,
      card:
        body.card && typeof body.card === 'object'
          ? (body.card as { token?: string; brand?: string | null; last4?: string | null })
          : undefined,
    })

    return json({
      ...result,
      mode: ctx.adapter.name,
      sandbox: ctx.adapter.name === 'sandbox',
    })
  } catch (error) {
    return errorResponse(error)
  }
})
