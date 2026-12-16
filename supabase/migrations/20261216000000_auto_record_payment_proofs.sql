-- Automatic recording of reliable payment proofs (no business-owner approval step).
--
-- A team member uploads a payment proof. The database (not the browser) decides, from the stored OCR result:
--   * clearly successful + required fields confident + no duplicate  -> recorded automatically, atomically;
--   * anything uncertain                                             -> uploader's review queue with the reasons.
-- Business isolation, RLS and membership checks are unchanged. Existing records are never modified or deleted.
-- Apply after 20261215000000_add_expense_intake_screenshot_hash.sql.

------------------------------------------------------------------------------------------------
-- 0. Small helpers
------------------------------------------------------------------------------------------------
create or replace function public.safe_numeric(t text) returns numeric
language sql immutable as $$ select case when t ~ '^-?[0-9]+(\.[0-9]+)?$' then t::numeric end $$;

create or replace function public.normalize_reference(t text) returns text
language sql immutable as $$ select nullif(upper(regexp_replace(coalesce(t, ''), '\s', '', 'g')), '') $$;

------------------------------------------------------------------------------------------------
-- 1. Per-business policy (defaults apply when no row exists).
------------------------------------------------------------------------------------------------
create table if not exists public.business_intake_policy (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  auto_record_enabled boolean not null default true,
  -- every required field must be read with at least this OCR confidence (0-100)
  min_confidence numeric(5,2) not null default 80 check (min_confidence between 50 and 100),
  -- when true a transaction ID / UTR must be present before a payment is recorded automatically
  require_reference boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
alter table public.business_intake_policy enable row level security;
drop policy if exists "members read intake policy" on public.business_intake_policy;
create policy "members read intake policy" on public.business_intake_policy for select using (public.is_member(business_id));
revoke insert, update, delete on public.business_intake_policy from anon, authenticated;

create or replace function public.intake_policy(p_business uuid)
returns table (auto_record_enabled boolean, min_confidence numeric, require_reference boolean)
language sql stable security definer set search_path = public as $$
  select coalesce(p.auto_record_enabled, true), coalesce(p.min_confidence, 80), coalesce(p.require_reference, true)
  from (select 1) d left join public.business_intake_policy p on p.business_id = p_business
$$;

-- Changing the policy is a governance setting, so it stays with the owner. It is NOT an approval step for payments.
create or replace function public.set_intake_policy(p_business uuid, p_enabled boolean, p_min_confidence numeric, p_require_reference boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from business_members where business_id = p_business and user_id = auth.uid() and is_active and role = 'owner') then
    raise exception 'Only the business owner can change the automatic recording policy';
  end if;
  insert into business_intake_policy(business_id, auto_record_enabled, min_confidence, require_reference, updated_by, updated_at)
  values (p_business, p_enabled, p_min_confidence, p_require_reference, auth.uid(), now())
  on conflict (business_id) do update set auto_record_enabled = excluded.auto_record_enabled, min_confidence = excluded.min_confidence,
    require_reference = excluded.require_reference, updated_by = excluded.updated_by, updated_at = now();
end $$;

------------------------------------------------------------------------------------------------
-- 2. Intake columns: how it was resolved, why it needs review, what was corrected.
------------------------------------------------------------------------------------------------
alter table public.expense_intake
  add column if not exists resolution text check (resolution in ('auto_recorded', 'manually_confirmed')),
  add column if not exists review_reasons jsonb not null default '[]'::jsonb,
  add column if not exists auto_decision jsonb,
  add column if not exists corrected_fields text[],
  add column if not exists duplicate_of uuid references public.expense_intake(id);

-- A repeated screenshot is no longer rejected at insert: it is routed to the uploader's review queue with a
-- "duplicate" reason. Duplicate FINANCIAL records stay impossible (transactions_shot_uniq / transactions_ref_uniq).
drop index if exists public.expense_intake_screenshot_uniq;

-- References that differ only by case or spaces are the same payment.
do $$ begin
  create unique index if not exists transactions_ref_norm_uniq
    on public.transactions (business_id, (public.normalize_reference(reference_id))) where reference_id is not null;
exception when unique_violation then
  raise warning 'transactions_ref_norm_uniq skipped: existing transactions share a reference that differs only by case/spaces. Resolve them, then create the index.';
end $$;

------------------------------------------------------------------------------------------------
-- 3. Audit trail: written only by the database (clients can no longer insert or forge audit rows).
------------------------------------------------------------------------------------------------
alter table public.expense_intake_audit drop constraint if exists expense_intake_audit_action_check;
alter table public.expense_intake_audit add constraint expense_intake_audit_action_check
  check (action in ('uploaded', 'ocr_saved', 'review_saved', 'approved', 'rejected', 'auto_recorded', 'review_required'));
drop policy if exists "member creates intake audit" on public.expense_intake_audit;
revoke insert, update, delete on public.expense_intake_audit from authenticated, anon;

create or replace function public.log_intake_audit(p_intake uuid, p_business uuid, p_actor uuid, p_action text, p_payload jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.expense_intake_audit(intake_id, business_id, actor, action, payload) values (p_intake, p_business, p_actor, p_action, coalesce(p_payload, '{}'::jsonb))
$$;

create or replace function public.trg_expense_intake_uploaded() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform log_intake_audit(new.id, new.business_id, new.uploaded_by, 'uploaded',
    jsonb_build_object('filename', new.original_filename, 'mime_type', new.mime_type, 'size', new.file_size, 'document_type', new.document_type));
  perform log_intake_audit(new.id, new.business_id, new.uploaded_by, 'ocr_saved',
    jsonb_build_object('engine', new.extracted_data->>'engine', 'ocr', new.extracted_data->'ocr', 'missing', new.extracted_data->'missing',
                       'extracted', new.extracted_data - 'ocr' - 'missing'));
  return new;
end $$;
drop trigger if exists expense_intake_uploaded on public.expense_intake;
create trigger expense_intake_uploaded after insert on public.expense_intake for each row execute function public.trg_expense_intake_uploaded();

------------------------------------------------------------------------------------------------
-- 4. Clients may upload, never decide. Only the functions below can approve, reject, or auto-record.
------------------------------------------------------------------------------------------------
create or replace function public.guard_expense_intake() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then  -- SECURITY DEFINER functions run as their owner and are exempt
    if tg_op = 'INSERT' then
      if new.status not in ('pending_ai_review', 'needs_user_review', 'failed')
         or new.resolution is not null or new.reviewed_by is not null or new.reviewed_at is not null
         or new.approved_expense_id is not null or new.auto_decision is not null or new.corrected_fields is not null
         or new.duplicate_of is not null or new.review_reasons <> '[]'::jsonb then
        raise exception 'New uploads must start unreviewed';
      end if;
    else
      if new.status is distinct from old.status or new.resolution is distinct from old.resolution
         or new.reviewed_by is distinct from old.reviewed_by or new.reviewed_at is distinct from old.reviewed_at
         or new.approved_expense_id is distinct from old.approved_expense_id or new.auto_decision is distinct from old.auto_decision
         or new.corrected_fields is distinct from old.corrected_fields or new.review_reasons is distinct from old.review_reasons
         or new.duplicate_of is distinct from old.duplicate_of or new.business_id is distinct from old.business_id
         or new.uploaded_by is distinct from old.uploaded_by or new.storage_path is distinct from old.storage_path
         or new.screenshot_sha256 is distinct from old.screenshot_sha256 then
        raise exception 'These fields can only be changed by the review actions';
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_expense_intake on public.expense_intake;
create trigger guard_expense_intake before insert or update on public.expense_intake
  for each row execute function public.guard_expense_intake();

------------------------------------------------------------------------------------------------
-- 5. Equal cost split that always totals exactly 100% (the previous version could not be called at all).
------------------------------------------------------------------------------------------------
create or replace function public.equal_allocations(p_business uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'member_id', id,
           'percent', case when rn = n then round(100 - (n - 1) * round(100.0 / n, 4), 4) else round(100.0 / n, 4) end
         ) order by rn), '[]'::jsonb)
  from (select id, row_number() over (order by joined_at, id) rn, count(*) over () n
        from public.business_members where business_id = p_business and is_active) m
