import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { errorMessage, formatCurrency, formatDateTime } from '../lib/format'
import { hexToRgbString, isHexColor } from '../lib/branding'
import { buildPixQrSvg, normalizePixPayload } from '../lib/pix'
import type { StrypeCheckoutInfo } from '../lib/types'
import { confirmCharge, createCharge, getCheckout } from '../modules/strype/service'

type PayMethod = 'pix' | 'card'

const STATUS_LABEL: Record<string, string> = {
  created: 'Aguardando pagamento',
  processing: 'Processando pagamento',
  approved: 'Pagamento aprovado',
  failed: 'Pagamento recusado',
  refunded: 'Pagamento estornado',
}

function onlyDigits(value: string): string {
  return value.replace(/\D/g, '')
}

function formatCardNumber(value: string): string {
  return onlyDigits(value).slice(0, 16).replace(/(.{4})/g, '$1 ').trim()
}

function formatExpiry(value: string): string {
  const d = onlyDigits(value).slice(0, 4)
  if (d.length <= 2) return d
  return `${d.slice(0, 2)}/${d.slice(2)}`
}

function detectBrand(number: string): string {
  const d = onlyDigits(number)
  if (/^4/.test(d)) return 'Visa'
  if (/^(5[1-5]|2[2-7])/.test(d)) return 'Mastercard'
  if (/^3[47]/.test(d)) return 'Amex'
  if (/^(4011|4312|4389|5041|5066|6362|6363)/.test(d)) return 'Elo'
  return 'Cartão'
}

/** Tokenização simulada no cliente: o PAN completo nunca sai do navegador. */
function tokenizeCard(): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `tok_sbx_${rand.slice(0, 24)}`
}

function isExpiryValid(value: string): boolean {
  const digits = onlyDigits(value)
  if (digits.length !== 4) return false
  const month = Number(digits.slice(0, 2))
  if (month < 1 || month > 12) return false
  const year = 2000 + Number(digits.slice(2, 4))
  const now = new Date()
  const lastDay = new Date(year, month, 0, 23, 59, 59)
  return lastDay.getTime() >= now.getTime()
}

