-- 0005: shared team dashboard, invitation-based membership, guest (anonymous) sign-in support,
-- and an audited upload -> review -> approve workflow.
-- ADDITIVE ONLY. No table, row or column is dropped. Existing expenses, transactions, allocations,
-- balances, receipts and storage objects are untouched. Safe to run once, in order, after 0004.

------------------------------------------------------------------------------------------------
-- 1. Guest (anonymous) users have no email. The old trigger made profiles.email NOT NULL, which
--    would make anonymous sign-in fail with "Database error creating anonymous user".
------------------------------------------------------------------------------------------------
alter table public.profiles alter column email drop not null;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

-- Helper: owner check, used by the invite functions and RLS.
create or replace function public.is_owner(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from business_members
                 where business_id = b and user_id = auth.uid() and is_active and role = 'owner')
$$;

------------------------------------------------------------------------------------------------
-- 2. Read models for the shared dashboard (security_invoker: the caller's RLS still applies, so a
--    member only ever sees their own business).
------------------------------------------------------------------------------------------------
create or replace view public.member_directory with (security_invoker = true) as
select m.id as member_id, m.business_id, m.user_id, m.role, m.is_active, m.joined_at,
       coalesce(nullif(p.full_name, ''), 'Team member') as display_name
from public.business_members m
left join public.profiles p on p.id = m.user_id;

create or replace view public.business_summary with (security_invoker = true) as
select b.id as business_id,
  coalesce((select sum(e.amount) from public.expenses e where e.business_id = b.id), 0) as total_expenses,
  coalesce((select sum(t.amount) from public.transactions t where t.business_id = b.id and t.status = 'success'), 0) as total_successful_payments,
  (select count(*) from public.expense_intake i where i.business_id = b.id and i.status in ('pending_ai_review','needs_user_review')) as pending_reviews,
  (select count(*) from public.expense_intake i where i.business_id = b.id) as proof_uploads,
  (select count(*) from public.business_members m where m.business_id = b.id and m.is_active) as active_members
from public.businesses b;

------------------------------------------------------------------------------------------------
-- 3. expense_intake: who reviewed, file fingerprint (duplicate uploads), OCR engine, audit trail,
--    and a guard so approval/rejection can ONLY happen through the RPCs below.
------------------------------------------------------------------------------------------------
alter table public.expense_intake
  add column if not exists reviewed_by uuid references auth.users(id),
  add column if not exists file_sha256 text,
  add column if not exists ocr_engine text,
  add column if not exists rejection_reason text;

-- The same file cannot be waiting for review / approved twice in one business.
-- A rejected or failed upload may be uploaded again.
create unique index if not exists expense_intake_file_uniq
  on public.expense_intake (business_id, file_sha256)
  where file_sha256 is not null and status in ('pending_ai_review', 'needs_user_review', 'approved');

create or replace function public.guard_expense_intake() returns trigger
language plpgsql as $$
begin
  -- Direct client writes run as authenticated/anon. SECURITY DEFINER RPCs run as the owner.
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if new.status not in ('pending_ai_review', 'needs_user_review', 'failed')
         or new.reviewed_by is not null or new.approved_expense_id is not null or new.reviewed_at is not null then
        raise exception 'New uploads must start unreviewed';
      end if;
    else
      if new.status in ('approved', 'rejected') and old.status is distinct from new.status then
        raise exception 'Use the approve or reject action';
      end if;
      if new.reviewed_by is distinct from old.reviewed_by
         or new.approved_expense_id is distinct from old.approved_expense_id
         or new.reviewed_at is distinct from old.reviewed_at
         or new.business_id is distinct from old.business_id
         or new.uploaded_by is distinct from old.uploaded_by
         or new.storage_path is distinct from old.storage_path
         or new.file_sha256 is distinct from old.file_sha256 then
        raise exception 'These fields cannot be changed directly';
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_expense_intake on public.expense_intake;
create trigger guard_expense_intake before insert or update on public.expense_intake
  for each row execute function public.guard_expense_intake();

-- Audit trail: every upload, OCR result, edit, approval and rejection is logged (audit_logs is immutable).
drop trigger if exists audit on public.expense_intake;
create trigger audit after insert or update on public.expense_intake
  for each row execute function public.audit_row();
drop trigger if exists audit on public.business_members;
create trigger audit after insert or update on public.business_members
  for each row execute function public.audit_row();

------------------------------------------------------------------------------------------------
-- 4. transactions: keep the extra fields OCR now detects.
------------------------------------------------------------------------------------------------
alter table public.transactions
  add column if not exists payer_upi_id text,
  add column if not exists payment_app text;

