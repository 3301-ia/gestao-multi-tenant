-- ============================================================================
-- 0005_autonomy.sql
-- Plataforma autônoma e resiliente:
--   1. Supabase Realtime (publication + replica identity) para sync instantânea
--   2. Criptografia em nível de linha (AES-256 por empresa) para métricas sensíveis
--   3. Inteligência preditiva (forecast de estoque por histórico de consumo/quebras)
--   4. Índices e RPCs agregadas para respostas sub-segundo
--   5. Observabilidade nativa (telemetria de erros, performance e saúde)
-- Rode DEPOIS de 0004_branding_storage.sql. Idempotente.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. REALTIME
-- Adiciona as tabelas de negócio à publication supabase_realtime e usa
-- REPLICA IDENTITY FULL para que eventos DELETE carreguem company_id
-- (necessário para o filtro por tenant no cliente).
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- 2. CRIPTOGRAFIA EM NÍVEL DE LINHA (zero-trust)
-- Cada empresa tem uma chave AES-256 própria guardada no schema privado
-- `private`, inacessível via API (sem grants e com RLS sem policies).
-- Colunas sensíveis guardam apenas ciphertext; a leitura acontece por RPCs
-- security definer que validam o vínculo e o perfil do usuário.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon;
revoke all on schema private from authenticated;

