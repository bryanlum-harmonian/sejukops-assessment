-- SejukOps synthetic reference seed.
-- Run locally: `supabase db reset` (applies migrations + this seed) then
-- `npm run db:seed` to provision auth users and demo orders.
-- Remote: never reset. Apply the migrations, run this file once in the SQL
-- editor (it upserts reference data and recreates seed_demo_data), then run
-- scripts/seed.mjs. Re-run this file whenever it changes.

insert into public.branches (code, name, active) values
  ('SHA', 'Shah Alam', true),
  ('KUL', 'Kuala Lumpur', true),
  ('PEN', 'Penang', true),
  ('JHB', 'Johor Bahru', true),
  ('IPH', 'Ipoh', true)
on conflict (code) do update set name = excluded.name, active = excluded.active;

insert into public.service_types (name, active) values
  ('Cleaning', true),
  ('Repair', true),
  ('Installation', true),
  ('Gas refill', true),
  ('Inspection', true)
on conflict (name) do update set active = excluded.active;

/**
 * Idempotent demo order fixture. The caller passes real auth profile UUIDs
 * created by the provisioning script. Dates are relative to the seed day
 * (Malaysia), so dashboard/AI questions always have meaningful data.
 *
 * Scenario coverage:
 *  - New / Assigned / In Progress / Job Done / Reviewed / Closed
 *  - active job for Ali today
 *  - one job ready for review (Job Done) with high extras and no photo
 *  - one reviewed job completed last week (still counts)
 *  - three closed jobs for Ali (Cleaning, Repair, Gas refill) completed Tue/Wed/Thu of the
 *    previous Monday-start week, so the brief's "What jobs did Ali complete last week?" always has
 *    an answer whatever day the seed runs
 *  - one zero-activity technician (Yusoff) for leaderboard/AI zero cases
 */
