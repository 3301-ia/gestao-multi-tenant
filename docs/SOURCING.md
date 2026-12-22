# Sourcing & Dropshipping

Módulo de **Busca de Ofertas** e **Dropshipping**, integrado nativamente à **Strype**, ao **Totem/Catálogo** e à **Logística**. Isolamento multi-tenant por `company_id` + RLS em todas as tabelas e RPCs.

## 1. Modelo de dados (`0008_sourcing_dropshipping.sql`)

| Tabela / objeto | Papel |
|---|---|
| `suppliers` | Fornecedor por empresa: origem (`mercado_livre`, `atacado`, `manual`), ID externo do vendedor, reputação/score, site, última sincronização. |
| `sourcing_offers` | Oferta importada ou vista na busca: SKU/ID externo, título, custo, frete estimado, frete grátis, reputação, link, estoque disponível, `last_scanned_at`, preço anterior e variação. |
| `totem_catalog` (view `products`) | Catálogo unificado (Totem + Checkout Strype) expandido com `fulfillment_type` (`local` \| `dropshipping`), `supplier_id`, `supplier_external_id`, `sourcing_offer_id`, `cost_price` (custo de aquisição + frete), `markup_percent`, `auto_sync_price`, `sync_alert`, `last_price_sync_at`. |
| `dropship_orders` | Ordem de dropshipping por transação + fornecedor: `transaction_id`, `shipment_id`, custo travado, venda, taxa, lucro, dados de entrega do cliente, status e rastreio. |
| `strype_accounts.supplier_payable_balance` | Reserva de custo do fornecedor (passivo) na conta Strype da empresa. |
| `strype_ledger` bucket `supplier_payable` | Lançamentos de reserva/liberação do custo do fornecedor (dupla entrada). |
| `strype_splits.supplier_amount` / `fulfillment_type` | Split triplo: taxa da plataforma, custo do fornecedor e lucro líquido da empresa. |

### View `products`

O sistema não tinha uma tabela `products` única — o catálogo vive em `totem_catalog` (que alimenta Totem e Checkout). A view `public.products` expõe esse catálogo com os campos de dropshipping para consultas e compatibilidade, com `security_invoker = true` (a RLS da tabela base continua valendo).

## 2. Edge Functions

```bash
supabase functions deploy sourcing-search --no-verify-jwt
supabase functions deploy sourcing-sync-prices --no-verify-jwt
# credenciais opcionais do Mercado Livre (Secrets):
supabase secrets set MERCADOLIVRE_ACCESS_TOKEN=APP_USR-...
```

### Arquitetura de Adapters (`_shared/sourcing/adapters.ts`)

- `MercadoLivreAdapter`: consulta `GET /sites/MLB/search?q=...&limit=...` (token opcional via `MERCADOLIVRE_ACCESS_TOKEN`/`ML_ACCESS_TOKEN`) e `GET /items?ids=...` na revalidação.
- `SandboxSourcingAdapter`: determinístico, usado como fallback automático quando a API real falha (401/429/rede) ou quando `SOURCING_PROVIDER=sandbox`.
- Para plugar outro fornecedor, implemente `SourcingAdapter` e registre em `resolveSourcingAdapter`.

### `sourcing-search`

Entrada: `{ company_id, query, margin_percent?, limit?, filters?: { free_shipping, min_price, max_price, min_margin, min_reputation }, sort?: 'margin'|'price'|'reputation'|'cost', provider? }`.

1. Lê a taxa Strype da empresa via `sourcing_company_context` (valida vínculo do usuário).
2. Executa o adapter (com fallback sandbox) e registra as ofertas/fornecedores via `sourcing_record_offers`.
3. Precifica cada oferta:

```
preço sugerido = (custo + frete) / (1 − taxa Strype% − margem desejada%)
taxa           = preço sugerido × taxa Strype%
lucro líquido  = preço sugerido − taxa − custo − frete
margem         = lucro líquido / preço sugerido
ROI            = lucro líquido / (custo + frete)
```

4. Filtra e ranqueia (padrão: maior lucro líquido; empate por ROI).

### `sourcing-sync-prices`

Entrada: `{ company_id, provider? }`.

1. `sourcing_sync_candidates` lista as ofertas já importadas para o catálogo.
2. O adapter busca preço/estoque atuais (`fetchPrices`, com fallback sandbox).
3. `sourcing_apply_price_sync` atualiza `sourcing_offers` e, para cada item do catálogo:
   - `auto_sync_price = true`: recalcula o preço com o markup configurado (mantém a margem).
   - `auto_sync_price = false`: se a margem ficar ≤ 0 → **pausa** o item (`active = false`, `sync_alert = negative_margin_paused`, evento `sourcing.item.paused`); se ficar abaixo do markup alvo → **alerta** (`sync_alert = margin_compressed`, evento `sourcing.price.alert`).
   - Sem estoque no fornecedor → pausa (`unavailable_paused`).

