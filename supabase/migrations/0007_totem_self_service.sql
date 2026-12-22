-- ============================================================================
-- 0007_totem_self_service.sql
-- Módulo Totem de Autoatendimento + cruzamento automático ponta a ponta.
-- Rode DEPOIS de 0006_strype_payments.sql. Idempotente.
--
-- Fluxo disparado por strype_transactions.status -> 'approved':
--   Strype -> Financeiro  (ledger/split/saldo: já feito em 0006)
--   Strype -> Estoque     (baixa + stock_movements + alerta de estoque mínimo)
--   Strype -> Operação    (lanchonete / caldeira / pdv / expedição, status Pago)
--   Operação -> Retirada  (senha na fila do totem, "Pronto" libera retirada)
--   Tudo -> Dashboard     (KPIs via get_dashboard_stats, Realtime)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. TOTEM: catálogo, pedidos e senha de retirada
-- ---------------------------------------------------------------------------

-- Catálogo do totem: itens vêm do catálogo da empresa (pdv_items/lanchonete_products),
-- mas podem ser publicados aqui com adicionais, observações e vínculo de estoque.
create table if not exists public.totem_catalog (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  source_type text not null default 'pdv' check (source_type in ('pdv', 'lanchonete', 'manual')),
  source_id uuid,
  name text not null,
  category text,
  description text,
  price numeric(12, 2) not null default 0,
  image_url text,
  -- estoque: itens/insumos baixados automaticamente quando o pedido é aprovado
  stock_item_ids uuid[] not null default '{}'::uuid[],
  -- adicionais: [{"name":"Queijo","price":2.5,"stock_item_ids":["uuid"]}]
  addons jsonb not null default '[]'::jsonb,
  allow_note boolean not null default true,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists totem_catalog_company_idx on public.totem_catalog (company_id, active, sort_order);

create table if not exists public.totem_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid unique references public.strype_transactions (id) on delete set null,
  checkout_token uuid,
  code text not null,
  pickup_code text not null,
  status text not null default 'pago'
    check (status in ('pago', 'em_preparo', 'pronto', 'entregue', 'cancelado')),
  fulfillment text not null default 'retirada' check (fulfillment in ('retirada', 'entrega')),
  customer_name text,
  customer_cep text,
  items jsonb not null default '[]'::jsonb,
  subtotal numeric(12, 2) not null default 0,
  total numeric(12, 2) not null default 0,
  currency text not null default 'BRL',
  notes text,
  -- vínculo com a fila operacional de destino
  operation text not null default 'pdv'
    check (operation in ('pdv', 'lanchonete', 'caldeira', 'expedicao')),
  operation_ref_id uuid,
  -- rastreabilidade do destino via Realtime
  paid_at timestamptz not null default now(),
  ready_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, code)
);
create index if not exists totem_orders_company_status_idx on public.totem_orders (company_id, status, created_at desc);
create index if not exists totem_orders_checkout_idx on public.totem_orders (checkout_token);
create index if not exists totem_orders_pickup_idx on public.totem_orders (company_id, pickup_code);

