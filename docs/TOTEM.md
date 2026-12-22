# Totem de Autoatendimento

O Totem é um quiosque público (`#/totem/:company_slug`) que herda a identidade visual da empresa (logo, cores, glassmorphism) e aceita pagamento via Strype (Pix ou cartão sandbox). O quiosque, o catálogo (`totem_catalog`), a fila operacional e a senha de retirada vivem no **SaaS**; o processamento do pagamento vive no **Servidor do Conglomerado**.

## 0. Perfis de marca de demonstração (seed)

`supabase/seed.sql` inclui três marcas fictícias de alto contraste, com logotipos vetoriais em `public/brands/*.svg`:

| Slug | Segmento | Paleta | Uso |
|---|---|---|---|
| `burger-house-demo` | Alimentação | vermelho `#d62828` + amarelo `#ffb703` | fast-food |
| `farmacia-vida-demo` | Comércio | azul `#0057b8` + vermelho `#e63946` | farmácia |
| `boutique-atelier-demo` | Comércio | preto `#2f2a26` + dourado `#c9a227` | boutique sóbria |

A paleta da logo é extraída/processada no cadastro (`src/lib/branding.ts`), aplicada em variáveis CSS globais (`--brand-*`) e replicada no quiosque (`--co-*`), com **contraste automático WCAG** (`--brand-on-primary`, `--brand-on-secondary`, `--brand-on-accent`) para texto e botões.

## 1. Interface (`#/totem/:company_slug`)

- Modo kiosk full-screen com tela de descanso, catálogo multi-segmento, adicionais, observações e carrinho lateral.
- Boas-vindas com vídeo opcional do Supabase Storage (`welcome_video_url`, `preload="metadata"`, autoplay mudo em loop, fallback silencioso) que nunca bloqueia a abertura do catálogo.
- CTA principal com gradiente sólido da marca (sem anel/sheen que recorte o botão), subtítulo com contraste WCAG AA sobre o fundo claro (`--co-on-light`), alvos de toque de 44–56px e layout responsivo (kiosk vertical 1080×1920 com bloco central e cartão de senha ampliados, desktop 1440, mobile 390).
- Pagamento Pix (BR Code local com CRC16) ou cartão tokenizado; polling do checkout a cada 5s até aprovar/recusar.
- Após aprovar, exibe a senha de retirada e reinicia sozinho (`totem_settings.auto_reset_seconds`).
- Fila operacional em `#/totem-fila` (Pago → Em preparo → Pronto → Entregue), ordenada em **FIFO** (pedido mais antigo por `paid_at` primeiro); no mobile a navegação lateral vira drawer acionado pelo menu no cabeçalho.

## 2. Fluxo de cobrança

1. O quiosque chama `createTotemOrder` (`src/modules/totem/service.ts`), que invoca a Edge Function **`totem-checkout`** (pública).
2. `totem-checkout` chama a RPC `totem_prepare_order(p_slug, p_items, ...)`, que valida o catálogo e recalcula os preços no servidor (anti-tampering), devolvendo o snapshot dos itens.
3. A função garante a integração da empresa (`company_integrations`, provisionando sob demanda) e cria a cobrança via `POST /v1/strype/charges` no conglomerado com a chave `sk_` e `metadata = { source: 'totem', fulfillment, notes, items }`.
4. O checkout público (`#/checkout/:token`) consulta `GET /v1/checkout/:token` (sem API key) e complementa o branding com `get_public_branding`. Confirmações usam `POST /v1/checkout/:token/charge|confirm` (sandbox).
5. Quando o conglomerado aprova, o webhook `strype.payment.approved` chega em **`conglomerado-webhook`**, que valida o HMAC, atualiza o espelho `payments` e chama `totem_on_payment_approved`:
   - cria `totem_orders` com senha de retirada (`totem_generate_pickup_code`);
   - baixa o estoque dos itens vinculados (`totem_deduct_stock`);
   - cria a ordem na fila do segmento (`lanchonete_orders` ou `pdv_orders`) com seus itens;
   - define `operation = 'expedicao'` quando o fulfillment é entrega.
6. Em estorno (`strype.payment.refunded`), `totem_on_payment_refunded` cancela o pedido/ordem e devolve o estoque.

## 3. Tabelas e RPCs (migration `0007_totem_self_service.sql`)

| Objeto | Papel |
|---|---|
| `totem_catalog` | Catálogo do quiosque/checkout (preço, adicionais, `stock_item_ids`, ativo) |
| `totem_orders` | Pedido pago (`transaction_id` do conglomerado, `checkout_token`, senha, status, operação) |
| `totem_settings` | Configuração do quiosque por empresa |
| `totem_prepare_order` | Precifica o carrinho e devolve snapshot (service_role) |
| `totem_on_payment_approved` / `totem_on_payment_refunded` | Materializa/cancela o pedido (service_role) |
| `totem_get_store` / `totem_get_order` | Leitura pública por slug/token |
| `totem_advance_order` / `list_totem_orders` | Operação da fila (autenticado; `list_totem_orders` em FIFO desde `0009_totem_fifo.sql`) |

## 4. Configuração

```bash
supabase secrets set CONGLOMERADO_API_URL=https://conglomerado-api.onrender.com
supabase secrets set CONGLOMERADO_PLATFORM_KEY=<chave de plataforma>
supabase functions deploy totem-checkout --no-verify-jwt
supabase functions deploy conglomerado-webhook --no-verify-jwt
supabase functions deploy conglomerado-provision
```