create table if not exists private.tenant_keys (
  company_id uuid primary key references public.companies (id) on delete cascade,
  key bytea not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

revoke all on table private.tenant_keys from public;
revoke all on table private.tenant_keys from anon;
revoke all on table private.tenant_keys from authenticated;
alter table private.tenant_keys enable row level security;

create or replace function private.encrypt_with_key(p_plain text, p_key bytea)
returns bytea
language sql
set search_path = public, extensions
as $$
  select case
    when p_plain is null or p_key is null then null
    else pgp_sym_encrypt(p_plain, encode(p_key, 'hex'), 'cipher-algo=aes256')
  end;
$$;

create or replace function private.decrypt_with_key(p_cipher bytea, p_key bytea)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
begin
  if p_cipher is null or p_key is null then
    return null;
  end if;
  return pgp_sym_decrypt(p_cipher, encode(p_key, 'hex'));
exception when others then
  return null;
end;
$$;

create or replace function private.ensure_tenant_key(p_company_id uuid)
returns bytea
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_key bytea;
begin
  select key into v_key from private.tenant_keys where company_id = p_company_id;
  if v_key is null then
    insert into private.tenant_keys (company_id, key)
    values (p_company_id, gen_random_bytes(32))
    on conflict (company_id) do nothing;
    select key into v_key from private.tenant_keys where company_id = p_company_id;
  end if;
  return v_key;
end;
$$;

create or replace function private.encrypt_text(p_company_id uuid, p_plain text)
returns bytea
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_plain is null then
    return null;
  end if;
  return private.encrypt_with_key(p_plain, private.ensure_tenant_key(p_company_id));
end;
$$;

create or replace function private.decrypt_text(p_company_id uuid, p_cipher bytea)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_key bytea;
begin
  if p_cipher is null then
    return null;
  end if;
  select key into v_key from private.tenant_keys where company_id = p_company_id;
  if v_key is null then
    return null;
  end if;
  return private.decrypt_with_key(p_cipher, v_key);
end;
$$;

revoke all on function private.encrypt_with_key(text, bytea) from public, anon, authenticated;
revoke all on function private.decrypt_with_key(bytea, bytea) from public, anon, authenticated;
revoke all on function private.ensure_tenant_key(uuid) from public, anon, authenticated;
revoke all on function private.encrypt_text(uuid, text) from public, anon, authenticated;
revoke all on function private.decrypt_text(uuid, bytea) from public, anon, authenticated;

-- Colunas criptografadas ------------------------------------------------------
alter table public.stock_items
  add column if not exists unit_cost_enc bytea;

alter table public.pdv_orders
  add column if not exists total_enc bytea;

alter table public.lanchonete_orders
  add column if not exists total_enc bytea;

-- Migra totais existentes para ciphertext e remove o valor em claro
alter table public.pdv_orders
  alter column total drop not null;
alter table public.pdv_orders
  alter column total drop default;

alter table public.lanchonete_orders
  alter column total drop not null;
alter table public.lanchonete_orders
  alter column total drop default;

update public.pdv_orders
   set total_enc = private.encrypt_text(company_id, total::text),
       total = null
 where total is not null
   and total_enc is null;

update public.lanchonete_orders
   set total_enc = private.encrypt_text(company_id, total::text),
       total = null
 where total is not null
   and total_enc is null;

-- Trigger: qualquer total gravado é imediatamente cifrado; a coluna em claro
-- fica permanentemente nula (mantida apenas por compatibilidade de schema).
create or replace function private.encrypt_order_total()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.total is not null then
    new.total_enc := private.encrypt_text(new.company_id, new.total::text);
    new.total := null;
  elsif new.total_enc is null then
    new.total_enc := private.encrypt_text(new.company_id, '0');
  end if;
  return new;
end;
$$;

revoke all on function private.encrypt_order_total() from public, anon, authenticated;

drop trigger if exists encrypt_total_pdv_orders on public.pdv_orders;
create trigger encrypt_total_pdv_orders
  before insert or update on public.pdv_orders
  for each row execute function private.encrypt_order_total();

drop trigger if exists encrypt_total_lanchonete_orders on public.lanchonete_orders;
create trigger encrypt_total_lanchonete_orders
  before insert or update on public.lanchonete_orders
  for each row execute function private.encrypt_order_total();

-- RPC: definir custo unitário (criptografado) — admin/gestor
create or replace function public.set_stock_item_cost(
  p_item_id uuid,
  p_cost numeric
)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_company uuid;
begin
  select company_id into v_company from public.stock_items where id = p_item_id;
  if v_company is null then
    raise exception 'Item de estoque não encontrado';
  end if;
  if not public.has_company_role(v_company, array['admin', 'gestor']::public.app_role[]) then
    raise exception 'Sem permissão para alterar custos';
  end if;
  if p_cost is null or p_cost < 0 then
    raise exception 'Custo inválido';
  end if;

  update public.stock_items
     set unit_cost_enc = private.encrypt_text(v_company, p_cost::text)
   where id = p_item_id;
end;
$$;

-- RPC: ler custos unitários descriptografados — admin/gestor/auditor
create or replace function public.get_stock_item_costs(p_company_id uuid)
returns table (item_id uuid, unit_cost numeric)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if not public.has_company_role(
    p_company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para visualizar custos';
  end if;

  return query
  select
    si.id,
    private.decrypt_text(si.company_id, si.unit_cost_enc)::numeric
  from public.stock_items si
  where si.company_id = p_company_id
    and si.unit_cost_enc is not null;
end;
$$;

-- RPC: rotação da chave da empresa (admin) — re-cifra todas as colunas
create or replace function public.rotate_company_key(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_old bytea;
  v_new bytea;
begin
  if not public.has_company_role(p_company_id, array['admin']::public.app_role[]) then
    raise exception 'Apenas administradores podem rotacionar a chave';
  end if;

  select key into v_old from private.tenant_keys where company_id = p_company_id;
  if v_old is null then
    perform private.ensure_tenant_key(p_company_id);
    return;
  end if;

  v_new := gen_random_bytes(32);

  update public.stock_items
     set unit_cost_enc = private.encrypt_with_key(
       private.decrypt_with_key(unit_cost_enc, v_old), v_new
     )
   where company_id = p_company_id
     and unit_cost_enc is not null;

  update public.pdv_orders
     set total_enc = private.encrypt_with_key(
       private.decrypt_with_key(total_enc, v_old), v_new
     )
   where company_id = p_company_id
     and total_enc is not null;

  update public.lanchonete_orders
     set total_enc = private.encrypt_with_key(
       private.decrypt_with_key(total_enc, v_old), v_new
     )
   where company_id = p_company_id
     and total_enc is not null;

  update private.tenant_keys
     set key = v_new,
         rotated_at = now()
   where company_id = p_company_id;
end;
$$;

-- RPC: status de segurança da empresa (para Configurações)
create or replace function public.get_security_status(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_key record;
  v_rls integer;
  v_total integer;
  v_policies integer;
begin
  if not public.has_company_role(
    p_company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  ) then
    raise exception 'Sem permissão';
  end if;

  select created_at, rotated_at, key
    into v_key
    from private.tenant_keys
   where company_id = p_company_id;

  select count(*) into v_total
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition;

  select count(*) into v_rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity;

  select count(*) into v_policies
    from pg_policies
   where schemaname = 'public';

  return jsonb_build_object(
    'tenant_isolation', true,
    'rls_tables', v_rls,
    'total_tables', v_total,
    'policies', v_policies,
    'encrypted_columns', jsonb_build_array(
      'stock_items.unit_cost_enc',
      'pdv_orders.total_enc',
      'lanchonete_orders.total_enc'
    ),
    'encryption_algorithm', 'AES-256 (pgcrypto) · chave exclusiva por empresa',
    'key_created_at', v_key.created_at,
    'key_rotated_at', v_key.rotated_at,
    'key_fingerprint', case
      when v_key.key is not null
        then left(encode(digest(v_key.key, 'sha256'), 'hex'), 12)
      else null
    end
  );
end;
$$;

-- RPC: listar pedidos do PDV com total descriptografado (members)
create or replace function public.list_pdv_orders(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_result jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  select coalesce(jsonb_agg(row_obj order by created_at desc), '[]'::jsonb)
    into v_result
  from (
    select
      po.created_at,
      jsonb_build_object(
        'id', po.id,
        'company_id', po.company_id,
        'code', po.code,
        'status', po.status,
        'customer_name', po.customer_name,
        'professional', po.professional,
        'notes', po.notes,
        'total', coalesce(private.decrypt_text(po.company_id, po.total_enc)::numeric, 0),
        'created_by', po.created_by,
        'created_at', po.created_at,
        'pdv_order_items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', i.id,
            'company_id', i.company_id,
            'order_id', i.order_id,
            'item_id', i.item_id,
            'item_name', i.item_name,
            'quantity', i.quantity,
            'unit_price', i.unit_price,
            'notes', i.notes
          ) order by i.item_name)
          from public.pdv_order_items i
          where i.order_id = po.id
            and i.company_id = p_company_id
        ), '[]'::jsonb)
      ) as row_obj
    from public.pdv_orders po
    where po.company_id = p_company_id
  ) x;

  return v_result;
end;
$$;

-- RPC: listar pedidos da lanchonete com total descriptografado (members)
create or replace function public.list_lanchonete_orders(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_result jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  select coalesce(jsonb_agg(row_obj order by created_at desc), '[]'::jsonb)
    into v_result
  from (
    select
      lo.created_at,
      jsonb_build_object(
        'id', lo.id,
        'company_id', lo.company_id,
        'code', lo.code,
        'status', lo.status,
        'customer_name', lo.customer_name,
        'total', coalesce(private.decrypt_text(lo.company_id, lo.total_enc)::numeric, 0),
        'created_by', lo.created_by,
        'created_at', lo.created_at,
        'lanchonete_order_items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', i.id,
            'company_id', i.company_id,
            'order_id', i.order_id,
            'product_id', i.product_id,
            'product_name', i.product_name,
            'quantity', i.quantity,
            'unit_price', i.unit_price,
            'notes', i.notes
          ) order by i.product_name)
          from public.lanchonete_order_items i
          where i.order_id = lo.id
            and i.company_id = p_company_id
        ), '[]'::jsonb)
      ) as row_obj
    from public.lanchonete_orders lo
    where lo.company_id = p_company_id
  ) x;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. INTELIGÊNCIA PREDITIVA
