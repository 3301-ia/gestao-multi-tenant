// Strype — Endpoint proprietário: estorna uma cobrança aprovada.
// Reverte split + ledger (dupla entrada) e cancela a expedição vinculada.
// Deploy: supabase functions deploy strype-refund --no-verify-jwt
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
    const supabase = createStrypeClient(authHeader)
    const user = await getStrypeUser(supabase, authHeader)
    if (!user) return json({ error: 'unauthorized' }, 401)

    const body = await readJson(req)
    const transactionId =
      typeof body.transaction_id === 'string' ? body.transaction_id : undefined
    if (!transactionId) return json({ error: 'Informe transaction_id' }, 400)

    const ctx = buildContext(supabase)
    const result = await StrypeOrchestrator.refund(ctx, {
      transaction_id: transactionId,
      reason: typeof body.reason === 'string' ? body.reason : null,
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
