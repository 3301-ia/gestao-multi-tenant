-- ============================================================================
-- 0006_strype_payments.sql
-- Motor proprietário de pagamentos e liquidação (Strype) + Logística integrada.
--
--   1. Contas Strype (strype_accounts) por empresa, com saldo disponível,
--      saldo a liberar e taxa configurável da plataforma.
--   2. Livro-Razão imutável (strype_ledger) de dupla entrada (débito/crédito).
--      Nenhum saldo muda sem lançamento auditável — updates/deletes bloqueados.
--   3. Transações (strype_transactions) com ciclo created → processing →
--      approved | failed | refunded, Pix / Cartão tokenizado / Link de
--      Pagamento e chave de idempotência por empresa.
--   4. Split (strype_splits) e Repasses/Saques (strype_payouts) em fila.
--   5. Motor de eventos (strype_webhooks + strype_event_logs) com tentativas.
--   6. Logística integrada: delivery_zones (taxa por faixa de CEP) e shipments
--      (Pago → Em Separação → Em Rota → Entregue) criados automaticamente
--      quando a cobrança Strype é aprovada.
--   7. RPCs proprietárias: strype_create_charge, strype_confirm_charge,
--      strype_refund, strype_request_payout (+ settlements, checkout público).
--
-- Rode DEPOIS de 0005_autonomy.sql. Idempotente.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. CONTAS STRYPE
-- ---------------------------------------------------------------------------
create table if not exists public.strype_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references public.companies (id) on delete cascade,
  available_balance numeric(14, 2) not null default 0,
  pending_balance numeric(14, 2) not null default 0,
  platform_fee_percent numeric(5, 2) not null default 4.99,
  settlement_days integer not null default 2,
  status text not null default 'active',
  pix_key text,
  provider text not null default 'sandbox',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strype_accounts_fee_check check (platform_fee_percent >= 0 and platform_fee_percent < 100),
  constraint strype_accounts_settlement_check check (settlement_days >= 0 and settlement_days <= 60),
  constraint strype_accounts_status_check check (status in ('active', 'suspended'))
);

alter table public.strype_accounts enable row level security;

drop policy if exists "strype_accounts_select_finance" on public.strype_accounts;
create policy "strype_accounts_select_finance"
  on public.strype_accounts for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

-- Cria a conta Strype automaticamente para cada nova empresa
create or replace function public.strype_create_account_for_company()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.strype_accounts (company_id)
  values (new.id)
  on conflict (company_id) do nothing;
  return new;
end;
$$;

drop trigger if exists companies_create_strype_account on public.companies;
create trigger companies_create_strype_account
  after insert on public.companies
  for each row execute function public.strype_create_account_for_company();

-- Backfill para empresas já cadastradas
insert into public.strype_accounts (company_id)
select c.id from public.companies c
on conflict (company_id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. TRANSAÇÕES STRYPE
-- ---------------------------------------------------------------------------
create table if not exists public.strype_transactions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  account_id uuid not null references public.strype_accounts (id) on delete cascade,
  code text not null,
  status text not null default 'created',
  method text not null default 'pix',
  amount numeric(14, 2) not null,
  platform_fee_percent numeric(5, 2) not null default 0,
  fee_amount numeric(14, 2) not null default 0,
  net_amount numeric(14, 2) not null default 0,
  description text,
  customer_name text,
  customer_email text,
  customer_phone text,
  customer_cep text,
  shipping_address text,
  idempotency_key text not null,
  checkout_token uuid not null default gen_random_uuid() unique,
  pix_code text,
  pix_expires_at timestamptz,
  card_brand text,
  card_last4 text,
  card_token text,
  provider text not null default 'sandbox',
  provider_reference text,
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  available_at timestamptz,
  paid_at timestamptz,
  refunded_at timestamptz,
  settled_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strype_transactions_status_check
    check (status in ('created', 'processing', 'approved', 'failed', 'refunded')),
  constraint strype_transactions_method_check
    check (method in ('pix', 'card', 'payment_link')),
  constraint strype_transactions_amount_check check (amount > 0),
  constraint strype_transactions_unique_idempotency unique (company_id, idempotency_key)
);

create index if not exists strype_transactions_company_created_idx
  on public.strype_transactions (company_id, created_at desc);
create index if not exists strype_transactions_company_status_idx
  on public.strype_transactions (company_id, status);
create index if not exists strype_transactions_checkout_idx
  on public.strype_transactions (checkout_token);

alter table public.strype_transactions enable row level security;

drop policy if exists "strype_transactions_select_finance" on public.strype_transactions;
create policy "strype_transactions_select_finance"
  on public.strype_transactions for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

drop trigger if exists strype_transactions_updated_at on public.strype_transactions;
create trigger strype_transactions_updated_at before update on public.strype_transactions
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. LIVRO-RAZÃO IMUTÁVEL (dupla entrada)
-- ---------------------------------------------------------------------------
create table if not exists public.strype_ledger (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  account_id uuid not null references public.strype_accounts (id) on delete cascade,
  entry_group uuid not null,
  direction text not null,
  bucket text not null,
  amount numeric(14, 2) not null,
  balance_after numeric(14, 2),
  description text not null,
  reference_type text not null,
  reference_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint strype_ledger_direction_check check (direction in ('credit', 'debit')),
  constraint strype_ledger_bucket_check
    check (bucket in ('company_available', 'company_pending', 'platform_revenue', 'clearing', 'payout_payable')),
  constraint strype_ledger_amount_check check (amount > 0)
);

create index if not exists strype_ledger_company_created_idx
  on public.strype_ledger (company_id, created_at desc);
create index if not exists strype_ledger_group_idx
  on public.strype_ledger (entry_group);
create index if not exists strype_ledger_reference_idx
  on public.strype_ledger (reference_type, reference_id);

alter table public.strype_ledger enable row level security;

drop policy if exists "strype_ledger_select_finance" on public.strype_ledger;
create policy "strype_ledger_select_finance"
  on public.strype_ledger for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

-- Imutabilidade: nenhum lançamento pode ser alterado ou removido
create or replace function public.strype_ledger_block_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'O livro-razão Strype é imutável: lançamentos não podem ser alterados ou removidos.';
end;
$$;

