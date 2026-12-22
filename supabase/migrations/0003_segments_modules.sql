-- ============================================================================
-- 0003_segments_modules.sql
-- Multi-segmento: segmento da empresa + módulos ativos por empresa + PDV/Serviços
-- Rode DEPOIS de 0002_rls.sql.
-- Idempotente: pode ser executado mais de uma vez com segurança.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Segmento da empresa
-- ---------------------------------------------------------------------------
alter table public.companies
  add column if not exists segment text not null default 'alimentacao';

alter table public.companies
  drop constraint if exists companies_segment_check;

alter table public.companies
  add constraint companies_segment_check
  check (segment in ('alimentacao', 'salao', 'comercio', 'servicos'));

-- ---------------------------------------------------------------------------
-- Catálogo de módulos
-- Chaves: estoque | requisicoes | checklists | pdv_servicos | lanchonete | caldeira
-- Módulos de alimentos (lanchonete, caldeira) só são permitidos em 'alimentacao'.
-- ---------------------------------------------------------------------------
create table if not exists public.company_modules (
  company_id uuid not null references public.companies (id) on delete cascade,
  module_key text not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (company_id, module_key),
  constraint company_modules_key_check
    check (module_key in ('estoque', 'requisicoes', 'checklists', 'pdv_servicos', 'lanchonete', 'caldeira'))
);

create index if not exists company_modules_company_idx on public.company_modules (company_id);

create or replace function public.segment_allows_module(p_segment text, p_module text)
returns boolean
language sql
immutable
as $$
  select case
    when p_module in ('estoque', 'requisicoes', 'checklists', 'pdv_servicos') then true
    when p_module in ('lanchonete', 'caldeira') then p_segment = 'alimentacao'
    else false
  end;
$$;

create or replace function public.default_modules_for_segment(p_segment text)
returns text[]
language sql
immutable
as $$
  select case p_segment
    when 'alimentacao' then array['estoque', 'requisicoes', 'checklists', 'lanchonete', 'caldeira']
    when 'salao' then array['estoque', 'requisicoes', 'checklists', 'pdv_servicos']
    when 'comercio' then array['estoque', 'requisicoes', 'checklists', 'pdv_servicos']
    when 'servicos' then array['estoque', 'requisicoes', 'checklists', 'pdv_servicos']
    else array['estoque', 'requisicoes', 'checklists']
  end;
$$;

-- Backfill: empresas existentes recebem os módulos padrão do seu segmento
insert into public.company_modules (company_id, module_key, enabled)
select c.id, m.module_key, true
from public.companies c
cross join lateral unnest(public.default_modules_for_segment(c.segment)) as m(module_key)
on conflict (company_id, module_key) do nothing;

-- RLS: membros leem; escrita apenas via RPC (security definer)
alter table public.company_modules enable row level security;

drop policy if exists "company_modules_select_members" on public.company_modules;
create policy "company_modules_select_members"
  on public.company_modules for select to authenticated
  using (public.is_company_member(company_id));

-- ---------------------------------------------------------------------------
-- Módulo PDV / SERVIÇOS (comandas, atendimentos, vendas de balcão)
-- ---------------------------------------------------------------------------
create table if not exists public.pdv_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  category text,
  price numeric(12, 2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pdv_items_company_idx on public.pdv_items (company_id);

create table if not exists public.pdv_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  code text not null,
  status public.order_status not null default 'aberto',
  customer_name text,
  professional text,
  notes text,
  total numeric(12, 2) not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, code)
);
create index if not exists pdv_orders_company_idx on public.pdv_orders (company_id);

create table if not exists public.pdv_order_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  order_id uuid not null references public.pdv_orders (id) on delete cascade,
  item_id uuid references public.pdv_items (id) on delete set null,
  item_name text not null,
  quantity numeric(12, 2) not null default 1,
  unit_price numeric(12, 2) not null default 0,
  notes text
);
create index if not exists pdv_order_items_order_idx on public.pdv_order_items (order_id);

drop trigger if exists pdv_items_updated_at on public.pdv_items;
create trigger pdv_items_updated_at before update on public.pdv_items
  for each row execute function public.set_updated_at();

drop trigger if exists pdv_orders_updated_at on public.pdv_orders;
create trigger pdv_orders_updated_at before update on public.pdv_orders
  for each row execute function public.set_updated_at();

drop trigger if exists audit_pdv_orders on public.pdv_orders;
create trigger audit_pdv_orders after insert or update or delete on public.pdv_orders
  for each row execute function public.audit_row_change();

drop trigger if exists audit_company_modules on public.company_modules;
create trigger audit_company_modules after insert or update or delete on public.company_modules
  for each row execute function public.audit_row_change();

-- RLS das novas tabelas
alter table public.pdv_items enable row level security;

drop policy if exists "pdv_items_select_members" on public.pdv_items;
create policy "pdv_items_select_members"
  on public.pdv_items for select to authenticated
  using (public.is_company_member(company_id));

