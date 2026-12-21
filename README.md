# Gestão Multi-Tenant — Homerito / Caldeira Gourmet

Base nova do sistema de gestão, com **Vite + React + TypeScript + Supabase**, autenticação real, isolamento de dados por empresa via **Row Level Security (RLS)** e controle de acesso efetivo por perfil (**Admin, Gestor, Operador e Auditor**).

Os módulos legados (**Estoque, Requisição, Checklist, Lanchonete e Painel Caldeira**) foram reescritos dentro desta arquitetura modular, sem dependência de `legacy/`, de banco em arquivo local (`database.json`) ou de seleção manual de operador.

## Stack

- **Vite** + **React 18** + **TypeScript**
- **Supabase** (Auth + Postgres + RLS) via `@supabase/supabase-js`
- **React Router** para rotas protegidas por permissão

## Estrutura

```
.
├── supabase/
│   ├── migrations/
│   │   ├── 0001_schema.sql   # tabelas, enums, triggers, auditoria
│   │   └── 0002_rls.sql      # RLS por empresa/perfil + RPCs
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
2. No primeiro login, você cai em **/onboarding** → crie a empresa. Você vira **Admin** automaticamente (RPC `create_company`).
3. Em **Usuários**, adicione os demais membros pelo e-mail e defina o perfil.
4. (Opcional) Para usar os dados de demonstração do `seed.sql`, rode no SQL Editor:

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
| `create_company(name, slug)` | Cria empresa e vincula o usuário autenticado como `admin`. |
| `add_company_member(company_id, email, role)` | Admin adiciona um usuário já cadastrado pelo e-mail. |
| `register_stock_movement(item_id, type, quantity, reason)` | Movimenta estoque de forma atômica (`entrada`, `saida`, `quebra`, `ajuste`). |

## Módulos

| Módulo | Rota | Tabelas |
|---|---|---|
| Estoque | `/estoque` | `stock_items`, `stock_movements` |
| Requisições | `/requisicoes` | `requisitions`, `requisition_items` |
| Checklists | `/checklists` | `checklist_templates`, `checklist_runs`, `checklist_run_items` |
| Lanchonete | `/lanchonete` | `lanchonete_products`, `lanchonete_orders`, `lanchonete_order_items` |
| Painel Caldeira | `/caldeira` | `caldeira_production` |
| Usuários | `/usuarios` | `company_members`, `profiles` |
| Auditoria | `/auditoria` | `audit_logs` |

Detalhes da migração do legado em [`docs/MIGRACAO.md`](docs/MIGRACAO.md).

## Scripts

```bash
npm run dev        # desenvolvimento
npm run build      # typecheck + build de produção
npm run preview    # preview do build
npm run typecheck  # apenas checagem de tipos
```

## Deploy (Vercel ou Render)

O app usa `BrowserRouter`, então o host precisa de rewrite `/* -> /index.html` (já configurado em `vercel.json` e `render.yaml`).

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
