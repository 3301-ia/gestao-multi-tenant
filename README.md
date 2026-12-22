# Gestão Multi-Tenant — Multi-Segmento

Base nova do sistema de gestão, com **Vite + React + TypeScript + Supabase**, autenticação real, isolamento de dados por empresa via **Row Level Security (RLS)** e controle de acesso efetivo por perfil (**Admin, Gestor, Operador e Auditor**).

O sistema é **multi-segmento por empresa**: cada empresa escolhe seu segmento no onboarding (Alimentação/Restaurante, Salão/Estética, Comércio/Varejo ou Serviços/Geral) e quais módulos ficam ativos. A nomenclatura das telas se adapta ao segmento (ex.: "Insumos" na alimentação, "Produtos e materiais" no salão), e os módulos exclusivos de alimentação (**Lanchonete** e **Painel Caldeira**) só ficam disponíveis para empresas desse segmento.

Módulos disponíveis: **Estoque**, **Requisições**, **Checklists**, **PDV / Serviços** (comandas, atendimentos ou vendas), **Lanchonete** (alimentação), **Painel Caldeira** (alimentação), **Strype** (motor proprietário de pagamentos e liquidação), **Expedição** (logística integrada aos pagamentos), **Totem** (autoatendimento com cruzamento automático), **Radar de Ofertas** (sourcing) e **Dropshipping**, além de **Usuários**, **Auditoria** e **Configurações**.

## Stack

- **Vite** + **React 18** + **TypeScript**
- **Supabase** (Auth + Postgres + RLS) via `@supabase/supabase-js`
- **React Router** para rotas protegidas por permissão

## Estrutura

```
.
├── supabase/
│   ├── migrations/
│   │   ├── 0001_schema.sql            # tabelas, enums, triggers, auditoria
│   │   ├── 0002_rls.sql               # RLS por empresa/perfil + RPCs
│   │   ├── 0003_segments_modules.sql  # segmentos, módulos por empresa e PDV/Serviços
│   │   ├── 0004_branding_storage.sql  # identidade visual + bucket de mídia no Storage
│   │   ├── 0005_autonomy.sql          # realtime, criptografia, previsão, telemetria e índices
│   │   ├── 0006_strype_payments.sql   # Strype: contas, ledger imutável, split, repasses, eventos e logística
│   │   ├── 0007_totem_self_service.sql # Totem + cruzamento Strype→Estoque→Operação→Retirada→Dashboard
│   │   └── 0008_sourcing_dropshipping.sql # Sourcing + dropshipping + split triplo + logística
│   ├── functions/
│   │   ├── ai-insights/               # Edge Function opcional de narrativa via LLM
│   │   ├── _shared/strype/            # Orchestrator + Adapters (StrypeSandboxAdapter) + tipos
│   │   ├── strype-create-charge/      # Endpoint proprietário: cria cobrança / prepara checkout
│   │   ├── strype-confirm-charge/     # Endpoint proprietário: aprova ou recusa cobrança
│   │   ├── strype-refund/             # Endpoint proprietário: estorno com ledger reverso
│   │   ├── strype-request-payout/     # Endpoint proprietário: solicita repasse/saque
│   │   ├── _shared/sourcing/          # Orchestrator + MercadoLivreAdapter/Sandbox + tipos
│   │   ├── sourcing-search/           # Endpoint proprietário: busca ofertas ranqueadas por margem
│   │   └── sourcing-sync-prices/      # Endpoint proprietário: revalida preços e pausa/alerta itens
│   └── seed.sql              # dados de demonstração (opcional)
├── src/
│   ├── lib/                  # supabase client, tipos, RBAC, formatação
│   ├── context/AuthContext   # sessão, profile, vínculos e empresa ativa
│   ├── components/           # Layout, guards de rota/permissão
│   ├── modules/              # services por módulo (estoque, requisição, ...)
│   └── pages/                # telas
└── docs/
    ├── PERMISSOES.md
    └── MIGRACAO.md
```