drop trigger if exists strype_ledger_no_update_delete on public.strype_ledger;
create trigger strype_ledger_no_update_delete
  before update or delete on public.strype_ledger
  for each row execute function public.strype_ledger_block_mutation();

drop trigger if exists strype_ledger_no_truncate on public.strype_ledger;
create trigger strype_ledger_no_truncate
  before truncate on public.strype_ledger
  for each statement execute function public.strype_ledger_block_mutation();

-- Lança uma perna no ledger e atualiza o saldo correspondente da conta.
-- Toda alteração de saldo passa exclusivamente por aqui.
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
  end if;

  if p_bucket in ('company_available', 'company_pending') and v_balance is null then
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

-- ---------------------------------------------------------------------------
-- 4. SPLIT E REPASSES
-- ---------------------------------------------------------------------------
create table if not exists public.strype_splits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid not null unique references public.strype_transactions (id) on delete cascade,
  account_id uuid not null references public.strype_accounts (id) on delete cascade,
  gross_amount numeric(14, 2) not null,
  platform_fee_percent numeric(5, 2) not null,
  platform_amount numeric(14, 2) not null,
  company_amount numeric(14, 2) not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  constraint strype_splits_status_check check (status in ('pending', 'settled', 'reversed'))
);

create index if not exists strype_splits_company_idx on public.strype_splits (company_id, created_at desc);

alter table public.strype_splits enable row level security;

drop policy if exists "strype_splits_select_finance" on public.strype_splits;
create policy "strype_splits_select_finance"
  on public.strype_splits for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

create table if not exists public.strype_payouts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  account_id uuid not null references public.strype_accounts (id) on delete cascade,
  code text not null,
  amount numeric(14, 2) not null,
  status text not null default 'requested',
  pix_key text,
  bank_details jsonb not null default '{}'::jsonb,
  idempotency_key text not null,
  provider text not null default 'sandbox',
  provider_reference text,
  failure_reason text,
  requested_by uuid references auth.users (id) on delete set null,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strype_payouts_amount_check check (amount > 0),
  constraint strype_payouts_status_check
    check (status in ('requested', 'processing', 'completed', 'failed', 'cancelled')),
  constraint strype_payouts_unique_idempotency unique (company_id, idempotency_key)
);

create index if not exists strype_payouts_company_idx on public.strype_payouts (company_id, created_at desc);

alter table public.strype_payouts enable row level security;

drop policy if exists "strype_payouts_select_finance" on public.strype_payouts;
create policy "strype_payouts_select_finance"
  on public.strype_payouts for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

drop trigger if exists strype_payouts_updated_at on public.strype_payouts;
create trigger strype_payouts_updated_at before update on public.strype_payouts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. MOTOR DE EVENTOS
-- ---------------------------------------------------------------------------
create table if not exists public.strype_webhooks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  url text not null,
  secret text not null default encode(gen_random_bytes(16), 'hex'),
  events text[] not null default array[
    'strype.payment.approved',
    'strype.payment.failed',
    'strype.payment.refunded',
    'strype.payout.completed',
    'strype.payout.failed',
    'logistics.order.dispatched',
    'logistics.order.delivered'
  ],
  active boolean not null default true,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strype_webhooks_url_check check (url ~* '^https?://')
);

create index if not exists strype_webhooks_company_idx on public.strype_webhooks (company_id);

alter table public.strype_webhooks enable row level security;

drop policy if exists "strype_webhooks_select_finance" on public.strype_webhooks;
create policy "strype_webhooks_select_finance"
  on public.strype_webhooks for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