------------------------------------------------------------------------------------------------
-- 5. save_expense: same behaviour as 0003, plus (a) stores payer UPI id / payment app and
--    (b) skips notification emails for members with no email (guest members).
--    Previously a guest member would make the whole expense save fail on a NOT NULL email.
------------------------------------------------------------------------------------------------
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
  if not is_member(p_business) then raise exception 'not a member'; end if;
  if not exists (select 1 from business_members where id = v_payer and business_id = p_business and is_active) then
    raise exception 'payer is not an active partner';
  end if;
  if v_total is null or v_total <= 0 then raise exception 'amount must be positive'; end if;
  if (select sum((x->>'percent')::numeric) from jsonb_array_elements(v_allocs) x) <> 100 then
    raise exception 'allocations must total 100%%';
  end if;
  if exists (select 1 from jsonb_array_elements(v_allocs) x
             where not exists (select 1 from business_members bm
                               where bm.id = (x->>'member_id')::uuid and bm.business_id = p_business and bm.is_active)) then
    raise exception 'every allocation must belong to an active partner of this business';
  end if;

  if p ? 'transaction' then  -- a unique violation here means a duplicate payment
    insert into transactions(business_id, source, reference_id, amount, occurred_at, status, evidence_level,
                             payer_name, payee_name, upi_id, screenshot_sha256, payer_upi_id, payment_app)
    values (p_business, coalesce(p#>>'{transaction,source}','unknown'), nullif(p#>>'{transaction,reference_id}',''), v_total,
      nullif(p#>>'{transaction,occurred_at}','')::timestamptz, coalesce(p#>>'{transaction,status}','success'),
      coalesce(p#>>'{transaction,evidence_level}','screenshot_unverified'), p#>>'{transaction,payer_name}',
      p#>>'{transaction,payee_name}', nullif(p#>>'{transaction,upi_id}',''), nullif(p#>>'{transaction,screenshot_sha256}',''),
      nullif(p#>>'{transaction,payer_upi_id}',''), nullif(p#>>'{transaction,payment_app}',''))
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
  where m.business_id = p_business and m.is_active and m.user_id <> auth.uid()
    and pr.email is not null and pr.email <> '';  -- guest members have no email: nothing to send

  return v_exp;
end $$;

------------------------------------------------------------------------------------------------
-- 6. Approve / reject an intake. Atomic: expense + allocations + payment + journal + receipt +
--    intake status all succeed or none do. Any active member can review (shared dashboard);
--    uploader and reviewer are both recorded.
------------------------------------------------------------------------------------------------
create or replace function public.approve_intake(p_intake uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare i public.expense_intake%rowtype; v_exp uuid; v_payload jsonb;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into i from expense_intake where id = p_intake for update;
  if not found or not is_member(i.business_id) then raise exception 'upload not found'; end if;
  if i.status not in ('pending_ai_review', 'needs_user_review') then
    raise exception 'This upload was already %', i.status;
  end if;
  if lower(coalesce(p#>>'{transaction,status}', '')) <> 'success' then
    raise exception 'Only a successful payment can be approved. Set the status to Successful once you have checked the screenshot.';
  end if;
  if nullif(trim(coalesce(p->>'description', '')), '') is null then
    raise exception 'Add a short description of what this payment was for';
  end if;

  v_payload := p
    || jsonb_build_object('screenshot_path', i.storage_path)
    || jsonb_build_object('transaction',
         coalesce(p->'transaction', '{}'::jsonb)
         || jsonb_build_object('screenshot_sha256', coalesce(i.file_sha256, ''),
                               'evidence_level', 'screenshot_unverified'));

  v_exp := save_expense(i.business_id, v_payload);

  update receipts set uploaded_by = i.uploaded_by where expense_id = v_exp and storage_path = i.storage_path;
  update expense_intake
     set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(),
         approved_expense_id = v_exp, reviewed_data = p
   where id = p_intake;
  return v_exp;
end $$;

create or replace function public.reject_intake(p_intake uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare i public.expense_intake%rowtype;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into i from expense_intake where id = p_intake for update;
  if not found or not is_member(i.business_id) then raise exception 'upload not found'; end if;
  if i.status not in ('pending_ai_review', 'needs_user_review', 'failed') then
    raise exception 'This upload was already %', i.status;
  end if;
  update expense_intake
     set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(),
         rejection_reason = nullif(left(trim(coalesce(p_reason, '')), 300), '')
   where id = p_intake;
end $$;

------------------------------------------------------------------------------------------------
-- 7. Invitations. Membership is NEVER granted by visiting the site: only by creating a business
--    or redeeming a single-purpose invitation code. Only a hash of the code is stored.
------------------------------------------------------------------------------------------------
create table if not exists public.business_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  code_hash text not null unique,
  role text not null default 'partner' check (role = 'partner'),
  max_uses int not null default 1 check (max_uses between 1 and 10),
  use_count int not null default 0,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists business_invites_business_idx on public.business_invites (business_id, created_at desc);
alter table public.business_invites enable row level security;
drop policy if exists "owner reads invites" on public.business_invites;
create policy "owner reads invites" on public.business_invites for select using (public.is_owner(business_id));
-- No insert/update/delete policies: everything goes through the functions below.
revoke all on public.business_invites from anon, authenticated;
grant select (id, business_id, role, max_uses, use_count, expires_at, revoked_at, created_by, created_at)
  on public.business_invites to authenticated;  -- code_hash is never readable by clients

-- (No audit trigger here on purpose: audit_logs is readable by every member and must never contain code hashes.
--  Joins are audited through business_members; invite rows keep created_by / use_count / revoked_at.)

create table if not exists public.invite_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now()
);
create index if not exists invite_attempts_user_idx on public.invite_attempts (user_id, at desc);
alter table public.invite_attempts enable row level security;  -- no policies: server functions only
revoke all on public.invite_attempts from anon, authenticated;

-- Team size limit: owner + up to 3 invited members. Change the number here if the team grows.
create or replace function public.max_team_size() returns int language sql immutable as $$ select 4 $$;

create or replace function public.create_invite(p_business uuid, p_max_uses int default 1, p_ttl_hours int default 72)
returns text language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not is_owner(p_business) then raise exception 'Only the business owner can create invitations'; end if;
  if (select count(*) from business_members where business_id = p_business and is_active) >= max_team_size() then
    raise exception 'The team is full (% members)', max_team_size();
  end if;
  -- 64 random bits from the database CSPRNG, shown as XXXX-XXXX-XXXX-XXXX
  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
  insert into business_invites(business_id, code_hash, max_uses, expires_at, created_by)
  values (p_business, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'),
          greatest(1, least(coalesce(p_max_uses, 1), 10)),
          now() + make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 72), 24 * 14))), auth.uid());
  return substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4) || '-' || substr(v_code, 13, 4);
end $$;

create or replace function public.revoke_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_b uuid;
begin
  select business_id into v_b from business_invites where id = p_invite;
  if v_b is null or not is_owner(v_b) then raise exception 'invitation not found'; end if;
  update business_invites set revoked_at = now() where id = p_invite and revoked_at is null;
end $$;

-- Returns jsonb {ok, business_id} or {ok:false, reason}. Failures are returned (not raised) so the
-- attempt log survives, and every failure looks the same to an attacker.
create or replace function public.accept_invite(p_code text, p_name text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g'));
  v_inv public.business_invites%rowtype;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if (select count(*) from invite_attempts where user_id = v_uid and at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_attempts');
  end if;

  select * into v_inv from business_invites
   where code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex') for update;
  if not found or v_inv.revoked_at is not null or v_inv.expires_at < now() or v_inv.use_count >= v_inv.max_uses then
    insert into invite_attempts(user_id) values (v_uid);
    return jsonb_build_object('ok', false, 'reason', 'invalid_or_expired');
  end if;

  if exists (select 1 from business_members where business_id = v_inv.business_id and user_id = v_uid and is_active) then
    return jsonb_build_object('ok', true, 'business_id', v_inv.business_id);  -- already a member: nothing consumed
  end if;
  if (select count(*) from business_members where business_id = v_inv.business_id and is_active) >= max_team_size() then
    return jsonb_build_object('ok', false, 'reason', 'team_full');
  end if;

  insert into business_members(business_id, user_id, role) values (v_inv.business_id, v_uid, 'partner')
  on conflict (business_id, user_id) do update set is_active = true;
  update business_invites set use_count = use_count + 1 where id = v_inv.id;
  if nullif(trim(coalesce(p_name, '')), '') is not null then
    update profiles set full_name = left(trim(p_name), 80) where id = v_uid;
  end if;
  return jsonb_build_object('ok', true, 'business_id', v_inv.business_id);
end $$;

-- Lock down who can call what. Signed-in = the authenticated role (guest users are authenticated too).
revoke all on function public.approve_intake(uuid, jsonb) from public, anon;
revoke all on function public.reject_intake(uuid, text) from public, anon;
revoke all on function public.create_invite(uuid, int, int) from public, anon;
revoke all on function public.revoke_invite(uuid) from public, anon;
revoke all on function public.accept_invite(text, text) from public, anon;
revoke all on function public.is_owner(uuid) from public, anon;
grant execute on function public.approve_intake(uuid, jsonb), public.reject_intake(uuid, text),
  public.create_invite(uuid, int, int), public.revoke_invite(uuid), public.accept_invite(text, text),
  public.is_owner(uuid) to authenticated;
