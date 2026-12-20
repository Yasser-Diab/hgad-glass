set local lock_timeout='3s';

-- Issuing a label or loading the truck must not freeze manual receipt entry.
-- Even a damaged piece later replaced counts as a first confirmed scan.
create function app_private.glass_scan_started(in_order text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from app_private.manufacturing_piece_labels l
    join app_private.glass_shipment_pieces p on p.piece_id=l.id
    where l.order_id=in_order and p.receipt_state is not null);
$$;
revoke all on function app_private.glass_scan_started(text) from public,anon,authenticated;
grant execute on function app_private.glass_scan_started(text) to authenticated;

create or replace function app_private.glass_order_logistics(in_orders text[] default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare results jsonb;
begin
  perform app_private.glass_require_internal();
  select coalesce(jsonb_agg(to_jsonb(summary)), '[]'::jsonb) into results from (
    select label.order_id, true as labelled, bool_or(piece.receipt_state is not null) as tracked,
      count(*) filter (where label.voided_at is null and piece.shipment_id is not null and piece.receipt_state is null) as in_transit,
      count(*) filter (where label.voided_at is null and piece.receipt_state = 'received') as received,
      count(*) filter (where label.voided_at is null and piece.receipt_state = 'damaged') as damaged
    from app_private.manufacturing_piece_labels label
    left join app_private.glass_shipment_pieces piece on piece.piece_id = label.id
    where left(label.order_id,2) <> 'F:' and (in_orders is null or label.order_id = any(in_orders))
    group by label.order_id having bool_or(label.voided_at is null)
  ) summary;
  return results;
end;
$$;

create or replace function app_private.glass_protect_piece_receipts()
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
    if app_private.glass_scan_started(old.id::text) and (
      coalesce(actor_is_ledger,false) and current_setting('glass.scan_receipt_order',true) = old.id::text
    ) is not true then
      raise exception 'GLASS_USE_SCAN_RECEIVING' using errcode = '22023';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.received_quantity is not distinct from new.received_quantity
    and old.receipt_history is not distinct from new.receipt_history and old.deleted_at is not distinct from new.deleted_at then return new; end if;
  if (case when tg_op='DELETE' or old.deleted_at is distinct from new.deleted_at
        then app_private.glass_ledger_active(old.order_id::text)
        else app_private.glass_scan_started(old.order_id::text) end) and (
    coalesce(actor_is_ledger,false) and current_setting('glass.scan_receipt_order',true) = old.order_id::text
  ) is not true then
    raise exception 'GLASS_USE_SCAN_RECEIVING' using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function app_private.glass_receive(in_batch uuid, in_items jsonb)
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
    -- Lock before checking the manual baseline. A damaged piece also consumes
    -- a physical place in this row until the factory issues a replacement.
    if coalesce(current_order.collected_pieces,0) <> (select coalesce(sum(received_quantity),0)
        from public.glass_order_rows where order_id=current_order.id and deleted_at is null)
      or exists (
        with selected as (
          select l.piece_key->>0 as row_key, count(*) as incoming
          from app_private.manufacturing_piece_labels l
          join app_private.glass_scan_pieces(codes,'receive') s on s.piece_id=l.id
          where l.order_id=current_order.id::text group by l.piece_key->>0
        ), available as (
          select l.piece_key->>0 as row_key, count(*) filter (where p.receipt_state is distinct from 'damaged') as capacity
          from app_private.manufacturing_piece_labels l
          left join app_private.glass_shipment_pieces p on p.piece_id=l.id
          where l.order_id=current_order.id::text and l.voided_at is null group by l.piece_key->>0
        )
        select 1 from selected s join available a using(row_key)
        left join public.glass_order_rows r on r.id::text=s.row_key and r.order_id=current_order.id and r.deleted_at is null
        where r.id is null or coalesce(r.received_quantity,0)+s.incoming>a.capacity
      ) then raise exception 'GLASS_MANUAL_RECEIPT_LIMIT' using errcode='22023'; end if;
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

-- The contracting customer on a transferred job is HGAD. The original
-- customer stays on the job as the beneficiary; prices belong to the factory.
alter table app_private.glass_factory_customers add column is_hgad boolean not null default false;
create unique index glass_factory_hgad_customer on app_private.glass_factory_customers(supplier_id) where is_hgad;
alter table app_private.glass_factory_jobs add column beneficiary text not null default '';

create function app_private.glass_reserved_customer() returns trigger language plpgsql set search_path='' as $$
begin
  if (upper(trim(new.name))='HGAD') is distinct from new.is_hgad or (new.is_hgad and new.name<>'HGAD') then
    raise exception 'GLASS_RESERVED_CUSTOMER' using errcode='22023';
  end if;
  return new;
end;
$$;
revoke all on function app_private.glass_reserved_customer() from public,anon,authenticated;
create trigger glass_reserved_customer before insert or update of name on app_private.glass_factory_customers
  for each row execute function app_private.glass_reserved_customer();

create function app_private.glass_worksheet_beneficiary() returns trigger language plpgsql security definer set search_path='' as $$
declare recipient text:=trim(coalesce(new.worksheet->>'beneficiary',''));
begin
  if length(recipient)>160 then raise exception 'GLASS_INVALID_JOB' using errcode='22023'; end if;
  update app_private.glass_factory_jobs set beneficiary=recipient,updated_at=now()
    where id=new.job_id and supplier_id=new.supplier_id and order_id is null and beneficiary<>recipient;
  return new;
end;
$$;
revoke all on function app_private.glass_worksheet_beneficiary() from public,anon,authenticated;
create trigger glass_worksheet_beneficiary after insert or update of worksheet on app_private.glass_factory_invoices
  for each row when (new.worksheet is not null) execute function app_private.glass_worksheet_beneficiary();

-- A job ID can be reused on reassignment. Never transfer charges or history
-- between factories and never price a changed set of panels without review.
create table app_private.glass_hgad_charges (
  job_id uuid not null references app_private.glass_factory_jobs(id),
  supplier_id text not null,
  customer_id uuid not null references app_private.glass_factory_customers(id),
  issued date not null,
  revision bigint not null default 1,
  rates jsonb not null default '[]',
  gross numeric(16,2) check(gross>=0),
  total numeric(16,2) check(total>=0),
  history jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key(job_id,supplier_id)
);
alter table app_private.glass_hgad_charges enable row level security;
revoke all on app_private.glass_hgad_charges from public,anon,authenticated;
create index glass_charges_customer on app_private.glass_hgad_charges(supplier_id,customer_id,issued);
create index glass_charges_pulse on app_private.glass_hgad_charges(supplier_id,updated_at desc);

create function app_private.glass_link_hgad(in_job uuid,in_changed boolean)
returns void language plpgsql security definer set search_path='' as $$
declare job app_private.glass_factory_jobs%rowtype;
  buyer uuid;
  issued_on date;
begin
  select * into job from app_private.glass_factory_jobs where id=in_job and order_id is not null;
  if not found or job.state='withdrawn' then return; end if;
  select order_date into issued_on from public.glass_orders where id::text=job.order_id and supplier_id::text=job.supplier_id;
  if not found then return; end if;
  insert into app_private.glass_factory_customers(supplier_id,name,is_hgad) values(job.supplier_id,'HGAD',true)
    on conflict(supplier_id) where is_hgad do nothing;
  select id into strict buyer from app_private.glass_factory_customers where supplier_id=job.supplier_id and is_hgad;
  insert into app_private.glass_hgad_charges as c(job_id,supplier_id,customer_id,issued)
    values(job.id,job.supplier_id,buyer,issued_on)
    on conflict(job_id,supplier_id) do update set issued=excluded.issued,
      history=case when in_changed and c.total is not null then c.history||jsonb_build_object(
        'at',now(),'reason','specification','total',c.total,'gross',c.gross,'rates',c.rates) else c.history end,
      total=case when not in_changed then c.total end, gross=case when not in_changed then c.gross end,
      rates=case when not in_changed then c.rates else '[]'::jsonb end,revision=c.revision+1,updated_at=now();
end;
$$;
revoke all on function app_private.glass_link_hgad(uuid,boolean) from public,anon,authenticated;
create function app_private.glass_route_job() returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform app_private.glass_link_hgad(new.id,tg_op='UPDATE' and
    (old.supplier_id is distinct from new.supplier_id or old.specification is distinct from new.specification));
  return new;
end;
$$;
revoke all on function app_private.glass_route_job() from public,anon,authenticated;
create trigger glass_route_job after insert or update of supplier_id,specification on app_private.glass_factory_jobs
  for each row when(new.order_id is not null) execute function app_private.glass_route_job();
do $$ begin
  perform app_private.glass_link_hgad(id,false) from app_private.glass_factory_jobs where order_id is not null and state<>'withdrawn';
end $$;

-- Keep the linked destination and statement date in sync without sending
-- customer lists, order rows or any Manager pricing data to Supply.
create function app_private.glass_sync_destination() returns trigger language plpgsql security definer set search_path='' as $$
declare key uuid;
begin
  update app_private.glass_factory_jobs set updated_at=now(),
    customer=case when supplier_id=new.supplier_id::text then coalesce(new.customer_name,'') else customer end,
    project=case when supplier_id=new.supplier_id::text then coalesce(new.project,'') else project end
    where order_id=new.id::text and state<>'withdrawn' returning id into key;
  if key is not null and new.order_date is distinct from old.order_date then
    update app_private.glass_hgad_charges set issued=new.order_date,updated_at=now(),revision=revision+1
      where job_id=key and supplier_id=new.supplier_id::text;
  end if;
  return new;
end;
$$;
revoke all on function app_private.glass_sync_destination() from public,anon,authenticated;
create trigger glass_sync_destination after update of customer_name,project,order_date,status,supplier_id on public.glass_orders
  for each row when (old.customer_name is distinct from new.customer_name or old.project is distinct from new.project
    or old.order_date is distinct from new.order_date or old.status is distinct from new.status or old.supplier_id is distinct from new.supplier_id)
  execute function app_private.glass_sync_destination();

-- Fetch one worksheet on demand; derive the area from registered panels,
-- never from totals or unit rates supplied by the Manager database.
create function app_private.glass_charge_lines(in_job uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_agg(jsonb_build_object('description',line->>'description','code',line->>'code',
      'quantity',l.pieces,'area',l.area) order by position)
    from app_private.glass_factory_jobs j
    cross join lateral jsonb_array_elements(j.details) with ordinality d(line,position)
    join lateral (select piece_key->>0 as key, count(*) pieces,sum(width_mm*height_mm)/1000000 area
      from app_private.manufacturing_piece_labels where order_id=j.order_id and voided_at is null group by piece_key->>0) l
      on l.key=line->>'id'
    where j.id=in_job;
$$;
revoke all on function app_private.glass_charge_lines(uuid) from public,anon,authenticated;

create function app_private.glass_hgad_pricing(in_job uuid,in_revision bigint,in_rates jsonb,in_gross numeric)
returns jsonb language plpgsql security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
  job app_private.glass_factory_jobs%rowtype;
  charge app_private.glass_hgad_charges%rowtype;
  lines jsonb;
  amount numeric;
begin
  select * into job from app_private.glass_factory_jobs where id=in_job and supplier_id=factory
    and order_id is not null and state<>'withdrawn' for share;
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  if not exists(select 1 from public.glass_orders o where o.id::text=job.order_id and o.supplier_id::text=factory
      and o.status not in ('cancelled','draft','pricing') and app_private.manufacturing_specification(o.id)=job.specification)
    then raise exception 'GLASS_RECORD_CHANGED'; end if;
  select * into strict charge from app_private.glass_hgad_charges where supplier_id=factory and job_id=in_job;
  lines:=app_private.glass_charge_lines(in_job);
  if lines is null or jsonb_array_length(lines)<>jsonb_array_length(job.details) then raise exception 'GLASS_RECORD_CHANGED'; end if;
  if in_revision is null then
    return jsonb_build_object('id',job.id,'number',job.order_no,'beneficiary',job.customer,'project',job.project,
      'lines',lines,'rates',charge.rates,'gross',charge.gross,'revision',charge.revision);
  end if;
  if in_revision<>charge.revision then raise exception 'GLASS_RECORD_CHANGED'; end if;
  if jsonb_typeof(in_rates) is distinct from 'array' or jsonb_array_length(in_rates)<>jsonb_array_length(lines)
    or (in_gross is not null and (in_gross<0 or in_gross>=1e14 or in_gross<>round(in_gross,2)))
    or exists(select 1 from jsonb_array_elements(in_rates) rate where
      (rate='null'::jsonb and in_gross is null) or (rate<>'null'::jsonb and
        (jsonb_typeof(rate)<>'number' or rate::text !~ '^[0-9]{1,10}([.][0-9]{1,2})?$')))
    then raise exception 'GLASS_INVALID_PRICE' using errcode='22023'; end if;
  select coalesce(in_gross, sum(round((line->>'area')::numeric*(in_rates->>(n::int-1))::numeric,2))) into amount
    from jsonb_array_elements(lines) with ordinality x(line,n);
  update app_private.glass_hgad_charges set rates=in_rates,gross=in_gross,total=amount,
    history=history||jsonb_build_object('at',now(),'by',auth.uid(),'gross',gross,'rates',rates,'total',total),
    revision=revision+1,updated_at=now() where job_id=in_job and supplier_id=factory and revision=in_revision;
  if not found then raise exception 'GLASS_RECORD_CHANGED'; end if;
  return jsonb_build_object('total',amount);
end;
$$;
create function public.glass_hgad_pricing(in_job uuid,in_revision bigint default null,in_rates jsonb default null,in_gross numeric default null)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.glass_hgad_pricing(in_job,in_revision,in_rates,in_gross);
$$;
revoke all on function public.glass_hgad_pricing(uuid,bigint,jsonb,numeric),app_private.glass_hgad_pricing(uuid,bigint,jsonb,numeric) from public,anon,authenticated;
grant execute on function public.glass_hgad_pricing(uuid,bigint,jsonb,numeric),app_private.glass_hgad_pricing(uuid,bigint,jsonb,numeric) to authenticated;

create or replace function app_private.glass_customer_statement(in_customer uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
  customer app_private.glass_factory_customers%rowtype;
begin
  select * into customer from app_private.glass_factory_customers where id=in_customer and supplier_id=factory;
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  return jsonb_build_object('customer',to_jsonb(customer)-'supplier_id',
    'orders',coalesce((select jsonb_agg(to_jsonb(item) order by item.date,item.number) from (
      select j.id,i.issued as date,j.order_no as number,j.project,j.beneficiary,i.total as amount,i.revision,
        j.state,i.worksheet is not null as editable,false as linked
      from app_private.glass_factory_invoices i join app_private.glass_factory_jobs j on i.job_id=j.id
      where i.supplier_id=factory and i.customer_id=in_customer and j.supplier_id=factory and j.order_id is null
      union all
      select j.id,c.issued,j.order_no,j.project,j.customer,c.total,c.revision,j.state,false,true
      from app_private.glass_hgad_charges c join app_private.glass_factory_jobs j on c.job_id=j.id and c.supplier_id=j.supplier_id
        join public.glass_orders o on o.id::text=j.order_id and o.supplier_id::text=j.supplier_id
      where c.supplier_id=factory and c.customer_id=in_customer and j.state<>'withdrawn'
        and o.status not in ('cancelled','draft','pricing')
    ) item),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'date',paid,'amount',amount,'reference',reference,
      'voided',voided,'revision',revision) order by paid,id) from app_private.glass_factory_payments
      where supplier_id=factory and customer_id=in_customer),'[]'::jsonb));
