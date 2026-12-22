import { supabase } from '../../lib/supabase'
import type {
  StrypeCheckoutInfo,
  TotemCartLine,
  TotemOrder,
  TotemQueueOrder,
  TotemStore,
} from '../../lib/types'
import { confirmCharge, createCharge, getCheckout } from '../strype/service'
import { invokeSaasFunction } from '../../lib/conglomerado/client'

/** Identifica o quiosque a partir do slug da empresa (público, sem sessão). */
export async function getStore(slug: string): Promise<TotemStore> {
  const { data, error } = await supabase.rpc('totem_get_store', { p_slug: slug })
  if (error) throw error
  if (!data) throw new Error('Totem não encontrado')
  return data as TotemStore
}

export interface CreateTotemOrderInput {
  slug: string
  items: Array<{ id: string; quantity: number; addons?: Array<{ name: string; price: number }>; note?: string | null }>
  fulfillment?: 'retirada' | 'entrega'
  customer_name?: string | null
  customer_cep?: string | null
  shipping_address?: string | null
  notes?: string | null
  idempotency_key?: string
}

function orderKey(): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}${Math.random().toString(36).slice(2)}`
  return `totem-${rand.slice(0, 24)}`
}

/**
 * Cria a cobrança Strype do pedido do totem. A RPC valida os preços e grava
 * os itens no metadata da transação — o gatilho faz o resto automaticamente.
 */
export async function createTotemOrder(input: CreateTotemOrderInput): Promise<StrypeCheckoutInfo> {
  // A Edge Function precifica o carrinho no SaaS e cria a cobrança no
  // Servidor do Conglomerado (a chave secreta nunca sai do servidor).
  const tx = await invokeSaasFunction<{ checkout_token: string }>('totem-checkout', {
    slug: input.slug,
    items: input.items,
    fulfillment: input.fulfillment ?? 'retirada',
    customer_name: input.customer_name ?? null,
    customer_cep: input.customer_cep ?? null,
    shipping_address: input.shipping_address ?? null,
    notes: input.notes ?? null,
    idempotency_key: input.idempotency_key ?? orderKey(),
  })
  if (!tx?.checkout_token) throw new Error('Não foi possível criar o pedido')
  const checkout = await getCheckout(tx.checkout_token)
  if (!checkout) throw new Error('Não foi possível abrir o checkout do pedido')
  return checkout
}

/** Muda o método para cartão (tokenizado) no checkout público do pedido. */
export async function setCardPayment(
  token: string,
  card: { token: string; brand: string | null; last4: string | null },
): Promise<StrypeCheckoutInfo> {
  const result = await createCharge({
    checkout_token: token,
    method: 'card',
    card,
    auto_confirm: false,
  })
  return getCheckout(result.transaction.checkout_token) as Promise<StrypeCheckoutInfo>
}

/** Confirma a cobrança no sandbox (aprova ou recusa). */
export async function confirmTotemPayment(
  token: string,
  outcome: 'approved' | 'failed',
): Promise<void> {
  await confirmCharge({
    checkout_token: token,
    outcome,
    simulate: outcome === 'approved' ? 'approve' : 'decline',
  })
}

/** Status público do pedido do totem (senha de retirada). */
export async function getTotemOrder(token: string): Promise<TotemOrder | null> {
  const { data, error } = await supabase.rpc('totem_get_order', { p_token: token })
  if (error) throw error
  return (data as TotemOrder | null) ?? null
}

/** Fila operacional do totem (painel de senhas), leitura por membro da empresa. */
export async function listTotemQueue(companyId: string, limit = 60): Promise<TotemQueueOrder[]> {
  const { data, error } = await supabase.rpc('list_totem_orders', {
    p_company_id: companyId,
    p_limit: limit,
  })
  if (error) throw error
  return ((data as TotemQueueOrder[] | null) ?? []) as TotemQueueOrder[]
}

/** Avança o status do pedido na fila (Pago → Em Preparo → Pronto → Entregue). */
export async function advanceTotemOrder(
  orderId: string,
  status: 'em_preparo' | 'pronto' | 'entregue' | 'cancelado',
): Promise<void> {
  const { error } = await supabase.rpc('totem_advance_order', {
    p_order_id: orderId,
    p_status: status,
  })
  if (error) throw error
}

export interface TotemSettings {
  enabled: boolean
  auto_reset_seconds: number
  welcome_title: string | null
  welcome_subtitle: string | null
  kiosk_mode: boolean
}

/** Configuração do totem da empresa (para o painel admin). */
export async function getTotemSettings(companyId: string): Promise<TotemSettings | null> {
  const { data, error } = await supabase
    .from('totem_settings')
    .select('enabled, auto_reset_seconds, welcome_title, welcome_subtitle, kiosk_mode')
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw error
  return data as TotemSettings | null
}

export async function updateTotemSettings(
  companyId: string,
  patch: Partial<{
    enabled: boolean
    auto_reset_seconds: number
    welcome_title: string | null
    welcome_subtitle: string | null
    kiosk_mode: boolean
  }>,
): Promise<void> {
  const { error } = await supabase
    .from('totem_settings')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('company_id', companyId)
  if (error) throw error
}

export type { TotemCartLine }
