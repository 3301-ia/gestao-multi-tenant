import { createClient } from '@supabase/supabase-js'

function normalizeUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/\/+$/, '')
  // Corrige o erro comum de digitar .supabase.com (o dominio correto e .supabase.co)
  return trimmed.replace(/\.supabase\.com$/i, '.supabase.co')
}

const url = normalizeUrl(import.meta.env.VITE_SUPABASE_URL as string | undefined)
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ??
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined

export const isSupabaseConfigured = Boolean(url && anonKey)

// Pré-conexão com a API/CDN do Supabase para reduzir latência na primeira consulta
if (url && typeof document !== 'undefined') {
  try {
    const origin = new URL(url).origin
    const links: [string, string][] = [
      ['preconnect', origin],
      ['dns-prefetch', origin],
    ]
    for (const [rel, href] of links) {
      if (!document.head.querySelector(`link[rel="${rel}"][href="${href}"]`)) {
        const link = document.createElement('link')
        link.rel = rel
        link.href = href
        if (rel === 'preconnect') link.crossOrigin = 'anonymous'
        document.head.appendChild(link)
      }
    }
  } catch {
    // URL inválida é tratada pelo próprio client
  }
}

if (!isSupabaseConfigured) {
  console.warn(
    '[supabase] VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY não configuradas. ' +
      'Copie .env.example para .env e preencha os dados do seu projeto Supabase.',
  )
}

export const supabase = createClient(
  url ?? 'http://localhost:54321',
  anonKey ?? 'public-anon-key',
)
