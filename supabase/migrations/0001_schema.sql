-- Smart Business Finance: core schema. Money is numeric(14,2), default INR.
create extension if not exists pgcrypto;

create table businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  currency char(3) not null default 'INR',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null,
  created_at timestamptz not null default now()
);
create table business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  user_id uuid not null references auth.users(id),
  role text not null default 'partner' check (role in ('owner','partner')),
  is_active boolean not null default true,
  joined_at timestamptz not null default now(),
  unique (business_id, user_id)
);
create index on business_members (user_id);
-- Server-only: RLS enabled with no policies, accessed with the service role.
create table partner_security_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  pin_hash text not null,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
create table ownership_periods (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  member_id uuid not null references business_members(id),
  percent numeric(5,2) not null check (percent >= 0 and percent <= 100),
  effective_from date not null,
  effective_to date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from)
);
create index on ownership_periods (business_id, effective_from);
create table capital_contributions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  member_id uuid not null references business_members(id),
  amount numeric(14,2) not null check (amount > 0),
  contributed_on date not null,
  is_initial boolean not null default false,
  notes text, document_path text,
  created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table capital_withdrawals (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  member_id uuid not null references business_members(id),
  amount numeric(14,2) not null check (amount > 0),
  withdrawn_on date not null,
  notes text, document_path text,
  created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table partner_loans (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  member_id uuid not null references business_members(id),
  amount numeric(14,2) not null check (amount > 0),
  direction text not null check (direction in ('to_business','repayment_to_partner')),
  loan_date date not null,
  interest_rate numeric(5,2),
  notes text, document_path text,
  created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table expense_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  name text not null,
  unique (business_id, name)
);
create table transactions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  source text not null default 'manual' check (source in ('gpay','phonepe','paytm','whatsapp','bank','cash','manual','unknown')),
  reference_id text,
  amount numeric(14,2) not null check (amount > 0),
  occurred_at timestamptz,
  status text not null default 'success',
  evidence_level text not null default 'screenshot_unverified' check (evidence_level in ('manual','screenshot_unverified','verified')),
  payer_name text, payee_name text, upi_id text,
  screenshot_sha256 text,
  created_at timestamptz not null default now()
);
-- Duplicate detection: same reference ID or same screenshot bytes in one business.
create unique index transactions_ref_uniq on transactions (business_id, reference_id) where reference_id is not null;
create unique index transactions_shot_uniq on transactions (business_id, screenshot_sha256) where screenshot_sha256 is not null;
create table expenses (
  id uuid primary key default gen_random_uuid(),
  expense_no bigint generated always as identity unique,
  business_id uuid not null references businesses(id),
  description text not null,
  category_id uuid references expense_categories(id),
  amount numeric(14,2) not null check (amount > 0),
  expense_date date not null,
  notes text,
  transaction_id uuid references transactions(id),
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index on expenses (business_id, expense_date desc);
create table expense_allocations (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references expenses(id),
  member_id uuid not null references business_members(id),
  percent numeric(7,4) not null check (percent >= 0 and percent <= 100),
  amount numeric(14,2) not null check (amount >= 0),
  unique (expense_id, member_id)
);
create table payments (  -- who actually paid, separate from who bears the cost
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  expense_id uuid not null references expenses(id),
  paid_by_member uuid not null references business_members(id),
  amount numeric(14,2) not null check (amount > 0),
  paid_at timestamptz not null default now(),
  transaction_id uuid references transactions(id)
);
create table receipts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  expense_id uuid references expenses(id),
  storage_path text not null,
  sha256 text, mime_type text,
  uploaded_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create table settlements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  from_member uuid not null references business_members(id),
  to_member uuid not null references business_members(id),
  amount numeric(14,2) not null check (amount > 0),
  settled_on date not null,
  method text, reference text, proof_path text,
  created_by uuid references auth.users(id), created_at timestamptz not null default now(),
  check (from_member <> to_member)
);
create table profit_distributions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  period_start date not null, period_end date not null,
  total numeric(14,2) not null check (total >= 0),
  shares jsonb not null,  -- configurable per distribution, never assumed equal to ownership
  created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table journal_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  entry_date date not null,
  memo text,
  source_table text, source_id uuid,
  reverses_entry_id uuid references journal_entries(id),
  created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references journal_entries(id),
  account text not null,
  member_id uuid references business_members(id),
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  check ((debit = 0) <> (credit = 0))
);
create table audit_logs (
  id bigint generated always as identity primary key,
  business_id uuid,
  actor uuid,
  table_name text not null,
  row_id uuid,
  action text not null,
  new_data jsonb,
  at timestamptz not null default now()
);
create table notification_outbox (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id),
  expense_id uuid not null references expenses(id),
  recipient_member uuid not null references business_members(id),
  recipient_email text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  unique (expense_id, recipient_member)  -- duplicate prevention
);
create index on notification_outbox (status, next_attempt_at);
create table email_delivery_logs (
  id bigint generated always as identity primary key,
  outbox_id uuid not null references notification_outbox(id),
  attempted_at timestamptz not null default now(),
  provider_id text, status text not null, error text
);

