import { supabase } from '../../lib/supabase'
import type { ChecklistRun, ChecklistTemplate } from '../../lib/types'
import { measureQuery } from '../../lib/telemetry'

export async function listTemplates(companyId: string): Promise<ChecklistTemplate[]> {
  const { data, error } = await supabase
    .from('checklist_templates')
    .select('*')
    .eq('company_id', companyId)
    .eq('active', true)
    .order('name')
  if (error) throw error
  return (data ?? []) as ChecklistTemplate[]
}

export async function createTemplate(
  companyId: string,
  name: string,
  module: string,
  labels: string[],
): Promise<ChecklistTemplate> {
  const items = labels.filter(Boolean).map((label) => ({ label }))
  const { data, error } = await supabase
    .from('checklist_templates')
    .insert({ company_id: companyId, name, module, items })
    .select()
    .single()
  if (error) throw error
  return data as ChecklistTemplate
}

export async function listRuns(companyId: string): Promise<ChecklistRun[]> {
  return measureQuery('checklist_runs', async () => {
    const { data, error } = await supabase
      .from('checklist_runs')
      .select('*, checklist_run_items(*)')
      .eq('company_id', companyId)
      .order('started_at', { ascending: false })
    if (error) throw error
    return (data ?? []) as unknown as ChecklistRun[]
  })
}

export async function startRun(
  companyId: string,
  userId: string,
  template: ChecklistTemplate,
): Promise<ChecklistRun> {
  const { data: run, error } = await supabase
    .from('checklist_runs')
    .insert({
      company_id: companyId,
      template_id: template.id,
      title: template.name,
      status: 'em_andamento',
      executed_by: userId,
    })
    .select()
    .single()
  if (error) throw error

  const labels = Array.isArray(template.items) ? template.items : []
  if (labels.length > 0) {
    const rows = labels.map((item, index) => ({
      company_id: companyId,
      run_id: (run as { id: string }).id,
      label: item.label,
      checked: false,
      sort_order: index,
    }))
    const { error: itemsError } = await supabase.from('checklist_run_items').insert(rows)
    if (itemsError) throw itemsError
  }
  return run as unknown as ChecklistRun
}

export async function toggleRunItem(itemId: string, checked: boolean): Promise<void> {
  const { error } = await supabase.from('checklist_run_items').update({ checked }).eq('id', itemId)
  if (error) throw error
}

export async function finishRun(runId: string): Promise<void> {
  const { error } = await supabase
    .from('checklist_runs')
    .update({ status: 'concluido', finished_at: new Date().toISOString() })
    .eq('id', runId)
  if (error) throw error
}
