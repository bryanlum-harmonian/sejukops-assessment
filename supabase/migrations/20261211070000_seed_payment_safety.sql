-- Forward-only payment-safe synthetic reseeding.
--
-- 20261211060000_scope_hardening.sql is already applied with its original
-- content and must remain byte-for-byte stable in migration history. Hosted also
-- had its helper repaired directly from seed.sql before this migration existed.
-- This DO block makes that repair reproducible for any environment that
-- applied the earlier scope migration but still has the older seed helper.
-- Fresh environments apply seed.sql after migrations and already have the
-- current helper, so the block is a no-op for them.

do $$
declare
  v_signature constant text := 'public.seed_demo_data(uuid,uuid,uuid,uuid,uuid,uuid)';
  v_def text;
  v_from text := '  delete from public.service_completions where order_id in (select id from public.orders where customer_name like ''Demo %'');';
  v_to text := '  delete from public.payments where order_id in (select id from public.orders where customer_name like ''Demo %'');' || E'\n' || v_from;
begin
  if to_regprocedure(v_signature) is null then
    return;
  end if;
  v_def := pg_get_functiondef(to_regprocedure(v_signature));
  if position('delete from public.payments' in v_def) = 0 then
    if position(v_from in v_def) = 0 then
      raise exception 'seed_demo_data cleanup pattern not found';
    end if;
    execute replace(v_def, v_from, v_to);
  end if;
end;
$$;