## Como rodar

### 1. Criar o projeto no Supabase

1. Crie um projeto em [supabase.com](https://supabase.com).
2. Em **SQL Editor**, execute os arquivos na ordem:
   - `supabase/migrations/0001_schema.sql`
   - `supabase/migrations/0002_rls.sql`
   - `supabase/migrations/0003_segments_modules.sql`
   - `supabase/migrations/0004_branding_storage.sql`
   - `supabase/migrations/0005_autonomy.sql`
   - `supabase/migrations/0006_strype_payments.sql`
   - `supabase/migrations/0007_totem_self_service.sql`
   - `supabase/migrations/0008_sourcing_dropshipping.sql`
   - (opcional) `supabase/seed.sql`
3. Em **Project Settings → API**, copie a **Project URL** e a **anon public key**.

### 2. Configurar variáveis de ambiente

```bash
cp .env.example .env
```

Preencha:

```env
VITE_SUPABASE_URL=https://seu-projeto.supabase.co
VITE_SUPABASE_ANON_KEY=sua-chave-anon-publica
```

### 3. Instalar e rodar

```bash
npm install
npm run dev
```

Abra `http://localhost:5173`.

### 4. Primeiro acesso

1. **Criar conta** (e-mail + senha). Se o Supabase exigir confirmação de e-mail, confirme antes de entrar.
2. No primeiro login, você cai em **/onboarding** → escolha o **segmento**, os módulos iniciais e crie a empresa. Você vira **Admin** automaticamente (RPC `create_company`).
3. Em **Configurações** (apenas Admin), ajuste o nome, o segmento e ative/desative módulos a qualquer momento.
4. Em **Usuários**, adicione os demais membros pelo e-mail e defina o perfil.
5. (Opcional) Para usar os dados de demonstração do `seed.sql`, rode no SQL Editor:

```sql
insert into public.company_members (company_id, user_id, role)
select '11111111-1111-1111-1111-111111111111', id, 'admin'
from auth.users where email = 'seu@email.com'
on conflict (company_id, user_id) do update set role = 'admin';
```

## Perfis e permissões

| Permissão | Admin | Gestor | Operador | Auditor |
|---|:-:|:-:|:-:|:-:|
| Gerenciar empresa | ✅ | — | — | — |
| Gerenciar usuários | ✅ | — | — | — |
| Ver estoque | ✅ | ✅ | ✅ | ✅ |
| Cadastrar/editar/excluir itens | ✅ | ✅ | — | — |
| Movimentar estoque | ✅ | ✅ | ✅ | — |
| Ver requisições | ✅ | ✅ | ✅ | ✅ |
| Criar requisição | ✅ | ✅ | ✅ | — |
| Aprovar/recusar requisição | ✅ | ✅ | — | — |
| Ver checklists | ✅ | ✅ | ✅ | ✅ |
| Criar modelos de checklist | ✅ | ✅ | — | — |
| Executar checklist | ✅ | ✅ | ✅ | — |
| Ver PDV / Serviços | ✅ | ✅ | ✅ | ✅ |
| Criar item do catálogo PDV | ✅ | ✅ | — | — |
| Registrar/avançar atendimento ou venda | ✅ | ✅ | ✅ | — |
| Ver lanchonete | ✅ | ✅ | ✅ | ✅ |
| Criar produto da lanchonete | ✅ | ✅ | — | — |
| Registrar/avançar pedido | ✅ | ✅ | ✅ | — |
| Ver Painel Caldeira | ✅ | ✅ | ✅ | ✅ |
| Operar produção | ✅ | ✅ | ✅ | — |
| Ver auditoria | ✅ | ✅ | — | ✅ |
| Ver observabilidade | ✅ | ✅ | — | ✅ |
| Ver custos unitários | ✅ | ✅ | — | ✅ |
| Definir custos / rotacionar chave | ✅ | ✅ / — | — | — |
| Ver painel financeiro Strype | ✅ | ✅ | — | ✅ |
| Criar cobranças, estornar e solicitar repasses | ✅ | ✅ | — | — |
| Configurar conta Strype (taxa, prazo, chave Pix) | ✅ | — | — | — |
| Ver expedição | ✅ | ✅ | ✅ | ✅ |
| Operar expedição (separação, despacho, entrega) | ✅ | ✅ | ✅ | — |
| Gerenciar zonas de entrega | ✅ | ✅ | — | — |
| Ver/operar fila do Totem | ✅ | ✅ | ✅ (operar) | ✅ (ler) |
| Ver Radar de Ofertas | ✅ | ✅ | ✅ | ✅ |
| Importar ofertas e sincronizar preços | ✅ | ✅ | — | — |
| Ver/operar pedidos Dropshipping | ✅ | ✅ | ✅ (operar) | ✅ (ler) |
| Pagar fornecedor (reserva supplier_payable) | ✅ | ✅ | — | — |

As permissões são aplicadas em **duas camadas**:

1. **Frontend** (`src/lib/rbac.ts`): rotas e botões.
2. **Banco** (`supabase/migrations/0002_rls.sql`): policies de RLS por `company_id` + `role`, garantindo que a API pública (anon key) não permita vazamento entre empresas nem elevação de privilégio.

## Isolamento multi-tenant (RLS)

- Toda tabela de negócio possui `company_id`.
- Funções auxiliares `security definer` (`is_company_member`, `has_company_role`, `shares_company_with`, `current_company_role`) são usadas nas policies.
- Leitura: apenas membros da empresa (`is_company_member`).
- Escrita: restrita aos perfis autorizados (`has_company_role`).
- A empresa ativa vem dos **vínculos do usuário autenticado** (`company_members`), nunca de identificação enviada pelo navegador.

## RPCs

| Função | Descrição |
|---|---|
| `create_company(name, slug, segment, modules)` | Cria empresa com segmento e módulos iniciais e vincula o usuário autenticado como `admin`. |
| `update_company_settings(company_id, segment, modules, name)` | Admin atualiza nome, segmento e módulos ativos (módulos não permitidos pelo segmento são removidos). |
| `update_company_branding(company_id, logo_url, primary_color, secondary_color, accent_color, welcome_video_url)` | Admin salva logo vetorial, paleta de cores e vídeo de boas-vindas. |
| `add_company_member(company_id, email, role)` | Admin adiciona um usuário já cadastrado pelo e-mail. |
| `register_stock_movement(item_id, type, quantity, reason)` | Movimenta estoque de forma atômica (`entrada`, `saida`, `quebra`, `ajuste`). |
| `set_stock_item_cost(item_id, cost)` | Define o custo unitário cifrado (AES-256) do item (admin/gestor). |
| `get_stock_item_costs(company_id)` | Devolve custos descriptografados (admin/gestor/auditor). |
| `rotate_company_key(company_id)` | Rotaciona a chave AES-256 da empresa e re-cifra os dados sensíveis (admin). |
| `get_security_status(company_id)` | Status de RLS, policies, colunas cifradas e fingerprint da chave. |
| `list_pdv_orders(company_id)` / `list_lanchonete_orders(company_id)` | Lista pedidos com total descriptografado apenas para membros da empresa. |
| `get_inventory_forecast(company_id, window_days)` | Previsão de consumo, dias até ruptura, quebras, tendência e sugestão de reposição. |
| `get_dashboard_stats(company_id)` | Todos os indicadores do dashboard em uma única chamada. |
| `get_observability(company_id, hours)` | Agregados de telemetria: erros, latência p95, rotas, sessões e operações lentas. |
| `purge_telemetry(company_id, days)` | Remove eventos de telemetria antigos (admin). |
| `strype_create_charge(...)` | Cria cobrança (Pix, Cartão ou Link) com idempotência por empresa; também prepara links no checkout público. |
| `strype_mark_processing(transaction_id, provider, provider_reference, checkout_token)` | Move `created → processing` com a referência do adapter. |
| `strype_confirm_charge(transaction_id, outcome, ...)` | Confirma aprovação/recusa: gera split, lança no ledger (dupla entrada), cria expedição e emite eventos. |
| `strype_refund(transaction_id, reason)` | Estorna cobrança aprovada com lançamentos reversos e cancela a expedição. |
| `strype_release_settlements(company_id)` | Libera saldos pendentes vencidos (D+N): `pending → available` via ledger. |
| `strype_request_payout(company_id, amount, pix_key, idempotency_key)` | Solicita repasse, reserva o saldo no ledger e enfileira o saque. |
| `strype_complete_payout(payout_id, success, ...)` | Conclui ou falha o repasse (devolve saldo em caso de falha) e emite evento. |
| `strype_update_account(company_id, fee, days, pix_key)` | Admin configura taxa da plataforma, prazo de liquidação e chave Pix. |
| `strype_get_checkout(token)` | Consulta pública do checkout (somente dados necessários, com branding da empresa). |
| `strype_retry_event(event_id)` | Registra nova tentativa de entrega de um evento. |
| `logistics_update_shipment_status(shipment_id, status)` | Avança a expedição: Pago → Em Separação → Em Rota → Entregue (ou cancela). |

## Módulos

| Módulo | Rota | Tabelas |
|---|---|---|
| Estoque | `/estoque` | `stock_items`, `stock_movements` |
| Requisições | `/requisicoes` | `requisitions`, `requisition_items` |
| Checklists | `/checklists` | `checklist_templates`, `checklist_runs`, `checklist_run_items` |
| PDV / Serviços | `/pdv` | `pdv_items`, `pdv_orders`, `pdv_order_items` |
| Lanchonete (só Alimentação) | `/lanchonete` | `lanchonete_products`, `lanchonete_orders`, `lanchonete_order_items` |
| Painel Caldeira (só Alimentação) | `/caldeira` | `caldeira_production` |
| Usuários | `/usuarios` | `company_members`, `profiles` |
| Auditoria | `/auditoria` | `audit_logs` |
| Inteligência preditiva | `/inteligencia` | `stock_items`, `stock_movements` (via RPC) |
| Observabilidade | `/observabilidade` | `telemetry_events` (via RPC) |
| Strype (Painel Financeiro) | `/strype` | `strype_accounts`, `strype_transactions`, `strype_ledger`, `strype_splits`, `strype_payouts`, `strype_webhooks`, `strype_event_logs` |
| Checkout Strype (público) | `/checkout/:token` | `strype_transactions` (via RPC), `strype_checkout_status` (Realtime) |
| Expedição (Logística) | `/logistica` | `shipments`, `delivery_zones` |
| Totem (público) | `/totem/:company_slug` | `totem_get_store`, `totem_create_order`, `totem_get_order` (RPC) |
| Fila do Totem | `/totem-fila` | `totem_orders`, `totem_catalog`, `totem_settings` |
| Radar de Ofertas (Sourcing) | `/sourcing` | `suppliers`, `sourcing_offers`, `totem_catalog` (view `products`) |
| Pedidos Dropshipping | `/dropshipping` | `dropship_orders`, `shipments` (via RPC) |
| Configurações (Admin) | `/configuracoes` | `companies`, `company_modules`, `storage.objects` |

### Segmentos e módulos

- A coluna `companies.segment` guarda o segmento (`alimentacao`, `salao`, `comercio`, `servicos`).
- A tabela `company_modules` guarda o estado de cada módulo por empresa (`estoque`, `requisicoes`, `checklists`, `pdv_servicos`, `lanchonete`, `caldeira`).
- `lanchonete` e `caldeira` são permitidos apenas em `alimentacao` (validado no banco pelas funções `segment_allows_module` e `update_company_settings`).
- Rótulos por segmento ficam centralizados em `src/lib/segments.ts`.

### Identidade visual e mídia

- Em **Configurações → Identidade visual**, o Admin envia o logotipo (SVG, PNG, JPG ou WebP, até 3 MB). SVGs são sanitizados; imagens bitmap são vetorizadas automaticamente para SVG (via `src/vendor/imagetracer.js`, carregado sob demanda) para não perder nitidez em nenhum tamanho.
- As cores **primária, secundária e destaque** são extraídas da paleta do logotipo (`src/lib/branding.ts`) e aplicadas como variáveis CSS globais (`--brand-primary`, `--brand-secondary`, `--brand-accent` + variantes RGB) em todo o sistema, com possibilidade de ajuste manual.
- O bucket público `company-assets` no **Supabase Storage** guarda os logos SVG e os vídeos de boas-vindas (até 50 MB). Leitura é pública (CDN) e a escrita é restrita ao Admin da empresa dona da pasta (`<company_id>/...`).
- O vídeo de boas-vindas é exibido no dashboard da empresa.

### Tempo real (Supabase Realtime)

- A migration `0005_autonomy.sql` adiciona as tabelas de negócio à publication `supabase_realtime` e define `REPLICA IDENTITY FULL` (necessário para eventos de exclusão com filtro por `company_id`).
- No cliente, `src/lib/realtime.ts` assina `postgres_changes` filtrando por `company_id=eq.<empresa>` e agrupa rajadas com debounce. Estoque, requisições, checklists, PDV, lanchonete, caldeira, dashboard, inteligência e observabilidade recarregam automaticamente em todas as sessões abertas.
- Em reconexão, o hook dispara um resync para capturar eventos perdidos. O topbar exibe um indicador discreto “Tempo real”.
- As assinaturas respeitam RLS: cada usuário só recebe eventos das empresas às quais pertence.

### Inteligência preditiva

- `get_inventory_forecast` calcula, por item ativo: consumo médio diário (saídas + quebras na janela), taxa de quebra, dias até a ruptura, ponto de reposição, quantidade sugerida (cobertura de 14 dias + estoque mínimo), tendência das últimas semanas, confiança baseada no volume de movimentações e valor estimado com custo cifrado.
- A tela **Inteligência** (`/inteligencia`) mostra os riscos, a narrativa do motor analítico local e permite gerar uma **requisição de reposição** com os itens sugeridos.
- Opcionalmente, a Edge Function `supabase/functions/ai-insights` transforma o forecast em narrativa generativa via API OpenAI-compatível. Sem a função publicada, o sistema usa o motor local automaticamente.

Para habilitar a IA generativa:

```bash
supabase functions deploy ai-insights
supabase secrets set AI_API_KEY=sk-... AI_MODEL=gpt-4o-mini
# opcional: AI_BASE_URL=https://seu-provedor-compativel/v1
```

### Segurança zero-trust e criptografia por linha

- RLS continua obrigatório em todas as tabelas (leitura por membro, escrita por perfil).
- Métricas sensíveis são cifradas com **AES-256 (pgcrypto)** por linha, com **chave exclusiva por empresa** guardada no schema `private` (sem grants para `anon`/`authenticated` e RLS sem policies). A API nunca expõe a chave.
- Colunas cifradas: `stock_items.unit_cost_enc`, `pdv_orders.total_enc`, `lanchonete_orders.total_enc`. Totais gravados em claro são cifrados por trigger e a coluna em claro fica nula.
- A leitura descriptografada acontece apenas por RPCs `security definer` que validam vínculo e perfil (`get_stock_item_costs`, `list_pdv_orders`, `list_lanchonete_orders`, `get_inventory_forecast`).
- **Configurações → Segurança e isolamento** exibe o status (RLS, policies, fingerprint da chave) e permite **rotacionar a chave** (re-cifra todos os dados da empresa).

### Performance de borda

- Build dividido em chunks (`react`, `supabase`, `imagetracer` sob demanda) com `target: es2020`.
- `public/_headers` e `vercel.json` configuram cache imutável de 1 ano para `/assets/*`, `no-cache` para `index.html` e headers de segurança. Em hosts que não leem `_headers` (ex.: Render), configure os mesmos headers no painel do host; os arquivos com hash já são servidos pelo CDN.
- Logos e vídeos no Supabase Storage são enviados com `Cache-Control` de 1 ano e servidos pela CDN.
- Índices compostos por empresa/período para dashboard, previsão, realtime e auditoria; dashboard passou a usar uma única RPC (`get_dashboard_stats`) em vez de seis consultas.
- Preconnect automático para a origem do Supabase no carregamento da aplicação.

### Observabilidade nativa

- `src/lib/telemetry.ts` coleta erros globais, rejeições de promise, tempos de navegação, carregamento inicial, RPCs/consultas e batimentos de saúde a cada 60 s — em lote, silenciosamente e sem alterar a UI.
- Os eventos vão para `telemetry_events` (RLS: insert por membro, leitura apenas admin/gestor/auditor).
- A tela **Observabilidade** (`/observabilidade`) mostra status de saúde, erros, latência p95, sessões ativas, operações mais lentas, rotas mais usadas e erros recentes, com atualização por Realtime e polling de 30 s. Admins podem limpar eventos com mais de 30 dias.
- Um `ErrorBoundary` registra falhas de renderização e oferece recarga segura.

Detalhes da migração do legado em [`docs/MIGRACAO.md`](docs/MIGRACAO.md).

## Scripts

```bash
npm run dev        # desenvolvimento
npm run build      # typecheck + build de produção
npm run preview    # preview do build
npm run typecheck  # apenas checagem de tipos
```

## Deploy (Vercel ou Render)

O app usa `HashRouter` (rotas `/#/...`), então funciona em hosts estáticos sem rewrite. Os arquivos `vercel.json` e `render.yaml` seguem no repositório como fallback.

**Variáveis de ambiente no host:**

```env
VITE_SUPABASE_URL=https://mmjkbjiqzqrwavvmdbjk.supabase.co
VITE_SUPABASE_ANON_KEY=sb_publishable_...   # publishable/anon key (é pública)
```

- **Vercel:** importe o repositório `3301-ia/gestao-multi-tenant` (framework Vite, build `npm run build`, output `dist`). O `vercel.json` cuida do rewrite.
- **Render:** crie um *Static Site* (ou use o Blueprint `render.yaml`) com build `npm install && npm run build`, publish `dist` e rewrite `/* -> /index.html`.

**Depois do deploy:** em Supabase → **Authentication → URL Configuration**, defina **Site URL** com a URL publicada e adicione-a em **Redirect URLs**. Sem isso, links de confirmação de e-mail redirecionam para o lugar errado.

## Próximos passos

- [ ] Fluxo de convite por e-mail (hoje o admin adiciona pelo e-mail já cadastrado).
- [ ] Upload de anexos (fichas técnicas, fotos) no Supabase Storage com policies por empresa.
- [ ] Relatórios e exportações.
- [ ] Testes automatizados de RLS (pgTAP ou Vitest + Supabase local).
- [ ] Publicar a Edge Function `ai-insights` e configurar `AI_API_KEY` para narrativa generativa.
- [ ] Configurar headers de cache no painel do Render (ou usar Vercel/Netlify/Cloudflare Pages, que leem `public/_headers`).


## Strype — motor de pagamentos e liquidação

Motor proprietário de pagamentos integrado ao módulo de Logística, 100% multi-tenant (`company_id` + RLS). O detalhamento técnico está em [`docs/STRYPE.md`](docs/STRYPE.md).

### Núcleo financeiro (`0006_strype_payments.sql`)

| Tabela | Papel |
|---|---|
| `strype_accounts` | Conta financeira interna de cada empresa (`available_balance`, `pending_balance`, `platform_fee_percent`, `settlement_days`, `pix_key`, `provider`). Criada automaticamente por trigger ao cadastrar a empresa. |
| `strype_ledger` | Livro-razão **imutável** de dupla entrada (`credit`/`debit`). Triggers bloqueiam `UPDATE`, `DELETE` e `TRUNCATE`; toda mudança de saldo gera lançamento auditável com `balance_after`. |
| `strype_transactions` | Ciclo completo `created → processing → approved \| failed \| refunded`, métodos `pix`, `card` (tokenizado) e `payment_link`, com `idempotency_key` única por empresa. |
| `strype_splits` | Split automático: valor bruto, taxa da plataforma (`platform_amount`) e valor líquido da empresa (`company_amount`). |
| `strype_payouts` | Fila de solicitação de saque/repasse com reserva de saldo no ledger e idempotência. |
| `strype_webhooks` / `strype_event_logs` | Motor de eventos internos (`strype.payment.approved`, `strype.payout.completed`, `logistics.order.dispatched`, …) com registro de tentativas. |
| `strype_checkout_status` | Espelho público e mínimo do status da cobrança para o Realtime do checkout (sem dados sensíveis). |
| `delivery_zones` / `shipments` | Logística integrada: taxa por faixa de CEP e expedições criadas automaticamente na aprovação. |

### Edge Functions (Orchestrator + Adapters)

```bash
supabase functions deploy strype-create-charge --no-verify-jwt
supabase functions deploy strype-confirm-charge --no-verify-jwt
supabase functions deploy strype-refund --no-verify-jwt
supabase functions deploy strype-request-payout --no-verify-jwt
# opcional: STRYPE_PROVIDER=sandbox (padrão)
```

- `strype-create-charge`: cria cobrança Pix/Cartão/Link (ou prepara o link no checkout público) com idempotência.
- `strype-confirm-charge`: aprova/recusa via adapter e aplica split + ledger + expedição + eventos.
- `strype-refund`: estorna cobrança aprovada (ledger reverso, split `reversed`, expedição cancelada).
- `strype-request-payout`: reserva o saldo no ledger e executa o repasse no adapter.

**Arquitetura de Adapters** (`supabase/functions/_shared/strype/adapters.ts`): o `StrypeOrchestrator` só conversa com a interface `StrypeAdapter`. O `StrypeSandboxAdapter` é o padrão e simula aprovações/recusas instantâneas (Pix, Cartão e repasses). Para plugar um liquidante real, implemente `StrypeAdapter`, registre em `ADAPTERS` e ajuste `strype_accounts.provider` — o núcleo, as RPCs e o frontend não mudam. Sem as Edge Functions publicadas, o frontend usa um fallback RPC com o mesmo comportamento sandbox.

### Checkout white-label e Painel Financeiro

- **Checkout** (`/checkout/:token`, público): herda logo, cores dinâmicas e brilho da empresa vendedora; oferece QR Code Pix (com copia e cola gerado localmente e payload BR Code com CRC16), cartão tokenizado no cliente e confirmação em tempo real via Supabase Realtime (`strype_checkout_status`) com polling de segurança.
- **Painel Financeiro** (`/strype`): saldo disponível e a receber, resumo de taxas, cobranças com ações de aprovar/recusar/estornar, extrato do livro-razão, fila de repasses, eventos com tentativas, webhooks e configuração da conta (taxa, prazo D+N, chave Pix).

### Gatilho automático para Logística

Quando uma transação muda para `approved`, um trigger cria a expedição em `shipments` com status **Pago**, resolve a zona de entrega pelo CEP (`delivery_zones`) e aplica a taxa correspondente. A tela **Expedição** (`/logistica`) avança o fluxo **Pago → Em Separação → Em Rota → Entregue**, dispara `logistics.order.dispatched` ao despachar e `logistics.order.delivered` na entrega. Estornos cancelam automaticamente a expedição vinculada.


## Totem de autoatendimento

Quiosque público full-screen (`#/totem/:company_slug`) com identidade visual dinâmica da empresa, catálogo multi-segmento com adicionais/observações, carrinho lateral e pagamento Strype (Pix QR + cartão sandbox). Ao aprovar, exibe a senha de retirada e reinicia sozinho. O detalhamento técnico está em [`docs/TOTEM.md`](docs/TOTEM.md).

O cruzamento é 100% automático via trigger `totem_on_strype_approved` (0007): um pedido pago na Strype gera ledger/split/saldo (0006), baixa insumos do estoque com auditoria e alerta de mínimo, envia a ordem para a fila operacional do segmento (Cozinha/Lanchonete/Caldeira, Agenda/Serviços ou Expedição) como **Pago → Em Preparo**, e atualiza todos os KPIs do dashboard em tempo real via Realtime. O operador marca **Pronto** na **Fila do Totem** (`#/totem-fila`), o que libera a retirada ou o entregador na Logística. Estornos cancelam a ordem e devolvem o estoque.


## Busca de Ofertas e Dropshipping

Módulo de sourcing integrado à Strype, ao Totem/Catálogo e à Logística, 100% multi-tenant (`company_id` + RLS). Detalhes técnicos em [`docs/SOURCING.md`](docs/SOURCING.md).

- **`0008_sourcing_dropshipping.sql`**: tabelas `suppliers` e `sourcing_offers` (origem, SKU/ID externo, custo, frete, reputação, link, última varredura); expansão do catálogo (`totem_catalog`, exposto também pela view `products`) com `fulfillment_type`, `supplier_id`, `supplier_external_id`, `cost_price`, `markup_percent`, `auto_sync_price`; tabela `dropship_orders` (transação Strype, expedição, fornecedor, custo travado, dados de entrega, status e rastreio); bucket `supplier_payable` no ledger e coluna `supplier_payable_balance` na conta Strype.
- **Edge Functions**: `sourcing-search` (MercadoLivreAdapter com credenciais via Secret `MERCADOLIVRE_ACCESS_TOKEN` e fallback automático para `SandboxSourcingAdapter`) e `sourcing-sync-prices` (revalida custo/disponibilidade; repreça itens com `auto_sync_price` ou alerta/pausa quando a margem comprime).
- **Split triplo automático**: ao aprovar uma transação com itens `dropshipping`, o gatilho `dropship_transactions_status` reserva o custo do fornecedor (`supplier_payable`), credita o lucro líquido à empresa (`company_pending`, liberado em D+N para `available`) e mantém a taxa da plataforma — sem dar baixa no estoque físico local. Cria `dropship_orders` e garante a expedição em `shipments` com a taxa da zona do CEP.
- **Frontend**: **Radar de Ofertas** (`#/sourcing`) com busca, filtros (frete grátis, preço máximo, ordenação por margem/preço/reputação/custo), simulador de lucro em tempo real e botão **Importar para o Catálogo (1-Clique)** (publica no Totem e no Checkout Strype); **Pedidos Dropshipping** (`#/dropshipping`) com fila operacional, margem consolidada, rastreio e pagamento do fornecedor; a **Expedição** (`#/logistica`) exibe os pedidos dropshipping com acesso rápido à oferta e campo de rastreio.

```bash
supabase functions deploy sourcing-search --no-verify-jwt
supabase functions deploy sourcing-sync-prices --no-verify-jwt
# opcional: supabase secrets set MERCADOLIVRE_ACCESS_TOKEN=... SOURCING_PROVIDER=mercadolivre
```
