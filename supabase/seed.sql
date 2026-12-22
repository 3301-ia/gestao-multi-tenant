-- ============================================================================
-- seed.sql (opcional) — dados de demonstração da empresa "Caldeira Gourmet"
-- Execute no SQL Editor do Supabase DEPOIS das migrations.
--
-- Para enxergar os dados (RLS), vincule seu usuário como admin da empresa demo:
--   insert into public.company_members (company_id, user_id, role)
--   select '11111111-1111-1111-1111-111111111111', id, 'admin'
--   from auth.users where email = 'seu@email.com'
--   on conflict (company_id, user_id) do update set role = 'admin';
-- ============================================================================

insert into public.companies (id, name, slug, segment)
values ('11111111-1111-1111-1111-111111111111', 'Caldeira Gourmet (Demo)', 'caldeira-demo', 'alimentacao')
on conflict (slug) do nothing;

insert into public.company_modules (company_id, module_key, enabled)
values
  ('11111111-1111-1111-1111-111111111111', 'estoque', true),
  ('11111111-1111-1111-1111-111111111111', 'requisicoes', true),
  ('11111111-1111-1111-1111-111111111111', 'checklists', true),
  ('11111111-1111-1111-1111-111111111111', 'lanchonete', true),
  ('11111111-1111-1111-1111-111111111111', 'caldeira', true)
on conflict (company_id, module_key) do update set enabled = true;

insert into public.stock_items (company_id, name, unit, category, min_stock, current_stock)
values
  ('11111111-1111-1111-1111-111111111111', 'Filé mignon', 'KG', 'Carnes', 10, 24.5),
  ('11111111-1111-1111-1111-111111111111', 'Arroz arbóreo', 'KG', 'Secos', 5, 12),
  ('11111111-1111-1111-1111-111111111111', 'Queijo parmesão', 'KG', 'Laticínios', 3, 2.1),
  ('11111111-1111-1111-1111-111111111111', 'Pão brioche', 'UN', 'Panificação', 20, 60),
  ('11111111-1111-1111-1111-111111111111', 'Batata rústica', 'KG', 'Congelados', 8, 15)
on conflict (company_id, name) do nothing;

insert into public.checklist_templates (company_id, name, module, items)
values (
  '11111111-1111-1111-1111-111111111111',
  'Abertura de cozinha',
  'cozinha',
  '[{"label":"Conferir temperatura das câmaras frias"},{"label":"Ligar equipamentos e conferir gás"},{"label":"Higienizar bancadas"},{"label":"Conferir estoque de mise en place"}]'::jsonb
)
on conflict do nothing;

insert into public.lanchonete_products (company_id, name, category, price)
values
  ('11111111-1111-1111-1111-111111111111', 'X-Burger artesanal', 'Lanches', 32.90),
  ('11111111-1111-1111-1111-111111111111', 'Batata frita', 'Porções', 18.50),
  ('11111111-1111-1111-1111-111111111111', 'Refrigerante lata', 'Bebidas', 7.00),
  ('11111111-1111-1111-1111-111111111111', 'Milkshake', 'Bebidas', 21.00)
on conflict do nothing;

insert into public.caldeira_production (company_id, dish, quantity, station, status, priority)
values
  ('11111111-1111-1111-1111-111111111111', 'Risoto de filé mignon', 4, 'Caldeira', 'pendente', 1),
  ('11111111-1111-1111-1111-111111111111', 'Pão brioche na chapa', 8, 'Parrilla', 'em_producao', 0)
on conflict do nothing;

-- Zona de entrega de demonstração (taxa por faixa de CEP) para o módulo de Logística
insert into public.delivery_zones (company_id, name, cep_start, cep_end, fee, delivery_days)
select '11111111-1111-1111-1111-111111111111', 'Centro (demo)', '01000000', '01999999', 12.50, 1
where not exists (
  select 1 from public.delivery_zones
  where company_id = '11111111-1111-1111-1111-111111111111' and name = 'Centro (demo)'
);

-- Catálogo de demonstração do Totem de autoatendimento.
-- Alguns itens vinculados a insumos do estoque (baixa automática na aprovação).
insert into public.totem_catalog (company_id, name, category, description, price, source_type, stock_item_ids, addons, sort_order)
select '11111111-1111-1111-1111-111111111111', 'X-Burger artesanal', 'Lanches', 'Pão brioche, filé mignon e queijo', 32.90, 'lanchonete',
  array[(select id from public.stock_items where company_id='11111111-1111-1111-1111-111111111111' and name='Filé mignon' limit 1)]::uuid[],
  '[{"name":"Queijo extra","price":3.0},{"name":"Bacon","price":4.5}]'::jsonb, 1
where not exists (select 1 from public.totem_catalog where company_id='11111111-1111-1111-1111-111111111111' and name='X-Burger artesanal');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '11111111-1111-1111-1111-111111111111', 'Batata frita', 'Porções', 'Porção grande com molho', 18.50, 'lanchonete', 2
where not exists (select 1 from public.totem_catalog where company_id='11111111-1111-1111-1111-111111111111' and name='Batata frita');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '11111111-1111-1111-1111-111111111111', 'Refrigerante lata', 'Bebidas', 'Gelado 350ml', 7.00, 'lanchonete', 3
where not exists (select 1 from public.totem_catalog where company_id='11111111-1111-1111-1111-111111111111' and name='Refrigerante lata');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '11111111-1111-1111-1111-111111111111', 'Milkshake', 'Bebidas', 'Chocolate ou baunilha', 21.00, 'lanchonete', 4
where not exists (select 1 from public.totem_catalog where company_id='11111111-1111-1111-1111-111111111111' and name='Milkshake');
