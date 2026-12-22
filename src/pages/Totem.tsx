import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'
import { useParams } from 'react-router-dom'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { errorMessage, formatCurrency } from '../lib/format'
import { brandThemeTokens, readableOnLight } from '../lib/branding'
import { buildPixQrSvg, normalizePixPayload } from '../lib/pix'
import type {
  StrypeCheckoutInfo,
  TotemAddon,
  TotemCartLine,
  TotemCatalogItem,
  TotemOrder,
  TotemStore,
} from '../lib/types'
import {
  confirmTotemPayment,
  createTotemOrder,
  getStore,
  getTotemOrder,
  setCardPayment,
} from '../modules/totem/service'
import { createCharge, getCheckout } from '../modules/strype/service'

type Stage = 'idle' | 'catalog' | 'payment' | 'success'

type PayMethod = 'pix' | 'card'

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

function tokenizeCard(): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `tok_totem_${rand.slice(0, 20)}`
}

function isExpiryValid(value: string): boolean {
  const digits = onlyDigits(value)
  if (digits.length !== 4) return false
  const month = Number(digits.slice(0, 2))
  if (month < 1 || month > 12) return false
  const year = 2000 + Number(digits.slice(2, 4))
  const lastDay = new Date(year, month, 0, 23, 59, 59)
  return lastDay.getTime() >= Date.now()
}

function cartKey(line: TotemCartLine): string {
  return [line.id, line.note ?? '', JSON.stringify(line.addons)].join('|')
}