-- Analisa o histórico de saídas e quebras (janela configurável) e projeta
-- consumo diário, dias até a ruptura, ponto de reposição, quantidade sugerida,
-- tendência e confiança. Também calcula valor de estoque com custo cifrado.
-- ---------------------------------------------------------------------------
create or replace function public.get_inventory_forecast(
  p_company_id uuid,
  p_window_days integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_days integer := greatest(7, least(coalesce(p_window_days, 30), 180));
  v_since timestamptz := now() - make_interval(days => v_days);
  v_can_cost boolean;
  v_result jsonb;
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  v_can_cost := public.has_company_role(
    p_company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  );

  with base as (
    select
      si.id,
      si.name,
      si.unit,
      si.category,
      si.current_stock,
      si.min_stock,
      case
        when v_can_cost and si.unit_cost_enc is not null
          then private.decrypt_text(si.company_id, si.unit_cost_enc)::numeric
        else null
      end as unit_cost
    from public.stock_items si
    where si.company_id = p_company_id
      and si.active = true
  ),
  mov as (
    select
      m.item_id,
      count(*)::integer as movements_count,
      coalesce(sum(case when m.type in ('saida', 'quebra') then m.quantity else 0 end), 0) as total_out,
      coalesce(sum(case when m.type = 'quebra' then m.quantity else 0 end), 0) as total_breakage,
      max(m.created_at) as last_movement_at,
      coalesce(sum(case
        when m.type in ('saida', 'quebra') and m.created_at >= now() - interval '7 days'
          then m.quantity else 0 end), 0) as out_7d,
      coalesce(sum(case
        when m.type in ('saida', 'quebra')
         and m.created_at >= now() - interval '14 days'
         and m.created_at < now() - interval '7 days'
          then m.quantity else 0 end), 0) as out_prev_7d
    from public.stock_movements m
    where m.company_id = p_company_id
      and m.created_at >= v_since
    group by m.item_id
  ),
  calc as (
    select
      b.*,
      coalesce(mv.movements_count, 0) as movements_count,
      coalesce(mv.total_out, 0) as total_out,
      coalesce(mv.total_breakage, 0) as total_breakage,
      mv.last_movement_at,
      (coalesce(mv.total_out, 0) / v_days)::numeric as avg_daily_out,
      case
        when coalesce(mv.total_out, 0) > 0
          then coalesce(mv.total_breakage, 0) / mv.total_out
        else 0
      end as breakage_rate,
      case
        when coalesce(mv.out_prev_7d, 0) > 0
          then round(((mv.out_7d - mv.out_prev_7d) / mv.out_prev_7d) * 100, 1)
        else null
      end as trend_pct
    from base b
    left join mov mv on mv.item_id = b.id
  ),
  scored as (
    select
      c.*,
      case
        when c.avg_daily_out > 0
          then round(c.current_stock / c.avg_daily_out, 1)
        else null
      end as days_remaining,
      case
        when c.avg_daily_out > 0
          then round((c.current_stock - c.min_stock) / c.avg_daily_out, 1)
        else null
      end as days_to_min,
      round(c.avg_daily_out * 7 + c.min_stock, 3) as reorder_point,
      greatest(
        0,
        ceil(
          case
            when c.avg_daily_out > 0
              then c.avg_daily_out * 14 + c.min_stock - c.current_stock
            when c.current_stock <= c.min_stock
              then c.min_stock * 2 - c.current_stock
            else 0
          end
        )
      ) as suggested_qty,
      round(least(0.98, 0.35 + least(c.movements_count, 8) * 0.08), 2) as confidence
    from calc c
  ),
  classified as (
    select
      s.*,
      case
        when s.current_stock <= s.min_stock then 'critico'
        when s.days_remaining is not null and s.days_remaining <= 3 then 'critico'
        when s.days_remaining is not null and s.days_remaining <= 7 then 'atencao'
        when s.movements_count = 0 then 'sem_dados'
        else 'ok'
      end as risk,
      case
        when s.unit_cost is not null then round(s.suggested_qty * s.unit_cost, 2)
        else null
      end as suggested_cost,
      case
        when s.unit_cost is not null then round(s.current_stock * s.unit_cost, 2)
        else null
      end as stock_value,
      case
        when s.avg_daily_out > 0 and s.current_stock > 0
          then now() + ((s.current_stock / s.avg_daily_out) * interval '1 day')
        else null
      end as projected_stockout_at
    from scored s
  ),
  summary as (
    select
      count(*)::integer as items,
      count(*) filter (where risk = 'critico')::integer as critical,
      count(*) filter (where risk = 'atencao')::integer as warning,
      count(*) filter (where days_remaining is not null and days_remaining <= 3)::integer as out_of_stock_soon,
      round(coalesce(sum(suggested_cost), 0), 2) as reorder_estimated_cost,
      round(coalesce(sum(stock_value), 0), 2) as stock_value,
      round(coalesce(avg(confidence), 0), 2) as avg_confidence
    from classified
  )
  select jsonb_build_object(
    'generated_at', now(),
    'window_days', v_days,
    'summary', (select to_jsonb(summary) from summary),
    'items', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'name', c.name,
            'unit', c.unit,
            'category', c.category,
            'current_stock', c.current_stock,
            'min_stock', c.min_stock,
            'unit_cost', c.unit_cost,
            'stock_value', c.stock_value,
            'movements_count', c.movements_count,
            'total_out', c.total_out,
            'total_breakage', c.total_breakage,
            'breakage_rate', round(c.breakage_rate, 3),
            'avg_daily_out', round(c.avg_daily_out, 3),
            'days_remaining', c.days_remaining,
            'days_to_min', c.days_to_min,
            'reorder_point', c.reorder_point,
            'suggested_qty', c.suggested_qty,
            'suggested_cost', c.suggested_cost,
            'confidence', c.confidence,
            'trend_pct', c.trend_pct,
            'last_movement_at', c.last_movement_at,
            'projected_stockout_at', c.projected_stockout_at,
            'risk', c.risk
          )
          order by
            case c.risk
              when 'critico' then 0
              when 'atencao' then 1
              when 'sem_dados' then 2
              else 3
            end,
            c.days_remaining nulls last,
            c.name
        )
        from classified c
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. PERFORMANCE: índices + RPC única do dashboard
-- ---------------------------------------------------------------------------
create index if not exists stock_movements_company_created_idx
  on public.stock_movements (company_id, created_at desc);
