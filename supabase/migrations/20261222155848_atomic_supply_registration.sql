-- Auth can insert its row before applying the administrator's app_metadata.
-- In that order the legacy Manager trigger creates an unused profile first.
-- Keep that row intact; never treat an active, privileged or used login as Supply.
create function app_private.glass_supply_identity_ok(in_auth_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from auth.users a
    where a.id=in_auth_id and a.raw_app_meta_data->>'glass_factory_only'='true'
      and not exists(select 1 from app_private.glass_factory_master where auth_user_id=a.id)
      and not exists (
        select 1 from public.users u where u.auth_user_id=a.id and (
          u.is_active is false and u.role='user' and u.can_view_costs is false
          and u.last_login_at is null and lower(u.email)=lower(a.email)
          and left(u.username,-9)=split_part(a.email,'@',1)
          and (
            right(u.username,9)='-'||left(a.id::text,8)
            -- Before this migration an Auth recreation could relink an older
            -- generated profile. Accept it only for an already assigned member.
            or (right(u.username,9) ~ '^-[a-f0-9]{8}$' and exists(
              select 1 from app_private.glass_factory_members m where m.auth_user_id=a.id
                and m.supplier_id=a.raw_app_meta_data->>'supply_supplier'))
          )
        ) is not true
      )
  );
$$;
revoke all on function app_private.glass_supply_identity_ok(uuid) from public,anon,authenticated,service_role;

create or replace function app_private.glass_supply_login_state(in_actor uuid, in_email text, in_supplier text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  identity_id uuid;
  metadata jsonb;
  member app_private.glass_factory_members%rowtype;
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  if not exists(select 1 from public.suppliers where id::text=in_supplier)
  then return jsonb_build_object('state','missing_supplier'); end if;
  select id,raw_app_meta_data into identity_id,metadata from auth.users where lower(email)=lower(trim(in_email));
  if not found then
    -- Do not let the Auth signup trigger bind a pre-existing Manager profile by email.
    if exists(select 1 from public.users where lower(email)=lower(trim(in_email))) then
      return jsonb_build_object('state','email_in_use');
    end if;
    return jsonb_build_object('state','new');
  end if;
  if not app_private.glass_supply_identity_ok(identity_id) then
    return jsonb_build_object('state','email_in_use');
  end if;
  select * into member from app_private.glass_factory_members where auth_user_id=identity_id;
  if found then
    return jsonb_build_object('state',case when member.supplier_id<>in_supplier then
        case when app_private.glass_is_factory_identity(in_actor) then 'email_in_use' else 'another_supplier' end
      when member.active then 'already_active' else 'disabled' end);
  end if;
  if metadata->>'supply_supplier'=in_supplier and metadata->>'supply_master'=in_actor::text then
    return jsonb_build_object('state','pending','id',identity_id);
  end if;
  return jsonb_build_object('state','email_in_use');
end;
$$;

create or replace function app_private.glass_provision_factory_member(in_actor uuid,in_auth_id uuid,in_supplier text,in_name text,in_role text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  if nullif(trim(in_name),'') is null or length(in_name)>160 or coalesce(in_role,'') not in ('manager','production','dispatch')
    or not exists(select 1 from public.suppliers where id::text=in_supplier)
    or not app_private.glass_supply_identity_ok(in_auth_id)
    or not exists(select 1 from auth.users where id=in_auth_id
        and raw_app_meta_data->>'supply_supplier'=in_supplier and raw_app_meta_data->>'supply_master'=in_actor::text
        and (raw_app_meta_data->>'supply_initial_role' is null or raw_app_meta_data->>'supply_initial_role'=in_role))
  then raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode='22023'; end if;
  -- The request following Auth creation confirms the trigger's result. A
  -- retry must never change roles, transfer an identity or re-enable access.
  insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role)
    values(in_auth_id,in_supplier,trim(in_name),in_role) on conflict(auth_user_id) do nothing;
  if not found and not exists(select 1 from app_private.glass_factory_members
      where auth_user_id=in_auth_id and supplier_id=in_supplier and active and role=in_role and display_name=trim(in_name)) then
    raise exception 'GLASS_FACTORY_MEMBER_CONFLICT' using errcode='23505';
  end if;
end;
$$;

create or replace function app_private.glass_supply_reset_allowed(in_actor uuid,in_supplier text,in_target uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  perform app_private.glass_require_team_manager(in_actor,in_supplier);
  return in_actor<>in_target and app_private.glass_supply_identity_ok(in_target) and exists (
    select 1 from app_private.glass_factory_members m join auth.users u on u.id=m.auth_user_id
    where m.auth_user_id=in_target and m.supplier_id=in_supplier
      and u.raw_app_meta_data->>'supply_supplier'=in_supplier);
end;
$$;

-- Only the new admin endpoint supplies this server-owned registration marker.
-- Bind as part of the same Auth transaction, for both INSERT and late metadata.
-- Later profile/password edits must never replay the initial permissions.
create function app_private.glass_register_supply_login()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.raw_app_meta_data->>'supply_initial_role' is not null then
    return new;
  end if;
  perform app_private.glass_provision_factory_member(
    (new.raw_app_meta_data->>'supply_master')::uuid,new.id,new.raw_app_meta_data->>'supply_supplier',
    new.raw_app_meta_data->>'supply_initial_name',new.raw_app_meta_data->>'supply_initial_role');
  return new;
end;
$$;
revoke all on function app_private.glass_register_supply_login() from public,anon,authenticated,service_role;
create trigger glass_register_supply_login
after insert or update of raw_app_meta_data on auth.users
for each row when (new.raw_app_meta_data->>'glass_factory_only'='true'
  and new.raw_app_meta_data->>'supply_initial_role' is not null)
execute function app_private.glass_register_supply_login();
