// Edge Function opcional: gera narrativa de previsão de estoque via LLM.
// Deploy: supabase functions deploy ai-insights
// Secrets: AI_API_KEY (obrigatório), AI_MODEL (opcional), AI_BASE_URL (opcional)
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'unauthorized' }, 401)

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) return json({ error: 'unauthorized' }, 401)

    const apiKey = Deno.env.get('AI_API_KEY')
    if (!apiKey) return json({ error: 'AI_API_KEY não configurada' }, 503)

    const payload = await req.json().catch(() => ({}))
    const forecast = payload.forecast
    if (!forecast || !Array.isArray(forecast.items)) {
      return json({ error: 'forecast inválido' }, 400)
    }

    const baseUrl = (Deno.env.get('AI_BASE_URL') ?? 'https://api.openai.com/v1').replace(/\/+$/, '')
    const model = Deno.env.get('AI_MODEL') ?? 'gpt-4o-mini'

    const systemPrompt = [
      'Você é um analista de operações e estoque de uma plataforma multi-segmento.',
      'Analise o JSON de previsão (consumo médio diário, dias até ruptura, quebras, tendência e sugestões).',
      'Responda em português do Brasil, de forma objetiva e acionável, sem inventar dados.',
      'Retorne APENAS JSON válido no formato {"narrative": string, "bullets": string[]} com no máximo 5 bullets.',
    ].join(' ')

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `Segmento: ${payload.segment ?? 'não informado'}\nPrevisão: ${JSON.stringify(forecast)}`,
          },
        ],
      }),
    })

    if (!response.ok) {
      const detail = await response.text()
      return json({ error: 'ai_provider_error', detail: detail.slice(0, 300) }, 502)
    }

    const completion = await response.json()
    const content: string = completion?.choices?.[0]?.message?.content ?? ''
    let parsed: { narrative?: string; bullets?: string[] } = {}
    try {
      parsed = JSON.parse(content)
    } catch {
      parsed = { narrative: content.trim(), bullets: [] }
    }

    if (!parsed.narrative) return json({ error: 'empty_ai_response' }, 502)

    return json({
      narrative: String(parsed.narrative).slice(0, 1200),
      bullets: Array.isArray(parsed.bullets)
        ? parsed.bullets.filter((b) => typeof b === 'string').slice(0, 6)
        : [],
      model,
      generated_at: new Date().toISOString(),
    })
  } catch (error) {
    return json({ error: String(error).slice(0, 300) }, 500)
  }
})
