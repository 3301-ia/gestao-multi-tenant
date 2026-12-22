-- ============================================================================
-- 0008_sourcing_dropshipping.sql
-- Módulo de Busca de Ofertas e Dropshipping, integrado à Strype, ao
-- Totem/Catálogo e à Logística. 100% multi-tenant (company_id + RLS).
-- Rode DEPOIS de 0007_totem_self_service.sql. Idempotente.
--
--   1. Strype split triplo: bucket supplier_payable no ledger + coluna
--      supplier_payable_balance em strype_accounts + supplier_amount no split.
--   2. Fornecedores (suppliers) e Ofertas (sourcing_offers).
--   3. Expansão do catálogo (totem_catalog / view products) com
--      fulfillment_type, supplier_id, supplier_external_id, cost_price,
--      markup_percent e auto_sync_price.
--   4. Ordens de dropshipping (dropship_orders) vinculadas à transação Strype,
--      à expedição (shipments) e ao fornecedor, com custo travado e rastreio.
--   5. Gatilho automático: Strype aprovado com itens dropshipping ->
--      sem baixa de estoque local, reserva do custo do fornecedor, split
--      triplo, dropship_orders + shipment na fila de expedição.
--   6. RPCs de sourcing (busca sandbox, registro, importação 1-clique,
--      sincronização de preços, operação de pedidos e pagamento do fornecedor).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. STRYPE — SPLIT TRIPLO (plataforma + fornecedor + empresa)
-- ---------------------------------------------------------------------------
alter table public.strype_accounts
  add column if not exists supplier_payable_balance numeric(14, 2) not null default 0;

alter table public.strype_ledger drop constraint if exists strype_ledger_bucket_check;
alter table public.strype_ledger add constraint strype_ledger_bucket_check
  check (bucket in (
    'company_available', 'company_pending', 'platform_revenue',
    'clearing', 'payout_payable', 'supplier_payable'
  ));

alter table public.strype_splits
  add column if not exists supplier_amount numeric(14, 2) not null default 0,
  add column if not exists fulfillment_type text not null default 'local';

-- Lançamento no ledger passa a movimentar também a reserva do fornecedor.
create or replace function public.strype_ledger_post(
  p_company_id uuid,
  p_account_id uuid,
  p_group uuid,
  p_direction text,
  p_bucket text,
  p_amount numeric,
  p_description text,
  p_reference_type text,
  p_reference_id uuid,
  p_metadata jsonb default '{}'::jsonb,
  p_actor uuid default null
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance numeric;
  v_amount numeric(14, 2) := round(coalesce(p_amount, 0), 2);
begin
  if v_amount <= 0 then
    raise exception 'Valor de lançamento inválido';
  end if;
  if p_direction not in ('credit', 'debit') then
    raise exception 'Direção de lançamento inválida';
  end if;

  if p_bucket = 'company_available' then
    update public.strype_accounts
       set available_balance = available_balance + case when p_direction = 'credit' then v_amount else -v_amount end,
           updated_at = now()
     where id = p_account_id and company_id = p_company_id
    returning available_balance into v_balance;
  elsif p_bucket = 'company_pending' then
    update public.strype_accounts
       set pending_balance = pending_balance + case when p_direction = 'credit' then v_amount else -v_amount end,
           updated_at = now()
     where id = p_account_id and company_id = p_company_id
    returning pending_balance into v_balance;
  elsif p_bucket = 'supplier_payable' then
    update public.strype_accounts
       set supplier_payable_balance = supplier_payable_balance + case when p_direction = 'credit' then v_amount else -v_amount end,
           updated_at = now()
     where id = p_account_id and company_id = p_company_id
    returning supplier_payable_balance into v_balance;
  end if;

  if p_bucket in ('company_available', 'company_pending', 'supplier_payable') and v_balance is null then
    raise exception 'Conta Strype não encontrada para a empresa';
  end if;

  insert into public.strype_ledger (
    company_id, account_id, entry_group, direction, bucket, amount, balance_after,
    description, reference_type, reference_id, metadata, created_by
  ) values (
    p_company_id, p_account_id, p_group, p_direction, p_bucket, v_amount, v_balance,
    p_description, p_reference_type, p_reference_id, coalesce(p_metadata, '{}'::jsonb), p_actor
  );

  return v_balance;
end;
$$;

-- Liquidação D+N: libera apenas o lucro da empresa (líquido menos custo do fornecedor).
create or replace function public.strype_release_settlements(p_company_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.strype_transactions%rowtype;
  v_group uuid;
  v_count integer := 0;
  v_total numeric(14, 2) := 0;
  v_supplier numeric(14, 2);
  v_release numeric(14, 2);
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  ) then
    raise exception 'Sem permissão';
  end if;

  for v_tx in
    select * from public.strype_transactions
     where company_id = p_company_id
       and status = 'approved'
       and settled_at is null
       and available_at <= now()
     order by available_at
     for update
  loop
    v_group := gen_random_uuid();
    select coalesce(supplier_amount, 0) into v_supplier
      from public.strype_splits where transaction_id = v_tx.id;
    v_supplier := coalesce(v_supplier, 0);
    v_release := round(v_tx.net_amount - v_supplier, 2);

    if v_release > 0 then
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'debit', 'company_pending', v_release,
        'Liquidação — saída do saldo a liberar ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'settlement', 'supplier_reserved', v_supplier),
        auth.uid()
      );
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'credit', 'company_available', v_release,
        'Liquidação — crédito no saldo disponível ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'settlement', 'supplier_reserved', v_supplier),
        auth.uid()
      );
    end if;

    update public.strype_splits
       set status = 'settled', settled_at = now()
     where transaction_id = v_tx.id and status = 'pending';

    update public.strype_transactions
       set settled_at = now()
     where id = v_tx.id;

    v_count := v_count + 1;
    v_total := v_total + greatest(v_release, 0);
  end loop;

  return jsonb_build_object('released_count', v_count, 'released_amount', v_total);
end;
$$;

-- Estorno: reverte o lucro da empresa (líquido - custo fornecedor), a reserva
-- do fornecedor, a taxa da plataforma e o clearing — sempre balanceado.
create or replace function public.strype_refund(
  p_transaction_id uuid,
  p_reason text default null,
  p_provider_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.strype_transactions%rowtype;
  v_group uuid;
  v_bucket text;
  v_supplier numeric(14, 2);
  v_release numeric(14, 2);
begin
  select * into v_tx from public.strype_transactions
   where id = p_transaction_id
   for update;
  if not found then
    raise exception 'Cobrança não encontrada';
  end if;

  if auth.uid() is null or not public.has_company_role(
    v_tx.company_id,
    array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para estornar cobranças';
  end if;

  if v_tx.status = 'refunded' then
    return public.strype_transaction_json(v_tx);
  end if;
  if v_tx.status <> 'approved' then
    raise exception 'Apenas cobranças aprovadas podem ser estornadas';
  end if;

  select coalesce(supplier_amount, 0) into v_supplier
    from public.strype_splits where transaction_id = v_tx.id;
  v_supplier := coalesce(v_supplier, 0);
  v_release := round(v_tx.net_amount - v_supplier, 2);

  v_group := gen_random_uuid();
  v_bucket := case when v_tx.settled_at is null then 'company_pending' else 'company_available' end;

  if v_release > 0 then
    perform public.strype_ledger_post(
      v_tx.company_id, v_tx.account_id, v_group, 'debit', v_bucket, v_release,
      'Estorno ' || v_tx.code || coalesce(' — ' || nullif(trim(p_reason), ''), ''),
      'transaction', v_tx.id,
      jsonb_build_object('event', 'refund', 'reason', p_reason, 'supplier_reserved', v_supplier),
      auth.uid()
    );
  end if;
  if v_supplier > 0 then
    perform public.strype_ledger_post(
      v_tx.company_id, v_tx.account_id, v_group, 'debit', 'supplier_payable', v_supplier,
      'Estorno da reserva do fornecedor ' || v_tx.code,
      'transaction', v_tx.id,
      jsonb_build_object('event', 'refund_supplier', 'reason', p_reason),
      auth.uid()
    );
  end if;
  if v_tx.fee_amount > 0 then
    perform public.strype_ledger_post(
      v_tx.company_id, v_tx.account_id, v_group, 'debit', 'platform_revenue', v_tx.fee_amount,
      'Estorno da taxa ' || v_tx.code,
      'transaction', v_tx.id,
      jsonb_build_object('event', 'refund_fee'),
      auth.uid()
    );
  end if;
  perform public.strype_ledger_post(
    v_tx.company_id, v_tx.account_id, v_group, 'credit', 'clearing', v_tx.amount,
    'Saída de clearing por estorno ' || v_tx.code,
    'transaction', v_tx.id,
    jsonb_build_object('event', 'refund', 'reason', p_reason),
    auth.uid()
  );

  update public.strype_splits
     set status = 'reversed'
   where transaction_id = v_tx.id;

  update public.strype_transactions
     set status = 'refunded',
         refunded_at = now(),
         provider_reference = coalesce(p_provider_reference, provider_reference),
         metadata = metadata || jsonb_build_object('refund_reason', p_reason),
         updated_at = now()
   where id = v_tx.id
  returning * into v_tx;

  return public.strype_transaction_json(v_tx);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. FORNECEDORES E OFERTAS (SOURCING)
-- ---------------------------------------------------------------------------
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null,
  origin text not null default 'manual'
    check (origin in ('mercado_livre', 'atacado', 'manual')),
  external_seller_id text,
  reputation_score numeric(5, 2) not null default 0,
  reputation_level text,
  website_url text,
  notes text,
  active boolean not null default true,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists suppliers_company_idx on public.suppliers (company_id, origin);
create unique index if not exists suppliers_external_uidx
  on public.suppliers (company_id, origin, external_seller_id)
  where external_seller_id is not null;

create table if not exists public.sourcing_offers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  supplier_id uuid references public.suppliers (id) on delete set null,
  origin text not null default 'manual'
    check (origin in ('mercado_livre', 'atacado', 'manual')),
  external_id text not null,
  sku text,
  title text not null,
  category text,
  image_url text,
  permalink text,
  cost_price numeric(14, 2) not null default 0 check (cost_price >= 0),
  shipping_cost numeric(14, 2) not null default 0 check (shipping_cost >= 0),
  free_shipping boolean not null default false,
  seller_nickname text,
  seller_reputation numeric(5, 2) not null default 0,
  available_quantity integer,
  currency text not null default 'BRL',
  active boolean not null default true,
  last_scanned_at timestamptz not null default now(),
  price_changed_at timestamptz,
  previous_cost_price numeric(14, 2),
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, origin, external_id)
);
create index if not exists sourcing_offers_company_idx
  on public.sourcing_offers (company_id, last_scanned_at desc);
