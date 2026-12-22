// Sourcing — Endpoint proprietário: busca ofertas ranqueadas por margem
// líquida (MercadoLivreAdapter com fallback SandboxSourcingAdapter).
// Deploy: supabase functions deploy sourcing-search --no-verify-jwt
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import { corsHeaders, errorResponse, json, readJson } from '../_shared/sourcing/http.ts'
import { createSourcingClient, searchOffers } from '../_shared/sourcing/orchestrator.ts'
import type { SearchFilters, SourcingSort } from '../_shared/sourcing/types.ts'

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  try {
    const body = await readJson(req)
    const authHeader = req.headers.get('Authorization')
    const supabase = createSourcingClient(authHeader)

    const companyId = typeof body.company_id === 'string' ? body.company_id : ''
    const query = typeof body.query === 'string' ? body.query.trim() : ''
    if (!companyId) return json({ error: 'company_id obrigatório' }, 400)
    if (query.length < 2) return json({ error: 'Digite ao menos 2 caracteres para buscar' }, 400)

    const rawFilters = (body.filters && typeof body.filters === 'object'
      ? body.filters
      : {}) as Record<string, unknown>
    const filters: SearchFilters = {
      free_shipping: Boolean(rawFilters.free_shipping),
      min_price: numberOrNull(rawFilters.min_price),
      max_price: numberOrNull(rawFilters.max_price),
      min_margin: numberOrNull(rawFilters.min_margin),
      min_reputation: numberOrNull(rawFilters.min_reputation),
    }

    const sort = (['margin', 'price', 'reputation', 'cost'] as SourcingSort[]).includes(
      body.sort as SourcingSort,
    )
      ? (body.sort as SourcingSort)
      : 'margin'

    const result = await searchOffers(supabase, {
      company_id: companyId,
      query,
      limit: body.limit !== undefined ? Number(body.limit) : 12,
      margin_percent: body.margin_percent !== undefined ? Number(body.margin_percent) : 40,
      filters,
      sort,
      provider: typeof body.provider === 'string' ? body.provider : null,
    })

    return json(result)
  } catch (error) {
    return errorResponse(error)
  }
})
