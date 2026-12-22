import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime, formatNumber } from '../lib/format'
import { conglomeradoRequest } from '../lib/conglomerado/client'
import { useRealtimeRefresh } from '../lib/realtime'
import { buildPixQrSvg, formatCep, normalizePixPayload } from '../lib/pix'
import type {
  StrypeAccount,
  StrypeEventLog,
  StrypeLedgerEntry,
  StrypeMethod,
  StrypePayout,
  StrypeSplit,
  StrypeTransaction,
  StrypeWebhook,
} from '../lib/types'
import {
  checkoutUrl,
  confirmCharge,
  createCharge,
  createWebhook,
  deleteWebhook,
  getAccount,
  listEventLogs,
  listLedger,
  listPayouts,
  listSplits,
  listTransactions,
  listWebhooks,
  newIdempotencyKey,
  refundTransaction,
  releaseSettlements,
  requestPayout,
  retryEvent,
  updateAccount,
} from '../modules/strype/service'

type TabKey = 'charges' | 'ledger' | 'payouts' | 'events' | 'settings'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'charges', label: 'Cobranças' },
  { key: 'ledger', label: 'Livro-Razão' },
  { key: 'payouts', label: 'Repasses' },
  { key: 'events', label: 'Eventos & Webhooks' },
  { key: 'settings', label: 'Configurações' },
]

const TX_STATUS_LABEL: Record<string, string> = {
  created: 'Criada',
  processing: 'Processando',
  approved: 'Aprovada',
  failed: 'Recusada',
  refunded: 'Estornada',
}

const TX_STATUS_CLASS: Record<string, string> = {
  created: 'badge-gray',
  processing: 'badge-amber',
  approved: 'badge-green',
  failed: 'badge-red',
  refunded: 'badge-blue',
}

const METHOD_LABEL: Record<StrypeMethod, string> = {
  pix: 'Pix',
  card: 'Cartão',
  payment_link: 'Link de pagamento',
}

const PAYOUT_STATUS_LABEL: Record<string, string> = {
  requested: 'Solicitado',
  processing: 'Processando',
  completed: 'Concluído',
  failed: 'Falhou',
  cancelled: 'Cancelado',
}

const PAYOUT_STATUS_CLASS: Record<string, string> = {
  requested: 'badge-amber',
  processing: 'badge-amber',
  completed: 'badge-green',
  failed: 'badge-red',
  cancelled: 'badge-gray',
}

const BUCKET_LABEL: Record<string, string> = {
  company_available: 'Disponível (empresa)',
  company_pending: 'A receber (empresa)',
  platform_revenue: 'Receita da plataforma',
  clearing: 'Clearing',
  payout_payable: 'Repasses a pagar',
}

const EVENT_LABEL: Record<string, string> = {
  'strype.payment.approved': 'Pagamento aprovado',
  'strype.payment.failed': 'Pagamento recusado',
  'strype.payment.refunded': 'Pagamento estornado',
  'strype.payout.completed': 'Repasse concluído',
  'strype.payout.failed': 'Repasse falhou',
  'logistics.order.dispatched': 'Pedido despachado',
  'logistics.order.delivered': 'Pedido entregue',
}

