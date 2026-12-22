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

-- ============================================================================
-- Perfis de marca fictícios (demonstração da imersão white-label)
-- 1) Fast-food vermelho/amarelo  2) Farmácia azul/vermelho  3) Boutique sóbria
-- Logotipos vetoriais em public/brands/*.svg; paletas de alto contraste.
-- ============================================================================

-- 1) Burger House (alimentação — fast-food vermelho/amarelo)
insert into public.companies (id, name, slug, segment, logo_url, primary_color, secondary_color, accent_color)
values (
  '22222222-2222-4222-8222-222222222222',
  'Burger House (Demo)',
  'burger-house-demo',
  'alimentacao',
  '/brands/burger-house.svg',
  '#d62828',
  '#1b1b1b',
  '#ffb703'
)
on conflict (slug) do update
  set logo_url = excluded.logo_url,
      primary_color = excluded.primary_color,
      secondary_color = excluded.secondary_color,
      accent_color = excluded.accent_color;

insert into public.company_modules (company_id, module_key, enabled)
values
  ('22222222-2222-4222-8222-222222222222', 'estoque', true),
  ('22222222-2222-4222-8222-222222222222', 'requisicoes', true),
  ('22222222-2222-4222-8222-222222222222', 'checklists', true),
  ('22222222-2222-4222-8222-222222222222', 'lanchonete', true),
  ('22222222-2222-4222-8222-222222222222', 'caldeira', true)
on conflict (company_id, module_key) do update set enabled = true;

insert into public.totem_settings (company_id, enabled, auto_reset_seconds, welcome_title, welcome_subtitle)
values (
  '22222222-2222-4222-8222-222222222222',
  true,
  12,
  'Burger House',
  'Monte seu combo e retire no balcão em minutos.'
)
on conflict (company_id) do update
  set welcome_title = excluded.welcome_title,
      welcome_subtitle = excluded.welcome_subtitle;

insert into public.totem_catalog (company_id, name, category, description, price, source_type, addons, sort_order)
select '22222222-2222-4222-8222-222222222222', 'Combo Brasa', 'Combos', 'Burger artesanal, batata rústica e refrigerante', 39.90, 'manual',
  '[{"name":"Cheddar extra","price":4.0},{"name":"Bacon crocante","price":5.5}]'::jsonb, 1
where not exists (select 1 from public.totem_catalog where company_id = '22222222-2222-4222-8222-222222222222' and name = 'Combo Brasa');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '22222222-2222-4222-8222-222222222222', 'Batata rústica', 'Porções', 'Porção individual com páprica', 16.90, 'manual', 2
where not exists (select 1 from public.totem_catalog where company_id = '22222222-2222-4222-8222-222222222222' and name = 'Batata rústica');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '22222222-2222-4222-8222-222222222222', 'Milkshake de doce de leite', 'Bebidas', 'Copo 400ml', 19.90, 'manual', 3
where not exists (select 1 from public.totem_catalog where company_id = '22222222-2222-4222-8222-222222222222' and name = 'Milkshake de doce de leite');

-- 2) Farmácia Vida (comércio — azul/vermelho)
insert into public.companies (id, name, slug, segment, logo_url, primary_color, secondary_color, accent_color)
values (
  '33333333-3333-4333-8333-333333333333',
  'Farmácia Vida (Demo)',
  'farmacia-vida-demo',
  'comercio',
  '/brands/farmacia-vida.svg',
  '#0057b8',
  '#e63946',
  '#ffc300'
)
on conflict (slug) do update
  set logo_url = excluded.logo_url,
      primary_color = excluded.primary_color,
      secondary_color = excluded.secondary_color,
      accent_color = excluded.accent_color;

insert into public.company_modules (company_id, module_key, enabled)
values
  ('33333333-3333-4333-8333-333333333333', 'estoque', true),
  ('33333333-3333-4333-8333-333333333333', 'requisicoes', true),
  ('33333333-3333-4333-8333-333333333333', 'checklists', true),
  ('33333333-3333-4333-8333-333333333333', 'pdv_servicos', true)
on conflict (company_id, module_key) do update set enabled = true;

insert into public.totem_settings (company_id, enabled, auto_reset_seconds, welcome_title, welcome_subtitle)
values (
  '33333333-3333-4333-8333-333333333333',
  true,
  15,
  'Farmácia Vida',
  'Retire seus itens de saúde e higiene sem fila.'
)
on conflict (company_id) do update
  set welcome_title = excluded.welcome_title,
      welcome_subtitle = excluded.welcome_subtitle;

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '33333333-3333-4333-8333-333333333333', 'Kit primeiros socorros', 'Saúde', 'Curativos, antisséptico e gaze estéril', 34.90, 'manual', 1
where not exists (select 1 from public.totem_catalog where company_id = '33333333-3333-4333-8333-333333333333' and name = 'Kit primeiros socorros');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '33333333-3333-4333-8333-333333333333', 'Protetor solar FPS 50', 'Dermocosméticos', 'Toque seco 120ml', 59.90, 'manual', 2
where not exists (select 1 from public.totem_catalog where company_id = '33333333-3333-4333-8333-333333333333' and name = 'Protetor solar FPS 50');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '33333333-3333-4333-8333-333333333333', 'Vitaminas C 1g', 'Suplementos', 'Frasco com 30 comprimidos', 42.50, 'manual', 3
where not exists (select 1 from public.totem_catalog where company_id = '33333333-3333-4333-8333-333333333333' and name = 'Vitaminas C 1g');

-- 3) Atelier Boutique (comércio — paleta sóbria preto/dourado)
insert into public.companies (id, name, slug, segment, logo_url, primary_color, secondary_color, accent_color)
values (
  '44444444-4444-4444-8444-444444444444',
  'Atelier Boutique (Demo)',
  'boutique-atelier-demo',
  'comercio',
  '/brands/boutique-atelier.svg',
  '#2f2a26',
  '#1f1b18',
  '#c9a227'
)
on conflict (slug) do update
  set logo_url = excluded.logo_url,
      primary_color = excluded.primary_color,
      secondary_color = excluded.secondary_color,
      accent_color = excluded.accent_color;

insert into public.company_modules (company_id, module_key, enabled)
values
  ('44444444-4444-4444-8444-444444444444', 'estoque', true),
  ('44444444-4444-4444-8444-444444444444', 'requisicoes', true),
  ('44444444-4444-4444-8444-444444444444', 'checklists', true),
  ('44444444-4444-4444-8444-444444444444', 'pdv_servicos', true)
on conflict (company_id, module_key) do update set enabled = true;

insert into public.totem_settings (company_id, enabled, auto_reset_seconds, welcome_title, welcome_subtitle)
values (
  '44444444-4444-4444-8444-444444444444',
  true,
  18,
  'Atelier Boutique',
  'Seleção autoral de peças, atendimento sob medida.'
)
on conflict (company_id) do update
  set welcome_title = excluded.welcome_title,
      welcome_subtitle = excluded.welcome_subtitle;

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '44444444-4444-4444-8444-444444444444', 'Blazer alfaiataria', 'Alfaiataria', 'Linho misto, corte reto', 329.00, 'manual', 1
where not exists (select 1 from public.totem_catalog where company_id = '44444444-4444-4444-8444-444444444444' and name = 'Blazer alfaiataria');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '44444444-4444-4444-8444-444444444444', 'Camisa de seda', 'Camisaria', 'Acabamento artesanal', 189.00, 'manual', 2
where not exists (select 1 from public.totem_catalog where company_id = '44444444-4444-4444-8444-444444444444' and name = 'Camisa de seda');

insert into public.totem_catalog (company_id, name, category, description, price, source_type, sort_order)
select '44444444-4444-4444-8444-444444444444', 'Bolsa couro nobuck', 'Acessórios', 'Produção limitada', 249.00, 'manual', 3
where not exists (select 1 from public.totem_catalog where company_id = '44444444-4444-4444-8444-444444444444' and name = 'Bolsa couro nobuck');
