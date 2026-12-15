-- Add immutable audit events for document review edits and status changes.
create table if not exists public.expense_intake_audit (
  id bigint generated always as identity primary key,
  intake_id uuid not null references public.expense_intake(id),
  business_id uuid not null references public.businesses(id),
  actor uuid not null references auth.users(id),
  action text not null check (action in ('uploaded','ocr_saved','review_saved','approved','rejected')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists expense_intake_audit_business_idx on public.expense_intake_audit(business_id,created_at desc);
alter table public.expense_intake_audit enable row level security;
create policy "business members read intake audit" on public.expense_intake_audit
  for select using (public.is_member(business_id));
create policy "member creates intake audit" on public.expense_intake_audit
  for insert with check (public.is_member(business_id) and actor = auth.uid());
revoke update, delete on public.expense_intake_audit from authenticated, anon;
grant select, insert on public.expense_intake_audit to authenticated;