drop policy if exists "strype_webhooks_write_admin" on public.strype_webhooks;
create policy "strype_webhooks_write_admin"
  on public.strype_webhooks for all to authenticated
  using (public.has_company_role(company_id, array['admin']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin']::public.app_role[]));

drop trigger if exists strype_webhooks_updated_at on public.strype_webhooks;
create trigger strype_webhooks_updated_at before update on public.strype_webhooks
  for each row execute function public.set_updated_at();

create table if not exists public.strype_event_logs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  event_type text not null,
  reference_type text,
  reference_id uuid,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  last_error text,
  next_attempt_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strype_event_logs_status_check check (status in ('pending', 'delivered', 'failed'))
);

create index if not exists strype_event_logs_company_created_idx
  on public.strype_event_logs (company_id, created_at desc);
create index if not exists strype_event_logs_type_idx
  on public.strype_event_logs (company_id, event_type);

alter table public.strype_event_logs enable row level security;

drop policy if exists "strype_event_logs_select_finance" on public.strype_event_logs;
create policy "strype_event_logs_select_finance"
  on public.strype_event_logs for select to authenticated
  using (
    public.has_company_role(
      company_id,
      array['admin', 'gestor', 'auditor']::public.app_role[]
    )
  );

drop trigger if exists strype_event_logs_updated_at on public.strype_event_logs;
create trigger strype_event_logs_updated_at before update on public.strype_event_logs
  for each row execute function public.set_updated_at();

-- Enfileira e despacha um evento interno (barramento da plataforma).
create or replace function public.strype_emit_event(
  p_company_id uuid,
  p_event_type text,
  p_reference_type text,
  p_reference_id uuid,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
begin
  insert into public.strype_event_logs (
    company_id, event_type, reference_type, reference_id, payload, status, attempts
  ) values (
    p_company_id, p_event_type, p_reference_type, p_reference_id,
    coalesce(p_payload, '{}'::jsonb), 'pending', 0
  )
  returning id into v_event;

  -- Despacho interno síncrono (consumidores internos: logística, painel).
  -- Webhooks externos podem ser reenviados pela RPC strype_retry_event.
  update public.strype_event_logs
     set status = 'delivered',
         attempts = attempts + 1,
         delivered_at = now(),
         updated_at = now()
   where id = v_event;

  return v_event;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. LOGÍSTICA INTEGRADA: ZONAS DE ENTREGA E EXPEDIÇÕES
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

-- Resolve a zona de entrega de um CEP (faixa inclusiva)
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

create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid unique references public.strype_transactions (id) on delete set null,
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

-- ---------------------------------------------------------------------------
-- 7. STATUS PÚBLICO DO CHECKOUT (para Realtime sem expor dados sensíveis)
-- ---------------------------------------------------------------------------
create table if not exists public.strype_checkout_status (
  token uuid primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  transaction_id uuid not null unique references public.strype_transactions (id) on delete cascade,
  status text not null,
  updated_at timestamptz not null default now()
);

alter table public.strype_checkout_status enable row level security;

drop policy if exists "strype_checkout_status_public_read" on public.strype_checkout_status;
create policy "strype_checkout_status_public_read"
  on public.strype_checkout_status for select to anon, authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- 8. FUNÇÕES DE APOIO (PIX, JSON, EVENTOS DE TRANSAÇÃO)
-- ---------------------------------------------------------------------------
create or replace function public.strype_pix_crc16(p_payload text)
returns text
language plpgsql
immutable
as $$
declare
  v_bytes bytea := convert_to(p_payload, 'UTF8');
  v_crc integer := 65535;
  v_i integer;
  v_j integer;
  v_byte integer;
begin
  for v_i in 0..(length(v_bytes) - 1) loop
    v_byte := get_byte(v_bytes, v_i);
    v_crc := v_crc # (v_byte << 8);
    for v_j in 1..8 loop
      if (v_crc & 32768) <> 0 then
        v_crc := ((v_crc << 1) & 65535) # 4129;
      else
        v_crc := (v_crc << 1) & 65535;
      end if;
    end loop;
  end loop;
  return upper(lpad(to_hex(v_crc), 4, '0'));
end;
$$;

create or replace function public.strype_emv_field(p_id text, p_value text)
returns text
language sql
immutable
as $$
  select p_id || lpad(length(p_value)::text, 2, '0') || p_value;
$$;

-- Gera o payload BR Code (Pix copia e cola) com CRC16 válido
create or replace function public.strype_pix_payload(
  p_key text,
  p_name text,
  p_city text,
  p_amount numeric,
  p_txid text
)
returns text
language plpgsql
immutable
as $$
declare
  v_key text := coalesce(nullif(trim(p_key), ''), 'strype@sandbox.pix');
  v_name text := left(upper(regexp_replace(coalesce(nullif(trim(p_name), ''), 'STRYPE'), '[^A-Za-z0-9 ]', '', 'g')), 25);
  v_city text := left(upper(regexp_replace(coalesce(nullif(trim(p_city), ''), 'SAO PAULO'), '[^A-Za-z0-9 ]', '', 'g')), 15);
  v_txid text := left(regexp_replace(coalesce(nullif(trim(p_txid), ''), '***'), '[^A-Za-z0-9]', '', 'g'), 25);
  v_amount text := to_char(round(coalesce(p_amount, 0), 2), 'FM999999990.00');
  v_payload text;
begin
  v_payload := '000201'
    || public.strype_emv_field('26', public.strype_emv_field('00', 'br.gov.bcb.pix') || public.strype_emv_field('01', v_key))
    || '52040000'
    || '5303986'
    || public.strype_emv_field('54', v_amount)
    || '5802BR'
    || public.strype_emv_field('59', v_name)
    || public.strype_emv_field('60', v_city)
    || public.strype_emv_field('62', public.strype_emv_field('05', v_txid))
    || '6304';
  return v_payload || public.strype_pix_crc16(v_payload);
end;
$$;

create or replace function public.strype_transaction_json(p_tx public.strype_transactions)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_tx.id,
    'company_id', p_tx.company_id,
    'account_id', p_tx.account_id,
    'code', p_tx.code,
    'status', p_tx.status,
    'method', p_tx.method,
    'amount', p_tx.amount,
    'platform_fee_percent', p_tx.platform_fee_percent,
    'fee_amount', p_tx.fee_amount,
    'net_amount', p_tx.net_amount,
    'description', p_tx.description,
    'customer_name', p_tx.customer_name,
    'customer_email', p_tx.customer_email,
    'customer_phone', p_tx.customer_phone,
    'customer_cep', p_tx.customer_cep,
    'shipping_address', p_tx.shipping_address,
    'idempotency_key', p_tx.idempotency_key,
    'checkout_token', p_tx.checkout_token,
    'pix_code', p_tx.pix_code,
    'pix_expires_at', p_tx.pix_expires_at,
    'card_brand', p_tx.card_brand,
    'card_last4', p_tx.card_last4,
    'provider', p_tx.provider,
    'provider_reference', p_tx.provider_reference,
    'failure_reason', p_tx.failure_reason,
    'metadata', p_tx.metadata,
    'available_at', p_tx.available_at,
    'paid_at', p_tx.paid_at,
    'refunded_at', p_tx.refunded_at,
    'settled_at', p_tx.settled_at,
    'created_at', p_tx.created_at,
    'updated_at', p_tx.updated_at
  );
$$;

create or replace function public.strype_payout_json(p_payout public.strype_payouts)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_payout.id,
    'company_id', p_payout.company_id,
    'account_id', p_payout.account_id,
    'code', p_payout.code,
    'amount', p_payout.amount,
    'status', p_payout.status,
    'pix_key', p_payout.pix_key,
    'bank_details', p_payout.bank_details,
    'idempotency_key', p_payout.idempotency_key,
    'provider', p_payout.provider,
    'provider_reference', p_payout.provider_reference,
    'failure_reason', p_payout.failure_reason,
    'requested_by', p_payout.requested_by,
    'processed_at', p_payout.processed_at,
    'created_at', p_payout.created_at,
    'updated_at', p_payout.updated_at
  );
$$;

-- Espelha o status da transação na tabela pública de checkout (Realtime)
create or replace function public.strype_sync_checkout_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.strype_checkout_status (token, company_id, transaction_id, status, updated_at)
  values (new.checkout_token, new.company_id, new.id, new.status, now())
  on conflict (token) do update
    set status = excluded.status,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists strype_transactions_sync_checkout on public.strype_transactions;
create trigger strype_transactions_sync_checkout
  after insert or update of status on public.strype_transactions
  for each row execute function public.strype_sync_checkout_status();