create index if not exists sourcing_offers_external_idx
  on public.sourcing_offers (company_id, external_id);

drop trigger if exists suppliers_updated_at on public.suppliers;
create trigger suppliers_updated_at before update on public.suppliers
  for each row execute function public.set_updated_at();
drop trigger if exists sourcing_offers_updated_at on public.sourcing_offers;
create trigger sourcing_offers_updated_at before update on public.sourcing_offers
  for each row execute function public.set_updated_at();

alter table public.suppliers enable row level security;
alter table public.sourcing_offers enable row level security;

drop policy if exists "suppliers_select_members" on public.suppliers;
create policy "suppliers_select_members"
  on public.suppliers for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "suppliers_write_admin_gestor" on public.suppliers;
create policy "suppliers_write_admin_gestor"
  on public.suppliers for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

drop policy if exists "sourcing_offers_select_members" on public.sourcing_offers;
create policy "sourcing_offers_select_members"
  on public.sourcing_offers for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "sourcing_offers_write_admin_gestor" on public.sourcing_offers;
create policy "sourcing_offers_write_admin_gestor"
  on public.sourcing_offers for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- 3. EXPANSÃO DO CATÁLOGO (products = catálogo unificado totem_catalog)
-- ---------------------------------------------------------------------------
alter table public.totem_catalog
  add column if not exists fulfillment_type text not null default 'local',
  add column if not exists supplier_id uuid references public.suppliers (id) on delete set null,
  add column if not exists supplier_external_id text,
  add column if not exists sourcing_offer_id uuid references public.sourcing_offers (id) on delete set null,
  add column if not exists cost_price numeric(14, 2),
  add column if not exists markup_percent numeric(7, 2),
  add column if not exists auto_sync_price boolean not null default false,
  add column if not exists sync_alert text,
  add column if not exists sync_alert_at timestamptz,
  add column if not exists last_price_sync_at timestamptz;

alter table public.totem_catalog drop constraint if exists totem_catalog_fulfillment_check;
alter table public.totem_catalog add constraint totem_catalog_fulfillment_check
  check (fulfillment_type in ('local', 'dropshipping'));

create unique index if not exists totem_catalog_dropship_uidx
  on public.totem_catalog (company_id, supplier_external_id)
  where fulfillment_type = 'dropshipping' and supplier_external_id is not null;

-- View de compatibilidade: o catálogo unificado (Totem + Checkout Strype)
-- exposto como "products" com os campos de dropshipping.
create or replace view public.products as
  select
    id, company_id, source_type, source_id, name, category, description, price,
    image_url, active, sort_order, fulfillment_type, supplier_id,
    supplier_external_id, sourcing_offer_id, cost_price, markup_percent,
    auto_sync_price, sync_alert, sync_alert_at, last_price_sync_at,
    created_at, updated_at
  from public.totem_catalog;
alter view public.products set (security_invoker = true);
grant select on public.products to authenticated;

-- ---------------------------------------------------------------------------
-- 4. ORDENS DE DROPSHIPPING
-- ---------------------------------------------------------------------------
create table if not exists public.dropship_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid not null references public.strype_transactions (id) on delete cascade,
  shipment_id uuid references public.shipments (id) on delete set null,
  supplier_id uuid references public.suppliers (id) on delete set null,
  supplier_key text not null default 'manual',
  supplier_name text,
  supplier_external_id text,
  offer_id uuid references public.sourcing_offers (id) on delete set null,
  offer_url text,
  item_name text,
  quantity integer not null default 1,
  cost_amount numeric(14, 2) not null default 0,
  shipping_cost numeric(14, 2) not null default 0,
  sale_amount numeric(14, 2) not null default 0,
  fee_amount numeric(14, 2) not null default 0,
  profit_amount numeric(14, 2) not null default 0,
  status text not null default 'pending_purchase'
    check (status in (
      'pending_purchase', 'ordered_at_supplier', 'shipped', 'delivered', 'issue', 'cancelled'
    )),
  tracking_code text,
  carrier text,
  customer_name text,
  customer_phone text,
  customer_cep text,
  customer_address text,
  notes text,
  supplier_paid_at timestamptz,
  ordered_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (transaction_id, supplier_key)
);
create index if not exists dropship_orders_company_status_idx
  on public.dropship_orders (company_id, status, created_at desc);
create index if not exists dropship_orders_transaction_idx
  on public.dropship_orders (transaction_id);
create index if not exists dropship_orders_shipment_idx
  on public.dropship_orders (shipment_id);

drop trigger if exists dropship_orders_updated_at on public.dropship_orders;
create trigger dropship_orders_updated_at before update on public.dropship_orders
  for each row execute function public.set_updated_at();
drop trigger if exists audit_dropship_orders on public.dropship_orders;
create trigger audit_dropship_orders after insert or update or delete on public.dropship_orders
  for each row execute function public.audit_row_change();

alter table public.dropship_orders enable row level security;

drop policy if exists "dropship_orders_select_members" on public.dropship_orders;
create policy "dropship_orders_select_members"
  on public.dropship_orders for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "dropship_orders_update_operacional" on public.dropship_orders;
create policy "dropship_orders_update_operacional"
  on public.dropship_orders for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- 5. RPCs DE SOURCING
