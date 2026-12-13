-- Least-privilege hardening.
--
-- Supabase's default privileges grant authenticated/service_role DML on tables
-- created in public. RLS remains the row boundary, but workflow mutations must
-- go through the validated transaction RPCs only. This migration revokes all
-- direct table DML from anon/authenticated and re-grants only the narrow reads
-- (plus the one safe profile column update) the app actually needs.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

grant usage on schema public to authenticated;

-- Reference + scoped read models. RLS still decides which rows are visible.
grant select on public.branches to authenticated;
grant select on public.service_types to authenticated;
grant select on public.profiles to authenticated;
grant select on public.orders to authenticated;
grant select on public.service_completions to authenticated;
grant select on public.job_attachments to authenticated;
grant select on public.reviews to authenticated;
grant select on public.order_events to authenticated;
grant select on public.notifications to authenticated;
grant select on public.payments to authenticated;
grant select on public.review_flags to authenticated;

-- Only display_name is self-editable (escalation trigger also guards columns).
grant update (display_name) on public.profiles to authenticated;

-- Sequence is used only by the create_order RPC (SECURITY DEFINER).
revoke all on sequence public.order_no_seq from anon, authenticated;

-- Explicitly re-grant execute on allowlisted functions to authenticated.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'rpc_error', 'require_caller', 'require_role', 'assert_order_visible',
        'lock_order', 'create_order', 'assign_order', 'start_order',
        'complete_order', 'review_order', 'close_order', 'reschedule_order',
        'register_attachment', 'remove_attachment', 'acknowledge_flag',
        'list_technicians', 'search_orders', 'metric_completed_jobs',
        'metric_completed_amount_sen', 'metric_technician_leaderboard',
        'ai_resolve_technician', 'ai_completed_jobs', 'ai_top_technicians',
        'mark_notification_read', 'current_profile', 'auth_role',
        'auth_branch_id', 'auth_all_branches', 'order_in_scope',
        'order_branch_in_scope'
      )
  loop
    execute format('grant execute on function %s to authenticated', r.signature);
  end loop;
end;
$$;

-- The seed helper is created by seed.sql after migrations; its privileges are
-- locked down there (revoke from public/anon/authenticated).