-- Helper used by RLS and RPCs
create function is_member(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from business_members where business_id = b and user_id = auth.uid() and is_active)
$$;

-- Profiles are created automatically for every new auth user
create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, email, full_name) values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name',''));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- Posted financial records are immutable. Corrections are made with reversal entries.
create function forbid_change() returns trigger language plpgsql as $$
begin raise exception '% rows are immutable; post a reversal instead', tg_table_name; end $$;
create trigger no_change before update or delete on expenses for each row execute function forbid_change();
create trigger no_change before update or delete on expense_allocations for each row execute function forbid_change();
create trigger no_change before update or delete on payments for each row execute function forbid_change();
create trigger no_change before update or delete on settlements for each row execute function forbid_change();
create trigger no_change before update or delete on capital_contributions for each row execute function forbid_change();
create trigger no_change before update or delete on capital_withdrawals for each row execute function forbid_change();
create trigger no_change before update or delete on partner_loans for each row execute function forbid_change();
create trigger no_change before update or delete on journal_entries for each row execute function forbid_change();
create trigger no_change before update or delete on journal_lines for each row execute function forbid_change();
create trigger no_change before update or delete on audit_logs for each row execute function forbid_change();

-- Audit log on every financial insert
create function audit_row() returns trigger language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new);
begin
  insert into audit_logs(business_id, actor, table_name, row_id, action, new_data)
  values (nullif(r->>'business_id','')::uuid, auth.uid(), tg_table_name, (r->>'id')::uuid, tg_op, r);
  return new;
end $$;
create trigger audit after insert on expenses for each row execute function audit_row();
create trigger audit after insert on expense_allocations for each row execute function audit_row();
create trigger audit after insert on payments for each row execute function audit_row();
create trigger audit after insert on settlements for each row execute function audit_row();
create trigger audit after insert on capital_contributions for each row execute function audit_row();
create trigger audit after insert on capital_withdrawals for each row execute function audit_row();
create trigger audit after insert on partner_loans for each row execute function audit_row();
create trigger audit after insert on ownership_periods for each row execute function audit_row();
create trigger audit after insert on profit_distributions for each row execute function audit_row();
create trigger audit after insert on transactions for each row execute function audit_row();

-- Integrity: journals balance, allocations total 100% and the full amount
create function check_journal_balanced() returns trigger language plpgsql as $$
begin
  if (select coalesce(sum(debit),0) - coalesce(sum(credit),0) from journal_lines where entry_id = new.entry_id) <> 0 then
    raise exception 'Journal entry % is not balanced', new.entry_id;
  end if;
  return null;
end $$;
create constraint trigger journal_balanced after insert on journal_lines
  deferrable initially deferred for each row execute function check_journal_balanced();

create function check_allocations() returns trigger language plpgsql as $$
declare pct numeric; amt numeric; tot numeric;
begin
  select coalesce(sum(percent),0), coalesce(sum(amount),0) into pct, amt from expense_allocations where expense_id = new.expense_id;
  select amount into tot from expenses where id = new.expense_id;
  if pct <> 100 or amt <> tot then raise exception 'Allocations for expense % must total 100%% and the full amount', new.expense_id; end if;
  return null;
end $$;
create constraint trigger allocations_total after insert on expense_allocations
  deferrable initially deferred for each row execute function check_allocations();

-- Net balance per partner: positive = is owed, negative = owes
create view partner_balances with (security_invoker = true) as
select m.business_id, m.id as member_id,
  coalesce((select sum(amount) from payments p where p.paid_by_member = m.id), 0)
  - coalesce((select sum(amount) from expense_allocations a where a.member_id = m.id), 0)
  + coalesce((select sum(amount) from settlements s where s.from_member = m.id), 0)
  - coalesce((select sum(amount) from settlements s where s.to_member = m.id), 0) as net
from business_members m;
