-- ============================================================================
-- 0002_rls.sql
-- Row Level Security: isolamento por empresa (tenant) + permissões por perfil
-- Perfis: admin | gestor | operador | auditor
-- Rode DEPOIS de 0001_schema.sql.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Grants (Supabase já concede por padrão; explícito para clareza)
-- ---------------------------------------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- COMPANIES
-- ---------------------------------------------------------------------------
alter table public.companies enable row level security;

create policy "companies_select_members"
  on public.companies for select to authenticated
  using (public.is_company_member(id));

create policy "companies_update_admin"
  on public.companies for update to authenticated
  using (public.has_company_role(id, array['admin']::public.app_role[]))
  with check (public.has_company_role(id, array['admin']::public.app_role[]));

create policy "companies_delete_admin"
  on public.companies for delete to authenticated
  using (public.has_company_role(id, array['admin']::public.app_role[]));

-- INSERT é feito pela RPC public.create_company() (security definer).

-- ---------------------------------------------------------------------------
-- PROFILES
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;

create policy "profiles_select_self_or_coworkers"
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_company_with(id));

create policy "profiles_insert_self"
  on public.profiles for insert to authenticated
  with check (id = auth.uid());

create policy "profiles_update_self"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- ---------------------------------------------------------------------------
-- COMPANY_MEMBERS
-- ---------------------------------------------------------------------------
alter table public.company_members enable row level security;

create policy "members_select_company"
  on public.company_members for select to authenticated
  using (public.is_company_member(company_id));

create policy "members_insert_admin"
  on public.company_members for insert to authenticated
  with check (public.has_company_role(company_id, array['admin']::public.app_role[]));

create policy "members_update_admin"
  on public.company_members for update to authenticated
  using (public.has_company_role(company_id, array['admin']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin']::public.app_role[]));

create policy "members_delete_admin"
  on public.company_members for delete to authenticated
  using (public.has_company_role(company_id, array['admin']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- ESTOQUE: stock_items
-- ---------------------------------------------------------------------------
alter table public.stock_items enable row level security;

create policy "stock_items_select_members"
  on public.stock_items for select to authenticated
  using (public.is_company_member(company_id));

create policy "stock_items_insert_admin_gestor"
  on public.stock_items for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

create policy "stock_items_update_admin_gestor"
  on public.stock_items for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

create policy "stock_items_delete_admin_gestor"
  on public.stock_items for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- ESTOQUE: stock_movements
-- ---------------------------------------------------------------------------
alter table public.stock_movements enable row level security;

create policy "stock_movements_select_members"
  on public.stock_movements for select to authenticated
  using (public.is_company_member(company_id));

create policy "stock_movements_insert_operacional"
  on public.stock_movements for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "stock_movements_update_admin_gestor"
  on public.stock_movements for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

create policy "stock_movements_delete_admin_gestor"
  on public.stock_movements for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- REQUISIÇÕES
-- ---------------------------------------------------------------------------
alter table public.requisitions enable row level security;

create policy "requisitions_select_members"
  on public.requisitions for select to authenticated
  using (public.is_company_member(company_id));

create policy "requisitions_insert_operacional"
  on public.requisitions for insert to authenticated
  with check (
    public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[])
    and (requested_by = auth.uid() or public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  );

create policy "requisitions_update_admin_gestor"
  on public.requisitions for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

create policy "requisitions_update_operador_own"
  on public.requisitions for update to authenticated
  using (
    public.has_company_role(company_id, array['operador']::public.app_role[])
    and requested_by = auth.uid()
    and status in ('rascunho', 'pendente')
  )
  with check (
    public.has_company_role(company_id, array['operador']::public.app_role[])
    and requested_by = auth.uid()
    and status in ('rascunho', 'pendente', 'cancelada')
  );

create policy "requisitions_delete_admin_gestor"
  on public.requisitions for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.requisition_items enable row level security;

create policy "requisition_items_select_members"
  on public.requisition_items for select to authenticated
  using (public.is_company_member(company_id));

create policy "requisition_items_insert_operacional"
  on public.requisition_items for insert to authenticated
  with check (
    public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[])
    or (
      public.has_company_role(company_id, array['operador']::public.app_role[])
      and exists (
        select 1 from public.requisitions r
        where r.id = requisition_id and r.requested_by = auth.uid()
          and r.status in ('rascunho', 'pendente')
      )
    )
  );

create policy "requisition_items_update_operacional"
  on public.requisition_items for update to authenticated
  using (
    public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[])
    or (
      public.has_company_role(company_id, array['operador']::public.app_role[])
      and exists (
        select 1 from public.requisitions r
        where r.id = requisition_id and r.requested_by = auth.uid()
          and r.status in ('rascunho', 'pendente')
      )
    )
  );

create policy "requisition_items_delete_operacional"
  on public.requisition_items for delete to authenticated
  using (
    public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[])
    or (
      public.has_company_role(company_id, array['operador']::public.app_role[])
      and exists (
        select 1 from public.requisitions r
        where r.id = requisition_id and r.requested_by = auth.uid()
          and r.status in ('rascunho', 'pendente')
      )
    )
  );

-- ---------------------------------------------------------------------------
-- CHECKLIST
-- ---------------------------------------------------------------------------
alter table public.checklist_templates enable row level security;

create policy "checklist_templates_select_members"
  on public.checklist_templates for select to authenticated
  using (public.is_company_member(company_id));

create policy "checklist_templates_write_admin_gestor"
  on public.checklist_templates for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.checklist_runs enable row level security;

create policy "checklist_runs_select_members"
  on public.checklist_runs for select to authenticated
  using (public.is_company_member(company_id));

create policy "checklist_runs_insert_operacional"
  on public.checklist_runs for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "checklist_runs_update_operacional"
  on public.checklist_runs for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "checklist_runs_delete_admin_gestor"
  on public.checklist_runs for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.checklist_run_items enable row level security;

create policy "checklist_run_items_select_members"
  on public.checklist_run_items for select to authenticated
  using (public.is_company_member(company_id));

create policy "checklist_run_items_write_operacional"
  on public.checklist_run_items for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- LANCHONETE
-- ---------------------------------------------------------------------------
alter table public.lanchonete_products enable row level security;

create policy "lanchonete_products_select_members"
  on public.lanchonete_products for select to authenticated
  using (public.is_company_member(company_id));

create policy "lanchonete_products_write_admin_gestor"
  on public.lanchonete_products for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.lanchonete_orders enable row level security;

create policy "lanchonete_orders_select_members"
  on public.lanchonete_orders for select to authenticated
  using (public.is_company_member(company_id));

create policy "lanchonete_orders_insert_operacional"
  on public.lanchonete_orders for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "lanchonete_orders_update_operacional"
  on public.lanchonete_orders for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "lanchonete_orders_delete_admin_gestor"
  on public.lanchonete_orders for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

alter table public.lanchonete_order_items enable row level security;

create policy "lanchonete_order_items_select_members"
  on public.lanchonete_order_items for select to authenticated
  using (public.is_company_member(company_id));

create policy "lanchonete_order_items_write_operacional"
  on public.lanchonete_order_items for all to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- PAINEL CALDEIRA
-- ---------------------------------------------------------------------------
alter table public.caldeira_production enable row level security;

create policy "caldeira_production_select_members"
  on public.caldeira_production for select to authenticated
  using (public.is_company_member(company_id));

create policy "caldeira_production_insert_operacional"
  on public.caldeira_production for insert to authenticated
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "caldeira_production_update_operacional"
  on public.caldeira_production for update to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]))
  with check (public.has_company_role(company_id, array['admin', 'gestor', 'operador']::public.app_role[]));

