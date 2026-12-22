# Strype — Motor de pagamentos, liquidação e logística integrada

Strype é o motor proprietário de pagamentos da plataforma, 100% multi-tenant
(`company_id` + RLS) e integrado ao módulo de Logística. Este documento descreve
o modelo de dados, os fluxos contábeis, as RPCs, as Edge Functions e como
conectar um liquidante real no futuro.

## 1. Arquitetura

```
┌──────────────────────────── Frontend (React) ────────────────────────────┐
│  /strype  Painel Financeiro      /checkout/:token  Checkout white-label  │
│  /logistica  Expedição           Realtime (Supabase Channels)            │
└───────────────┬───────────────────────────────────────────┬──────────────┘
                │ supabase.functions.invoke (fallback RPC)  │ Realtime
                ▼                                           ▼
┌──────────────────── Edge Functions (Deno) ────────────────┐   ┌──────────┐
│  strype-create-charge   strype-confirm-charge             │   │ Postgres │
│  strype-refund          strype-request-payout             │──▶│  (RLS)   │
│                                                           │   │ + RPCs   │
│  StrypeOrchestrator ──▶ StrypeAdapter (interface)         │   │ + ledger │
│                          └─ StrypeSandboxAdapter (padrão) │   └──────────┘
│                          └─ [StrypeBankAdapter…] futuro   │
└───────────────────────────────────────────────────────────┘
```

- O **Orchestrator** não acessa tabelas de saldo diretamente: ele chama o
  adapter e persiste o resultado exclusivamente pelas RPCs transacionais do
  banco (`security definer`), que validam vínculo/perfil e aplicam ledger,
  split, eventos e expedição na mesma transação.
- O **Checkout** é público e usa apenas `strype_get_checkout` + RPCs com
  `checkout_token`. A confirmação em tempo real usa a tabela mínima
  `strype_checkout_status` (sem dados sensíveis) via Realtime.
- Sem as Edge Functions publicadas, `src/modules/strype/service.ts` detecta a
  indisponibilidade e executa o mesmo fluxo sandbox via RPC.

## 2. Modelo de dados (`0006_strype_payments.sql`)

### `strype_accounts`
Conta financeira interna por empresa. Criada por trigger `companies_create_strype_account`
e por backfill para empresas existentes.

| Coluna | Descrição |
|---|---|
| `available_balance` | Saldo disponível para repasse |
| `pending_balance` | Saldo a liberar (liquidação D+N) |
| `platform_fee_percent` | Taxa da plataforma (padrão 4,99%), configurável pelo admin |
| `settlement_days` | Prazo de liquidação em dias (padrão 2) |
| `pix_key` | Chave Pix padrão (recebimento do Pix e destino de repasses) |
| `provider` | Adapter ativo (`sandbox` por padrão) |

### `strype_ledger` (imutável, dupla entrada)
Cada movimentação gera um grupo (`entry_group`) com débitos e créditos de mesmo
valor. Buckets:

| Bucket | Significado |
|---|---|
| `clearing` | Conta de clearing (contrapartida externa) |
| `company_pending` | Empresa — saldo a liberar |
| `company_available` | Empresa — saldo disponível |
| `platform_revenue` | Receita da plataforma (taxas) |
| `payout_payable` | Repasses reservados a pagar |

Triggers `strype_ledger_no_update_delete` e `strype_ledger_no_truncate` bloqueiam
qualquer alteração/remoção. `strype_ledger_post` é a única função que altera
saldos e sempre grava o lançamento com `balance_after`.

Fluxos contábeis:

| Operação | Débito | Crédito |
|---|---|---|
| Cobrança aprovada | `clearing` (bruto) | `company_pending` (líquido) + `platform_revenue` (taxa) |
| Liquidação D+N | `company_pending` (líquido) | `company_available` (líquido) |
| Estorno (não liquidado) | `company_pending` (líquido) + `platform_revenue` (taxa) | `clearing` (bruto) |
| Estorno (já liquidado) | `company_available` (líquido) + `platform_revenue` (taxa) | `clearing` (bruto) |
| Repasse solicitado | `company_available` | `payout_payable` |
| Repasse concluído | `payout_payable` | `clearing` |
| Repasse falhou | `payout_payable` | `company_available` |

