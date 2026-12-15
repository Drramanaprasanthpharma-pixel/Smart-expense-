-- Production finance workflow hardening.

alter table public.transactions
  add constraint transactions_status_check
  check (status in ('success', 'pending', 'failed'));

create unique index if not exists expenses_transaction_uniq
  on public.expenses (transaction_id)
  where transaction_id is not null;

alter table public.expense_intake
  add column if not exists screenshot_sha256 text;

create unique index if not exists expense_intake_screenshot_uniq
  on public.expense_intake (business_id, screenshot_sha256)
  where screenshot_sha256 is not null;

-- Transaction status is immutable after creation. Corrections are new records.
create or replace function public.prevent_transaction_status_change()
returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status
    or new.amount is distinct from old.amount
    or new.reference_id is distinct from old.reference_id
    or new.screenshot_sha256 is distinct from old.screenshot_sha256 then
    raise exception 'transaction identity and status are immutable';
  end if;
  return new;
end $$;

drop trigger if exists no_transaction_change on public.transactions;
create trigger no_transaction_change before update on public.transactions
  for each row execute function public.prevent_transaction_status_change();

-- Existing save_expense remains the atomic write path. It now rejects non-success
-- transaction evidence so pending or failed payments cannot become expenses.
create or replace function public.save_expense(p_business uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_payer uuid := (p->>'payer_member_id')::uuid;
  v_total numeric(14,2) := (p->>'amount')::numeric;
  v_allocs jsonb := p->'allocations';
  v_n int := jsonb_array_length(p->'allocations');
  v_i int := 0; v_sum numeric(14,2) := 0; v_amt numeric(14,2);
  v_tx uuid; v_exp uuid; v_je uuid; v_no bigint; r jsonb; v_cat text;
begin
  if not public.is_member(p_business) then raise exception 'not a member'; end if;
  if not exists (
    select 1 from public.business_members
    where id = v_payer and business_id = p_business and is_active
  ) then raise exception 'payer is not an active partner'; end if;
  if v_total is null or v_total <= 0 then raise exception 'amount must be positive'; end if;
  if v_allocs is null or jsonb_typeof(v_allocs) <> 'array' or v_n = 0 then
    raise exception 'allocations are required';
  end if;
  if (select sum((x->>'percent')::numeric) from jsonb_array_elements(v_allocs) x) <> 100 then
    raise exception 'allocations must total 100%%';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(v_allocs) x
    where not exists (
      select 1 from public.business_members
      where id = (x->>'member_id')::uuid
        and business_id = p_business
        and is_active
    )
  ) then
    raise exception 'all allocations must belong to active business members';
  end if;

  if p ? 'transaction' then
    if coalesce(p#>>'{transaction,status}','success') <> 'success' then
      raise exception 'only confirmed successful payments can be recorded as expenses';
    end if;
    insert into public.transactions(
      business_id, source, reference_id, amount, occurred_at, status,
      evidence_level, payer_name, payee_name, upi_id, screenshot_sha256
    )
    values (
      p_business, coalesce(p#>>'{transaction,source}','unknown'),
      nullif(p#>>'{transaction,reference_id}',''), v_total,
      nullif(p#>>'{transaction,occurred_at}','')::timestamptz,
      'success', coalesce(p#>>'{transaction,evidence_level}','screenshot_unverified'),
      p#>>'{transaction,payer_name}', p#>>'{transaction,payee_name}',
      p#>>'{transaction,upi_id}', nullif(p#>>'{transaction,screenshot_sha256}','')
    )
    returning id into v_tx;
  end if;

  insert into public.expenses(
    business_id, description, category_id, amount, expense_date, notes,
    transaction_id, recorded_by
  )
  values (
    p_business, p->>'description', nullif(p->>'category_id','')::uuid,
    v_total, (p->>'expense_date')::date, p->>'notes', v_tx, auth.uid()
  )
  returning id, expense_no into v_exp, v_no;

  for r in select value from jsonb_array_elements(v_allocs) loop
    v_i := v_i + 1;
    v_amt := case
      when v_i = v_n then v_total - v_sum
      else round(v_total * (r->>'percent')::numeric / 100, 2)
    end;
    v_sum := v_sum + v_amt;
    insert into public.expense_allocations(expense_id, member_id, percent, amount)
    values (v_exp, (r->>'member_id')::uuid, (r->>'percent')::numeric, v_amt);
  end loop;

  insert into public.payments(
    business_id, expense_id, paid_by_member, amount, transaction_id
  )
  values (p_business, v_exp, v_payer, v_total, v_tx);

  insert into public.journal_entries(
    business_id, entry_date, memo, source_table, source_id, created_by
  )
  values (
    p_business, (p->>'expense_date')::date, p->>'description',
    'expenses', v_exp, auth.uid()
  )
  returning id into v_je;
  insert into public.journal_lines(entry_id, account, debit)
    values (v_je, 'operating_expense', v_total);
  insert into public.journal_lines(entry_id, account, member_id, credit)
    values (v_je, 'paid_by_partner', v_payer, v_total);

  if nullif(p->>'screenshot_path','') is not null then
    insert into public.receipts(
      business_id, expense_id, storage_path, sha256, uploaded_by
    )
    values (
      p_business, v_exp, p->>'screenshot_path',
      nullif(p#>>'{transaction,screenshot_sha256}',''), auth.uid()
    );
  end if;

  select name into v_cat from public.expense_categories
    where id = nullif(p->>'category_id','')::uuid;
  insert into public.notification_outbox(
    business_id, expense_id, recipient_member, recipient_email, payload
  )
  select
    p_business, v_exp, m.id, pr.email,
    jsonb_build_object(
      'business_name', (select name from public.businesses where id = p_business),
      'expense_no', v_no, 'amount', v_total, 'description', p->>'description',
      'category', v_cat, 'expense_date', p->>'expense_date',
      'recorded_at', now(),
      'paid_by', (
        select full_name from public.profiles
        where id = (select user_id from public.business_members where id = v_payer)
      ),
      'paid_to', p#>>'{transaction,payee_name}',
      'reference_id', p#>>'{transaction,reference_id}',
      'notes', p->>'notes', 'screenshot_path', nullif(p->>'screenshot_path',''),
      'breakdown', (
        select jsonb_agg(jsonb_build_object(
          'partner', pf.full_name, 'percent', a.percent, 'amount', a.amount
        ))
        from public.expense_allocations a
        join public.business_members bm on bm.id = a.member_id
        join public.profiles pf on pf.id = bm.user_id
        where a.expense_id = v_exp
      )
    )
  from public.business_members m
  join public.profiles pr on pr.id = m.user_id
  where m.business_id = p_business and m.is_active and m.user_id <> auth.uid();

  return v_exp;
end $$;

-- Confirm an OCR review atomically. The screenshot is removed only by the
-- application after this RPC succeeds.
create or replace function public.approve_expense_intake(
  p_intake uuid,
  p_reviewed jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_row public.expense_intake%rowtype;
  v_member uuid;
  v_amount numeric(14,2) := (p_reviewed->>'amount')::numeric;
  v_date date := (p_reviewed->>'transaction_date')::date;
  v_reference text := nullif(trim(p_reviewed->>'transaction_id'),'');
  v_allocations jsonb;
  v_expense uuid;
begin
  select * into v_row from public.expense_intake
    where id = p_intake and status in ('pending_ai_review','needs_user_review')
    for update;
  if not found then raise exception 'review is no longer available'; end if;
  if not public.is_member(v_row.business_id) then raise exception 'not a member'; end if;

  select id into v_member from public.business_members
    where business_id = v_row.business_id and user_id = auth.uid() and is_active;
  if v_member is null then raise exception 'not an active member'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'a positive amount is required'; end if;
  if v_date is null then raise exception 'a transaction date is required'; end if;
  if nullif(trim(p_reviewed->>'description'),'') is null then
    raise exception 'a description is required';
  end if;
  if coalesce(p_reviewed->>'status','') <> 'success' then
    raise exception 'only confirmed successful payments can be recorded';
  end if;
  if v_reference is null and v_row.screenshot_sha256 is null then
    raise exception 'a transaction ID or screenshot identifier is required';
  end if;

  select jsonb_agg(jsonb_build_object(
    'member_id', id,
    'percent', round(100::numeric / count(*) over (), 4)
  ))
  into v_allocations
  from public.business_members
  where business_id = v_row.business_id and is_active;

  v_expense := public.save_expense(v_row.business_id, jsonb_build_object(
    'payer_member_id', v_member,
    'amount', v_amount,
    'description', trim(p_reviewed->>'description'),
    'expense_date', v_date,
    'notes', nullif(trim(p_reviewed->>'notes'),''),
    'allocations', v_allocations,
    'transaction', jsonb_build_object(
      'source', coalesce(p_reviewed->>'source','unknown'),
      'reference_id', v_reference,
      'occurred_at', coalesce(
        nullif(p_reviewed->>'transaction_datetime','')::timestamptz,
        v_date::timestamptz
      ),
      'status', 'success',
      'evidence_level', 'screenshot_unverified',
      'payer_name', nullif(trim(p_reviewed->>'sender_name'),''),
      'payee_name', nullif(trim(p_reviewed->>'receiver_name'),''),
      'upi_id', nullif(trim(p_reviewed->>'upi_id'),''),
      'screenshot_sha256', v_row.screenshot_sha256
    )
  ));

  update public.expense_intake
    set status = 'approved',
        reviewed_data = p_reviewed,
        approved_expense_id = v_expense,
        reviewed_at = now()
    where id = p_intake;

  return v_expense;
end $$;

create or replace function public.reject_expense_intake(
  p_intake uuid,
  p_reason text
) returns void
language plpgsql security definer set search_path = public as $$
declare v_row public.expense_intake%rowtype;
begin
  select * into v_row from public.expense_intake
    where id = p_intake and status in ('pending_ai_review','needs_user_review')
    for update;
  if not found then raise exception 'review is no longer available'; end if;
  if not public.is_member(v_row.business_id) then raise exception 'not a member'; end if;
  update public.expense_intake
    set status = 'rejected',
        reviewed_data = jsonb_build_object('reason', nullif(trim(p_reason),'')),
        reviewed_at = now()
    where id = p_intake;
end $$;

revoke all on function public.approve_expense_intake(uuid, jsonb) from public, anon;
revoke all on function public.reject_expense_intake(uuid, text) from public, anon;

drop policy if exists "members delete own screenshots" on storage.objects;
create policy "members delete own screenshots" on storage.objects for delete
  using (
    bucket_id = 'screenshots'
    and public.is_member(((storage.foldername(name))[1])::uuid)
  );

do $$
declare table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['expenses', 'transactions', 'expense_intake'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename = table_name
      ) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end $$;