$$;

------------------------------------------------------------------------------------------------
-- 6. The decision: is this payment proof reliable enough to record without a person?
--    Returns {eligible, reasons:[{code,...}], policy, duplicate_of}. Pure read; records nothing.
------------------------------------------------------------------------------------------------
create or replace function public.evaluate_payment_proof(r public.expense_intake) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  ed jsonb := coalesce(r.extracted_data, '{}'::jsonb);
  ocr jsonb := ed->'ocr';
  pol record;
  reasons jsonb := '[]'::jsonb;
  v_amount numeric; v_date date; v_ref text; v_norm text; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_candidates int; k text; fc numeric; v_dup uuid; req text[];
begin
  select * into pol from public.intake_policy(r.business_id);
  if not pol.auto_record_enabled then reasons := reasons || jsonb_build_object('code', 'auto_record_disabled'); end if;

  -- amount
  v_amount := public.safe_numeric(ed->>'amount');
  select count(distinct x) into v_candidates from jsonb_array_elements_text(
    case when jsonb_typeof(ed->'amountCandidates') = 'array' then ed->'amountCandidates' else '[]'::jsonb end) x;
  if v_candidates > 1 then reasons := reasons || jsonb_build_object('code', 'amount_ambiguous');
  elsif v_amount is null or v_amount <= 0 then reasons := reasons || jsonb_build_object('code', 'amount_missing');
  elsif v_amount > 99999999 then reasons := reasons || jsonb_build_object('code', 'amount_out_of_range'); end if;

  -- status: must be explicitly, unambiguously successful (the word "Paid" in "Paid to ..." is not evidence)
  case ed->>'status'
    when 'success' then
      if coalesce(ocr->>'status_explicit', 'false') <> 'true' then reasons := reasons || jsonb_build_object('code', 'status_unclear'); end if;
    when 'pending' then reasons := reasons || jsonb_build_object('code', 'status_pending');
    when 'failed' then reasons := reasons || jsonb_build_object('code', 'status_failed');
    else reasons := reasons || jsonb_build_object('code', 'status_unclear');
  end case;

  -- transaction date
  begin
    if ed->>'paidAt' ~ '^\d{4}-\d{2}-\d{2}' then v_date := to_date(left(ed->>'paidAt', 10), 'YYYY-MM-DD'); end if;
  exception when others then v_date := null; end;
  if v_date is null then reasons := reasons || jsonb_build_object('code', 'date_missing');
  elsif v_date > v_today + 1 then reasons := reasons || jsonb_build_object('code', 'date_in_future');
  elsif v_date < v_today - 90 then reasons := reasons || jsonb_build_object('code', 'date_too_old'); end if;

  -- reference and duplicates
  v_ref := nullif(trim(ed->>'referenceId'), '');
  v_norm := public.normalize_reference(v_ref);
  if v_ref is null then
    if pol.require_reference then reasons := reasons || jsonb_build_object('code', 'reference_missing'); end if;
  else
    if exists (select 1 from transactions t where t.business_id = r.business_id and public.normalize_reference(t.reference_id) = v_norm) then
      reasons := reasons || jsonb_build_object('code', 'duplicate_reference', 'detail', 'already_recorded');
    elsif exists (select 1 from expense_intake i where i.business_id = r.business_id and i.id <> r.id and i.status in ('pending_ai_review', 'needs_user_review', 'approved')
                    and public.normalize_reference(i.extracted_data->>'referenceId') = v_norm and (i.created_at, i.id) < (r.created_at, r.id)) then
      reasons := reasons || jsonb_build_object('code', 'duplicate_reference', 'detail', 'already_uploaded');
    end if;
  end if;
  if r.screenshot_sha256 is not null then
    if exists (select 1 from transactions t where t.business_id = r.business_id and t.screenshot_sha256 = r.screenshot_sha256) then
      reasons := reasons || jsonb_build_object('code', 'duplicate_screenshot', 'detail', 'already_recorded');
    else
      select i.id into v_dup from expense_intake i where i.business_id = r.business_id and i.id <> r.id and i.screenshot_sha256 = r.screenshot_sha256
        and i.status not in ('rejected', 'failed') and (i.created_at, i.id) < (r.created_at, r.id) order by i.created_at, i.id limit 1;
      if v_dup is not null then reasons := reasons || jsonb_build_object('code', 'duplicate_screenshot', 'detail', 'already_uploaded'); end if;
    end if;
  end if;

  -- OCR confidence
  if ocr is null or public.safe_numeric(ocr->>'confidence') is null then
    reasons := reasons || jsonb_build_object('code', 'confidence_unavailable');
  elsif coalesce(ocr->>'failed', 'false') = 'true' then
    reasons := reasons || jsonb_build_object('code', 'ocr_failed');
  else
    req := array['amount', 'paidAt', 'status'] || case when v_ref is not null then array['referenceId'] else array[]::text[] end;
    foreach k in array req loop
      fc := coalesce(public.safe_numeric(ocr->'field_confidence'->>k), public.safe_numeric(ocr->>'confidence'));
      if fc < pol.min_confidence then
        reasons := reasons || jsonb_build_object('code', 'low_confidence', 'field', k, 'confidence', fc, 'required', pol.min_confidence);
      end if;
    end loop;
  end if;

  return jsonb_build_object('eligible', jsonb_array_length(reasons) = 0, 'reasons', reasons, 'duplicate_of', v_dup,
    'policy', jsonb_build_object('min_confidence', pol.min_confidence, 'require_reference', pol.require_reference, 'enabled', pol.auto_record_enabled),
    'decided_at', now());
