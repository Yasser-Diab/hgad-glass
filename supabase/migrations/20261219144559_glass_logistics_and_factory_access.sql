-- Shipment state is independent of the order's manually selected workflow status.
-- No receipt or order is backfilled. Existing quantities remain authoritative
-- until a new label is issued and its first receipt batch is confirmed.
create table app_private.glass_factory_members (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  supplier_id text not null,
  display_name text not null,
  role text not null check (role in ('manager', 'production', 'dispatch')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table app_private.glass_factory_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id text unique,
  supplier_id text not null,
  order_no text not null,
  own_serial bigint generated always as identity,
  project text not null default '',
  customer text not null default '',
  specification jsonb not null,
  details jsonb not null,
  state text not null default 'new' check (state in ('new','acknowledged','production','ready','dispatched','withdrawn')),
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);
create index glass_factory_jobs_supplier on app_private.glass_factory_jobs(supplier_id, updated_at desc);

create table app_private.glass_factory_customers (
  id uuid primary key default gen_random_uuid(),
  supplier_id text not null,
  name text not null check (length(name) between 1 and 160),
  unique (supplier_id, name)
);

create table app_private.glass_factory_notifications (
  id uuid primary key default gen_random_uuid(),
  supplier_id text not null,
  job_id uuid not null references app_private.glass_factory_jobs(id),
  event text not null,
  created_at timestamptz not null default now()
);
create index glass_factory_notifications_supplier on app_private.glass_factory_notifications(supplier_id, created_at desc);
create table app_private.glass_factory_notification_reads (
  notification_id uuid not null references app_private.glass_factory_notifications(id),
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key(notification_id, auth_user_id)
);

create table app_private.glass_shipments (
  id uuid primary key,
  serial bigint generated always as identity unique,
  supplier_id text not null,
  factory_only boolean not null default false,
  vehicle text not null,
  dispatched_by uuid not null,
  dispatched_at timestamptz not null default now(),
  manifest jsonb not null
);

create table app_private.glass_shipment_pieces (
  piece_id uuid primary key references app_private.manufacturing_piece_labels(id),
  shipment_id uuid not null references app_private.glass_shipments(id),
  receipt_state text check (receipt_state in ('received', 'damaged')),
  received_by uuid,
  received_at timestamptz,
  damage_note text
);
create index glass_shipment_pieces_shipment on app_private.glass_shipment_pieces(shipment_id);
create table app_private.glass_scan_receipt_batches (
  id uuid primary key,
  actor uuid not null,
  items jsonb not null,
  created_at timestamptz not null default now(),
  result jsonb
);

alter table app_private.manufacturing_piece_labels add column replacement_of uuid unique references app_private.manufacturing_piece_labels(id);
create table app_private.glass_piece_corrections (
  id uuid primary key,
  piece_id uuid not null references app_private.manufacturing_piece_labels(id),
  previous_state text not null,
  action text not null check(action in ('received','damaged','replace')),
  reason text not null,
  actor uuid not null,
  corrected_at timestamptz not null default now(),
  replacement_id uuid references app_private.manufacturing_piece_labels(id)
);

do $$
declare item text;
begin
  foreach item in array array['glass_factory_members','glass_factory_jobs','glass_factory_customers',
    'glass_factory_notifications','glass_factory_notification_reads','glass_shipments','glass_shipment_pieces','glass_scan_receipt_batches','glass_piece_corrections'] loop
    execute format('alter table app_private.%I enable row level security', item);
    execute format('revoke all on app_private.%I from public, anon, authenticated', item);
  end loop;
end;
$$;

create function app_private.glass_can_use_factory(in_supplier text, in_roles text[] default null)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app_private.glass_factory_members member
    where member.auth_user_id = (select auth.uid()) and member.active and member.supplier_id = in_supplier
      and (in_roles is null or member.role = any(in_roles)));
$$;

create function app_private.glass_require_internal()
returns void language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null or (select app_private.current_user_is_active()) is not true then
    raise exception 'GLASS_INTERNAL_REQUIRED' using errcode = '42501';
  end if;
end;
$$;

create function app_private.glass_current_scan_spec(in_order text)
returns jsonb language sql stable set search_path = '' as $$
  select case when left(in_order,2) = 'F:' then (
    select jsonb_build_object('own_job',job.id,'items',job.details,'supplier',job.supplier_id) from app_private.glass_factory_jobs job
    where 'F:' || job.id::text = in_order and job.order_id is null and job.state <> 'withdrawn'
  ) else (select app_private.manufacturing_specification(saved.id) from public.glass_orders saved where saved.id::text = in_order) end;
$$;

create function app_private.glass_scan_pieces(in_codes text[], in_mode text)
returns table (piece_id uuid, order_id text, supplier_id text, code text, width_mm numeric, height_mm numeric,
  order_no text, project text, glass_code text, shipment_id uuid, receipt_state text, state text, factory_only boolean)
language sql stable set search_path = '' as $$
  select label.id, label.order_id, coalesce(saved.supplier_id::text,own.supplier_id), app_private.glass_scan_code('P', label.serial),
    label.width_mm, label.height_mm, coalesce(saved.order_no,own.order_no), coalesce(saved.project,own.project),
    coalesce(nullif(panel.value ->> 'code', ''), nullif(item.code, ''), ''), piece.shipment_id, piece.receipt_state,
    case when label.voided_at is not null then 'voided'
      when own.id is not null and own.state not in ('ready','dispatched') then 'changed'
      when own.id is null and (saved.id is null or item.id is null or (in_mode = 'load' and coalesce(saved.status, '') in ('draft', 'pricing', 'cancelled'))) then 'changed'
      when piece.receipt_state is not null then piece.receipt_state
      when in_mode = 'load' and piece.piece_id is not null then 'dispatched'
      when in_mode = 'receive' and piece.piece_id is null then 'not_dispatched'
      else 'ready' end, own.id is not null
  from app_private.manufacturing_piece_labels label
  join app_private.manufacturing_label_orders registered on registered.order_id = label.order_id
  left join public.glass_orders saved on saved.id::text = label.order_id
  left join app_private.glass_factory_jobs own on label.order_id = 'F:' || own.id::text and own.order_id is null
  left join public.glass_order_rows item on item.order_id = saved.id and item.id::text = label.piece_key ->> 0 and item.deleted_at is null
  left join lateral (select value from jsonb_array_elements(case when jsonb_typeof(item.drawing -> 'panels') = 'array'
    then item.drawing -> 'panels' else '[]'::jsonb end) box where value ->> 'id' = label.piece_key ->> 1 limit 1) panel on true
  left join app_private.glass_shipment_pieces piece on piece.piece_id = label.id
  where label.serial = any(array(select substring(value from 2)::bigint from unnest(in_codes) value where value ~ '^P[0-9]{10,18}$'))
     or registered.serial = any(array(select substring(value from 2)::bigint from unnest(in_codes) value where value ~ '^O[0-9]{10,18}$'))
     or piece.shipment_id in (select id from app_private.glass_shipments where serial = any(array(
       select substring(value from 2)::bigint from unnest(in_codes) value where value ~ '^S[0-9]{10,18}$')));
$$;