end;
$$;

create or replace function app_private.glass_supply_pulse()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member app_private.glass_factory_members%rowtype;
begin
  select * into member from app_private.glass_factory_members where auth_user_id = auth.uid() and active;
  if not found then raise exception 'GLASS_FACTORY_ACCESS_REQUIRED' using errcode = '42501'; end if;
  return jsonb_build_array(member.role,
    (select max(updated_at) from app_private.glass_factory_jobs where supplier_id = member.supplier_id),
    (select max(dispatched_at) from app_private.glass_shipments where supplier_id = member.supplier_id),
    (select max(created_at) from app_private.glass_factory_notifications where supplier_id = member.supplier_id),
    (select count(*) from app_private.glass_factory_customers where supplier_id = member.supplier_id),
    case when member.role='manager' then (select max(updated_at) from app_private.glass_factory_customers where supplier_id=member.supplier_id) end,
    case when member.role='manager' then (select max(updated_at) from app_private.glass_factory_payments where supplier_id=member.supplier_id) end,
    case when member.role='manager' then (select max(updated_at) from app_private.glass_hgad_charges where supplier_id=member.supplier_id) end);
end;
$$;

create or replace function app_private.glass_supply_job(in_job uuid)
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
    withdrawn := withdrawn or not found or current_order.supplier_id::text is distinct from job.supplier_id or current_order.status in ('cancelled','draft','pricing');
    changed := not withdrawn and job.specification is distinct from app_private.manufacturing_specification(current_order.id);
  end if;
  return jsonb_build_object('id',job.id,'orderNo',job.order_no,'project',job.project,'customer',case when job.order_id is null then job.customer else 'HGAD' end,
    'beneficiary',case when job.order_id is null then job.beneficiary else job.customer end,
    'state',case when withdrawn then 'withdrawn' else job.state end,'revision',job.revision,'changed',changed,
    'own',job.order_id is null,'details',case when withdrawn then '[]'::jsonb else job.details end,
    'pieces',(select count(*) from app_private.manufacturing_piece_labels where order_id = order_key and voided_at is null),
    'loaded',(select count(*) from app_private.manufacturing_piece_labels l join app_private.glass_shipment_pieces s on s.piece_id=l.id
      where l.order_id=order_key and l.voided_at is null),
    'orderCode',case when not withdrawn then (select app_private.glass_scan_code('O',serial) from app_private.manufacturing_label_orders where order_id=order_key) end);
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

