-- ============================================================================
-- 0009 — Fila do Totem em FIFO (mais antigo primeiro)
-- A fila operacional (Pago / Em preparo / Pronto) passa a listar os pedidos
-- por paid_at ascendente, garantindo atendimento FIFO e evitando que pedidos
-- antigos fiquem de fora do limite quando há muitos pedidos recentes.
-- ============================================================================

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
  ) order by o.paid_at asc nulls last, o.created_at asc, o.code asc), '[]'::jsonb)
  into v_result
  from (
    select * from public.totem_orders
     where company_id = p_company_id
     order by paid_at asc nulls last, created_at asc, code asc
     limit greatest(1, least(p_limit, 200))
  ) o;
  return v_result;
end;
$$;

grant execute on function public.list_totem_orders(uuid, int) to authenticated;