export function TotemPage() {
  const { company_slug: slug } = useParams<{ company_slug: string }>()

  const [store, setStore] = useState<TotemStore | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [categories, setCategories] = useState<string[]>([])
  const [activeCategory, setActiveCategory] = useState<string>('Todos')
  const [cart, setCart] = useState<TotemCartLine[]>([])
  const [editing, setEditing] = useState<TotemCatalogItem | null>(null)
  const [editQty, setEditQty] = useState(1)
  const [editAddons, setEditAddons] = useState<Set<string>>(new Set())
  const [editNote, setEditNote] = useState('')
  const [fulfillment, setFulfillment] = useState<'retirada' | 'entrega'>('retirada')

  const [checkout, setCheckout] = useState<StrypeCheckoutInfo | null>(null)
  const [totemOrder, setTotemOrder] = useState<TotemOrder | null>(null)
  const [payMethod, setPayMethod] = useState<PayMethod>('pix')
  const [card, setCard] = useState({ number: '', name: '', expiry: '', cvv: '' })
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const resetTimerRef = useRef<number | null>(null)
  const pageRef = useRef<HTMLDivElement | null>(null)

  // O quiosque rola internamente (overflow hidden) durante o catálogo/pagamento;
  // ao trocar de etapa voltamos ao topo para a nova tela nunca nascer deslocada.
  useEffect(() => {
    pageRef.current?.scrollTo({ top: 0 })
    window.scrollTo(0, 0)
  }, [stage])

  const resetKiosk = useCallback(() => {
    if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current)
    setStage('idle')
    setCart([])
    setEditing(null)
    setCheckout(null)
    setTotemOrder(null)
    setPayMethod('pix')
    setCard({ number: '', name: '', expiry: '', cvv: '' })
    setActionError(null)
    setActiveCategory('Todos')
    setCountdown(0)
  }, [])

  const load = useCallback(async () => {
    if (!slug) return
    try {
      setLoadError(null)
      const data = await getStore(slug)
      setStore(data)
      const cats = Array.from(
        new Set(data.catalog.map((item) => item.category).filter((c): c is string => !!c)),
      ).sort()
      setCategories(cats)
    } catch (e) {
      setLoadError(errorMessage(e))
    }
  }, [slug])

  useEffect(() => {
    void load()
  }, [load])

  const autoResetSeconds = store?.settings.auto_reset_seconds ?? 12

  // Realtime: status público da cobrança (Strype) + senha do totem.
  useEffect(() => {
    if (!checkout || !isSupabaseConfigured) return
    const token = checkout.token
    const channel = supabase
      .channel(`totem-checkout:${token}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'strype_checkout_status',
          filter: `token=eq.${token}`,
        },
        (payload) => {
          const next = (payload.new as { status?: string } | null)?.status
          if (!next) return
          setCheckout((prev) => (prev ? { ...prev, status: next as StrypeCheckoutInfo['status'] } : prev))
          if (next === 'approved') {
            void getTotemOrder(token)
              .then((order) => {
                if (order) setTotemOrder(order)
                setStage('success')
                setCountdown(Math.max(3, autoResetSeconds))
              })
              .catch(() => {
                // fallback: o polling abaixo resolve
              })
          }
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [checkout, autoResetSeconds])

  // Polling de segurança caso o Realtime não entregue o evento.
  // Para assim que o pedido é confirmado (stage === 'success') para não
  // reiniciar a contagem regressiva de auto-reset a cada tick.
  useEffect(() => {
    if (
      stage === 'success' ||
      !checkout ||
      (checkout.status !== 'created' && checkout.status !== 'processing')
    ) {
      return
    }
    let stopped = false
    const timer = window.setInterval(() => {
      if (stopped) return
      void (async () => {
        try {
          const fresh = await getTotemOrder(checkout.token)
          if (fresh && fresh.status !== 'cancelado') {
            stopped = true
            window.clearInterval(timer)
            setTotemOrder(fresh)
            setStage('success')
            setCountdown(Math.max(3, autoResetSeconds))
            return
          }
          const info = await getCheckout(checkout.token)
          if (!info || stopped) return
          setCheckout((prev) => (prev ? { ...prev, status: info.status } : prev))
          if (info.status === 'approved') {
            stopped = true
            window.clearInterval(timer)
            const order = await getTotemOrder(checkout.token)
            if (order) setTotemOrder(order)
            setStage('success')
            setCountdown(Math.max(3, autoResetSeconds))
          }
        } catch {
          // silencioso: tenta novamente no próximo tick
        }
      })()
    }, 2500)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [checkout, autoResetSeconds, stage])

  // Contagem regressiva para reiniciar o totem após a retirada.
  useEffect(() => {
    if (stage !== 'success' || countdown <= 0) return
    const timer = window.setInterval(() => {
      setCountdown((v) => {
        if (v <= 1) {
          window.clearInterval(timer)
          resetKiosk()
          return 0
        }
        return v - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [stage, countdown, resetKiosk])

  const style = useMemo<CSSProperties>(() => {
    const c = store?.company
    const tokens = brandThemeTokens(
      c
        ? { primary: c.primary_color, secondary: c.secondary_color, accent: c.accent_color }
        : null,
    )
    const mapped: Record<string, string> = {}
    for (const [name, value] of Object.entries(tokens)) {
      mapped[name.replace(/^--brand-/, '--co-')] = value
    }
    // Subtítulo sobre o fundo claro do quiosque: garante contraste WCAG AA (>= 4.5:1).
    mapped['--co-on-light'] = readableOnLight(
      c?.secondary_color ?? '#1c1813',
      '#f1ece2',
      4.5,
    )
    return mapped as CSSProperties
  }, [store?.company])

  const filteredCatalog = useMemo(() => {
    const list = store?.catalog ?? []
    if (activeCategory === 'Todos') return list
    return list.filter((item) => item.category === activeCategory)
  }, [store, activeCategory])

  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0)
  const cartTotal = cart.reduce((sum, line) => sum + line.unit_price * line.quantity, 0)

  function openEditor(item: TotemCatalogItem) {
    setEditing(item)
    setEditQty(1)
    setEditAddons(new Set())
    setEditNote('')
  }

  function addToCart() {
    if (!editing) return
    const addons: TotemAddon[] = editing.addons.filter((a) => editAddons.has(a.name))
    const unitPrice = editing.price + addons.reduce((sum, a) => sum + a.price, 0)
    const line: TotemCartLine = {
      id: editing.id,
      name: editing.name,
      category: editing.category,
      quantity: editQty,
      unit_price: Math.round(unitPrice * 100) / 100,
      addons,
      note: editNote.trim() || null,
      stock_item_ids: [],
    }
    setCart((prev) => {
      const key = cartKey(line)
      const idx = prev.findIndex((p) => cartKey(p) === key)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + line.quantity }
        return next
      }
      return [...prev, line]
    })
    setEditing(null)
  }

  function changeQty(key: string, delta: number) {
    setCart((prev) =>
      prev
        .map((line) =>
          cartKey(line) === key ? { ...line, quantity: line.quantity + delta } : line,
        )
        .filter((line) => line.quantity > 0),
    )
  }

  async function handleCheckout() {
    if (!slug || cart.length === 0) return
    setBusy(true)
    setActionError(null)
    try {
      const info = await createTotemOrder({
        slug,
        items: cart.map((line) => ({
          id: line.id,
          quantity: line.quantity,
          addons: line.addons,
          note: line.note,
        })),
        fulfillment,
      })
      setCheckout(info)
      setPayMethod(info.method === 'card' ? 'card' : 'pix')
      setStage('payment')
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleGeneratePix() {
    if (!checkout) return
    setBusy(true)
    setActionError(null)
    try {
      const result = await createCharge({ checkout_token: checkout.token, method: 'pix' })
      setCheckout((prev) => (prev ? { ...prev, ...result.transaction } : prev))
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleSimulatePix(outcome: 'approve' | 'decline') {
    if (!checkout) return
    setBusy(true)
    setActionError(null)
    try {
      if (!checkout.pix_code) {
        await createCharge({ checkout_token: checkout.token, method: 'pix' })
      }
      await confirmTotemPayment(checkout.token, outcome === 'approve' ? 'approved' : 'failed')
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCardSubmit(e: FormEvent) {
    e.preventDefault()
    if (!checkout) return
    setActionError(null)
    const digits = onlyDigits(card.number)
    if (digits.length < 15) return setActionError('Informe um número de cartão válido.')
    if (!card.name.trim()) return setActionError('Informe o nome impresso no cartão.')
    if (!isExpiryValid(card.expiry)) return setActionError('Validade inválida (use MM/AA).')
    if (onlyDigits(card.cvv).length < 3) return setActionError('CVV inválido.')

    setBusy(true)
    try {
      const declined = digits.endsWith('0000')
      await setCardPayment(checkout.token, {
        token: tokenizeCard(),
        brand: detectBrand(card.number),
        last4: digits.slice(-4),
      })
      await confirmTotemPayment(checkout.token, declined ? 'failed' : 'approved')
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyPix() {
    if (!checkout?.pix_code) return
    try {
      await navigator.clipboard.writeText(checkout.pix_code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch {
      setActionError('Não foi possível copiar. Selecione o código manualmente.')
    }
  }

  if (loadError || !store) {
    return (
      <div className="totem-page" style={style}>
        <div className="totem-glow" aria-hidden="true" />
        <div className="totem-center">
          <div className="totem-card totem-state">
            <div className="totem-big-icon">!</div>
            <h1>{loadError ? 'Totem indisponível' : 'Carregando…'}</h1>
            {loadError && <p className="muted">{loadError}</p>}
            <button className="totem-btn ghost" onClick={() => void load()}>
              Tentar novamente
            </button>
          </div>
        </div>
      </div>
    )
  }

  const company = store.company
  const pixQr =
    checkout?.pix_code && checkout.status !== 'approved'
      ? buildPixQrSvg(normalizePixPayload(checkout.pix_code), company.secondary_color)
      : null

  return (
    <div className="totem-page" style={style} ref={pageRef}>
      <div className="totem-glow" aria-hidden="true" />

      {stage === 'idle' && (
        <div className={`totem-welcome${company.welcome_video_url ? ' has-video' : ''}`}>
          {company.welcome_video_url ? (
            <video
              className="totem-welcome-video"
              src={company.welcome_video_url}
              autoPlay
              muted
              loop
              playsInline
              preload="metadata"
              aria-hidden="true"
              onError={(event) => {
                event.currentTarget.style.display = 'none'
              }}
            />
          ) : null}
          <div className="totem-welcome-inner">
            <div className="totem-hero-logo">
              {company.logo_url ? (
                <img src={company.logo_url} alt={`Logotipo de ${company.name}`} />
              ) : (
                company.name.slice(0, 1).toUpperCase()
              )}
            </div>
            <p className="totem-eyebrow">Bem-vindo ao autoatendimento</p>
            <h1>{store.settings.welcome_title || company.name}</h1>
            <p className="totem-welcome-sub">
              {store.settings.welcome_subtitle || 'Escolha seus itens e pague em segundos com Pix ou cartão.'}
            </p>
            <button className="totem-btn primary totem-start" onClick={() => setStage('catalog')}>
              Toque para começar
              <span aria-hidden="true">→</span>
            </button>
            <p className="totem-hint">Pagamento seguro por Strype</p>
          </div>
        </div>
      )}

      {stage === 'catalog' && (
        <div className="totem-catalog">
          <header className="totem-topbar">
            <div className="totem-topbrand">
              <div className="totem-logo-small">
                {company.logo_url ? (
                  <img src={company.logo_url} alt="" />
                ) : (
                  company.name.slice(0, 1).toUpperCase()
                )}
              </div>
              <div>
                <strong>{company.name}</strong>
                <span>Autoatendimento</span>
              </div>
            </div>
            <div className="totem-fulfillment">
              <button
                className={`totem-chip${fulfillment === 'retirada' ? ' active' : ''}`}
                onClick={() => setFulfillment('retirada')}
              >
                Retirada
              </button>
              <button
                className={`totem-chip${fulfillment === 'entrega' ? ' active' : ''}`}
                onClick={() => setFulfillment('entrega')}
              >
                Entrega
              </button>
            </div>
          </header>

          <div className="totem-catalog-body">
            <main className="totem-products">
              <div className="totem-cats">
                {['Todos', ...categories].map((cat) => (
                  <button
                    key={cat}
                    className={`totem-cat${activeCategory === cat ? ' active' : ''}`}
                    onClick={() => setActiveCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              {filteredCatalog.length === 0 ? (
                <div className="totem-empty">Nenhum item nesta categoria.</div>
              ) : (
                <div className="totem-grid">
                  {filteredCatalog.map((item) => (
                    <button
                      key={item.id}
                      className="totem-product"
                      onClick={() => openEditor(item)}
                    >
                      <div className="totem-product-img">
                        {item.image_url ? (
                          <img src={item.image_url} alt="" />
                        ) : (
                          <span aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}</span>
                        )}
                      </div>
                      <div className="totem-product-info">
                        <strong>{item.name}</strong>
                        {item.description && <span className="totem-product-desc">{item.description}</span>}
                        <span className="totem-product-price">{formatCurrency(item.price)}</span>
                      </div>
                      <span className="totem-product-add" aria-hidden="true">+</span>
                    </button>
                  ))}
                </div>
              )}
            </main>

            <aside className="totem-cart">
              <div className="totem-cart-head">
                <h2>Seu pedido</h2>
                <span className="totem-cart-count">{cartCount} {cartCount === 1 ? 'item' : 'itens'}</span>
              </div>
              <button className="totem-clear" onClick={() => setCart([])} disabled={cart.length === 0}>
                Limpar
              </button>
              <div className="totem-cart-list">
                {cart.length === 0 && <p className="totem-cart-empty">Toque nos itens para adicionar.</p>}
                {cart.map((line) => {
                  const key = cartKey(line)
                  return (
                    <div className="totem-cart-line" key={key}>
                      <div className="totem-cart-line-top">
                        <strong>{line.name}</strong>
                        <span>{formatCurrency(line.unit_price * line.quantity)}</span>
                      </div>
                      {line.addons.length > 0 && (
                        <div className="totem-cart-addons">+ {line.addons.map((a) => a.name).join(', ')}</div>
                      )}
                      {line.note && <div className="totem-cart-note">“{line.note}”</div>}
                      <div className="totem-cart-line-bottom">
                        <div className="totem-stepper">
                          <button onClick={() => changeQty(key, -1)} aria-label="Diminuir">−</button>
                          <span>{line.quantity}</span>
                          <button onClick={() => changeQty(key, 1)} aria-label="Aumentar">+</button>
                        </div>
                        <button className="totem-remove" onClick={() => changeQty(key, -line.quantity)}>
                          Remover
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="totem-cart-foot">
                <div className="totem-total-row">
                  <span>Total</span>
                  <strong>{formatCurrency(cartTotal)}</strong>
                </div>
                <button
                  className="totem-btn primary totem-checkout"
                  disabled={cart.length === 0 || busy}
                  onClick={() => void handleCheckout()}
                >
                  {busy ? 'Preparando…' : 'Ir para o pagamento →'}
                </button>
                {actionError && <div className="totem-error">{actionError}</div>}
              </div>
            </aside>
          </div>

          <button className="totem-back" onClick={resetKiosk}>← Início</button>
        </div>
      )}

      {editing && (
        <div className="totem-overlay" onClick={() => setEditing(null)}>
          <div className="totem-modal" onClick={(e) => e.stopPropagation()}>
            <button className="totem-modal-close" onClick={() => setEditing(null)} aria-label="Fechar">×</button>
            <h2>{editing.name}</h2>
            {editing.description && <p className="muted">{editing.description}</p>}
            <div className="totem-modal-price">{formatCurrency(editing.price)}</div>

            {editing.addons.length > 0 && (
              <div className="totem-options">
                <h3>Adicionais</h3>
                {editing.addons.map((addon) => (
                  <label key={addon.name} className="totem-option">
                    <input
                      type="checkbox"
                      checked={editAddons.has(addon.name)}
                      onChange={() =>
                        setEditAddons((prev) => {
                          const next = new Set(prev)
                          if (next.has(addon.name)) next.delete(addon.name)
                          else next.add(addon.name)
                          return next
                        })
                      }
                    />
                    <span>{addon.name}</span>
                    <strong>+ {formatCurrency(addon.price)}</strong>
                  </label>
                ))}
              </div>
            )}

            {editing.allow_note && (
              <label className="totem-note">
                <span>Observações (opcional)</span>
                <textarea
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="Ex.: sem cebola, ponto da carne…"
                  rows={2}
                />
              </label>
            )}

            <div className="totem-modal-foot">
              <div className="totem-stepper large">
                <button onClick={() => setEditQty((q) => Math.max(1, q - 1))} aria-label="Diminuir">−</button>
                <span>{editQty}</span>
                <button onClick={() => setEditQty((q) => q + 1)} aria-label="Aumentar">+</button>
              </div>
              <button className="totem-btn primary" onClick={addToCart}>
                Adicionar · {formatCurrency((editing.price + editing.addons.filter((a) => editAddons.has(a.name)).reduce((s, a) => s + a.price, 0)) * editQty)}
              </button>
            </div>
          </div>
        </div>
      )}

      {stage === 'payment' && checkout && (
        <div className="totem-payment">
          <header className="totem-pay-head">
            <button className="totem-back" onClick={() => setStage('catalog')}>← Voltar</button>
            <div className="totem-pay-brand">
              <strong>{company.name}</strong>
              <span>Pagamento seguro · Strype</span>
            </div>
          </header>

          <div className="totem-pay-card">
            <div className="totem-pay-summary">
              <span>Pedido {checkout.code}</span>
              <div className="totem-pay-amount">{formatCurrency(checkout.amount)}</div>
              <span className="muted">{cartCount} {cartCount === 1 ? 'item' : 'itens'} · {fulfillment}</span>
            </div>

            {(checkout.status === 'created' || checkout.status === 'processing' || checkout.status === 'failed') && (
              <>
                <div className="totem-pay-tabs">
                  <button
                    className={`totem-chip${payMethod === 'pix' ? ' active' : ''}`}
                    onClick={() => setPayMethod('pix')}
                  >
                    Pix
                  </button>
                  <button
                    className={`totem-chip${payMethod === 'card' ? ' active' : ''}`}
                    onClick={() => setPayMethod('card')}
                  >
                    Cartão
                  </button>
                </div>

                {actionError && <div className="totem-error">{actionError}</div>}

                {payMethod === 'pix' && (
                  <div className="totem-pix">
                    {!pixQr ? (
                      <button
                        className="totem-btn primary full"
                        disabled={busy}
                        onClick={() => void handleGeneratePix()}
                      >
                        {busy ? 'Gerando…' : 'Gerar QR Code Pix'}
                      </button>
                    ) : (
                      <>
                        <div className="totem-qr" dangerouslySetInnerHTML={{ __html: pixQr }} />
                        <p className="muted">Aponte a câmera do banco ou copie o código abaixo.</p>
                        <div className="totem-pix-copy">
                          <code>{checkout.pix_code}</code>
                          <button className="totem-btn small" onClick={() => void handleCopyPix()}>
                            {copied ? 'Copiado!' : 'Copiar código'}
                          </button>
                        </div>
                        {checkout.provider === 'sandbox' && (
                          <div className="totem-sandbox">
                            <span>Simulação (sandbox)</span>
                            <div>
                              <button
                                className="totem-btn primary"
                                disabled={busy}
                                onClick={() => void handleSimulatePix('approve')}
                              >
                                {busy ? 'Confirmando…' : 'Simular pagamento aprovado'}
                              </button>
                              <button
                                className="totem-btn ghost"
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

                {payMethod === 'card' && (
                  <form className="totem-card-form" onSubmit={(e) => void handleCardSubmit(e)}>
                    <label className="totem-field">
                      <span>Número do cartão</span>
                      <input
                        className="input"
                        inputMode="numeric"
                        placeholder="0000 0000 0000 0000"
                        value={card.number}
                        onChange={(e) => setCard({ ...card, number: formatCardNumber(e.target.value) })}
                      />
                    </label>
                    <label className="totem-field">
                      <span>Nome impresso</span>
                      <input
                        className="input"
                        placeholder="Como está no cartão"
                        value={card.name}
                        onChange={(e) => setCard({ ...card, name: e.target.value })}
                      />
                    </label>
                    <div className="totem-card-row">
                      <label className="totem-field">
                        <span>Validade</span>
                        <input
                          className="input"
                          inputMode="numeric"
                          placeholder="MM/AA"
                          value={card.expiry}
                          onChange={(e) => setCard({ ...card, expiry: formatExpiry(e.target.value) })}
                        />
                      </label>
                      <label className="totem-field">
                        <span>CVV</span>
                        <input
                          className="input"
                          inputMode="numeric"
                          placeholder="123"
                          maxLength={4}
                          value={card.cvv}
                          onChange={(e) => setCard({ ...card, cvv: onlyDigits(e.target.value).slice(0, 4) })}
                        />
                      </label>
                    </div>
                    <button className="totem-btn primary full" disabled={busy} type="submit">
                      {busy ? 'Processando…' : `Pagar ${formatCurrency(checkout.amount)}`}
                    </button>
                    <p className="muted small">
                      Dados tokenizados no dispositivo. No sandbox, cartões com final 0000 são recusados.
                    </p>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {stage === 'success' && (
        <div className="totem-success">
          <div className="totem-success-card">
            <div className="totem-success-check" aria-hidden="true">✓</div>
            <h1>Pagamento aprovado!</h1>
            <p className="muted">Seu pedido já está sendo preparado.</p>
            <div className="totem-ticket">
              <span>Senha de retirada</span>
              <strong>{totemOrder?.pickup_code ?? '—'}</strong>
              {checkout && <small>Pedido {checkout.code}</small>}
            </div>
            <p className="totem-success-hint">
              Aguarde o chamado no painel. Reiniciando em {countdown}s…
            </p>
            <button className="totem-btn ghost" onClick={resetKiosk}>Finalizar agora</button>
          </div>
        </div>
      )}
    </div>
  )
}
