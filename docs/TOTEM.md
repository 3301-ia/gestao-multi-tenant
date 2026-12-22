# Totem de Autoatendimento — cruzamento automático ponta a ponta

O Totem é um quiosque público (`#/totem/:company_slug`) que herda 100% da identidade visual da empresa (logo, cores primária/secundária/accent, glassmorphism e brilho) e aceita pagamento via Strype (Pix QR Code copia-e-cola ou cartão tokenizado em sandbox). Toda a cadeia após a aprovação é **automática e transacional**, disparada por triggers no banco — não depende de nenhuma Edge Function nem de intervenção manual.

> Requer a migration `0007_totem_self_service.sql` (aplicar depois da `0006_strype_payments.sql`).

## 1. Interface do Totem (`#/totem/:company_slug`)

- **Modo kiosk full-screen**: tela de descanso com logo gigante, título/subtítulo de boas-vindas configuráveis, botões e cards grandes para toque, sem chrome de navegação.
- **Catálogo multi-segmento**: lê `totem_catalog` com categorias, filtros, adicionais com preço, observações livres e stepper de quantidade. Carrinho lateral rápido com total recalculado.
- **Pagamento integrado Strype**:
  - Pix: QR Code gerado localmente (SVG) + copia-e-cola do BR Code (CRC16 validado).
  - Cartão: PAN tokenizado no navegador (só o token vai ao servidor); sandbox recusa finais `0000`.
  - Confirmação em tempo real via Realtime (`strype_checkout_status`) + polling de segurança.
- **Senha de retirada**: ao aprovar, exibe a senha (`totem_orders.pickup_code`) e o número do pedido, com contagem regressiva e reinício automático do quiosque (`settings.auto_reset_seconds`).

## 2. Cadeia automática (trigger `totem_on_strype_approved`)

Ao `strype_transactions.status → approved`, um único trigger `AFTER UPDATE OF status` (security definer) executa, em uma transação:

| Etapa | O que acontece | Onde |
|---|---|---|
| **Financeiro** | Dupla entrada no `strype_ledger`, split em `strype_splits`, saldo `pending_balance` atualizado — já feito pela RPC `strype_confirm_charge` (0006). | 0006 |
| **Totem** | Cria `totem_orders` com senha de retirada única por empresa, status `pago`, itens e total. | 0007 |
| **Estoque** | Para cada `stock_item_ids` dos itens, insert de `stock_movements` (`saida`, idempotente) e baixa de `current_stock`. Se o saldo ficar ≤ `min_stock`, emite evento `stock.below_minimum`. | 0007 `totem_deduct_stock` |
| **Operação** | Segmento `alimentacao` → pedido em `lanchonete_orders` (`em_preparo`) + itens em `lanchonete_order_items`. Demais segmentos → `pdv_orders` (`em_preparo`) + `pdv_order_items`. `fulfillment = entrega` → expedição em `shipments` (já criada em 0006) e mark `operation='expedicao'`. | 0007 |
| **Eventos** | `strype.payment.approved` (0006), `totem.order.paid`, `totem.order.operational` em `strype_event_logs`. | 0006 + 0007 |
| **Dashboard** | `get_dashboard_stats` passa a devolver `today_revenue`, `today_sales`, `avg_ticket`, `strype_available`, `strype_pending`, `totem_open`, `totem_ready`, `stock_turnover`. | 0007 |

Estorno (`status → refunded`): cancela o pedido do totem e a ordem operacional, devolve o estoque com `stock_movements` (`entrada`) — idem = seguro para reexecução.

**Operação → Retirada/Entrega**: a RPC `totem_advance_order(order_id, status)` avança `pago → em_preparo → pronto → entregue`, espelha o status na ordem operacional, libera `shipments` para `em_rota` quando `pronto` e emite `totem.order.status`. O painel **Fila do Totem** (`#/totem-fila`) e o dashboard escutam Realtime (`totem_orders`, `strype_transactions`).

## 3. RPCs

| RPC | Acesso | Função |
|---|---|---|
| `totem_get_store(slug)` | anon | Vitrine pública: branding + catálogo ativo. |
| `totem_create_order(slug, items, fulfillment, ...)` | anon | Cria cobrança Strype validando preços no servidor; grava itens no metadata da transação. |
| `totem_get_order(token)` | anon | Status e senha do pedido (público, pelo checkout token). |
| `totem_advance_order(order_id, status)` | admin/gestor/operador | Avança a fila e libera retirada/entrega. |
| `list_totem_orders(company_id, limit)` | membro | Fila operacional do totem. |
| `totem_deduct_stock(...)` | interno | Baixa de estoque idempotente + alerta de mínimo. |

## 4. Configuração

Em **Fila do Totem → Configurar**: título/subtítulo de boas-vindas e segundos para auto-reset. A identidade visual vem de **Configurações** (logo/cores da empresa).

Para habilitar o quiosque para uma empresa, garanta que `totem_settings.enabled = true` (padrão) e cadastre itens em `totem_catalog` (o seed cria um catálogo de demonstração). O slug público é o `companies.slug`.

## 5. Simulação completa (sandbox)

1. Abra `#/totem/<slug>` → **Toque para começar**.
2. Adicione itens/adicione observações → **Ir para o pagamento**.
3. Pix: gere o QR e clique **Simular pagamento aprovado** (ou cartão com final diferente de `0000`).
4. A senha de retirada aparece; o quiosque reinicia sozinho.
5. Em `#/totem-fila`, o pedido aparece **Pago** em tempo real → **Marcar pronto** → **Entregue**.
6. Dashboard: faturamento, ticket médio, saldo Strype e giro de estoque refletem a venda na hora.
