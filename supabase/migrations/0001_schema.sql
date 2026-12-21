-- ============================================================================
-- 0001_schema.sql
-- Gestão Multi-Tenant (Homerito / Caldeira Gourmet)
-- Tabelas, tipos, funções auxiliares e triggers.
-- Rode ANTES de 0002_rls.sql.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('admin', 'gestor', 'operador', 'auditor');
create type public.movement_type as enum ('entrada', 'saida', 'ajuste', 'quebra');
create type public.requisition_status as enum ('rascunho', 'pendente', 'aprovada', 'recusada', 'entregue', 'cancelada');
create type public.checklist_status as enum ('aberto', 'em_andamento', 'concluido', 'cancelado');
create type public.order_status as enum ('aberto', 'em_preparo', 'pronto', 'entregue', 'cancelado');
create type public.production_status as enum ('pendente', 'em_producao', 'pronto', 'entregue');

-- ---------------------------------------------------------------------------
-- Núcleo multi-tenant
-- ---------------------------------------------------------------------------
create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  email text,
  created_at timestamptz not null default now()
);

create table public.company_members (
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.app_role not null default 'operador',
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index company_members_user_idx on public.company_members (user_id);

-- ---------------------------------------------------------------------------
-- Helpers de autorização (usados nas policies de RLS)
-- Security definer para evitar recursão de RLS nas tabelas de membership.
-- ---------------------------------------------------------------------------
create or replace function public.is_company_member(cid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = cid and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_company_role(cid uuid, roles public.app_role[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = cid and m.user_id = auth.uid() and m.role = any (roles)
  );
$$;

create or replace function public.shares_company_with(target_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.company_members me
    join public.company_members other on other.company_id = me.company_id
    where me.user_id = auth.uid() and other.user_id = target_user
  );
$$;

create or replace function public.current_company_role(cid uuid)
returns public.app_role
language sql
stable
security definer
set search_path = public
as $$
  select m.role from public.company_members m
  where m.company_id = cid and m.user_id = auth.uid()
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Triggers utilitários
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Cria o profile automaticamente quando um usuário se registra no Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Auditoria automática (insert/update/delete) nas tabelas de negócio
create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_entity_id uuid;
  v_action text;
begin
  v_action := lower(tg_op);
  if tg_op = 'DELETE' then
    v_company := (to_jsonb(old) ->> 'company_id')::uuid;
    v_entity_id := nullif(to_jsonb(old) ->> 'id', '')::uuid;
  else
    v_company := (to_jsonb(new) ->> 'company_id')::uuid;
    v_entity_id := nullif(to_jsonb(new) ->> 'id', '')::uuid;
  end if;

  if v_company is null or not exists (select 1 from public.companies c where c.id = v_company) then
    return coalesce(new, old);
  end if;

  insert into public.audit_logs (company_id, user_id, action, entity, entity_id, details)
  values (
    v_company,
    auth.uid(),
    v_action,
    tg_table_name,
    v_entity_id,
    case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end
  );
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------------
-- Módulo ESTOQUE
-- ---------------------------------------------------------------------------
create table public.stock_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  unit text not null default 'UN',
  category text,
  min_stock numeric(14, 3) not null default 0,
  current_stock numeric(14, 3) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, name)
);
create index stock_items_company_idx on public.stock_items (company_id);

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  item_id uuid not null references public.stock_items (id) on delete cascade,
  type public.movement_type not null,
  quantity numeric(14, 3) not null,
  reason text,
  reference_type text,
  reference_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index stock_movements_company_idx on public.stock_movements (company_id);
create index stock_movements_item_idx on public.stock_movements (item_id);

-- ---------------------------------------------------------------------------
-- Módulo REQUISIÇÃO
-- ---------------------------------------------------------------------------
create table public.requisitions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  code text not null,
  status public.requisition_status not null default 'rascunho',
  notes text,
  requested_by uuid references auth.users (id) on delete set null,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, code)
);
create index requisitions_company_idx on public.requisitions (company_id);

