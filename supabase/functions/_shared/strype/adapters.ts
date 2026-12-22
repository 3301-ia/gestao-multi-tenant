import type {
  AdapterChargeInput,
  AdapterChargeResult,
  AdapterConfirmInput,
  AdapterConfirmResult,
  AdapterPayoutInput,
  AdapterPayoutResult,
  AdapterRefundInput,
  AdapterRefundResult,
} from './types.ts'

/**
 * Contrato de adapter de liquidação do Strype.
 *
 * O núcleo (Orchestrator) nunca fala com um PSP/liquidante diretamente:
 * ele apenas chama o adapter resolvido pelo provedor da conta. Para conectar
 * um adquirente/liquidante real no futuro, basta implementar esta interface
 * e registrá-la em ADAPTERS — nenhuma mudança no núcleo, nas RPCs ou no front.
 */
export interface StrypeAdapter {
  readonly name: string
  readonly label: string
  createCharge(input: AdapterChargeInput): Promise<AdapterChargeResult>
  confirmCharge(input: AdapterConfirmInput): Promise<AdapterConfirmResult>
  refund(input: AdapterRefundInput): Promise<AdapterRefundResult>
  payout(input: AdapterPayoutInput): Promise<AdapterPayoutResult>
}

function sandboxRef(prefix: string): string {
  const random = crypto.randomUUID().replace(/-/g, '').slice(0, 12)
  return `sbx_${prefix}_${random}`
}

/**
 * Adapter sandbox (ativo por padrão): simula aprovações e recusas
 * instantâneas de Pix e Cartão, sem tocar em dinheiro real.
 *
 * Regras de simulação:
 *  - `simulate: 'decline'` (ou outcome explícito de recusa) → recusa.
 *  - Cartão com final 0000 → recusa do emissor.
 *  - Repasse com chave Pix contendo "falha" ou `simulate: 'fail'` → falha.
 *  - Todo o resto → aprovado/instantâneo.
 */
export class StrypeSandboxAdapter implements StrypeAdapter {
  readonly name = 'sandbox'
  readonly label = 'Strype Sandbox'

  async createCharge(input: AdapterChargeInput): Promise<AdapterChargeResult> {
    void input
    return {
      provider_reference: sandboxRef('ch'),
      status: 'processing',
    }
  }

  async confirmCharge(input: AdapterConfirmInput): Promise<AdapterConfirmResult> {
    const declined =
      input.outcome === 'failed' ||
      input.simulate === 'decline' ||
      input.card_last4 === '0000'

    if (declined) {
      return {
        approved: false,
        provider_reference: sandboxRef('cf'),
        failure_reason:
          input.outcome === 'failed'
            ? 'Pagamento recusado (simulação sandbox)'
            : input.card_last4 === '0000'
              ? 'Cartão recusado pelo emissor (final 0000 — sandbox)'
              : 'Pagamento recusado pelo emissor (sandbox)',
      }
    }

    return {
      approved: true,
      provider_reference: sandboxRef('cf'),
      failure_reason: null,
    }
  }

  async refund(input: AdapterRefundInput): Promise<AdapterRefundResult> {
    void input
    return {
      refunded: true,
      provider_reference: sandboxRef('rf'),
      failure_reason: null,
    }
  }

  async payout(input: AdapterPayoutInput): Promise<AdapterPayoutResult> {
    const failed =
      input.simulate === 'fail' || /falha/i.test(input.pix_key ?? '')
    if (failed) {
      return {
        mode: 'instant',
        success: false,
        provider_reference: sandboxRef('po'),
        failure_reason: 'Repasse recusado pelo banco liquidante (sandbox)',
      }
    }
    return {
      mode: 'instant',
      success: true,
      provider_reference: sandboxRef('po'),
      failure_reason: null,
    }
  }
}

/**
 * Registro de adapters. Adapters reais (ex.: StrypeBankAdapter) entram aqui
 * e são selecionados por conta via `strype_accounts.provider` ou pela env
 * `STRYPE_PROVIDER` (padrão: sandbox).
 */
export const ADAPTERS: Record<string, () => StrypeAdapter> = {
  sandbox: () => new StrypeSandboxAdapter(),
}

export function resolveStrypeAdapter(provider?: string | null): StrypeAdapter {
  const key = (provider || Deno.env.get('STRYPE_PROVIDER') || 'sandbox').toLowerCase()
  const factory = ADAPTERS[key] ?? ADAPTERS.sandbox
  return factory()
}