-- ---------------------------------------------------------------------------
create or replace function public.sourcing_company_context(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_account public.strype_accounts%rowtype;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;
  select * into v_company from public.companies where id = p_company_id;
  select * into v_account from public.strype_accounts where company_id = p_company_id;
  return jsonb_build_object(
    'company_id', p_company_id,
    'company_name', v_company.name,
    'segment', v_company.segment,
    'platform_fee_percent', coalesce(v_account.platform_fee_percent, 4.99),
    'supplier_payable_balance', coalesce(v_account.supplier_payable_balance, 0)
  );
end;
$$;

-- Garante o fornecedor (por origem + id externo) e devolve o uuid.
create or replace function public.sourcing_ensure_supplier(
  p_company_id uuid,
  p_origin text,
  p_external_seller_id text,
  p_name text,
  p_reputation numeric default 0,
  p_url text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_origin text := case when p_origin in ('mercado_livre', 'atacado', 'manual') then p_origin else 'manual' end;
  v_ext text := nullif(trim(coalesce(p_external_seller_id, '')), '');
  v_name text := coalesce(nullif(trim(coalesce(p_name, '')), ''), 'Fornecedor ' || v_origin);
begin
  if v_ext is null then
    select id into v_id from public.suppliers
     where company_id = p_company_id and origin = v_origin
       and external_seller_id is null and name = v_name
     limit 1;
    if v_id is null then
      insert into public.suppliers (company_id, name, origin, reputation_score, website_url)
      values (p_company_id, v_name, v_origin, coalesce(p_reputation, 0), p_url)
      returning id into v_id;
    end if;
    return v_id;
  end if;

  select id into v_id from public.suppliers
   where company_id = p_company_id and origin = v_origin and external_seller_id = v_ext;
  if v_id is null then
    insert into public.suppliers (
      company_id, name, origin, external_seller_id, reputation_score, website_url
    ) values (
      p_company_id, v_name, v_origin, v_ext, coalesce(p_reputation, 0), p_url
    ) returning id into v_id;
  else
    update public.suppliers
       set name = coalesce(nullif(trim(coalesce(p_name, '')), ''), name),
           reputation_score = greatest(reputation_score, coalesce(p_reputation, 0)),
           website_url = coalesce(p_url, website_url),
           last_synced_at = now()
     where id = v_id;
  end if;
  return v_id;
end;
$$;

-- Registra/atualiza as ofertas retornadas pela busca (fornecedor + oferta).
create or replace function public.sourcing_record_offers(
  p_company_id uuid,
  p_offers jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer jsonb;
  v_supplier uuid;
  v_origin text;
  v_ext text;
  v_count int := 0;
  v_cost numeric(14, 2);
  v_shipping numeric(14, 2);
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;
  if jsonb_typeof(p_offers) <> 'array' then
    return jsonb_build_object('recorded', 0);
  end if;

  for v_offer in select value from jsonb_array_elements(p_offers) loop
    v_ext := nullif(trim(coalesce(v_offer ->> 'external_id', '')), '');
    if v_ext is null then
      continue;
    end if;
    v_origin := case when v_offer ->> 'origin' in ('mercado_livre', 'atacado', 'manual')
      then v_offer ->> 'origin' else 'manual' end;
    v_cost := greatest(coalesce((v_offer ->> 'cost_price')::numeric, 0), 0);
    v_shipping := greatest(coalesce((v_offer ->> 'shipping_cost')::numeric, 0), 0);

    v_supplier := public.sourcing_ensure_supplier(
      p_company_id, v_origin,
      v_offer ->> 'seller_external_id',
      coalesce(v_offer ->> 'supplier_name', v_offer ->> 'seller_nickname'),
      coalesce((v_offer ->> 'seller_reputation')::numeric, 0),
      v_offer ->> 'permalink'
    );

    insert into public.sourcing_offers (
      company_id, supplier_id, origin, external_id, sku, title, category, image_url,
      permalink, cost_price, shipping_cost, free_shipping, seller_nickname,
      seller_reputation, available_quantity, active, last_scanned_at, raw
    ) values (
      p_company_id, v_supplier, v_origin, v_ext,
      nullif(trim(coalesce(v_offer ->> 'sku', '')), ''),
      coalesce(nullif(trim(coalesce(v_offer ->> 'title', '')), ''), v_ext),
      v_offer ->> 'category',
      v_offer ->> 'image_url',
      v_offer ->> 'permalink',
      v_cost, v_shipping, coalesce((v_offer ->> 'free_shipping')::boolean, false),
      v_offer ->> 'seller_nickname',
      coalesce((v_offer ->> 'seller_reputation')::numeric, 0),
      (v_offer ->> 'available_quantity')::int,
      coalesce((v_offer ->> 'available_quantity')::int, 1) > 0,
      now(),
      coalesce(v_offer -> 'raw', '{}'::jsonb)
    )
    on conflict (company_id, origin, external_id) do update
      set supplier_id = excluded.supplier_id,
          title = excluded.title,
          category = coalesce(excluded.category, public.sourcing_offers.category),
          image_url = coalesce(excluded.image_url, public.sourcing_offers.image_url),
          permalink = coalesce(excluded.permalink, public.sourcing_offers.permalink),
          previous_cost_price = case when public.sourcing_offers.cost_price <> excluded.cost_price
            then public.sourcing_offers.cost_price else public.sourcing_offers.previous_cost_price end,
          price_changed_at = case when public.sourcing_offers.cost_price <> excluded.cost_price
            then now() else public.sourcing_offers.price_changed_at end,
          cost_price = excluded.cost_price,
          shipping_cost = excluded.shipping_cost,
          free_shipping = excluded.free_shipping,
          seller_nickname = coalesce(excluded.seller_nickname, public.sourcing_offers.seller_nickname),
          seller_reputation = excluded.seller_reputation,
          available_quantity = excluded.available_quantity,
          active = excluded.active,
          last_scanned_at = now(),
          raw = excluded.raw;

    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('recorded', v_count);
end;
$$;

-- Importação 1-clique: publica a oferta no catálogo (Totem + Checkout Strype).
create or replace function public.sourcing_import_offer(
  p_company_id uuid,
  p_offer jsonb,
  p_markup_percent numeric default 40,
  p_publish boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.strype_accounts%rowtype;
  v_fee numeric(5, 2);
  v_markup numeric(7, 2);
  v_ext text;
  v_origin text;
  v_title text;
  v_cost numeric(14, 2);
  v_shipping numeric(14, 2);
  v_supplier uuid;
  v_offer_id uuid;
  v_catalog public.totem_catalog%rowtype;
  v_price numeric(12, 2);
  v_denom numeric;
  v_created boolean := false;
  v_auto boolean;
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id, array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para importar ofertas';
  end if;

  v_ext := nullif(trim(coalesce(p_offer ->> 'external_id', '')), '');
  v_title := nullif(trim(coalesce(p_offer ->> 'title', '')), '');
  if v_ext is null or v_title is null then
    raise exception 'Oferta inválida (ID externo e título obrigatórios)';
  end if;

  v_origin := case when p_offer ->> 'origin' in ('mercado_livre', 'atacado', 'manual')
    then p_offer ->> 'origin' else 'manual' end;
  v_cost := greatest(coalesce((p_offer ->> 'cost_price')::numeric, 0), 0);
  v_shipping := greatest(coalesce((p_offer ->> 'shipping_cost')::numeric, 0), 0);
  v_auto := coalesce((p_offer ->> 'auto_sync_price')::boolean, false);

  select * into v_account from public.strype_accounts where company_id = p_company_id;
  v_fee := coalesce(v_account.platform_fee_percent, 4.99);
  v_markup := least(greatest(coalesce(p_markup_percent, 40), 0), 90);
  if v_fee + v_markup >= 95 then
    v_markup := greatest(95 - v_fee, 0);
  end if;
  v_denom := 1 - (v_fee + v_markup) / 100;
  if v_denom <= 0.05 then
    raise exception 'Margem desejada muito alta para a taxa Strype';
  end if;
  v_price := round((v_cost + v_shipping) / v_denom, 2);

  v_supplier := public.sourcing_ensure_supplier(
    p_company_id, v_origin,
    p_offer ->> 'seller_external_id',
    coalesce(p_offer ->> 'supplier_name', p_offer ->> 'seller_nickname'),
    coalesce((p_offer ->> 'seller_reputation')::numeric, 0),
    p_offer ->> 'permalink'
  );

  insert into public.sourcing_offers (
    company_id, supplier_id, origin, external_id, sku, title, category, image_url,
    permalink, cost_price, shipping_cost, free_shipping, seller_nickname,
    seller_reputation, available_quantity, active, last_scanned_at, raw
  ) values (
    p_company_id, v_supplier, v_origin, v_ext,
    nullif(trim(coalesce(p_offer ->> 'sku', '')), ''),
    v_title,
    p_offer ->> 'category',
    p_offer ->> 'image_url',
    p_offer ->> 'permalink',
    v_cost, v_shipping, coalesce((p_offer ->> 'free_shipping')::boolean, v_shipping = 0),
    p_offer ->> 'seller_nickname',
    coalesce((p_offer ->> 'seller_reputation')::numeric, 0),
    (p_offer ->> 'available_quantity')::int,
    coalesce((p_offer ->> 'available_quantity')::int, 1) > 0,
    now(),
    coalesce(p_offer -> 'raw', '{}'::jsonb)
  )
  on conflict (company_id, origin, external_id) do update
    set supplier_id = excluded.supplier_id,
        title = excluded.title,
        category = coalesce(excluded.category, public.sourcing_offers.category),
        image_url = coalesce(excluded.image_url, public.sourcing_offers.image_url),
        permalink = coalesce(excluded.permalink, public.sourcing_offers.permalink),
        cost_price = excluded.cost_price,
        shipping_cost = excluded.shipping_cost,
        free_shipping = excluded.free_shipping,
        seller_nickname = excluded.seller_nickname,
        seller_reputation = excluded.seller_reputation,
        available_quantity = excluded.available_quantity,
        active = excluded.active,
        last_scanned_at = now(),
        raw = excluded.raw
  returning id into v_offer_id;

  select * into v_catalog from public.totem_catalog
   where company_id = p_company_id
     and fulfillment_type = 'dropshipping'
     and (supplier_external_id = v_ext or sourcing_offer_id = v_offer_id)
   limit 1;

  if found then
    update public.totem_catalog
       set name = v_title,
           category = coalesce(nullif(trim(coalesce(p_offer ->> 'category', '')), ''), category),
           description = coalesce(nullif(trim(coalesce(p_offer ->> 'description', '')), ''), description),
           image_url = coalesce(nullif(trim(coalesce(p_offer ->> 'image_url', '')), ''), image_url),
           price = v_price,
           supplier_id = v_supplier,
           supplier_external_id = v_ext,
           sourcing_offer_id = v_offer_id,
           cost_price = round(v_cost + v_shipping, 2),
           markup_percent = v_markup,
           auto_sync_price = v_auto,
           active = p_publish,
           sync_alert = null,
           sync_alert_at = null,
           last_price_sync_at = now(),
           updated_at = now()
     where id = v_catalog.id
    returning * into v_catalog;
  else
    insert into public.totem_catalog (
      company_id, source_type, name, category, description, price, image_url,
      fulfillment_type, supplier_id, supplier_external_id, sourcing_offer_id,
      cost_price, markup_percent, auto_sync_price, active, sort_order, last_price_sync_at
    ) values (
      p_company_id, 'manual', v_title,
      p_offer ->> 'category',
      coalesce(p_offer ->> 'description', 'Produto dropshipping importado do fornecedor'),
      v_price,
      p_offer ->> 'image_url',
      'dropshipping', v_supplier, v_ext, v_offer_id,
      round(v_cost + v_shipping, 2), v_markup, v_auto, p_publish, 100, now()
    )
    returning * into v_catalog;
    v_created := true;
  end if;

  perform public.strype_emit_event(
    p_company_id, 'sourcing.offer.imported', 'product', v_catalog.id,
    jsonb_build_object(
      'offer_external_id', v_ext,
      'origin', v_origin,
      'cost_price', v_cost,
      'shipping_cost', v_shipping,
      'price', v_price,
      'markup_percent', v_markup,
      'auto_sync_price', v_auto,
      'supplier_id', v_supplier
    )
  );

  return jsonb_build_object(
    'catalog_id', v_catalog.id,
    'created', v_created,
    'name', v_catalog.name,
    'price', v_catalog.price,
    'cost_price', v_catalog.cost_price,
    'markup_percent', v_catalog.markup_percent,
    'auto_sync_price', v_catalog.auto_sync_price,
    'fulfillment_type', v_catalog.fulfillment_type,
    'active', v_catalog.active,
    'supplier_id', v_catalog.supplier_id
  );
end;
$$;

-- Busca sandbox (fallback local quando a Edge Function/ML não está disponível).
create or replace function public.sourcing_sandbox_search(
  p_company_id uuid,
  p_query text,
  p_limit int default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q text := coalesce(nullif(trim(p_query), ''), 'oferta');
  v_limit int := greatest(1, least(coalesce(p_limit, 12), 30));
  v_seed text;
  v_h1 bigint;
  v_h2 bigint;
  v_h0 bigint;
  v_i int;
  v_cost numeric(14, 2);
  v_ship numeric(14, 2);
  v_free boolean;
  v_rep numeric(5, 2);
  v_ext text;
  v_result jsonb := '[]'::jsonb;
  v_models text[] := array['Pro', 'Plus', 'Max', 'Essential', 'Premium', 'Compact', 'Ultra', 'Lite'];
  v_editions text[] := array['Original', 'Importado', 'Kit 2un', 'Edição 2026'];
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  for v_i in 1..v_limit loop
    v_seed := md5(lower(v_q) || ':' || v_i::text);
    v_h1 := ('x' || substr(v_seed, 1, 7))::bit(28)::bigint;
    v_h2 := ('x' || substr(v_seed, 8, 7))::bit(28)::bigint;
    v_h0 := ('x' || substr(v_seed, 1, 8))::bit(32)::bigint;

    v_cost := round(18 + (v_h1 % 22000)::numeric / 100, 2);
    v_ship := case when v_h2 % 3 = 0 then 0
                   else round(9 + (v_h2 % 2200)::numeric / 100, 2) end;
    v_free := v_ship = 0;
    v_rep := 60 + (v_h2 % 41);
    v_ext := 'MLB' || lpad(((v_h0 % 900000000) + 100000000)::text, 9, '0');

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'external_id', v_ext,
      'origin', 'mercado_livre',
      'title', initcap(v_q) || ' ' || v_models[(1 + (v_h1 % 8))::int] || ' · ' || v_editions[(1 + (v_h2 % 4))::int],
      'category', 'Ofertas',
      'permalink', 'https://produto.mercadolivre.com.br/' || v_ext,
      'image_url', null,
      'sku', 'SKU-' || upper(substr(v_seed, 1, 6)),
      'cost_price', v_cost,
      'shipping_cost', v_ship,
      'free_shipping', v_free,
      'seller_external_id', 'SELLER' || (10000 + (v_h2 % 90000))::text,
      'seller_nickname', 'Vendedor ' || upper(substr(v_seed, 10, 4)),
      'seller_reputation', v_rep,
      'available_quantity', 2 + (v_h1 % 40)::int,
      'currency', 'BRL'
    ));
  end loop;

  return v_result;
end;
$$;

-- Candidatos à sincronização: ofertas já importadas para o catálogo.
create or replace function public.sourcing_sync_candidates(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'offer_id', o.id,
    'origin', o.origin,
    'external_id', o.external_id,
    'title', o.title,
    'cost_price', o.cost_price,
    'shipping_cost', o.shipping_cost,
    'available_quantity', o.available_quantity,
    'supplier_id', o.supplier_id,
    'catalog_id', c.id,
    'catalog_name', c.name,
    'catalog_price', c.price,
    'markup_percent', c.markup_percent,
    'auto_sync_price', c.auto_sync_price,
    'active', c.active,
    'sync_alert', c.sync_alert
  ) order by o.title), '[]'::jsonb)
  into v_result
  from public.sourcing_offers o
  join public.totem_catalog c
    on c.company_id = o.company_id
   and c.fulfillment_type = 'dropshipping'
   and (c.supplier_external_id = o.external_id or c.sourcing_offer_id = o.id)
  where o.company_id = p_company_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- Aplica a revalidação de preços/disponibilidade: atualiza ofertas, recalcula
-- preço (auto_sync_price) ou alerta/pausa o item se a margem comprimir.
create or replace function public.sourcing_apply_price_sync(
  p_company_id uuid,
  p_results jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_r jsonb;
  v_offer public.sourcing_offers%rowtype;
  v_offer_id uuid;
  v_ext text;
  v_cost numeric(14, 2);
  v_ship numeric(14, 2);
  v_avail int;
  v_active boolean;
  v_account public.strype_accounts%rowtype;
  v_fee numeric(5, 2);
  v_cat public.totem_catalog%rowtype;
  v_total numeric(14, 2);
  v_margin numeric(7, 2);
  v_markup numeric(7, 2);
  v_price numeric(12, 2);
  v_denom numeric;
  v_checked int := 0;
  v_changed int := 0;
  v_repriced int := 0;
  v_alerts int := 0;
  v_paused int := 0;
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id, array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para sincronizar preços';
  end if;
  if jsonb_typeof(p_results) <> 'array' then
    return jsonb_build_object('checked', 0, 'changed', 0, 'repriced', 0, 'alerts', 0, 'paused', 0);
  end if;

  select * into v_account from public.strype_accounts where company_id = p_company_id;
  v_fee := coalesce(v_account.platform_fee_percent, 4.99);

  for v_r in select value from jsonb_array_elements(p_results) loop
    v_offer := null;
    v_offer_id := nullif(trim(coalesce(v_r ->> 'offer_id', '')), '')::uuid;
    v_ext := nullif(trim(coalesce(v_r ->> 'external_id', '')), '');

    if v_offer_id is not null then
      select * into v_offer from public.sourcing_offers
       where id = v_offer_id and company_id = p_company_id for update;
    end if;
    if v_offer.id is null and v_ext is not null then
      select * into v_offer from public.sourcing_offers
       where company_id = p_company_id and external_id = v_ext limit 1 for update;
    end if;
    if v_offer.id is null then
      continue;
    end if;

    v_checked := v_checked + 1;
    v_cost := greatest(coalesce((v_r ->> 'cost_price')::numeric, v_offer.cost_price), 0);
    v_ship := greatest(coalesce((v_r ->> 'shipping_cost')::numeric, v_offer.shipping_cost), 0);
    v_avail := coalesce((v_r ->> 'available_quantity')::int, v_offer.available_quantity);
    v_active := coalesce((v_r ->> 'active')::boolean, true) and coalesce(v_avail, 1) > 0;

    if v_cost <> v_offer.cost_price then
      v_changed := v_changed + 1;
    end if;

    update public.sourcing_offers
       set previous_cost_price = case when cost_price <> v_cost then cost_price else previous_cost_price end,
           price_changed_at = case when cost_price <> v_cost then now() else price_changed_at end,
           cost_price = v_cost,
           shipping_cost = v_ship,
           free_shipping = v_ship = 0,
           available_quantity = v_avail,
           active = v_active,
           last_scanned_at = now(),
           raw = coalesce(v_r -> 'raw', raw)
     where id = v_offer.id;

    for v_cat in
      select * from public.totem_catalog
       where company_id = p_company_id
         and fulfillment_type = 'dropshipping'
         and (supplier_external_id = v_offer.external_id or sourcing_offer_id = v_offer.id)
       for update
    loop
      v_total := round(v_cost + v_ship, 2);
      v_markup := coalesce(v_cat.markup_percent, 35);

      if not v_active then
        update public.totem_catalog
           set active = false,
               sync_alert = 'unavailable_paused',
               sync_alert_at = now(),
               cost_price = v_total,
               updated_at = now()
         where id = v_cat.id;
        v_paused := v_paused + 1;
        perform public.strype_emit_event(
          p_company_id, 'sourcing.item.paused', 'product', v_cat.id,
          jsonb_build_object('reason', 'unavailable', 'offer_external_id', v_offer.external_id)
        );
      elsif v_cat.auto_sync_price then
        v_denom := 1 - (v_fee + least(v_markup, 90)) / 100;
        if v_denom > 0.05 then
          v_price := round(v_total / v_denom, 2);
          update public.totem_catalog
             set price = v_price,
                 cost_price = v_total,
                 active = true,
                 sync_alert = null,
                 sync_alert_at = null,
                 last_price_sync_at = now(),
                 updated_at = now()
           where id = v_cat.id;
          v_repriced := v_repriced + 1;
        end if;
      else
        v_margin := case when v_cat.price > 0
          then round((v_cat.price - (v_cat.price * v_fee / 100) - v_total) / v_cat.price * 100, 2)
          else -100 end;
        if v_margin <= 0 then
          update public.totem_catalog
             set active = false,
                 cost_price = v_total,
                 sync_alert = 'negative_margin_paused',
                 sync_alert_at = now(),
                 updated_at = now()
           where id = v_cat.id;
          v_paused := v_paused + 1;
          perform public.strype_emit_event(
            p_company_id, 'sourcing.item.paused', 'product', v_cat.id,
            jsonb_build_object(
              'reason', 'negative_margin', 'offer_external_id', v_offer.external_id,
              'cost_price', v_cost, 'shipping_cost', v_ship, 'price', v_cat.price,
              'margin_percent', v_margin
            )
          );
        elsif v_margin + 0.005 < v_markup then
          update public.totem_catalog
             set cost_price = v_total,
                 sync_alert = 'margin_compressed',
                 sync_alert_at = now(),
                 updated_at = now()
           where id = v_cat.id;
          v_alerts := v_alerts + 1;
          perform public.strype_emit_event(
            p_company_id, 'sourcing.price.alert', 'product', v_cat.id,
            jsonb_build_object(
              'offer_external_id', v_offer.external_id,
              'cost_price', v_cost, 'shipping_cost', v_ship,
              'price', v_cat.price, 'margin_percent', v_margin,
              'target_margin', v_markup
            )
          );
        else
          update public.totem_catalog
             set cost_price = v_total, updated_at = now()
           where id = v_cat.id;
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object(
    'checked', v_checked,
    'changed', v_changed,
    'repriced', v_repriced,
    'alerts', v_alerts,
    'paused', v_paused
  );
end;
$$;

-- Sincronização sandbox (fallback local): simula variação de custo/disponibilidade.
create or replace function public.sourcing_sandbox_sync(p_company_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_candidates jsonb;
  v_c jsonb;
  v_results jsonb := '[]'::jsonb;
  v_h bigint;
  v_h2 bigint;
  v_mult numeric;
  v_avail int;
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id, array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para sincronizar preços';
  end if;

  v_candidates := public.sourcing_sync_candidates(p_company_id);
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    v_h := ('x' || substr(md5((v_c ->> 'external_id') || ':' || current_date::text), 1, 7))::bit(28)::bigint;
    v_h2 := ('x' || substr(md5((v_c ->> 'external_id') || ':avail:' || current_date::text), 1, 7))::bit(28)::bigint;
    v_mult := case when v_h % 3 = 0 then 1.18 when v_h % 5 = 0 then 0.95 else 1 end;
    v_avail := case when v_h2 % 13 = 0 then 0
                    else coalesce((v_c ->> 'available_quantity')::int, 10) end;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'offer_id', v_c ->> 'offer_id',
      'external_id', v_c ->> 'external_id',
      'cost_price', round(coalesce((v_c ->> 'cost_price')::numeric, 0) * v_mult, 2),
      'shipping_cost', coalesce((v_c ->> 'shipping_cost')::numeric, 0),
      'available_quantity', v_avail
    ));
  end loop;

  return public.sourcing_apply_price_sync(p_company_id, v_results);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. CRUZAMENTO AUTOMÁTICO: STRYPE APROVADO -> DROPSHIPPING -> LOGÍSTICA
-- ---------------------------------------------------------------------------
create or replace function public.dropship_on_transaction_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_cat public.totem_catalog%rowtype;
  v_offer public.sourcing_offers%rowtype;
  v_ftype text;
  v_supplier_id uuid;
  v_supplier_ext text;
  v_cost numeric(14, 2);
  v_qty numeric;
  v_sale numeric;
  v_key text;
  v_groups jsonb := '{}'::jsonb;
  v_group jsonb;
  v_total_cost numeric(14, 2) := 0;
  v_reserve numeric(14, 2);
  v_ship public.shipments%rowtype;
  v_zone record;
  v_cep text;
  v_code text;
  v_order_id uuid;
  v_fee_share numeric(14, 2);
  v_group_uuid uuid;
  v_supplier_name text;
  v_offer_id uuid;
  v_offer_url text;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    for v_item in select value from jsonb_array_elements(coalesce(new.metadata -> 'items', '[]'::jsonb)) loop
      v_cat := null;
      v_offer := null;
      v_offer_id := null;
      v_offer_url := null;
      if (v_item ->> 'id') is not null then
        begin
          select * into v_cat from public.totem_catalog
           where id = (v_item ->> 'id')::uuid and company_id = new.company_id;
        exception when others then
          v_cat := null;
        end;
      end if;

      v_ftype := coalesce(nullif(v_item ->> 'fulfillment_type', ''), v_cat.fulfillment_type, 'local');
      if v_ftype <> 'dropshipping' then
        continue;
      end if;

      v_supplier_id := nullif(coalesce(
        nullif(v_item ->> 'supplier_id', ''),
        v_cat.supplier_id::text,
        ''
      ), '')::uuid;
      v_supplier_ext := coalesce(
        nullif(v_item ->> 'supplier_external_id', ''),
        v_cat.supplier_external_id
      );
      v_cost := coalesce(
        nullif(v_item ->> 'cost_price', '')::numeric,
        v_cat.cost_price,
        0
      );

      if v_supplier_ext is not null then
        select * into v_offer from public.sourcing_offers
         where company_id = new.company_id and external_id = v_supplier_ext
         limit 1;
        if found then
          v_offer_id := v_offer.id;
          v_offer_url := v_offer.permalink;
          v_supplier_id := coalesce(v_supplier_id, v_offer.supplier_id);
          if v_cat.cost_price is null and coalesce(v_item ->> 'cost_price', '') = '' then
            v_cost := v_offer.cost_price;
          end if;
        end if;
      end if;
      v_cost := greatest(coalesce(v_cost, 0), 0);
      v_qty := greatest(coalesce((v_item ->> 'quantity')::numeric, 1), 1);
      v_sale := round(coalesce((v_item ->> 'unit_price')::numeric, 0) * v_qty, 2);
      v_key := coalesce(v_supplier_id::text, v_supplier_ext, 'manual');

      v_group := coalesce(v_groups -> v_key, jsonb_build_object(
        'supplier_id', v_supplier_id,
        'supplier_external_id', v_supplier_ext,
        'offer_id', v_offer_id,
        'offer_url', coalesce(v_offer_url, v_item ->> 'offer_url'),
        'item_name', coalesce(v_item ->> 'name', 'Item dropshipping'),
        'quantity', 0,
        'cost', 0,
        'sale', 0
      ));
      v_group := jsonb_set(v_group, '{quantity}',
        to_jsonb(coalesce((v_group ->> 'quantity')::numeric, 0) + v_qty));
      v_group := jsonb_set(v_group, '{cost}',
        to_jsonb(round(coalesce((v_group ->> 'cost')::numeric, 0) + v_cost * v_qty, 2)));
      v_group := jsonb_set(v_group, '{sale}',
        to_jsonb(round(coalesce((v_group ->> 'sale')::numeric, 0) + v_sale, 2)));
      v_groups := jsonb_set(v_groups, array[v_key], v_group, true);
    end loop;

    if v_groups = '{}'::jsonb then
      return new;
    end if;

    select coalesce(sum((value ->> 'cost')::numeric), 0)
      into v_total_cost
      from jsonb_each(v_groups);

    -- Expedição (Logística): garante o shipment da transação antes dos demais gatilhos
    select * into v_ship from public.shipments where transaction_id = new.id;
    if not found then
      v_cep := public.logistics_normalize_cep(new.customer_cep);
      select * into v_zone
        from public.logistics_resolve_zone(new.company_id, new.customer_cep)
        limit 1;
      v_code := 'EXP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      insert into public.shipments (
        company_id, transaction_id, code, status, recipient_name, recipient_phone,
        address, cep, zone_id, zone_name, shipping_fee, order_total
      ) values (
        new.company_id, new.id, v_code, 'pago', new.customer_name, new.customer_phone,
        new.shipping_address, nullif(v_cep, ''), v_zone.zone_id, v_zone.zone_name,
        coalesce(v_zone.fee, 0), new.amount
      )
      on conflict (transaction_id) do nothing;
      select * into v_ship from public.shipments where transaction_id = new.id;
    end if;

    -- Split triplo: separa a reserva do custo do fornecedor do líquido da empresa
    v_reserve := least(v_total_cost, greatest(new.net_amount, 0));
    if v_reserve > 0 then
      v_group_uuid := gen_random_uuid();
      perform public.strype_ledger_post(
        new.company_id, new.account_id, v_group_uuid, 'debit', 'company_pending', v_reserve,
        'Reserva de custo do fornecedor ' || new.code,
        'transaction', new.id,
        jsonb_build_object('event', 'supplier_payable_reserved', 'full_cost', v_total_cost),
        auth.uid()
      );
      perform public.strype_ledger_post(
        new.company_id, new.account_id, v_group_uuid, 'credit', 'supplier_payable', v_reserve,
        'Custo a pagar ao fornecedor ' || new.code,
        'transaction', new.id,
        jsonb_build_object('event', 'supplier_payable_reserved', 'full_cost', v_total_cost),
        auth.uid()
      );
      -- O UPDATE da transação dispara este gatilho antes de strype_confirm_charge
      -- inserir o split; então criamos o split já no formato triplo. O insert
      -- posterior do núcleo usa ON CONFLICT DO NOTHING e preserva estes valores.
      insert into public.strype_splits (
        company_id, transaction_id, account_id, gross_amount, platform_fee_percent,
        platform_amount, company_amount, supplier_amount, fulfillment_type, status
      ) values (
        new.company_id, new.id, new.account_id, new.amount, new.platform_fee_percent,
        new.fee_amount, round(new.net_amount - v_reserve, 2), v_reserve, 'dropshipping', 'pending'
      )
      on conflict (transaction_id) do update
        set supplier_amount = excluded.supplier_amount,
            company_amount = excluded.company_amount,
            fulfillment_type = excluded.fulfillment_type;
    end if;

    if v_reserve < v_total_cost then
      perform public.strype_emit_event(
        new.company_id, 'dropship.margin_negative', 'transaction', new.id,
        jsonb_build_object('supplier_cost', v_total_cost, 'reserved', v_reserve, 'net_amount', new.net_amount)
      );
    end if;

    for v_key, v_group in select key, value from jsonb_each(v_groups) loop
      v_supplier_id := nullif(v_group ->> 'supplier_id', '')::uuid;
      v_supplier_name := null;
      if v_supplier_id is not null then
        select name into v_supplier_name from public.suppliers where id = v_supplier_id;
      end if;
      v_sale := coalesce((v_group ->> 'sale')::numeric, 0);
      v_fee_share := case when new.amount > 0
        then round(new.fee_amount * v_sale / new.amount, 2) else 0 end;
      v_offer_id := nullif(v_group ->> 'offer_id', '')::uuid;

      insert into public.dropship_orders (
        company_id, transaction_id, shipment_id, supplier_id, supplier_key,
        supplier_name, supplier_external_id, offer_id, offer_url, item_name,
        quantity, cost_amount, sale_amount, fee_amount, profit_amount, status,
        customer_name, customer_phone, customer_cep, customer_address
      ) values (
        new.company_id, new.id, v_ship.id, v_supplier_id, v_key,
        coalesce(v_supplier_name, 'Fornecedor'),
        v_group ->> 'supplier_external_id', v_offer_id, v_group ->> 'offer_url',
        v_group ->> 'item_name',
        greatest(coalesce((v_group ->> 'quantity')::int, 1), 1),
        coalesce((v_group ->> 'cost')::numeric, 0),
        v_sale, v_fee_share,
        round(v_sale - v_fee_share - coalesce((v_group ->> 'cost')::numeric, 0), 2),
        'pending_purchase',
        new.customer_name, new.customer_phone, new.customer_cep, new.shipping_address
      )
      on conflict (transaction_id, supplier_key) do nothing
      returning id into v_order_id;

      perform public.strype_emit_event(
        new.company_id, 'dropship.order.created', 'dropship_order',
        coalesce(v_order_id, gen_random_uuid()),
        jsonb_build_object(
          'transaction_id', new.id,
          'supplier', coalesce(v_supplier_name, 'Fornecedor'),
          'supplier_external_id', v_group ->> 'supplier_external_id',
          'cost_amount', coalesce((v_group ->> 'cost')::numeric, 0),
          'sale_amount', v_sale,
          'offer_url', v_group ->> 'offer_url',
          'shipment_id', v_ship.id
        )
      );
    end loop;

    update public.shipments
       set notes = coalesce(nullif(notes, '') || ' · ', '') || 'Dropshipping: comprar no fornecedor'
     where id = v_ship.id and coalesce(notes, '') not like '%Dropshipping%';
  elsif new.status = 'refunded' and old.status is distinct from 'refunded' then
    update public.dropship_orders
       set status = 'cancelled', updated_at = now()
     where transaction_id = new.id and status not in ('delivered', 'cancelled');
  end if;
  return new;