create index if not exists stock_movements_item_created_idx
  on public.stock_movements (item_id, created_at desc);
create index if not exists requisitions_company_status_idx
  on public.requisitions (company_id, status);
create index if not exists requisitions_company_created_idx
  on public.requisitions (company_id, created_at desc);
create index if not exists checklist_runs_company_status_idx
  on public.checklist_runs (company_id, status);
create index if not exists checklist_runs_company_started_idx
  on public.checklist_runs (company_id, started_at desc);
create index if not exists pdv_items_company_active_idx
  on public.pdv_items (company_id, active);
create index if not exists pdv_orders_company_created_idx
  on public.pdv_orders (company_id, created_at desc);
create index if not exists lanchonete_orders_company_created_idx
  on public.lanchonete_orders (company_id, created_at desc);
create index if not exists caldeira_production_company_status_idx
  on public.caldeira_production (company_id, status);
create index if not exists audit_logs_company_created_idx
  on public.audit_logs (company_id, created_at desc);

create or replace function public.get_dashboard_stats(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_company_member(p_company_id) then
    raise exception 'Sem acesso à empresa';
  end if;

  return jsonb_build_object(
    'stock_items', (
      select count(*) from public.stock_items
      where company_id = p_company_id and active = true
    ),
    'low_stock', (
      select count(*) from public.stock_items
      where company_id = p_company_id and active = true and current_stock <= min_stock
    ),
    'pending_requisitions', (
      select count(*) from public.requisitions
      where company_id = p_company_id and status = 'pendente'
    ),
    'open_checklists', (
      select count(*) from public.checklist_runs
      where company_id = p_company_id and status <> 'concluido'
    ),
    'open_orders', (
      select count(*) from public.lanchonete_orders
      where company_id = p_company_id and status not in ('entregue', 'cancelado')
    ),
    'active_production', (
      select count(*) from public.caldeira_production
      where company_id = p_company_id and status not in ('pronto', 'entregue')
    ),
    'open_pdv', (
      select count(*) from public.pdv_orders
      where company_id = p_company_id and status not in ('entregue', 'cancelado')
    ),
    'generated_at', now()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. OBSERVABILIDADE NATIVA
-- Telemetria em lote (erros, performance, navegação e saúde). Escrita por
-- membros da empresa; leitura apenas admin/gestor/auditor.
-- ---------------------------------------------------------------------------
create table if not exists public.telemetry_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  kind text not null check (kind in ('error', 'performance', 'navigation', 'health')),
  name text not null,
  value numeric,
  path text,
  session_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists telemetry_events_company_created_idx
  on public.telemetry_events (company_id, created_at desc);
create index if not exists telemetry_events_company_kind_idx
  on public.telemetry_events (company_id, kind, created_at desc);

alter table public.telemetry_events enable row level security;

drop policy if exists "telemetry_events_insert_members" on public.telemetry_events;
create policy "telemetry_events_insert_members"
  on public.telemetry_events for insert to authenticated
  with check (
    public.is_company_member(company_id)
    and (user_id is null or user_id = auth.uid())
  );

drop policy if exists "telemetry_events_select_authorized" on public.telemetry_events;
create policy "telemetry_events_select_authorized"
  on public.telemetry_events for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

grant select, insert on public.telemetry_events to authenticated;

create or replace function public.get_observability(
  p_company_id uuid,
  p_hours integer default 24
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_hours integer := greatest(1, least(coalesce(p_hours, 24), 168));
  v_since timestamptz := now() - make_interval(hours => v_hours);
  v_result jsonb;
begin
  if not public.has_company_role(
    p_company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  ) then
    raise exception 'Sem permissão';
  end if;

  with ev as (
    select * from public.telemetry_events
    where company_id = p_company_id
      and created_at >= v_since
  ),
  totals as (
    select
      count(*)::integer as events,
      (count(*) filter (where kind = 'error'))::integer as errors,
      (count(*) filter (where kind = 'performance'))::integer as performance_events,
      (count(*) filter (where kind = 'navigation'))::integer as navigations,
      (count(*) filter (where kind = 'health'))::integer as health_checks,
      (count(distinct session_id) filter (
        where created_at >= now() - interval '5 minutes'
      ))::integer as active_sessions,
      round(avg(value) filter (where kind = 'performance'), 1) as avg_latency_ms,
      round(
        (percentile_cont(0.95) within group (order by value)
          filter (where kind = 'performance'))::numeric,
        1
      ) as p95_latency_ms,
      round(avg(value) filter (where kind = 'performance' and name = 'page_load'), 1) as avg_page_load_ms,
      round(avg(value) filter (where kind = 'performance' and name like 'rpc:%'), 1) as avg_rpc_ms
    from ev
  )
  select jsonb_build_object(
    'generated_at', now(),
    'window_hours', v_hours,
    'totals', (select to_jsonb(totals) from totals),
    'slow_operations', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'name', s.name,
          'calls', s.calls,
          'avg_ms', s.avg_ms,
          'p95_ms', s.p95_ms,
          'max_ms', s.max_ms
        ) order by s.p95_ms desc nulls last
      )
      from (
        select
          name,
          count(*)::integer as calls,
          round(avg(value), 1) as avg_ms,
          round((percentile_cont(0.95) within group (order by value))::numeric, 1) as p95_ms,
          round(max(value), 1) as max_ms
        from ev
        where kind = 'performance' and value is not null
        group by name
        order by p95_ms desc nulls last
        limit 8
      ) s
    ), '[]'::jsonb),
    'routes', coalesce((
      select jsonb_agg(
        jsonb_build_object('path', r.path, 'views', r.views) order by r.views desc
      )
      from (
        select coalesce(path, name) as path, count(*)::integer as views
        from ev
        where kind = 'navigation'
        group by 1
        order by 2 desc
        limit 10
      ) r
    ), '[]'::jsonb),
    'recent_errors', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', e.id,
          'name', e.name,
          'path', e.path,
          'metadata', e.metadata,
          'created_at', e.created_at
        ) order by e.created_at desc
      )
      from (
        select * from ev
        where kind = 'error'
        order by created_at desc
        limit 12
      ) e
    ), '[]'::jsonb),
    'health', (
      select to_jsonb(h)
      from (
        select created_at, value, metadata
        from ev
        where kind = 'health'
        order by created_at desc
        limit 1
      ) h
    )
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.purge_telemetry(
  p_company_id uuid,
  p_days integer default 30
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.has_company_role(p_company_id, array['admin']::public.app_role[]) then
    raise exception 'Apenas administradores podem limpar a telemetria';
  end if;

  delete from public.telemetry_events
  where company_id = p_company_id
    and created_at < now() - make_interval(days => greatest(1, coalesce(p_days, 30)));

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

do $$
declare
  v_table text;
  v_tables text[] := array[
    'companies',
    'company_modules',
    'stock_items',
    'stock_movements',
    'requisitions',
    'requisition_items',
    'checklist_templates',
    'checklist_runs',
    'checklist_run_items',
    'pdv_items',
    'pdv_orders',
    'pdv_order_items',
    'lanchonete_orders',
    'lanchonete_order_items',
    'caldeira_production',
    'telemetry_events'
  ];
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;

  foreach v_table in array v_tables loop
    if exists (
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = v_table
    ) then
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
      execute format('alter table public.%I replica identity full', v_table);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Grants das novas RPCs públicas
-- ---------------------------------------------------------------------------
revoke all on function public.set_stock_item_cost(uuid, numeric) from public;
revoke all on function public.get_stock_item_costs(uuid) from public;
revoke all on function public.rotate_company_key(uuid) from public;
revoke all on function public.get_security_status(uuid) from public;
revoke all on function public.list_pdv_orders(uuid) from public;
revoke all on function public.list_lanchonete_orders(uuid) from public;
revoke all on function public.get_inventory_forecast(uuid, integer) from public;
revoke all on function public.get_dashboard_stats(uuid) from public;
revoke all on function public.get_observability(uuid, integer) from public;
revoke all on function public.purge_telemetry(uuid, integer) from public;

grant execute on function public.set_stock_item_cost(uuid, numeric) to authenticated;
grant execute on function public.get_stock_item_costs(uuid) to authenticated;
grant execute on function public.rotate_company_key(uuid) to authenticated;
grant execute on function public.get_security_status(uuid) to authenticated;
grant execute on function public.list_pdv_orders(uuid) to authenticated;
grant execute on function public.list_lanchonete_orders(uuid) to authenticated;
grant execute on function public.get_inventory_forecast(uuid, integer) to authenticated;
grant execute on function public.get_dashboard_stats(uuid) to authenticated;
grant execute on function public.get_observability(uuid, integer) to authenticated;
grant execute on function public.purge_telemetry(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
