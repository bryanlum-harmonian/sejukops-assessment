-- Create (optionally assign) and assign/reassign RPCs.

create or replace function public.create_order(
  p_customer_name text,
  p_customer_phone text,
  p_service_address text,
  p_problem_description text,
  p_service_type_id uuid,
  p_quoted_price_sen bigint,
  p_assigned_technician_id uuid default null,
  p_admin_notes text default null,
  p_branch_id uuid default null,
  p_scheduled_at timestamptz default null
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_branch_id uuid;
  v_order public.orders;
  v_tech public.profiles;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');

  if char_length(btrim(p_customer_name)) not between 1 and 120 then
    perform public.rpc_error('VALIDATION', 'Customer name is required (max 120).');
  end if;
  if char_length(btrim(p_service_address)) not between 1 and 500 then
    perform public.rpc_error('VALIDATION', 'Service address is required (max 500).');
  end if;
  if char_length(btrim(p_problem_description)) not between 1 and 2000 then
    perform public.rpc_error('VALIDATION', 'Problem description is required (max 2000).');
  end if;
  if p_quoted_price_sen is null or p_quoted_price_sen < 0 then
    perform public.rpc_error('VALIDATION', 'Quoted price must be a non-negative amount.');
  end if;
  if p_admin_notes is not null and char_length(p_admin_notes) > 2000 then
    perform public.rpc_error('VALIDATION', 'Admin notes are too long.');
  end if;
  if not exists (select 1 from public.service_types st where st.id = p_service_type_id and st.active = true) then
    perform public.rpc_error('VALIDATION', 'Select an active service type.');
  end if;

  v_branch_id := coalesce(p_branch_id, v_caller.branch_id);
  if v_branch_id is null then
    perform public.rpc_error('VALIDATION', 'Choose a branch for this order.');
  end if;
  if not public.profile_in_branch_scope(v_caller, v_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'You cannot create orders for that branch.');
  end if;

  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address,
    problem_description, service_type_id, quoted_price_sen,
    admin_notes, scheduled_at, created_by, status
  ) values (
    v_branch_id, btrim(p_customer_name), btrim(p_customer_phone), btrim(p_service_address),
    btrim(p_problem_description), p_service_type_id, p_quoted_price_sen,
    nullif(btrim(coalesce(p_admin_notes, '')), ''), p_scheduled_at, v_caller.id, 'new'
  ) returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, 'order_created', null, 'new', v_caller.id,
          jsonb_build_object('order_no', v_order.order_no));

  if p_assigned_technician_id is not null then
    select * into v_tech from public.profiles
      where id = p_assigned_technician_id and role = 'technician' and active = true;
    if not found then
      perform public.rpc_error('VALIDATION', 'Assigned technician must be an active technician.');
    end if;
    if v_tech.all_branches or v_tech.branch_id is distinct from v_branch_id then
      perform public.rpc_error('VALIDATION', 'Assigned technician must belong to the order branch.');
    end if;

    update public.orders
      set assigned_technician_id = v_tech.id, status = 'assigned', version = version + 1
      where id = v_order.id
      returning * into v_order;

    insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
    values (v_order.id, 'assigned', 'new', 'assigned', v_caller.id,
            jsonb_build_object('technician_id', v_tech.id));

    insert into public.notifications (order_id, type, recipient_user_id, message_text, status)
    values (
      v_order.id, 'technician_assigned', v_tech.id,
      'New job ' || v_order.order_no || ' assigned to you.', 'unread'
    );
  end if;

  return v_order;
end;
$$;

create or replace function public.assign_order(
  p_order_id uuid,
  p_technician_id uuid,
  p_expected_version integer
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_tech public.profiles;
  v_from public.order_status;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.status not in ('new', 'assigned') then
    perform public.rpc_error('CONFLICT', 'Technician can only be assigned or changed before work starts.');
  end if;

  select * into v_tech from public.profiles
    where id = p_technician_id and role = 'technician' and active = true;
  if not found then
    perform public.rpc_error('VALIDATION', 'Assigned technician must be an active technician.');
  end if;
  if v_tech.all_branches or v_tech.branch_id is distinct from v_order.branch_id then
    perform public.rpc_error('VALIDATION', 'Assigned technician must belong to the order branch.');
  end if;

  v_from := v_order.status;
  update public.orders
    set assigned_technician_id = v_tech.id, status = 'assigned', version = version + 1
    where id = v_order.id
    returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, case when v_from = 'new' then 'assigned' else 'reassigned' end,
          v_from, 'assigned', v_caller.id,
          jsonb_build_object('technician_id', v_tech.id));

  insert into public.notifications (order_id, type, recipient_user_id, message_text, status)
  values (
    v_order.id, 'technician_assigned', v_tech.id,
    'Job ' || v_order.order_no || ' is assigned to you.', 'unread'
  );

  return v_order;
end;
$$;

revoke all on function public.create_order(text, text, text, text, uuid, bigint, uuid, text, uuid, timestamptz) from public, anon;
revoke all on function public.assign_order(uuid, uuid, integer) from public, anon;
grant execute on function public.create_order(text, text, text, text, uuid, bigint, uuid, text, uuid, timestamptz) to authenticated;
grant execute on function public.assign_order(uuid, uuid, integer) to authenticated;