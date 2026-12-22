-- Supply team administration. Never use a request's supplier ID as proof of access.
create function app_private.glass_require_team_manager(in_actor uuid,in_supplier text)
returns void language plpgsql stable set search_path='' as $$
begin
  if exists (select 1 from app_private.glass_factory_members
    where auth_user_id=in_actor and supplier_id=in_supplier and active and role='manager') then return; end if;
  if not exists (select 1 from app_private.glass_factory_master m join public.users u on u.auth_user_id = m.auth_user_id
    where m.auth_user_id = in_actor and u.is_active and u.role = 'admin') or app_private.glass_is_factory_identity(in_actor)
  then raise exception 'GLASS_MASTER_REQUIRED' using errcode = '42501'; end if;
end;
$$;
revoke all on function app_private.glass_require_team_manager(uuid,text) from public,anon,authenticated,service_role;

create or replace function app_private.glass_factory_staff(in_supplier text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare members jsonb; factory text;
begin
  select supplier_id into factory from app_private.glass_factory_members
    where auth_user_id=auth.uid() and active and role='manager';
  if found then
    if in_supplier is not null and in_supplier<>factory then
      raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
    in_supplier := factory;
  else
    perform app_private.glass_require_master();
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',m.auth_user_id,'name',m.display_name,'email',u.email,
    'supplier_id',m.supplier_id,'role',m.role,'active',m.active) order by m.display_name),'[]'::jsonb)
  into members from app_private.glass_factory_members m join auth.users u on u.id = m.auth_user_id
  where in_supplier is null or m.supplier_id = in_supplier;
  return members;
end;
$$;