create function app_private.glass_resolve_scan(in_code text, in_mode text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  internal_user boolean := coalesce((select app_private.current_user_is_active()), false);
  candidates jsonb;
  full_order boolean;
begin
  if auth.uid() is null or in_mode is null or in_mode not in ('load', 'receive') or in_code is null or in_code !~ '^[POS][0-9]{10,18}$' then
    raise exception 'GLASS_INVALID_SCAN' using errcode = '22023';
  end if;
  if in_mode = 'receive' then perform app_private.glass_require_internal(); end if;
  if not internal_user and not exists(select 1 from app_private.glass_factory_members where auth_user_id = auth.uid() and active and role in ('manager','dispatch')) then
    raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  with matched as (
    select piece.*, case when piece.state <> 'ready' then piece.state
      when registered.specification is distinct from app_private.glass_current_scan_spec(piece.order_id) then 'changed'
      else 'ready' end as resolved_state
    from app_private.glass_scan_pieces(array[in_code], in_mode) piece
    join app_private.manufacturing_label_orders registered on registered.order_id = piece.order_id
    where (left(in_code,1) = 'P' or piece.state <> 'voided') and ((internal_user and not piece.factory_only) or (
      in_mode = 'load' and app_private.glass_can_use_factory(piece.supplier_id, array['manager','dispatch']) and (piece.factory_only or exists (
        select 1 from app_private.glass_factory_jobs job where job.order_id = piece.order_id
          and job.supplier_id = piece.supplier_id and job.state in ('ready','dispatched') and job.specification = registered.specification
      ))))
  )
  select coalesce(jsonb_agg((to_jsonb(matched) - array['piece_id','shipment_id','receipt_state','state','resolved_state']) ||
    jsonb_build_object('state', resolved_state) order by order_no, code), '[]'::jsonb),
    coalesce(bool_and(resolved_state in ('ready','received','damaged')), false) and count(distinct shipment_id) = 1
  into candidates, full_order from matched;
  if left(in_code,1) = 'O' and in_mode = 'receive' and not full_order then
    return jsonb_build_object('state','split_order','pieces',candidates);
  end if;
  return jsonb_build_object('state',case when jsonb_array_length(candidates) = 0 then 'unknown' else 'found' end,'pieces',candidates);
end;
$$;

create function app_private.glass_dispatch(in_batch uuid, in_vehicle text, in_codes text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  existing app_private.glass_shipments%rowtype;
  in_supplier text;
  snapshot jsonb;
  order_key text;
  chosen_count integer;
  conflicting_count integer;
  internal_user boolean := coalesce((select app_private.current_user_is_active()), false);
  own_shipment boolean;
  sent_code text;
begin
  if auth.uid() is null or in_batch is null or nullif(trim(in_vehicle), '') is null or length(in_vehicle) > 100
    or coalesce(cardinality(in_codes),0) not between 1 and 5000 or exists (select 1 from unnest(in_codes) code where code is null or code !~ '^P[0-9]{10,18}$')
  then raise exception 'GLASS_INVALID_BATCH' using errcode = '22023'; end if;
  if not internal_user and not exists(select 1 from app_private.glass_factory_members where auth_user_id = auth.uid() and active and role in ('manager','dispatch')) then
    raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('glass-dispatch:' || in_batch::text, 0));
  select * into existing from app_private.glass_shipments where id = in_batch;
  if found then
    if existing.dispatched_by is distinct from auth.uid() or (not (internal_user and not existing.factory_only) and not app_private.glass_can_use_factory(existing.supplier_id, array['manager','dispatch'])) then
      raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501';
    end if;
    if existing.vehicle is distinct from trim(in_vehicle) or (select array_agg(value ->> 'code' order by value ->> 'code') from jsonb_array_elements(existing.manifest) value)
      is distinct from (select array_agg(code order by code) from unnest(in_codes) code) then
      raise exception 'GLASS_BATCH_CONFLICT' using errcode = '22023';
    end if;
    return jsonb_build_object('code', app_private.glass_scan_code('S',existing.serial), 'manifest',existing.manifest,
      'vehicle',existing.vehicle,'dispatchedAt',existing.dispatched_at);
  end if;

  -- All new actions lock orders in the same order, then their current rows.
  for order_key in select distinct order_id from app_private.glass_scan_pieces(in_codes,'load') order by order_id loop
    perform 1 from public.glass_orders where id::text = order_key for update;
    perform 1 from public.glass_order_rows where order_id::text = order_key and deleted_at is null for update;
    perform 1 from app_private.glass_factory_jobs where order_id is null and 'F:' || id::text = order_key for update;
  end loop;
  perform 1 from app_private.glass_factory_jobs job
    where job.order_id in (select order_id from app_private.glass_scan_pieces(in_codes,'load'))
    order by job.order_id for share;
  if not internal_user then
    perform 1 from app_private.glass_factory_members where auth_user_id = auth.uid() and active for share;
    if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  end if;
  select min(piece.supplier_id), count(*)::integer, bool_or(piece.factory_only),
    jsonb_agg(to_jsonb(piece) - array['piece_id','shipment_id','receipt_state','state'] order by piece.order_no,piece.code)
  into in_supplier,chosen_count,own_shipment,snapshot
  from app_private.glass_scan_pieces(in_codes,'load') piece
  join app_private.manufacturing_label_orders registered on registered.order_id = piece.order_id
  where piece.state = 'ready' and piece.supplier_id is not null
    and registered.specification = app_private.glass_current_scan_spec(piece.order_id)
    and ((internal_user and not piece.factory_only) or (app_private.glass_can_use_factory(piece.supplier_id, array['manager','dispatch']) and (piece.factory_only or exists (
      select 1 from app_private.glass_factory_jobs job where job.order_id = piece.order_id and job.supplier_id = piece.supplier_id
        and job.state in ('ready','dispatched') and job.specification = registered.specification
    ))));
  if chosen_count <> cardinality(in_codes) then raise exception 'GLASS_LOAD_CONFLICT' using errcode = '22023'; end if;
  select count(*) into conflicting_count from jsonb_array_elements(snapshot) item
    where item ->> 'supplier_id' <> in_supplier or (item ->> 'factory_only')::boolean <> own_shipment;
  if conflicting_count > 0 then
    raise exception 'GLASS_MIXED_SUPPLIERS' using errcode = '22023';
  end if;
  insert into app_private.glass_shipments (id,supplier_id,factory_only,vehicle,dispatched_by,manifest)
    values (in_batch,in_supplier,own_shipment,trim(in_vehicle),auth.uid(),snapshot) returning * into existing;
  insert into app_private.glass_shipment_pieces (piece_id,shipment_id)
    select piece_id,in_batch from app_private.glass_scan_pieces(in_codes,'load');
  update app_private.glass_factory_jobs job set state = 'dispatched', revision = revision + 1, updated_at = now()
    where job.supplier_id = in_supplier and job.state = 'ready' and coalesce(job.order_id,'F:' || job.id::text) in (select item ->> 'order_id' from jsonb_array_elements(snapshot) item)
      and not exists (select 1 from app_private.manufacturing_piece_labels label
        where label.order_id = coalesce(job.order_id,'F:' || job.id::text) and label.voided_at is null and not exists (
          select 1 from app_private.glass_shipment_pieces piece where piece.piece_id = label.id));
  if not own_shipment then perform app_private.glass_signal_logistics(); end if;
  sent_code := app_private.glass_scan_code('S',existing.serial);
  return jsonb_build_object('code',sent_code,'manifest',snapshot,'vehicle',existing.vehicle,'dispatchedAt',existing.dispatched_at);
end;
$$;

create function app_private.glass_signal_logistics()
returns void language sql set search_path = '' as $$
  update public.glass_sync_state set revision = revision + 1, updated_at = now() where id = true;
$$;

create function app_private.glass_order_logistics(in_orders text[] default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare results jsonb;
begin
  perform app_private.glass_require_internal();
  select coalesce(jsonb_agg(to_jsonb(summary)), '[]'::jsonb) into results from (
    select label.order_id, true as tracked, count(*) filter (where piece.shipment_id is not null and piece.receipt_state is null) as in_transit,
      count(*) filter (where piece.receipt_state = 'received') as received,
      count(*) filter (where piece.receipt_state = 'damaged') as damaged
    from app_private.manufacturing_piece_labels label
    left join app_private.glass_shipment_pieces piece on piece.piece_id = label.id
    where label.voided_at is null and left(label.order_id,2) <> 'F:' and (in_orders is null or label.order_id = any(in_orders)) group by label.order_id
  ) summary;
  return results;
end;
$$;

-- An old client must not overwrite a piece receipt with a stale absolute
-- quantity, even when it uses the legacy receipt or full-order save RPC.
create function app_private.glass_protect_piece_receipts()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare actor_is_ledger boolean;
begin
  select current_user = tableowner into actor_is_ledger from pg_catalog.pg_tables
    where schemaname = 'app_private' and tablename = 'glass_shipment_pieces';
  if tg_op = 'DELETE' and tg_table_name = 'glass_orders' then
    if app_private.glass_ledger_active(old.id::text) then raise exception 'GLASS_USE_SCAN_RECEIVING' using errcode = '22023'; end if;
    return old;
  end if;
  if tg_table_name = 'glass_orders' then
    if old.collected_pieces is not distinct from new.collected_pieces then return new; end if;
    if app_private.glass_ledger_active(old.id::text) and (
      coalesce(actor_is_ledger,false) and current_setting('glass.scan_receipt_order',true) = old.id::text
    ) is not true then
      raise exception 'GLASS_USE_SCAN_RECEIVING' using errcode = '22023';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.received_quantity is not distinct from new.received_quantity
    and old.receipt_history is not distinct from new.receipt_history and old.deleted_at is not distinct from new.deleted_at then return new; end if;
  if app_private.glass_ledger_active(old.order_id::text) and (
    coalesce(actor_is_ledger,false) and current_setting('glass.scan_receipt_order',true) = old.order_id::text
  ) is not true then
    raise exception 'GLASS_USE_SCAN_RECEIVING' using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function app_private.glass_ledger_active(in_order text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app_private.manufacturing_piece_labels label
    join app_private.glass_shipment_pieces piece on piece.piece_id = label.id where label.order_id = in_order)
    or exists (select 1 from app_private.manufacturing_piece_labels label where label.order_id = in_order and label.voided_at is null);
$$;

create trigger glass_protect_piece_receipt_rows before update of received_quantity, receipt_history, deleted_at or delete
  on public.glass_order_rows for each row execute function app_private.glass_protect_piece_receipts();
create trigger glass_protect_piece_receipt_totals before update of collected_pieces
  on public.glass_orders for each row execute function app_private.glass_protect_piece_receipts();
create trigger glass_protect_piece_receipt_order_delete before delete
  on public.glass_orders for each row execute function app_private.glass_protect_piece_receipts();

-- Older drafts can contain stale receipt quantities. Preserve the canonical
-- quantities during the existing save RPC without changing its validation or
-- allowing an ordinary receipt RPC to update tracked pieces.
alter function public.save_glass_order_atomic(jsonb,jsonb) rename to save_glass_order_before_piece_tracking;
alter function public.save_glass_order_before_piece_tracking(jsonb,jsonb) set schema app_private;
revoke all on function app_private.save_glass_order_before_piece_tracking(jsonb,jsonb) from public,anon,authenticated;

create function public.save_glass_order_atomic(p_order jsonb,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.glass_orders%rowtype;
  effective_rows jsonb := p_rows;
  original_spec jsonb;
  persisted jsonb;
begin
  perform app_private.glass_require_internal();
  select * into saved from public.glass_orders
    where id::text = nullif(trim(p_order ->> 'id'),'') or order_no = nullif(trim(p_order ->> 'order_no'),'')
    order by (id::text = nullif(trim(p_order ->> 'id'),'')) desc limit 1 for update;
  if found and app_private.glass_ledger_active(saved.id::text) and jsonb_typeof(p_rows) = 'array' then
    select coalesce(jsonb_agg(case when stored.id is null then input.value else input.value || jsonb_build_object(
      'received_quantity',stored.received_quantity,'receipt_history',stored.receipt_history) end order by input.ordinality),'[]'::jsonb)
    into effective_rows
    from jsonb_array_elements(p_rows) with ordinality input(value,ordinality)
    left join public.glass_order_rows stored on stored.order_id = saved.id and stored.id::text = input.value ->> 'id';
    p_order := p_order || jsonb_build_object('collected_pieces',saved.collected_pieces);
    if exists(select 1 from app_private.manufacturing_piece_labels label join app_private.glass_shipment_pieces piece on piece.piece_id=label.id
      where label.order_id = saved.id::text) then
      -- A factory may not silently change issued manufacturing data after a
      -- truck has left. Keep the existing save path for billing and other edits.
      original_spec := app_private.manufacturing_specification(saved.id);
    end if;
  end if;
  persisted := app_private.save_glass_order_before_piece_tracking(p_order,effective_rows);
  if original_spec is not null and original_spec is distinct from app_private.manufacturing_specification(saved.id) then
    raise exception 'GLASS_ALREADY_DISPATCHED' using errcode = '22023';
  end if;
  return persisted;
end;
$$;
revoke all on function public.save_glass_order_atomic(jsonb,jsonb) from public,anon;
grant execute on function public.save_glass_order_atomic(jsonb,jsonb) to authenticated;

create function app_private.glass_receive(in_batch uuid, in_items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  existing app_private.glass_scan_receipt_batches%rowtype;
  codes text[];
  normalized_items jsonb;
  order_key text;
  current_order public.glass_orders%rowtype;
  input_count integer;
  chosen_count integer;
  batch_result jsonb;
  receipt_actor text;
begin
  perform app_private.glass_require_internal();
  if in_batch is null or jsonb_typeof(in_items) is distinct from 'array' then
    raise exception 'GLASS_INVALID_BATCH' using errcode = '22023'; end if;
  input_count := jsonb_array_length(in_items);
  if input_count not between 1 and 5000 or exists (
    select 1 from jsonb_array_elements(in_items) item
    where coalesce(item ->> 'code','') !~ '^P[0-9]{10,18}$' or coalesce(item ->> 'state','') not in ('received','damaged')
      or (item ->> 'state' = 'damaged' and (nullif(trim(item ->> 'note'),'') is null or length(item ->> 'note') > 400)))
  then raise exception 'GLASS_INVALID_BATCH' using errcode = '22023'; end if;
  select array_agg(item ->> 'code' order by item ->> 'code'),
    jsonb_agg(jsonb_build_object('code',item ->> 'code','state',item ->> 'state','note',
      case when item ->> 'state' = 'damaged' then trim(item ->> 'note') else '' end) order by item ->> 'code')
  into codes, normalized_items from jsonb_array_elements(in_items) item;

  perform pg_advisory_xact_lock(hashtextextended('glass-receive:' || in_batch::text,0));
  select * into existing from app_private.glass_scan_receipt_batches where id = in_batch;
  if found then
    if existing.actor is distinct from auth.uid() or existing.items is distinct from normalized_items then
      raise exception 'GLASS_BATCH_CONFLICT' using errcode = '22023'; end if;
    return existing.result;
  end if;
  for order_key in select distinct order_id from app_private.glass_scan_pieces(codes,'receive') order by order_id loop
    perform 1 from public.glass_orders where id::text = order_key for update;
    perform 1 from public.glass_order_rows where order_id::text = order_key and deleted_at is null for update;
  end loop;
  select count(*)::integer into chosen_count
  from app_private.glass_scan_pieces(codes,'receive') piece join public.glass_orders saved on saved.id::text = piece.order_id
  join app_private.manufacturing_label_orders registered on registered.order_id = piece.order_id
  where piece.state = 'ready' and registered.specification = app_private.manufacturing_specification(saved.id);
  if chosen_count <> input_count then raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;

  -- One audit entry per touched order row; failed batches leave both ledgers intact.
  insert into app_private.glass_scan_receipt_batches(id,actor,items) values(in_batch,auth.uid(),normalized_items);
  select display_name into receipt_actor from public.users where auth_user_id = auth.uid();
  for current_order in select saved.* from public.glass_orders saved where saved.id::text in (
    select piece.order_id from app_private.glass_scan_pieces(codes,'receive') piece) order by saved.id loop
    perform set_config('glass.scan_receipt_order',current_order.id::text,true);
    with changes as (
      select label.piece_key ->> 0 as row_id, count(*) as received_now
      from app_private.glass_scan_pieces(codes,'receive') piece
      join app_private.manufacturing_piece_labels label on label.id = piece.piece_id
      join jsonb_array_elements(normalized_items) incoming on incoming ->> 'code' = piece.code and incoming ->> 'state' = 'received'
      where piece.order_id = current_order.id::text group by label.piece_key ->> 0
    ), quantities as (
      select row_data.id, row_data.description, coalesce(row_data.received_quantity,0) as previous,
        changes.received_now, (select count(*) from app_private.manufacturing_piece_labels label
          where label.order_id = current_order.id::text and label.piece_key ->> 0 = changes.row_id and label.voided_at is null) as ordered
      from public.glass_order_rows row_data join changes on row_data.id::text = changes.row_id
      where row_data.order_id = current_order.id and row_data.deleted_at is null
    )
    update public.glass_order_rows row_data set received_quantity = q.previous + q.received_now, updated_at = now(),
      receipt_history = coalesce(row_data.receipt_history,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'operationId',in_batch,'orderId',current_order.id,'orderNo',current_order.order_no,'rowId',q.id,'description',q.description,
        'quantityReceived',q.received_now,'previousReceivedQuantity',q.previous,'newReceivedQuantity',q.previous + q.received_now,
        'orderedQuantity',q.ordered,'previousRemainingQuantity',q.ordered - q.previous,
        'newRemainingQuantity',q.ordered - q.previous - q.received_now,'recordedAt',now(),'recordedBy',receipt_actor,'source','barcode'))
    from quantities q where row_data.id = q.id and q.previous + q.received_now <= q.ordered;
    if exists (select 1 from app_private.glass_scan_pieces(codes,'receive') piece
      join app_private.manufacturing_piece_labels label on label.id = piece.piece_id
      join jsonb_array_elements(normalized_items) incoming on incoming ->> 'code' = piece.code and incoming ->> 'state' = 'received'
      join public.glass_order_rows row_data on row_data.id::text = label.piece_key ->> 0 and row_data.order_id = current_order.id
      where not exists (select 1 from jsonb_array_elements(row_data.receipt_history) event where event ->> 'operationId' = in_batch::text))
    then raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;

    update public.glass_orders set updated_at = now(), collected_pieces = (
      select coalesce(sum(received_quantity),0) from public.glass_order_rows where order_id = current_order.id and deleted_at is null
    ) where id = current_order.id;
  end loop;
  perform set_config('glass.scan_receipt_order','',true);

  update app_private.glass_shipment_pieces shipment_piece
  set receipt_state = item ->> 'state', received_by = auth.uid(), received_at = now(), damage_note = nullif(item ->> 'note','')
  from app_private.glass_scan_pieces(codes,'receive') piece
  join jsonb_array_elements(normalized_items) item on item ->> 'code' = piece.code
  where shipment_piece.piece_id = piece.piece_id;
  batch_result := jsonb_build_object('received',(select count(*) from jsonb_array_elements(normalized_items) item where item ->> 'state' = 'received'),
    'damaged',(select count(*) from jsonb_array_elements(normalized_items) item where item ->> 'state' = 'damaged'));
  update app_private.glass_scan_receipt_batches set result = batch_result where id = in_batch;
  return batch_result;
end;
$$;

create function app_private.glass_read_shipment(in_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare shipment app_private.glass_shipments%rowtype;
begin
  if auth.uid() is null or coalesce(in_code,'') !~ '^S[0-9]{10,18}$' then return null; end if;
  select * into shipment from app_private.glass_shipments where serial = substring(in_code from 2)::bigint;
  if not found or not ((not shipment.factory_only and coalesce((select app_private.current_user_is_active()),false)) or app_private.glass_can_use_factory(shipment.supplier_id)) then return null; end if;
  return jsonb_build_object('code',in_code,'vehicle',shipment.vehicle,'dispatchedAt',shipment.dispatched_at,'manifest',shipment.manifest);
end;
$$;

create function app_private.glass_correct_piece(in_action_id uuid,in_code text,in_action text,in_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved public.glass_orders%rowtype;
  row_data public.glass_order_rows%rowtype;
  label app_private.manufacturing_piece_labels%rowtype;
  shipment app_private.glass_shipment_pieces%rowtype;
  correction app_private.glass_piece_corrections%rowtype;
  replacement app_private.manufacturing_piece_labels%rowtype;
  job app_private.glass_factory_jobs%rowtype;
  difference numeric;
  row_quantity integer;
begin
  if (select app_private.current_user_is_admin()) is not true then raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  if in_action_id is null or coalesce(in_code,'') !~ '^P[0-9]{10,18}$' or coalesce(in_action,'') not in ('received','damaged','replace')
    or nullif(trim(in_note),'') is null or length(in_note) > 400 then raise exception 'GLASS_INVALID_BATCH' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('glass-correction:' || in_action_id::text,0));
  select * into label from app_private.manufacturing_piece_labels where serial = substring(in_code from 2)::bigint and left(order_id,2) <> 'F:';
  if not found then raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;
  select * into correction from app_private.glass_piece_corrections where id = in_action_id;
  if found then
    if correction.actor <> auth.uid() or correction.piece_id <> label.id or correction.action <> in_action or correction.reason <> trim(in_note) then
      raise exception 'GLASS_BATCH_CONFLICT' using errcode = '22023'; end if;
    select * into replacement from app_private.manufacturing_piece_labels where id = correction.replacement_id;
    return jsonb_build_object('state',correction.action,'code',app_private.glass_scan_code('P',replacement.serial));
  end if;
  select * into saved from public.glass_orders where id::text = label.order_id for update;
  if not found then raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;
  select * into label from app_private.manufacturing_piece_labels where serial = substring(in_code from 2)::bigint;
  select * into row_data from public.glass_order_rows where order_id = saved.id and id::text = label.piece_key ->> 0 and deleted_at is null for update;
  if not found or label.voided_at is not null or not exists (select 1 from app_private.manufacturing_label_orders registered
    where registered.order_id = saved.id::text and registered.specification = app_private.manufacturing_specification(saved.id)) then
    raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;
  select * into shipment from app_private.glass_shipment_pieces where piece_id = label.id for update;
  if not found or shipment.receipt_state is null or shipment.receipt_state = in_action or (in_action = 'replace' and shipment.receipt_state <> 'damaged') then
    raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;
  if in_action = 'replace' then
    update app_private.manufacturing_piece_labels set voided_at = now() where id = label.id;
    insert into app_private.manufacturing_piece_labels(order_id,piece_key,width_mm,height_mm,replacement_of)
      values(label.order_id,label.piece_key,label.width_mm,label.height_mm,label.id) returning * into replacement;
    update app_private.glass_factory_jobs set state = 'ready', revision = revision + 1, updated_at = now()
      where order_id = label.order_id and state in ('ready','dispatched') returning * into job;
    if job.id is not null then
      insert into app_private.glass_factory_notifications(supplier_id,job_id,event) values(job.supplier_id,job.id,'replacement');
    end if;
    perform app_private.glass_signal_logistics();
  else
    difference := case when in_action = 'received' then 1 else -1 end;
    select count(*)::integer into row_quantity from app_private.manufacturing_piece_labels pl
      where pl.order_id = label.order_id and pl.piece_key ->> 0 = row_data.id::text and pl.voided_at is null;
    if coalesce(row_data.received_quantity,0) + difference not between 0 and row_quantity then
      raise exception 'GLASS_RECEIVE_CONFLICT' using errcode = '22023'; end if;
    perform set_config('glass.scan_receipt_order',label.order_id,true);
    update public.glass_order_rows set received_quantity = coalesce(row_data.received_quantity,0) + difference, updated_at = now(),
      receipt_history = coalesce(row_data.receipt_history,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'operationId',in_action_id,'orderId',saved.id,'orderNo',saved.order_no,'rowId',row_data.id,'description',row_data.description,
        'quantityReceived',difference,'previousReceivedQuantity',coalesce(row_data.received_quantity,0),
        'newReceivedQuantity',coalesce(row_data.received_quantity,0) + difference,'orderedQuantity',row_quantity,
        'previousRemainingQuantity',row_quantity - coalesce(row_data.received_quantity,0),
        'newRemainingQuantity',row_quantity - coalesce(row_data.received_quantity,0) - difference,
        'recordedAt',now(),'recordedBy',(select display_name from public.users where auth_user_id = auth.uid()),'source','barcode-correction','reason',trim(in_note)))
      where id = row_data.id;
    update public.glass_orders set updated_at = now(),collected_pieces = (
      select coalesce(sum(received_quantity),0) from public.glass_order_rows where order_id = saved.id and deleted_at is null
    ) where id = saved.id;
    perform set_config('glass.scan_receipt_order','',true);
    update app_private.glass_shipment_pieces set receipt_state = in_action,damage_note = case when in_action = 'damaged' then trim(in_note) end,
      received_at = now(), received_by = auth.uid() where piece_id = label.id;
  end if;
  insert into app_private.glass_piece_corrections(id,piece_id,previous_state,action,reason,actor,replacement_id)
    values(in_action_id,label.id,shipment.receipt_state,in_action,trim(in_note),auth.uid(),replacement.id);
  return jsonb_build_object('state',in_action,'code',app_private.glass_scan_code('P',replacement.serial));
end;
$$;

create function app_private.glass_void_unused_labels(in_order text,in_revision timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare saved public.glass_orders%rowtype;
begin
  perform app_private.glass_require_internal();
  select * into saved from public.glass_orders where id::text = in_order for update;
  if not found or saved.updated_at is distinct from in_revision then raise exception 'GLASS_STALE_ORDER' using errcode = '22023'; end if;
  if exists(select 1 from app_private.manufacturing_piece_labels label join app_private.glass_shipment_pieces piece on piece.piece_id = label.id
    where label.order_id = in_order) then raise exception 'GLASS_ALREADY_DISPATCHED' using errcode = '22023'; end if;
  update app_private.manufacturing_piece_labels set voided_at = now() where order_id = in_order and voided_at is null;
  with withdrawn as (
    update app_private.glass_factory_jobs set state = 'withdrawn', revision = revision + 1, updated_at = now()
    where order_id = in_order and state <> 'withdrawn' returning supplier_id,id
  ) insert into app_private.glass_factory_notifications(supplier_id,job_id,event) select supplier_id,id,'withdrawn' from withdrawn;
  perform app_private.glass_signal_logistics();
end;
$$;

create table app_private.glass_factory_master (auth_user_id uuid primary key references auth.users(id) on delete cascade);
alter table app_private.glass_factory_master enable row level security;
revoke all on app_private.glass_factory_master from public, anon, authenticated;

create function app_private.glass_is_factory_identity(in_auth_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists(select 1 from app_private.glass_factory_members where auth_user_id = in_auth_id)
    or exists(select 1 from auth.users where id = in_auth_id and raw_app_meta_data ->> 'glass_factory_only' = 'true');
$$;

-- Preserve the legacy linker for internal Auth users. Factory accounts are
-- provisioned by the service-role endpoint and never get an internal profile.
create or replace function app_private.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare linked_profile_id text;
  requested_username text;
begin
  if new.raw_app_meta_data ->> 'glass_factory_only' = 'true' then return new; end if;
  if new.email is not null then
    update public.users set auth_user_id = new.id, email = lower(new.email)
      where auth_user_id is null and email is not null and lower(email) = lower(new.email)
      returning id::text into linked_profile_id;
  end if;
  if linked_profile_id is null then
    requested_username := coalesce(nullif(trim(new.raw_user_meta_data ->> 'username'),''),nullif(split_part(coalesce(new.email,''),'@',1),''),'user');
    insert into public.users(username,email,auth_user_id,display_name,role,is_active) values (
      requested_username || '-' || substr(new.id::text,1,8), lower(new.email), new.id,
      coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'),''),requested_username),'user',false);
  end if;
  return new;
end;
$$;

-- Factory identities cannot use the internal loaders, including if a legacy
-- application profile is accidentally activated for the same Auth user.
create or replace function app_private.current_user_is_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select not app_private.glass_is_factory_identity((select auth.uid())) and exists (
    select 1 from public.users where auth_user_id = (select auth.uid()) and is_active = true
  );
$$;
create or replace function app_private.current_user_is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select (select app_private.current_user_is_active()) and exists (
    select 1 from public.users where auth_user_id = (select auth.uid()) and role = 'admin' and is_active = true
  );
$$;

create function app_private.glass_require_master()
returns void language plpgsql stable set search_path = '' as $$
begin
  if not (select app_private.current_user_is_admin()) or not exists(
    select 1 from app_private.glass_factory_master where auth_user_id = (select auth.uid())
  ) then raise exception 'GLASS_MASTER_REQUIRED' using errcode = '42501'; end if;
end;
$$;

create function app_private.glass_bind_master(in_auth_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if app_private.glass_is_factory_identity(in_auth_id) or not exists (
    select 1 from auth.users a join public.users u on u.auth_user_id = a.id
    where a.id = in_auth_id and a.email_confirmed_at is not null and u.is_active and u.role = 'admin'
  ) then raise exception 'GLASS_VERIFIED_ADMIN_REQUIRED' using errcode = '42501'; end if;
  insert into app_private.glass_factory_master(auth_user_id) values(in_auth_id) on conflict do nothing;
end;
$$;

create function app_private.glass_factory_staff(in_supplier text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare members jsonb;
begin
  perform app_private.glass_require_master();
  select coalesce(jsonb_agg(jsonb_build_object('id',m.auth_user_id,'name',m.display_name,'email',u.email,
    'supplier_id',m.supplier_id,'role',m.role,'active',m.active) order by m.display_name),'[]'::jsonb)
  into members from app_private.glass_factory_members m join auth.users u on u.id = m.auth_user_id
  where in_supplier is null or m.supplier_id = in_supplier;
  return members;
end;
$$;

create function app_private.glass_provision_factory_member(in_actor uuid,in_auth_id uuid,in_supplier text,in_name text,in_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from app_private.glass_factory_master m join public.users u on u.auth_user_id = m.auth_user_id
    where m.auth_user_id = in_actor and u.is_active and u.role = 'admin') or app_private.glass_is_factory_identity(in_actor)
  then raise exception 'GLASS_MASTER_REQUIRED' using errcode = '42501'; end if;
  if nullif(trim(in_name),'') is null or length(in_name) > 160 or coalesce(in_role,'') not in ('manager','production','dispatch')
    or not exists(select 1 from public.suppliers where id::text = in_supplier)
    or not exists(select 1 from auth.users where id = in_auth_id and raw_app_meta_data ->> 'glass_factory_only' = 'true')
    or exists(select 1 from public.users where auth_user_id = in_auth_id and is_active)
  then raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
  insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role)
    values(in_auth_id,in_supplier,trim(in_name),in_role);
end;
$$;

create function app_private.glass_manage_factory_member(in_auth_id uuid, in_role text, in_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app_private.glass_require_master();
  if coalesce(in_role,'') not in ('manager','production','dispatch') or in_active is null then
    raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
  update app_private.glass_factory_members set role = in_role, active = in_active where auth_user_id = in_auth_id;
  if not found then raise exception 'GLASS_INVALID_FACTORY_MEMBER' using errcode = '22023'; end if;
end;
$$;

create function app_private.glass_release_factory_job(in_order text,in_revision timestamptz,in_withdraw boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved public.glass_orders%rowtype;
  registered app_private.manufacturing_label_orders%rowtype;
  job app_private.glass_factory_jobs%rowtype;
  details jsonb;
  notice text;
begin
  perform app_private.glass_require_internal();
  select * into saved from public.glass_orders where id::text = in_order for update;
  if not found or saved.updated_at is distinct from in_revision or saved.supplier_id is null then
    raise exception 'GLASS_STALE_ORDER' using errcode = '22023'; end if;
  select * into job from app_private.glass_factory_jobs where order_id = in_order for update;
  if in_withdraw then
    if job.id is null or job.state = 'withdrawn' then return jsonb_build_object('state','withdrawn'); end if;
    if exists(select 1 from app_private.glass_shipment_pieces piece join app_private.manufacturing_piece_labels label on label.id = piece.piece_id
      where label.order_id = in_order) then raise exception 'GLASS_ALREADY_DISPATCHED' using errcode = '22023'; end if;
    update app_private.glass_factory_jobs set state = 'withdrawn', revision = revision + 1, updated_at = now() where id = job.id;
    insert into app_private.glass_factory_notifications(supplier_id,job_id,event) values(job.supplier_id,job.id,'withdrawn');
    return jsonb_build_object('state','withdrawn');
  end if;
  select * into registered from app_private.manufacturing_label_orders where order_id = in_order;
  if registered.order_id is null or registered.specification is distinct from app_private.manufacturing_specification(saved.id)
    or coalesce(saved.status,'') not in ('ordered','fabrication','ready') then
    raise exception 'GLASS_ISSUE_CURRENT_LABELS_FIRST' using errcode = '22023'; end if;
  if not exists(select 1 from app_private.glass_factory_members where supplier_id = saved.supplier_id::text and active) then
    raise exception 'GLASS_NO_FACTORY_ACCOUNT' using errcode = '22023'; end if;
  if job.id is not null and job.supplier_id <> saved.supplier_id::text and job.state <> 'withdrawn' then
    raise exception 'GLASS_FACTORY_ASSIGNMENT_CHANGED' using errcode = '22023'; end if;
  if job.id is not null and job.state <> 'withdrawn' and job.specification = registered.specification then
    return jsonb_build_object('state',job.state,'id',job.id);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',row_data.id,'code',row_data.code,'quantity',row_data.quantity,
    'description',row_data.description,'drawing',row_data.drawing,'notes',row_data.notes,'mode',row_data.glass_mode,
    'layers',(select jsonb_agg(value - array['unitPrice','supplierUnitPrice','unit_price','supplier_unit_price']) from jsonb_array_elements(row_data.layers))
  ) order by row_data.line_no),'[]'::jsonb) into details
  from public.glass_order_rows row_data where row_data.order_id = saved.id and row_data.deleted_at is null;
  notice := case when job.id is null then 'new' else 'changed' end;
  insert into app_private.glass_factory_jobs(order_id,supplier_id,order_no,project,customer,specification,details)
  values(in_order,saved.supplier_id::text,saved.order_no,coalesce(saved.project,''),coalesce(saved.customer_name,''),registered.specification,details)
  on conflict(order_id) do update set supplier_id = excluded.supplier_id, specification = excluded.specification, details = excluded.details, project = excluded.project,
    customer = excluded.customer, state = 'new', revision = glass_factory_jobs.revision + 1, updated_at = now() returning * into job;
  insert into app_private.glass_factory_notifications(supplier_id,job_id,event) values(job.supplier_id,job.id,notice);
  return jsonb_build_object('state',job.state,'id',job.id);
end;
$$;

create function app_private.glass_factory_workspace()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_object('profile',jsonb_build_object('id',member.auth_user_id,'name',member.display_name,'role',member.role,
    'supplier',(select name from public.suppliers where id::text = member.supplier_id)),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name) from app_private.glass_factory_customers where supplier_id = member.supplier_id),'[]'::jsonb),
    'jobs',coalesce((select jsonb_agg(j.row order by j.updated_at desc) from (
      select job.updated_at, jsonb_build_object('id',job.id,'orderNo',job.order_no,'customer',job.customer,'project',job.project,
        'state',case when job.order_id is not null and (saved.id is null or saved.supplier_id::text is distinct from member.supplier_id
          or saved.status = 'cancelled') then 'withdrawn' else job.state end,
        'changed',job.order_id is not null and job.specification is distinct from app_private.manufacturing_specification(saved.id),
        'own',job.order_id is null,'revision',job.revision,'updatedAt',job.updated_at,
        'pieces',(select count(*) from app_private.manufacturing_piece_labels where order_id = coalesce(job.order_id,'F:' || job.id::text) and voided_at is null),
        'loaded',(select count(*) from app_private.manufacturing_piece_labels label join app_private.glass_shipment_pieces piece on piece.piece_id = label.id where label.order_id = coalesce(job.order_id,'F:' || job.id::text) and label.voided_at is null),
        'orderCode',(select app_private.glass_scan_code('O',serial) from app_private.manufacturing_label_orders where order_id = coalesce(job.order_id,'F:' || job.id::text)),
        'details',case when job.state = 'withdrawn' or (job.order_id is not null and (saved.id is null or saved.status = 'cancelled' or saved.supplier_id::text is distinct from member.supplier_id)) then '[]'::jsonb else job.details end) row
      from app_private.glass_factory_jobs job left join public.glass_orders saved on saved.id::text = job.order_id
      where job.supplier_id = member.supplier_id order by job.updated_at desc limit 250
    ) j),'[]'::jsonb),
    'notifications',coalesce((select jsonb_agg(n.row order by n.created_at desc) from (
      select notice.created_at, jsonb_build_object('id',notice.id,'jobId',notice.job_id,'orderNo',job.order_no,
        'event',notice.event,'date',notice.created_at,'read',seen.notification_id is not null) row
      from app_private.glass_factory_notifications notice join app_private.glass_factory_jobs job on job.id = notice.job_id and job.supplier_id = notice.supplier_id
      left join app_private.glass_factory_notification_reads seen on seen.notification_id = notice.id and seen.auth_user_id = member.auth_user_id
      where notice.supplier_id = member.supplier_id order by notice.created_at desc limit 200
    ) n),'[]'::jsonb),
    'shipments',coalesce((select jsonb_agg(s.row order by s.dispatched_at desc) from (
      select dispatched_at,jsonb_build_object('code',app_private.glass_scan_code('S',serial),'vehicle',vehicle,'dispatchedAt',dispatched_at,'count',jsonb_array_length(manifest)) row
      from app_private.glass_shipments where supplier_id = member.supplier_id order by dispatched_at desc limit 100
    ) s),'[]'::jsonb));
end;
$$;

create function app_private.glass_factory_update_job(in_job uuid,in_revision bigint,in_state text)
returns void language plpgsql security definer set search_path = '' as $$
declare job app_private.glass_factory_jobs%rowtype;
  order_key text;
  saved public.glass_orders%rowtype;
begin
  select order_id into order_key from app_private.glass_factory_jobs where id = in_job;
  if order_key is not null then select * into saved from public.glass_orders where id::text = order_key for update; end if;
  select * into job from app_private.glass_factory_jobs where id = in_job for update;
  if not found or not app_private.glass_can_use_factory(job.supplier_id,array['manager','production']) then
    raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  if job.revision is distinct from in_revision or (job.order_id is not null and (
    saved.id is null or saved.supplier_id::text is distinct from job.supplier_id or saved.status = 'cancelled'
      or job.specification is distinct from app_private.manufacturing_specification(saved.id))) then
    raise exception 'GLASS_JOB_CHANGED' using errcode = '22023'; end if;
  if in_state is distinct from (case job.state when 'new' then 'acknowledged' when 'acknowledged' then 'production'
    when 'production' then 'ready' end) or in_state is null then
    raise exception 'GLASS_INVALID_JOB_TRANSITION' using errcode = '22023'; end if;
  update app_private.glass_factory_jobs set state = in_state, revision = revision + 1, updated_at = now() where id = in_job;
end;
$$;

create function app_private.glass_factory_save_customer(in_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
  saved_id uuid;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active and role = 'manager';
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  if nullif(trim(in_name),'') is null or length(in_name) > 160 then raise exception 'GLASS_INVALID_CUSTOMER' using errcode = '22023'; end if;
  insert into app_private.glass_factory_customers (supplier_id,name) values(member.supplier_id,trim(in_name))
    on conflict(supplier_id,name) do update set name = excluded.name returning id into saved_id;
  return saved_id;
end;
$$;

create function app_private.glass_factory_create_own_job(in_id uuid,in_customer uuid,in_project text,in_items jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
  customer_name text;
  job app_private.glass_factory_jobs%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active and role = 'manager';
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  select name into customer_name from app_private.glass_factory_customers where id = in_customer and supplier_id = member.supplier_id;
  if in_id is null or customer_name is null or length(coalesce(in_project,'')) > 160 or jsonb_typeof(in_items) is distinct from 'array' then
    raise exception 'GLASS_INVALID_JOB' using errcode = '22023'; end if;
  if jsonb_array_length(in_items) not between 1 and 200 or exists (
    select 1 from jsonb_array_elements(in_items) item where nullif(trim(item ->> 'description'),'') is null or length(item ->> 'description') > 250
      or coalesce(item ->> 'quantity','') !~ '^[1-9][0-9]{0,3}$' or coalesce(item ->> 'widthMm','') !~ '^[0-9]{1,5}(\.[0-9]{1,3})?$'
      or coalesce(item ->> 'heightMm','') !~ '^[0-9]{1,5}(\.[0-9]{1,3})?$')
  then raise exception 'GLASS_INVALID_JOB' using errcode = '22023'; end if;
  if exists(select 1 from jsonb_array_elements(in_items) item where (item ->> 'widthMm')::numeric <= 0 or (item ->> 'heightMm')::numeric <= 0)
  then raise exception 'GLASS_INVALID_JOB' using errcode = '22023'; end if;
  if (select sum((item ->> 'quantity')::integer) from jsonb_array_elements(in_items) item) > 5000 then
    raise exception 'GLASS_INVALID_JOB' using errcode = '22023'; end if;
  insert into app_private.glass_factory_jobs(id,supplier_id,order_no,project,customer,specification,details)
    values(in_id,member.supplier_id,'',coalesce(trim(in_project),''),customer_name,'{}',in_items) on conflict do nothing returning * into job;
  if job.id is null then
    if exists(select 1 from app_private.glass_factory_jobs where id = in_id and order_id is null and supplier_id = member.supplier_id
      and customer = customer_name and project = coalesce(trim(in_project),'') and details = in_items) then return in_id; end if;
    raise exception 'GLASS_BATCH_CONFLICT' using errcode = '22023';
  end if;
  update app_private.glass_factory_jobs set order_no = 'F-' || own_serial::text where id = in_id;
  insert into app_private.manufacturing_label_orders(order_id,specification,issued_by)
    values('F:' || in_id::text,app_private.glass_current_scan_spec('F:' || in_id::text),auth.uid());
  insert into app_private.manufacturing_piece_labels(order_id,piece_key,width_mm,height_mm)
    select 'F:' || in_id::text,jsonb_build_array(line.ordinality,null,piece.number),
      (line.item ->> 'widthMm')::numeric,(line.item ->> 'heightMm')::numeric
    from jsonb_array_elements(in_items) with ordinality line(item,ordinality)
    cross join lateral generate_series(1,(line.item ->> 'quantity')::integer) piece(number)
    order by line.ordinality,piece.number;
  return in_id;
end;
$$;

create function app_private.glass_factory_mark_read(in_notice uuid)
returns void language sql security definer set search_path = '' as $$
  insert into app_private.glass_factory_notification_reads(notification_id,auth_user_id)
  select id,auth.uid() from app_private.glass_factory_notifications where id = in_notice and app_private.glass_can_use_factory(supplier_id)
  on conflict do nothing;
$$;

create function app_private.glass_factory_print_labels(in_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare job app_private.glass_factory_jobs%rowtype;
  label_order app_private.manufacturing_label_orders%rowtype;
  printable jsonb;
begin
  select * into job from app_private.glass_factory_jobs where id = in_job;
  if not found or not app_private.glass_can_use_factory(job.supplier_id) then raise exception 'GLASS_ACCESS_DENIED' using errcode = '42501'; end if;
  select * into label_order from app_private.manufacturing_label_orders where order_id = coalesce(job.order_id,'F:' || job.id::text);
  if job.state = 'withdrawn' or label_order.order_id is null or label_order.specification is distinct from app_private.glass_current_scan_spec(label_order.order_id) or
    (job.order_id is not null and not exists(select 1 from public.glass_orders where id::text = job.order_id and status not in ('cancelled','pricing','draft')
      and supplier_id::text = job.supplier_id and job.specification = label_order.specification))
  then raise exception 'GLASS_ISSUE_CURRENT_LABELS_FIRST' using errcode = '22023'; end if;
  select jsonb_agg(jsonb_build_object('code',app_private.glass_scan_code('P',label.serial),'width_mm',label.width_mm,'height_mm',label.height_mm,
    'detail',coalesce(line.value ->> 'description',''),'glassCode',coalesce(line.value ->> 'code','')) order by label.serial)
  into printable from app_private.manufacturing_piece_labels label
  left join lateral (select value from jsonb_array_elements(job.details) with ordinality detail(value,idx)
    where (job.order_id is null and idx::text = label.piece_key ->> 0) or (job.order_id is not null and value ->> 'id' = label.piece_key ->> 0) limit 1) line on true
  where label.order_id = label_order.order_id and label.voided_at is null;
  return jsonb_build_object('orderNo',job.order_no,'labels',coalesce(printable,'[]'::jsonb));
end;
$$;

create function public.glass_resolve_scan(in_code text,in_mode text) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_resolve_scan(in_code,in_mode); $$;
create function public.glass_dispatch(in_batch uuid,in_vehicle text,in_codes text[]) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_dispatch(in_batch,in_vehicle,in_codes); $$;
create function public.glass_receive(in_batch uuid,in_items jsonb) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_receive(in_batch,in_items); $$;
create function public.glass_read_shipment(in_code text) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_read_shipment(in_code); $$;
create function public.glass_order_logistics() returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_order_logistics(); $$;
create function public.glass_release_factory_job(in_order text,in_revision timestamptz,in_withdraw boolean default false) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_release_factory_job(in_order,in_revision,in_withdraw); $$;
create function public.glass_factory_workspace() returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_workspace(); $$;
create function public.glass_factory_update_job(in_job uuid,in_revision bigint,in_state text) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_update_job(in_job,in_revision,in_state); $$;
create function public.glass_factory_create_own_job(in_id uuid,in_customer uuid,in_project text,in_items jsonb) returns uuid language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_create_own_job(in_id,in_customer,in_project,in_items); $$;
create function public.glass_factory_save_customer(in_name text) returns uuid language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_save_customer(in_name); $$;
create function public.glass_factory_mark_read(in_notice uuid) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_mark_read(in_notice); $$;
create function public.glass_factory_staff(in_supplier text default null) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_staff(in_supplier); $$;
create function public.glass_manage_factory_member(in_auth_id uuid,in_role text,in_active boolean) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_manage_factory_member(in_auth_id,in_role,in_active); $$;
create function public.glass_set_factory_master(in_auth_id uuid) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_bind_master(in_auth_id); $$;
create function public.glass_provision_factory_member(in_actor uuid,in_auth_id uuid,in_supplier text,in_name text,in_role text) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_provision_factory_member(in_actor,in_auth_id,in_supplier,in_name,in_role); $$;
create function public.glass_void_unused_labels(in_order text,in_revision timestamptz) returns void language sql security invoker set search_path = '' as
$$ select app_private.glass_void_unused_labels(in_order,in_revision); $$;
create function public.glass_factory_print_labels(in_job uuid) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_factory_print_labels(in_job); $$;
create function public.glass_correct_piece(in_action_id uuid,in_code text,in_action text,in_note text) returns jsonb language sql security invoker set search_path = '' as
$$ select app_private.glass_correct_piece(in_action_id,in_code,in_action,in_note); $$;

do $$
declare
  signature text;
  scope text;
  public_endpoints text[] := array['glass_resolve_scan(text,text)','glass_dispatch(uuid,text,text[])','glass_receive(uuid,jsonb)',
    'glass_read_shipment(text)','glass_release_factory_job(text,timestamptz,boolean)','glass_factory_workspace()',
    'glass_factory_update_job(uuid,bigint,text)','glass_factory_create_own_job(uuid,uuid,text,jsonb)','glass_factory_save_customer(text)',
    'glass_factory_mark_read(uuid)','glass_factory_staff(text)','glass_manage_factory_member(uuid,text,boolean)','glass_void_unused_labels(text,timestamptz)',
    'glass_factory_print_labels(uuid)','glass_correct_piece(uuid,text,text,text)'];
begin
  foreach scope in array array['public','app_private'] loop
    foreach signature in array public_endpoints loop
      execute format('revoke all on function %I.%s from public, anon, authenticated',scope,signature);
      execute format('grant execute on function %I.%s to authenticated',scope,signature);
    end loop;
  end loop;
end;
$$;
revoke all on function public.glass_order_logistics(),app_private.glass_order_logistics(text[]) from public,anon,authenticated;
grant execute on function public.glass_order_logistics(),app_private.glass_order_logistics(text[]) to authenticated;
revoke all on function public.glass_set_factory_master(uuid),app_private.glass_bind_master(uuid),
  public.glass_provision_factory_member(uuid,uuid,text,text,text),app_private.glass_provision_factory_member(uuid,uuid,text,text,text) from public,anon,authenticated;
grant usage on schema app_private to service_role;
grant execute on function public.glass_set_factory_master(uuid),app_private.glass_bind_master(uuid),
  public.glass_provision_factory_member(uuid,uuid,text,text,text),app_private.glass_provision_factory_member(uuid,uuid,text,text,text) to service_role;
revoke all on function app_private.glass_can_use_factory(text,text[]),app_private.glass_require_internal(),app_private.glass_current_scan_spec(text),
  app_private.glass_require_master(),app_private.glass_scan_pieces(text[],text),app_private.glass_signal_logistics(),app_private.glass_is_factory_identity(uuid),
  app_private.glass_protect_piece_receipts(),app_private.glass_ledger_active(text) from public,anon,authenticated;
grant execute on function app_private.glass_ledger_active(text) to authenticated;
revoke all on function app_private.handle_new_auth_user() from public,anon,authenticated;

notify pgrst, 'reload schema';
