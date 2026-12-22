import { useCallback, useEffect, useState } from 'react'
import { conglomeradoRequest } from '../lib/conglomerado/client'
import { useAuth } from '../context/AuthContext'
import { errorMessage, formatCurrency } from '../lib/format'

type Specialty = 'capilar_quimica' | 'make_eventos' | 'barbearia'

interface Protocol {
  id: string
  code: string
  name: string
  brand: string
  gender: string
  specialty: Specialty
  category_path: string
  master_product_id: string | null
  supplier_name: string | null
  volume_label: string | null
  dose_yield_ml: number | null
  unit_cost: number | null
  cost_per_dose: number | null
  service_price: number | null
  home_care_price: number | null
  service_margin_percent: number | null
  resale_margin_percent: number | null
  split_triplo: Record<string, unknown>
  steps: string[]
  season_tag: string | null
  is_featured: boolean
  images: string[]
}

interface QuoteResult {
  protocol: { id: string; name: string; brand: string; steps: string[] }
  split_triplo: {
    gross_amount: number
    platform_fee_percent: number
    platform_amount: number
    supplier_reserve_percent: number
    supplier_reserve_amount: number
    company_amount: number
    service_margin_percent: number
    cost_per_dose: number
    doses: number
  }
  cross_sell: Array<{
    id: string
    name: string
    brand: string | null
    images: string[]
    price: number | null
    resale_margin_percent: number | null
  }>
}

const SPECIALTIES: Array<{ key: Specialty; label: string }> = [
  { key: 'capilar_quimica', label: 'Capilar & Química' },
  { key: 'make_eventos', label: 'Make & Eventos' },
  { key: 'barbearia', label: 'Barbearia' },
]

const SPECIALTY_LABEL: Record<Specialty, string> = {
  capilar_quimica: 'Capilar & Química',
  make_eventos: 'Make & Eventos',
  barbearia: 'Barbearia',
}

