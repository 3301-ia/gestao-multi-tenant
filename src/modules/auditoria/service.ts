import { supabase } from '../../lib/supabase'
import type { AuditLog } from '../../lib/types'

export async function listAuditLogs(companyId: string, limit = 200): Promise<AuditLog[]> {
  const { data, error } = await supabase
    .from('audit_logs')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as AuditLog[]
}
