import { supabase } from '../../lib/supabase'
import type { ForecastItem, InventoryForecast } from '../../lib/types'
import { measureRpc } from '../../lib/telemetry'

export async function getForecast(
  companyId: string,
  windowDays = 30,
): Promise<InventoryForecast> {
  return measureRpc('get_inventory_forecast', async () => {
    const { data, error } = await supabase.rpc('get_inventory_forecast', {
      p_company_id: companyId,
      p_window_days: windowDays,
    })
    if (error) throw error
    return data as InventoryForecast
  })
}

export interface AiInsightResult {
  source: 'ia' | 'local'
  narrative: string
  bullets: string[]
  generated_at: string
  model?: string
}

function formatQty(value: number): string {
  return Number(value || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })
}

function formatMoney(value: number): string {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  })
}

/**
 * Motor analítico local (fallback determinístico).
 * Transforma o forecast calculado no banco em uma leitura operacional em
 * português, priorizando rupturas, quebras e aceleração de consumo.
 */
export function buildLocalInsights(forecast: InventoryForecast): AiInsightResult {
  const items = forecast.items ?? []
  const critical = items.filter((item) => item.risk === 'critico')
  const warning = items.filter((item) => item.risk === 'atencao')
  const highBreakage = items
    .filter((item) => item.breakage_rate >= 0.15 && item.total_out > 0)
    .sort((a, b) => b.breakage_rate - a.breakage_rate)
  const accelerating = items
    .filter((item) => (item.trend_pct ?? 0) >= 25)
    .sort((a, b) => (b.trend_pct ?? 0) - (a.trend_pct ?? 0))
  const soon = critical
    .filter((item) => item.days_remaining !== null && item.days_remaining <= 3)
    .sort((a, b) => (a.days_remaining ?? 99) - (b.days_remaining ?? 99))

  const bullets: string[] = []

  if (critical.length > 0) {
    bullets.push(
      `${critical.length} ${critical.length === 1 ? 'item está' : 'itens estão'} em nível crítico: ${critical
        .slice(0, 4)
        .map((item) => item.name)
        .join(', ')}${critical.length > 4 ? '…' : ''}.`,
    )
  }
  if (soon.length > 0) {
    const first = soon[0]
    bullets.push(
      `Ruptura projetada em até 3 dias para ${first.name} (${formatQty(
        first.current_stock,
      )} ${first.unit} restantes, consumo médio de ${formatQty(
        first.avg_daily_out,
      )} ${first.unit}/dia).`,
    )
  }
  if (warning.length > 0) {
    bullets.push(
      `${warning.length} ${warning.length === 1 ? 'item pede' : 'itens pedem'} reposição preventiva nos próximos 7 dias.`,
    )
  }
  if (highBreakage.length > 0) {
    const top = highBreakage[0]
    bullets.push(
      `Quebras representam ${Math.round(top.breakage_rate * 100)}% do consumo de ${top.name}. Vale revisar armazenamento, manuseio ou treinamento.`,
    )
  }
  if (accelerating.length > 0) {
    const top = accelerating[0]
    bullets.push(
      `Consumo de ${top.name} acelerou ${Math.round(top.trend_pct ?? 0)}% na última semana em relação à anterior.`,
    )
  }
  if (forecast.summary.reorder_estimated_cost > 0) {
    bullets.push(
      `Reposição sugerida estimada em ${formatMoney(
        forecast.summary.reorder_estimated_cost,
      )}${forecast.summary.stock_value > 0 ? ` · valor atual em estoque: ${formatMoney(forecast.summary.stock_value)}` : ''}.`,
    )
  }
  if (bullets.length === 0) {
    bullets.push(
      `Nos últimos ${forecast.window_days} dias o consumo ficou dentro do planejado e nenhum item exige reposição imediata.`,
    )
  }
  if (forecast.summary.avg_confidence < 0.6) {
    bullets.push(
      'Confiança moderada: registre mais movimentações de saída e quebra para refinar as previsões.',
    )
  }

  const headline =
    critical.length > 0
      ? `Atenção: ${critical.length} ${critical.length === 1 ? 'item precisa' : 'itens precisam'} de reposição antes que a operação pare.`
      : warning.length > 0
        ? `Operação estável, mas ${warning.length} ${warning.length === 1 ? 'item merece' : 'itens merecem'} atenção preventiva.`
        : 'Estoque saudável para a janela analisada.'

  const narrative = [
    headline,
    `Análise dos últimos ${forecast.window_days} dias (${forecast.summary.items} itens monitorados, confiança média de ${Math.round(
      forecast.summary.avg_confidence * 100,
    )}%).`,
  ].join(' ')

  return {
    source: 'local',
    narrative,
    bullets,
    generated_at: new Date().toISOString(),
  }
}

function compactForecast(forecast: InventoryForecast) {
  return {
    window_days: forecast.window_days,
    summary: forecast.summary,
    items: forecast.items.slice(0, 25).map((item: ForecastItem) => ({
      name: item.name,
      unit: item.unit,
      current_stock: item.current_stock,
      min_stock: item.min_stock,
      avg_daily_out: item.avg_daily_out,
      days_remaining: item.days_remaining,
      breakage_rate: item.breakage_rate,
      trend_pct: item.trend_pct,
      suggested_qty: item.suggested_qty,
      suggested_cost: item.suggested_cost,
      confidence: item.confidence,
      risk: item.risk,
    })),
  }
}

/**
 * Tenta a Edge Function `ai-insights` (OpenAI-compatível). Se não estiver
 * publicada ou configurada, retorna null para o chamador usar o motor local.
 */
export async function requestRemoteInsights(
  forecast: InventoryForecast,
  segmentLabel?: string,
): Promise<AiInsightResult | null> {
  let timer: number | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('timeout')), 9000)
    })
    const invocation = supabase.functions.invoke('ai-insights', {
      body: { forecast: compactForecast(forecast), segment: segmentLabel },
    })
    const result = (await Promise.race([invocation, timeout])) as {
      data: { narrative?: string; bullets?: string[]; model?: string } | null
      error: unknown
    }
    if (result.error || !result.data?.narrative) return null
    return {
      source: 'ia',
      narrative: result.data.narrative,
      bullets: Array.isArray(result.data.bullets)
        ? result.data.bullets.filter((b): b is string => typeof b === 'string')
        : buildLocalInsights(forecast).bullets,
      generated_at: new Date().toISOString(),
      model: result.data.model,
    }
  } catch {
    return null
  } finally {
    if (timer) window.clearTimeout(timer)
  }
}
