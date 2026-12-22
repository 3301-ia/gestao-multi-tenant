import { supabase } from '../../lib/supabase'
import type { ObservabilitySnapshot } from '../../lib/types'
import { measureRpc } from '../../lib/telemetry'

export async function getObservability(
  companyId: string,
  hours = 24,
): Promise<ObservabilitySnapshot> {
  return measureRpc('get_observability', async () => {
    const { data, error } = await supabase.rpc('get_observability', {
      p_company_id: companyId,
      p_hours: hours,
    })
    if (error) throw error
    return data as ObservabilitySnapshot
  })
}

export async function purgeTelemetry(companyId: string, days = 30): Promise<number> {
  const { data, error } = await supabase.rpc('purge_telemetry', {
    p_company_id: companyId,
    p_days: days,
  })
  if (error) throw error
  return Number(data ?? 0)
}
