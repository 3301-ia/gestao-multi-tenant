import { supabase } from '../../lib/supabase'
import type { ModuleKey, SegmentKey } from '../../lib/segments'
import type { BrandColors } from '../../lib/branding'
import type { SecurityStatus } from '../../lib/types'

const BUCKET = 'company-assets'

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

export async function uploadCompanyLogo(companyId: string, svgBlob: Blob): Promise<string> {
  const path = `${companyId}/logo.svg`
  const { error } = await supabase.storage.from(BUCKET).upload(path, svgBlob, {
    upsert: true,
    contentType: 'image/svg+xml',
    cacheControl: '31536000',
  })
  if (error) throw error
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path)
  return `${data.publicUrl}?v=${Date.now()}`
}

export async function uploadCompanyWelcomeVideo(companyId: string, file: File): Promise<string> {
  const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '')
  const path = `${companyId}/welcome-${Date.now()}.${ext || 'mp4'}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, file, {
    upsert: true,
    contentType: file.type || 'video/mp4',
    cacheControl: '31536000',
  })
  if (error) throw error
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path)
  return data.publicUrl
}

function storagePathFromPublicUrl(url: string | null): string | null {
  if (!url) return null
  const marker = `/storage/v1/object/public/${BUCKET}/`
  const index = url.indexOf(marker)
  if (index === -1) return null
  return decodeURIComponent(url.slice(index + marker.length).split('?')[0])
}

export async function removeCompanyAssetByUrl(url: string | null): Promise<void> {
  const path = storagePathFromPublicUrl(url)
  if (!path) return
  await supabase.storage.from(BUCKET).remove([path])
}

export async function updateCompanyBranding(input: {
  companyId: string
  logoUrl: string | null
  colors: BrandColors
  welcomeVideoUrl: string | null
}): Promise<void> {
  const { error } = await supabase.rpc('update_company_branding', {
    p_company_id: input.companyId,
    p_logo_url: input.logoUrl,
    p_primary_color: input.colors.primary,
    p_secondary_color: input.colors.secondary,
    p_accent_color: input.colors.accent,
    p_welcome_video_url: input.welcomeVideoUrl,
  })
  if (error) throw error
}

export async function getSecurityStatus(companyId: string): Promise<SecurityStatus> {
  const { data, error } = await supabase.rpc('get_security_status', {
    p_company_id: companyId,
  })
  if (error) throw error
  return data as SecurityStatus
}

export async function rotateCompanyKey(companyId: string): Promise<void> {
  const { error } = await supabase.rpc('rotate_company_key', {
    p_company_id: companyId,
  })
  if (error) throw error
}
