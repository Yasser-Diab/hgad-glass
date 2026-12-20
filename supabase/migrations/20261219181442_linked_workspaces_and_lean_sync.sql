-- Short-lived invalidation journal. A missed or oversized range forces the old
-- full loader; an unchanged revision never sends order or line data.
create table app_private.glass_sync_changes (
  revision bigint primary key,
  scopes text[] not null,
  order_ids text[] not null,
  requires_full boolean not null default false
);
alter table app_private.glass_sync_changes enable row level security;
revoke all on app_private.glass_sync_changes from public,anon,authenticated;

create function app_private.glass_record_changes()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  key_col text;
  inputs text;
  keys text[] := '{}'::text[];
  rev bigint;
begin
  if tg_table_name in ('glass_orders','glass_order_rows') then
    key_col := case when tg_table_name = 'glass_orders' then 'id' else 'order_id' end;
    inputs := case tg_op when 'INSERT' then format('select %I::text from sync_added',key_col)
      when 'DELETE' then format('select %I::text from sync_removed',key_col)
      else format('select %1$I::text from sync_added union select %1$I::text from sync_removed',key_col) end;
    execute 'select coalesce(array_agg(t.key),''{}''::text[]) from (select distinct key from (' || inputs || ') source(key) where key is not null limit 201) t'
      into keys;
    if cardinality(keys) = 0 then return null; end if;
  end if;
  update public.glass_sync_state set revision = revision + 1, updated_at = now() where id = true returning revision into rev;
  insert into app_private.glass_sync_changes(revision,scopes,order_ids,requires_full)
    values(rev,array[tg_table_name::text],case when cardinality(keys) > 200 then '{}'::text[] else keys end,cardinality(keys) > 200);
  delete from app_private.glass_sync_changes where revision <= rev - 512;
  return null;
end;
$$;
revoke all on function app_private.glass_record_changes() from public,anon,authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['glass_orders','glass_order_rows','customers','suppliers','supplier_payments','learned_options','app_settings'] loop
    if tbl in ('glass_orders','glass_order_rows') then
      execute format('drop trigger if exists %I on public.%I','glass_sync_state_after_' || replace(tbl,'glass_',''),tbl);
      execute format('create trigger glass_sync_v2_insert after insert on public.%I referencing new table as sync_added for each statement execute function app_private.glass_record_changes()',tbl);
      execute format('create trigger glass_sync_v2_update after update on public.%I referencing old table as sync_removed new table as sync_added for each statement execute function app_private.glass_record_changes()',tbl);
      execute format('create trigger glass_sync_v2_delete after delete on public.%I referencing old table as sync_removed for each statement execute function app_private.glass_record_changes()',tbl);
    else
      execute format('drop trigger if exists %I on public.%I','glass_sync_state_after_' || tbl,tbl);
      execute format('create trigger glass_sync_v2_directory after insert or update or delete on public.%I for each statement execute function app_private.glass_record_changes()',tbl);
    end if;
  end loop;
end;
$$;

create or replace function app_private.glass_signal_logistics()
returns void language sql set search_path = '' as $$
  with bumped as (update public.glass_sync_state set revision = revision + 1, updated_at = now() where id = true returning revision)
  insert into app_private.glass_sync_changes(revision,scopes,order_ids)
  select revision,array['logistics']::text[],'{}'::text[] from bumped;
$$;