## 3. Cruzamento automático Strype → Dropshipping → Logística

Gatilho `dropship_transactions_status` (`AFTER UPDATE OF status` em `strype_transactions`):

1. Lê `metadata.items` da transação (o Totem grava `fulfillment_type`, `supplier_id`, `supplier_external_id`, `cost_price` no snapshot).
2. Para itens `dropshipping`:
   - **não** baixa estoque físico local (o gatilho do Totem ignora esses itens);
   - agrupa por fornecedor e cria `dropship_orders` com custo travado, venda, taxa rateada e lucro;
   - garante o registro em `shipments` (fila de expedição) com a taxa da zona do CEP;
   - reserva o custo no ledger (`debit company_pending` / `credit supplier_payable`) e grava o split triplo (`platform_amount`, `supplier_amount`, `company_amount`);
   - emite `dropship.order.created`.
3. Liquidação D+N (`strype_release_settlements`) libera apenas `net_amount − supplier_amount` para `company_available`.
4. Estorno (`strype_refund`) reverte lucro, reserva do fornecedor, taxa e clearing, mantendo o ledger balanceado; cancela `dropship_orders`, `shipments` e a ordem do Totem.

### Operação

- `dropship_update_order(order_id, status, tracking?, carrier?, notes?)`: `pending_purchase → ordered_at_supplier → shipped → delivered` (ou `issue` / `cancelled`). Ao marcar `shipped`, a expedição vai para `em_rota` com o rastreio; `delivered` fecha a expedição.
- `dropship_set_tracking(order_id, tracking, carrier?)`: vincula o rastreio ao pedido e à expedição (usado também na tela de Expedição).
- `dropship_pay_supplier(order_id)`: debita `supplier_payable` e credita `clearing` (marca `supplier_paid_at`).
- `list_dropship_orders(company_id)`: lista operacional com status da expedição, rastreio, fornecedor e link da oferta.

## 4. Frontend

| Tela | Rota | Função |
|---|---|---|
| Radar de Ofertas | `#/sourcing` | Busca por palavra-chave, filtros (frete grátis, preço máximo, ordenação por margem/preço/reputação/custo), simulador de lucro em tempo real (margem desejada), **Importar para o Catálogo (1-Clique)** publicando no Totem e no Checkout Strype, lista de ofertas importadas e botão **Sincronizar preços**. |
| Pedidos Dropshipping | `#/dropshipping` | Visão operacional das ordens pagas aguardando compra, margem consolidada, custo reservado, ações de status, rastreio, link da oferta e pagamento do fornecedor. |
| Expedição | `#/logistica` | Cards de pedidos dropshipping com badge, link rápido para a oferta do fornecedor e campo para vincular rastreio. |

Realtime habilitado em `suppliers`, `sourcing_offers`, `dropship_orders`, `totem_catalog` e `shipments`.

## 5. Permissões

| Permissão | Admin | Gestor | Operador | Auditor |
|---|---|---|---|---|
| `sourcing.read` | ✅ | ✅ | ✅ | ✅ |
| `sourcing.manage` | ✅ | ✅ | — | — |
| `dropship.read` | ✅ | ✅ | ✅ | ✅ |
| `dropship.operate` | ✅ | ✅ | ✅ | — |

O pagamento ao fornecedor exige `finance.manage` (admin/gestor).

## 6. Fallback sem Edge Functions

Sem as funções publicadas, o frontend usa as RPCs equivalentes em sandbox (`sourcing_sandbox_search`, `sourcing_sandbox_sync`, `sourcing_import_offer`), com o mesmo cálculo de preço e o mesmo fluxo automático de dropshipping. Assim o módulo funciona apenas com a migration 0008 aplicada.

## 7. Validação

O fluxo foi testado em Postgres embarcado (migrations 0001→0008 + reexecução idempotente da 0008):

- busca sandbox e importação 1-clique com preço sugerido correto;
- pedido misto no Totem: baixa apenas do estoque local; split triplo; ledger balanceado; `dropship_orders` e `shipments` criados;
- operação `ordered_at_supplier → shipped (rastreio) → delivered` refletida na expedição;
- pagamento do fornecedor zerando `supplier_payable` sem desbalancear o ledger;
- liquidação D+N liberando apenas o lucro;
- estorno de pedido 100% dropshipping com reversão completa e cancelamento em cascata;
- sincronização de preços com alerta/pausa por margem negativa e repreço automático com `auto_sync_price`.
