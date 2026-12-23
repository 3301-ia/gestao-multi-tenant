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

/** Serviços Free do Render dormem após inatividade: a 1ª chamada pode levar até ~50s. */
const REQUEST_TIMEOUT_MS = 45_000
const MAX_ATTEMPTS = 3
const RETRY_BASE_MS = 600
const PROVISION_TIMEOUT_MS = 20_000

/** Limpa caches em memória do client (troca de empresa / logout). */
export function resetConglomeradoClientCache(): void {
  integrationCache.clear()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function isRetryable(status: number, method: string, timedOut: boolean): boolean {
  const isRead = method.toUpperCase() === 'GET'
  // 502/503 = proxy do Render ainda aquecendo o container (nenhuma resposta da app).
  if (status === 502 || status === 503) return true
  // Erro de rede antes de estabelecer conexão: não houve processamento no servidor.
  if (status === 0 && !timedOut) return true
  // Timeout ou 504 pode ter processado a escrita: só é seguro repetir leituras.
  if ((status === 0 && timedOut) || status === 504) return isRead
  return false
}

export class ConglomeradoApiError extends Error {
  status: number
  code: string
  details: unknown

  constructor(message: string, status: number, code = 'api_error', details: unknown = null) {
    super(message)
    this.name = 'ConglomeradoApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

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
    let lastError: unknown = null
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const invoke = supabase.functions.invoke('conglomerado-provision', {
          body: { company_id: companyId },
        })
        const timeout = new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('timeout')), PROVISION_TIMEOUT_MS),
        )
        const { error } = await Promise.race([invoke, timeout])
        if (error) {
          lastError = error
          throw error
        }
        lastError = null
        break
      } catch (err) {
        lastError = err
        if (attempt < 2) await sleep(RETRY_BASE_MS)
      }
    }
    if (lastError) {
      const detail = await functionError(lastError)
      throw new Error(
        detail ??
          'Não foi possível provisionar a empresa no conglomerado (o serviço pode estar aquecendo). Tente novamente em instantes.',
      )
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

async function parseError(res: Response): Promise<ConglomeradoApiError> {
  let payload: { error?: string; code?: string } | null = null
  try {
    payload = (await res.json()) as { error?: string; code?: string }
  } catch {
    // corpo não-JSON
  }
  const serverMessage = payload?.error
  if (res.status === 401) {
    return new ConglomeradoApiError(
      'Sua sessão expirou. Entre novamente para continuar.',
      401,
      'unauthorized',
      payload,
    )
  }
  if (res.status === 403) {
    return new ConglomeradoApiError(
      serverMessage || 'Seu perfil não tem permissão para esta operação.',
      403,
      'forbidden',
      payload,
    )
  }
  if (res.status === 404) {
    return new ConglomeradoApiError(
      serverMessage || 'Registro não encontrado no Servidor do Conglomerado.',
      404,
      'not_found',
      payload,
    )
  }
  if (res.status === 409) {
    return new ConglomeradoApiError(
      serverMessage || 'Operação conflitante. Atualize a página e tente novamente.',
      409,
      'conflict',
      payload,
    )
  }
  if (res.status >= 500) {
    return new ConglomeradoApiError(
      'O Servidor do Conglomerado está indisponível no momento. Tente novamente em instantes.',
      res.status,
      'server_error',
      payload,
    )
  }
  return new ConglomeradoApiError(
    serverMessage || `Erro ${res.status} no Servidor do Conglomerado`,
    res.status,
    payload?.code ?? 'api_error',
    payload,
  )
}

async function fetchConglomerado(path: string, init: RequestInit): Promise<Response> {
  const method = init.method ?? 'GET'
  let lastError: ConglomeradoApiError | null = null

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let timedOut = false
    try {
      const res = await fetch(conglomeradoUrl(path), {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!res.ok) {
        const error = await parseError(res)
        if (error.status === 401 && typeof window !== 'undefined') {
          resetConglomeradoClientCache()
          window.dispatchEvent(new CustomEvent('saas:session-expired'))
        }
        if (attempt < MAX_ATTEMPTS && isRetryable(error.status, method, false)) {
          lastError = error
          await sleep(RETRY_BASE_MS * attempt)
          continue
        }
        throw error
      }
      return res
    } catch (err) {
      if (err instanceof ConglomeradoApiError) throw err
      timedOut = err instanceof DOMException && err.name === 'TimeoutError'
      const error = new ConglomeradoApiError(
        timedOut
          ? 'O Servidor do Conglomerado está demorando a responder (aquecimento do plano Free). Tente novamente em instantes.'
          : 'Não foi possível conectar ao Servidor do Conglomerado. Verifique sua conexão e tente novamente.',
        0,
        timedOut ? 'timeout' : 'network_error',
      )
      if (attempt < MAX_ATTEMPTS && isRetryable(0, method, timedOut)) {
        lastError = error
        await sleep(RETRY_BASE_MS * attempt)
        continue
      }
      throw error
    }
  }
  throw lastError ?? new ConglomeradoApiError('Falha na comunicação com o Servidor do Conglomerado', 0)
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
  const res = await fetchConglomerado(path, {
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
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Chamada pública (checkout por token), sem API key nem sessão. */
export async function conglomeradoPublic<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await fetchConglomerado(path, {
    method: options.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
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