create function app_private.glass_sync_delta(in_since bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  rev bigint;
  keys text[];
  changed_scopes text[];
  as_admin boolean;
  scope_logistics boolean;
begin
  perform app_private.glass_require_internal();
  select revision into rev from public.glass_sync_state where id = true;
  if in_since is null or in_since < 0 or in_since > rev or rev - in_since > 512
    or (select count(*) from app_private.glass_sync_changes where revision > in_since and revision <= rev and not requires_full) <> rev - in_since then
    return jsonb_build_object('revision',rev,'full',true);
  end if;
  select coalesce(array_agg(distinct identifier),'{}'::text[]) into keys
  from app_private.glass_sync_changes change cross join lateral unnest(change.order_ids) identifier where change.revision > in_since;
  if cardinality(keys) > 200 then return jsonb_build_object('revision',rev,'full',true); end if;
  select coalesce(array_agg(distinct kind),'{}'::text[]) into changed_scopes
  from app_private.glass_sync_changes change cross join lateral unnest(change.scopes) kind where change.revision > in_since;
  if cardinality(changed_scopes) = 0 then return jsonb_build_object('revision',rev); end if;
  as_admin := (select app_private.current_user_can_view_costs());
  scope_logistics := 'logistics' = any(changed_scopes);
  return jsonb_build_object('revision',rev,'scopes',changed_scopes,'keys',keys,
    'orders',coalesce((select jsonb_agg(case when as_admin then to_jsonb(o) else to_jsonb(o) || jsonb_build_object(
      'totals', (coalesce(o.totals,'{}'::jsonb) - array['supplierCost','supplier_cost','calculatedSupplierCost','calculated_supplier_cost',
        'supplierLumpSumCost','supplier_lump_sum_cost','supplierCostSource','supplier_cost_source']) || '{"supplierCost":0,"supplier_cost":0}'::jsonb,
      'supplier_lump_sum_cost',null) end) from public.glass_orders o where o.id::text = any(keys)), '[]'::jsonb),
    'rows',coalesce((select jsonb_agg(case when as_admin then to_jsonb(r) else to_jsonb(r) || jsonb_build_object(
      'supplier_unit_price',0,'supplier_material_unit_price',0,'supplier_cost',0,'layers',(select coalesce(jsonb_agg(
        (value - 'supplierUnitPrice' - 'supplier_unit_price') || '{"supplierUnitPrice":0,"supplier_unit_price":0}'::jsonb order by pos),'[]'::jsonb)
        from jsonb_array_elements(coalesce(r.layers,'[]'::jsonb)) with ordinality layer(value,pos))) end order by r.order_id,r.line_no,r.id)
      from public.glass_order_rows r where r.order_id::text = any(keys) and r.deleted_at is null), '[]'::jsonb),
    'logistics',case when scope_logistics or cardinality(keys) > 0 then app_private.glass_order_logistics(case when scope_logistics then null else keys end) else '[]'::jsonb end);
end;
$$;

create function public.glass_sync_delta(in_since bigint)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select app_private.glass_sync_delta(in_since);
$$;

create function app_private.glass_supply_master_profile()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app_private.glass_require_master();
  return jsonb_build_object('id',auth.uid(),'role','master','name',(select display_name from public.users where auth_user_id = auth.uid() limit 1));
end;
$$;
create function public.glass_supply_master_profile()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select app_private.glass_supply_master_profile();
$$;

-- Bootstrap each installation separately with the approved Auth UUID using
-- public.glass_set_factory_master(uuid) as service_role. No personal identity
-- is distributed in source or automatically trusted on a new installation.

create index glass_shipments_supplier_date on app_private.glass_shipments(supplier_id, dispatched_at desc);
create index glass_factory_members_supplier on app_private.glass_factory_members(supplier_id) where active;

create function app_private.glass_supply_pulse()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_array(member.role,
    (select max(updated_at) from app_private.glass_factory_jobs where supplier_id = member.supplier_id),
    (select max(dispatched_at) from app_private.glass_shipments where supplier_id = member.supplier_id),
    (select max(created_at) from app_private.glass_factory_notifications where supplier_id = member.supplier_id),
    (select count(*) from app_private.glass_factory_customers where supplier_id = member.supplier_id));
end;
$$;
create function public.glass_supply_pulse()
returns jsonb language sql stable security invoker set search_path = '' as $$ select app_private.glass_supply_pulse(); $$;

create function app_private.glass_supply_job(in_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare job app_private.glass_factory_jobs%rowtype;
  current_order public.glass_orders%rowtype;
  changed boolean := false;
  withdrawn boolean := false;
  order_key text;
begin
  select * into job from app_private.glass_factory_jobs where id = in_job;
  if not found or not app_private.glass_can_use_factory(job.supplier_id) then
    raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  order_key := coalesce(job.order_id,'F:' || job.id::text);
  withdrawn := job.state = 'withdrawn';
  if job.order_id is not null then
    select * into current_order from public.glass_orders where id::text = job.order_id;
    withdrawn := withdrawn or not found or current_order.supplier_id::text is distinct from job.supplier_id or current_order.status = 'cancelled';
    changed := not withdrawn and job.specification is distinct from app_private.manufacturing_specification(current_order.id);
  end if;
  return jsonb_build_object('id',job.id,'orderNo',job.order_no,'project',job.project,'customer',job.customer,
    'state',case when withdrawn then 'withdrawn' else job.state end,'revision',job.revision,'changed',changed,
    'own',job.order_id is null,'details',case when withdrawn then '[]'::jsonb else job.details end,
    'pieces',(select count(*) from app_private.manufacturing_piece_labels where order_id = order_key and voided_at is null),
    'loaded',(select count(*) from app_private.manufacturing_piece_labels l join app_private.glass_shipment_pieces s on s.piece_id=l.id
      where l.order_id=order_key and l.voided_at is null),
    'orderCode',case when not withdrawn then (select app_private.glass_scan_code('O',serial) from app_private.manufacturing_label_orders where order_id=order_key) end);
end;
$$;
create function public.glass_supply_job(in_job uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$ select app_private.glass_supply_job(in_job); $$;

create function app_private.glass_supply_workspace()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_object('pulse',app_private.glass_supply_pulse(),
    'profile',jsonb_build_object('id',member.auth_user_id,'name',member.display_name,'role',member.role,
      'supplier',(select name from public.suppliers where id::text=member.supplier_id)),
    'customers',case when member.role='manager' then coalesce((select jsonb_agg(to_jsonb(c) order by c.name) from (select id,name
      from app_private.glass_factory_customers where supplier_id=member.supplier_id) c),'[]'::jsonb) else '[]'::jsonb end,
    'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by j.updated_at desc) from (
      select id,order_no as "orderNo",customer,project,state,updated_at from app_private.glass_factory_jobs
      where supplier_id=member.supplier_id order by updated_at desc limit 250) j),'[]'::jsonb),
    'notifications',coalesce((select jsonb_agg(to_jsonb(n) order by n.date desc) from (
      select notice.id,notice.job_id as "jobId",job.order_no as "orderNo",notice.event,notice.created_at as date,seen.notification_id is not null as read
      from app_private.glass_factory_notifications notice join app_private.glass_factory_jobs job on job.id=notice.job_id and job.supplier_id=notice.supplier_id
      left join app_private.glass_factory_notification_reads seen on seen.notification_id=notice.id and seen.auth_user_id=member.auth_user_id
      where notice.supplier_id=member.supplier_id order by notice.created_at desc limit 200) n),'[]'::jsonb),
    'shipments',case when member.role in ('manager','dispatch') then coalesce((select jsonb_agg(to_jsonb(s) order by s."dispatchedAt" desc) from (
      select app_private.glass_scan_code('S',serial) code,vehicle,dispatched_at as "dispatchedAt",jsonb_array_length(manifest) as count
      from app_private.glass_shipments where supplier_id=member.supplier_id order by dispatched_at desc limit 100) s),'[]'::jsonb) else '[]'::jsonb end);
