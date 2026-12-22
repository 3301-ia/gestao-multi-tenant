# Gestão Multi-Tenant — Multi-Segmento

Base nova do sistema de gestão, com **Vite + React + TypeScript + Supabase**, autenticação real, isolamento de dados por empresa via **Row Level Security (RLS)** e controle de acesso efetivo por perfil (**Admin, Gestor, Operador e Auditor**).

O sistema é **multi-segmento por empresa**: cada empresa escolhe seu segmento no onboarding (Alimentação/Restaurante, Salão/Estética, Comércio/Varejo ou Serviços/Geral) e quais módulos ficam ativos. A nomenclatura das telas se adapta ao segmento (ex.: "Insumos" na alimentação, "Produtos e materiais" no salão), e os módulos exclusivos de alimentação (**Lanchonete** e **Painel Caldeira**) só ficam disponíveis para empresas desse segmento.

Módulos disponíveis: **Estoque**, **Requisições**, **Checklists**, **PDV / Serviços** (comandas, atendimentos ou vendas), **Lanchonete** (alimentação), **Painel Caldeira** (alimentação), além de **Usuários**, **Auditoria** e **Configurações**.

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
│   │   └── 0004_branding_storage.sql  # identidade visual + bucket de mídia no Storage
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

- [ ] Conectar as operações reais de cada módulo (hoje o esqueleto já lê/escreve no Supabase).
- [ ] Fluxo de convite por e-mail (hoje o admin adiciona pelo e-mail já cadastrado).
- [ ] Upload de anexos (fichas técnicas, fotos) no Supabase Storage com policies por empresa.
- [ ] Relatórios e exportações.
- [ ] Testes automatizados de RLS (pgTAP ou Vitest + Supabase local).