create or replace function app_private.glass_manage_factory_member(in_auth_id uuid, in_role text, in_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare factory text;
begin
  select supplier_id into factory from app_private.glass_factory_members where auth_user_id=in_auth_id;
  if not found or in_auth_id=auth.uid() then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  perform app_private.glass_require_team_manager(auth.uid(),factory);
  -- Recheck after serialization so two managers cannot concurrently disable each other.
  perform pg_advisory_xact_lock(hashtextextended('glass-team:'||factory,0));
  perform app_private.glass_require_team_manager(auth.uid(),factory);
  if coalesce(in_role,'') not in ('manager','production','dispatch') or in_active is null then
    raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
  update app_private.glass_factory_members set role = in_role, active = in_active where auth_user_id = in_auth_id and supplier_id=factory;
  if not found then raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
end;
$$;

-- Login lookup and provisioning remain service-only. The Edge Function supplies
-- the caller ID from Auth, never from the submitted JSON.
create or replace function app_private.glass_supply_login_state(in_actor uuid, in_email text, in_supplier text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  identity_id uuid;
  metadata jsonb;
  member app_private.glass_factory_members%rowtype;
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  if not exists(select 1 from public.suppliers where id::text=in_supplier)
  then return jsonb_build_object('state','missing_supplier'); end if;
  select id,raw_app_meta_data into identity_id,metadata from auth.users where lower(email)=lower(trim(in_email));
  if not found then return jsonb_build_object('state','new'); end if;
  if metadata->>'glass_factory_only' is distinct from 'true'
    or exists(select 1 from public.users where auth_user_id=identity_id)
  then return jsonb_build_object('state','email_in_use'); end if;
  select * into member from app_private.glass_factory_members where auth_user_id=identity_id;
  if found then
    return jsonb_build_object('state',case when member.supplier_id<>in_supplier then
        case when app_private.glass_is_factory_identity(in_actor) then 'email_in_use' else 'another_supplier' end
      when member.active then 'already_active' else 'disabled' end);
  end if;
  if metadata->>'supply_supplier' = in_supplier and metadata->>'supply_master' = in_actor::text then
    return jsonb_build_object('state','pending','id',identity_id);
  end if;
  return jsonb_build_object('state','email_in_use');
end;
$$;

create or replace function app_private.glass_provision_factory_member(in_actor uuid,in_auth_id uuid,in_supplier text,in_name text,in_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  if nullif(trim(in_name),'') is null or length(in_name) > 160 or coalesce(in_role,'') not in ('manager','production','dispatch')
    or not exists(select 1 from public.suppliers where id::text = in_supplier)
    or not exists(select 1 from auth.users where id = in_auth_id and raw_app_meta_data ->> 'glass_factory_only' = 'true'
        and raw_app_meta_data->>'supply_supplier'=in_supplier and raw_app_meta_data->>'supply_master'=in_actor::text)
    or exists(select 1 from public.users where auth_user_id = in_auth_id)
  then raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
  insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role)
    values(in_auth_id,in_supplier,trim(in_name),in_role);
end;
$$;

-- A reset is allowed for an assigned Supply identity only, never a Manager login.
create function app_private.glass_supply_reset_allowed(in_actor uuid,in_supplier text,in_target uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  return in_actor<>in_target and exists (
    select 1 from app_private.glass_factory_members m join auth.users u on u.id=m.auth_user_id
    where m.auth_user_id=in_target and m.supplier_id=in_supplier
      and u.raw_app_meta_data->>'glass_factory_only'='true'
      and u.raw_app_meta_data->>'supply_supplier'=in_supplier
      and not exists(select 1 from public.users where auth_user_id=in_target));
end;
$$;
create function public.glass_supply_reset_allowed(in_actor uuid,in_supplier text,in_target uuid)
returns boolean language sql stable security invoker set search_path='' as
$$ select app_private.glass_supply_reset_allowed(in_actor,in_supplier,in_target); $$;
revoke all on function public.glass_supply_reset_allowed(uuid,text,uuid),
  app_private.glass_supply_reset_allowed(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.glass_supply_reset_allowed(uuid,text,uuid),
  app_private.glass_supply_reset_allowed(uuid,text,uuid) to service_role;

create table app_private.glass_factory_settings(
  supplier_id text primary key,
  width_mm integer not null,
  height_mm integer not null,
  unit text not null check(unit in ('mm','cm')),
  revision integer not null default 1,
  check ((width_mm,height_mm) in ((100,50),(75,40),(60,35),(50,30)))
);
alter table app_private.glass_factory_settings enable row level security;
revoke all on app_private.glass_factory_settings from public,anon,authenticated;

create function app_private.glass_save_factory_settings(in_width integer,in_height integer,in_unit text,in_revision integer)
returns integer language plpgsql security definer set search_path='' as $$
declare factory text := app_private.glass_billing_supplier(); result integer;
begin
  if in_revision=0 then
    insert into app_private.glass_factory_settings(supplier_id,width_mm,height_mm,unit)
    values(factory,in_width,in_height,in_unit) on conflict do nothing returning revision into result;
  else
    update app_private.glass_factory_settings set width_mm=in_width,height_mm=in_height,unit=in_unit,revision=revision+1
      where supplier_id=factory and revision=in_revision returning revision into result;
  end if;
  if result is null then raise exception 'GLASS_SETTINGS_CONFLICT' using errcode='40001'; end if;
  return result;
end;
$$;
create function public.glass_save_factory_settings(in_width integer,in_height integer,in_unit text,in_revision integer)
returns integer language sql security invoker set search_path='' as
$$ select app_private.glass_save_factory_settings(in_width,in_height,in_unit,in_revision); $$;
revoke all on function public.glass_save_factory_settings(integer,integer,text,integer),
  app_private.glass_save_factory_settings(integer,integer,text,integer) from public,anon;
grant execute on function public.glass_save_factory_settings(integer,integer,text,integer),
  app_private.glass_save_factory_settings(integer,integer,text,integer) to authenticated;

-- One scalar on the existing poll; never include the staff list in the workspace.
create or replace function app_private.glass_supply_pulse()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_array(member.role,
    (select revision from app_private.glass_factory_settings where supplier_id=member.supplier_id),
    (select max(updated_at) from app_private.glass_factory_jobs where supplier_id = member.supplier_id),
    (select max(dispatched_at) from app_private.glass_shipments where supplier_id = member.supplier_id),
    (select max(created_at) from app_private.glass_factory_notifications where supplier_id = member.supplier_id),
    (select count(*) from app_private.glass_factory_customers where supplier_id = member.supplier_id),
    case when member.role='manager' then (select max(updated_at) from app_private.glass_factory_customers where supplier_id=member.supplier_id) end,
    case when member.role='manager' then (select max(updated_at) from app_private.glass_factory_payments where supplier_id=member.supplier_id) end,
    case when member.role='manager' then (select max(updated_at) from app_private.glass_hgad_charges where supplier_id=member.supplier_id) end);
end;
$$;

create or replace function app_private.glass_supply_workspace()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_object('pulse',app_private.glass_supply_pulse(),
    'profile',jsonb_build_object('id',member.auth_user_id,'name',member.display_name,'role',member.role,
      'supplierId',member.supplier_id,
      'ticketDefaults',(select jsonb_build_object('widthMm',width_mm,'heightMm',height_mm,'measurementUnit',unit,'revision',revision)
        from app_private.glass_factory_settings where supplier_id=member.supplier_id),
      'supplier',(select name from public.suppliers where id::text=member.supplier_id)),
    'customers',case when member.role='manager' then coalesce((select jsonb_agg(to_jsonb(c) order by c.name) from (select id,name,is_hgad
      from app_private.glass_factory_customers where supplier_id=member.supplier_id) c),'[]'::jsonb) else '[]'::jsonb end,
    'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by j.updated_at desc) from (
      select id,order_no as "orderNo",case when j.order_id is null then j.customer else 'HGAD' end as customer,
        case when j.order_id is null then j.beneficiary else j.customer end as beneficiary,j.project,
        case when j.order_id is not null and not exists (select 1 from public.glass_orders o where o.id::text=j.order_id
          and o.supplier_id::text=j.supplier_id and o.status not in ('cancelled','draft','pricing')) then 'withdrawn' else j.state end as state,
        j.updated_at from app_private.glass_factory_jobs j
      where j.supplier_id=member.supplier_id order by j.updated_at desc limit 250) j),'[]'::jsonb),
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