end;
$$;

drop trigger if exists dropship_transactions_status on public.strype_transactions;
create trigger dropship_transactions_status
  after update of status on public.strype_transactions
  for each row execute function public.dropship_on_transaction_status();

-- ---------------------------------------------------------------------------
-- 7. TOTEM/CATÁLOGO: snapshot com fulfillment_type + sem baixa de estoque
--    para itens dropshipping
-- ---------------------------------------------------------------------------
create or replace function public.totem_get_store(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_settings public.totem_settings%rowtype;
  v_catalog jsonb;
begin
  select * into v_company from public.companies where slug = lower(trim(p_slug));
  if not found then
    raise exception 'Totem não encontrado';
  end if;

  select * into v_settings from public.totem_settings where company_id = v_company.id;
  if not found then
    v_settings.company_id := v_company.id;
    v_settings.enabled := true;
    v_settings.auto_reset_seconds := 12;
    v_settings.kiosk_mode := true;
  end if;
  if not v_settings.enabled then
    raise exception 'Totem desativado para esta empresa';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'category', c.category,
      'description', c.description,
      'price', c.price,
      'image_url', c.image_url,
      'addons', c.addons,
      'has_stock', coalesce(array_length(c.stock_item_ids, 1), 0) > 0,
      'allow_note', c.allow_note,
      'sort_order', c.sort_order,
      'fulfillment_type', c.fulfillment_type
    ) order by c.sort_order, c.name
  ), '[]'::jsonb)
  into v_catalog
  from public.totem_catalog c
  where c.company_id = v_company.id and c.active = true;

  return jsonb_build_object(
    'company', jsonb_build_object(
      'id', v_company.id,
      'name', v_company.name,
      'slug', v_company.slug,
      'segment', v_company.segment,
      'logo_url', v_company.logo_url,
      'primary_color', v_company.primary_color,
      'secondary_color', v_company.secondary_color,
      'accent_color', v_company.accent_color,
      'welcome_video_url', v_company.welcome_video_url
    ),
    'settings', jsonb_build_object(
      'auto_reset_seconds', v_settings.auto_reset_seconds,
      'welcome_title', v_settings.welcome_title,
      'welcome_subtitle', v_settings.welcome_subtitle,
      'kiosk_mode', v_settings.kiosk_mode
    ),
    'catalog', v_catalog
  );
