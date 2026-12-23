import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import type { ImportedOffer, SourcingOffer, SourcingSearchResult } from '../lib/types'
import {
  discoverLiveOffers,
  importOffer,
  listImportedOffers,
  priceOffer,
  rankOffers,
  searchLocalOffers,
  syncPrices,
  type DiscoverLiveSummary,
  type SourcingSort,
} from '../modules/sourcing/service'

const SORT_LABEL: Record<SourcingSort, string> = {
  margin: 'Melhor margem líquida',
  price: 'Menor preço sugerido',
  reputation: 'Melhor reputação do vendedor',
  cost: 'Menor custo total',
}

const ALERT_LABEL: Record<string, string> = {
  margin_compressed: 'Margem comprimida',
  negative_margin_paused: 'Pausado (margem negativa)',
  unavailable_paused: 'Pausado (sem estoque no fornecedor)',
}

function reputationClass(score: number): string {
  if (score >= 80) return 'badge-green'
  if (score >= 65) return 'badge-amber'
  return 'badge-gray'
}

export function SourcingPage() {
  const { company, role } = useAuth()
  const canManage = can(role, 'sourcing.manage')

  const [query, setQuery] = useState('')
  const [margin, setMargin] = useState('40')
  const [sort, setSort] = useState<SourcingSort>('margin')
  const [freeShipping, setFreeShipping] = useState(false)
  const [maxPrice, setMaxPrice] = useState('')
  const [autoSync, setAutoSync] = useState(false)

  const [result, setResult] = useState<SourcingSearchResult | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchStage, setSearchStage] = useState<string | null>(null)
  const [liveSummary, setLiveSummary] = useState<DiscoverLiveSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState<string | null>(null)
  const [importedIds, setImportedIds] = useState<Record<string, string>>({})

  const [imported, setImported] = useState<ImportedOffer[]>([])
  const [syncing, setSyncing] = useState(false)

  const marginNumber = useMemo(() => {
    const n = Number(margin.replace(',', '.'))
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), 90) : 40
  }, [margin])

  const loadImported = useCallback(async () => {
    if (!company) return
    try {
      const rows = await listImportedOffers(company.id)
      setImported(rows)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [company])

  useEffect(() => {
    void loadImported()
  }, [loadImported])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: ['totem_catalog'],
    onChange: () => {
      void loadImported()
    },
  })

  function flash(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice((prev) => (prev === message ? null : prev)), 5000)
  }

  // Simulador de lucro em tempo real: reprecifica localmente conforme a margem.
  const offers = useMemo(() => {
    if (!result) return []
    const max = maxPrice.trim() === '' ? null : Number(maxPrice.replace(',', '.'))
    const priced = result.offers.map((o) => priceOffer(o, result.fee_percent, marginNumber))
    return rankOffers(
      priced,
      {
        free_shipping: freeShipping,
        max_price: Number.isFinite(max as number) ? max : null,
      },
      sort,
    )
  }, [result, marginNumber, freeShipping, maxPrice, sort])

  async function runSearch(forceLive = false) {
    if (!company) return
    const q = query.trim()
    if (q.length < 2) {
      setError('Digite ao menos 2 caracteres para buscar ofertas.')
      return
    }
    setSearching(true)
    setError(null)
    setNotice(null)
    setLiveSummary(null)
    setSearchStage(forceLive ? 'Capturando ao vivo nos fornecedores (pode levar até 30s)…' : 'Consultando o catálogo local…')
    try {
      if (!forceLive) {
        const local = await searchLocalOffers(company.id, q, marginNumber)
        if (local.count > 0) {
          setResult(local)
          setNotice(`${local.count} oferta(s) encontrada(s) no catálogo local. Use “Buscar fora” para capturar novos fornecedores.`)
          return
        }
        setSearchStage('Sem resultados locais — capturando ao vivo nos fornecedores…')
      }
      const live = await discoverLiveOffers(company.id, q, marginNumber)
      setResult(live.result)
      setLiveSummary(live.summary)
      const okAdapters = live.summary.adapters.filter((a) => a.status === 'ok').map((a) => a.adapter)
      flash(
        `Captura ao vivo concluída: ${live.summary.offers_found} oferta(s) · ${live.summary.products_created} produto(s) novo(s)${okAdapters.length ? ` · fontes: ${okAdapters.join(', ')}` : ''}.`,
      )
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSearching(false)
      setSearchStage(null)
    }
  }

  async function handleImport(offer: SourcingOffer) {
    if (!company) return
    setImporting(offer.external_id)
    setError(null)
    try {
      const res = await importOffer(company.id, offer, marginNumber, autoSync)
      setImportedIds((prev) => ({ ...prev, [offer.external_id]: res.catalog_id }))
      flash(
        `"${res.name}" publicado no Totem e no Checkout Strype por ${formatCurrency(Number(res.price))}.`,
      )
      await loadImported()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setImporting(null)
    }
  }

  async function handleSync() {
    if (!company) return
    setSyncing(true)
    setError(null)
    try {
      const res = await syncPrices(company.id)
      const parts = [
        `${res.checked} oferta(s) verificada(s)`,
        `${res.changed} com custo alterado`,
        `${res.repriced} repreçada(s)`,
        `${res.alerts} alerta(s) de margem`,
        `${res.paused} pausada(s)`,
      ]
      flash(`Sincronização (${res.provider}${res.fallback ? ' · fallback' : ''}): ${parts.join(' · ')}.`)
      await loadImported()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSyncing(false)
    }
  }

  if (!company) return null

  const providerLabel = result
    ? result.provider === 'catalogo_local'
      ? 'Catálogo local'
      : result.provider === 'captura_ao_vivo'
        ? 'Captura ao vivo'
        : result.provider === 'sandbox' || result.fallback
          ? 'Sandbox (fallback)'
          : 'Mercado Livre'
    : ''

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Radar de Ofertas</h1>
          <p className="muted">
            Busque ofertas por palavra-chave, simule o lucro com a taxa Strype e publique no
            catálogo do <strong>Totem</strong> e do <strong>Checkout Strype</strong> em 1 clique.
          </p>
        </div>
        <div className="page-head-actions">
          {result && (
            <span className="badge badge-gray">
              Taxa Strype {formatNumber(result.fee_percent, 2)}%
            </span>
          )}
          {canManage && (
            <button className="btn small" onClick={() => void handleSync()} disabled={syncing}>
              {syncing ? 'Sincronizando…' : 'Sincronizar preços'}
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      {searching && searchStage && (
        <div className="sourcing-live-banner" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" style={{ width: 20, height: 20, margin: 0 }} />
          <span>{searchStage}</span>
        </div>
      )}
      {liveSummary && !searching && (
        <div className="muted small" style={{ marginTop: 8 }}>
          Execução <code>{liveSummary.run_id.slice(0, 8)}</code> ·{' '}
          {liveSummary.adapters.map((a) => `${a.adapter}: ${a.status}${a.offers ? ` (${a.offers})` : ''}`).join(' · ')}
        </div>
      )}

      <form
        className="card sourcing-search"
        onSubmit={(event) => {
          event.preventDefault()
          void runSearch()
        }}
      >
        <div className="sourcing-search-row">
          <label className="field sourcing-query">
            <span>Produto ou palavra-chave</span>
            <input
              className="input"
              placeholder="Ex.: caneca térmica, fone bluetooth, organizador…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="field sourcing-margin">
            <span>Margem desejada (%)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={90}
              step={1}
              value={margin}
              onChange={(e) => setMargin(e.target.value)}
            />
          </label>
          <button className="btn primary" type="submit" disabled={searching}>
            {searching ? 'Buscando…' : 'Buscar ofertas'}
          </button>
          <button
            className="btn"
            type="button"
            disabled={searching || query.trim().length < 2}
            onClick={() => void runSearch(true)}
            title="Dispara a captura ao vivo nos adapters do conglomerado"
          >
            Buscar fora
          </button>
        </div>

        <div className="sourcing-filters">
          <label className="field">
            <span>Ordenar por</span>
            <select
              className="input"
              value={sort}
              onChange={(e) => setSort(e.target.value as SourcingSort)}
            >
              {(Object.keys(SORT_LABEL) as SourcingSort[]).map((key) => (
                <option key={key} value={key}>
                  {SORT_LABEL[key]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Preço sugerido até (R$)</span>
            <input
              className="input"
              type="number"
              min={0}
              step="0.01"
              placeholder="Sem limite"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
            />
          </label>
          <label className="sourcing-check">
            <input
              type="checkbox"
              checked={freeShipping}
              onChange={(e) => setFreeShipping(e.target.checked)}
            />
            <span>Somente frete grátis</span>
          </label>
          <label className="sourcing-check">
            <input
              type="checkbox"
              checked={autoSync}
              onChange={(e) => setAutoSync(e.target.checked)}
            />
            <span>Sincronizar preço automaticamente ao importar</span>
          </label>
        </div>

        {result && (
          <p className="muted small sourcing-result-meta">
            {result.count} oferta(s) para “{result.query}” · provedor{' '}
            <strong>{providerLabel}</strong> · margem alvo {formatNumber(marginNumber, 1)}% · busca em{' '}
            {formatDateTime(result.generated_at)}
          </p>
        )}
      </form>

      {result && offers.length === 0 && (
        <div className="card">
          <p className="muted">Nenhuma oferta atende aos filtros atuais. Ajuste a margem ou os filtros.</p>
        </div>
      )}

      {offers.length > 0 && (
        <div className="sourcing-grid">
          {offers.map((offer) => {
            const published = importedIds[offer.external_id]
            const score = Number(offer.seller_reputation ?? 0)
            const available = Number(offer.available_quantity ?? 0)
            return (
              <article key={`${offer.origin}:${offer.external_id}`} className="offer-card">
                <header className="offer-head">
                  <div>
                    <span className="badge badge-blue">
                      {offer.origin === 'mercado_livre' ? 'Mercado Livre' : offer.origin}
                    </span>
                    {offer.free_shipping && <span className="badge badge-green">Frete grátis</span>}
                  </div>
                  <span className="muted small">{offer.external_id}</span>
                </header>

                <h3 className="offer-title">{offer.title}</h3>

                <div className="offer-seller">
                  <span>{offer.seller_nickname ?? 'Vendedor'} </span>
                  <span className={`badge ${reputationClass(score)}`}>Reputação {formatNumber(score, 0)}</span>
                  {available > 0 ? (
                    <span className="muted small">{available} em estoque</span>
                  ) : (
                    <span className="badge badge-red">Sem estoque</span>
                  )}
                </div>

                <div className="offer-price-block">
                  <span className="offer-price-label">Preço de venda sugerido</span>
                  <strong className="offer-price">{formatCurrency(Number(offer.suggested_price ?? 0))}</strong>
                </div>

                <div className="offer-metrics">
                  <div>
                    <span>Custo + frete</span>
                    <strong>{formatCurrency(Number(offer.total_cost ?? 0))}</strong>
                  </div>
                  <div>
                    <span>Taxa Strype</span>
                    <strong>− {formatCurrency(Number(offer.fee_amount ?? 0))}</strong>
                  </div>
                  <div>
                    <span>Lucro líquido</span>
                    <strong className="offer-profit">{formatCurrency(Number(offer.profit ?? 0))}</strong>
                  </div>
                  <div>
                    <span>Margem / ROI</span>
                    <strong>
                      {formatNumber(Number(offer.margin_percent ?? 0), 1)}% ·{' '}
                      {formatNumber(Number(offer.roi_percent ?? 0), 0)}%
                    </strong>
                  </div>
                </div>

                <div className="offer-actions">
                  <button
                    className="btn small primary"
                    disabled={!canManage || importing === offer.external_id || Boolean(published)}
                    onClick={() => void handleImport(offer)}
                  >
                    {published
                      ? 'Publicado no Totem'
                      : importing === offer.external_id
                        ? 'Importando…'
                        : 'Importar para o Catálogo (1-Clique)'}
                  </button>
                  {offer.permalink && (
                    <a
                      className="btn small ghost"
                      href={offer.permalink}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Ver oferta
                    </a>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}

      <section className="card sourcing-imported">
        <div className="sourcing-imported-head">
          <div>
            <h2>Ofertas importadas</h2>
            <p className="muted small">
              Itens dropshipping publicados no catálogo. A sincronização revalida custo e
              disponibilidade e alerta ou pausa o item se a margem comprimir.
            </p>
          </div>
          <span className="badge badge-gray">{imported.length} item(ns)</span>
        </div>

        {imported.length === 0 ? (
          <p className="muted small">
            Nenhuma oferta importada ainda. Faça uma busca acima e use “Importar para o Catálogo”.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th>Preço</th>
                  <th>Custo</th>
                  <th>Margem alvo</th>
                  <th>Auto sync</th>
                  <th>Status</th>
                  <th>Última varredura</th>
                </tr>
              </thead>
              <tbody>
                {imported.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.name}</strong>
                      <div className="muted small">{item.supplier_external_id ?? '—'}</div>
                    </td>
                    <td>{formatCurrency(Number(item.price))}</td>
                    <td>{item.cost_price != null ? formatCurrency(Number(item.cost_price)) : '—'}</td>
                    <td>{item.markup_percent != null ? `${formatNumber(Number(item.markup_percent), 1)}%` : '—'}</td>
                    <td>
                      {item.auto_sync_price ? (
                        <span className="badge badge-blue">Ativo</span>
                      ) : (
                        <span className="badge badge-gray">Manual</span>
                      )}
                    </td>
                    <td>
                      {!item.active ? (
                        <span className="badge badge-red">Pausado</span>
                      ) : item.sync_alert ? (
                        <span className="badge badge-amber">
                          {ALERT_LABEL[item.sync_alert] ?? item.sync_alert}
                        </span>
                      ) : (
                        <span className="badge badge-green">Publicado</span>
                      )}
                    </td>
                    <td className="muted small">
                      {item.last_price_sync_at ? formatDateTime(item.last_price_sync_at) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
