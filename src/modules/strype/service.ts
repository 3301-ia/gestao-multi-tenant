import {
  confirmCharge as apiConfirmCharge,
  createCharge as apiCreateCharge,
  createWebhook as apiCreateWebhook,
  deleteWebhook as apiDeleteWebhook,
  getAccount as apiGetAccount,
  getCheckout as apiGetCheckout,
  listEventLogs as apiListEventLogs,
  listLedger as apiListLedger,
  listPayouts as apiListPayouts,
  listSplits as apiListSplits,
  listTransactions as apiListTransactions,
  listWebhooks as apiListWebhooks,
  randomKey,
  refundTransaction as apiRefundTransaction,
  releaseSettlements as apiReleaseSettlements,
  requestPayout as apiRequestPayout,
  retryEvent as apiRetryEvent,
  updateAccount as apiUpdateAccount,
  type ChargeResult,
  type ConfirmChargeInput,
  type CreateChargeInput,
  type RequestPayoutInput,
} from '../../lib/conglomerado/resources/strype'
import type {
  StrypeAccount,
  StrypeCheckoutInfo,
  StrypeEventLog,
  StrypeLedgerEntry,
  StrypePayout,
  StrypeSplit,
  StrypeTransaction,
  StrypeWebhook,
} from '../../lib/types'

/**
 * Fachada do módulo Strype no SaaS.
 *
 * Toda a regra de negócio (ledger, split, liquidação, repasses) vive no
 * Servidor do Conglomerado; aqui só consumimos a API via client/SDK.
 */

export type { ChargeResult, ConfirmChargeInput, CreateChargeInput, RequestPayoutInput }

export function newIdempotencyKey(prefix = 'charge'): string {
  return randomKey(prefix)
}

// ---------------------------------------------------------------------------
// Conta e configurações
// ---------------------------------------------------------------------------
export function getAccount(companyId: string): Promise<StrypeAccount | null> {
  return apiGetAccount(companyId)
}

export function updateAccount(
  companyId: string,
  input: { feePercent?: number | null; settlementDays?: number | null; pixKey?: string | null },
): Promise<StrypeAccount> {
  return apiUpdateAccount(companyId, input)
}

export function releaseSettlements(
  companyId: string,
): Promise<{ released_count: number; released_amount: number }> {
  return apiReleaseSettlements(companyId)
}

// ---------------------------------------------------------------------------
// Leituras do painel financeiro
// ---------------------------------------------------------------------------
export function listTransactions(companyId: string, limit = 120): Promise<StrypeTransaction[]> {
  return apiListTransactions(companyId, limit)
}

export function listLedger(companyId: string, limit = 200): Promise<StrypeLedgerEntry[]> {
  return apiListLedger(companyId, limit)
}

export function listSplits(companyId: string, limit = 120): Promise<StrypeSplit[]> {
  return apiListSplits(companyId, limit)
}

export function listPayouts(companyId: string, limit = 80): Promise<StrypePayout[]> {
  return apiListPayouts(companyId, limit)
}

export function listEventLogs(companyId: string, limit = 120): Promise<StrypeEventLog[]> {
  return apiListEventLogs(companyId, limit)
}

export function listWebhooks(companyId: string): Promise<StrypeWebhook[]> {
  return apiListWebhooks(companyId)
}

export function createWebhook(
  companyId: string,
  url: string,
  description: string | null,
): Promise<StrypeWebhook> {
  return apiCreateWebhook(companyId, url, description)
}

export function deleteWebhook(companyId: string, id: string): Promise<void> {
  return apiDeleteWebhook(companyId, id)
}

export function retryEvent(companyId: string, id: string): Promise<StrypeEventLog> {
  return apiRetryEvent(companyId, id)
}

// ---------------------------------------------------------------------------
// Cobranças, estornos e repasses
// ---------------------------------------------------------------------------
export function createCharge(input: CreateChargeInput): Promise<ChargeResult> {
  return apiCreateCharge(input)
}

export function confirmCharge(input: ConfirmChargeInput, companyId?: string): Promise<ChargeResult> {
  return apiConfirmCharge(input, companyId)
}

export function refundTransaction(
  companyId: string,
  transactionId: string,
  reason: string | null,
): Promise<ChargeResult> {
  return apiRefundTransaction(companyId, transactionId, reason)
}

export function requestPayout(input: RequestPayoutInput): Promise<StrypePayout> {
  return apiRequestPayout(input)
}

// ---------------------------------------------------------------------------
// Checkout público
// ---------------------------------------------------------------------------
export function getCheckout(token: string): Promise<StrypeCheckoutInfo | null> {
  return apiGetCheckout(token)
}

export function checkoutUrl(token: string): string {
  const base = window.location.href.split('#')[0]
  return `${base}#/checkout/${token}`
}
