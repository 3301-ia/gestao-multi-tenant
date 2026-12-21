import { supabase } from '../../lib/supabase'
import type { Profile, Role } from '../../lib/types'

export interface MemberWithProfile {
  user_id: string
  company_id: string
  role: Role
  full_name: string | null
  email: string | null
  created_at: string
}

export async function listMembers(companyId: string): Promise<MemberWithProfile[]> {
  const { data: members, error } = await supabase
    .from('company_members')
    .select('user_id, company_id, role, created_at')
    .eq('company_id', companyId)
  if (error) throw error

  const list = (members ?? []) as { user_id: string; company_id: string; role: Role; created_at: string }[]
  const ids = list.map((m) => m.user_id)
  let profiles: Profile[] = []
  if (ids.length > 0) {
    const { data: profs } = await supabase.from('profiles').select('*').in('id', ids)
    profiles = (profs ?? []) as Profile[]
  }
  return list.map((m) => {
    const p = profiles.find((pr) => pr.id === m.user_id)
    return {
      ...m,
      full_name: p?.full_name ?? null,
      email: p?.email ?? null,
    }
  })
}

export async function addMember(companyId: string, email: string, role: Role): Promise<void> {
  const { error } = await supabase.rpc('add_company_member', {
    p_company_id: companyId,
    p_email: email,
    p_role: role,
  })
  if (error) throw error
}

export async function updateMemberRole(
  companyId: string,
  userId: string,
  role: Role,
): Promise<void> {
  const { error } = await supabase
    .from('company_members')
    .update({ role })
    .eq('company_id', companyId)
    .eq('user_id', userId)
  if (error) throw error
}

export async function removeMember(companyId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from('company_members')
    .delete()
    .eq('company_id', companyId)
    .eq('user_id', userId)
  if (error) throw error
}
