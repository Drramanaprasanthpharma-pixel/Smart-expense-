\set ON_ERROR_STOP off
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','a@x.in','{"full_name":"Partner A"}'),
 ('00000000-0000-0000-0000-00000000000b','b@x.in','{"full_name":"Partner B"}'),
 ('00000000-0000-0000-0000-00000000000c','c@x.in','{"full_name":"Partner C"}');
select set_config('request.uid','00000000-0000-0000-0000-00000000000a',false);
select create_business('Test Co') as biz \gset
insert into business_members(business_id,user_id) values (:'biz','00000000-0000-0000-0000-00000000000b'),(:'biz','00000000-0000-0000-0000-00000000000c');
select id as ma from business_members where user_id='00000000-0000-0000-0000-00000000000a' \gset
select id as mb from business_members where user_id='00000000-0000-0000-0000-00000000000b' \gset
select id as mc from business_members where user_id='00000000-0000-0000-0000-00000000000c' \gset
update business_members set is_active=false where id=:'mc';

\echo '--- 1. A pays 10000, split 60/40 with B'
select save_expense(:'biz', jsonb_build_object('description','Raw material','amount',10000,'expense_date','2026-12-12','payer_member_id',:'ma',
 'allocations', jsonb_build_array(jsonb_build_object('member_id',:'ma','percent',60),jsonb_build_object('member_id',:'mb','percent',40)),
 'transaction', jsonb_build_object('source','gpay','reference_id','432109876543','payee_name','Murugan Traders'))) is not null as saved;
select p.full_name, b.net from partner_balances b join business_members m on m.id=b.member_id join profiles p on p.id=m.user_id where b.business_id=:'biz' order by 1;
\echo '--- 2. outbox: only B (C inactive, A is the recorder)'
select recipient_email, status from notification_outbox;
\echo '--- 3. duplicate reference must fail'
select save_expense(:'biz', jsonb_build_object('description','Again','amount',10000,'expense_date','2026-12-12','payer_member_id',:'ma',
 'allocations', jsonb_build_array(jsonb_build_object('member_id',:'ma','percent',100)),
 'transaction', jsonb_build_object('reference_id','432109876543')));
\echo '--- 4. allocations not 100 must fail'
select save_expense(:'biz', jsonb_build_object('description','Bad','amount',100,'expense_date','2026-12-12','payer_member_id',:'ma',
 'allocations', jsonb_build_array(jsonb_build_object('member_id',:'ma','percent',50))));
\echo '--- 5. settlement clears balance, no new expense'
insert into settlements(business_id,from_member,to_member,amount,settled_on,created_by) values (:'biz',:'mb',:'ma',4000,'2026-12-13','00000000-0000-0000-0000-00000000000a');
select sum(net) as total_net, max(abs(net)) as max_abs from partner_balances where business_id=:'biz' and member_id in (:'ma',:'mb');
select count(*) as expense_count from expenses;
\echo '--- 6. immutability'
update expenses set amount=1;
delete from journal_lines;
\echo '--- 7. unbalanced journal fails'
begin; with e as (insert into journal_entries(business_id,entry_date) values (:'biz','2026-12-12') returning id)
insert into journal_lines(entry_id,account,debit) select id,'x',5 from e; commit;
\echo '--- 8. ownership must total 100'
select record_ownership(:'biz','2026-01-01', jsonb_build_array(jsonb_build_object('member_id',:'ma','percent',60),jsonb_build_object('member_id',:'mb','percent',30)));
select record_ownership(:'biz','2026-01-01', jsonb_build_array(jsonb_build_object('member_id',:'ma','percent',60),jsonb_build_object('member_id',:'mb','percent',40)));
select count(*) as ownership_rows from ownership_periods;
\echo '--- audit rows'
select count(*) > 0 as audited from audit_logs;
