import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import type { Company, CompanyModule, Membership, Profile, Role } from '../lib/types'
import type { ModuleKey } from '../lib/segments'
import { applyBrandTheme } from '../lib/branding'
import { resetConglomeradoClientCache } from '../lib/conglomerado/client'
import { setTelemetryContext } from '../lib/telemetry'

interface AuthContextValue {
  session: Session | null
  user: User | null
  profile: Profile | null
  memberships: Membership[]
  company: Company | null
  role: Role | null
  modules: ModuleKey[]
  hasModule: (module: ModuleKey) => boolean
  loading: boolean
  configured: boolean
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (
    email: string,
    password: string,
    fullName: string,
  ) => Promise<{ error: string | null; needsConfirmation?: boolean }>
  signOut: () => Promise<void>
  selectCompany: (companyId: string) => void
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

function translateAuthError(message: string): string {
  const map: Record<string, string> = {
    'Invalid login credentials': 'E-mail ou senha inválidos.',
    'Email not confirmed': 'Confirme seu e-mail antes de entrar.',
    'User already registered': 'Este e-mail já está cadastrado.',
    'Password should be at least 6 characters': 'A senha deve ter pelo menos 6 caracteres.',
  }
  return map[message] ?? message
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null)
  const [companyModules, setCompanyModules] = useState<CompanyModule[]>([])
  const [loading, setLoading] = useState(true)

  const loadUserData = useCallback(async (userId: string) => {
    setLoading(true)
    try {
      const [{ data: prof }, { data: mems }, { data: mods }] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabase
          .from('company_members')
          .select('company_id, user_id, role, company:companies(id, name, slug, segment, logo_url, primary_color, secondary_color, accent_color, welcome_video_url, created_at)')
          .eq('user_id', userId),
        supabase
          .from('company_modules')
          .select('company_id, module_key, enabled')
          .eq('enabled', true),
      ])

      setProfile((prof as Profile | null) ?? null)

      const list = ((mems as unknown as Membership[] | null) ?? []).map((m) => ({
        ...m,
        company: Array.isArray(m.company) ? (m.company[0] ?? null) : m.company,
      }))
      setMemberships(list)
      setCompanyModules((mods as CompanyModule[] | null) ?? [])
      setSelectedCompanyId((prev) => {
        if (prev && list.some((m) => m.company_id === prev)) return prev
        return list[0]?.company_id ?? null
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false)
      return
    }

    let active = true

    void supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!active) return
        setSession(data.session)
        if (data.session?.user) {
          await loadUserData(data.session.user.id)
        }
        if (active) setLoading(false)
      })
      .catch(() => {
        // Nunca deixa o app preso em "Carregando…" se a rede falhar na inicialização.
        if (active) setLoading(false)
      })

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
      if (newSession?.user) {
        // fora do callback para evitar deadlock em chamadas ao Supabase
        setTimeout(() => {
          void loadUserData(newSession.user.id)
        }, 0)
      } else {
        setProfile(null)
        setMemberships([])
        setCompanyModules([])
        setSelectedCompanyId(null)
      }
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [loadUserData])

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return { error: error ? translateAuthError(error.message) : null }
  }, [])

  const signUp = useCallback(async (email: string, password: string, fullName: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: window.location.origin,
      },
    })
    if (error) return { error: translateAuthError(error.message) }
    return { error: null, needsConfirmation: !data.session }
  }, [])

  const signOut = useCallback(async () => {
    resetConglomeradoClientCache()
    applyBrandTheme(null)
    await supabase.auth.signOut()
  }, [])

  const selectCompany = useCallback((companyId: string) => {
    setSelectedCompanyId(companyId)
  }, [])

  const activeCompany =
    memberships.find((m) => m.company_id === selectedCompanyId)?.company ?? null

  // Aplica a paleta antes do paint para não piscar o tema da empresa anterior.
  useLayoutEffect(() => {
    if (!activeCompany) {
      applyBrandTheme(null)
      return
    }
    applyBrandTheme({
      primary: activeCompany.primary_color,
      secondary: activeCompany.secondary_color,
      accent: activeCompany.accent_color,
    })
  }, [
    activeCompany?.id,
    activeCompany?.primary_color,
    activeCompany?.secondary_color,
    activeCompany?.accent_color,
  ])

  // Troca de empresa: limpa cache em memória do client do conglomerado.
  useEffect(() => {
    resetConglomeradoClientCache()
  }, [selectedCompanyId])

  // Sessão expirada no Servidor do Conglomerado (401): encerra a sessão local com elegância.
  useEffect(() => {
    const onExpired = () => {
      void supabase.auth.signOut()
    }
    window.addEventListener('saas:session-expired', onExpired)
    return () => window.removeEventListener('saas:session-expired', onExpired)
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) return
    void supabase.realtime.setAuth(session?.access_token ?? null)
  }, [session?.access_token])

  useEffect(() => {
    if (!activeCompany) {
      setTelemetryContext(null)
      return
    }
    setTelemetryContext({
      companyId: activeCompany.id,
      userId: session?.user?.id ?? null,
    })
  }, [activeCompany?.id, session?.user?.id])

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession()
    if (data.session?.user) {
      await loadUserData(data.session.user.id)
    }
  }, [loadUserData])

  const value = useMemo<AuthContextValue>(() => {
    const current = memberships.find((m) => m.company_id === selectedCompanyId) ?? null
    const modules = companyModules
      .filter((m) => m.company_id === selectedCompanyId && m.enabled)
      .map((m) => m.module_key as ModuleKey)
    const hasModule = (module: ModuleKey) => modules.includes(module)
    return {
      session,
      user: session?.user ?? null,
      profile,
      memberships,
      company: current?.company ?? null,
      role: current?.role ?? null,
      modules,
      hasModule,
      loading,
      configured: isSupabaseConfigured,
      signIn,
      signUp,
      signOut,
      selectCompany,
      refresh,
    }
  }, [
    session,
    profile,
    memberships,
    selectedCompanyId,
    companyModules,
    loading,
    signIn,
    signUp,
    signOut,
    selectCompany,
    refresh,
  ])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth deve ser usado dentro de <AuthProvider>')
  return ctx
}
