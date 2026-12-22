-- ============================================================================
-- 0006 — SaaS como cliente do Servidor do Conglomerado
-- A Strype, o Sourcing/Dropshipping e o Hub de Logística vivem no serviço
-- separado (conglomerado-server). Aqui ficam apenas:
--   * integração por empresa (tenant + chaves pk_/sk_),
--   * espelho local de pagamentos (alimentado por webhooks),
--   * logística operacional (zonas de entrega + espelho de expedições),
--   * branding público para checkout/totem.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Integração por empresa (provisionada via Edge Function conglomerado-provision)
-- ---------------------------------------------------------------------------
create table if not exists public.company_integrations (
  company_id uuid primary key references public.companies (id) on delete cascade,
  conglomerado_tenant_id uuid not null,
  publishable_key text not null,
  secret_key text not null,
  webhook_secret text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.company_integrations enable row level security;

-- Membros enxergam apenas as colunas públicas (a secret_key nunca vai ao browser)
revoke all on table public.company_integrations from anon, authenticated;
grant select (company_id, conglomerado_tenant_id, publishable_key, created_at, updated_at)
  on table public.company_integrations to authenticated;
grant all on table public.company_integrations to service_role;

drop policy if exists "company_integrations_select_members" on public.company_integrations;
create policy "company_integrations_select_members"
  on public.company_integrations for select to authenticated
  using (public.is_company_member(company_id));

-- ---------------------------------------------------------------------------
-- 2. Espelho local de pagamentos (webhooks strype.payment.*)
-- ---------------------------------------------------------------------------
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  conglomerado_transaction_id uuid not null unique,
  code text,
  status text not null default 'processing'
    check (status in ('created', 'processing', 'approved', 'failed', 'refunded')),
  method text,
  amount numeric(14, 2) not null default 0,
  fee_amount numeric(14, 2) not null default 0,
  net_amount numeric(14, 2) not null default 0,
  customer_name text,
  metadata jsonb not null default '{}'::jsonb,
  paid_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_company_paid_idx on public.payments (company_id, paid_at desc);

alter table public.payments enable row level security;
drop policy if exists "payments_select_finance" on public.payments;
create policy "payments_select_finance"
  on public.payments for select to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'auditor']::public.app_role[]));

revoke all on table public.payments from anon, authenticated;
grant select on table public.payments to authenticated;
grant all on table public.payments to service_role;

-- ---------------------------------------------------------------------------
-- 3. Branding público (checkout e totem sem sessão)
-- ---------------------------------------------------------------------------
create or replace function public.get_public_branding(p_company_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'name', c.name,
    'slug', c.slug,
    'logo_url', c.logo_url,
    'primary_color', c.primary_color,
    'secondary_color', c.secondary_color,
    'accent_color', c.accent_color
  )
  from public.companies c
  where c.id = p_company_id;
$$;
revoke all on function public.get_public_branding(uuid) from public;
grant execute on function public.get_public_branding(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Logística operacional: zonas de entrega e espelho de expedições
-- ---------------------------------------------------------------------------
create or replace function public.logistics_normalize_cep(p_cep text)
returns text
language sql
immutable
as $$
  select regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
$$;

create table if not exists public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  cep_start text not null,
  cep_end text not null,
  fee numeric(14, 2) not null default 0,
  delivery_days integer not null default 1,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint delivery_zones_fee_check check (fee >= 0),
  constraint delivery_zones_days_check check (delivery_days >= 0)
);
create index if not exists delivery_zones_company_idx on public.delivery_zones (company_id);

create or replace function public.logistics_normalize_zone()
returns trigger
language plpgsql
as $$
begin
  new.cep_start := public.logistics_normalize_cep(new.cep_start);
  new.cep_end := public.logistics_normalize_cep(new.cep_end);
  if length(new.cep_start) <> 8 or length(new.cep_end) <> 8 then
    raise exception 'Informe CEP inicial e final com 8 dígitos';
  end if;
  if new.cep_start > new.cep_end then
    raise exception 'O CEP inicial deve ser menor ou igual ao CEP final';
  end if;
  return new;
end;
$$;

drop trigger if exists delivery_zones_normalize on public.delivery_zones;
create trigger delivery_zones_normalize before insert or update on public.delivery_zones
  for each row execute function public.logistics_normalize_zone();

drop trigger if exists delivery_zones_updated_at on public.delivery_zones;
create trigger delivery_zones_updated_at before update on public.delivery_zones
  for each row execute function public.set_updated_at();

