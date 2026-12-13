-- T19: a double click on "Acknowledge" must leave one audit event, not two.
--
-- acknowledge_flag() used to read the flag without a lock. Two simultaneous requests could both see the
-- flag as 'open', both update it, and both insert a 'flag_acknowledged' event. Locking the flag row makes
-- the second request wait, see 'acknowledged', and return the stored row without writing a second event.
--
-- Same signature, security settings and grants as before (create or replace keeps the existing ACL).
-- Covered by tests/integration/review-flags.test.ts ("lets a manager acknowledge each flag once, with one
-- audit event, ..."): three flags, each acknowledged by six simultaneous requests, must write one event each.

create or replace function public.acknowledge_flag(p_flag_id uuid)
returns public.review_flags
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_flag public.review_flags;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');

  select * into v_flag from public.review_flags where id = p_flag_id for update;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Flag not found.');
  end if;
  select * into v_order from public.orders where id = v_flag.order_id;
  if not public.profile_in_branch_scope(v_caller, v_order.branch_id) then
    perform public.rpc_error('NOT_FOUND', 'Flag not found.');
  end if;
  if v_flag.state = 'acknowledged' then
    return v_flag;
  end if;

  update public.review_flags
    set state = 'acknowledged', acknowledged_by = v_caller.id, acknowledged_at = now()
    where id = p_flag_id returning * into v_flag;
  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (v_order.id, 'flag_acknowledged', v_caller.id,
          jsonb_build_object('flag_id', v_flag.id, 'rule_code', v_flag.rule_code));
  return v_flag;
end;
$$;
