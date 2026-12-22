import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { can } from '../lib/rbac'
import { errorMessage, formatCurrency, formatDateTime } from '../lib/format'
import { useRealtimeRefresh } from '../lib/realtime'
import { formatCep } from '../lib/pix'
import type { DeliveryZone, DropshipOrder, Shipment, ShipmentStatus } from '../lib/types'
import {
  createZone,
  deleteZone,
  listShipments,
  listZones,
  resolveZone,
  updateShipmentStatus,
  updateZone,
} from '../modules/logistica/service'
import { listDropshipOrders, setDropshipTracking } from '../modules/sourcing/service'

const COLUMNS: { status: ShipmentStatus; label: string; hint: string; accent: string }[] = [
  { status: 'pago', label: 'Pago', hint: 'aguardando separação', accent: 'badge-amber' },
  { status: 'em_separacao', label: 'Em Separação', hint: 'sendo preparado', accent: 'badge-blue' },
  { status: 'em_rota', label: 'Em Rota', hint: 'saiu para entrega', accent: 'badge-blue' },
  { status: 'entregue', label: 'Entregue', hint: 'concluído', accent: 'badge-green' },
]

const NEXT_ACTION: Partial<Record<ShipmentStatus, { next: ShipmentStatus; label: string }>> = {
  pago: { next: 'em_separacao', label: 'Iniciar separação' },
  em_separacao: { next: 'em_rota', label: 'Despachar' },
  em_rota: { next: 'entregue', label: 'Marcar entregue' },
}

const DROPSHIP_STATUS_LABEL: Record<string, string> = {
  pending_purchase: 'Aguardando compra no fornecedor',
  ordered_at_supplier: 'Comprado no fornecedor',
  shipped: 'Enviado pelo fornecedor',
  delivered: 'Entregue',
  issue: 'Com problema',
  cancelled: 'Cancelado',
}

const STATUS_BADGE: Record<ShipmentStatus, string> = {
  pago: 'badge-amber',
  em_separacao: 'badge-blue',
  em_rota: 'badge-blue',
  entregue: 'badge-green',
  cancelado: 'badge-red',
}