alter table public.delivery_zones enable row level security;
drop policy if exists "delivery_zones_select_members" on public.delivery_zones;
create policy "delivery_zones_select_members"
  on public.delivery_zones for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "delivery_zones_write_gestor" on public.delivery_zones;
create policy "delivery_zones_write_gestor"
  on public.delivery_zones for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

create or replace function public.logistics_resolve_zone(
  p_company_id uuid,
  p_cep text
)
returns table (zone_id uuid, zone_name text, fee numeric, delivery_days integer)
language sql
stable
security definer
set search_path = public
as $$
  with norm as (select public.logistics_normalize_cep(p_cep) as cep)
  select z.id, z.name, z.fee, z.delivery_days
  from public.delivery_zones z, norm
  where z.company_id = p_company_id
    and z.active = true
    and length(norm.cep) = 8
    and norm.cep between z.cep_start and z.cep_end
  order by z.fee asc, z.name asc
  limit 1;
$$;

-- Espelho local das expedições orquestradas pelo Hub de Logística (webhooks logistics.shipment.*)
create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid,
  conglomerado_shipment_id uuid unique,
  code text not null,
  status text not null default 'pago',
  recipient_name text,
  recipient_phone text,
  address text,
  cep text,
  zone_id uuid references public.delivery_zones (id) on delete set null,
  zone_name text,
  shipping_fee numeric(14, 2) not null default 0,
  order_total numeric(14, 2) not null default 0,
  tracking_code text,
  carrier text,
  notes text,
  dispatched_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shipments_status_check
    check (status in ('pago', 'em_separacao', 'em_rota', 'entregue', 'cancelado'))
);
create index if not exists shipments_company_status_idx on public.shipments (company_id, status, created_at desc);
create index if not exists shipments_transaction_idx on public.shipments (transaction_id);

alter table public.shipments enable row level security;
drop policy if exists "shipments_select_members" on public.shipments;
create policy "shipments_select_members"
  on public.shipments for select to authenticated
  using (public.is_company_member(company_id));

drop trigger if exists shipments_updated_at on public.shipments;
create trigger shipments_updated_at before update on public.shipments
  for each row execute function public.set_updated_at();

create or replace function public.logistics_update_shipment_status(
  p_shipment_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ship public.shipments%rowtype;
  v_allowed boolean := false;
begin
  select * into v_ship from public.shipments where id = p_shipment_id for update;
  if not found then
    raise exception 'Expedição não encontrada';
  end if;
  if auth.uid() is null or not public.has_company_role(
    v_ship.company_id, array['admin', 'gestor', 'operador']::public.app_role[]
  ) then
    raise exception 'Sem permissão para atualizar expedições';
  end if;
  if v_ship.status = p_status then
    return to_jsonb(v_ship);
  end if;
  v_allowed := case
    when v_ship.status = 'pago' and p_status = 'em_separacao' then true
    when v_ship.status = 'em_separacao' and p_status = 'em_rota' then true
    when v_ship.status = 'em_rota' and p_status = 'entregue' then true
    when p_status = 'cancelado' and v_ship.status not in ('entregue', 'cancelado') then true
    else false
  end;
  if not v_allowed then
    raise exception 'Transição de expedição inválida: % → %', v_ship.status, p_status;
  end if;

  update public.shipments
     set status = p_status,
         dispatched_at = case when p_status = 'em_rota' then coalesce(dispatched_at, now()) else dispatched_at end,
         delivered_at = case when p_status = 'entregue' then coalesce(delivered_at, now()) else delivered_at end
   where id = v_ship.id
  returning * into v_ship;

  return to_jsonb(v_ship);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Realtime
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_tables text[] := array['delivery_zones', 'shipments', 'payments', 'company_integrations'];
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;
  foreach v_table in array v_tables loop
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = v_table
    ) then
      if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
      execute format('alter table public.%I replica identity full', v_table);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
revoke all on table public.delivery_zones from anon, authenticated;
revoke all on table public.shipments from anon, authenticated;
grant select on table public.shipments to authenticated;
grant select, insert, update, delete on table public.delivery_zones to authenticated;
revoke all on function public.logistics_update_shipment_status(uuid, text) from public;
revoke all on function public.logistics_resolve_zone(uuid, text) from public;
grant execute on function public.logistics_update_shipment_status(uuid, text) to authenticated;
grant execute on function public.logistics_resolve_zone(uuid, text) to authenticated;

notify pgrst, 'reload schema';