export function StrypePage() {
  const { company, role } = useAuth()
  const canManage = can(role, 'finance.manage')
  const isAdmin = can(role, 'company.manage')

  const [tab, setTab] = useState<TabKey>('charges')
  const [account, setAccount] = useState<StrypeAccount | null>(null)
  const [transactions, setTransactions] = useState<StrypeTransaction[]>([])
  const [ledger, setLedger] = useState<StrypeLedgerEntry[]>([])
  const [splits, setSplits] = useState<StrypeSplit[]>([])
  const [payouts, setPayouts] = useState<StrypePayout[]>([])
  const [events, setEvents] = useState<StrypeEventLog[]>([])
  const [webhooks, setWebhooks] = useState<StrypeWebhook[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Nova cobrança
  const [chargeForm, setChargeForm] = useState({
    amount: '',
    method: 'pix' as StrypeMethod,
    description: '',
    customer_name: '',
    customer_email: '',
    customer_phone: '',
    customer_cep: '',
    shipping_address: '',
  })
  const [lastCharge, setLastCharge] = useState<StrypeTransaction | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // Cross-sell Home Care / revenda (curadoria Beauty B2B) no checkout Strype
  const [crossSell, setCrossSell] = useState<Array<{ id: string; name: string; brand: string | null; price: number | null; resale_margin_percent: number | null }>>([])

  // Repasse
  const [payoutForm, setPayoutForm] = useState({ amount: '', pix_key: '' })

  // Configurações
  const [settingsForm, setSettingsForm] = useState({
    fee: '',
    settlementDays: '',
    pixKey: '',
  })

  // Webhook
  const [webhookForm, setWebhookForm] = useState({ url: '', description: '' })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [acc, txs, led, spl, pays, evs, hooks] = await Promise.all([
        getAccount(company.id),
        listTransactions(company.id),
        listLedger(company.id),
        listSplits(company.id),
        listPayouts(company.id),
        listEventLogs(company.id),
        listWebhooks(company.id).catch(() => [] as StrypeWebhook[]),
      ])
      setAccount(acc)
      setTransactions(txs)
      setLedger(led)
      setSplits(spl)
      setPayouts(pays)
      setEvents(evs)
      setWebhooks(hooks)
      if (acc) {
        setSettingsForm((prev) => ({
          fee: prev.fee || String(acc.platform_fee_percent),
          settlementDays: prev.settlementDays || String(acc.settlement_days),
          pixKey: prev.pixKey || acc.pix_key || '',
        }))
        setPayoutForm((prev) => ({ ...prev, pix_key: prev.pix_key || acc.pix_key || '' }))
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!company) return
    let cancelled = false
    conglomeradoRequest<{ products: typeof crossSell }>(company.id, '/v1/salon/products?usage=home_care')
      .then((res) => {
        if (cancelled) return
        const seen = new Set<string>()
        const unique = (res.products ?? []).filter((p) => !seen.has(p.id) && seen.add(p.id))
        setCrossSell(unique.slice(0, 3))
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [company])

  // Libera automaticamente liquidações vencidas (D+N) ao abrir o painel
  useEffect(() => {
    if (!company || !canManage) return
    let active = true
    releaseSettlements(company.id)
      .then((res) => {
        if (active && res.released_count > 0) {
          setNotice(
            `${res.released_count} cobrança(s) liberada(s) para o saldo disponível (${formatCurrency(res.released_amount)}).`,
          )
          void load()
        }
      })
      .catch(() => {
        /* sem permissão ou migration pendente — silencioso */
      })
    return () => {
      active = false
    }
  }, [company, canManage, load])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: [
      'strype_accounts',
      'strype_transactions',
      'strype_ledger',
      'strype_splits',
      'strype_payouts',
      'strype_event_logs',
      'strype_webhooks',
    ],
    onChange: () => {
      void load()
    },
  })

  const summary = useMemo(() => {
    const activeSplits = splits.filter((s) => s.status !== 'reversed')
    const gross = activeSplits.reduce((acc, s) => acc + Number(s.gross_amount), 0)
    const fees = activeSplits.reduce((acc, s) => acc + Number(s.platform_amount), 0)
    const net = activeSplits.reduce((acc, s) => acc + Number(s.company_amount), 0)
    const approvedCount = transactions.filter((t) => t.status === 'approved' || t.status === 'refunded').length
    return { gross, fees, net, approvedCount }
  }, [splits, transactions])

  if (!company) return null

  function flash(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice((prev) => (prev === message ? null : prev)), 4500)
  }

  async function handleCreateCharge(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    const amount = Number(chargeForm.amount.replace(',', '.'))
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Informe um valor maior que zero.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await createCharge({
        company_id: company.id,
        amount,
        method: chargeForm.method,
        description: chargeForm.description || null,
        customer_name: chargeForm.customer_name || null,
        customer_email: chargeForm.customer_email || null,
        customer_phone: chargeForm.customer_phone || null,
        customer_cep: chargeForm.customer_cep || null,
        shipping_address: chargeForm.shipping_address || null,
        idempotency_key: newIdempotencyKey('charge'),
      })
      setLastCharge(result.transaction)
      setChargeForm({
        amount: '',
        method: chargeForm.method,
        description: '',
        customer_name: '',
        customer_email: '',
        customer_phone: '',
        customer_cep: '',
        shipping_address: '',
      })
      flash(
        result.transaction.status === 'approved'
          ? `Cobrança ${result.transaction.code} aprovada!`
          : result.transaction.status === 'failed'
            ? `Cobrança ${result.transaction.code} recusada.`
            : `Cobrança ${result.transaction.code} criada (${METHOD_LABEL[result.transaction.method]}).`,
      )
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleConfirm(tx: StrypeTransaction, outcome: 'approved' | 'failed') {
    setBusy(true)
    setError(null)
    try {
      const result = await confirmCharge(
        {
          transaction_id: tx.id,
          outcome,
          simulate: outcome === 'approved' ? 'approve' : 'decline',
        },
        company?.id,
      )
      if (lastCharge?.id === tx.id) setLastCharge(result.transaction)
      flash(
        outcome === 'approved'
          ? `Cobrança ${tx.code} aprovada — pedido enviado para expedição.`
          : `Cobrança ${tx.code} recusada.`,
      )
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleRefund(tx: StrypeTransaction) {
    const reason = window.prompt(`Motivo do estorno de ${tx.code} (opcional):`, 'Solicitação do cliente')
    if (reason === null) return
    setBusy(true)
    setError(null)
    try {
      if (!company) return
      await refundTransaction(company.id, tx.id, reason || null)
      flash(`Cobrança ${tx.code} estornada. Lançamentos reversos registrados no ledger.`)
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handlePayout(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    const amount = Number(payoutForm.amount.replace(',', '.'))
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Informe um valor válido para o repasse.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payout = await requestPayout({
        company_id: company.id,
        amount,
        pix_key: payoutForm.pix_key || account?.pix_key || null,
        idempotency_key: newIdempotencyKey('payout'),
      })
      setPayoutForm({ amount: '', pix_key: payoutForm.pix_key })
      flash(
        payout.status === 'completed'
          ? `Repasse ${payout.code} concluído (${formatCurrency(payout.amount)}).`
          : payout.status === 'failed'
            ? `Repasse ${payout.code} falhou: ${payout.failure_reason ?? 'erro no liquidante'}. Saldo devolvido.`
            : `Repasse ${payout.code} solicitado e na fila do liquidante.`,
      )
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      const fee = Number(settingsForm.fee.replace(',', '.'))
      const days = Number(settingsForm.settlementDays)
      await updateAccount(company.id, {
        feePercent: Number.isFinite(fee) ? fee : null,
        settlementDays: Number.isFinite(days) ? days : null,
        pixKey: settingsForm.pixKey || null,
      })
      flash('Conta Strype atualizada.')
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleAddWebhook(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await createWebhook(company.id, webhookForm.url.trim(), webhookForm.description.trim() || null)
      setWebhookForm({ url: '', description: '' })
      flash('Webhook cadastrado.')
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteWebhook(hook: StrypeWebhook) {
    if (!window.confirm(`Remover o webhook ${hook.url}?`)) return
    setBusy(true)
    try {
      if (!company) return
      await deleteWebhook(company.id, hook.id)
      flash('Webhook removido.')
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleRetryEvent(ev: StrypeEventLog) {
    setBusy(true)
    try {
      if (!company) return
      await retryEvent(company.id, ev.id)
      flash(`Evento ${ev.event_type} reenviado (tentativa registrada).`)
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000)
    } catch {
      setError('Não foi possível copiar. Selecione o texto manualmente.')
    }
  }

  const activeLast = lastCharge
    ? transactions.find((t) => t.id === lastCharge.id) ?? lastCharge
    : null

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Strype</h1>
          <p className="muted">
            Motor de pagamentos e liquidação de <strong>{company.name}</strong> — conta própria,
            ledger de dupla entrada, split automático e repasses.
          </p>
        </div>
        <div className="page-head-actions">
          <span className="badge badge-gray">Adapter: {account?.provider ?? 'sandbox'}</span>
          <button className="btn small" onClick={() => void load()} disabled={busy}>
            Atualizar
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="stat-grid">
        <div className="stat-card static">
          <span className="stat-label">Saldo disponível</span>
          <span className="stat-value">{formatCurrency(account?.available_balance ?? 0)}</span>
          <span className="stat-hint">liberado para repasse</span>
        </div>
        <div className="stat-card static">
          <span className="stat-label">Saldo a liberar</span>
          <span className="stat-value">{formatCurrency(account?.pending_balance ?? 0)}</span>
          <span className="stat-hint">
            liquida em D+{account?.settlement_days ?? 0}
          </span>
        </div>
        <div className="stat-card static">
          <span className="stat-label">Vendas aprovadas</span>
          <span className="stat-value">{formatCurrency(summary.gross)}</span>
          <span className="stat-hint">{summary.approvedCount} cobrança(s)</span>
        </div>
        <div className="stat-card static">
          <span className="stat-label">Taxas da plataforma</span>
          <span className="stat-value">{formatCurrency(summary.fees)}</span>
          <span className="stat-hint">
            {formatNumber(account?.platform_fee_percent ?? 0)}% · líquido {formatCurrency(summary.net)}
          </span>
        </div>
      </div>

      <div className="tabs strype-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={`tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && !account ? (
        <div className="card">Carregando dados financeiros…</div>
      ) : (
        <>
          {tab === 'charges' && (
            <div className="strype-charges-grid">
              {canManage && (
                <div className="card">
                  <h2>Nova cobrança</h2>
                  <form className="form" onSubmit={(e) => void handleCreateCharge(e)}>
                    <div className="row-form">
                      <label className="field">
                        <span>Valor (R$)</span>
                        <input
                          className="input"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={chargeForm.amount}
                          onChange={(e) => setChargeForm({ ...chargeForm, amount: e.target.value })}
                          required
                        />
                      </label>
                      <label className="field">
                        <span>Forma</span>
                        <select
                          className="input"
                          value={chargeForm.method}
                          onChange={(e) =>
                            setChargeForm({ ...chargeForm, method: e.target.value as StrypeMethod })
                          }
                        >
                          <option value="pix">Pix (QR Code)</option>
                          <option value="card">Cartão (tokenizado)</option>
                          <option value="payment_link">Link de pagamento (checkout)</option>
                        </select>
                      </label>
                    </div>
                    <label className="field">
                      <span>Descrição</span>
                      <input
                        className="input"
                        placeholder="Ex.: Pedido #1024 — Combo família"
                        value={chargeForm.description}
                        onChange={(e) => setChargeForm({ ...chargeForm, description: e.target.value })}
                      />
                    </label>
                    <div className="row-form">
                      <label className="field">
                        <span>Cliente</span>
                        <input
                          className="input"
                          placeholder="Nome do cliente"
                          value={chargeForm.customer_name}
                          onChange={(e) => setChargeForm({ ...chargeForm, customer_name: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>CEP de entrega</span>
                        <input
                          className="input"
                          inputMode="numeric"
                          placeholder="00000-000"
                          value={chargeForm.customer_cep}
                          onChange={(e) =>
                            setChargeForm({ ...chargeForm, customer_cep: formatCep(e.target.value) })
                          }
                        />
                      </label>
                    </div>
                    <div className="row-form">
                      <label className="field">
                        <span>E-mail (opcional)</span>
                        <input
                          className="input"
                          type="email"
                          placeholder="cliente@email.com"
                          value={chargeForm.customer_email}
                          onChange={(e) => setChargeForm({ ...chargeForm, customer_email: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>Telefone (opcional)</span>
                        <input
                          className="input"
                          placeholder="(11) 99999-0000"
                          value={chargeForm.customer_phone}
                          onChange={(e) => setChargeForm({ ...chargeForm, customer_phone: e.target.value })}
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>Endereço de entrega (opcional)</span>
                      <input
                        className="input"
                        placeholder="Rua, número, bairro, cidade"
                        value={chargeForm.shipping_address}
                        onChange={(e) => setChargeForm({ ...chargeForm, shipping_address: e.target.value })}
                      />
                    </label>
                    <p className="muted small">
                      Ao aprovar, o valor líquido entra no <strong>saldo a liberar</strong>, a taxa da
                      plataforma ({formatNumber(account?.platform_fee_percent ?? 0)}%) é retida no split e o
                      pedido entra automaticamente na expedição com a taxa da zona do CEP.
                    </p>
                    <button className="btn primary full" type="submit" disabled={busy}>
                      {busy ? 'Processando…' : 'Criar cobrança'}
                    </button>
                  </form>
                </div>
              )}

              {crossSell.length > 0 && (
                <div className="card strype-cross-sell">
                  <span className="eyebrow">Cross-sell · Home Care / revenda</span>
                  <h2>Leve junto no checkout</h2>
                  <p className="muted">Sugestões da curadoria Beauty B2B com margem de revenda.</p>
                  <div className="cross-sell-grid">
                    {crossSell.map((item) => (
                      <div key={item.id} className="cross-sell-item">
                        <strong>{item.name}</strong>
                        <span>
                          {item.price != null ? formatCurrency(item.price) : '—'}
                          {item.resale_margin_percent != null ? ` · ${item.resale_margin_percent}% margem` : ''}
                        </span>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() =>
                            setChargeForm((prev) => ({
                              ...prev,
                              amount: String(item.price ?? ''),
                              description: `Revenda Home Care · ${item.name}`,
                            }))
                          }
                        >
                          Incluir na cobrança
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="card">
                <h2>Cobrança em destaque</h2>
                {!activeLast ? (
                  <p className="muted">
                    Crie uma cobrança para acompanhar aqui o QR Code Pix, o link do checkout e as
                    simulações do adapter sandbox.
                  </p>
                ) : (
                  <div className="strype-last-charge">
                    <div className="strype-last-head">
                      <div>
                        <strong>{activeLast.code}</strong>
                        <div className="muted small">
                          {METHOD_LABEL[activeLast.method]} · {formatCurrency(activeLast.amount)} ·{' '}
                          {formatDateTime(activeLast.created_at)}
                        </div>
                      </div>
                      <span className={`badge ${TX_STATUS_CLASS[activeLast.status]}`}>
                        {TX_STATUS_LABEL[activeLast.status]}
                      </span>
                    </div>

                    {activeLast.method === 'pix' && activeLast.pix_code && activeLast.status === 'processing' && (
                      <div className="strype-pix-box">
                        <div
                          className="strype-qr"
                          dangerouslySetInnerHTML={{
                            __html: buildPixQrSvg(normalizePixPayload(activeLast.pix_code)),
                          }}
                        />
                        <div className="strype-pix-copy">
                          <code>{activeLast.pix_code}</code>
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => void copyText(activeLast.pix_code ?? '', `pix-${activeLast.id}`)}
                          >
                            {copiedKey === `pix-${activeLast.id}` ? 'Copiado!' : 'Copiar Pix'}
                          </button>
                        </div>
                      </div>
                    )}

                    {(activeLast.method === 'payment_link' || activeLast.method === 'card') &&
                      (activeLast.status === 'created' || activeLast.status === 'processing') && (
                      <div className="strype-link-box">
                        <span className="muted small">Link do checkout white-label</span>
                        <div className="strype-pix-copy">
                          <code>{checkoutUrl(activeLast.checkout_token)}</code>
                          <button
                            type="button"
                            className="btn small"
                            onClick={() =>
                              void copyText(checkoutUrl(activeLast.checkout_token), `link-${activeLast.id}`)
                            }
                          >
                            {copiedKey === `link-${activeLast.id}` ? 'Copiado!' : 'Copiar link'}
                          </button>
                        </div>
                        <a
                          className="btn small ghost"
                          href={`#/checkout/${activeLast.checkout_token}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Abrir checkout
                        </a>
                      </div>
                    )}

                    {canManage && (activeLast.status === 'created' || activeLast.status === 'processing') && (
                      <div className="actions">
                        <button
                          className="btn primary small"
                          disabled={busy}
                          onClick={() => void handleConfirm(activeLast, 'approved')}
                        >
                          Simular aprovação
                        </button>
                        <button
                          className="btn ghost small"
                          disabled={busy}
                          onClick={() => void handleConfirm(activeLast, 'failed')}
                        >
                          Simular recusa
                        </button>
                      </div>
                    )}

                    {activeLast.status === 'failed' && activeLast.failure_reason && (
                      <div className="alert error">{activeLast.failure_reason}</div>
                    )}

                    {activeLast.status === 'approved' && (
                      <p className="muted small">
                        Aprovada em {formatDateTime(activeLast.paid_at)} · líquido{' '}
                        {formatCurrency(activeLast.net_amount)} · liberação em{' '}
                        {formatDateTime(activeLast.available_at)}. Pedido já está na expedição.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="card strype-table-card">
                <h2>Cobranças</h2>
                {transactions.length === 0 ? (
                  <p className="muted">Nenhuma cobrança criada ainda.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Cobrança</th>
                          <th>Forma</th>
                          <th>Cliente</th>
                          <th>Valor</th>
                          <th>Taxa</th>
                          <th>Líquido</th>
                          <th>Status</th>
                          <th>Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td>
                              <strong>{tx.code}</strong>
                              <div className="muted small">{formatDateTime(tx.created_at)}</div>
                              {tx.description && <div className="muted small">{tx.description}</div>}
                            </td>
                            <td className="nowrap">{METHOD_LABEL[tx.method]}</td>
                            <td>
                              {tx.customer_name ?? '—'}
                              {tx.customer_cep && <div className="muted small">CEP {tx.customer_cep}</div>}
                            </td>
                            <td className="nowrap">{formatCurrency(tx.amount)}</td>
                            <td className="nowrap muted">{formatCurrency(tx.fee_amount)}</td>
                            <td className="nowrap">{formatCurrency(tx.net_amount)}</td>
                            <td>
                              <span className={`badge ${TX_STATUS_CLASS[tx.status]}`}>
                                {TX_STATUS_LABEL[tx.status]}
                              </span>
                            </td>
                            <td>
                              <div className="strype-row-actions">
                                {canManage && (tx.status === 'created' || tx.status === 'processing') && (
                                  <>
                                    <button
                                      className="btn small primary"
                                      disabled={busy}
                                      onClick={() => void handleConfirm(tx, 'approved')}
                                    >
                                      Aprovar
                                    </button>
                                    <button
                                      className="btn small ghost"
                                      disabled={busy}
                                      onClick={() => void handleConfirm(tx, 'failed')}
                                    >
                                      Recusar
                                    </button>
                                  </>
                                )}
                                {canManage && tx.status === 'approved' && (
                                  <button
                                    className="btn small danger"
                                    disabled={busy}
                                    onClick={() => void handleRefund(tx)}
                                  >
                                    Estornar
                                  </button>
                                )}
                                {(tx.method === 'payment_link' || tx.method === 'card') &&
                                  tx.status !== 'refunded' && (
                                    <a
                                      className="btn small ghost"
                                      href={`#/checkout/${tx.checkout_token}`}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      Checkout
                                    </a>
                                  )}
                                {tx.status === 'failed' && tx.failure_reason && (
                                  <span className="muted small">{tx.failure_reason}</span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'ledger' && (
            <div className="card">
              <h2>Livro-Razão imutável</h2>
              <p className="muted small">
                Contabilidade de dupla entrada: cada movimentação gera débito e crédito de mesmo valor.
                Lançamentos não podem ser alterados nem removidos.
              </p>
              {ledger.length === 0 ? (
                <p className="muted">Nenhum lançamento registrado ainda.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Data</th>
                        <th>Descrição</th>
                        <th>Conta</th>
                        <th>Débito</th>
                        <th>Crédito</th>
                        <th>Saldo após</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.map((entry) => (
                        <tr key={entry.id}>
                          <td className="nowrap muted small">{formatDateTime(entry.created_at)}</td>
                          <td>
                            {entry.description}
                            <div className="muted small">
                              {entry.reference_type}
                              {entry.reference_id ? ` · ${entry.reference_id.slice(0, 8)}…` : ''}
                            </div>
                          </td>
                          <td className="nowrap">
                            <span className={`badge ${entry.bucket === 'platform_revenue' ? 'badge-amber' : entry.bucket.startsWith('company') ? 'badge-blue' : 'badge-gray'}`}>
                              {BUCKET_LABEL[entry.bucket] ?? entry.bucket}
                            </span>
                          </td>
                          <td className="nowrap strype-debit">
                            {entry.direction === 'debit' ? formatCurrency(entry.amount) : '—'}
                          </td>
                          <td className="nowrap strype-credit">
                            {entry.direction === 'credit' ? formatCurrency(entry.amount) : '—'}
                          </td>
                          <td className="nowrap muted">
                            {entry.balance_after !== null ? formatCurrency(entry.balance_after) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'payouts' && (
            <div className="strype-payouts-grid">
              {canManage && (
                <div className="card">
                  <h2>Solicitar repasse</h2>
                  <p className="muted small">
                    Disponível: <strong>{formatCurrency(account?.available_balance ?? 0)}</strong>. O valor é
                    reservado no ledger (disponível → repasses a pagar) e enviado ao adapter
                    <strong> {account?.provider ?? 'sandbox'}</strong>.
                  </p>
                  <form className="form" onSubmit={(e) => void handlePayout(e)}>
                    <label className="field">
                      <span>Valor (R$)</span>
                      <input
                        className="input"
                        inputMode="decimal"
                        placeholder="0,00"
                        value={payoutForm.amount}
                        onChange={(e) => setPayoutForm({ ...payoutForm, amount: e.target.value })}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Chave Pix de destino</span>
                      <input
                        className="input"
                        placeholder="chave@empresa.com"
                        value={payoutForm.pix_key}
                        onChange={(e) => setPayoutForm({ ...payoutForm, pix_key: e.target.value })}
                      />
                    </label>
                    <button className="btn primary full" type="submit" disabled={busy}>
                      {busy ? 'Solicitando…' : 'Solicitar repasse'}
                    </button>
                    <p className="muted small">
                      No sandbox, chaves contendo “falha” simulam recusa do banco liquidante e devolvem o
                      valor ao saldo disponível.
                    </p>
                  </form>
                </div>
              )}
              <div className="card strype-table-card">
                <h2>Fila de repasses</h2>
                {payouts.length === 0 ? (
                  <p className="muted">Nenhum repasse solicitado ainda.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Repasse</th>
                          <th>Valor</th>
                          <th>Chave Pix</th>
                          <th>Status</th>
                          <th>Processado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {payouts.map((p) => (
                          <tr key={p.id}>
                            <td>
                              <strong>{p.code}</strong>
                              <div className="muted small">{formatDateTime(p.created_at)}</div>
                              {p.provider_reference && (
                                <div className="muted small">{p.provider_reference}</div>
                              )}
                            </td>
                            <td className="nowrap">{formatCurrency(p.amount)}</td>
                            <td>{p.pix_key ?? '—'}</td>
                            <td>
                              <span className={`badge ${PAYOUT_STATUS_CLASS[p.status]}`}>
                                {PAYOUT_STATUS_LABEL[p.status]}
                              </span>
                              {p.failure_reason && (
                                <div className="muted small">{p.failure_reason}</div>
                              )}
                            </td>
                            <td className="nowrap muted small">
                              {p.processed_at ? formatDateTime(p.processed_at) : 'na fila'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'events' && (
            <div className="strype-events-grid">
              <div className="card strype-table-card">
                <h2>Eventos internos</h2>
                <p className="muted small">
                  Disparo automático: <code>strype.payment.approved</code>,{' '}
                  <code>strype.payout.completed</code>, <code>logistics.order.dispatched</code> e mais.
                </p>
                {events.length === 0 ? (
                  <p className="muted">Nenhum evento registrado ainda.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Evento</th>
                          <th>Referência</th>
                          <th>Status</th>
                          <th>Tentativas</th>
                          <th>Data</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {events.map((ev) => (
                          <tr key={ev.id}>
                            <td>
                              <strong>{EVENT_LABEL[ev.event_type] ?? ev.event_type}</strong>
                              <div className="muted small">{ev.event_type}</div>
                            </td>
                            <td className="muted small">
                              {ev.reference_type ?? '—'}
                              {ev.reference_id ? ` · ${ev.reference_id.slice(0, 8)}…` : ''}
                            </td>
                            <td>
                              <span
                                className={`badge ${ev.status === 'delivered' ? 'badge-green' : ev.status === 'failed' ? 'badge-red' : 'badge-amber'}`}
                              >
                                {ev.status === 'delivered' ? 'Entregue' : ev.status === 'failed' ? 'Falhou' : 'Pendente'}
                              </span>
                            </td>
                            <td>{ev.attempts}</td>
                            <td className="nowrap muted small">{formatDateTime(ev.created_at)}</td>
                            <td>
                              <button
                                className="btn small ghost"
                                disabled={busy}
                                onClick={() => void handleRetryEvent(ev)}
                              >
                                Reenviar
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="card">
                <h2>Webhooks</h2>
                <p className="muted small">
                  URLs que recebem os eventos da empresa (assinatura via <code>secret</code>).
                </p>
                {webhooks.length === 0 ? (
                  <p className="muted small">Nenhum webhook configurado.</p>
                ) : (
                  <ul className="simple-list">
                    {webhooks.map((hook) => (
                      <li key={hook.id}>
                        <div>
                          <strong>{hook.url}</strong>
                          <div className="muted small">
                            {hook.description || 'Sem descrição'} · secret {hook.secret.slice(0, 8)}…
                          </div>
                        </div>
                        {isAdmin && (
                          <button
                            className="btn small danger"
                            disabled={busy}
                            onClick={() => void handleDeleteWebhook(hook)}
                          >
                            Remover
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {isAdmin && (
                  <form className="form" onSubmit={(e) => void handleAddWebhook(e)} style={{ marginTop: 14 }}>
                    <label className="field">
                      <span>URL do webhook</span>
                      <input
                        className="input"
                        type="url"
                        placeholder="https://sua-loja.com/webhooks/strype"
                        value={webhookForm.url}
                        onChange={(e) => setWebhookForm({ ...webhookForm, url: e.target.value })}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Descrição (opcional)</span>
                      <input
                        className="input"
                        placeholder="Ex.: ERP / integração fiscal"
                        value={webhookForm.description}
                        onChange={(e) => setWebhookForm({ ...webhookForm, description: e.target.value })}
                      />
                    </label>
                    <button className="btn small primary" type="submit" disabled={busy}>
                      Adicionar webhook
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {tab === 'settings' && (
            <div className="card" style={{ maxWidth: 640 }}>
              <h2>Conta Strype</h2>
              {!isAdmin ? (
                <p className="muted">Apenas administradores podem alterar a configuração da conta.</p>
              ) : (
                <form className="form" onSubmit={(e) => void handleSaveSettings(e)}>
                  <div className="row-form">
                    <label className="field">
                      <span>Taxa da plataforma (%)</span>
                      <input
                        className="input"
                        inputMode="decimal"
                        value={settingsForm.fee}
                        onChange={(e) => setSettingsForm({ ...settingsForm, fee: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>Prazo de liquidação (dias)</span>
                      <input
                        className="input"
                        inputMode="numeric"
                        value={settingsForm.settlementDays}
                        onChange={(e) =>
                          setSettingsForm({ ...settingsForm, settlementDays: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label className="field">
                    <span>Chave Pix padrão da empresa</span>
                    <input
                      className="input"
                      placeholder="pix@empresa.com"
                      value={settingsForm.pixKey}
                      onChange={(e) => setSettingsForm({ ...settingsForm, pixKey: e.target.value })}
                    />
                  </label>
                  <p className="muted small">
                    A taxa é congelada em cada cobrança no momento da criação. O prazo define quando o
                    saldo a liberar vira saldo disponível (D+N). Adapter ativo:{' '}
                    <strong>{account?.provider ?? 'sandbox'}</strong>.
                  </p>
                  <button className="btn primary" type="submit" disabled={busy}>
                    Salvar configurações
                  </button>
                </form>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