drop policy if exists "pdv_items_write_admin_gestor" on public.pdv_items;
create policy "pdv_items_write_admin_gestor"
  on public.pdv_items for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.pdv_orders enable row level security;

drop policy if exists "pdv_orders_select_members" on public.pdv_orders;
create policy "pdv_orders_select_members"
  on public.pdv_orders for select to authenticated
  using (public.is_company_member(company_id));

drop policy if exists "pdv_orders_insert_operacional" on public.pdv_orders;
create policy "pdv_orders_insert_operacional"
  on public.pdv_orders for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

drop policy if exists "pdv_orders_update_operacional" on public.pdv_orders;
create policy "pdv_orders_update_operacional"
  on public.pdv_orders for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

drop policy if exists "pdv_orders_delete_admin_gestor" on public.pdv_orders;
create policy "pdv_orders_delete_admin_gestor"
  on public.pdv_orders for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.pdv_order_items enable row level security;

drop policy if exists "pdv_order_items_select_members" on public.pdv_order_items;
create policy "pdv_order_items_select_members"
  on public.pdv_order_items for select to authenticated
  using (public.is_company_member(company_id));

drop policy if exists "pdv_order_items_write_operacional" on public.pdv_order_items;
create policy "pdv_order_items_write_operacional"
  on public.pdv_order_items for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

-- Grants (tabelas criadas após o grant global de 0002)
grant select, insert, update, delete on
  public.company_modules,
  public.pdv_items,
  public.pdv_orders,
  public.pdv_order_items
to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: criar empresa (onboarding) — agora com segmento e módulos iniciais
-- ---------------------------------------------------------------------------
drop function if exists public.create_company(text, text);

create or replace function public.create_company(
  p_name text,
  p_slug text,
  p_segment text default 'alimentacao',
  p_modules text[] default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_segment text;
  v_modules text[];
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_slug), '') = '' then
    raise exception 'Nome e slug são obrigatórios';
  end if;

  v_segment := coalesce(nullif(trim(p_segment), ''), 'alimentacao');
  if v_segment not in ('alimentacao', 'salao', 'comercio', 'servicos') then
    raise exception 'Segmento inválido';
  end if;

  insert into public.companies (name, slug, segment)
  values (trim(p_name), lower(trim(p_slug)), v_segment)
  returning id into v_company;

  insert into public.company_members (company_id, user_id, role)
  values (v_company, auth.uid(), 'admin');

  v_modules := coalesce(p_modules, public.default_modules_for_segment(v_segment));

  insert into public.company_modules (company_id, module_key, enabled)
  select v_company, m.module_key, true
  from unnest(v_modules) as m(module_key)
  where public.segment_allows_module(v_segment, m.module_key)
  on conflict (company_id, module_key) do update set enabled = true, updated_at = now();

  return v_company;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: atualizar configurações da empresa (nome, segmento e módulos)
-- Apenas admin da empresa. Módulos não permitidos pelo segmento são removidos.
-- ---------------------------------------------------------------------------
create or replace function public.update_company_settings(
  p_company_id uuid,
  p_segment text,
  p_modules text[],
  p_name text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_segment text;
  v_selected text[];
begin
  if not public.has_company_role(p_company_id, array['admin']::public.app_role[]) then
    raise exception 'Apenas administradores podem alterar as configurações da empresa';
  end if;

  v_segment := coalesce(nullif(trim(p_segment), ''), 'alimentacao');
  if v_segment not in ('alimentacao', 'salao', 'comercio', 'servicos') then
    raise exception 'Segmento inválido';
  end if;

  update public.companies
     set segment = v_segment,
         name = coalesce(nullif(trim(p_name), ''), name)
   where id = p_company_id;

  -- remove módulos que o novo segmento não permite
  delete from public.company_modules cm
  where cm.company_id = p_company_id
    and not public.segment_allows_module(v_segment, cm.module_key);

  v_selected := coalesce(p_modules, array[]::text[]);

  -- persiste o estado (ativo/inativo) de todos os módulos permitidos
  insert into public.company_modules (company_id, module_key, enabled, updated_at)
  select p_company_id, m.module_key, (m.module_key = any(v_selected)), now()
  from unnest(array['estoque', 'requisicoes', 'checklists', 'pdv_servicos', 'lanchonete', 'caldeira']) as m(module_key)
  where public.segment_allows_module(v_segment, m.module_key)
  on conflict (company_id, module_key) do update
    set enabled = excluded.enabled,
        updated_at = now();
end;
$$;

grant execute on function public.create_company(text, text, text, text[]) to authenticated;
grant execute on function public.update_company_settings(uuid, text, text[], text) to authenticated;
grant execute on function public.segment_allows_module(text, text) to authenticated;
grant execute on function public.default_modules_for_segment(text) to authenticated;

-- Recarrega o cache de schema do PostgREST (novas funções/colunas)
notify pgrst, 'reload schema';
