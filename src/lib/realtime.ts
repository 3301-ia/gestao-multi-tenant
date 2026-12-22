import { useEffect, useRef, useState } from 'react'
import { supabase, isSupabaseConfigured } from './supabase'

/**
 * Assinaturas Supabase Realtime com filtro por empresa.
 * Cada hook abre um canal próprio, agrupa rajadas de eventos (debounce) e
 * avisa os componentes para recarregar os dados — mantendo todas as sessões
 * sincronizadas sem polling.
 */

let connectedChannels = 0
const statusListeners = new Set<(connected: boolean) => void>()

function notifyStatus() {
  const connected = connectedChannels > 0
  statusListeners.forEach((listener) => listener(connected))
}

export function useRealtimeConnected(): boolean {
  const [connected, setConnected] = useState(connectedChannels > 0)

  useEffect(() => {
    statusListeners.add(setConnected)
    setConnected(connectedChannels > 0)
    return () => {
      statusListeners.delete(setConnected)
    }
  }, [])

  return connected
}

let channelSeq = 0

interface RealtimeRefreshOptions {
  companyId: string | null | undefined
  tables: string[]
  onChange: (changedTables: string, eventType: string) => void
  enabled?: boolean
  debounceMs?: number
}

export function useRealtimeRefresh({
  companyId,
  tables,
  onChange,
  enabled = true,
  debounceMs = 120,
}: RealtimeRefreshOptions): boolean {
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const tablesKey = tables.join(',')
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !companyId || tables.length === 0) return

    let cancelled = false
    let subscribed = false
    let timer: number | null = null
    const pending = new Set<string>()
    const id = ++channelSeq
    const channel = supabase.channel(`rt:${companyId}:${id}`)

    const schedule = (table: string, eventType: string) => {
      pending.add(table)
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        const changed = Array.from(pending)
        pending.clear()
        if (!cancelled) onChangeRef.current(changed.join(','), eventType)
      }, debounceMs)
    }

    tables.forEach((table) => {
      const filter = table === 'companies' ? `id=eq.${companyId}` : `company_id=eq.${companyId}`
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter },
        (payload) => {
          schedule(table, payload.eventType)
        },
      )
    })

    channel.subscribe((status) => {
      if (cancelled) return
      if (status === 'SUBSCRIBED') {
        setConnected(true)
        if (subscribed) {
          // reconexão: força um resync para capturar eventos perdidos
          schedule('reconnect', 'RESYNC')
        } else {
          subscribed = true
          connectedChannels += 1
          notifyStatus()
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setConnected(false)
        if (subscribed) {
          subscribed = false
          connectedChannels = Math.max(0, connectedChannels - 1)
          notifyStatus()
        }
      }
    })

    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
      if (subscribed) {
        subscribed = false
        connectedChannels = Math.max(0, connectedChannels - 1)
        notifyStatus()
      }
      void supabase.removeChannel(channel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, tablesKey, enabled, debounceMs])

  return connected
}