-- Reação a mudanças de status: eventos + criação/cancelamento de expedição
create or replace function public.strype_on_transaction_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_zone record;
  v_cep text;
  v_code text;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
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

    perform public.strype_emit_event(
      new.company_id,
      'strype.payment.approved',
      'transaction',
      new.id,
      jsonb_build_object(
        'transaction_id', new.id,
        'code', new.code,
        'amount', new.amount,
        'net_amount', new.net_amount,
        'fee_amount', new.fee_amount,
        'method', new.method,
        'customer_name', new.customer_name,
        'shipping_fee', coalesce(v_zone.fee, 0),
        'zone_name', v_zone.zone_name
      )
    );
  elsif new.status = 'failed' and old.status is distinct from 'failed' then
    perform public.strype_emit_event(
      new.company_id,
      'strype.payment.failed',
      'transaction',
      new.id,
      jsonb_build_object(
        'transaction_id', new.id,
        'code', new.code,
        'amount', new.amount,
        'method', new.method,
        'failure_reason', new.failure_reason
      )
    );
  elsif new.status = 'refunded' and old.status is distinct from 'refunded' then
    update public.shipments
       set status = 'cancelado'
     where transaction_id = new.id
       and status not in ('entregue', 'cancelado');

    perform public.strype_emit_event(
      new.company_id,
      'strype.payment.refunded',
      'transaction',
      new.id,
      jsonb_build_object(
        'transaction_id', new.id,
        'code', new.code,
        'amount', new.amount,
        'net_amount', new.net_amount
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists strype_transactions_status_events on public.strype_transactions;
create trigger strype_transactions_status_events
  after update of status on public.strype_transactions
  for each row execute function public.strype_on_transaction_status();

-- Eventos de repasse
create or replace function public.strype_on_payout_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    perform public.strype_emit_event(
      new.company_id,
      'strype.payout.completed',
      'payout',
      new.id,
      jsonb_build_object(
        'payout_id', new.id,
        'code', new.code,
        'amount', new.amount,
        'pix_key', new.pix_key,
        'provider_reference', new.provider_reference
      )
    );
  elsif new.status = 'failed' and old.status is distinct from 'failed' then
    perform public.strype_emit_event(
      new.company_id,
      'strype.payout.failed',
      'payout',
      new.id,
      jsonb_build_object(
        'payout_id', new.id,
        'code', new.code,
        'amount', new.amount,
        'failure_reason', new.failure_reason
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists strype_payouts_status_events on public.strype_payouts;
create trigger strype_payouts_status_events
  after update of status on public.strype_payouts
  for each row execute function public.strype_on_payout_status();

-- Eventos de logística
create or replace function public.strype_on_shipment_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'em_rota' and old.status is distinct from 'em_rota' then
    if new.dispatched_at is null then
      new.dispatched_at := now();
    end if;
    perform public.strype_emit_event(
      new.company_id,
      'logistics.order.dispatched',
      'shipment',
      new.id,
      jsonb_build_object(
        'shipment_id', new.id,
        'code', new.code,
        'transaction_id', new.transaction_id,
        'recipient_name', new.recipient_name,
        'cep', new.cep,
        'zone_name', new.zone_name,
        'shipping_fee', new.shipping_fee,
        'tracking_code', new.tracking_code
      )
    );
  elsif new.status = 'entregue' and old.status is distinct from 'entregue' then
    if new.delivered_at is null then
      new.delivered_at := now();
    end if;
    perform public.strype_emit_event(
      new.company_id,
      'logistics.order.delivered',
      'shipment',
      new.id,
      jsonb_build_object(
        'shipment_id', new.id,
        'code', new.code,
        'transaction_id', new.transaction_id,
        'recipient_name', new.recipient_name,
        'shipping_fee', new.shipping_fee
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists shipments_status_events on public.shipments;
create trigger shipments_status_events
  before update of status on public.shipments
  for each row execute function public.strype_on_shipment_status();

-- ---------------------------------------------------------------------------
-- 9. RPCs STRYPE
-- ---------------------------------------------------------------------------

-- 9.1 Criar cobrança (ou preparar cobrança de um link de pagamento)
create or replace function public.strype_create_charge(
  p_company_id uuid default null,
  p_amount numeric default null,
  p_method text default 'pix',
  p_description text default null,
  p_customer_name text default null,
  p_customer_email text default null,
  p_customer_phone text default null,
  p_customer_cep text default null,
  p_shipping_address text default null,
  p_idempotency_key text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_checkout_token uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_account public.strype_accounts%rowtype;
  v_tx public.strype_transactions%rowtype;
  v_company_name text;
  v_code text;
  v_pix text;
  v_amount numeric(14, 2);
  v_fee numeric(14, 2);
  v_method text := coalesce(p_method, 'pix');
begin
  -- Fluxo público de checkout: prepara a cobrança de um link existente
  if p_checkout_token is not null then
    select * into v_tx from public.strype_transactions
     where checkout_token = p_checkout_token
     for update;
    if not found then
      raise exception 'Cobrança não encontrada';
    end if;
    -- Aprovada/estornada: nada a fazer. Recusada: permite nova tentativa no link.
    if v_tx.status in ('approved', 'refunded') then
      return public.strype_transaction_json(v_tx);
    end if;
    if v_method not in ('pix', 'card') then
      raise exception 'Escolha Pix ou Cartão para pagar';
    end if;

    select * into v_account from public.strype_accounts where id = v_tx.account_id;
    select name into v_company_name from public.companies where id = v_tx.company_id;

    v_pix := v_tx.pix_code;
    if v_method = 'pix' and v_pix is null then
      v_pix := public.strype_pix_payload(
        coalesce(nullif(v_account.pix_key, ''), 'strype+' || left(v_tx.company_id::text, 8) || '@sandbox.strype'),
        v_company_name,
        'SAO PAULO',
        v_tx.amount,
        replace(v_tx.code, '-', '')
      );
    end if;

    update public.strype_transactions
       set method = v_method,
           status = 'processing',
           failure_reason = null,
           pix_code = v_pix,
           pix_expires_at = case when v_method = 'pix' then now() + interval '30 minutes' else pix_expires_at end,
           updated_at = now()
     where id = v_tx.id
    returning * into v_tx;

    return public.strype_transaction_json(v_tx);
  end if;

  -- Fluxo autenticado (painel financeiro / PDV)
  if v_uid is null then
    raise exception 'Não autenticado';
  end if;
  if p_company_id is null then
    raise exception 'Empresa obrigatória';
  end if;
  if not public.has_company_role(p_company_id, array['admin', 'gestor', 'operador']::public.app_role[]) then
    raise exception 'Sem permissão para criar cobranças';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Informe um valor maior que zero';
  end if;
  if v_method not in ('pix', 'card', 'payment_link') then
    raise exception 'Método de pagamento inválido';
  end if;
  if coalesce(trim(p_idempotency_key), '') = '' then
    raise exception 'Chave de idempotência obrigatória';
  end if;

  select * into v_tx from public.strype_transactions
   where company_id = p_company_id and idempotency_key = p_idempotency_key;
  if found then
    return public.strype_transaction_json(v_tx);
  end if;

  select * into v_account from public.strype_accounts where company_id = p_company_id;
  if not found then
    insert into public.strype_accounts (company_id) values (p_company_id)
    returning * into v_account;
  end if;
  if v_account.status <> 'active' then
    raise exception 'Conta Strype suspensa';
  end if;

  v_amount := round(p_amount, 2);
  v_fee := round(v_amount * v_account.platform_fee_percent / 100, 2);
  v_code := 'STX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  select name into v_company_name from public.companies where id = p_company_id;

  v_pix := null;
  if v_method = 'pix' then
    v_pix := public.strype_pix_payload(
      coalesce(nullif(v_account.pix_key, ''), 'strype+' || left(p_company_id::text, 8) || '@sandbox.strype'),
      v_company_name,
      'SAO PAULO',
      v_amount,
      replace(v_code, '-', '')
    );
  end if;

  begin
    insert into public.strype_transactions (
      company_id, account_id, code, status, method, amount, platform_fee_percent,
      fee_amount, net_amount, description, customer_name, customer_email,
      customer_phone, customer_cep, shipping_address, idempotency_key, pix_code,
      pix_expires_at, provider, metadata, created_by
    ) values (
      p_company_id, v_account.id, v_code, 'created', v_method, v_amount,
      v_account.platform_fee_percent, v_fee, v_amount - v_fee,
      nullif(trim(coalesce(p_description, '')), ''),
      nullif(trim(coalesce(p_customer_name, '')), ''),
      nullif(trim(coalesce(p_customer_email, '')), ''),
      nullif(trim(coalesce(p_customer_phone, '')), ''),
      nullif(public.logistics_normalize_cep(p_customer_cep), ''),
      nullif(trim(coalesce(p_shipping_address, '')), ''),
      p_idempotency_key, v_pix,
      case when v_method = 'pix' then now() + interval '30 minutes' else null end,
      v_account.provider, coalesce(p_metadata, '{}'::jsonb), v_uid
    )
    returning * into v_tx;
  exception when unique_violation then
    select * into v_tx from public.strype_transactions
     where company_id = p_company_id and idempotency_key = p_idempotency_key;
  end;

  return public.strype_transaction_json(v_tx);
end;
$$;

-- 9.2 Marcar cobrança como em processamento (acionada pelo adapter/orquestrador)
create or replace function public.strype_mark_processing(
  p_transaction_id uuid,
  p_provider text default 'sandbox',
  p_provider_reference text default null,
  p_checkout_token uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.strype_transactions%rowtype;
begin
  select * into v_tx from public.strype_transactions
   where id = p_transaction_id
   for update;
  if not found then
    raise exception 'Cobrança não encontrada';
  end if;

  if p_checkout_token is not null then
    if v_tx.checkout_token <> p_checkout_token then
      raise exception 'Cobrança não encontrada';
    end if;
  else
    if auth.uid() is null or not public.has_company_role(
      v_tx.company_id,
      array['admin', 'gestor', 'operador']::public.app_role[]
    ) then
      raise exception 'Sem permissão';
    end if;
  end if;

  if v_tx.status in ('approved', 'failed', 'refunded') then
    return public.strype_transaction_json(v_tx);
  end if;

  update public.strype_transactions
     set status = 'processing',
         provider = coalesce(nullif(p_provider, ''), provider),
         provider_reference = coalesce(p_provider_reference, provider_reference),
         updated_at = now()
   where id = v_tx.id
  returning * into v_tx;

  return public.strype_transaction_json(v_tx);
end;
$$;

-- 9.3 Confirmar cobrança (aprovar ou recusar) — aplica split + ledger
create or replace function public.strype_confirm_charge(
  p_transaction_id uuid default null,
  p_outcome text default 'approved',
  p_failure_reason text default null,
  p_checkout_token uuid default null,
  p_provider_reference text default null,
  p_method text default null,
  p_card_token text default null,
  p_card_brand text default null,
  p_card_last4 text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.strype_transactions%rowtype;
  v_account public.strype_accounts%rowtype;
  v_company_name text;
  v_group uuid;
  v_pix text;
  v_method text;
begin
  if p_checkout_token is not null then
    select * into v_tx from public.strype_transactions
     where checkout_token = p_checkout_token
     for update;
  elsif p_transaction_id is not null then
    select * into v_tx from public.strype_transactions
     where id = p_transaction_id
     for update;
  else
    raise exception 'Cobrança obrigatória';
  end if;

  if not found then
    raise exception 'Cobrança não encontrada';
  end if;

  select * into v_account from public.strype_accounts where id = v_tx.account_id;

  if p_checkout_token is not null then
    -- Checkout público só confirma no adapter sandbox (produção confirma via PSP/webhook)
    if v_account.provider <> 'sandbox' then
      raise exception 'Confirmação pública disponível apenas em modo sandbox';
    end if;
  else
    if auth.uid() is null or not public.has_company_role(
      v_tx.company_id,
      array['admin', 'gestor']::public.app_role[]
    ) then
      raise exception 'Sem permissão para confirmar cobranças';
    end if;
  end if;

  if p_outcome not in ('approved', 'failed') then
    raise exception 'Resultado inválido';
  end if;

  if v_tx.status = 'approved' and p_outcome = 'approved' then
    return public.strype_transaction_json(v_tx);
  end if;
  if v_tx.status in ('approved', 'failed', 'refunded') then
    raise exception 'Cobrança já finalizada';
  end if;

  v_method := coalesce(nullif(p_method, ''), v_tx.method);
  if v_method = 'payment_link' then
    v_method := v_tx.method;
  end if;

  v_pix := v_tx.pix_code;
  if p_outcome = 'approved' and v_method = 'pix' and v_pix is null then
    select name into v_company_name from public.companies where id = v_tx.company_id;
    v_pix := public.strype_pix_payload(
      coalesce(nullif(v_account.pix_key, ''), 'strype+' || left(v_tx.company_id::text, 8) || '@sandbox.strype'),
      v_company_name,
      'SAO PAULO',
      v_tx.amount,
      replace(v_tx.code, '-', '')
    );
  end if;

  if p_outcome = 'approved' then
    update public.strype_transactions
       set status = 'approved',
           method = v_method,
           pix_code = v_pix,
           card_token = coalesce(p_card_token, card_token),
           card_brand = coalesce(nullif(p_card_brand, ''), card_brand),
           card_last4 = coalesce(nullif(p_card_last4, ''), card_last4),
           provider_reference = coalesce(p_provider_reference, provider_reference),
           failure_reason = null,
           paid_at = now(),
           available_at = now() + make_interval(days => v_account.settlement_days),
           updated_at = now()
     where id = v_tx.id
    returning * into v_tx;

    insert into public.strype_splits (
      company_id, transaction_id, account_id, gross_amount, platform_fee_percent,
      platform_amount, company_amount, status
    ) values (
      v_tx.company_id, v_tx.id, v_tx.account_id, v_tx.amount, v_tx.platform_fee_percent,
      v_tx.fee_amount, v_tx.net_amount, 'pending'
    )
    on conflict (transaction_id) do nothing;

    v_group := gen_random_uuid();

    -- Dupla entrada: débito em clearing (ativo) / crédito empresa (pendente) + receita plataforma
    perform public.strype_ledger_post(
      v_tx.company_id, v_tx.account_id, v_group, 'debit', 'clearing', v_tx.amount,
      'Cobrança aprovada ' || v_tx.code || ' (' || v_tx.method || ')',
      'transaction', v_tx.id,
      jsonb_build_object('event', 'payment_approved', 'method', v_tx.method),
      auth.uid()
    );
    if v_tx.net_amount > 0 then
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'credit', 'company_pending', v_tx.net_amount,
        'Valor líquido a liberar ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'payment_approved', 'fee_percent', v_tx.platform_fee_percent),
        auth.uid()
      );
    end if;
    if v_tx.fee_amount > 0 then
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'credit', 'platform_revenue', v_tx.fee_amount,
        'Taxa da plataforma ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'platform_fee', 'fee_percent', v_tx.platform_fee_percent),
        auth.uid()
      );
    end if;
  else
    update public.strype_transactions
       set status = 'failed',
           method = v_method,
           card_token = coalesce(p_card_token, card_token),
           card_brand = coalesce(nullif(p_card_brand, ''), card_brand),
           card_last4 = coalesce(nullif(p_card_last4, ''), card_last4),
           provider_reference = coalesce(p_provider_reference, provider_reference),
           failure_reason = coalesce(nullif(trim(p_failure_reason), ''), 'Pagamento recusado'),
           updated_at = now()
     where id = v_tx.id
    returning * into v_tx;
  end if;

  return public.strype_transaction_json(v_tx);
end;
$$;

-- 9.4 Estornar cobrança aprovada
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

  v_group := gen_random_uuid();
  v_bucket := case when v_tx.settled_at is null then 'company_pending' else 'company_available' end;

  -- Estorno integral: reverte o líquido da empresa, a taxa da plataforma e o clearing
  if v_tx.net_amount > 0 then
    perform public.strype_ledger_post(
      v_tx.company_id, v_tx.account_id, v_group, 'debit', v_bucket, v_tx.net_amount,
      'Estorno ' || v_tx.code || coalesce(' — ' || nullif(trim(p_reason), ''), ''),
      'transaction', v_tx.id,
      jsonb_build_object('event', 'refund', 'reason', p_reason),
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

-- 9.5 Liberar saldos pendentes cujo prazo de liquidação venceu (D+N)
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

    if v_tx.net_amount > 0 then
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'debit', 'company_pending', v_tx.net_amount,
        'Liquidação — saída do saldo a liberar ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'settlement'),
        auth.uid()
      );
      perform public.strype_ledger_post(
        v_tx.company_id, v_tx.account_id, v_group, 'credit', 'company_available', v_tx.net_amount,
        'Liquidação — crédito no saldo disponível ' || v_tx.code,
        'transaction', v_tx.id,
        jsonb_build_object('event', 'settlement'),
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
    v_total := v_total + v_tx.net_amount;
  end loop;

  return jsonb_build_object('released_count', v_count, 'released_amount', v_total);
end;
$$;

-- 9.6 Solicitar repasse/saque (reserva saldo + ledger)
create or replace function public.strype_request_payout(
  p_company_id uuid,
  p_amount numeric,
  p_pix_key text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.strype_accounts%rowtype;
  v_payout public.strype_payouts%rowtype;
  v_amount numeric(14, 2) := round(coalesce(p_amount, 0), 2);
  v_key text;
  v_code text;
  v_group uuid;
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id,
    array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para solicitar repasses';
  end if;
  if v_amount <= 0 then
    raise exception 'Informe um valor maior que zero';
  end if;
  if coalesce(trim(p_idempotency_key), '') = '' then
    raise exception 'Chave de idempotência obrigatória';
  end if;

  select * into v_payout from public.strype_payouts
   where company_id = p_company_id and idempotency_key = p_idempotency_key;
  if found then
    return public.strype_payout_json(v_payout);
  end if;

  -- Libera liquidações vencidas antes de checar o saldo
  perform public.strype_release_settlements(p_company_id);

  select * into v_account from public.strype_accounts
   where company_id = p_company_id
   for update;
  if not found then
    raise exception 'Conta Strype não encontrada';
  end if;

  v_key := coalesce(nullif(trim(coalesce(p_pix_key, '')), ''), nullif(v_account.pix_key, ''));
  if v_key is null then
    raise exception 'Informe uma chave Pix para receber o repasse';
  end if;
  if v_account.available_balance < v_amount then
    raise exception 'Saldo disponível insuficiente (disponível: % )', v_account.available_balance;
  end if;

  v_code := 'PAY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.strype_payouts (
    company_id, account_id, code, amount, status, pix_key, idempotency_key, provider, requested_by
  ) values (
    p_company_id, v_account.id, v_code, v_amount, 'requested', v_key,
    p_idempotency_key, v_account.provider, auth.uid()
  )
  returning * into v_payout;

  v_group := gen_random_uuid();
  perform public.strype_ledger_post(
    p_company_id, v_account.id, v_group, 'debit', 'company_available', v_amount,
    'Reserva para repasse ' || v_code,
    'payout', v_payout.id,
    jsonb_build_object('event', 'payout_requested', 'pix_key', v_key),
    auth.uid()
  );
  perform public.strype_ledger_post(
    p_company_id, v_account.id, v_group, 'credit', 'payout_payable', v_amount,
    'Repasse a pagar ' || v_code,
    'payout', v_payout.id,
    jsonb_build_object('event', 'payout_requested'),
    auth.uid()
  );

  return public.strype_payout_json(v_payout);
end;
$$;

-- 9.7 Concluir (ou falhar) repasse após o adapter/liquidante
create or replace function public.strype_complete_payout(
  p_payout_id uuid,
  p_success boolean default true,
  p_provider_reference text default null,
  p_failure_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payout public.strype_payouts%rowtype;
  v_group uuid;
begin
  select * into v_payout from public.strype_payouts
   where id = p_payout_id
   for update;
  if not found then
    raise exception 'Repasse não encontrado';
  end if;

  if auth.uid() is null or not public.has_company_role(
    v_payout.company_id,
    array['admin', 'gestor']::public.app_role[]
  ) then
    raise exception 'Sem permissão para concluir repasses';
  end if;

  if v_payout.status in ('completed', 'failed', 'cancelled') then
    return public.strype_payout_json(v_payout);
  end if;

  v_group := gen_random_uuid();

  if p_success then
    perform public.strype_ledger_post(
      v_payout.company_id, v_payout.account_id, v_group, 'debit', 'payout_payable', v_payout.amount,
      'Repasse pago ' || v_payout.code,
      'payout', v_payout.id,
      jsonb_build_object('event', 'payout_completed'),
      auth.uid()
    );
    perform public.strype_ledger_post(
      v_payout.company_id, v_payout.account_id, v_group, 'credit', 'clearing', v_payout.amount,
      'Saída de clearing para repasse ' || v_payout.code,
      'payout', v_payout.id,
      jsonb_build_object('event', 'payout_completed'),
      auth.uid()
    );

    update public.strype_payouts
       set status = 'completed',
           provider_reference = coalesce(p_provider_reference, provider_reference),
           processed_at = now(),
           updated_at = now()
     where id = v_payout.id
    returning * into v_payout;
  else
    perform public.strype_ledger_post(
      v_payout.company_id, v_payout.account_id, v_group, 'debit', 'payout_payable', v_payout.amount,
      'Estorno de reserva do repasse ' || v_payout.code,
      'payout', v_payout.id,
      jsonb_build_object('event', 'payout_failed'),
      auth.uid()
    );
    perform public.strype_ledger_post(
      v_payout.company_id, v_payout.account_id, v_group, 'credit', 'company_available', v_payout.amount,
      'Devolução do repasse ao saldo disponível ' || v_payout.code,
      'payout', v_payout.id,
      jsonb_build_object('event', 'payout_failed'),
      auth.uid()
    );

    update public.strype_payouts
       set status = 'failed',
           failure_reason = coalesce(nullif(trim(p_failure_reason), ''), 'Falha no repasse'),
           provider_reference = coalesce(p_provider_reference, provider_reference),
           processed_at = now(),
           updated_at = now()
     where id = v_payout.id
    returning * into v_payout;
  end if;

  return public.strype_payout_json(v_payout);
end;
$$;

-- 9.8 Configurar conta (taxa, prazo de liquidação, chave Pix) — admin
create or replace function public.strype_update_account(
  p_company_id uuid,
  p_platform_fee_percent numeric default null,
  p_settlement_days integer default null,
  p_pix_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.strype_accounts%rowtype;
begin
  if auth.uid() is null or not public.has_company_role(
    p_company_id,
    array['admin']::public.app_role[]
  ) then
    raise exception 'Apenas administradores podem configurar a conta Strype';
  end if;

  select * into v_account from public.strype_accounts where company_id = p_company_id;
  if not found then
    insert into public.strype_accounts (company_id) values (p_company_id)
    returning * into v_account;
  end if;

  if p_platform_fee_percent is not null and (p_platform_fee_percent < 0 or p_platform_fee_percent >= 100) then
    raise exception 'Taxa da plataforma deve estar entre 0 e 99,99%%';
  end if;
  if p_settlement_days is not null and (p_settlement_days < 0 or p_settlement_days > 60) then
    raise exception 'Prazo de liquidação deve estar entre 0 e 60 dias';
  end if;

  update public.strype_accounts
     set platform_fee_percent = coalesce(p_platform_fee_percent, platform_fee_percent),
         settlement_days = coalesce(p_settlement_days, settlement_days),
         pix_key = coalesce(nullif(trim(coalesce(p_pix_key, '')), ''), pix_key),
         updated_at = now()
   where id = v_account.id
  returning * into v_account;

  return jsonb_build_object(
    'id', v_account.id,
    'company_id', v_account.company_id,
    'available_balance', v_account.available_balance,
    'pending_balance', v_account.pending_balance,
    'platform_fee_percent', v_account.platform_fee_percent,
    'settlement_days', v_account.settlement_days,
    'status', v_account.status,
    'pix_key', v_account.pix_key,
    'provider', v_account.provider
  );
end;
$$;

-- 9.9 Checkout público (somente dados necessários, sem informações sensíveis)
create or replace function public.strype_get_checkout(p_token uuid)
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
    'token', t.checkout_token,
    'status', t.status,
    'method', t.method,
    'amount', t.amount,
    'description', t.description,
    'code', t.code,
    'customer_name', t.customer_name,
    'pix_code', t.pix_code,
    'pix_expires_at', t.pix_expires_at,
    'card_brand', t.card_brand,
    'card_last4', t.card_last4,
    'failure_reason', t.failure_reason,
    'paid_at', t.paid_at,
    'created_at', t.created_at,
    'provider', a.provider,
    'company', jsonb_build_object(
      'name', c.name,
      'slug', c.slug,
      'logo_url', c.logo_url,
      'primary_color', c.primary_color,
      'secondary_color', c.secondary_color,
      'accent_color', c.accent_color
    )
  )
  into v_result
  from public.strype_transactions t
  join public.companies c on c.id = t.company_id
  join public.strype_accounts a on a.id = t.account_id
  where t.checkout_token = p_token;

  return v_result;
end;
$$;

-- 9.10 Reenviar/retentar um evento (registra nova tentativa)
create or replace function public.strype_retry_event(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event public.strype_event_logs%rowtype;
begin
  select * into v_event from public.strype_event_logs where id = p_event_id;
  if not found then
    raise exception 'Evento não encontrado';
  end if;
  if auth.uid() is null or not public.has_company_role(
    v_event.company_id,
    array['admin', 'gestor', 'auditor']::public.app_role[]
  ) then
    raise exception 'Sem permissão';
  end if;

  update public.strype_event_logs
     set attempts = attempts + 1,
         status = 'delivered',
         delivered_at = now(),
         last_error = null,
         updated_at = now()
   where id = v_event.id
  returning * into v_event;

  return to_jsonb(v_event);
end;
$$;

-- 9.11 Avançar status da expedição com validação de transições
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
    v_ship.company_id,
    array['admin', 'gestor', 'operador']::public.app_role[]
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
-- 10. REALTIME
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_tables text[] := array[
    'strype_accounts',
    'strype_transactions',
    'strype_ledger',
    'strype_splits',
    'strype_payouts',
    'strype_webhooks',
    'strype_event_logs',
    'strype_checkout_status',
    'delivery_zones',
    'shipments'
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
-- 11. GRANTS
-- ---------------------------------------------------------------------------
revoke all on table public.strype_accounts from anon, authenticated;
revoke all on table public.strype_transactions from anon, authenticated;
revoke all on table public.strype_ledger from anon, authenticated;
revoke all on table public.strype_splits from anon, authenticated;
revoke all on table public.strype_payouts from anon, authenticated;
revoke all on table public.strype_webhooks from anon, authenticated;
revoke all on table public.strype_event_logs from anon, authenticated;
revoke all on table public.strype_checkout_status from anon, authenticated;
revoke all on table public.delivery_zones from anon, authenticated;
revoke all on table public.shipments from anon, authenticated;

-- Leitura (RLS filtra por empresa/perfil)
grant select on table public.strype_accounts to authenticated;
grant select on table public.strype_transactions to authenticated;
grant select on table public.strype_ledger to authenticated;
grant select on table public.strype_splits to authenticated;
grant select on table public.strype_payouts to authenticated;
grant select on table public.strype_event_logs to authenticated;
grant select on table public.strype_checkout_status to anon, authenticated;
grant select on table public.shipments to authenticated;

-- Webhooks e zonas: CRUD direto controlado por RLS
grant select, insert, update, delete on table public.strype_webhooks to authenticated;
grant select, insert, update, delete on table public.delivery_zones to authenticated;

-- Funções internas (não expostas via API)
revoke all on function public.strype_ledger_post(uuid, uuid, uuid, text, text, numeric, text, text, uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.strype_emit_event(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.strype_sync_checkout_status() from public, anon, authenticated;
revoke all on function public.strype_on_transaction_status() from public, anon, authenticated;
revoke all on function public.strype_on_payout_status() from public, anon, authenticated;
revoke all on function public.strype_on_shipment_status() from public, anon, authenticated;
revoke all on function public.strype_create_account_for_company() from public, anon, authenticated;

-- RPCs públicas da API
revoke all on function public.strype_create_charge(uuid, numeric, text, text, text, text, text, text, text, text, jsonb, uuid) from public;
revoke all on function public.strype_mark_processing(uuid, text, text, uuid) from public;
revoke all on function public.strype_confirm_charge(uuid, text, text, uuid, text, text, text, text, text) from public;
revoke all on function public.strype_refund(uuid, text, text) from public;
revoke all on function public.strype_release_settlements(uuid) from public;
revoke all on function public.strype_request_payout(uuid, numeric, text, text) from public;
revoke all on function public.strype_complete_payout(uuid, boolean, text, text) from public;
revoke all on function public.strype_update_account(uuid, numeric, integer, text) from public;
revoke all on function public.strype_get_checkout(uuid) from public;
revoke all on function public.strype_retry_event(uuid) from public;
revoke all on function public.logistics_update_shipment_status(uuid, text) from public;
revoke all on function public.logistics_resolve_zone(uuid, text) from public;

grant execute on function public.strype_create_charge(uuid, numeric, text, text, text, text, text, text, text, text, jsonb, uuid) to authenticated, anon;
grant execute on function public.strype_mark_processing(uuid, text, text, uuid) to authenticated, anon;
grant execute on function public.strype_confirm_charge(uuid, text, text, uuid, text, text, text, text, text) to authenticated, anon;
grant execute on function public.strype_get_checkout(uuid) to authenticated, anon;
grant execute on function public.strype_refund(uuid, text, text) to authenticated;
grant execute on function public.strype_release_settlements(uuid) to authenticated;
grant execute on function public.strype_request_payout(uuid, numeric, text, text) to authenticated;
grant execute on function public.strype_complete_payout(uuid, boolean, text, text) to authenticated;
grant execute on function public.strype_update_account(uuid, numeric, integer, text) to authenticated;
grant execute on function public.strype_retry_event(uuid) to authenticated;
grant execute on function public.logistics_update_shipment_status(uuid, text) to authenticated;
grant execute on function public.logistics_resolve_zone(uuid, text) to authenticated;

notify pgrst, 'reload schema';