end $$;

------------------------------------------------------------------------------------------------
-- 7. process_payment_proof: called by the uploader right after the upload. Idempotent and race-safe.
------------------------------------------------------------------------------------------------
create or replace function public.process_payment_proof(p_intake uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.expense_intake%rowtype; ed jsonb; ev jsonb; reasons jsonb; v_member uuid; v_exp uuid;
  v_date date; v_desc text; v_source text; v_dup uuid; v_reviewed jsonb; v_payee text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into r from expense_intake where id = p_intake for update;           -- serialises retries and double-clicks
  if not found or r.uploaded_by <> auth.uid() or not is_member(r.business_id) then raise exception 'upload not found'; end if;
  if r.status = 'approved' then
    return jsonb_build_object('outcome', coalesce(r.resolution, 'recorded'), 'expense_id', r.approved_expense_id, 'already_processed', true);
  end if;
  if r.status not in ('pending_ai_review', 'needs_user_review') then return jsonb_build_object('outcome', r.status); end if;

  ed := coalesce(r.extracted_data, '{}'::jsonb);
  ev := evaluate_payment_proof(r);
  reasons := ev->'reasons';
  v_dup := nullif(ev->>'duplicate_of', '')::uuid;
  select id into v_member from business_members where business_id = r.business_id and user_id = auth.uid() and is_active;

  if (ev->>'eligible')::boolean and v_member is not null then
    begin  -- sub-transaction: any failure below undoes every partial record and falls through to review
      v_date := to_date(left(ed->>'paidAt', 10), 'YYYY-MM-DD');
      v_source := case when ed->>'source' in ('gpay', 'phonepe', 'paytm', 'whatsapp', 'bank') then ed->>'source' else 'unknown' end;
      -- Only keep a payee name that looks like a name; a misread label ("Name", "tal Amount: Rs. 750") is dropped, never guessed.
      v_payee := case when trim(ed->>'paidTo') ~ '^[A-Za-z][A-Za-z .&''()/-]{2,59}$'
                       and lower(trim(ed->>'paidTo')) not in ('name', 'to', 'from', 'bank', 'amount', 'account', 'upi', 'payee', 'receiver', 'beneficiary')
                      then trim(ed->>'paidTo') end;
      v_desc := left(coalesce(nullif(trim(ed->>'purpose'), ''),
                              case when v_payee is not null then 'Payment to ' || v_payee end,
                              'Payment via ' || coalesce(nullif(trim(ed->>'bankOrApp'), ''), 'payment proof') || ' on ' || v_date::text), 240);
      v_exp := save_expense(r.business_id, jsonb_build_object(
        'payer_member_id', v_member, 'amount', safe_numeric(ed->>'amount'), 'description', v_desc, 'expense_date', v_date,
        'notes', 'Recorded automatically from uploaded payment proof', 'allocations', equal_allocations(r.business_id),
        'transaction', jsonb_build_object('source', v_source, 'reference_id', nullif(trim(ed->>'referenceId'), ''),
          'occurred_at', ((ed->>'paidAt') || '+05:30'), 'status', 'success', 'evidence_level', 'screenshot_unverified',
          'payer_name', nullif(trim(ed->>'paidBy'), ''), 'payee_name', v_payee,
          'upi_id', nullif(trim(ed->>'upiId'), ''), 'screenshot_sha256', r.screenshot_sha256)));
      v_reviewed := jsonb_build_object('amount', safe_numeric(ed->>'amount'), 'transaction_date', v_date, 'status', 'success', 'description', v_desc);
      update expense_intake set status = 'approved', resolution = 'auto_recorded', reviewed_by = auth.uid(), reviewed_at = now(),
        approved_expense_id = v_exp, auto_decision = ev, review_reasons = '[]'::jsonb, reviewed_data = v_reviewed where id = r.id;
      perform log_intake_audit(r.id, r.business_id, auth.uid(), 'auto_recorded',
        jsonb_build_object('expense_id', v_exp, 'decision', ev, 'ocr', ed->'ocr', 'recorded_by_upload_owner', true));
      return jsonb_build_object('outcome', 'auto_recorded', 'expense_id', v_exp);
    exception when others then
      reasons := jsonb_build_array(jsonb_build_object(
        'code', case when sqlstate = '23505' then 'duplicate_transaction' else 'posting_failed' end, 'detail', left(sqlerrm, 200)));
    end;
  end if;

  update expense_intake set status = 'needs_user_review', review_reasons = reasons, auto_decision = ev, duplicate_of = v_dup where id = r.id;
  perform log_intake_audit(r.id, r.business_id, auth.uid(), 'review_required', jsonb_build_object('reasons', reasons, 'decision', ev));
  return jsonb_build_object('outcome', 'needs_review', 'reasons', reasons);
end $$;

------------------------------------------------------------------------------------------------
-- 8. Manual confirmation (replaces the earlier version, which raised a SQL error whenever it was called).
--    Any active member may confirm, as before; the reviewer and every corrected field are recorded.
------------------------------------------------------------------------------------------------
create or replace function public.approve_expense_intake(p_intake uuid, p_reviewed jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_row public.expense_intake%rowtype; v_member uuid; ed jsonb;
  v_amount numeric(14,2) := (p_reviewed->>'amount')::numeric;
  v_date date := (p_reviewed->>'transaction_date')::date;
  v_reference text := nullif(trim(p_reviewed->>'transaction_id'), '');
  v_expense uuid; v_corrected text[];
begin
  select * into v_row from public.expense_intake where id = p_intake and status in ('pending_ai_review', 'needs_user_review') for update;
  if not found then raise exception 'review is no longer available'; end if;
  if not public.is_member(v_row.business_id) then raise exception 'not a member'; end if;
  select id into v_member from public.business_members where business_id = v_row.business_id and user_id = auth.uid() and is_active;
  if v_member is null then raise exception 'not an active member'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'a positive amount is required'; end if;
  if v_date is null then raise exception 'a transaction date is required'; end if;
  if nullif(trim(p_reviewed->>'description'), '') is null then raise exception 'a description is required'; end if;
  if coalesce(p_reviewed->>'status', '') <> 'success' then raise exception 'only confirmed successful payments can be recorded'; end if;
  if v_reference is null and v_row.screenshot_sha256 is null then raise exception 'a transaction ID or screenshot identifier is required'; end if;

  v_expense := public.save_expense(v_row.business_id, jsonb_build_object(
    'payer_member_id', v_member, 'amount', v_amount, 'description', trim(p_reviewed->>'description'), 'expense_date', v_date,
    'notes', nullif(trim(p_reviewed->>'notes'), ''), 'allocations', public.equal_allocations(v_row.business_id),
    'transaction', jsonb_build_object('source', coalesce(p_reviewed->>'source', 'unknown'), 'reference_id', v_reference,
      'occurred_at', coalesce(nullif(p_reviewed->>'transaction_datetime', '')::timestamptz, v_date::timestamptz),
      'status', 'success', 'evidence_level', 'screenshot_unverified',
      'payer_name', nullif(trim(p_reviewed->>'sender_name'), ''), 'payee_name', nullif(trim(p_reviewed->>'receiver_name'), ''),
      'upi_id', nullif(trim(p_reviewed->>'upi_id'), ''), 'screenshot_sha256', v_row.screenshot_sha256)));

  ed := coalesce(v_row.extracted_data, '{}'::jsonb);
  select coalesce(array_agg(f order by f), '{}') into v_corrected from (values
    ('receiver_name', p_reviewed->>'receiver_name', ed->>'paidTo'), ('sender_name', p_reviewed->>'sender_name', ed->>'paidBy'),
    ('upi_id', p_reviewed->>'upi_id', ed->>'upiId'), ('transaction_id', p_reviewed->>'transaction_id', ed->>'referenceId'),
    ('bank_or_app', p_reviewed->>'bank_or_app', ed->>'bankOrApp'), ('source', p_reviewed->>'source', ed->>'source'),
    ('status', p_reviewed->>'status', ed->>'status')) t(f, newv, oldv)
    where lower(trim(coalesce(newv, ''))) <> lower(trim(coalesce(oldv, '')));
  if v_amount is distinct from public.safe_numeric(ed->>'amount') then v_corrected := array_append(v_corrected, 'amount'::text); end if;
  if ed->>'paidAt' !~ '^\d{4}-\d{2}-\d{2}' or v_date::text <> left(ed->>'paidAt', 10) then v_corrected := array_append(v_corrected, 'transaction_date'::text); end if;

  update public.expense_intake set status = 'approved', resolution = 'manually_confirmed', reviewed_data = p_reviewed,
    approved_expense_id = v_expense, reviewed_at = now(), reviewed_by = auth.uid(), corrected_fields = v_corrected where id = p_intake;
  perform public.log_intake_audit(p_intake, v_row.business_id, auth.uid(), 'approved',
    jsonb_build_object('expense_id', v_expense, 'reviewed', p_reviewed, 'corrected_fields', v_corrected,
                       'uploaded_by', v_row.uploaded_by, 'earlier_review_reasons', v_row.review_reasons));
  return v_expense;
end $$;

create or replace function public.reject_expense_intake(p_intake uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_row public.expense_intake%rowtype;
begin
  select * into v_row from public.expense_intake where id = p_intake and status in ('pending_ai_review', 'needs_user_review') for update;
  if not found then raise exception 'review is no longer available'; end if;
  if not public.is_member(v_row.business_id) then raise exception 'not a member'; end if;
  update public.expense_intake set status = 'rejected', reviewed_data = jsonb_build_object('reason', nullif(trim(p_reason), '')),
    reviewed_at = now(), reviewed_by = auth.uid() where id = p_intake;
  perform public.log_intake_audit(p_intake, v_row.business_id, auth.uid(), 'rejected',
    jsonb_build_object('reason', nullif(trim(p_reason), ''), 'uploaded_by', v_row.uploaded_by));
end $$;

------------------------------------------------------------------------------------------------
-- 9. Dashboard totals computed from ALL records in the database (not from the latest 20 rows).
--    security_invoker: the caller's RLS applies, so a member only ever sees their own business.
------------------------------------------------------------------------------------------------
create or replace view public.business_financial_summary with (security_invoker = true) as
select b.id as business_id,
  coalesce((select sum(e.amount) from public.expenses e where e.business_id = b.id), 0) as recorded_expenses,
  coalesce((select sum(t.amount) from public.transactions t where t.business_id = b.id and t.status = 'success'), 0) as successful_payments,
  coalesce((select sum(t.amount) from public.transactions t where t.business_id = b.id and t.status in ('success', 'pending')), 0) as outgoing_payments,
  (select count(*) from public.expense_intake i where i.business_id = b.id and i.status in ('pending_ai_review', 'needs_user_review')) as pending_reviews
from public.businesses b;

------------------------------------------------------------------------------------------------
-- 10. Permissions. Internal helpers are not callable by clients; the three entry points are.
------------------------------------------------------------------------------------------------
revoke all on function public.evaluate_payment_proof(public.expense_intake), public.equal_allocations(uuid), public.intake_policy(uuid),
  public.log_intake_audit(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.process_payment_proof(uuid), public.set_intake_policy(uuid, boolean, numeric, boolean),
  public.approve_expense_intake(uuid, jsonb), public.reject_expense_intake(uuid, text) from public, anon;
grant execute on function public.process_payment_proof(uuid), public.set_intake_policy(uuid, boolean, numeric, boolean),
  public.approve_expense_intake(uuid, jsonb), public.reject_expense_intake(uuid, text) to authenticated;
