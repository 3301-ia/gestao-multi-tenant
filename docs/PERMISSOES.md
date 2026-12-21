# Controle de acesso

## Perfis

| Perfil | Papel |
|---|---|
| **Admin** | Dono da empresa no sistema. Gerencia empresa, usuários e todos os módulos. |
| **Gestor** | Operação completa: cadastros, aprovações, estoque, checklists, lanchonete e Painel Caldeira. Não gerencia usuários nem dados da empresa. |
| **Operador** | Rotina do dia a dia: movimenta estoque, abre requisições, executa checklists, registra pedidos e opera a produção. |
| **Auditor** | Somente leitura em todos os módulos + acesso ao log de auditoria. |

## Matriz de permissões

| Permissão | Admin | Gestor | Operador | Auditor |
|---|:-:|:-:|:-:|:-:|
| `company.manage` | ✅ | — | — | — |
| `users.manage` | ✅ | — | — | — |
| `stock.read` | ✅ | ✅ | ✅ | ✅ |
| `stock.write` | ✅ | ✅ | — | — |
| `stock.move` | ✅ | ✅ | ✅ | — |
| `requisition.read` | ✅ | ✅ | ✅ | ✅ |
| `requisition.create` | ✅ | ✅ | ✅ | — |
| `requisition.approve` | ✅ | ✅ | — | — |
| `checklist.read` | ✅ | ✅ | ✅ | ✅ |
| `checklist.manage` | ✅ | ✅ | — | — |
| `checklist.execute` | ✅ | ✅ | ✅ | — |
| `lanchonete.read` | ✅ | ✅ | ✅ | ✅ |
| `lanchonete.sell` | ✅ | ✅ | ✅ | — |
| `lanchonete.manage` | ✅ | ✅ | — | — |
| `caldeira.read` | ✅ | ✅ | ✅ | ✅ |
| `caldeira.operate` | ✅ | ✅ | ✅ | — |
| `caldeira.manage` | ✅ | ✅ | — | — |
| `audit.read` | ✅ | ✅ | — | ✅ |

## Onde as regras são aplicadas

1. **Frontend** — `src/lib/rbac.ts` define `ROLE_PERMISSIONS` e `can(role, permission)`.
   - `src/components/ProtectedRoute.tsx` bloqueia rotas via `<RequirePermission>`.
   - Botões e formulários usam `can(role, ...)` para aparecer/ocultar.
2. **Banco (RLS)** — `supabase/migrations/0002_rls.sql`.
   - Toda policy de leitura exige `is_company_member(company_id)`.
   - Toda policy de escrita exige `has_company_role(company_id, array[...])`.
   - O perfil vem de `company_members.role`, não do navegador.

## Regras especiais

- **Operador** só edita requisições que ele mesmo criou e enquanto estão em `rascunho` ou `pendente`.
- **Auditor** não tem nenhuma policy de escrita — mesmo chamando a API diretamente, o banco rejeita.
- **Admin** é o único que pode inserir/alterar/remover membros em `company_members` (e a RPC `add_company_member` também valida isso).
- O usuário não pode alterar o próprio perfil na tela de Usuários (select desabilitado), evitando auto-promoção acidental.