end;
$$;
create function public.glass_supply_workspace()
returns jsonb language sql stable security invoker set search_path = '' as $$ select app_private.glass_supply_workspace(); $$;

-- The Manager client receives shipments; loading requires a supplier account.
create function app_private.glass_require_supply_dispatch()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from app_private.glass_factory_members where auth_user_id=auth.uid() and active and role in ('manager','dispatch')) then
    raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app_private.glass_require_supply_dispatch() from public,anon,authenticated;
grant execute on function app_private.glass_require_supply_dispatch() to authenticated;

create or replace function public.glass_dispatch(in_batch uuid,in_vehicle text,in_codes text[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  perform app_private.glass_require_supply_dispatch();
  return app_private.glass_dispatch(in_batch,in_vehicle,in_codes);
end;
$$;
create or replace function public.glass_resolve_scan(in_code text,in_mode text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  if in_mode = 'load' then perform app_private.glass_require_supply_dispatch(); end if;
  return app_private.glass_resolve_scan(in_code,in_mode);
end;
$$;

do $$
declare scope text; signature text;
begin
  foreach scope in array array['public','app_private'] loop
    foreach signature in array array['glass_sync_delta(bigint)','glass_supply_master_profile()','glass_supply_pulse()','glass_supply_job(uuid)','glass_supply_workspace()'] loop
      execute format('revoke all on function %I.%s from public,anon,authenticated',scope,signature);
      execute format('grant execute on function %I.%s to authenticated',scope,signature);
    end loop;
  end loop;
end;
$$;
notify pgrst, 'reload schema';