create or replace function app_private.glass_factory_print_labels(in_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare job app_private.glass_factory_jobs%rowtype;
  issued_on date;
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
  with lines as (
    select value,idx,case when job.order_id is null then idx::text else value->>'id' end as line_key
    from jsonb_array_elements(job.details) with ordinality detail(value,idx)
  )
  select jsonb_agg(jsonb_build_object('code',app_private.glass_scan_code('P',label.serial),'width_mm',label.width_mm,'height_mm',label.height_mm,
    'line',line.idx,'piece',coalesce(label.piece_key->>2,panel.idx::text),'panel',label.piece_key->>1,
    'detail',coalesce(line.value ->> 'description',''),'glassCode',coalesce(line.value ->> 'code',''))
    order by line.idx,coalesce((label.piece_key->>2)::int,panel.idx),label.serial)
  into printable from app_private.manufacturing_piece_labels label
  left join lines line on line.line_key=label.piece_key->>0
  left join lateral (select idx from jsonb_array_elements(case when jsonb_typeof(line.value#>'{drawing,panels}')='array'
    then line.value#>'{drawing,panels}' else '[]'::jsonb end) with ordinality x(v,idx)
    where v->>'id'=label.piece_key->>1 limit 1) panel on true
  where label.order_id = label_order.order_id and label.voided_at is null;
  if job.order_id is null then
    select issued into issued_on from app_private.glass_factory_invoices where job_id=in_job and supplier_id=job.supplier_id;
  else
    select order_date into issued_on from public.glass_orders where id::text=job.order_id;
  end if;
  return jsonb_build_object('orderNo',job.order_no,'project',job.project,'date',issued_on,
    'supplier',(select name from public.suppliers where id::text=job.supplier_id),
    'customer',case when job.order_id is null then job.customer else 'HGAD' end,
    'beneficiary',case when job.order_id is null then job.beneficiary else job.customer end,
    'lines',(select jsonb_agg(jsonb_build_object('quantity',v->'quantity','layers',v->'layers','mode',v->'mode',
      'panels',(select jsonb_agg(jsonb_build_object('id',p->'id','label',p->'label','code',p->'code') order by i)
        from jsonb_array_elements(case when jsonb_typeof(v#>'{drawing,panels}')='array' then v#>'{drawing,panels}' else '[]'::jsonb end) with ordinality panels(p,i))) order by n)
      from jsonb_array_elements(job.details) with ordinality detail(v,n)),
    'labels',coalesce(printable,'[]'::jsonb));
end;
$$;