create table public.requisition_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  requisition_id uuid not null references public.requisitions (id) on delete cascade,
  item_id uuid references public.stock_items (id) on delete set null,
  description text not null,
  quantity numeric(14, 3) not null,
  unit text not null default 'UN',
  notes text,
  created_at timestamptz not null default now()
);
create index requisition_items_req_idx on public.requisition_items (requisition_id);

-- ---------------------------------------------------------------------------
-- Módulo CHECKLIST
-- ---------------------------------------------------------------------------
create table public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  module text not null default 'geral',
  items jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index checklist_templates_company_idx on public.checklist_templates (company_id);

create table public.checklist_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  template_id uuid references public.checklist_templates (id) on delete set null,
  title text not null,
  status public.checklist_status not null default 'aberto',
  executed_by uuid references auth.users (id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  notes text
);
create index checklist_runs_company_idx on public.checklist_runs (company_id);

create table public.checklist_run_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  run_id uuid not null references public.checklist_runs (id) on delete cascade,
  label text not null,
  checked boolean not null default false,
  value text,
  notes text,
  sort_order integer not null default 0
);
create index checklist_run_items_run_idx on public.checklist_run_items (run_id);

-- ---------------------------------------------------------------------------
-- Módulo LANCHONETE
-- ---------------------------------------------------------------------------
create table public.lanchonete_products (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  category text,
  price numeric(12, 2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index lanchonete_products_company_idx on public.lanchonete_products (company_id);

create table public.lanchonete_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  code text not null,
  status public.order_status not null default 'aberto',
  customer_name text,
  total numeric(12, 2) not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, code)
);
create index lanchonete_orders_company_idx on public.lanchonete_orders (company_id);

create table public.lanchonete_order_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  order_id uuid not null references public.lanchonete_orders (id) on delete cascade,
  product_id uuid references public.lanchonete_products (id) on delete set null,
  product_name text not null,
  quantity numeric(12, 2) not null default 1,
  unit_price numeric(12, 2) not null default 0,
  notes text
);
create index lanchonete_order_items_order_idx on public.lanchonete_order_items (order_id);

-- ---------------------------------------------------------------------------
-- Módulo PAINEL CALDEIRA (produção)
-- ---------------------------------------------------------------------------
create table public.caldeira_production (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  dish text not null,
  quantity numeric(12, 2) not null default 1,
  station text,
  status public.production_status not null default 'pendente',
  priority integer not null default 0,
  responsible text,
  notes text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index caldeira_production_company_idx on public.caldeira_production (company_id);

-- ---------------------------------------------------------------------------
-- AUDITORIA (log central)
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  action text not null,
  entity text not null,
  entity_id uuid,
  details jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_company_idx on public.audit_logs (company_id);

-- ---------------------------------------------------------------------------
-- Triggers de updated_at
-- ---------------------------------------------------------------------------
create trigger companies_updated_at before update on public.companies
  for each row execute function public.set_updated_at();
create trigger stock_items_updated_at before update on public.stock_items
  for each row execute function public.set_updated_at();
create trigger requisitions_updated_at before update on public.requisitions
  for each row execute function public.set_updated_at();
create trigger checklist_templates_updated_at before update on public.checklist_templates
  for each row execute function public.set_updated_at();
create trigger lanchonete_orders_updated_at before update on public.lanchonete_orders
  for each row execute function public.set_updated_at();
create trigger caldeira_production_updated_at before update on public.caldeira_production
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Triggers de auditoria
-- ---------------------------------------------------------------------------
create trigger audit_stock_items after insert or update or delete on public.stock_items
  for each row execute function public.audit_row_change();
create trigger audit_requisitions after insert or update or delete on public.requisitions
  for each row execute function public.audit_row_change();
create trigger audit_checklist_runs after insert or update or delete on public.checklist_runs
  for each row execute function public.audit_row_change();
create trigger audit_lanchonete_orders after insert or update or delete on public.lanchonete_orders
  for each row execute function public.audit_row_change();
create trigger audit_caldeira_production after insert or update or delete on public.caldeira_production
  for each row execute function public.audit_row_change();
create trigger audit_company_members after insert or update or delete on public.company_members
  for each row execute function public.audit_row_change();
