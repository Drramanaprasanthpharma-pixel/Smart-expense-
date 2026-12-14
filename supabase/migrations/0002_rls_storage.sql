-- Row level security: membership based. Financial writes go through RPCs or member-checked inserts.
do $$ declare t text; begin
  foreach t in array array['businesses','profiles','business_members','partner_security_settings','ownership_periods',
    'capital_contributions','capital_withdrawals','partner_loans','expense_categories','transactions','expenses',
    'expense_allocations','payments','receipts','settlements','profit_distributions','journal_entries','journal_lines',
    'audit_logs','notification_outbox','email_delivery_logs'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

create policy "see own profile and co-partners" on profiles for select using (
  id = auth.uid() or exists (select 1 from business_members a join business_members b on a.business_id = b.business_id
    where a.user_id = auth.uid() and a.is_active and b.user_id = profiles.id));
create policy "update own profile" on profiles for update using (id = auth.uid()) with check (id = auth.uid());

create policy "members see business" on businesses for select using (is_member(id));
create policy "members see members" on business_members for select using (is_member(business_id));

-- Read access for every business table
do $$ declare t text; begin
  foreach t in array array['ownership_periods','capital_contributions','capital_withdrawals','partner_loans',
    'expense_categories','transactions','expenses','payments','receipts','settlements','profit_distributions',
    'journal_entries','audit_logs','notification_outbox'] loop
    execute format('create policy "members read" on %I for select using (is_member(business_id))', t);
  end loop;
end $$;
create policy "members read" on expense_allocations for select using (exists (select 1 from expenses e where e.id = expense_id and is_member(e.business_id)));
create policy "members read" on journal_lines for select using (exists (select 1 from journal_entries j where j.id = entry_id and is_member(j.business_id)));
create policy "members read" on email_delivery_logs for select using (exists (select 1 from notification_outbox o where o.id = outbox_id and is_member(o.business_id)));

-- Direct inserts for records that need no multi-table logic. Expenses use save_expense().
create policy "members add contributions" on capital_contributions for insert with check (is_member(business_id) and created_by = auth.uid());
create policy "members add withdrawals" on capital_withdrawals for insert with check (is_member(business_id) and created_by = auth.uid());
create policy "members add loans" on partner_loans for insert with check (is_member(business_id) and created_by = auth.uid());
create policy "members add settlements" on settlements for insert with check (is_member(business_id) and created_by = auth.uid());
create policy "members add categories" on expense_categories for insert with check (is_member(business_id));
create policy "members add receipts" on receipts for insert with check (is_member(business_id) and uploaded_by = auth.uid());
create policy "members add distributions" on profit_distributions for insert with check (is_member(business_id) and created_by = auth.uid());

-- Private screenshot bucket. Files live under <business_id>/<file>.
insert into storage.buckets (id, name, public) values ('screenshots', 'screenshots', false) on conflict do nothing;
create policy "members read screenshots" on storage.objects for select
  using (bucket_id = 'screenshots' and is_member(((storage.foldername(name))[1])::uuid));
create policy "members upload screenshots" on storage.objects for insert
  with check (bucket_id = 'screenshots' and is_member(((storage.foldername(name))[1])::uuid));
