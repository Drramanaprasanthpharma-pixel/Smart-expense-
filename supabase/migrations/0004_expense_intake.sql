-- Additive financial document intake. Existing financial records and tables are untouched.
create table if not exists public.expense_intake (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id),
  uploaded_by uuid not null references auth.users(id),
  document_type text not null check (document_type in ('upi','bank_transfer','invoice','cash_receipt')),
  storage_path text not null,
  original_filename text not null,
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf')),
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  status text not null default 'pending_ai_review' check (status in ('pending_ai_review','needs_user_review','approved','rejected','failed')),
  user_notes text,
  user_amount numeric(14,2) check (user_amount is null or user_amount > 0),
  user_transaction_date date,
  extracted_data jsonb not null default '{}'::jsonb,
  reviewed_data jsonb not null default '{}'::jsonb,
  approved_expense_id uuid references public.expenses(id),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);
create index if not exists expense_intake_business_created_idx on public.expense_intake (business_id, created_at desc);
alter table public.expense_intake enable row level security;
create policy "business members read intake" on public.expense_intake for select using (public.is_member(business_id));
create policy "members upload own intake" on public.expense_intake for insert with check (public.is_member(business_id) and uploaded_by = auth.uid());
create policy "uploader can update own pending intake" on public.expense_intake for update using (public.is_member(business_id) and uploaded_by = auth.uid() and status in ('pending_ai_review','needs_user_review')) with check (public.is_member(business_id) and uploaded_by = auth.uid());
