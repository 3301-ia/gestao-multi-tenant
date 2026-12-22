import { supabase } from '../../lib/supabase'
import type { ModuleKey, SegmentKey } from '../../lib/segments'

export async function updateCompanySettings(input: {
  companyId: string
  name: string
  segment: SegmentKey
  modules: ModuleKey[]
}): Promise<void> {
  const { error } = await supabase.rpc('update_company_settings', {
    p_company_id: input.companyId,
    p_segment: input.segment,
    p_modules: input.modules,
    p_name: input.name,
  })
  if (error) throw error
}