### `strype_transactions`
Ciclo `created → processing → approved | failed | refunded`. Campos relevantes:
`amount`, `platform_fee_percent` (congelada na criação), `fee_amount`,
`net_amount`, `method` (`pix` | `card` | `payment_link`), `idempotency_key`
única por empresa, `checkout_token` (link público), `pix_code` (BR Code com
CRC16), dados do cliente/entrega, `provider`/`provider_reference`,
`available_at` (D+N), `paid_at`, `refunded_at`, `settled_at`.

### `strype_splits`, `strype_payouts`, `strype_webhooks`, `strype_event_logs`
- **Splits**: linha única por transação (`pending → settled | reversed`).
- **Payouts**: fila de repasses (`requested → processing → completed | failed | cancelled`)
  com reserva no ledger e idempotência por empresa.
- **Eventos**: `strype_emit_event` registra o evento com `attempts` e despacho
  interno (`delivered`); `strype_retry_event` registra novas tentativas.
  Eventos emitidos por triggers: `strype.payment.approved`,
  `strype.payment.failed`, `strype.payment.refunded`, `strype.payout.completed`,
  `strype.payout.failed`, `logistics.order.dispatched`, `logistics.order.delivered`.
- **Webhooks**: URLs por empresa (admin) com `secret` e lista de eventos.

### Logística
- **`delivery_zones`**: faixas inclusivas de CEP (`cep_start`–`cep_end`), taxa e prazo.
  CEPs são normalizados para 8 dígitos por trigger.
- **`shipments`**: criada automaticamente pelo trigger
  `strype_transactions_status_events` quando a transação vira `approved`, com
  status `pago`, zona e taxa resolvidas por `logistics_resolve_zone`.
  Transições válidas: `pago → em_separacao → em_rota → entregue` (ou `cancelado`).
  Estorno cancela a expedição ainda não entregue.

## 3. RPCs

| RPC | Quem pode chamar | Efeito |
|---|---|---|
| `strype_create_charge(...)` | admin/gestor/operador (autenticado) ou `checkout_token` público | Cria cobrança (idempotente) ou prepara link no checkout (inclusive reabre após recusa) |
| `strype_mark_processing(id, provider, ref, token)` | autenticado ou token | `created → processing` com referência do adapter |
| `strype_confirm_charge(id, outcome, ..., token)` | admin/gestor ou token (sandbox) | Aprova/recusa, gera split, ledger, expedição e eventos |
| `strype_refund(id, reason)` | admin/gestor | Estorna, reverte split/ledger e cancela expedição |
| `strype_release_settlements(company_id)` | admin/gestor/auditor | Libera liquidações vencidas (`pending → available`) |
| `strype_request_payout(company_id, amount, pix_key, idempotency_key)` | admin/gestor | Reserva saldo e enfileira repasse |
| `strype_complete_payout(id, success, ref, reason)` | admin/gestor | Conclui ou falha o repasse |
| `strype_update_account(company_id, fee, days, pix_key)` | admin | Configura a conta |
| `strype_get_checkout(token)` | público | Dados do checkout + branding da empresa |
| `strype_retry_event(event_id)` | admin/gestor/auditor | Nova tentativa de entrega |
| `logistics_update_shipment_status(id, status)` | admin/gestor/operador | Avança/cancela a expedição |

Funções internas (`strype_ledger_post`, `strype_emit_event`, triggers) não têm
`execute` para `anon`/`authenticated`.

## 4. Edge Functions

Diretório `supabase/functions/_shared/strype/`:
- `types.ts` — contratos de entrada/saída.
- `adapters.ts` — interface `StrypeAdapter`, `StrypeSandboxAdapter` e registro `ADAPTERS`.
- `orchestrator.ts` — `StrypeOrchestrator` (`createCharge`, `confirmCharge`,
  `refund`, `requestPayout`) e helpers de autenticação.

