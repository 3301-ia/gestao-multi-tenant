import { supabase } from '../../lib/supabase'
import type { MovementType, StockItem } from '../../lib/types'

export async function listStockItems(companyId: string): Promise<StockItem[]> {
  const { data, error } = await supabase
    .from('stock_items')
    .select('*')
    .eq('company_id', companyId)
    .order('name')
  if (error) throw error
  return (data ?? []) as StockItem[]
}

export async function createStockItem(input: {
  company_id: string
  name: string
  unit: string
  category: string | null
  min_stock: number
  current_stock: number
}): Promise<StockItem> {
  const { data, error } = await supabase.from('stock_items').insert(input).select().single()
  if (error) throw error
  return data as StockItem
}

export async function updateStockItem(
  id: string,
  patch: Partial<Pick<StockItem, 'name' | 'unit' | 'category' | 'min_stock' | 'active'>>,
): Promise<StockItem> {
  const { data, error } = await supabase
    .from('stock_items')
    .update(patch)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data as StockItem
}

export async function deleteStockItem(id: string): Promise<void> {
  const { error } = await supabase.from('stock_items').delete().eq('id', id)
  if (error) throw error
}

export async function registerMovement(
  itemId: string,
  type: MovementType,
  quantity: number,
  reason?: string,
): Promise<StockItem> {
  const { data, error } = await supabase.rpc('register_stock_movement', {
    p_item_id: itemId,
    p_type: type,
    p_quantity: quantity,
    p_reason: reason ?? null,
  })
  if (error) throw error
  return data as StockItem
}
