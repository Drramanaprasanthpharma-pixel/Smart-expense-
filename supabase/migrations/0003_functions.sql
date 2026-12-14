-- Create a business and make the caller its first partner.
create function create_business(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare b uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into businesses(name, created_by) values (p_name, auth.uid()) returning id into b;
  insert into business_members(business_id, user_id, role) values (b, auth.uid(), 'owner');
  return b;
end $$;

-- Record an explicit ownership change. Percentages must total 100. Closes the open periods.
create function record_ownership(p_business uuid, p_effective date, p_splits jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  if not is_member(p_business) then raise exception 'not a member'; end if;
  if (select coalesce(sum((x->>'percent')::numeric),0) from jsonb_array_elements(p_splits) x) <> 100 then
    raise exception 'Ownership must total 100%%';
  end if;
  update ownership_periods set effective_to = p_effective where business_id = p_business and effective_to is null and effective_from < p_effective;
  for s in select value from jsonb_array_elements(p_splits) loop
    insert into ownership_periods(business_id, member_id, percent, effective_from, created_by)
    values (p_business, (s->>'member_id')::uuid, (s->>'percent')::numeric, p_effective, auth.uid());
  end loop;
end $$;

-- Save an expense atomically: transaction evidence, expense, allocations, payment, journal,
-- receipt and one outbox row per OTHER active partner. If email later fails, nothing is lost.
create function save_expense(p_business uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_payer uuid := (p->>'payer_member_id')::uuid;
  v_total numeric(14,2) := (p->>'amount')::numeric;
  v_allocs jsonb := p->'allocations';
  v_n int := jsonb_array_length(p->'allocations');
  v_i int := 0; v_sum numeric(14,2) := 0; v_amt numeric(14,2);
  v_tx uuid; v_exp uuid; v_je uuid; v_no bigint; r jsonb; v_cat text;
begin
  if not is_member(p_business) then raise exception 'not a member'; end if;
  if not exists (select 1 from business_members where id = v_payer and business_id = p_business and is_active) then
    raise exception 'payer is not an active partner';
  end if;
  if v_total is null or v_total <= 0 then raise exception 'amount must be positive'; end if;
  if (select sum((x->>'percent')::numeric) from jsonb_array_elements(v_allocs) x) <> 100 then
    raise exception 'allocations must total 100%%';
  end if;

  if p ? 'transaction' then  -- a unique violation here means a duplicate payment
    insert into transactions(business_id, source, reference_id, amount, occurred_at, status, evidence_level, payer_name, payee_name, upi_id, screenshot_sha256)
    values (p_business, coalesce(p#>>'{transaction,source}','unknown'), nullif(p#>>'{transaction,reference_id}',''), v_total,
      nullif(p#>>'{transaction,occurred_at}','')::timestamptz, coalesce(p#>>'{transaction,status}','success'),
      coalesce(p#>>'{transaction,evidence_level}','screenshot_unverified'), p#>>'{transaction,payer_name}',
      p#>>'{transaction,payee_name}', p#>>'{transaction,upi_id}', nullif(p#>>'{transaction,screenshot_sha256}',''))
    returning id into v_tx;
  end if;

  insert into expenses(business_id, description, category_id, amount, expense_date, notes, transaction_id, recorded_by)
  values (p_business, p->>'description', nullif(p->>'category_id','')::uuid, v_total, (p->>'expense_date')::date, p->>'notes', v_tx, auth.uid())
  returning id, expense_no into v_exp, v_no;

  for r in select value from jsonb_array_elements(v_allocs) loop
    v_i := v_i + 1;
    v_amt := case when v_i = v_n then v_total - v_sum else round(v_total * (r->>'percent')::numeric / 100, 2) end;
    v_sum := v_sum + v_amt;
    insert into expense_allocations(expense_id, member_id, percent, amount) values (v_exp, (r->>'member_id')::uuid, (r->>'percent')::numeric, v_amt);
  end loop;

  insert into payments(business_id, expense_id, paid_by_member, amount, transaction_id) values (p_business, v_exp, v_payer, v_total, v_tx);

  insert into journal_entries(business_id, entry_date, memo, source_table, source_id, created_by)
  values (p_business, (p->>'expense_date')::date, p->>'description', 'expenses', v_exp, auth.uid()) returning id into v_je;
  insert into journal_lines(entry_id, account, debit) values (v_je, 'operating_expense', v_total);
  insert into journal_lines(entry_id, account, member_id, credit) values (v_je, 'paid_by_partner', v_payer, v_total);

  if nullif(p->>'screenshot_path','') is not null then
    insert into receipts(business_id, expense_id, storage_path, sha256, uploaded_by)
    values (p_business, v_exp, p->>'screenshot_path', nullif(p#>>'{transaction,screenshot_sha256}',''), auth.uid());
  end if;

  select name into v_cat from expense_categories where id = nullif(p->>'category_id','')::uuid;
  insert into notification_outbox(business_id, expense_id, recipient_member, recipient_email, payload)
  select p_business, v_exp, m.id, pr.email, jsonb_build_object(
    'business_name', (select name from businesses where id = p_business),
    'expense_no', v_no, 'amount', v_total, 'description', p->>'description', 'category', v_cat,
    'expense_date', p->>'expense_date', 'recorded_at', now(),
    'paid_by', (select full_name from profiles where id = (select user_id from business_members where id = v_payer)),
    'paid_to', p#>>'{transaction,payee_name}', 'reference_id', p#>>'{transaction,reference_id}',
    'notes', p->>'notes', 'screenshot_path', nullif(p->>'screenshot_path',''),
    'breakdown', (select jsonb_agg(jsonb_build_object('partner', pf.full_name, 'percent', a.percent, 'amount', a.amount))
                  from expense_allocations a join business_members bm on bm.id = a.member_id
                  join profiles pf on pf.id = bm.user_id where a.expense_id = v_exp))
  from business_members m join profiles pr on pr.id = m.user_id
  where m.business_id = p_business and m.is_active and m.user_id <> auth.uid();  -- never the recorder

  return v_exp;
end $$;

-- Claim a batch of due emails for the worker (service role only).
create function claim_outbox(p_limit int default 20) returns setof notification_outbox
language sql security definer set search_path = public as $$
  update notification_outbox o set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
  where o.id in (select id from notification_outbox
    where status in ('pending','sending') and next_attempt_at <= now()
    order by created_at limit p_limit for update skip locked)
  returning o.*
$$;

revoke all on function claim_outbox(int) from public, anon, authenticated;
revoke all on function save_expense(uuid, jsonb) from public, anon;
revoke all on function create_business(text) from public, anon;
revoke all on function record_ownership(uuid, date, jsonb) from public, anon;