Endpoints (`verify_jwt = false` no gateway; autenticação validada na função):

| Endpoint | Corpo principal | Observações |
|---|---|---|
| `strype-create-charge` | `company_id`, `amount`, `method`, dados do cliente, `idempotency_key`, `card`, `simulate`, `auto_confirm` — ou `checkout_token`, `method`, `card` | Usuário obrigatório sem `checkout_token`. Cartão confirma automaticamente por padrão |
| `strype-confirm-charge` | `transaction_id` **ou** `checkout_token`, `outcome` (`approved`/`failed`), `simulate`, `card` | Checkout público só funciona com `provider = sandbox` |
| `strype-refund` | `transaction_id`, `reason` | Usuário admin/gestor |
| `strype-request-payout` | `company_id`, `amount`, `pix_key`, `idempotency_key`, `simulate` | Usuário admin/gestor |

### Adapter sandbox

| Situação | Resultado |
|---|---|
| Cobrança Pix/Cartão criada | `processing` com `provider_reference` `sbx_ch_…` |
| Confirmação com `outcome = failed` ou `simulate = decline` | Recusada |
| Cartão com final `0000` | Recusado pelo "emissor" |
| Confirmação normal | Aprovada (`sbx_cf_…`) |
| Estorno | Sempre aceito (`sbx_rf_…`) |
| Repasse com chave contendo `falha` ou `simulate = fail` | Falha e devolve saldo |
| Repasse normal | Concluído na hora (`sbx_po_…`) |

### Conectando um liquidante real

1. Implemente `StrypeAdapter` (ex.: `StrypeBankAdapter`) com chamadas HTTP ao PSP.
2. Registre a fábrica em `ADAPTERS` (`adapters.ts`).
3. Ajuste `strype_accounts.provider` da empresa (ou `STRYPE_PROVIDER`).
4. Para confirmações assíncronas (webhook do PSP), chame
   `strype_confirm_charge`/`strype_complete_payout` com credenciais de serviço
   quando o PSP notificar. Nenhuma mudança é necessária no núcleo, nas RPCs ou no frontend.

## 5. Frontend

- **`/strype`** (`src/pages/Strype.tsx`): saldo disponível/a receber, vendas,
  taxas, cobranças com QR Pix e link de checkout, ações de aprovar/recusar/estornar,
  livro-razão, repasses, eventos/webhooks e configurações da conta. Realtime em
  todas as tabelas Strype.
- **`/checkout/:token`** (`src/pages/Checkout.tsx`, rota pública): herda logo,
  cores e brilho da empresa (`--co-primary`, `--co-secondary`, `--co-accent`);
  QR Code Pix gerado localmente (`src/lib/pix.ts` + `src/vendor/qrcode.js`);
  cartão tokenizado no cliente (PAN nunca sai do navegador); confirmação em
  tempo real por `strype_checkout_status` + polling de segurança.
- **`/logistica`** (`src/pages/Logistica.tsx`): quadro Pago → Em Separação →
  Em Rota → Entregue, gestão de zonas de entrega e simulador de taxa por CEP.

## 6. Segurança e isolamento

- Todas as tabelas têm `company_id` e RLS habilitada; leitura financeira restrita
  a `admin`, `gestor` e `auditor`; escrita direta só em `strype_webhooks` e
  `delivery_zones` (com policies por perfil). O restante passa por RPCs
  `security definer` que validam `auth.uid()` e vínculo.
- O checkout público só expõe dados mínimos via `strype_get_checkout` e
  `strype_checkout_status`; confirmação pública exige `provider = sandbox`.
- Idempotência: `unique (company_id, idempotency_key)` em transações e repasses;
  `strype_create_charge` devolve a cobrança existente quando a chave se repete.
- Ledger imutável garante trilha de auditoria completa de cada centavo.
