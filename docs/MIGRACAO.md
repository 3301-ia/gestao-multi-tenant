# Migração dos módulos legados

A base antiga (repositório `Romerito-Gest-o` e afins) concentrava tudo em um único HTML/JS com `database.json` servido por um `server.js` local, login por lista fixa de operador e dados compartilhados sem noção de empresa. Esta base substitui isso por módulos independentes sobre Postgres/Supabase.

## Mapa de migração

| Legado | Novo módulo | Rota | Tabelas |
|---|---|---|---|
| Estoque (itens, entradas, saídas, quebras) | `src/modules/estoque` | `/estoque` | `stock_items`, `stock_movements` |
| Requisição (pedidos internos + aprovação) | `src/modules/requisicao` | `/requisicoes` | `requisitions`, `requisition_items` |
| Checklist (modelos e execuções) | `src/modules/checklist` | `/checklists` | `checklist_templates`, `checklist_runs`, `checklist_run_items` |
| Lanchonete (cardápio e pedidos) | `src/modules/lanchonete` | `/lanchonete` | `lanchonete_products`, `lanchonete_orders`, `lanchonete_order_items` |
| Painel Caldeira (produção) | `src/modules/caldeira` | `/caldeira` | `caldeira_production` |
| Login por lista de operador | `AuthContext` + Supabase Auth | `/login` | `auth.users`, `profiles`, `company_members` |
| Empresa identificada pelo browser | vínculo no banco | — | `company_members` + RLS |
| `database.json` / `server.js` | Supabase Postgres | — | migrations em `supabase/migrations` |

## O que foi eliminado

- **Seleção de operador por lista**: substituída por e-mail + senha via Supabase Auth.
- **Identificação de empresa pelo browser**: a empresa ativa é derivada dos vínculos do usuário (`company_members`) e pode ser trocada apenas entre empresas às quais ele pertence.
- **`legacy/` e `database.json`**: nenhuma dependência; persistência direta no Postgres relacional.
- **Servidor próprio com banco em arquivo**: a aplicação fala direto com o Supabase usando `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`, protegida por RLS.

## Observações

- O `seed.sql` traz uma empresa de demonstração (`caldeira-demo`) com dados de exemplo para validar o isolamento.
- Ajustes de nomes de campos podem ser necessários ao importar dados reais do legado; o schema novo usa `snake_case` e chaves UUID.
- O código legado continua disponível no histórico dos repositórios antigos, mas não é mais referenciado por esta aplicação.
