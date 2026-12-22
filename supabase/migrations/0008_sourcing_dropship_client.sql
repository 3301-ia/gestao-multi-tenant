-- ============================================================================
-- 0008 — Sourcing/Dropshipping no SaaS como cliente do conglomerado-server
-- O motor (busca, precificação, ordens, expedições) vive no conglomerado.
-- Aqui ficam apenas:
--   * expansão do catálogo (Totem/Checkout) com os campos de dropshipping,
--   * espelho local das ordens de dropshipping (Realtime + painel),
--   * snapshot do pedido do Totem com os campos de dropshipping.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Catálogo: campos de dropshipping
-- ---------------------------------------------------------------------------
alter table public.totem_catalog
  add column if not exists fulfillment_type text not null default 'local'
    check (fulfillment_type in ('local', 'dropshipping')),
  add column if not exists supplier_id uuid,
  add column if not exists supplier_external_id text,
  add column if not exists cost_price numeric(14, 2),
  add column if not exists markup_percent numeric(6, 2),
  add column if not exists auto_sync_price boolean not null default false,
  add column if not exists sync_alert text,
  add column if not exists sync_alert_at timestamptz,
  add column if not exists last_price_sync_at timestamptz,
  add column if not exists offer_url text,
  add column if not exists offer_origin text;

create index if not exists totem_catalog_dropship_idx
  on public.totem_catalog (company_id) where fulfillment_type = 'dropshipping';

-- ---------------------------------------------------------------------------
-- 2. Espelho local das ordens de dropshipping (alimentado por webhooks)
-- ---------------------------------------------------------------------------
create table if not exists public.dropship_orders (
  id uuid primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid,
  shipment_id uuid,
  shipment_code text,
  shipment_status text,
  supplier_id uuid,
  supplier_name text,
  supplier_external_id text,
  offer_id uuid,
  offer_url text,
  item_name text,
  quantity numeric(12, 2) not null default 1,
  cost_amount numeric(14, 2) not null default 0,
  sale_amount numeric(14, 2) not null default 0,
  fee_amount numeric(14, 2) not null default 0,
  profit_amount numeric(14, 2) not null default 0,
  status text not null default 'pending_purchase'
    check (status in ('pending_purchase', 'ordered_at_supplier', 'shipped', 'delivered', 'issue', 'cancelled')),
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
  updated_at timestamptz not null default now()
);
create index if not exists dropship_orders_company_idx on public.dropship_orders (company_id, created_at desc);
create index if not exists dropship_orders_tx_idx on public.dropship_orders (transaction_id);

drop trigger if exists dropship_orders_updated_at on public.dropship_orders;
create trigger dropship_orders_updated_at before update on public.dropship_orders
  for each row execute function public.set_updated_at();

alter table public.dropship_orders enable row level security;

drop policy if exists "dropship_orders_select_members" on public.dropship_orders;
create policy "dropship_orders_select_members"
  on public.dropship_orders for select to authenticated
  using (public.is_company_member(company_id));

revoke all on table public.dropship_orders from anon, authenticated;
grant select on table public.dropship_orders to authenticated;
grant all on table public.dropship_orders to service_role;

