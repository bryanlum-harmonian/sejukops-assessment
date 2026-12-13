-- Forward-only scope hardening found during final independent review.
--
-- Hosted already received 20261211050000_payments_insights.sql, so these
-- corrections must be a new migration rather than rewriting applied history.

-- ---------- Technicians are always limited to assigned jobs ----------
-- The original helper gave every role the all_branches shortcut. Even though
-- the current seed never provisions an all-branches technician, the database
-- invariant must not depend on that seed assumption.
create or replace function public.order_in_scope(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.orders o
    join public.profiles p on p.id = auth.uid() and p.active = true
    where o.id = p_order_id
      and (
        (p.role in ('admin', 'manager') and (p.all_branches = true or o.branch_id = p.branch_id))
        or (p.role = 'technician' and o.assigned_technician_id = p.id)
      )
  );
$$;

-- Branch selectors/reference reads must follow the same role invariant.
create or replace function public.order_branch_in_scope(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active = true
      and (
        (p.role in ('admin', 'manager') and (p.all_branches = true or p.branch_id = p_branch_id))
        or (p.role = 'technician' and p.branch_id = p_branch_id)
      )
  );
$$;

-- ---------- Reliable branch labels for scoped callers ----------
-- Returns only branches visible to the caller. Managers may use this for
-- dashboard/review labels even when a branch has no active technicians.
create or replace function public.list_scoped_branches()
returns table (id uuid, code text, name text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_caller public.profiles;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Branch directory is restricted.');
  end if;
  return query
    select b.id, b.code, b.name
    from public.branches b
    where b.active = true
      and (v_caller.all_branches or b.id = v_caller.branch_id)
    order by b.name, b.id;
end;
$$;

-- Keep the eighth migration's sequence inaccessible to API roles. Event
-- insertion and defaults run in security-definer functions only.
revoke all on sequence public.order_event_seq from public, anon, authenticated;

revoke all on function public.order_in_scope(uuid) from public, anon;
revoke all on function public.order_branch_in_scope(uuid) from public, anon;
revoke all on function public.list_scoped_branches() from public, anon;
grant execute on function public.order_in_scope(uuid) to authenticated;
grant execute on function public.order_branch_in_scope(uuid) to authenticated;
grant execute on function public.list_scoped_branches() to authenticated;