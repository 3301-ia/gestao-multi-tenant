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
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${prefix}${hex}`
}

/**
 * Provisiona a empresa no Servidor do Conglomerado (tenant + chaves sk_/pk_)
 * e guarda a integração em company_integrations. A secret_key nunca é devolvida
 * ao browser — só o service_role a lê.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  try {
    const authHeader = req.headers.get('Authorization') ?? ''
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const apiUrl = (Deno.env.get('CONGLOMERADO_API_URL') ?? '').replace(/\/+$/, '')
    const platformKey = Deno.env.get('CONGLOMERADO_PLATFORM_KEY') ?? ''
    if (!apiUrl || !platformKey) return json({ error: 'Integração com o conglomerado não configurada' }, 500)

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    })
    const { data: userData, error: userError } = await userClient.auth.getUser()
    if (userError || !userData.user) return json({ error: 'Não autenticado' }, 401)

    const body = (await req.json().catch(() => ({}))) as { company_id?: string }
    const companyId = body.company_id
    if (!companyId) return json({ error: 'company_id obrigatório' }, 400)

    const { data: allowed, error: roleError } = await userClient.rpc('has_company_role', {
      cid: companyId,
      roles: ['admin', 'gestor'],
    })
    if (roleError || !allowed) return json({ error: 'Sem permissão para provisionar a empresa' }, 403)

    const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
    const existing = await service
      .from('company_integrations')
      .select('company_id, conglomerado_tenant_id, publishable_key')
      .eq('company_id', companyId)
      .maybeSingle()
    if (existing.data) {
      return json({ ok: true, already: true, tenant_id: existing.data.conglomerado_tenant_id })
    }

    const { data: company } = await service.from('companies').select('id, name').eq('id', companyId).single()
    if (!company) return json({ error: 'Empresa não encontrada' }, 404)

    const webhookSecret = randomSecret('whsec_')
    const webhookUrl = `${supabaseUrl}/functions/v1/conglomerado-webhook`

    const res = await fetch(`${apiUrl}/v1/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': platformKey },
      body: JSON.stringify({
        company_id: companyId,
        name: company.name,
        webhook_url: webhookUrl,
        webhook_secret: webhookSecret,
      }),
    })
    const payload = (await res.json().catch(() => ({}))) as {
      tenant?: { id: string }
      created?: boolean
      keys?: { secret: string; publishable: string }
      error?: string
    }
    if (!res.ok || !payload.tenant) {
      return json({ error: payload.error ?? 'Falha ao provisionar tenant no conglomerado' }, 502)
    }

    let keys = payload.keys
    if (!keys) {
      // Tenant já existia no conglomerado: rotaciona as chaves para obter um par novo
      const rotate = await fetch(`${apiUrl}/v1/tenants/${payload.tenant.id}/rotate-keys`, {
        method: 'POST',
        headers: { 'x-api-key': platformKey },
      })
      const rotated = (await rotate.json().catch(() => ({}))) as {
        keys?: { secret: string; publishable: string }
        error?: string
      }
      if (!rotate.ok || !rotated.keys) {
        return json({ error: rotated.error ?? 'Falha ao rotacionar chaves do tenant' }, 502)
      }
      keys = rotated.keys
      const patchRes = await fetch(`${apiUrl}/v1/tenants/${payload.tenant.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-api-key': platformKey },
        body: JSON.stringify({ webhook_url: webhookUrl, webhook_secret: webhookSecret }),
      })
      if (!patchRes.ok) {
        const patchErr = (await patchRes.json().catch(() => ({}))) as { error?: string }
        return json({ error: patchErr.error ?? 'Falha ao atualizar webhook_secret do tenant no conglomerado' }, 502)
      }
    }

    const { error: insertError } = await service.from('company_integrations').insert({
      company_id: companyId,
      conglomerado_tenant_id: payload.tenant.id,
      publishable_key: keys.publishable,
      secret_key: keys.secret,
      webhook_secret: webhookSecret,
    })
    if (insertError) return json({ error: insertError.message }, 500)

    return json({ ok: true, tenant_id: payload.tenant.id })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