-- ---------------------------------------------------------------------------
-- 3. Totem: snapshot do pedido inclui dados de dropshipping
-- ---------------------------------------------------------------------------
create or replace function public.totem_prepare_order(
  p_slug text,
  p_items jsonb,
  p_fulfillment text default 'retirada',
  p_customer_name text default null,
  p_customer_cep text default null,
  p_shipping_address text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_item jsonb;
  v_addon jsonb;
  v_catalog public.totem_catalog%rowtype;
  v_snapshot jsonb := '[]'::jsonb;
  v_unit numeric(12, 2);
  v_total numeric(12, 2) := 0;
  v_fulfillment text := case when p_fulfillment = 'entrega' then 'entrega' else 'retirada' end;
begin
  select * into v_company from public.companies where slug = lower(trim(p_slug));
  if not found then
    raise exception 'Totem não encontrado';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Carrinho vazio';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    select * into v_catalog
      from public.totem_catalog
     where id = (v_item->>'id')::uuid
       and company_id = v_company.id
       and active = true;
    if not found then
      raise exception 'Item do catálogo inválido ou inativo';
    end if;

    v_unit := coalesce(v_catalog.price, 0);
    for v_addon in select value from jsonb_array_elements(coalesce(v_item->'addons', '[]'::jsonb)) loop
      v_unit := v_unit + coalesce((v_addon->>'price')::numeric, 0);
    end loop;

    v_snapshot := v_snapshot || jsonb_build_object(
      'id', v_catalog.id,
      'name', v_catalog.name,
      'category', v_catalog.category,
      'quantity', coalesce((v_item->>'quantity')::numeric, 1),
      'unit_price', v_unit,
      'addons', coalesce(v_item->'addons', '[]'::jsonb),
      'note', nullif(trim(coalesce(v_item->>'note', '')), ''),
      'stock_item_ids', to_jsonb(v_catalog.stock_item_ids),
      'fulfillment_type', v_catalog.fulfillment_type,
      'cost_price', coalesce(v_catalog.cost_price, 0),
      'supplier_id', v_catalog.supplier_id,
      'supplier_external_id', v_catalog.supplier_external_id,
      'offer_url', v_catalog.offer_url
    );
    v_total := v_total + v_unit * coalesce((v_item->>'quantity')::numeric, 1);
  end loop;

  if v_total <= 0 then
    raise exception 'Valor do pedido inválido';
  end if;

  return jsonb_build_object(
    'company_id', v_company.id,
    'company_name', v_company.name,
    'total', round(v_total, 2),
    'items', v_snapshot,
    'fulfillment', v_fulfillment,
    'customer_name', nullif(trim(coalesce(p_customer_name, '')), ''),
    'customer_cep', nullif(public.logistics_normalize_cep(p_customer_cep), ''),
    'shipping_address', nullif(trim(coalesce(p_shipping_address, '')), ''),
    'notes', nullif(trim(coalesce(p_notes, '')), '')
  );
end;
$$;

-- Pedido aprovado: itens de dropshipping não entram na fila de produção local
-- nem baixam estoque físico; seguem para a fila de expedição.
create or replace function public.totem_on_payment_approved(
  p_company_id uuid,
  p_transaction_id uuid,
  p_checkout_token uuid,
  p_code text,
  p_customer_name text,
  p_customer_cep text,
  p_amount numeric,
  p_metadata jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_order public.totem_orders%rowtype;
  v_item jsonb;
  v_sid text;
  v_op_code text;
  v_pdv_id uuid;
  v_lanch_id uuid;
  v_operation text;
  v_all_dropship boolean := true;
  v_has_items boolean := false;
begin
  select * into v_company from public.companies where id = p_company_id;
  if not found then
    raise exception 'Empresa não encontrada';
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_metadata -> 'items', '[]'::jsonb)) loop
    v_has_items := true;
    if coalesce(v_item ->> 'fulfillment_type', 'local') <> 'dropshipping' then
      v_all_dropship := false;
    end if;
  end loop;
  v_all_dropship := v_has_items and v_all_dropship;

  v_op_code := 'TOT-' || upper(substr(replace(coalesce(p_code, p_transaction_id::text), '-', ''), 1, 10));
  insert into public.totem_orders (
    company_id, transaction_id, checkout_token, code, pickup_code, status,
    fulfillment, customer_name, customer_cep, items, subtotal, total,
    notes, operation, paid_at
  ) values (
    p_company_id, p_transaction_id, p_checkout_token, v_op_code,
    public.totem_generate_pickup_code(p_company_id), 'pago',
    coalesce(p_metadata ->> 'fulfillment', 'retirada'),
    p_customer_name, p_customer_cep,
    coalesce(p_metadata -> 'items', '[]'::jsonb), p_amount, p_amount,
    nullif(p_metadata ->> 'notes', ''),
    case
      when v_all_dropship then 'expedicao'
      when v_company.segment = 'alimentacao' then 'lanchonete'
      else 'pdv'
    end,
    now()
  )
  on conflict (transaction_id) do update
    set status = 'pago', paid_at = coalesce(public.totem_orders.paid_at, now())
  returning * into v_order;

  -- Estoque: baixa de cada item/insumo vinculado (itens dropshipping não têm insumos locais)
  if not v_all_dropship then
    for v_item in select value from jsonb_array_elements(coalesce(p_metadata -> 'items', '[]'::jsonb)) loop
      if coalesce(v_item ->> 'fulfillment_type', 'local') = 'dropshipping' then
        continue;
      end if;
      for v_sid in select value from jsonb_array_elements_text(coalesce(v_item -> 'stock_item_ids', '[]'::jsonb)) loop
        perform public.totem_deduct_stock(
          p_company_id, v_sid::uuid,
          coalesce((v_item ->> 'quantity')::numeric, 1),
          'totem_order', v_order.id,
          'Venda Totem ' || v_order.code || ' · ' || coalesce(v_item ->> 'name', 'item')
        );
      end loop;
    end loop;
  end if;

  -- Fila operacional por segmento
  v_operation := v_order.operation;
  if v_operation = 'lanchonete' then
    insert into public.lanchonete_orders (company_id, code, status, customer_name, total)
    values (p_company_id, v_order.code, 'em_preparo', v_order.customer_name, v_order.total)
    on conflict (company_id, code) do nothing
    returning id into v_lanch_id;

    if v_lanch_id is not null then
      for v_item in select value from jsonb_array_elements(v_order.items) loop
        insert into public.lanchonete_order_items (
          company_id, order_id, product_name, quantity, unit_price, notes
        ) values (
          p_company_id, v_lanch_id, coalesce(v_item ->> 'name', 'Item'),
          coalesce((v_item ->> 'quantity')::numeric, 1),
          coalesce((v_item ->> 'unit_price')::numeric, 0),
          v_item ->> 'note'
        );
      end loop;
      update public.totem_orders set operation_ref_id = v_lanch_id, operation = 'lanchonete'
       where id = v_order.id;
    end if;
  elsif v_operation = 'pdv' then
    insert into public.pdv_orders (company_id, code, status, customer_name, total)
    values (p_company_id, v_order.code, 'em_preparo', v_order.customer_name, v_order.total)
    on conflict (company_id, code) do nothing
    returning id into v_pdv_id;

    if v_pdv_id is not null then
      for v_item in select value from jsonb_array_elements(v_order.items) loop
        insert into public.pdv_order_items (
          company_id, order_id, item_name, quantity, unit_price, notes
        ) values (
          p_company_id, v_pdv_id, coalesce(v_item ->> 'name', 'Item'),
          coalesce((v_item ->> 'quantity')::numeric, 1),
          coalesce((v_item ->> 'unit_price')::numeric, 0),
          v_item ->> 'note'
        );
      end loop;
      update public.totem_orders set operation_ref_id = v_pdv_id, operation = 'pdv'
       where id = v_order.id;
    end if;
  end if;

  if v_order.fulfillment = 'entrega' then
    update public.totem_orders set operation = 'expedicao' where id = v_order.id;
  end if;

  select * into v_order from public.totem_orders where id = v_order.id;
  return jsonb_build_object(
    'id', v_order.id, 'code', v_order.code, 'pickup_code', v_order.pickup_code,
    'status', v_order.status, 'operation', v_order.operation,
    'fulfillment', v_order.fulfillment, 'total', v_order.total
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Realtime
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dropship_orders'
  ) then
    execute 'alter publication supabase_realtime add table public.dropship_orders';
  end if;
  execute 'alter table public.dropship_orders replica identity full';
end $$;

notify pgrst, 'reload schema';
