import { supabase } from '../supabase'

/**
 * Client/SDK do Servidor do Conglomerado.
 *
 * O SaaS não contém mais a regra de negócio da Strype, do Sourcing/Dropshipping
 * nem do Hub de Logística: apenas consome a API central. As chamadas
 * autenticadas usam a chave publicável (pk_) do tenant + o JWT do usuário
 * logado; o servidor valida o papel via RPC `has_company_role`.
 */

const RAW_URL = ((import.meta.env.VITE_CONGLOMERADO_API_URL as string | undefined) ?? '')
  .trim()
  .replace(/\/+$/, '')

export function isConglomeradoConfigured(): boolean {
  return Boolean(RAW_URL)
}

export function conglomeradoUrl(path: string): string {
  if (!RAW_URL) {
    throw new Error(
      'VITE_CONGLOMERADO_API_URL não configurada. Aponte para o Servidor do Conglomerado (ex.: https://conglomerado-api.onrender.com).',
    )
  }
  return `${RAW_URL}${path}`
}

export interface CompanyIntegration {
  company_id: string
  tenant_id: string
  publishable_key: string
}

const integrationCache = new Map<string, CompanyIntegration>()

async function readIntegration(companyId: string): Promise<CompanyIntegration | null> {
  const { data, error } = await supabase
    .from('company_integrations')
    .select('company_id, conglomerado_tenant_id, publishable_key')
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    company_id: data.company_id as string,
    tenant_id: data.conglomerado_tenant_id as string,
    publishable_key: data.publishable_key as string,
  }
}

/** Busca (ou provisiona, na primeira vez) a integração da empresa com o conglomerado. */
export async function getIntegration(companyId: string): Promise<CompanyIntegration> {
  const cached = integrationCache.get(companyId)
  if (cached) return cached
  let integration = await readIntegration(companyId)
  if (!integration) {
    const { error } = await supabase.functions.invoke('conglomerado-provision', {
      body: { company_id: companyId },
    })
    if (error) {
      const detail = await functionError(error)
      throw new Error(detail ?? 'Não foi possível provisionar a empresa no conglomerado')
    }
    integration = await readIntegration(companyId)
  }
  if (!integration) throw new Error('Integração com o conglomerado indisponível')
  integrationCache.set(companyId, integration)
  return integration
}

async function functionError(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: { status?: number; json?: () => Promise<unknown> } }).context
  if (ctx && typeof ctx.json === 'function') {
    try {
      const payload = (await ctx.json()) as { error?: string } | null
      if (payload?.error) return String(payload.error)
    } catch {
      // corpo não-JSON
    }
  }
  const message = (error as { message?: string }).message
  return message ?? null
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  headers?: Record<string, string>
}

async function parseError(res: Response): Promise<string> {
  try {
    const payload = (await res.json()) as { error?: string }
    if (payload?.error) return payload.error
  } catch {
    // corpo não-JSON
  }
  return `Erro ${res.status} no Servidor do Conglomerado`
}

/** Chamada autenticada (pk_ + JWT do usuário) em nome de uma empresa. */
export async function conglomeradoRequest<T>(
  companyId: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const integration = await getIntegration(companyId)
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) throw new Error('Sessão expirada: faça login novamente')
  const res = await fetch(conglomeradoUrl(path), {
    method: options.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': integration.publishable_key,
      'x-tenant-id': companyId,
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  if (!res.ok) throw new Error(await parseError(res))
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Chamada pública (checkout por token), sem API key nem sessão. */
export async function conglomeradoPublic<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await fetch(conglomeradoUrl(path), {
    method: options.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  if (!res.ok) throw new Error(await parseError(res))
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Invoca uma Edge Function do SaaS (usada para fluxos públicos, ex.: Totem). */
export async function invokeSaasFunction<T>(name: string, body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    const detail = await functionError(error)
    throw new Error(detail ?? `Falha ao chamar ${name}`)
  }
  if (data && typeof data === 'object' && 'error' in (data as Record<string, unknown>)) {
    throw new Error(String((data as Record<string, unknown>).error))
  }
  return data as T
}
