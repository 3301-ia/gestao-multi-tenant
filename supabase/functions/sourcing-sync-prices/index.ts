// Sourcing — Endpoint proprietário: revalida preço e disponibilidade das
// ofertas importadas, alertando ou pausando itens com margem comprimida.
// Deploy: supabase functions deploy sourcing-sync-prices --no-verify-jwt
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import { corsHeaders, errorResponse, json, readJson } from '../_shared/sourcing/http.ts'
import { createSourcingClient, syncPrices } from '../_shared/sourcing/orchestrator.ts'

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  try {
    const body = await readJson(req)
    const authHeader = req.headers.get('Authorization')
    const supabase = createSourcingClient(authHeader)

    const companyId = typeof body.company_id === 'string' ? body.company_id : ''
    if (!companyId) return json({ error: 'company_id obrigatório' }, 400)

    const result = await syncPrices(supabase, {
      company_id: companyId,
      provider: typeof body.provider === 'string' ? body.provider : null,
    })

    return json(result)
  } catch (error) {
    return errorResponse(error)
  }
})
