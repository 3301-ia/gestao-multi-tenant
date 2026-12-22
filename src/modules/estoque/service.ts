import { supabase } from '../../lib/supabase'
import type { MovementType, StockItem } from '../../lib/types'
import { measureQuery, measureRpc } from '../../lib/telemetry'

export async function listStockItems(companyId: string): Promise<StockItem[]> {
  return measureQuery('stock_items', async () => {
    const { data, error } = await supabase
      .from('stock_items')
      .select('*')
      .eq('company_id', companyId)
      .order('name')
    if (error) throw error
    return (data ?? []) as StockItem[]
  })
}

export async function setStockItemCost(itemId: string, cost: number): Promise<void> {
  const { error } = await supabase.rpc('set_stock_item_cost', {
    p_item_id: itemId,
    p_cost: cost,
  })
  if (error) throw error
}

export async function getStockItemCosts(companyId: string): Promise<Record<string, number>> {
  const data = await measureRpc('get_stock_item_costs', async () => {
    const { data: rows, error } = await supabase.rpc('get_stock_item_costs', {
      p_company_id: companyId,
    })
    if (error) throw error
    return (rows as { item_id: string; unit_cost: number | null }[] | null) ?? []
  })
  const map: Record<string, number> = {}
  for (const row of data) {
    if (row.unit_cost !== null && row.unit_cost !== undefined) {
      map[row.item_id] = Number(row.unit_cost)
    }
  }
  return map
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
  return measureRpc('register_stock_movement', async () => {
    const { data, error } = await supabase.rpc('register_stock_movement', {
      p_item_id: itemId,
      p_type: type,
      p_quantity: quantity,
      p_reason: reason ?? null,
    })
    if (error) throw error
    return data as StockItem
  })
}
