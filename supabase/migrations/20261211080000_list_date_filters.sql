-- Forward-only admin/manager list filters.
--
-- The existing search_orders signature is already applied. Add an explicit
-- date-bounded replacement so callers cannot accidentally use an unbounded
-- date filter, and remove the superseded signature rather than leaving a
-- second callable path.

drop function if exists public.search_orders(
  public.order_status, uuid, text, integer, integer
);

create or replace function public.search_orders(
  p_status public.order_status default null,
  p_branch_id uuid default null,
  p_search text default null,
  p_limit integer default 25,
  p_offset integer default 0,
  p_start timestamptz default null,
  p_end timestamptz default null
)
returns table (
  id uuid,
  order_no text,
  customer_name text,
  service_type text,
  status public.order_status,
  quoted_price_sen bigint,
  assigned_technician_name text,
  branch_id uuid,
  branch_name text,
  created_at timestamptz,
  scheduled_at timestamptz,
  version integer,
  total_count bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_total bigint;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  if (p_start is null) <> (p_end is null) then
    perform public.rpc_error('VALIDATION', 'Both start and end bounds are required.');
  end if;
  if p_start is not null and (p_end <= p_start or p_end - p_start > interval '90 days') then
    perform public.rpc_error('VALIDATION', 'Date range must be between 1 and 90 days.');
  end if;

  select count(*)
    into v_total
    from public.orders o
    where (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_status is null or o.status = p_status)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (p_start is null or (o.created_at >= p_start and o.created_at < p_end))
      and (v_search is null
           or o.order_no ilike '%' || v_search || '%'
           or o.customer_name ilike '%' || v_search || '%');

  return query
    select
      o.id, o.order_no, o.customer_name, st.name, o.status,
      o.quoted_price_sen, tech.display_name, o.branch_id, b.name,
      o.created_at, o.scheduled_at, o.version, v_total
    from public.orders o
    join public.service_types st on st.id = o.service_type_id
    join public.branches b on b.id = o.branch_id
    left join public.profiles tech on tech.id = o.assigned_technician_id
    where (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_status is null or o.status = p_status)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (p_start is null or (o.created_at >= p_start and o.created_at < p_end))
      and (v_search is null
           or o.order_no ilike '%' || v_search || '%'
           or o.customer_name ilike '%' || v_search || '%')
    order by o.created_at desc, o.id desc
    limit v_limit offset v_offset;
end;
$$;

revoke all on function public.search_orders(
  public.order_status, uuid, text, integer, integer, timestamptz, timestamptz
) from public, anon;
grant execute on function public.search_orders(
  public.order_status, uuid, text, integer, integer, timestamptz, timestamptz
) to authenticated;