create policy "caldeira_production_delete_admin_gestor"
  on public.caldeira_production for delete to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- AUDITORIA (somente leitura; escrita só via trigger security definer)
-- ---------------------------------------------------------------------------
alter table public.audit_logs enable row level security;

create policy "audit_logs_select_autorizados"
  on public.audit_logs for select to authenticated
  using (public.has_company_role(company_id, array['admin', 'gestor', 'auditor']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- RPC: criar empresa (onboarding) — cria a empresa e o vínculo admin
-- ---------------------------------------------------------------------------
create or replace function public.create_company(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_slug), '') = '' then
    raise exception 'Nome e slug são obrigatórios';
  end if;

  insert into public.companies (name, slug)
  values (trim(p_name), lower(trim(p_slug)))
  returning id into v_company;

  insert into public.company_members (company_id, user_id, role)
  values (v_company, auth.uid(), 'admin');

  return v_company;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: adicionar membro por e-mail (apenas admin da empresa)
-- ---------------------------------------------------------------------------
create or replace function public.add_company_member(
  p_company_id uuid,
  p_email text,
  p_role public.app_role default 'operador'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid;
begin
  if not public.has_company_role(p_company_id, array['admin']::public.app_role[]) then
    raise exception 'Apenas administradores podem adicionar membros';
  end if;

  select id into v_user from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if v_user is null then
    raise exception 'Usuário não encontrado. Ele precisa criar a conta antes de ser adicionado.';
  end if;

  insert into public.company_members (company_id, user_id, role)
  values (p_company_id, v_user, p_role)
  on conflict (company_id, user_id) do update set role = excluded.role;
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: registrar movimentação de estoque de forma atômica
--   entrada  -> soma
--   saida    -> subtrai
--   quebra   -> subtrai
--   ajuste   -> define o saldo como o valor informado
-- ---------------------------------------------------------------------------
create or replace function public.register_stock_movement(
  p_item_id uuid,
  p_type public.movement_type,
  p_quantity numeric,
  p_reason text default null
)
returns public.stock_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.stock_items;
  v_delta numeric;
begin
  select * into v_item from public.stock_items where id = p_item_id for update;
  if not found then
    raise exception 'Item de estoque não encontrado';
  end if;

  if not public.has_company_role(v_item.company_id, array['admin', 'gestor', 'operador']::public.app_role[]) then
    raise exception 'Sem permissão para movimentar o estoque';
  end if;

  if p_quantity is null or p_quantity < 0 then
    raise exception 'Quantidade inválida';
  end if;

  if p_type = 'ajuste' then
    v_delta := p_quantity - v_item.current_stock;
  elsif p_type in ('entrada') then
    v_delta := p_quantity;
  else
    v_delta := -p_quantity;
  end if;

  insert into public.stock_movements (company_id, item_id, type, quantity, reason, created_by)
  values (v_item.company_id, p_item_id, p_type, p_quantity, p_reason, auth.uid());

  update public.stock_items
     set current_stock = greatest(current_stock + v_delta, 0)
   where id = p_item_id
   returning * into v_item;

  return v_item;
end;
$$;

grant execute on function public.create_company(text, text) to authenticated;
grant execute on function public.add_company_member(uuid, text, public.app_role) to authenticated;
grant execute on function public.register_stock_movement(uuid, public.movement_type, numeric, text) to authenticated;
grant execute on function public.is_company_member(uuid) to authenticated;
grant execute on function public.has_company_role(uuid, public.app_role[]) to authenticated;
grant execute on function public.shares_company_with(uuid) to authenticated;
grant execute on function public.current_company_role(uuid) to authenticated;
