-- Shared helpers for transaction RPCs.

create or replace function public.rpc_error(p_code text, p_message text)
returns void
language plpgsql
as $$ begin raise exception '%', p_message using errcode = 'P0001', detail = p_code; end;
$$;

/** Resolve authenticated active caller; returns profile or raises UNAUTHENTICATED/FORBIDDEN. */
create or replace function public.require_caller()
returns public.profiles
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_profile public.profiles;
begin
  if auth.uid() is null then
    perform public.rpc_error('UNAUTHENTICATED', 'Sign in required.');
  end if;
  select * into v_profile from public.profiles where id = auth.uid() and active = true;
  if not found then
    perform public.rpc_error('FORBIDDEN', 'Your account is not active.');
  end if;
  return v_profile;
end;
$$;

create or replace function public.require_role(p_profile public.profiles, p_role public.user_role)
returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if p_profile.role <> p_role then
    perform public.rpc_error('FORBIDDEN', 'This action requires the ' || p_role::text || ' role.');
  end if;
end;
$$;

create or replace function public.profile_in_branch_scope(p_profile public.profiles, p_branch_id uuid)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$ select p_profile.all_branches or p_profile.branch_id = p_branch_id $$;

create or replace function public.assert_order_visible(p_profile public.profiles, p_order_id uuid)
returns public.orders
language plpgsql
set search_path = public, pg_temp
as $$
declare v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  if p_profile.role = 'technician' then
    if v_order.assigned_technician_id is distinct from p_profile.id then
      perform public.rpc_error('NOT_FOUND', 'Order not found.');
    end if;
  elsif not public.profile_in_branch_scope(p_profile, v_order.branch_id) then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  return v_order;
end;
$$;

/** Lock the order row and verify optimistic version. */
create or replace function public.lock_order(p_order_id uuid, p_expected_version integer)
returns public.orders
language plpgsql
set search_path = public, pg_temp
as $$
declare v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  if v_order.version <> p_expected_version then
    perform public.rpc_error('CONFLICT', 'This order changed in another session. Refresh and try again.');
  end if;
  return v_order;
end;
$$;

revoke all on function public.rpc_error(text, text) from public, anon;
revoke all on function public.require_caller() from public, anon;
revoke all on function public.require_role(public.profiles, public.user_role) from public, anon;
revoke all on function public.assert_order_visible(public.profiles, uuid) from public, anon;
revoke all on function public.lock_order(uuid, integer) from public, anon;
grant execute on function public.rpc_error(text, text) to authenticated;
grant execute on function public.require_caller() to authenticated;
grant execute on function public.require_role(public.profiles, public.user_role) to authenticated;
grant execute on function public.assert_order_visible(public.profiles, uuid) to authenticated;
grant execute on function public.lock_order(uuid, integer) to authenticated;