import { supabase } from '../../lib/supabase'
import type { OrderStatus, PdvItem, PdvOrder } from '../../lib/types'

export async function listPdvItems(companyId: string): Promise<PdvItem[]> {
  const { data, error } = await supabase
    .from('pdv_items')
    .select('*')
    .eq('company_id', companyId)
    .eq('active', true)
    .order('name')
  if (error) throw error
  return (data ?? []) as PdvItem[]
}

export async function createPdvItem(input: {
  company_id: string
  name: string
  category: string | null
  price: number
}): Promise<PdvItem> {
  const { data, error } = await supabase.from('pdv_items').insert(input).select().single()
  if (error) throw error
  return data as PdvItem
}

export async function deletePdvItem(id: string): Promise<void> {
  const { error } = await supabase.from('pdv_items').delete().eq('id', id)
  if (error) throw error
}

export async function listPdvOrders(companyId: string): Promise<PdvOrder[]> {
  const { data, error } = await supabase
    .from('pdv_orders')
    .select('*, pdv_order_items(*)')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as unknown as PdvOrder[]
}

export async function createPdvOrder(
  companyId: string,
  userId: string,
  input: {
    customerName: string | null
    professional: string | null
    items: { item: PdvItem; quantity: number }[]
  },
): Promise<PdvOrder> {
  const code = `ATD-${Date.now().toString(36).toUpperCase()}`
  const total = input.items.reduce(
    (sum, line) => sum + Number(line.item.price) * line.quantity,
    0,
  )

  const { data: order, error } = await supabase
    .from('pdv_orders')
    .insert({
      company_id: companyId,
      code,
      status: 'aberto',
      customer_name: input.customerName,
      professional: input.professional,
      total,
      created_by: userId,
    })
    .select()
    .single()
  if (error) throw error

  const orderId = (order as { id: string }).id
  const { error: itemsError } = await supabase.from('pdv_order_items').insert(
    input.items.map((line) => ({
      company_id: companyId,
      order_id: orderId,
      item_id: line.item.id,
      item_name: line.item.name,
      quantity: line.quantity,
      unit_price: Number(line.item.price),
    })),
  )
  if (itemsError) {
    await supabase.from('pdv_orders').delete().eq('id', orderId)
    throw itemsError
  }

  return order as unknown as PdvOrder
}

export async function setPdvOrderStatus(orderId: string, status: OrderStatus): Promise<void> {
  const { error } = await supabase.from('pdv_orders').update({ status }).eq('id', orderId)
  if (error) throw error
}
