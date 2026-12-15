-- AI-assisted expense intake v1. Additive only: existing financial records are untouched.
create table if not exists public.expense_intakes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id),
  source_type text not null check (source_type in ('upi_screenshot','bank_transfer','invoice','cash_receipt')),
  storage_path text not null,
  original_filename text not null,
  mime_type text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  review_status text not null default 'needs_review' check (review_status in ('needs_review','approved','rejected')),
  extracted_data jsonb not null default '{}'::jsonb,
  amount numeric(14,2),
  expense_date date,
  merchant_or_payee text,
  purpose text,
  category_suggestion text,
  allocation_mode text not null default 'custom' check (allocation_mode = 'custom'),
  allocation_draft jsonb not null default '[]'::jsonb,
  ai_status text not null default 'not_configured' check (ai_status in ('not_configured','pending','completed','failed','manual_review')),
  ai_notes text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);
create index if not exists expense_intakes_business_status_idx
  on public.expense_intakes (business_id, review_status, created_at desc);
alter table public.expense_intakes enable row level security;
drop policy if exists "members read expense intakes" on public.expense_intakes;
create policy "members read expense intakes" on public.expense_intakes
  for select using (public.is_member(business_id));
drop policy if exists "members add own expense intakes" on public.expense_intakes;
create policy "members add own expense intakes" on public.expense_intakes
  for insert with check (public.is_member(business_id) and uploaded_by = auth.uid());
drop policy if exists "members update own pending intakes" on public.expense_intakes;
create policy "members update own pending intakes" on public.expense_intakes
  for update using (public.is_member(business_id) and uploaded_by = auth.uid() and review_status = 'needs_review')
  with check (public.is_member(business_id) and uploaded_by = auth.uid());
