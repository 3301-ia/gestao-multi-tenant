import { supabase } from '../../lib/supabase'
import { updateShipmentStatus as apiUpdateShipmentStatus } from '../../lib/conglomerado/resources/sourcing'
import type { DeliveryZone, Shipment, ShipmentStatus } from '../../lib/types'

export async function listZones(companyId: string): Promise<DeliveryZone[]> {
  const { data, error } = await supabase
    .from('delivery_zones')
    .select('*')
    .eq('company_id', companyId)
    .order('cep_start')
  if (error) throw error
  return (data ?? []) as DeliveryZone[]
}

export interface ZoneInput {
  company_id: string
  name: string
  cep_start: string
  cep_end: string
  fee: number
  delivery_days: number
  active?: boolean
}

export async function createZone(input: ZoneInput): Promise<DeliveryZone> {
  const { data, error } = await supabase
    .from('delivery_zones')
    .insert({ ...input, active: input.active ?? true })
    .select()
    .single()
  if (error) throw error
  return data as DeliveryZone
}

export async function updateZone(
  id: string,
  patch: Partial<Omit<ZoneInput, 'company_id'>>,
): Promise<DeliveryZone> {
  const { data, error } = await supabase
    .from('delivery_zones')
    .update(patch)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data as DeliveryZone
}

export async function deleteZone(id: string): Promise<void> {
  const { error } = await supabase.from('delivery_zones').delete().eq('id', id)
  if (error) throw error
}

export async function countOpenShipments(companyId: string): Promise<number> {
  const { count, error } = await supabase
    .from('shipments')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .in('status', ['pago', 'em_separacao', 'em_rota'])
  if (error) throw error
  return count ?? 0
}

export async function listShipments(companyId: string): Promise<Shipment[]> {
  const { data, error } = await supabase
    .from('shipments')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  return (data ?? []) as Shipment[]
}

export async function updateShipmentStatus(
  shipmentId: string,
  status: ShipmentStatus,
): Promise<Shipment> {
  const { data: current, error: lookupError } = await supabase
    .from('shipments')
    .select('id, company_id, conglomerado_shipment_id')
    .eq('id', shipmentId)
    .single()
  if (lookupError) throw lookupError

  // Expedições orquestradas pelo Hub do conglomerado (ex.: dropshipping)
  if (current.conglomerado_shipment_id) {
    const updated = await apiUpdateShipmentStatus(
      current.company_id as string,
      current.conglomerado_shipment_id as string,
      status,
    )
    const { data, error } = await supabase
      .from('shipments')
      .update({
        status: updated.status,
        tracking_code: updated.tracking_code,
        carrier: updated.carrier,
        dispatched_at: updated.dispatched_at,
        delivered_at: updated.delivered_at,
      })
      .eq('id', shipmentId)
      .select()
      .single()
    if (error) throw error
    return data as Shipment
  }

  const { data, error } = await supabase.rpc('logistics_update_shipment_status', {
    p_shipment_id: shipmentId,
    p_status: status,
  })
  if (error) throw error
  return data as Shipment
}

export async function resolveZone(
  companyId: string,
  cep: string,
): Promise<{ zone_name: string; fee: number; delivery_days: number } | null> {
  const { data, error } = await supabase.rpc('logistics_resolve_zone', {
    p_company_id: companyId,
    p_cep: cep,
  })
  if (error) throw error
  const rows = (data ?? []) as { zone_name: string; fee: number; delivery_days: number }[]
  return rows[0] ?? null
}
