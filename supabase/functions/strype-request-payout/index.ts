// Strype — Endpoint proprietário: solicita repasse/saque do saldo disponível.
// Reserva o saldo no ledger (empresa → repasse a pagar) e executa no adapter.
// No sandbox o repasse é concluído na hora; liquidantes reais ficam na fila.
// Deploy: supabase functions deploy strype-request-payout --no-verify-jwt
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
    const companyId = typeof body.company_id === 'string' ? body.company_id : undefined
    const amount = Number(body.amount)
    const idempotencyKey =
      (typeof body.idempotency_key === 'string' && body.idempotency_key) ||
      req.headers.get('x-idempotency-key') ||
      `payout-${crypto.randomUUID()}`

    if (!companyId) return json({ error: 'Informe company_id' }, 400)
    if (!Number.isFinite(amount) || amount <= 0) {
      return json({ error: 'Informe um valor maior que zero' }, 400)
    }

    const ctx = buildContext(supabase)
    const result = await StrypeOrchestrator.requestPayout(ctx, {
      company_id: companyId,
      amount,
      pix_key: typeof body.pix_key === 'string' ? body.pix_key : null,
      idempotency_key: idempotencyKey,
      simulate: body.simulate === 'fail' ? 'fail' : undefined,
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