create or replace function public.seed_demo_data(
  p_admin_id uuid,
  p_manager_id uuid,
  p_tech_ali uuid,
  p_tech_john uuid,
  p_tech_bala uuid,
  p_tech_yusoff uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_branch_sha uuid;
  v_branch_kul uuid;
  v_branch_pen uuid;
  v_branch_jhb uuid;
  v_branch_iph uuid;
  v_cleaning uuid;
  v_repair uuid;
  v_install uuid;
  v_gas uuid;
  v_inspection uuid;
  v_today_start timestamptz := date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur';
  -- Monday 00:00 Malaysia time of the previous week (date_trunc('week') starts on Monday).
  v_last_week_start timestamptz :=
    (date_trunc('week', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur')
    - interval '7 day';
  v_order_id uuid;
  v_order_no text;
  v_completion_id uuid;
begin
  select id into v_branch_sha from public.branches where code = 'SHA';
  select id into v_branch_kul from public.branches where code = 'KUL';
  select id into v_branch_pen from public.branches where code = 'PEN';
  select id into v_branch_jhb from public.branches where code = 'JHB';
  select id into v_branch_iph from public.branches where code = 'IPH';
  select id into v_cleaning from public.service_types where name = 'Cleaning';
  select id into v_repair from public.service_types where name = 'Repair';
  select id into v_install from public.service_types where name = 'Installation';
  select id into v_gas from public.service_types where name = 'Gas refill';
  select id into v_inspection from public.service_types where name = 'Inspection';

  -- Clear only prior synthetic demo data (never real records) in dependency order.
  delete from public.review_flags where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.notifications where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.reviews where order_id in (select id from public.orders where customer_name like 'Demo %');
  -- Payments reference both orders and receipt attachments, so delete them
  -- before their parent rows to keep reseeding idempotent after paid jobs.
  delete from public.payments where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.service_completions where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.job_attachments where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.order_events where order_id in (select id from public.orders where customer_name like 'Demo %');
  delete from public.orders where customer_name like 'Demo %';

  -- 1) New, unassigned (Shah Alam).
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Ahmad', '+60120000001', 'No. 12, Jalan Sejuk, Shah Alam',
    'Aircond not cold in living room.', v_cleaning, 12000, 'new', p_admin_id,
    now() - interval '1 day', now() - interval '1 day'
  );

  -- 2) Assigned to Ali, scheduled today.
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id, scheduled_at,
    created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Lim', '+60120000002', 'Seksyen 7, Shah Alam',
    'Annual servicing for two units.', v_cleaning, 18000, 'assigned', p_tech_ali,
    v_today_start + interval '10 hour', p_admin_id,
    now() - interval '2 day', now() - interval '2 day'
  ) returning id into v_order_id;
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order_id, 'order_created', null, 'new', p_admin_id, '{}'::jsonb),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id,
          jsonb_build_object('technician_id', p_tech_ali));

  -- 3) In Progress for Ali — active job in My Jobs.
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id, scheduled_at,
    created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Tan', '+60120000003', 'Bukit Jelutong, Shah Alam',
    'Water leaking from indoor unit.', v_repair, 9000, 'in_progress', p_tech_ali,
    v_today_start + interval '9 hour', p_admin_id,
    now() - interval '1 day', now() - interval '1 day'
  ) returning id into v_order_id;
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_ali);

  -- 4) Job Done — high extras (RM80), no photo, ready for manager review today.
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    v_branch_kul, 'Demo Chong', '+60120000004', 'Bangsar, Kuala Lumpur',
    'Gas top-up and coil cleaning.', v_gas, 20000, 'job_done', p_tech_john,
    p_admin_id, now() - interval '3 day', now() - interval '1 hour'
  ) returning id, order_no into v_order_id, v_order_no;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen,
    remarks, completed_at
  ) values (
    v_order_id, p_tech_john, 'Replaced capacitor and topped up gas.', 8000, 28000,
    'Customer advised to monitor pressure.', v_today_start + interval '8 hour'
  ) returning id into v_completion_id;
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_john);
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_john,
          jsonb_build_object('completion_id', v_completion_id, 'final_amount_sen', 28000));
  insert into public.notifications (order_id, type, recipient_phone, message_text, status, created_at)
  values (
    v_order_id, 'customer_job_done', '+60120000004',
    -- Same wording and time format as complete_order() so the seeded draft matches the brief's template.
    format(
      E'Hi Demo Chong,\nJob %s has been completed by Technician John at %s.\nPlease check and leave feedback.\nThank you!',
      v_order_no,
      to_char((v_today_start + interval '8 hour') at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY, HH12:MI AM')
    ),
    'draft_ready', now()
  );
  insert into public.notifications (order_id, type, recipient_user_id, message_text, status, created_at)
  values (
    v_order_id, 'manager_job_done', p_manager_id,
    -- Same wording as the alert complete_order() writes.
    'Job ' || v_order_no || ' completed by John (Gas refill). Final RM280.00. Ready for review.',
    'unread', now()
  );
  insert into public.review_flags (order_id, rule_code, severity, explanation)
  values (v_order_id, 'NO_PHOTO', 'warning', 'No image evidence attached; video/PDF do not count as photos.'),
         (v_order_id, 'PRICE_VARIANCE', 'warning', 'Final amount exceeds quote by more than 30% and extras are at least RM50.');

  -- 5) Reviewed, completed last week (counts in last-week metrics).
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    v_branch_pen, 'Demo Rahim', '+60120000005', 'George Town, Penang',
    'New installation for bedroom unit.', v_install, 150000, 'reviewed', p_tech_bala,
    p_admin_id, now() - interval '10 day', now() - interval '6 day'
  ) returning id into v_order_id;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen,
    remarks, completed_at
  ) values (
    v_order_id, p_tech_bala, 'Installed 1.5HP unit with trunking.', 0, 150000,
    null, v_today_start - interval '6 day' + interval '15 hour'
  ) returning id into v_completion_id;
  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at)
  values (v_order_id, p_manager_id, 'Evidence checked. Installation tidy.', v_today_start - interval '5 day');
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_bala),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_bala),
         (v_order_id, 'reviewed', 'job_done', 'reviewed', p_manager_id);

  -- 6) Closed, completed last week (still counts toward completed amount).
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    -- John works in Kuala Lumpur, so his job is a Kuala Lumpur order.
    v_branch_kul, 'Demo Siti', '+60120000006', 'Taman Melawati, Kuala Lumpur',
    'Routine inspection.', v_inspection, 8000, 'closed', p_tech_john,
    p_admin_id, now() - interval '12 day', now() - interval '7 day'
  ) returning id into v_order_id;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen, remarks, completed_at
  ) values (
    v_order_id, p_tech_john, 'Inspected and cleaned filters.', 0, 8000, null,
    v_today_start - interval '7 day' + interval '11 hour'
  ) returning id into v_completion_id;
  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at, closed_by, closed_at)
  values (v_order_id, p_manager_id, 'Closed after review.', v_today_start - interval '6 day',
          p_manager_id, v_today_start - interval '6 day' + interval '2 hour');
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_john),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_john),
         (v_order_id, 'reviewed', 'job_done', 'reviewed', p_manager_id),
         (v_order_id, 'closed', 'reviewed', 'closed', p_manager_id);

  -- 7) Job Done for Bala yesterday (ready for review, no high variance).
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    -- Bala works in Penang, so his job is a Penang order.
    v_branch_pen, 'Demo Kumar', '+60120000007', 'Jalan Burma, George Town, Penang',
    'Chemical wash.', v_cleaning, 10000, 'job_done', p_tech_bala,
    p_admin_id, now() - interval '2 day', now() - interval '1 day'
  ) returning id, order_no into v_order_id, v_order_no;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen, completed_at
  ) values (
    v_order_id, p_tech_bala, 'Chemical wash completed.', 500, 10500,
    v_today_start - interval '1 day' + interval '16 hour'
  ) returning id into v_completion_id;
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_bala),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_bala);
  insert into public.notifications (order_id, type, recipient_user_id, message_text, status)
  values (v_order_id, 'manager_job_done', p_manager_id,
          'Job ' || v_order_no || ' completed by Bala (Cleaning). Final RM105.00. Ready for review.',
          'unread');

  -- 8) Rescheduled assigned job (John) — event count visible in KPI.
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id, scheduled_at,
    created_by, created_at, updated_at
  ) values (
    v_branch_kul, 'Demo Faridah', '+60120000008', 'Cheras, Kuala Lumpur',
    'Repair noisy outdoor fan.', v_repair, 11000, 'assigned', p_tech_john,
    v_today_start + interval '1 day' + interval '14 hour', p_admin_id,
    now() - interval '1 day', now() - interval '2 hour'
  ) returning id into v_order_id;
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id)
  values (v_order_id, 'order_created', null, 'new', p_admin_id),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id);
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order_id, 'rescheduled', 'assigned', 'assigned', p_admin_id,
          jsonb_build_object('reason', 'Customer requested afternoon slot.',
                             'scheduled_at', (v_today_start + interval '1 day' + interval '14 hour'),
                             'technician_id', p_tech_john));

  -- 9) Ali's three closed jobs last week: Cleaning (Tue 10:00), Repair (Wed 14:00) and Gas refill
  -- (Thu 11:00) Malaysia time of the previous Monday-start week. They are anchored to that week
  -- rather than to "today", so the brief's "What jobs did Ali complete last week?" has these three
  -- answers whatever day the seed runs. Quote equals final amount, so the price alert does not
  -- apply; like every seeded job they have no photo, so they get the no-photo alert (see below).
  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Aisyah', '+60120000009', 'Seksyen 13, Shah Alam',
    'Annual servicing for one unit.', v_cleaning, 10000, 'closed', p_tech_ali,
    p_admin_id, v_last_week_start - interval '2 day', v_last_week_start + interval '4 day'
  ) returning id into v_order_id;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen, remarks, completed_at
  ) values (
    v_order_id, p_tech_ali, 'Cleaned indoor and outdoor units.', 0, 10000, null,
    v_last_week_start + interval '1 day' + interval '10 hour'
  );
  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at, closed_by, closed_at)
  values (v_order_id, p_manager_id, 'Closed after review.', v_last_week_start + interval '4 day',
          p_manager_id, v_last_week_start + interval '4 day' + interval '1 hour');
  -- Event times follow the order, completion and review times above, so the timeline reads in order.
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, created_at)
  values (v_order_id, 'order_created', null, 'new', p_admin_id, v_last_week_start - interval '2 day'),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id,
          v_last_week_start - interval '2 day' + interval '1 hour'),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_ali,
          v_last_week_start + interval '1 day' + interval '8 hour'),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_ali,
          v_last_week_start + interval '1 day' + interval '10 hour'),
         (v_order_id, 'reviewed', 'job_done', 'reviewed', p_manager_id,
          v_last_week_start + interval '4 day'),
         (v_order_id, 'closed', 'reviewed', 'closed', p_manager_id,
          v_last_week_start + interval '4 day' + interval '1 hour');

  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Wong', '+60120000010', 'Bukit Jelutong, Shah Alam',
    'Compressor not starting.', v_repair, 15000, 'closed', p_tech_ali,
    p_admin_id, v_last_week_start - interval '1 day', v_last_week_start + interval '4 day'
  ) returning id into v_order_id;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen, remarks, completed_at
  ) values (
    v_order_id, p_tech_ali, 'Replaced the start capacitor.', 0, 15000, null,
    v_last_week_start + interval '2 day' + interval '14 hour'
  );
  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at, closed_by, closed_at)
  values (v_order_id, p_manager_id, 'Closed after review.', v_last_week_start + interval '4 day',
          p_manager_id, v_last_week_start + interval '4 day' + interval '1 hour');
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, created_at)
  values (v_order_id, 'order_created', null, 'new', p_admin_id, v_last_week_start - interval '1 day'),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id,
          v_last_week_start - interval '1 day' + interval '1 hour'),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_ali,
          v_last_week_start + interval '2 day' + interval '12 hour'),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_ali,
          v_last_week_start + interval '2 day' + interval '14 hour'),
         (v_order_id, 'reviewed', 'job_done', 'reviewed', p_manager_id,
          v_last_week_start + interval '4 day'),
         (v_order_id, 'closed', 'reviewed', 'closed', p_manager_id,
          v_last_week_start + interval '4 day' + interval '1 hour');

  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address, problem_description,
    service_type_id, quoted_price_sen, status, assigned_technician_id,
    created_by, created_at, updated_at
  ) values (
    v_branch_sha, 'Demo Ravi', '+60120000015', 'Kota Kemuning, Shah Alam',
    'Gas top-up for bedroom unit.', v_gas, 20000, 'closed', p_tech_ali,
    p_admin_id, v_last_week_start, v_last_week_start + interval '4 day'
  ) returning id into v_order_id;
  insert into public.service_completions (
    order_id, technician_id, work_done, extra_charges_sen, final_amount_sen, remarks, completed_at
  ) values (
    v_order_id, p_tech_ali, 'Topped up R32 gas and checked for leaks.', 0, 20000, null,
    v_last_week_start + interval '3 day' + interval '11 hour'
  );
  insert into public.reviews (order_id, reviewed_by, review_notes, reviewed_at, closed_by, closed_at)
  values (v_order_id, p_manager_id, 'Closed after review.', v_last_week_start + interval '4 day',
          p_manager_id, v_last_week_start + interval '4 day' + interval '1 hour');
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, created_at)
  values (v_order_id, 'order_created', null, 'new', p_admin_id, v_last_week_start),
         (v_order_id, 'assigned', 'new', 'assigned', p_admin_id,
          v_last_week_start + interval '1 hour'),
         (v_order_id, 'started', 'assigned', 'in_progress', p_tech_ali,
          v_last_week_start + interval '3 day' + interval '9 hour'),
         (v_order_id, 'job_done', 'in_progress', 'job_done', p_tech_ali,
          v_last_week_start + interval '3 day' + interval '11 hour'),
         (v_order_id, 'reviewed', 'job_done', 'reviewed', p_manager_id,
          v_last_week_start + interval '4 day'),
         (v_order_id, 'closed', 'reviewed', 'closed', p_manager_id,
          v_last_week_start + interval '4 day' + interval '1 hour');

  -- No seeded job has a photo, so each one carries the "Job done but no photos uploaded" alert that
  -- complete_order() raises. The manager acknowledged it on the jobs that were reviewed.
  insert into public.review_flags (
    order_id, rule_code, severity, explanation, state, created_at, acknowledged_by, acknowledged_at
  )
  select o.id, 'NO_PHOTO', 'warning', 'No image evidence attached; video/PDF do not count as photos.',
         case when r.order_id is null then 'open' else 'acknowledged' end,
         sc.completed_at,
         r.reviewed_by,
         r.reviewed_at - interval '1 minute'
  from public.orders o
  join public.service_completions sc on sc.order_id = o.id
  left join public.reviews r on r.order_id = o.id
  where o.customer_name like 'Demo %'
    and not exists (
      select 1 from public.job_attachments a
      where a.order_id = o.id and a.purpose = 'evidence' and a.mime_type like 'image/%'
    )
    and not exists (
      select 1 from public.review_flags f where f.order_id = o.id and f.rule_code = 'NO_PHOTO'
    );

  -- Seed assignments are created directly for fixture simplicity. Record the
  -- assigned technician on those historical events for event-time metrics.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object('technician_id', o.assigned_technician_id)
  from public.orders o
  where e.order_id = o.id
    and e.event_type in ('assigned', 'reassigned')
    and o.customer_name like 'Demo %'
    and o.assigned_technician_id is not null
    and not (e.metadata ? 'technician_id');

  -- Mark all demo customer phone numbers as synthetic; never dial.
  comment on table public.orders is 'Synthetic demo data uses Demo prefix and +601200000xx numbers. Never send real messages.';
end;
$$;

-- The seed function is recreated on each seed run; ensure app roles cannot call it.
revoke all on function public.seed_demo_data(uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;

comment on column public.orders.quoted_price_sen is 'Quoted price in sen (MYR x 100). Final amount is calculated server-side.';