import { supabase } from '../../lib/supabase'
import type { Requisition, RequisitionStatus } from '../../lib/types'
import { measureQuery } from '../../lib/telemetry'

export async function listRequisitions(companyId: string): Promise<Requisition[]> {
  return measureQuery('requisitions', async () => {
    const { data, error } = await supabase
      .from('requisitions')
      .select('*, requisition_items(*)')
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
    if (error) throw error
    return (data ?? []) as unknown as Requisition[]
  })
}

export async function createRequisition(
  companyId: string,
  userId: string,
  notes: string | null,
  items: { description: string; quantity: number; unit: string }[],
): Promise<Requisition> {
  const code = `REQ-${Date.now().toString(36).toUpperCase()}`
  const { data: req, error } = await supabase
    .from('requisitions')
    .insert({
      company_id: companyId,
      code,
      status: 'pendente',
      notes,
      requested_by: userId,
    })
    .select()
    .single()
  if (error) throw error

  if (items.length > 0) {
    const rows = items.map((it) => ({
      company_id: companyId,
      requisition_id: (req as { id: string }).id,
      description: it.description,
      quantity: it.quantity,
      unit: it.unit,
    }))
    const { error: itemsError } = await supabase.from('requisition_items').insert(rows)
    if (itemsError) throw itemsError
  }
  return req as unknown as Requisition
}

export async function setRequisitionStatus(
  id: string,
  status: RequisitionStatus,
  approverId?: string,
): Promise<void> {
  const patch: Record<string, unknown> = { status }
  if (status === 'aprovada' || status === 'recusada') {
    patch.approved_by = approverId ?? null
    patch.approved_at = new Date().toISOString()
  }
  const { error } = await supabase.from('requisitions').update(patch).eq('id', id)
  if (error) throw error
}