end;
$$;

create or replace function public.totem_create_order(
  p_slug text,
  p_items jsonb,
  p_fulfillment text default 'retirada',
  p_customer_name text default null,
  p_customer_cep text default null,
  p_shipping_address text default null,
  p_notes text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_account public.strype_accounts%rowtype;
  v_tx public.strype_transactions%rowtype;
  v_item jsonb;
  v_catalog public.totem_catalog%rowtype;
  v_snapshot jsonb := '[]'::jsonb;
  v_addon jsonb;
  v_unit numeric(12, 2);
  v_total numeric(12, 2) := 0;
  v_fee numeric(14, 2);
  v_code text;
  v_pix text;
  v_key text;
  v_fulfillment text := case when p_fulfillment = 'entrega' then 'entrega' else 'retirada' end;
  v_has_dropship boolean := false;
begin
  select * into v_company from public.companies where slug = lower(trim(p_slug));
  if not found then
    raise exception 'Totem não encontrado';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Carrinho vazio';
  end if;

  v_key := nullif(trim(coalesce(p_idempotency_key, '')), '');
  if v_key is null then
    v_key := gen_random_uuid()::text;
  end if;
  v_key := 'totem-' || v_key;

  select * into v_tx from public.strype_transactions
   where company_id = v_company.id and idempotency_key = v_key;
  if found then
    return public.strype_transaction_json(v_tx);
  end if;

  select * into v_account from public.strype_accounts where company_id = v_company.id;
  if not found then
    insert into public.strype_accounts (company_id) values (v_company.id)
    returning * into v_account;
  end if;
  if v_account.status <> 'active' then
    raise exception 'Conta Strype suspensa';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    select * into v_catalog
      from public.totem_catalog
     where id = (v_item ->> 'id')::uuid
       and company_id = v_company.id
       and active = true;
    if not found then
      raise exception 'Item do catálogo inválido ou inativo';
    end if;

    v_unit := coalesce(v_catalog.price, 0);
    for v_addon in select value from jsonb_array_elements(coalesce(v_item -> 'addons', '[]'::jsonb)) loop
      v_unit := v_unit + coalesce((v_addon ->> 'price')::numeric, 0);
    end loop;

    if v_catalog.fulfillment_type = 'dropshipping' then
      v_has_dropship := true;
    end if;

    v_snapshot := v_snapshot || jsonb_build_object(
      'id', v_catalog.id,
      'name', v_catalog.name,
      'category', v_catalog.category,
      'quantity', coalesce((v_item ->> 'quantity')::numeric, 1),
      'unit_price', v_unit,
      'addons', coalesce(v_item -> 'addons', '[]'::jsonb),
      'note', nullif(trim(coalesce(v_item ->> 'note', '')), ''),
      'stock_item_ids', to_jsonb(v_catalog.stock_item_ids),
      'fulfillment_type', v_catalog.fulfillment_type,
      'supplier_id', v_catalog.supplier_id,
      'supplier_external_id', v_catalog.supplier_external_id,
      'cost_price', v_catalog.cost_price
    );
    v_total := v_total + v_unit * coalesce((v_item ->> 'quantity')::numeric, 1);
  end loop;

  if v_has_dropship then
    v_fulfillment := 'entrega';
  end if;

  if v_total <= 0 then
    raise exception 'Valor do pedido inválido';
  end if;
  v_total := round(v_total, 2);
  v_fee := round(v_total * v_account.platform_fee_percent / 100, 2);

  v_code := 'STX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  v_pix := public.strype_pix_payload(
    coalesce(nullif(v_account.pix_key, ''), 'strype+' || left(v_company.id::text, 8) || '@sandbox.strype'),
    v_company.name,
    'SAO PAULO',
    v_total,
    replace(v_code, '-', '')
  );

  begin
    insert into public.strype_transactions (
      company_id, account_id, code, status, method, amount, platform_fee_percent,
      fee_amount, net_amount, description, customer_name, customer_cep,
      shipping_address, idempotency_key, pix_code, pix_expires_at, provider,
      metadata
    ) values (
      v_company.id, v_account.id, v_code, 'created', 'pix', v_total,
      v_account.platform_fee_percent, v_fee, v_total - v_fee,
      'Pedido Totem · ' || v_company.name,
      nullif(trim(coalesce(p_customer_name, '')), ''),
      nullif(public.logistics_normalize_cep(p_customer_cep), ''),
      nullif(trim(coalesce(p_shipping_address, '')), ''),
      v_key, v_pix, now() + interval '30 minutes', v_account.provider,
      jsonb_build_object(
        'source', 'totem',
        'fulfillment', v_fulfillment,
        'notes', nullif(trim(coalesce(p_notes, '')), ''),
        'items', v_snapshot
      )
    )
    returning * into v_tx;
  exception when unique_violation then
    select * into v_tx from public.strype_transactions
     where company_id = v_company.id and idempotency_key = v_key;
  end;

  return public.strype_transaction_json(v_tx);
