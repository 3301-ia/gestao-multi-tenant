import { supabase } from '../../lib/supabase'
import type { CaldeiraProduction, ProductionStatus } from '../../lib/types'

export async function listProduction(companyId: string): Promise<CaldeiraProduction[]> {
  const { data, error } = await supabase
    .from('caldeira_production')
    .select('*')
    .eq('company_id', companyId)
    .order('priority', { ascending: false })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as CaldeiraProduction[]
}

export async function createProduction(
  companyId: string,
  userId: string,
  input: { dish: string; quantity: number; station: string | null; priority: number },
): Promise<CaldeiraProduction> {
  const { data, error } = await supabase
    .from('caldeira_production')
    .insert({
      company_id: companyId,
      dish: input.dish,
      quantity: input.quantity,
      station: input.station,
      priority: input.priority,
      created_by: userId,
      status: 'pendente',
    })
    .select()
    .single()
  if (error) throw error
  return data as CaldeiraProduction
}

export async function setProductionStatus(
  id: string,
  status: ProductionStatus,
): Promise<void> {
  const { error } = await supabase.from('caldeira_production').update({ status }).eq('id', id)
  if (error) throw error
}