-- Configuração do totem por empresa (modo quiosque, identidade, auto-reset)
create table if not exists public.totem_settings (
  company_id uuid primary key references public.companies (id) on delete cascade,
  enabled boolean not null default true,
  auto_reset_seconds integer not null default 12,
  welcome_title text,
  welcome_subtitle text,
  kiosk_mode boolean not null default true,
  setup_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists totem_catalog_updated_at on public.totem_catalog;
create trigger totem_catalog_updated_at before update on public.totem_catalog
  for each row execute function public.set_updated_at();
drop trigger if exists totem_orders_updated_at on public.totem_orders;
create trigger totem_orders_updated_at before update on public.totem_orders
  for each row execute function public.set_updated_at();
drop trigger if exists totem_settings_updated_at on public.totem_settings;
create trigger totem_settings_updated_at before update on public.totem_settings
  for each row execute function public.set_updated_at();

-- Cria configuração do totem automaticamente para cada nova empresa
create or replace function public.totem_create_settings_for_company()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.totem_settings (company_id) values (new.id)
  on conflict (company_id) do nothing;
  return new;
end;
$$;
drop trigger if exists companies_create_totem_settings on public.companies;
create trigger companies_create_totem_settings after insert on public.companies
  for each row execute function public.totem_create_settings_for_company();

drop trigger if exists audit_totem_orders on public.totem_orders;
create trigger audit_totem_orders after insert or update or delete on public.totem_orders
  for each row execute function public.audit_row_change();

-- RLS: isolamento por empresa
alter table public.totem_catalog enable row level security;
alter table public.totem_orders enable row level security;
alter table public.totem_settings enable row level security;

drop policy if exists "totem_catalog_select_members" on public.totem_catalog;
create policy "totem_catalog_select_members"
  on public.totem_catalog for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "totem_catalog_write_operacional" on public.totem_catalog;
create policy "totem_catalog_write_operacional"
  on public.totem_catalog for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

drop policy if exists "totem_orders_select_members" on public.totem_orders;
create policy "totem_orders_select_members"
  on public.totem_orders for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "totem_orders_update_operacional" on public.totem_orders;
create policy "totem_orders_update_operacional"
  on public.totem_orders for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

drop policy if exists "totem_settings_select_members" on public.totem_settings;
create policy "totem_settings_select_members"
  on public.totem_settings for select to authenticated
  using (public.is_company_member(company_id));
drop policy if exists "totem_settings_write_admin_gestor" on public.totem_settings;
create policy "totem_settings_write_admin_gestor"
  on public.totem_settings for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- 2. RPCs públicas do quiosque (security definer, dados mínimos por slug/token)
-- ---------------------------------------------------------------------------

-- Vitrine pública: identidade visual + catálogo ativo. Nenhum dado sensível.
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
      'sort_order', c.sort_order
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

-- Cria a cobrança Strype do pedido do totem a partir do carrinho.
-- Valida preços no servidor (não confia no cliente) e grava os itens no metadata
-- da transação — é esse metadata que a cadeia automática consome ao aprovar.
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

  -- recalcula cada item pelo preço cadastrado (anti-tampering)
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
      'stock_item_ids', to_jsonb(v_catalog.stock_item_ids)
    );
    v_total := v_total + v_unit * coalesce((v_item->>'quantity')::numeric, 1);
  end loop;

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

-- Status público do pedido do totem (usado pelo quiosque para mostrar a senha).
create or replace function public.totem_get_order(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'id', o.id,
    'code', o.code,
    'pickup_code', o.pickup_code,
    'status', o.status,
    'fulfillment', o.fulfillment,
    'total', o.total,
    'items', o.items,
    'operation', o.operation,
    'paid_at', o.paid_at,
    'ready_at', o.ready_at,
    'created_at', o.created_at,
    'company', jsonb_build_object(
      'name', c.name,
      'logo_url', c.logo_url,
      'primary_color', c.primary_color,
      'secondary_color', c.secondary_color,
      'accent_color', c.accent_color
    )
  )
  into v_result
  from public.totem_orders o
  join public.companies c on c.id = o.company_id
  where o.checkout_token = p_token;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. CADEIA AUTOMÁTICA: Strype aprovado -> estoque + operação + senha
-- ---------------------------------------------------------------------------

create or replace function public.totem_generate_pickup_code(p_company_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_letter text;
  v_number int;
  v_code text;
  v_tries int := 0;
begin
  loop
    v_letter := chr(65 + floor(random() * 26)::int);
    v_number := 100 + floor(random() * 900)::int;
    v_code := v_letter || lpad(v_number::text, 3, '0');
    exit when not exists (
      select 1 from public.totem_orders
       where company_id = p_company_id and pickup_code = v_code
    );
    v_tries := v_tries + 1;
    if v_tries > 20 then
      v_code := 'T' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));
      exit;
    end if;
  end loop;
  return v_code;
end;
$$;