export function SalaoPage() {
  const { company } = useAuth()
  const [specialty, setSpecialty] = useState<Specialty>('capilar_quimica')
  const [protocols, setProtocols] = useState<Protocol[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [quote, setQuote] = useState<QuoteResult | null>(null)
  const [doses, setDoses] = useState<Record<string, number>>({})

  const load = useCallback(async () => {
    if (!company) return
    setLoading(true)
    try {
      setError(null)
      const res = await conglomeradoRequest<{ protocols: Protocol[] }>(
        company.id,
        `/v1/salon/protocols?specialty=${specialty}`,
      )
      setProtocols(res.protocols ?? [])
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company, specialty])

  useEffect(() => {
    void load()
  }, [load])

  const alenka = protocols.filter((p) => p.is_featured && p.season_tag === 'Protocolo Fim de Ano')

  async function registerService(protocol: Protocol) {
    if (!company) return
    setBusyId(protocol.id)
    setError(null)
    setNotice(null)
    try {
      const qty = doses[protocol.id] ?? 1
      await conglomeradoRequest(company.id, '/v1/salon/stock-movements', {
        method: 'POST',
        body: {
          protocol_id: protocol.id,
          master_product_id: protocol.master_product_id ?? undefined,
          quantity: qty,
          direction: 'out',
          reason: 'consumo_atendimento',
          reference_type: 'salon_protocol',
          reference_id: protocol.code,
        },
      })
      const result = await conglomeradoRequest<QuoteResult>(company.id, '/v1/salon/quote', {
        method: 'POST',
        body: { protocol_id: protocol.id, doses: qty, include_home_care: true },
      })
      setQuote(result)
      setNotice(`Baixa automática registrada em stock_movements: ${qty} dose(s) de ${protocol.name}.`)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Beleza & Salão · atendimento</span>
          <h1>Painel de Atendimento</h1>
          <p className="muted">
            Protocolos profissionais, custo por dose e baixa automática de insumos no Split Triplo.
          </p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            Atualizar
          </button>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Especialidades">
        {SPECIALTIES.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={specialty === item.key}
            className={`tab${specialty === item.key ? ' active' : ''}`}
            onClick={() => {
              setSpecialty(item.key)
              setQuote(null)
              setNotice(null)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {alenka.length > 0 && (
        <section className="card alenka-highlight">
          <div className="alenka-head">
            <span className="badge">Destaque de fim de ano</span>
            <h2>Protocolos Alenka · Linha Profissional</h2>
            <p className="muted">
              Reconstrução Counter Shine, BTX Royal Alenka Soft Touch, Kit Royal Look e MUP Color —
              curadoria com fornecedor B2B, margem de serviço e revenda Home Care.
            </p>
          </div>
          <div className="alenka-strip">
            {alenka.map((p) => (
              <div key={p.id} className="alenka-item">
                <strong>{p.name}</strong>
                <span>{p.cost_per_dose != null ? `${formatCurrency(p.cost_per_dose)} / dose` : '—'}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {notice && <div className="alert alert-success" role="status">{notice}</div>}
      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {loading && !protocols.length ? (
        <div className="card">Carregando protocolos…</div>
      ) : (
        <div className="salon-grid">
          {protocols.map((protocol) => (
            <article key={protocol.id} className="card salon-card">
              <div className="salon-card-top">
                <span className="badge">{protocol.brand}</span>
                {protocol.is_featured && <span className="badge badge-accent">Destaque</span>}
              </div>
              <h3>{protocol.name}</h3>
              <p className="muted">
                {SPECIALTY_LABEL[protocol.specialty]} · {protocol.gender}
                {protocol.volume_label ? ` · ${protocol.volume_label}` : ''}
                {protocol.supplier_name ? ` · ${protocol.supplier_name}` : ''}
              </p>
              <div className="salon-metrics">
                <div>
                  <span>Custo / dose</span>
                  <strong>{protocol.cost_per_dose != null ? formatCurrency(protocol.cost_per_dose) : '—'}</strong>
                </div>
                <div>
                  <span>Serviço</span>
                  <strong>{protocol.service_price != null ? formatCurrency(protocol.service_price) : '—'}</strong>
                </div>
                <div>
                  <span>Margem serviço</span>
                  <strong>{protocol.service_margin_percent != null ? `${protocol.service_margin_percent}%` : '—'}</strong>
                </div>
                <div>
                  <span>Home Care</span>
                  <strong>{protocol.home_care_price != null ? formatCurrency(protocol.home_care_price) : '—'}</strong>
                </div>
              </div>
              {protocol.steps.length > 0 && (
                <details className="salon-steps">
                  <summary>Protocolo de aplicação ({protocol.steps.length} passos)</summary>
                  <ol>
                    {protocol.steps.map((step) => <li key={step}>{step}</li>)}
                  </ol>
                </details>
              )}
              <div className="salon-actions">
                <label className="dose-input">
                  <span>Doses</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={doses[protocol.id] ?? 1}
                    onChange={(e) =>
                      setDoses((prev) => ({ ...prev, [protocol.id]: Math.max(1, Number(e.target.value) || 1) }))
                    }
                  />
                </label>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyId === protocol.id}
                  onClick={() => void registerService(protocol)}
                >
                  {busyId === protocol.id ? 'Registrando…' : 'Registrar atendimento'}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {quote && (
        <section className="card salon-quote">
          <div className="quote-head">
            <div>
              <span className="eyebrow">Split Triplo · Strype</span>
              <h2>{quote.protocol.name}</h2>
            </div>
            <span className="badge">{quote.split_triplo.doses} dose(s)</span>
          </div>
          <div className="salon-metrics">
            <div><span>Bruto</span><strong>{formatCurrency(quote.split_triplo.gross_amount)}</strong></div>
            <div><span>Reserva fornecedor</span><strong>{formatCurrency(quote.split_triplo.supplier_reserve_amount)}</strong></div>
            <div><span>Taxa plataforma</span><strong>{formatCurrency(quote.split_triplo.platform_amount)}</strong></div>
            <div><span>Líquido da empresa</span><strong>{formatCurrency(quote.split_triplo.company_amount)}</strong></div>
          </div>
          {quote.cross_sell.length > 0 && (
            <div className="cross-sell">
              <h3>Sugestão de cross-sell · Home Care / revenda</h3>
              <div className="cross-sell-grid">
                {quote.cross_sell.map((item) => (
                  <div key={item.id} className="cross-sell-item">
                    <strong>{item.name}</strong>
                    <span>{item.price != null ? formatCurrency(item.price) : '—'} · margem {item.resale_margin_percent ?? '—'}%</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
