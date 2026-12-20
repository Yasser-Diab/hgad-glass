-- Return only the state needed by the authenticated master provisioning endpoint.
-- Never attach a Manager identity or transfer a factory login to another supplier.
create function app_private.glass_supply_login_state(in_actor uuid, in_email text, in_supplier text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  identity_id uuid;
  metadata jsonb;
  member app_private.glass_factory_members%rowtype;
begin
  if not exists (select 1 from app_private.glass_factory_master m join public.users u on u.auth_user_id=m.auth_user_id
    where m.auth_user_id=in_actor and u.role='admin' and u.is_active) or app_private.glass_is_factory_identity(in_actor)
  then raise exception 'GLASS_MASTER_REQUIRED' using errcode='42501'; end if;
  if not exists(select 1 from public.suppliers where id::text=in_supplier)
  then return jsonb_build_object('state','missing_supplier'); end if;
  select id,raw_app_meta_data into identity_id,metadata from auth.users where lower(email)=lower(trim(in_email));
  if not found then return jsonb_build_object('state','new'); end if;
  if metadata->>'glass_factory_only' is distinct from 'true'
    or exists(select 1 from public.users where auth_user_id=identity_id)
  then return jsonb_build_object('state','email_in_use'); end if;
  select * into member from app_private.glass_factory_members where auth_user_id=identity_id;
  if found then
    return jsonb_build_object('state',case when member.supplier_id<>in_supplier then 'another_supplier'
      when member.active then 'already_active' else 'disabled' end);
  end if;
  if metadata->>'supply_supplier' = in_supplier and metadata->>'supply_master' = in_actor::text then
    return jsonb_build_object('state','pending','id',identity_id);
  end if;
  return jsonb_build_object('state','email_in_use');
end;
$$;
create function public.glass_supply_login_state(in_actor uuid, in_email text, in_supplier text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select app_private.glass_supply_login_state(in_actor,in_email,in_supplier);
$$;
revoke all on function public.glass_supply_login_state(uuid,text,text),app_private.glass_supply_login_state(uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.glass_supply_login_state(uuid,text,text),app_private.glass_supply_login_state(uuid,text,text)
  to service_role;

-- One invalidation per order, not per piece. Private Supply orders never reach Manager.
create function app_private.glass_notify_label_issue()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform app_private.glass_signal_logistics();
  return null;
end;
$$;
revoke all on function app_private.glass_notify_label_issue() from public,anon,authenticated;
create trigger glass_label_issue_sync after insert or update of serial on app_private.manufacturing_label_orders
  for each row when (new.order_id not like 'F:%') execute function app_private.glass_notify_label_issue();
notify pgrst,'reload schema';