-- Baixa de estoque de um item: insere movimentação 'saida' e emite alerta
-- quando o saldo fica no/abaixo do mínimo. Idempotente por (reference, item).
create or replace function public.totem_deduct_stock(
  p_company_id uuid,
  p_item_id uuid,
  p_quantity numeric,
  p_reference_type text,
  p_reference_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.stock_items%rowtype;
  v_existing int;
begin
  if p_item_id is null or coalesce(p_quantity, 0) <= 0 then
    return;
  end if;

  select count(*) into v_existing
    from public.stock_movements
   where company_id = p_company_id
     and item_id = p_item_id
     and reference_type = p_reference_type
     and reference_id = p_reference_id;
  if v_existing > 0 then
    return; -- já baixado (reexecução segura)
  end if;

  select * into v_item from public.stock_items
   where id = p_item_id and company_id = p_company_id for update;
  if not found then
    return;
  end if;

  insert into public.stock_movements (
    company_id, item_id, type, quantity, reason, reference_type, reference_id
  ) values (
    p_company_id, p_item_id, 'saida', p_quantity, p_reason, p_reference_type, p_reference_id
  );

  update public.stock_items
     set current_stock = current_stock - p_quantity,
         updated_at = now()
   where id = p_item_id;

  if v_item.current_stock - p_quantity <= v_item.min_stock then
    perform public.strype_emit_event(
      p_company_id,
      'stock.below_minimum',
      'stock_item',
      p_item_id,
      jsonb_build_object(
        'item', v_item.name,
        'current_stock', v_item.current_stock - p_quantity,
        'min_stock', v_item.min_stock,
        'reference_type', p_reference_type,
        'reference_id', p_reference_id
      )
    );
  end if;
end;
$$;

-- Trigger central: dispara na aprovação da cobrança Strype.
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
  v_line_total numeric(12, 2);
  v_operation text;
begin
  -- Só pedidos originados do totem; outras cobranças já são tratadas em 0006.
  v_source := new.metadata ->> 'source';
  if v_source is distinct from 'totem' then
    return new;
  end if;

  if new.status = 'approved' and old.status is distinct from 'approved' then
    select * into v_company from public.companies where id = new.company_id;

    v_op_code := 'TOT-' || upper(substr(replace(new.code, '-', ''), 1, 10));
    insert into public.totem_orders (
      company_id, transaction_id, checkout_token, code, pickup_code, status,
      fulfillment, customer_name, customer_cep, items, subtotal, total,
      notes, operation, paid_at
    ) values (
      new.company_id, new.id, new.checkout_token, v_op_code,
      public.totem_generate_pickup_code(new.company_id), 'pago',
      coalesce(new.metadata ->> 'fulfillment', 'retirada'),
      new.customer_name, new.customer_cep,
      coalesce(new.metadata -> 'items', '[]'::jsonb), new.amount, new.amount,
      nullif(new.metadata ->> 'notes', ''),
      case v_company.segment when 'alimentacao' then 'lanchonete' else 'pdv' end,
      now()
    )
    on conflict (transaction_id) do update
      set status = 'pago', paid_at = coalesce(public.totem_orders.paid_at, now())
    returning * into v_order;

    -- Estoque: baixa de cada item/insumo vinculado no catálogo
    for v_item in select value from jsonb_array_elements(coalesce(new.metadata -> 'items', '[]'::jsonb)) loop
      for v_sid in select value from jsonb_array_elements_text(coalesce(v_item -> 'stock_item_ids', '[]'::jsonb)) loop
        perform public.totem_deduct_stock(
          new.company_id, v_sid::uuid,
          coalesce((v_item ->> 'quantity')::numeric, 1),
          'totem_order', v_order.id,
          'Venda Totem ' || v_order.code || ' · ' || coalesce(v_item ->> 'name', 'item')
        );
      end loop;
    end loop;

    -- Fila operacional por segmento
    v_operation := v_order.operation;
    if v_operation = 'lanchonete' then
      insert into public.lanchonete_orders (company_id, code, status, customer_name, total)
      values (new.company_id, v_order.code, 'em_preparo', v_order.customer_name, v_order.total)
      on conflict (company_id, code) do nothing
      returning id into v_lanch_id;

      for v_item in select value from jsonb_array_elements(v_order.items) loop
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

      for v_item in select value from jsonb_array_elements(v_order.items) loop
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

    if v_order.fulfillment = 'entrega' then
      -- expedição já criada pela RPC 0006 (strype_on_transaction_status)
      update public.totem_orders set operation = 'expedicao' where id = v_order.id;
    end if;

    perform public.strype_emit_event(
      new.company_id, 'totem.order.paid', 'totem_order', v_order.id,
      jsonb_build_object(
        'order_code', v_order.code,
        'pickup_code', v_order.pickup_code,
        'total', v_order.total,
        'operation', v_operation,
        'fulfillment', v_order.fulfillment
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

drop trigger if exists totem_transactions_approved on public.strype_transactions;
create trigger totem_transactions_approved
  after update of status on public.strype_transactions
  for each row execute function public.totem_on_strype_approved();

-- ---------------------------------------------------------------------------
-- 4. OPERAÇÃO -> RETIRADA / ENTREGA
-- ---------------------------------------------------------------------------

create or replace function public.totem_advance_order(p_order_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.totem_orders%rowtype;
  v_target text;
begin
  if p_status not in ('em_preparo', 'pronto', 'entregue', 'cancelado') then
    raise exception 'Status inválido';
  end if;
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;

  select * into v_order from public.totem_orders where id = p_order_id for update;
  if not found then
    raise exception 'Pedido totem não encontrado';
  end if;
  if not public.has_company_role(
    v_order.company_id, array['admin', 'gestor', 'operador']::public.app_role[]
  ) then
    raise exception 'Sem permissão para operar o totem';
  end if;
  if v_order.status in ('entregue', 'cancelado') then
    raise exception 'Pedido já finalizado';
  end if;

  update public.totem_orders
     set status = p_status,
         ready_at = case when p_status = 'pronto' then now() else ready_at end,
         delivered_at = case when p_status = 'entregue' then now() else delivered_at end,
         updated_at = now()
   where id = v_order.id
  returning * into v_order;

  v_target := case v_order.operation
    when 'lanchonete' then 'lanchonete_orders'
    when 'pdv' then 'pdv_orders'
    else null end;
  if v_target is not null and v_order.operation_ref_id is not null then
    execute format(
      'update public.%I set status = $1::public.order_status, updated_at = now() where id = $2',
      v_target
    ) using p_status, v_order.operation_ref_id;
  end if;

  if v_order.operation = 'expedicao' and p_status = 'pronto' then
    update public.shipments set status = 'em_rota', updated_at = now()
     where transaction_id = v_order.transaction_id and status = 'pago';
  end if;

  perform public.strype_emit_event(
    v_order.company_id, 'totem.order.status', 'totem_order', v_order.id,
    jsonb_build_object(
      'status', v_order.status,
      'pickup_code', v_order.pickup_code,
      'order_code', v_order.code,
      'operation', v_order.operation
    )
  );

  return jsonb_build_object(
    'id', v_order.id,
    'status', v_order.status,
    'pickup_code', v_order.pickup_code,
    'operation', v_order.operation,
    'operation_ref_id', v_order.operation_ref_id
  );
end;
$$;

-- Lista da fila operacional do totem (painel de senhas) — leitura por membro
create or replace function public.list_totem_orders(p_company_id uuid, p_limit int default 60)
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
    'id', o.id,
    'code', o.code,
    'pickup_code', o.pickup_code,
    'status', o.status,
    'fulfillment', o.fulfillment,
    'total', o.total,
    'customer_name', o.customer_name,
    'items', o.items,
    'operation', o.operation,
    'paid_at', o.paid_at,
    'ready_at', o.ready_at
  ) order by o.paid_at desc), '[]'::jsonb)
  into v_result
  from (
    select * from public.totem_orders
     where company_id = p_company_id
     order by paid_at desc limit greatest(1, least(p_limit, 200))
  ) o;
  return v_result;
end;
$$;

-- Dashboard: KPIs em tempo real (faturamento, ticket médio, saldo Strype,
-- giro de estoque e pedidos em andamento) — estende get_dashboard_stats.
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
    -- faturamento aprovado no dia (Strype)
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
    'totem_open', (
      select count(*) from public.totem_orders
       where company_id = p_company_id and status not in ('entregue', 'cancelado')
    ),
    'totem_ready', (
      select count(*) from public.totem_orders
       where company_id = p_company_id and status = 'pronto'
    ),
    -- giro de estoque: saídas hoje / itens ativos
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
-- 5. Realtime: novas tabelas na publication
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_tables text[] := array[
    'totem_catalog', 'totem_orders', 'totem_settings',
    'strype_checkout_status', 'strype_transactions', 'strype_accounts',
    'lanchonete_orders', 'pdv_orders', 'caldeira_production',
    'stock_items', 'stock_movements'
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
-- 6. GRANTS
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.totem_catalog, public.totem_orders, public.totem_settings to authenticated;
grant execute on function public.totem_get_store(text) to anon, authenticated;
grant execute on function public.totem_create_order(text, jsonb, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.totem_get_order(uuid) to anon, authenticated;
grant execute on function public.totem_advance_order(uuid, text) to authenticated;
grant execute on function public.list_totem_orders(uuid, int) to authenticated;
grant execute on function public.totem_generate_pickup_code(uuid) to authenticated;
grant execute on function public.totem_deduct_stock(uuid, uuid, numeric, text, uuid, text) to authenticated;

-- Backfill: catálogo inicial vazio por empresa é criado sob demanda via admin;
-- settings do totem existem para todas as empresas (garante vitrine consistente).
insert into public.totem_settings (company_id)
select id from public.companies
on conflict (company_id) do nothing;

-- Fim 0007
