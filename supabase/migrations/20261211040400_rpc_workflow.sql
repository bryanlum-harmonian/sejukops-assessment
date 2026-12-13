-- Start, complete, review, close, reschedule, attachment registration.

create or replace function public.start_order(p_order_id uuid, p_expected_version integer)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.assigned_technician_id is distinct from v_caller.id then
    perform public.rpc_error('FORBIDDEN', 'Only the assigned technician can start this job.');
  end if;
  if v_order.status <> 'assigned' then
    perform public.rpc_error('CONFLICT', 'Only an Assigned job can be started.');
  end if;

  update public.orders set status = 'in_progress', version = version + 1
    where id = v_order.id returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order.id, 'started', 'assigned', 'in_progress', v_caller.id);

  return v_order;
end;
$$;

/**
 * Complete a job atomically:
 *  - validates ownership/status/version
 *  - computes final amount from stored quote + validated extra (never client total)
 *  - inserts immutable completion
 *  - transitions to job_done
 *  - writes event + exactly one customer draft and one manager alert
 *  - generates deterministic supervisor flags (idempotent)
 * Repeated completion fails with CONFLICT; unique constraints prevent duplicates.
 */
create or replace function public.complete_order(
  p_order_id uuid,
  p_expected_version integer,
  p_work_done text,
  p_extra_charges_sen bigint,
  p_remarks text default null
)
returns public.service_completions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_completion public.service_completions;
  v_final bigint;
  v_manager record;
  v_tech_name text;
  v_service_name text;
  v_message text;
  v_attachment_count integer;
  v_has_image boolean;
  v_quote bigint;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.assigned_technician_id is distinct from v_caller.id then
    perform public.rpc_error('FORBIDDEN', 'Only the assigned technician can complete this job.');
  end if;
  if v_order.status <> 'in_progress' then
    perform public.rpc_error('CONFLICT', 'Job must be In Progress before it can be marked Job Done.');
  end if;
  if char_length(btrim(p_work_done)) not between 1 and 4000 then
    perform public.rpc_error('VALIDATION', 'Work done is required (max 4000).');
  end if;
  if p_extra_charges_sen is null or p_extra_charges_sen < 0 then
    perform public.rpc_error('VALIDATION', 'Extra charges must be a non-negative amount.');
  end if;
  if p_remarks is not null and char_length(p_remarks) > 2000 then
    perform public.rpc_error('VALIDATION', 'Remarks are too long.');
  end if;
  select count(*) into v_attachment_count
    from public.job_attachments where order_id = v_order.id and purpose = 'evidence';
  if v_attachment_count > 6 then
    perform public.rpc_error('VALIDATION', 'A job can have at most 6 evidence files.');
  end if;

  v_quote := v_order.quoted_price_sen;
  v_final := v_quote + p_extra_charges_sen;
  if v_final < v_quote then
    perform public.rpc_error('VALIDATION', 'Final amount is invalid.');
  end if;

  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen,
    final_amount_sen, remarks, completed_at
  ) values (
    v_order.id, v_caller.id, btrim(p_work_done), p_extra_charges_sen,
    v_final, nullif(btrim(coalesce(p_remarks, '')), ''), now()
  ) returning * into v_completion;

  update public.orders set status = 'job_done', version = version + 1
    where id = v_order.id returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, 'job_done', 'in_progress', 'job_done', v_caller.id,
          jsonb_build_object('completion_id', v_completion.id, 'final_amount_sen', v_final));

  select display_name into v_tech_name from public.profiles where id = v_caller.id;
  select name into v_service_name from public.service_types where id = v_order.service_type_id;

  -- Customer draft: renders actual persisted values in Malaysia time.
  v_message := format(
    E'Hi %s,\nJob %s has been completed by Technician %s at %s.\nPlease check and leave feedback.\nThank you!',
    v_order.customer_name,
    v_order.order_no,
    v_tech_name,
    to_char(v_completion.completed_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY, HH12:MI AM')
  );

  insert into public.notifications (order_id, type, recipient_phone, message_text, status)
  values (v_order.id, 'customer_job_done', v_order.customer_phone, v_message, 'draft_ready')
  on conflict (order_id, type, (coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    where type in ('customer_job_done', 'manager_job_done') do nothing;

  -- Manager/accounts in-app alerts (one per scoped manager).
  for v_manager in
    select p.id from public.profiles p
    where p.role = 'manager' and p.active = true
      and (p.all_branches or p.branch_id = v_order.branch_id)
  loop
    insert into public.notifications (order_id, type, recipient_user_id, message_text, status)
    values (
      v_order.id, 'manager_job_done', v_manager.id,
      'Job ' || v_order.order_no || ' completed by ' || v_tech_name ||
      ' (' || v_service_name || '). Final RM' || to_char(v_final / 100.0, 'FM999999990.00') ||
      '. Ready for review.',
      'unread'
    )
    on conflict (order_id, type, (coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    where type in ('customer_job_done', 'manager_job_done') do nothing;
  end loop;

  -- Deterministic supervisor flags (P1). Never blocks or accuses.
  select exists (
    select 1 from public.job_attachments
    where order_id = v_order.id and purpose = 'evidence' and mime_type like 'image/%'
  ) into v_has_image;

  if not v_has_image then
    insert into public.review_flags (order_id, rule_code, severity, explanation)
    values (v_order.id, 'NO_PHOTO', 'warning', 'No image evidence attached; video/PDF do not count as photos.')
    on conflict (order_id, rule_code) do nothing;
  end if;

  if v_quote = 0 then
    if p_extra_charges_sen >= 5000 then
      insert into public.review_flags (order_id, rule_code, severity, explanation)
      values (v_order.id, 'PRICE_VARIANCE', 'warning',
              'Quoted amount was RM0 and extra charges are at least RM50.')
      on conflict (order_id, rule_code) do nothing;
    end if;
  elsif v_final > v_quote * 1.3 and p_extra_charges_sen >= 5000 then
    insert into public.review_flags (order_id, rule_code, severity, explanation)
    values (v_order.id, 'PRICE_VARIANCE', 'warning',
            'Final amount exceeds quote by more than 30% and extras are at least RM50.')
    on conflict (order_id, rule_code) do nothing;
  end if;

  return v_completion;
end;
$$;

create or replace function public.review_order(
  p_order_id uuid,
  p_expected_version integer,
  p_review_notes text default null
)
returns public.reviews
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_review public.reviews;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.status <> 'job_done' then
    perform public.rpc_error('CONFLICT', 'Only a Job Done order can be reviewed.');
  end if;
  if p_review_notes is not null and char_length(p_review_notes) > 2000 then
    perform public.rpc_error('VALIDATION', 'Review notes are too long.');
  end if;

  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at)
  values (v_order.id, v_caller.id, nullif(btrim(coalesce(p_review_notes, '')), ''), now())
  returning * into v_review;

  update public.orders set status = 'reviewed', version = version + 1 where id = v_order.id;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order.id, 'reviewed', 'job_done', 'reviewed', v_caller.id);

  update public.notifications
    set status = 'read', read_at = coalesce(read_at, now())
    where order_id = v_order.id and type = 'manager_job_done' and recipient_user_id = v_caller.id;

  return v_review;
end;
$$;

create or replace function public.close_order(p_order_id uuid, p_expected_version integer)
returns public.reviews
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_review public.reviews;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.status <> 'reviewed' then
    perform public.rpc_error('CONFLICT', 'Only a Reviewed order can be closed.');
  end if;

  update public.reviews
    set closed_by = v_caller.id, closed_at = now()
    where order_id = v_order.id and closed_at is null
    returning * into v_review;
  if not found then
    perform public.rpc_error('CONFLICT', 'Review record is missing or already closed.');
  end if;

  update public.orders set status = 'closed', version = version + 1 where id = v_order.id;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order.id, 'closed', 'reviewed', 'closed', v_caller.id);

  return v_review;
end;
$$;

create or replace function public.reschedule_order(
  p_order_id uuid,
  p_expected_version integer,
  p_scheduled_at timestamptz,
  p_reason text
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.status not in ('new', 'assigned', 'in_progress') then
    perform public.rpc_error('CONFLICT', 'Only New, Assigned or In Progress jobs can be rescheduled.');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    perform public.rpc_error('VALIDATION', 'A reschedule reason (max 500) is required.');
  end if;
  if p_scheduled_at is null then
    perform public.rpc_error('VALIDATION', 'A new scheduled date is required.');
  end if;

  update public.orders
    set scheduled_at = p_scheduled_at, version = version + 1
    where id = v_order.id returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, 'rescheduled', v_order.status, v_order.status, v_caller.id,
          jsonb_build_object('scheduled_at', p_scheduled_at, 'reason', btrim(p_reason)));

  return v_order;
end;
$$;

create or replace function public.register_attachment(
  p_order_id uuid,
  p_object_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_purpose public.attachment_purpose default 'evidence'
)
returns public.job_attachments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_attachment public.job_attachments;
  v_count integer;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');
  v_order := public.assert_order_visible(v_caller, p_order_id);

  if v_order.assigned_technician_id is distinct from v_caller.id then
    perform public.rpc_error('FORBIDDEN', 'Only the assigned technician can attach evidence.');
  end if;
  if v_order.status <> 'in_progress' then
    perform public.rpc_error('CONFLICT', 'Evidence can only be attached while the job is In Progress.');
  end if;
  if p_mime_type not in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf') then
    perform public.rpc_error('VALIDATION', 'Unsupported file type.');
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 20971520 then
    perform public.rpc_error('VALIDATION', 'File exceeds the allowed size.');
  end if;
  if p_object_path not like ('orders/' || p_order_id::text || '/%') then
    perform public.rpc_error('VALIDATION', 'Invalid object path for this order.');
  end if;
  if p_object_path like '%..%' then
    perform public.rpc_error('VALIDATION', 'Invalid object path.');
  end if;

  if p_purpose = 'evidence' then
    select count(*) into v_count from public.job_attachments
      where order_id = v_order.id and purpose = 'evidence';
    if v_count >= 6 then
      perform public.rpc_error('CONFLICT', 'A job can have at most 6 evidence files.');
    end if;
  else
    select count(*) into v_count from public.job_attachments
      where order_id = v_order.id and purpose = 'receipt';
    if v_count >= 1 then
      perform public.rpc_error('CONFLICT', 'Only one receipt attachment is allowed.');
    end if;
  end if;

  insert into public.job_attachments (
    order_id, object_path, file_name, mime_type, size_bytes, purpose, uploaded_by
  ) values (
    v_order.id, p_object_path, p_file_name, p_mime_type, p_size_bytes, p_purpose, v_caller.id
  ) returning * into v_attachment;

  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (v_order.id, 'attachment_added', v_caller.id,
          jsonb_build_object('attachment_id', v_attachment.id, 'purpose', p_purpose));

  return v_attachment;
end;
$$;

create or replace function public.remove_attachment(p_attachment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_attachment public.job_attachments;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');

  select * into v_attachment from public.job_attachments where id = p_attachment_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Attachment not found.');
  end if;

  select * into v_order from public.orders where id = v_attachment.order_id;
  if v_order.assigned_technician_id is distinct from v_caller.id or v_order.status <> 'in_progress' then
    perform public.rpc_error('FORBIDDEN', 'Attachment cannot be removed at this stage.');
  end if;

  delete from public.job_attachments where id = p_attachment_id;
  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (v_order.id, 'attachment_removed', v_caller.id,
          jsonb_build_object('attachment_id', p_attachment_id));
  return true;
end;
$$;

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
  select * into v_flag from public.review_flags where id = p_flag_id;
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

revoke all on function public.start_order(uuid, integer) from public, anon;
revoke all on function public.complete_order(uuid, integer, text, bigint, text) from public, anon;
revoke all on function public.review_order(uuid, integer, text) from public, anon;
revoke all on function public.close_order(uuid, integer) from public, anon;
revoke all on function public.reschedule_order(uuid, integer, timestamptz, text) from public, anon;
revoke all on function public.register_attachment(uuid, text, text, text, bigint, public.attachment_purpose) from public, anon;
revoke all on function public.remove_attachment(uuid) from public, anon;
revoke all on function public.acknowledge_flag(uuid) from public, anon;

grant execute on function public.start_order(uuid, integer) to authenticated;
grant execute on function public.complete_order(uuid, integer, text, bigint, text) to authenticated;
grant execute on function public.review_order(uuid, integer, text) to authenticated;
grant execute on function public.close_order(uuid, integer) to authenticated;
grant execute on function public.reschedule_order(uuid, integer, timestamptz, text) to authenticated;
grant execute on function public.register_attachment(uuid, text, text, text, bigint, public.attachment_purpose) to authenticated;
grant execute on function public.remove_attachment(uuid) to authenticated;
grant execute on function public.acknowledge_flag(uuid) to authenticated;