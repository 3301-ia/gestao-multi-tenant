-- ============================================================================
-- 0010_hardening.sql
-- Hardening do núcleo multi-tenant (escopo enxuto)
-- Rode DEPOIS de 0009_totem_fifo.sql. Idempotente.
--
-- Contém apenas:
--   1. Trava de último admin ativo (public.tg_keep_one_admin)
--   2. Bloqueio de troca de company_id + carimbo de autoria (public.tg_stamp)
--   3. Revisão dos GRANTs amplos de 0002_rls.sql sobre as tabelas de 0001_schema.sql
--   4. Restrição de UPDATE em public.profiles apenas para a coluna full_name
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Trava de último admin ativo em public.company_members
-- ---------------------------------------------------------------------------
create or replace function public.tg_keep_one_admin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_other_admins int;
begin
  if old.role <> 'admin' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'UPDATE'
     and new.role = 'admin'
     and new.company_id = old.company_id then
    return new;
  end if;

  -- Permite cascade quando a própria empresa está sendo excluída.
  if not exists (select 1 from public.companies where id = old.company_id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  select count(*) into v_other_admins
    from (
      select 1
        from public.company_members
       where company_id = old.company_id
         and role = 'admin'
         and user_id <> old.user_id
       for update
    ) s;

  if v_other_admins = 0 then
    raise exception 'A empresa precisa manter pelo menos um administrador ativo.';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists company_members_keep_one_admin on public.company_members;
create trigger company_members_keep_one_admin
  before update or delete on public.company_members
  for each row execute function public.tg_keep_one_admin();

-- ---------------------------------------------------------------------------
-- 2. Bloqueio de troca de company_id + carimbo de autoria (tg_stamp)
-- ---------------------------------------------------------------------------
create or replace function public.tg_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);

    if v_old ? 'company_id'
       and (v_old ->> 'company_id') is distinct from (v_new ->> 'company_id') then
      raise exception 'Não é permitido alterar company_id de um registro existente (%).', tg_table_name;
    end if;

    -- Mantém imutável o autor original quando a alteração vem de sessão autenticada.
    if v_uid is not null then
      if v_old ? 'created_by'
         and (v_old ->> 'created_by') is distinct from (v_new ->> 'created_by') then
        new := jsonb_populate_record(new, jsonb_build_object('created_by', v_old -> 'created_by'));
      end if;
      if v_old ? 'requested_by'
         and (v_old ->> 'requested_by') is distinct from (v_new ->> 'requested_by') then
        new := jsonb_populate_record(new, jsonb_build_object('requested_by', v_old -> 'requested_by'));
      end if;
      if v_old ? 'executed_by'
         and (v_old ->> 'executed_by') is distinct from (v_new ->> 'executed_by') then
        new := jsonb_populate_record(new, jsonb_build_object('executed_by', v_old -> 'executed_by'));
      end if;
    end if;

    if v_new ? 'updated_at' then
      new := jsonb_populate_record(new, jsonb_build_object('updated_at', now()));
    end if;
  elsif tg_op = 'INSERT' and v_uid is not null then
    v_new := to_jsonb(new);
    if v_new ? 'created_by' then
      new := jsonb_populate_record(new, jsonb_build_object('created_by', v_uid));
    end if;
    if v_new ? 'requested_by' then
      new := jsonb_populate_record(new, jsonb_build_object('requested_by', v_uid));
    end if;
    if v_new ? 'executed_by' then
      new := jsonb_populate_record(new, jsonb_build_object('executed_by', v_uid));
    end if;
  end if;

  return new;
end;
$$;

do $$
declare
  v_table text;
  v_tables text[] := array[
    'company_members',
    'stock_items',
    'stock_movements',
    'requisitions',
    'requisition_items',
    'checklist_templates',
    'checklist_runs',
    'checklist_run_items',
    'lanchonete_products',
    'lanchonete_orders',
    'lanchonete_order_items',
    'caldeira_production'
  ];
begin
  foreach v_table in array v_tables loop
    execute format('drop trigger if exists %I_stamp on public.%I', v_table, v_table);
    execute format(
      'create trigger %I_stamp before insert or update on public.%I for each row execute function public.tg_stamp()',
      v_table, v_table
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Revisão dos GRANTs amplos de 0002_rls.sql sobre tabelas de 0001_schema.sql
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;

-- Remove o grant genérico (select, insert, update, delete) nas tabelas de 0001_schema.sql
-- e devolve apenas o que cada tabela realmente precisa sob RLS.
revoke all on table
  public.companies,
  public.company_members,
  public.audit_logs,
  public.stock_items,
  public.stock_movements,
  public.requisitions,
  public.requisition_items,
  public.checklist_templates,
  public.checklist_runs,
  public.checklist_run_items,
  public.lanchonete_products,
  public.lanchonete_orders,
  public.lanchonete_order_items,
  public.caldeira_production
from authenticated;

-- companies: INSERT é exclusivo da RPC public.create_company() (security definer)
grant select, update, delete on public.companies to authenticated;

-- company_members: RLS restringe escrita ao admin
grant select, insert, update, delete on public.company_members to authenticated;

-- audit_logs: somente leitura pelo app (gravação exclusiva pelos triggers)
grant select on public.audit_logs to authenticated;

-- stock_movements: livro-razão append-only (sem UPDATE/DELETE direto pelo app)
grant select, insert on public.stock_movements to authenticated;

-- Demais tabelas operacionais de 0001_schema.sql (governadas por RLS por perfil)
grant select, insert, update, delete on
  public.stock_items,
  public.requisitions,
  public.requisition_items,
  public.checklist_templates,
  public.checklist_runs,
  public.checklist_run_items,
  public.lanchonete_products,
  public.lanchonete_orders,
  public.lanchonete_order_items,
  public.caldeira_production
to authenticated;

-- Funções de trigger não devem ser executáveis diretamente por clientes
revoke execute on function public.set_updated_at() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.audit_row_change() from public, anon, authenticated;
revoke execute on function public.tg_keep_one_admin() from public, anon, authenticated;
revoke execute on function public.tg_stamp() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Restrição de UPDATE em public.profiles apenas para full_name
-- ---------------------------------------------------------------------------
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
-- INSERT em profiles ocorre pelo trigger on_auth_user_created (handle_new_user).
