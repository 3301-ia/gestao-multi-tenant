import { supabase } from '../../lib/supabase'
import type { LanchoneteOrder, LanchoneteProduct, OrderStatus } from '../../lib/types'
import { measureRpc } from '../../lib/telemetry'

export async function listProducts(companyId: string): Promise<LanchoneteProduct[]> {
  const { data, error } = await supabase
    .from('lanchonete_products')
    .select('*')
    .eq('company_id', companyId)
    .eq('active', true)
    .order('name')
  if (error) throw error
  return (data ?? []) as LanchoneteProduct[]
}

export async function createProduct(input: {
  company_id: string
  name: string
  category: string | null
  price: number
}): Promise<LanchoneteProduct> {
  const { data, error } = await supabase.from('lanchonete_products').insert(input).select().single()
  if (error) throw error
  return data as LanchoneteProduct
}

export async function listOrders(companyId: string): Promise<LanchoneteOrder[]> {
  return measureRpc('list_lanchonete_orders', async () => {
    const { data, error } = await supabase.rpc('list_lanchonete_orders', {
      p_company_id: companyId,
    })
    if (error) throw error
    return (Array.isArray(data) ? data : []) as unknown as LanchoneteOrder[]
  })
}

export async function createOrder(
  companyId: string,
  userId: string,
  customerName: string | null,
  product: LanchoneteProduct,
  quantity: number,
): Promise<LanchoneteOrder> {
  const code = `PED-${Date.now().toString(36).toUpperCase()}`
  const total = Number(product.price) * quantity
  const { data: order, error } = await supabase
    .from('lanchonete_orders')
    .insert({
      company_id: companyId,
      code,
      status: 'aberto',
      customer_name: customerName,
      total,
      created_by: userId,
    })
    .select()
    .single()
  if (error) throw error

  const { error: itemError } = await supabase.from('lanchonete_order_items').insert({
    company_id: companyId,
    order_id: (order as { id: string }).id,
    product_id: product.id,
    product_name: product.name,
    quantity,
    unit_price: Number(product.price),
  })
  if (itemError) throw itemError

  return { ...(order as unknown as LanchoneteOrder), total }
}

export async function setOrderStatus(orderId: string, status: OrderStatus): Promise<void> {
  const { error } = await supabase.from('lanchonete_orders').update({ status }).eq('id', orderId)
  if (error) throw error
}