export function CheckoutPage() {
  const { token } = useParams<{ token: string }>()
  const [info, setInfo] = useState<StrypeCheckoutInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const [method, setMethod] = useState<PayMethod>('pix')
  const [card, setCard] = useState({ number: '', name: '', expiry: '', cvv: '' })

  const load = useCallback(
    async (silent = false) => {
      if (!token) return
      try {
        if (!silent) setError(null)
        const data = await getCheckout(token)
        if (!data) {
          setError('Link de pagamento não encontrado ou expirado.')
          setInfo(null)
        } else {
          setInfo(data)
          if (data.method === 'card' || data.method === 'pix') setMethod(data.method)
        }
      } catch (e) {
        if (!silent) setError(errorMessage(e))
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [token],
  )

  useEffect(() => {
    void load()
  }, [load])

  // Realtime: status público da cobrança (tabela sem dados sensíveis)
  useEffect(() => {
    if (!token || !isSupabaseConfigured) return
    const channel = supabase
      .channel(`strype-checkout:${token}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'strype_checkout_status',
          filter: `token=eq.${token}`,
        },
        (payload) => {
          const nextStatus = (payload.new as { status?: string } | null)?.status
          if (!nextStatus) return
          setInfo((prev) => (prev ? { ...prev, status: nextStatus as StrypeCheckoutInfo['status'] } : prev))
          if (nextStatus === 'approved' || nextStatus === 'failed' || nextStatus === 'refunded') {
            void load(true)
          }
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [token, load])

  // Fallback de sincronização enquanto aguarda pagamento
  useEffect(() => {
    if (!info || (info.status !== 'created' && info.status !== 'processing')) return
    const timer = window.setInterval(() => {
      void load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [info, load])

  const style = useMemo<CSSProperties>(() => {
    const c = info?.company
    const primary = isHexColor(c?.primary_color) ? c!.primary_color : '#b45309'
    const secondary = isHexColor(c?.secondary_color) ? c!.secondary_color : '#1c1813'
    const accent = isHexColor(c?.accent_color) ? c!.accent_color : '#e08a2e'
    return {
      ['--co-primary' as string]: primary,
      ['--co-primary-rgb' as string]: hexToRgbString(primary),
      ['--co-secondary' as string]: secondary,
      ['--co-secondary-rgb' as string]: hexToRgbString(secondary),
      ['--co-accent' as string]: accent,
      ['--co-accent-rgb' as string]: hexToRgbString(accent),
    }
  }, [info?.company])

  if (loading) {
    return (
      <div className="checkout-page" style={style}>
        <div className="checkout-shell">
          <div className="checkout-card checkout-center">Carregando checkout…</div>
        </div>
      </div>
    )
  }

  if (error || !info) {
    return (
      <div className="checkout-page" style={style}>
        <div className="checkout-shell">
          <div className="checkout-card checkout-center">
            <div className="checkout-fail-icon">!</div>
            <h2>Não foi possível abrir o pagamento</h2>
            <p className="muted">{error ?? 'Link inválido.'}</p>
          </div>
        </div>
      </div>
    )
  }

  const company = info.company
  const isSandbox = info.provider === 'sandbox'
  const canPay = info.status === 'created' || info.status === 'processing' || info.status === 'failed'
  const qrSvg = info.pix_code ? buildPixQrSvg(normalizePixPayload(info.pix_code), company.secondary_color) : null

  async function handleGeneratePix() {
    if (!token) return
    setBusy(true)
    setActionError(null)
    try {
      await createCharge({ checkout_token: token, method: 'pix' })
      await load(true)
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleSimulatePix(outcome: 'approve' | 'decline') {
    if (!token) return
    setBusy(true)
    setActionError(null)
    try {
      // Após uma recusa, reabre a cobrança para uma nova tentativa
      if (info?.status === 'failed' || !info?.pix_code) {
        await createCharge({ checkout_token: token, method: 'pix' })
      }
      await confirmCharge({
        checkout_token: token,
        outcome: outcome === 'approve' ? 'approved' : 'failed',
        simulate: outcome === 'approve' ? 'approve' : 'decline',
      })
      await load(true)
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCardSubmit(e: FormEvent) {
    e.preventDefault()
    if (!token) return
    setActionError(null)

    const digits = onlyDigits(card.number)
    if (digits.length < 15) {
      setActionError('Informe um número de cartão válido.')
      return
    }
    if (!card.name.trim()) {
      setActionError('Informe o nome impresso no cartão.')
      return
    }
    if (!isExpiryValid(card.expiry)) {
      setActionError('Validade inválida (use MM/AA).')
      return
    }
    if (onlyDigits(card.cvv).length < 3) {
      setActionError('CVV inválido.')
      return
    }

    setBusy(true)
    try {
      // Simulação sandbox: final 0000 é recusado pelo "emissor"
      const simulate = digits.endsWith('0000') ? 'decline' : 'approve'
      const result = await createCharge({
        checkout_token: token,
        method: 'card',
        card: {
          token: tokenizeCard(),
          brand: detectBrand(card.number),
          last4: digits.slice(-4),
        },
        simulate,
        auto_confirm: true,
      })
      setInfo((prev) => (prev ? { ...prev, status: result.transaction.status } : prev))
      if (result.transaction.status === 'failed') {
        setActionError(
          result.transaction.failure_reason ??
            'Pagamento recusado pelo emissor. Verifique os dados ou tente outro cartão.',
        )
      }
      await load(true)
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyPix() {
    if (!info?.pix_code) return
    try {
      await navigator.clipboard.writeText(info.pix_code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch {
      setActionError('Não foi possível copiar automaticamente. Selecione o código manualmente.')
    }
  }

  return (
    <div className="checkout-page" style={style}>
      <div className="checkout-glow" aria-hidden="true" />
      <div className="checkout-shell">
        <header className="checkout-brand">
          <span className={`checkout-logo${company.logo_url ? ' has-logo' : ''}`}>
            {company.logo_url ? (
              <img src={company.logo_url} alt={`Logotipo de ${company.name}`} />
            ) : (
              company.name.slice(0, 1).toUpperCase()
            )}
          </span>
          <div>
            <strong>{company.name}</strong>
            <span className="checkout-secure">Pagamento seguro · Strype</span>
          </div>
        </header>

        <main className="checkout-card">
          <div className="checkout-summary">
            <span className="checkout-kicker">Resumo do pedido</span>
            <div className="checkout-amount">{formatCurrency(info.amount)}</div>
            <p className="checkout-desc">{info.description || 'Pagamento via Strype'}</p>
            <div className="checkout-meta">
              <span>
                Pedido <strong>{info.code}</strong>
              </span>
              {info.customer_name && (
                <span>
                  Cliente <strong>{info.customer_name}</strong>
                </span>
              )}
              <span className={`badge ${info.status === 'approved' ? 'badge-green' : info.status === 'failed' ? 'badge-red' : 'badge-amber'}`}>
                {STATUS_LABEL[info.status] ?? info.status}
              </span>
            </div>
          </div>

          {info.status === 'approved' && (
            <div className="checkout-success">
              <div className="checkout-success-icon">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 12.5 4.2 4.2L19 7" />
                </svg>
              </div>
              <h2>Pagamento aprovado!</h2>
              <p className="muted">
                Recebemos {formatCurrency(info.amount)} em {info.paid_at ? formatDateTime(info.paid_at) : 'instantes'}.
                Seu pedido já foi enviado para a expedição de <strong>{company.name}</strong>.
              </p>
              <div className="checkout-receipt">
                <span>Comprovante</span>
                <strong>{info.code}</strong>
              </div>
            </div>
          )}

          {info.status === 'failed' && (
            <div className="checkout-failed">
              <div className="checkout-fail-icon">!</div>
              <h2>Pagamento não aprovado</h2>
              <p className="muted">{info.failure_reason ?? 'O emissor recusou a transação.'}</p>
              <p className="muted small">Você pode tentar novamente escolhendo outra forma de pagamento abaixo.</p>
            </div>
          )}

          {info.status === 'refunded' && (
            <div className="checkout-failed">
              <h2>Pagamento estornado</h2>
              <p className="muted">Este pagamento foi devolvido pela empresa.</p>
            </div>
          )}

          {canPay && (
            <>
              <div className="checkout-tabs" role="tablist" aria-label="Forma de pagamento">
                <button
                  type="button"
                  role="tab"
                  aria-selected={method === 'pix'}
                  className={`checkout-tab${method === 'pix' ? ' active' : ''}`}
                  onClick={() => {
                    setMethod('pix')
                    setActionError(null)
                  }}
                >
                  <span className="checkout-tab-dot" /> Pix
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={method === 'card'}
                  className={`checkout-tab${method === 'card' ? ' active' : ''}`}
                  onClick={() => {
                    setMethod('card')
                    setActionError(null)
                  }}
                >
                  <span className="checkout-tab-dot" /> Cartão
                </button>
              </div>

              {actionError && <div className="alert error">{actionError}</div>}

              {method === 'pix' && (
                <div className="checkout-pix">
                  {!info.pix_code ? (
                    <div className="checkout-pix-empty">
                      <p className="muted">
                        Gere o QR Code Pix para pagar {formatCurrency(info.amount)} agora mesmo.
                      </p>
                      <button className="btn primary full" disabled={busy} onClick={() => void handleGeneratePix()}>
                        {busy ? 'Gerando…' : 'Gerar QR Code Pix'}
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="checkout-qr" dangerouslySetInnerHTML={{ __html: qrSvg ?? '' }} />
                      <p className="muted small checkout-pix-hint">
                        Abra o app do seu banco, escolha <strong>Pix → QR Code</strong> e aponte a câmera.
                        Ou copie o código abaixo:
                      </p>
                      <div className="checkout-pix-copy">
                        <code>{info.pix_code}</code>
                        <button type="button" className="btn small" onClick={() => void handleCopyPix()}>
                          {copied ? 'Copiado!' : 'Copiar código'}
                        </button>
                      </div>
                      {info.pix_expires_at && (
                        <p className="muted small">
                          O código expira em {formatDateTime(info.pix_expires_at)}. A confirmação aparece aqui
                          automaticamente em tempo real.
                        </p>
                      )}
                      {isSandbox && (
                        <div className="checkout-sandbox">
                          <span className="checkout-sandbox-label">Ambiente sandbox</span>
                          <div className="checkout-sandbox-actions">
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busy}
                              onClick={() => void handleSimulatePix('approve')}
                            >
                              {busy ? 'Confirmando…' : 'Simular pagamento aprovado'}
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              disabled={busy}
                              onClick={() => void handleSimulatePix('decline')}
                            >
                              Simular recusa
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {method === 'card' && (
                <form className="checkout-card-form" onSubmit={(e) => void handleCardSubmit(e)}>
                  <label className="field">
                    <span>Número do cartão</span>
                    <input
                      className="input"
                      inputMode="numeric"
                      autoComplete="cc-number"
                      placeholder="0000 0000 0000 0000"
                      value={card.number}
                      onChange={(e) => setCard({ ...card, number: formatCardNumber(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>Nome impresso no cartão</span>
                    <input
                      className="input"
                      autoComplete="cc-name"
                      placeholder="Como está no cartão"
                      value={card.name}
                      onChange={(e) => setCard({ ...card, name: e.target.value })}
                    />
                  </label>
                  <div className="checkout-card-row">
                    <label className="field">
                      <span>Validade</span>
                      <input
                        className="input"
                        inputMode="numeric"
                        autoComplete="cc-exp"
                        placeholder="MM/AA"
                        value={card.expiry}
                        onChange={(e) => setCard({ ...card, expiry: formatExpiry(e.target.value) })}
                      />
                    </label>
                    <label className="field">
                      <span>CVV</span>
                      <input
                        className="input"
                        inputMode="numeric"
                        autoComplete="cc-csc"
                        placeholder="123"
                        maxLength={4}
                        value={card.cvv}
                        onChange={(e) => setCard({ ...card, cvv: onlyDigits(e.target.value).slice(0, 4) })}
                      />
                    </label>
                  </div>
                  <button className="btn primary full" disabled={busy} type="submit">
                    {busy ? 'Processando pagamento…' : `Pagar ${formatCurrency(info.amount)}`}
                  </button>
                  <p className="muted small">
                    Os dados do cartão são tokenizados no seu dispositivo — o número completo nunca é enviado
                    ao servidor. {isSandbox && 'No sandbox, cartões com final 0000 são recusados.'}
                  </p>
                </form>
              )}
            </>
          )}
        </main>

        <footer className="checkout-footer">
          <span>Protegido por <strong>Strype</strong> · pagamentos e liquidação</span>
        </footer>
      </div>
    </div>
  )
}