export function LogisticaPage() {
  const { company, role } = useAuth()
  const canOperate = can(role, 'logistics.operate')
  const canManageZones = can(role, 'logistics.manage')

  const [shipments, setShipments] = useState<Shipment[]>([])
  const [zones, setZones] = useState<DeliveryZone[]>([])
  const [dropshipByTx, setDropshipByTx] = useState<Record<string, DropshipOrder>>({})
  const [trackingDrafts, setTrackingDrafts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [zoneForm, setZoneForm] = useState({
    name: '',
    cep_start: '',
    cep_end: '',
    fee: '',
    delivery_days: '1',
  })
  const [cepProbe, setCepProbe] = useState('')
  const [probeResult, setProbeResult] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      const [s, z, ds] = await Promise.all([
        listShipments(company.id),
        listZones(company.id),
        listDropshipOrders(company.id).catch(() => [] as DropshipOrder[]),
      ])
      setShipments(s)
      setZones(z)
      const map: Record<string, DropshipOrder> = {}
      const drafts: Record<string, string> = {}
      for (const order of ds) {
        map[order.transaction_id] = order
        drafts[order.id] = order.tracking_code ?? ''
      }
      setDropshipByTx(map)
      setTrackingDrafts((prev) => ({ ...drafts, ...prev }))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company])

  useEffect(() => {
    void load()
  }, [load])

  useRealtimeRefresh({
    companyId: company?.id,
    tables: ['shipments', 'delivery_zones', 'strype_transactions', 'dropship_orders'],
    onChange: () => {
      void load()
    },
  })

  const grouped = useMemo(() => {
    const map: Record<ShipmentStatus, Shipment[]> = {
      pago: [],
      em_separacao: [],
      em_rota: [],
      entregue: [],
      cancelado: [],
    }
    for (const s of shipments) map[s.status]?.push(s)
    return map
  }, [shipments])

  const openCount = shipments.filter(
    (s) => s.status === 'pago' || s.status === 'em_separacao' || s.status === 'em_rota',
  ).length
  const inTransitFees = shipments
    .filter((s) => s.status !== 'cancelado')
    .reduce((acc, s) => acc + Number(s.shipping_fee), 0)

  if (!company) return null

  function flash(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice((prev) => (prev === message ? null : prev)), 4000)
  }

  async function handleAdvance(shipment: Shipment) {
    const action = NEXT_ACTION[shipment.status]
    if (!action) return
    setBusy(true)
    setError(null)
    try {
      await updateShipmentStatus(shipment.id, action.next)
      flash(`${shipment.code} → ${action.next === 'em_rota' ? 'Em Rota (logistics.order.dispatched)' : action.label}.`)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel(shipment: Shipment) {
    if (!window.confirm(`Cancelar a expedição ${shipment.code}?`)) return
    setBusy(true)
    setError(null)
    try {
      await updateShipmentStatus(shipment.id, 'cancelado')
      flash(`Expedição ${shipment.code} cancelada.`)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveTracking(order: DropshipOrder) {
    if (!company) return
    const code = (trackingDrafts[order.id] ?? '').trim()
    if (!code) {
      setError('Informe o código de rastreio.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await setDropshipTracking(company.id, order.id, code, order.carrier)
      flash(`Rastreio ${code} vinculado à expedição ${order.shipment_code ?? ''}.`)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateZone(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    const fee = Number(zoneForm.fee.replace(',', '.'))
    const days = Number(zoneForm.delivery_days)
    setBusy(true)
    setError(null)
    try {
      await createZone({
        company_id: company.id,
        name: zoneForm.name.trim(),
        cep_start: zoneForm.cep_start,
        cep_end: zoneForm.cep_end,
        fee: Number.isFinite(fee) ? fee : 0,
        delivery_days: Number.isFinite(days) ? days : 1,
      })
      setZoneForm({ name: '', cep_start: '', cep_end: '', fee: '', delivery_days: '1' })
      flash('Zona de entrega cadastrada.')
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleZone(zone: DeliveryZone) {
    setBusy(true)
    try {
      await updateZone(zone.id, { active: !zone.active })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteZone(zone: DeliveryZone) {
    if (!window.confirm(`Remover a zona ${zone.name}?`)) return
    setBusy(true)
    try {
      await deleteZone(zone.id)
      flash('Zona removida.')
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleProbeCep() {
    if (!company) return
    setProbeResult(null)
    try {
      const zone = await resolveZone(company.id, cepProbe)
      setProbeResult(
        zone
          ? `Zona ${zone.zone_name}: taxa ${formatCurrency(zone.fee)} · prazo ${zone.delivery_days} dia(s)`
          : 'Nenhuma zona cobre este CEP (taxa padrão R$ 0,00).',
      )
    } catch (e) {
      setProbeResult(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Expedição</h1>
          <p className="muted">
            Pedidos aprovados na Strype entram automaticamente em <strong>Pago</strong> com a taxa
            calculada pela zona do CEP. Avance o fluxo: Pago → Em Separação → Em Rota → Entregue.
          </p>
        </div>
        <div className="page-head-actions">
          <span className="badge badge-amber">{openCount} em aberto</span>
          <span className="badge badge-gray">Fretes {formatCurrency(inTransitFees)}</span>
          <button className="btn small" onClick={() => void load()} disabled={busy}>
            Atualizar
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      {loading ? (
        <div className="card">Carregando expedições…</div>
      ) : (
        <div className="board">
          {COLUMNS.map((col) => (
            <section key={col.status} className="board-col">
              <header className="board-col-head">
                <div>
                  <strong>{col.label}</strong>
                  <span className="muted small"> · {col.hint}</span>
                </div>
                <span className={`badge ${col.accent}`}>{grouped[col.status].length}</span>
              </header>
              <div className="board-col-body">
                {grouped[col.status].length === 0 ? (
                  <p className="muted small board-empty">Nenhum pedido nesta etapa.</p>
                ) : (
                  grouped[col.status].map((ship) => {
                    const action = NEXT_ACTION[ship.status]
                    const dropship = ship.transaction_id
                      ? dropshipByTx[ship.transaction_id]
                      : undefined
                    return (
                      <article key={ship.id} className="ship-card">
                        <div className="ship-head">
                          <strong>{ship.code}</strong>
                          <span className="ship-total">{formatCurrency(ship.order_total)}</span>
                        </div>
                        <div className="ship-recipient">
                          {ship.recipient_name || 'Cliente não informado'}
                        </div>
                        {ship.address && <div className="muted small">{ship.address}</div>}
                        <div className="ship-meta">
                          {ship.cep && <span className="badge badge-gray">CEP {formatCep(ship.cep)}</span>}
                          {ship.zone_name ? (
                            <span className="badge badge-blue">
                              {ship.zone_name} · {formatCurrency(ship.shipping_fee)}
                            </span>
                          ) : (
                            <span className="badge badge-gray">Sem zona</span>
                          )}
                        </div>
                        {dropship && (
                          <div className="ship-dropship">
                            <div className="ship-dropship-head">
                              <span className="badge badge-blue">Dropshipping</span>
                              <span className="muted small">
                                {dropship.supplier_name ?? 'Fornecedor'}
                              </span>
                            </div>
                            <div className="muted small">
                              {DROPSHIP_STATUS_LABEL[dropship.status] ?? dropship.status}
                              {' · '}custo {formatCurrency(Number(dropship.cost_amount))}
                              {' · '}lucro {formatCurrency(Number(dropship.profit_amount))}
                            </div>
                            {dropship.tracking_code && (
                              <span className="badge badge-green">
                                Rastreio {dropship.tracking_code}
                              </span>
                            )}
                            {canOperate &&
                              dropship.status !== 'delivered' &&
                              dropship.status !== 'cancelled' && (
                                <div className="ship-tracking">
                                  <input
                                    className="input"
                                    placeholder="Código de rastreio"
                                    value={trackingDrafts[dropship.id] ?? ''}
                                    onChange={(e) =>
                                      setTrackingDrafts((prev) => ({
                                        ...prev,
                                        [dropship.id]: e.target.value,
                                      }))
                                    }
                                  />
                                  <button
                                    className="btn small ghost"
                                    disabled={busy}
                                    onClick={() => void handleSaveTracking(dropship)}
                                  >
                                    Salvar rastreio
                                  </button>
                                </div>
                              )}
                            {dropship.offer_url && (
                              <div className="ship-dropship-actions">
                                <a
                                  className="btn small ghost"
                                  href={dropship.offer_url}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  Abrir oferta do fornecedor
                                </a>
                              </div>
                            )}
                          </div>
                        )}
                        <div className="muted small">
                          Pago em {formatDateTime(ship.created_at)}
                          {ship.dispatched_at ? ` · despachado ${formatDateTime(ship.dispatched_at)}` : ''}
                          {ship.delivered_at ? ` · entregue ${formatDateTime(ship.delivered_at)}` : ''}
                        </div>
                        {canOperate && ship.status !== 'entregue' && (
                          <div className="actions ship-actions">
                            {action && (
                              <button
                                className="btn small primary"
                                disabled={busy}
                                onClick={() => void handleAdvance(ship)}
                              >
                                {action.label}
                              </button>
                            )}
                            {ship.status !== 'cancelado' && (
                              <button
                                className="btn small ghost"
                                disabled={busy}
                                onClick={() => void handleCancel(ship)}
                              >
                                Cancelar
                              </button>
                            )}
                          </div>
                        )}
                      </article>
                    )
                  })
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {grouped.cancelado.length > 0 && (
        <div className="card" style={{ marginTop: 18 }}>
          <h2>Canceladas / estornadas</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Expedição</th>
                  <th>Cliente</th>
                  <th>CEP</th>
                  <th>Zona</th>
                  <th>Taxa</th>
                  <th>Pedido</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {grouped.cancelado.map((ship) => (
                  <tr key={ship.id}>
                    <td>
                      <strong>{ship.code}</strong>
                      <div className="muted small">{formatDateTime(ship.created_at)}</div>
                    </td>
                    <td>{ship.recipient_name ?? '—'}</td>
                    <td>{ship.cep ? formatCep(ship.cep) : '—'}</td>
                    <td>{ship.zone_name ?? '—'}</td>
                    <td>{formatCurrency(ship.shipping_fee)}</td>
                    <td>{formatCurrency(ship.order_total)}</td>
                    <td>
                      <span className={`badge ${STATUS_BADGE[ship.status]}`}>Cancelada</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="strype-charges-grid" style={{ marginTop: 18 }}>
        <div className="card">
          <h2>Zonas de entrega (taxa por CEP)</h2>
          <p className="muted small">
            A taxa é aplicada automaticamente quando uma cobrança Strype é aprovada. Faixas de CEP são
            inclusivas (8 dígitos).
          </p>
          {zones.length === 0 ? (
            <p className="muted small">Nenhuma zona cadastrada — pedidos entram com taxa R$ 0,00.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Zona</th>
                    <th>Faixa de CEP</th>
                    <th>Taxa</th>
                    <th>Prazo</th>
                    <th>Status</th>
                    {canManageZones && <th />}
                  </tr>
                </thead>
                <tbody>
                  {zones.map((zone) => (
                    <tr key={zone.id}>
                      <td>
                        <strong>{zone.name}</strong>
                      </td>
                      <td className="nowrap">
                        {formatCep(zone.cep_start)} → {formatCep(zone.cep_end)}
                      </td>
                      <td className="nowrap">{formatCurrency(zone.fee)}</td>
                      <td className="nowrap">{zone.delivery_days} dia(s)</td>
                      <td>
                        <span className={`badge ${zone.active ? 'badge-green' : 'badge-gray'}`}>
                          {zone.active ? 'Ativa' : 'Inativa'}
                        </span>
                      </td>
                      {canManageZones && (
                        <td>
                          <div className="strype-row-actions">
                            <button
                              className="btn small ghost"
                              disabled={busy}
                              onClick={() => void handleToggleZone(zone)}
                            >
                              {zone.active ? 'Desativar' : 'Ativar'}
                            </button>
                            <button
                              className="btn small danger"
                              disabled={busy}
                              onClick={() => void handleDeleteZone(zone)}
                            >
                              Remover
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {canManageZones && (
            <form className="form" onSubmit={(e) => void handleCreateZone(e)} style={{ marginTop: 16 }}>
              <div className="row-form">
                <label className="field">
                  <span>Nome da zona</span>
                  <input
                    className="input"
                    placeholder="Ex.: Centro"
                    value={zoneForm.name}
                    onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })}
                    required
                  />
                </label>
                <label className="field">
                  <span>Taxa (R$)</span>
                  <input
                    className="input"
                    inputMode="decimal"
                    placeholder="0,00"
                    value={zoneForm.fee}
                    onChange={(e) => setZoneForm({ ...zoneForm, fee: e.target.value })}
                    required
                  />
                </label>
                <label className="field">
                  <span>Prazo (dias)</span>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={zoneForm.delivery_days}
                    onChange={(e) => setZoneForm({ ...zoneForm, delivery_days: e.target.value })}
                  />
                </label>
              </div>
              <div className="row-form">
                <label className="field">
                  <span>CEP inicial</span>
                  <input
                    className="input"
                    inputMode="numeric"
                    placeholder="01000-000"
                    value={zoneForm.cep_start}
                    onChange={(e) => setZoneForm({ ...zoneForm, cep_start: formatCep(e.target.value) })}
                    required
                  />
                </label>
                <label className="field">
                  <span>CEP final</span>
                  <input
                    className="input"
                    inputMode="numeric"
                    placeholder="01999-999"
                    value={zoneForm.cep_end}
                    onChange={(e) => setZoneForm({ ...zoneForm, cep_end: formatCep(e.target.value) })}
                    required
                  />
                </label>
              </div>
              <button className="btn primary" type="submit" disabled={busy}>
                Adicionar zona
              </button>
            </form>
          )}
        </div>

        <div className="card">
          <h2>Simular taxa por CEP</h2>
          <p className="muted small">Consulte qual zona e taxa serão aplicadas a um CEP.</p>
          <div className="row-form">
            <label className="field">
              <span>CEP</span>
              <input
                className="input"
                inputMode="numeric"
                placeholder="00000-000"
                value={cepProbe}
                onChange={(e) => setCepProbe(formatCep(e.target.value))}
              />
            </label>
          </div>
          <button
            className="btn small"
            type="button"
            onClick={() => void handleProbeCep()}
            disabled={cepProbe.replace(/\D/g, '').length !== 8}
          >
            Calcular taxa
          </button>
          {probeResult && (
            <div className="alert info" style={{ marginTop: 12 }}>
              {probeResult}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