end;
$$;

-- Cadeia do totem: não baixa estoque local de itens dropshipping.
create or replace function public.totem_on_strype_approved()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source text;
  v_company public.companies%rowtype;
  v_order public.totem_orders%rowtype;
  v_item jsonb;
  v_sid text;
  v_op_code text;
  v_pdv_id uuid;
  v_lanch_id uuid;
  v_operation text;
  v_ftype text;
  v_cat public.totem_catalog%rowtype;
  v_has_dropship boolean := false;
  v_local_items jsonb := '[]'::jsonb;
begin
  v_source := new.metadata ->> 'source';
  if v_source is distinct from 'totem' then
    return new;
  end if;

  if new.status = 'approved' and old.status is distinct from 'approved' then
    select * into v_company from public.companies where id = new.company_id;

    -- Classifica itens: dropshipping não consome estoque físico local.
    for v_item in select value from jsonb_array_elements(coalesce(new.metadata -> 'items', '[]'::jsonb)) loop
      v_cat := null;
      if (v_item ->> 'id') is not null then
        begin
          select * into v_cat from public.totem_catalog
           where id = (v_item ->> 'id')::uuid and company_id = new.company_id;
        exception when others then
          v_cat := null;
        end;
      end if;
      v_ftype := coalesce(nullif(v_item ->> 'fulfillment_type', ''), v_cat.fulfillment_type, 'local');
      if v_ftype = 'dropshipping' then
        v_has_dropship := true;
      else
        v_local_items := v_local_items || jsonb_build_array(v_item);
      end if;
    end loop;

    v_operation := case
      when v_has_dropship and jsonb_array_length(v_local_items) = 0 then 'expedicao'
      when v_company.segment = 'alimentacao' then 'lanchonete'
      else 'pdv' end;

    v_op_code := 'TOT-' || upper(substr(replace(new.code, '-', ''), 1, 10));
    insert into public.totem_orders (
      company_id, transaction_id, checkout_token, code, pickup_code, status,
      fulfillment, customer_name, customer_cep, items, subtotal, total,
      notes, operation, paid_at
    ) values (
      new.company_id, new.id, new.checkout_token, v_op_code,
      public.totem_generate_pickup_code(new.company_id), 'pago',
      case when v_has_dropship then 'entrega' else coalesce(new.metadata ->> 'fulfillment', 'retirada') end,
      new.customer_name, new.customer_cep,
      coalesce(new.metadata -> 'items', '[]'::jsonb), new.amount, new.amount,
      nullif(new.metadata ->> 'notes', ''),
      v_operation,
      now()
    )
    on conflict (transaction_id) do update
      set status = 'pago', paid_at = coalesce(public.totem_orders.paid_at, now())
    returning * into v_order;

    -- Estoque: somente itens locais (dropshipping não baixa estoque físico)
    for v_item in select value from jsonb_array_elements(v_local_items) loop
      for v_sid in select value from jsonb_array_elements_text(coalesce(v_item -> 'stock_item_ids', '[]'::jsonb)) loop
        perform public.totem_deduct_stock(
          new.company_id, v_sid::uuid,
          coalesce((v_item ->> 'quantity')::numeric, 1),
          'totem_order', v_order.id,
          'Venda Totem ' || v_order.code || ' · ' || coalesce(v_item ->> 'name', 'item')
        );
      end loop;
    end loop;

    -- Fila operacional: cozinha/PDV apenas se houver itens locais
    if jsonb_array_length(v_local_items) > 0 then
      if v_operation = 'lanchonete' then
        insert into public.lanchonete_orders (company_id, code, status, customer_name, total)
        values (new.company_id, v_order.code, 'em_preparo', v_order.customer_name, v_order.total)
        on conflict (company_id, code) do nothing
        returning id into v_lanch_id;

        for v_item in select value from jsonb_array_elements(v_local_items) loop
          insert into public.lanchonete_order_items (
            company_id, order_id, product_name, quantity, unit_price, notes
          ) values (
            new.company_id, v_lanch_id, coalesce(v_item ->> 'name', 'Item'),
            coalesce((v_item ->> 'quantity')::numeric, 1),
            coalesce((v_item ->> 'unit_price')::numeric, 0),
            v_item ->> 'note'
          );
        end loop;

        update public.totem_orders set operation_ref_id = v_lanch_id, operation = 'lanchonete'
         where id = v_order.id;
      else
        insert into public.pdv_orders (company_id, code, status, customer_name, total)
        values (new.company_id, v_order.code, 'em_preparo', v_order.customer_name, v_order.total)
        on conflict (company_id, code) do nothing
        returning id into v_pdv_id;

        for v_item in select value from jsonb_array_elements(v_local_items) loop
          insert into public.pdv_order_items (
            company_id, order_id, item_name, quantity, unit_price, notes
          ) values (
            new.company_id, v_pdv_id, coalesce(v_item ->> 'name', 'Item'),
            coalesce((v_item ->> 'quantity')::numeric, 1),
            coalesce((v_item ->> 'unit_price')::numeric, 0),
            v_item ->> 'note'
          );
        end loop;

        update public.totem_orders set operation_ref_id = v_pdv_id, operation = 'pdv'
         where id = v_order.id;
      end if;
    end if;

    if v_has_dropship then
      update public.totem_orders
         set fulfillment = 'entrega',
             operation = case when jsonb_array_length(v_local_items) = 0 then 'expedicao' else operation end
       where id = v_order.id;
    elsif v_order.fulfillment = 'entrega' then
      update public.totem_orders set operation = 'expedicao' where id = v_order.id;
    end if;

    perform public.strype_emit_event(
      new.company_id, 'totem.order.paid', 'totem_order', v_order.id,
      jsonb_build_object(
        'order_code', v_order.code,
        'pickup_code', v_order.pickup_code,
        'total', v_order.total,
        'operation', v_operation,
        'fulfillment', case when v_has_dropship then 'entrega' else v_order.fulfillment end,
        'dropshipping', v_has_dropship
      )
    );
    perform public.strype_emit_event(
      new.company_id, 'totem.order.operational', 'totem_order', v_order.id,
      jsonb_build_object('status', 'em_preparo', 'operation', v_operation)
    );
  elsif new.status = 'refunded' and old.status is distinct from 'refunded' then
    update public.totem_orders set status = 'cancelado', updated_at = now()
     where transaction_id = new.id;

    select * into v_order from public.totem_orders where transaction_id = new.id;
    if found then
      if v_order.operation = 'lanchonete' then
        update public.lanchonete_orders set status = 'cancelado'
         where id = v_order.operation_ref_id;
      elsif v_order.operation = 'pdv' then
        update public.pdv_orders set status = 'cancelado'
         where id = v_order.operation_ref_id;
      end if;
      for v_item in select value from jsonb_array_elements(v_order.items) loop
        v_cat := null;
        if (v_item ->> 'id') is not null then
          begin
            select * into v_cat from public.totem_catalog
             where id = (v_item ->> 'id')::uuid and company_id = new.company_id;
          exception when others then
            v_cat := null;
          end;
        end if;
        v_ftype := coalesce(nullif(v_item ->> 'fulfillment_type', ''), v_cat.fulfillment_type, 'local');
        if v_ftype = 'dropshipping' then
          continue;
        end if;
        for v_sid in select value from jsonb_array_elements_text(coalesce(v_item -> 'stock_item_ids', '[]'::jsonb)) loop
          insert into public.stock_movements (
            company_id, item_id, type, quantity, reason, reference_type, reference_id
          ) values (
            new.company_id, v_sid::uuid, 'entrada',
            coalesce((v_item ->> 'quantity')::numeric, 1),
            'Estorno Totem ' || v_order.code, 'totem_refund', v_order.id
          );
          update public.stock_items
             set current_stock = current_stock + coalesce((v_item ->> 'quantity')::numeric, 1),
                 updated_at = now()
           where id = v_sid::uuid and company_id = new.company_id;
        end loop;
      end loop;
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. RPCs OPERACIONAIS DE DROPSHIPPING
-- ---------------------------------------------------------------------------
create or replace function public.dropship_update_order(
  p_order_id uuid,
  p_status text,
  p_tracking_code text default null,
  p_carrier text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.dropship_orders%rowtype;
begin
  if p_status not in (
    'pending_purchase', 'ordered_at_supplier', 'shipped', 'delivered', 'issue', 'cancelled'
  ) then
    raise exception 'Status de dropshipping inválido';
  end if;
  select * into v_order from public.dropship_orders where id = p_order_id for update;
  if not found then
    raise exception 'Pedido de dropshipping não encontrado';
  end if;
  if auth.uid() is null or not public.has_company_role(
    v_order.company_id, array['admin', 'gestor', 'operador']::public.app_role[]
  ) then
    raise exception 'Sem permissão para operar pedidos de dropshipping';
  end if;
  if v_order.status in ('delivered', 'cancelled') and p_status <> v_order.status then
    raise exception 'Pedido de dropshipping já finalizado';
  end if;

  update public.dropship_orders
     set status = p_status,
         tracking_code = coalesce(nullif(trim(coalesce(p_tracking_code, '')), ''), tracking_code),
         carrier = coalesce(nullif(trim(coalesce(p_carrier, '')), ''), carrier),
         notes = coalesce(nullif(trim(coalesce(p_notes, '')), ''), notes),
         ordered_at = case when p_status = 'ordered_at_supplier' then coalesce(ordered_at, now()) else ordered_at end,
         shipped_at = case when p_status = 'shipped' then coalesce(shipped_at, now()) else shipped_at end,
         delivered_at = case when p_status = 'delivered' then coalesce(delivered_at, now()) else delivered_at end,
         updated_at = now()
   where id = v_order.id
  returning * into v_order;

  if p_status = 'shipped' and v_order.shipment_id is not null then
    update public.shipments
       set tracking_code = coalesce(v_order.tracking_code, tracking_code),
           status = case when status in ('pago', 'em_separacao') then 'em_rota' else status end,
           dispatched_at = coalesce(dispatched_at, now()),
           updated_at = now()
     where id = v_order.shipment_id;
  elsif p_status = 'delivered' and v_order.shipment_id is not null then
    update public.shipments
       set tracking_code = coalesce(v_order.tracking_code, tracking_code),
           status = 'entregue',
           delivered_at = coalesce(delivered_at, now()),
           updated_at = now()
     where id = v_order.shipment_id;
  end if;

  perform public.strype_emit_event(
    v_order.company_id, 'dropship.order.' || p_status, 'dropship_order', v_order.id,
    jsonb_build_object(
      'status', v_order.status,
      'tracking_code', v_order.tracking_code,
      'supplier', v_order.supplier_name,
      'transaction_id', v_order.transaction_id
    )
  );

  return jsonb_build_object(
    'id', v_order.id,
    'status', v_order.status,
    'tracking_code', v_order.tracking_code,
    'carrier', v_order.carrier,
    'shipment_id', v_order.shipment_id,
    'profit_amount', v_order.profit_amount
  );
end;
$$;

-- Vincula o código de rastreio do fornecedor ao pedido e à expedição (Logística).
create or replace function public.dropship_set_tracking(
  p_order_id uuid,
  p_tracking_code text,
  p_carrier text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.dropship_orders%rowtype;
  v_tracking text := nullif(trim(coalesce(p_tracking_code, '')), '');
begin
  select * into v_order from public.dropship_orders where id = p_order_id for update;
  if not found then
    raise exception 'Pedido de dropshipping não encontrado';
  end if;
  if auth.uid() is null or not public.has_company_role(
    v_order.company_id, array['admin', 'gestor', 'operador']::public.app_role[]
  ) then
    raise exception 'Sem permissão para vincular rastreio';
  end if;
  if v_tracking is null then
    raise exception 'Informe o código de rastreio';
  end if;

  update public.dropship_orders
     set tracking_code = v_tracking,
         carrier = coalesce(nullif(trim(coalesce(p_carrier, '')), ''), carrier),
         updated_at = now()
   where id = v_order.id
  returning * into v_order;

  if v_order.shipment_id is not null then
    update public.shipments
       set tracking_code = v_tracking,
           updated_at = now()
     where id = v_order.shipment_id;
  end if;

  perform public.strype_emit_event(
    v_order.company_id, 'dropship.order.tracking', 'dropship_order', v_order.id,
    jsonb_build_object('tracking_code', v_tracking, 'carrier', v_order.carrier)
  );

  return jsonb_build_object(
    'id', v_order.id,
    'tracking_code', v_order.tracking_code,
    'carrier', v_order.carrier,
    'shipment_id', v_order.shipment_id
  );
end;
$$;

-- Libera o custo reservado ao fornecedor (debita supplier_payable / credita clearing).
create or replace function public.dropship_pay_supplier(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.dropship_orders%rowtype;
  v_group uuid;
begin
  select * into v_order from public.dropship_orders where id = p_order_id for update;
  if not found then
    raise exception 'Pedido de dropshipping não encontrado';
  end if;
  if auth.uid() is null or not public.has_company_role(
    v_order.company_id, array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para pagar fornecedores';
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'Pedido cancelado';
  end if;
  if v_order.supplier_paid_at is not null then
    return jsonb_build_object('id', v_order.id, 'supplier_paid_at', v_order.supplier_paid_at);
  end if;
  if v_order.cost_amount <= 0 then
    raise exception 'Pedido sem custo de fornecedor';
  end if;

  v_group := gen_random_uuid();
  perform public.strype_ledger_post(
    v_order.company_id,
    (select id from public.strype_accounts where company_id = v_order.company_id),
    v_group, 'debit', 'supplier_payable', v_order.cost_amount,
    'Pagamento ao fornecedor ' || coalesce(v_order.supplier_name, '') || ' · ' || coalesce(v_order.item_name, ''),
    'dropship_order', v_order.id,
    jsonb_build_object('event', 'supplier_paid', 'supplier_id', v_order.supplier_id),
    auth.uid()
  );
  perform public.strype_ledger_post(
    v_order.company_id,
    (select id from public.strype_accounts where company_id = v_order.company_id),
    v_group, 'credit', 'clearing', v_order.cost_amount,
    'Saída de clearing para fornecedor · ' || coalesce(v_order.item_name, ''),
    'dropship_order', v_order.id,
    jsonb_build_object('event', 'supplier_paid'),
    auth.uid()
  );

  update public.dropship_orders
     set supplier_paid_at = now(),
         status = case when status = 'pending_purchase' then 'ordered_at_supplier' else status end,
         ordered_at = coalesce(ordered_at, now()),
         updated_at = now()
   where id = v_order.id
  returning * into v_order;

  perform public.strype_emit_event(
    v_order.company_id, 'dropship.supplier.paid', 'dropship_order', v_order.id,
    jsonb_build_object('cost_amount', v_order.cost_amount, 'supplier', v_order.supplier_name)
  );

  return jsonb_build_object(
    'id', v_order.id,
    'status', v_order.status,
    'supplier_paid_at', v_order.supplier_paid_at
  );
end;
$$;

create or replace function public.list_dropship_orders(p_company_id uuid, p_limit int default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'company_id', d.company_id,
    'transaction_id', d.transaction_id,
    'shipment_id', d.shipment_id,
    'shipment_code', s.code,
    'shipment_status', s.status,
    'supplier_id', d.supplier_id,
    'supplier_name', coalesce(sup.name, d.supplier_name),
    'supplier_external_id', d.supplier_external_id,
    'offer_id', d.offer_id,
    'offer_url', coalesce(d.offer_url, o.permalink),
    'item_name', d.item_name,
    'quantity', d.quantity,
    'cost_amount', d.cost_amount,
    'sale_amount', d.sale_amount,
    'fee_amount', d.fee_amount,
    'profit_amount', d.profit_amount,
    'status', d.status,
    'tracking_code', coalesce(d.tracking_code, s.tracking_code),
    'carrier', d.carrier,
    'customer_name', d.customer_name,
    'customer_phone', d.customer_phone,
    'customer_cep', d.customer_cep,
    'customer_address', d.customer_address,
    'notes', d.notes,
    'supplier_paid_at', d.supplier_paid_at,
    'ordered_at', d.ordered_at,
    'shipped_at', d.shipped_at,
    'delivered_at', d.delivered_at,
    'created_at', d.created_at
  ) order by d.created_at desc), '[]'::jsonb)
  into v_result
  from (
    select * from public.dropship_orders
     where company_id = p_company_id
     order by created_at desc
     limit greatest(1, least(coalesce(p_limit, 100), 300))
  ) d
  left join public.shipments s on s.id = d.shipment_id
  left join public.suppliers sup on sup.id = d.supplier_id
  left join public.sourcing_offers o on o.id = d.offer_id;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- Dashboard: KPIs de dropshipping (pedidos em aberto, lucro do dia, fornecedor a pagar)
create or replace function public.get_dashboard_stats(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_base jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  v_base := jsonb_build_object(
    'stock_items', (select count(*) from public.stock_items where company_id = p_company_id and active = true),
    'low_stock', (select count(*) from public.stock_items where company_id = p_company_id and active = true and current_stock <= min_stock),
    'pending_requisitions', (select count(*) from public.requisitions where company_id = p_company_id and status = 'pendente'),
    'open_checklists', (select count(*) from public.checklist_runs where company_id = p_company_id and status <> 'concluido'),
    'open_orders', (select count(*) from public.lanchonete_orders where company_id = p_company_id and status not in ('entregue', 'cancelado')),
    'active_production', (select count(*) from public.caldeira_production where company_id = p_company_id and status not in ('pronto', 'entregue')),
    'open_pdv', (select count(*) from public.pdv_orders where company_id = p_company_id and status not in ('entregue', 'cancelado')),
    'generated_at', now()
  );

  return v_base || jsonb_build_object(
    'today_revenue', coalesce((
      select sum(amount) from public.strype_transactions
       where company_id = p_company_id and status = 'approved'
         and paid_at >= current_date
    ), 0),
    'today_sales', (
      select count(*) from public.strype_transactions
       where company_id = p_company_id and status = 'approved'
         and paid_at >= current_date
    ),
    'avg_ticket', coalesce((
      select avg(amount) from public.strype_transactions
       where company_id = p_company_id and status = 'approved'
         and paid_at >= current_date
    ), 0),
    'strype_available', coalesce((
      select available_balance from public.strype_accounts where company_id = p_company_id
    ), 0),
    'strype_pending', coalesce((
      select pending_balance from public.strype_accounts where company_id = p_company_id
    ), 0),
    'supplier_payable', coalesce((
      select supplier_payable_balance from public.strype_accounts where company_id = p_company_id
    ), 0),
    'totem_open', (
      select count(*) from public.totem_orders
       where company_id = p_company_id and status not in ('entregue', 'cancelado')
    ),
    'totem_ready', (
      select count(*) from public.totem_orders
       where company_id = p_company_id and status = 'pronto'
    ),
    'dropship_open', (
      select count(*) from public.dropship_orders
       where company_id = p_company_id
         and status in ('pending_purchase', 'ordered_at_supplier', 'shipped', 'issue')
    ),
    'dropship_profit_today', coalesce((
      select sum(profit_amount) from public.dropship_orders
       where company_id = p_company_id and created_at >= current_date
         and status not in ('cancelled')
    ), 0),
    'stock_turnover', coalesce((
      select count(*)::numeric / nullif(
        (select count(*) from public.stock_items where company_id = p_company_id and active = true), 0
      )
      from public.stock_movements
       where company_id = p_company_id and type = 'saida' and created_at >= current_date
    ), 0)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. REALTIME
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_tables text[] := array[
    'suppliers', 'sourcing_offers', 'dropship_orders', 'totem_catalog', 'shipments'
  ];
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
-- 10. GRANTS
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.suppliers, public.sourcing_offers, public.dropship_orders to authenticated;
grant select on public.products to authenticated;

grant execute on function public.sourcing_company_context(uuid) to authenticated;
grant execute on function public.sourcing_ensure_supplier(uuid, text, text, text, numeric, text) to authenticated;
grant execute on function public.sourcing_record_offers(uuid, jsonb) to authenticated;
grant execute on function public.sourcing_import_offer(uuid, jsonb, numeric, boolean) to authenticated;
grant execute on function public.sourcing_sandbox_search(uuid, text, int) to authenticated;
grant execute on function public.sourcing_sync_candidates(uuid) to authenticated;
grant execute on function public.sourcing_apply_price_sync(uuid, jsonb) to authenticated;
grant execute on function public.sourcing_sandbox_sync(uuid) to authenticated;
grant execute on function public.dropship_update_order(uuid, text, text, text, text) to authenticated;
grant execute on function public.dropship_pay_supplier(uuid) to authenticated;
grant execute on function public.dropship_set_tracking(uuid, text, text) to authenticated;
grant execute on function public.list_dropship_orders(uuid, int) to authenticated;

-- Fim 0008
