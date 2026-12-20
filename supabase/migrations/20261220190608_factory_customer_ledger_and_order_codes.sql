-- Keep the order code printable before piece issuance, without enabling scan-only receipt.
-- Reservations and issued orders use the same sequence. Voided codes are never recycled.
set local lock_timeout = '4s';
create table app_private.glass_report_codes (
  order_id text primary key,
  serial bigint not null unique,
  specification jsonb not null
);
alter table app_private.glass_report_codes enable row level security;
revoke all on app_private.glass_report_codes from public,anon,authenticated;

create function app_private.glass_order_report_code(in_order text,in_number text,in_revision timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  saved public.glass_orders%rowtype;
  reg app_private.manufacturing_label_orders%rowtype;
  spec jsonb;
  chosen bigint;
begin
  perform app_private.glass_require_internal();
  select * into saved from public.glass_orders where id::text=in_order for share;
  if not found or saved.order_no is distinct from in_number then return jsonb_build_object('state','missing'); end if;
  if in_revision is not null and saved.updated_at is distinct from in_revision then return jsonb_build_object('state','stale'); end if;
  spec := app_private.manufacturing_specification(saved.id);
  select * into reg from app_private.manufacturing_label_orders where order_id=in_order;
  if found and exists(select 1 from app_private.manufacturing_piece_labels where order_id=in_order and voided_at is null) then
    if reg.specification is distinct from spec then return jsonb_build_object('state','changed'); end if;
    chosen := reg.serial;
  else
    select serial into chosen from app_private.glass_report_codes where order_id=in_order and specification=spec;
    if not found then
      insert into app_private.glass_report_codes as old(order_id,serial,specification)
        values(in_order,nextval(pg_get_serial_sequence('app_private.manufacturing_label_orders','serial')),spec)
        on conflict(order_id) do update set
          serial=case when old.specification=excluded.specification then old.serial else excluded.serial end,
          specification=excluded.specification returning serial into chosen;
    end if;
  end if;
  return jsonb_build_object('state','ok','code',app_private.glass_scan_code('O',chosen));
end;
$$;

-- INSERT ... ON CONFLICT DO UPDATE fires both before triggers: consume only AFTER.
create function app_private.glass_attach_report_code() returns trigger language plpgsql security definer set search_path='' as $$
declare reserved bigint;
begin
  if left(new.order_id,2)='F:' then return new; end if;
  if tg_when='AFTER' then
    delete from app_private.glass_report_codes where order_id=new.order_id;
  else
    select serial into reserved from app_private.glass_report_codes
      where order_id=new.order_id and specification=new.specification;
    if found then new.serial:=reserved; end if;
  end if;
  return new;
end;
$$;
revoke all on function app_private.glass_attach_report_code() from public,anon,authenticated;
create trigger glass_attach_report_code before insert or update of serial on app_private.manufacturing_label_orders
  for each row execute function app_private.glass_attach_report_code();
create trigger glass_consume_report_code after insert or update of serial on app_private.manufacturing_label_orders
  for each row execute function app_private.glass_attach_report_code();

-- Confirm the exact label set, including replacement pieces, without retransmitting UUIDs and inventory.
create function app_private.glass_check_piece_codes(in_order text,in_revision timestamptz,in_codes text[])
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  perform app_private.glass_require_internal();
  return cardinality(in_codes) between 1 and 5000 and exists (
    select 1 from public.glass_orders o join app_private.manufacturing_label_orders l on l.order_id=o.id::text
    where l.order_id=in_order and o.updated_at=in_revision and l.specification=app_private.manufacturing_specification(o.id)
      and (select array_agg(app_private.glass_scan_code('P',serial) order by serial)
           from app_private.manufacturing_piece_labels where order_id=in_order and voided_at is null) = in_codes);
end;
$$;

-- Customer financial data is never part of the factory job, shipment or notification payload.
alter table app_private.glass_factory_customers
  add column phone text not null default '',
  add column address text not null default '',
  add column notes text not null default '',
  add column revision bigint not null default 1,
  add column updated_at timestamptz not null default now();
create table app_private.glass_factory_invoices (
  job_id uuid primary key references app_private.glass_factory_jobs(id),
  supplier_id text not null,
  customer_id uuid not null references app_private.glass_factory_customers(id),
  issued date,
  total numeric(16,2) check(total>=0),
  worksheet jsonb,
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);
create index glass_factory_invoice_customer on app_private.glass_factory_invoices(supplier_id,customer_id,issued);
create table app_private.glass_factory_payments (
  id uuid primary key,
  supplier_id text not null,
  customer_id uuid not null references app_private.glass_factory_customers(id),
  paid date not null,
  amount numeric(16,2) not null check(amount>0),
  reference text not null check(length(reference)<=300),
  voided boolean not null default false,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  history jsonb not null default '[]'
);
create index glass_factory_payment_customer on app_private.glass_factory_payments(supplier_id,customer_id,paid);
alter table app_private.glass_factory_invoices enable row level security;
alter table app_private.glass_factory_payments enable row level security;
revoke all on app_private.glass_factory_invoices,app_private.glass_factory_payments from public,anon,authenticated;

-- Link only supplier-private jobs to the exact unique customer within their own factory.
-- Old clients can continue to use the original creation RPC.
create function app_private.glass_link_private_invoice() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into app_private.glass_factory_invoices(job_id,supplier_id,customer_id)
    select new.id,new.supplier_id,c.id from app_private.glass_factory_customers c
    where c.supplier_id=new.supplier_id and c.name=new.customer on conflict do nothing;
  return new;
end;
$$;
revoke all on function app_private.glass_link_private_invoice() from public,anon,authenticated;
create trigger glass_link_private_invoice after insert on app_private.glass_factory_jobs
  for each row when (new.order_id is null) execute function app_private.glass_link_private_invoice();
insert into app_private.glass_factory_invoices(job_id,supplier_id,customer_id)
  select j.id,j.supplier_id,c.id from app_private.glass_factory_jobs j
  join app_private.glass_factory_customers c on c.supplier_id=j.supplier_id and c.name=j.customer
  where j.order_id is null on conflict do nothing;

create function app_private.glass_billing_supplier() returns text language plpgsql stable security definer set search_path='' as $$
declare factory text;
begin
  select supplier_id into factory from app_private.glass_factory_members where auth_user_id=auth.uid() and active and role='manager';
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  return factory;
end;
$$;
revoke all on function app_private.glass_billing_supplier() from public,anon,authenticated;

create function app_private.glass_customer_record(in_id uuid,in_revision bigint,in_name text,in_phone text,in_address text,in_notes text)
returns uuid language plpgsql security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
begin
  if length(trim(coalesce(in_name,''))) not between 1 and 160 or length(in_phone)>64 or length(in_address)>300 or length(in_notes)>1000
  then raise exception 'GLASS_INVALID_CUSTOMER' using errcode='22023'; end if;
  if in_revision=0 then
    insert into app_private.glass_factory_customers(id,supplier_id,name,phone,address,notes)
      values(in_id,factory,trim(in_name),trim(in_phone),trim(in_address),trim(in_notes));
  else
    update app_private.glass_factory_customers set name=trim(in_name),phone=trim(in_phone),address=trim(in_address),
      notes=trim(in_notes),revision=revision+1,updated_at=now()
      where id=in_id and supplier_id=factory and revision=in_revision;
    if not found then raise exception 'GLASS_RECORD_CHANGED'; end if;
  end if;
  return in_id;
end;
$$;

create function app_private.glass_customer_payment(in_id uuid,in_customer uuid,in_revision bigint,in_paid date,in_amount numeric,in_reference text,in_void boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
begin
  if not exists(select 1 from app_private.glass_factory_customers where id=in_customer and supplier_id=factory)
  then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  if in_amount<=0 or in_amount<>round(in_amount,2) or in_amount::text in ('NaN','Infinity') or not isfinite(in_paid) then
    raise exception 'GLASS_INVALID_AMOUNT' using errcode='22023'; end if;
  if in_revision=0 and not in_void then
    insert into app_private.glass_factory_payments(id,supplier_id,customer_id,paid,amount,reference,updated_by)
      values(in_id,factory,in_customer,in_paid,in_amount,trim(in_reference),auth.uid()) on conflict do nothing;
    if not found and not exists(select 1 from app_private.glass_factory_payments where id=in_id and customer_id=in_customer and supplier_id=factory
      and amount=in_amount and paid=in_paid and reference=trim(in_reference) and revision=1 and not voided)
      then raise exception 'GLASS_RECORD_CHANGED'; end if;
  else
    update app_private.glass_factory_payments p set history=history||jsonb_build_array(to_jsonb(p)-'history'),
      paid=case when in_void then paid else in_paid end, amount=case when in_void then amount else in_amount end,
      reference=case when in_void then reference else trim(in_reference) end, voided=in_void,
      revision=revision+1,updated_at=now(),updated_by=auth.uid()
      where id=in_id and supplier_id=factory and customer_id=in_customer and revision=in_revision and not voided;
    if not found then raise exception 'GLASS_RECORD_CHANGED'; end if;
  end if;
  return in_id;
end;
$$;

-- The ledger reads only the selected customer's totals, not worksheets or payment history.
create function app_private.glass_customer_statement(in_customer uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
  customer app_private.glass_factory_customers%rowtype;
begin
  select * into customer from app_private.glass_factory_customers where id=in_customer and supplier_id=factory;
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  return jsonb_build_object('customer',to_jsonb(customer)-'supplier_id',
    'orders',coalesce((select jsonb_agg(jsonb_build_object('id',i.job_id,'date',i.issued,'number',j.order_no,'project',j.project,
      'amount',i.total,'revision',i.revision,'state',j.state,'editable',i.worksheet is not null) order by i.issued,j.order_no)
      from app_private.glass_factory_invoices i join app_private.glass_factory_jobs j on i.job_id=j.id
      where i.supplier_id=factory and i.customer_id=in_customer and j.supplier_id=factory and j.order_id is null),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'date',paid,'amount',amount,'reference',reference,
      'voided',voided,'revision',revision) order by paid,id) from app_private.glass_factory_payments
      where supplier_id=factory and customer_id=in_customer),'[]'::jsonb));
end;
$$;

create function app_private.glass_own_worksheet(in_job uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
  answer jsonb;
begin
  select jsonb_build_object('id',j.id,'orderNo',j.order_no,'project',j.project,'date',i.issued,'revision',i.revision,
    'customerId',c.id,'customerName',c.name,'worksheet',i.worksheet,'orderCode',app_private.glass_scan_code('O',l.serial))
    into answer from app_private.glass_factory_invoices i join app_private.glass_factory_jobs j on j.id=i.job_id
    join app_private.glass_factory_customers c on c.id=i.customer_id
    join app_private.manufacturing_label_orders l on l.order_id='F:'||j.id::text
    where j.id=in_job and j.order_id is null and j.supplier_id=factory and i.supplier_id=factory and c.supplier_id=factory;
  if answer is null then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  return answer;
end;
$$;

create function app_private.glass_save_own_worksheet(in_job uuid,in_customer uuid,in_project text,in_date date,in_items jsonb,
  in_worksheet jsonb,in_total numeric,in_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare factory text:=app_private.glass_billing_supplier();
  buyer text;
  job app_private.glass_factory_jobs%rowtype;
  invoice app_private.glass_factory_invoices%rowtype;
  order_key text:='F:'||in_job::text;
  parts jsonb;
begin
  select name into buyer from app_private.glass_factory_customers where id=in_customer and supplier_id=factory for share;
  if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
  if in_total is null or in_total<0 or in_total::text in ('NaN','Infinity') or in_total<>round(in_total,2) or in_date is null or not isfinite(in_date)
    or jsonb_typeof(in_worksheet->'rows') is distinct from 'array' or jsonb_array_length(in_worksheet->'rows') not between 1 and 200
    or jsonb_typeof(in_items) is distinct from 'array' or jsonb_array_length(in_items) not between 1 and 200 or length(in_project)>160
    or exists(select 1 from jsonb_array_elements(in_items) item where nullif(trim(item->>'description'),'') is null or length(item->>'description')>250
      or coalesce(item->>'quantity','') !~ '^[1-9][0-9]{0,3}$' or coalesce(item->>'widthMm','') !~ '^[0-9]{1,5}([.][0-9]{1,3})?$'
      or coalesce(item->>'heightMm','') !~ '^[0-9]{1,5}([.][0-9]{1,3})?$')
  then raise exception 'GLASS_INVALID_JOB' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(in_items) item where (item->>'widthMm')::numeric<=0 or (item->>'heightMm')::numeric<=0)
    or (select sum((item->>'quantity')::int) from jsonb_array_elements(in_items) item)>5000
  then raise exception 'GLASS_INVALID_JOB' using errcode='22023'; end if;
  -- A change to a smaller layer matters even if the maximum panel dimensions do not change.
  select jsonb_agg(jsonb_build_object('code',left(item->>'code',100),'description',item->>'description',
    'layers',coalesce((select jsonb_agg(jsonb_build_object('width',layer->>'width','height',layer->>'height',
      'glassType',layer->>'glassType','thickness',layer->>'thickness') order by idx)
      from jsonb_array_elements(item->'layers') with ordinality layers(layer,idx)), '[]'::jsonb),
    'widthMm',item->>'widthMm','heightMm',item->>'heightMm','quantity',item->>'quantity') order by ord)
    into parts from jsonb_array_elements(in_items) with ordinality x(item,ord);

  if in_revision=0 then
    perform app_private.glass_factory_create_own_job(in_job,in_customer,in_project,parts);
    update app_private.glass_factory_invoices set issued=in_date,total=in_total,worksheet=in_worksheet
      where job_id=in_job and supplier_id=factory and customer_id=in_customer and worksheet is null;
    if not found and not exists(select 1 from app_private.glass_factory_invoices where job_id=in_job and supplier_id=factory
      and customer_id=in_customer and worksheet=in_worksheet and total=in_total and issued=in_date and revision=1)
    then raise exception 'GLASS_RECORD_CHANGED'; end if;
  else
    select * into job from app_private.glass_factory_jobs where id=in_job and supplier_id=factory and order_id is null for update;
    if not found then raise exception 'GLASS_ACCESS_DENIED' using errcode='42501'; end if;
    select * into invoice from app_private.glass_factory_invoices where job_id=in_job and supplier_id=factory
      and customer_id=in_customer and revision=in_revision and worksheet is not null for update;
    if not found then raise exception 'GLASS_RECORD_CHANGED'; end if;
    if job.details is distinct from parts then
      if job.state<>'new' or exists (select 1 from app_private.manufacturing_piece_labels l
         join app_private.glass_shipment_pieces s on s.piece_id=l.id where l.order_id=order_key)
      then raise exception 'GLASS_JOB_LOCKED'; end if;
      update app_private.manufacturing_piece_labels set voided_at=now() where order_id=order_key and voided_at is null;
      update app_private.glass_factory_jobs set details=parts where id=in_job;
      update app_private.manufacturing_label_orders set serial=default,specification=app_private.glass_current_scan_spec(order_key),
        issued_by=auth.uid(),issued_at=now() where order_id=order_key;
      insert into app_private.manufacturing_piece_labels(order_id,piece_key,width_mm,height_mm)
        select order_key,jsonb_build_array(idx,null,piece), (item->>'widthMm')::numeric,(item->>'heightMm')::numeric
        from jsonb_array_elements(parts) with ordinality line(item,idx)
        cross join lateral generate_series(1,(item->>'quantity')::int) piece order by idx,piece;
    end if;
    update app_private.glass_factory_jobs set project=trim(in_project),customer=buyer,revision=revision+1,updated_at=now() where id=in_job;
    update app_private.glass_factory_invoices set issued=in_date,total=in_total,worksheet=in_worksheet,revision=revision+1,updated_at=now() where job_id=in_job;
  end if;
  return (select jsonb_build_object('id',j.id,'orderNo',j.order_no,'revision',i.revision,'changed',job.details is not null and job.details<>parts,
    'orderCode',app_private.glass_scan_code('O',l.serial)) from app_private.glass_factory_jobs j
    join app_private.glass_factory_invoices i on i.job_id=j.id join app_private.manufacturing_label_orders l on l.order_id=order_key
    where j.id=in_job and i.supplier_id=factory);
end;
$$;

-- Fast refresh for the billing window. Jobs already carry updated_at in the standard pulse.
create index glass_factory_payments_recent on app_private.glass_factory_payments(supplier_id,updated_at desc);
create index glass_factory_customers_recent on app_private.glass_factory_customers(supplier_id,updated_at desc);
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
    case when member.role='manager' then (select max(updated_at) from app_private.glass_factory_payments where supplier_id=member.supplier_id) end);
end;
$$;

create function public.glass_order_report_code(in_order text,in_number text,in_revision timestamptz)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.glass_order_report_code(in_order,in_number,in_revision);
$$;
revoke all on function public.glass_order_report_code(text,text,timestamptz),app_private.glass_order_report_code(text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.glass_order_report_code(text,text,timestamptz),app_private.glass_order_report_code(text,text,timestamptz) to authenticated;

create function public.glass_check_piece_codes(in_order text,in_revision timestamptz,in_codes text[])
returns boolean language sql stable security invoker set search_path='' as $$
  select app_private.glass_check_piece_codes(in_order,in_revision,in_codes);
$$;
revoke all on function public.glass_check_piece_codes(text,timestamptz,text[]),app_private.glass_check_piece_codes(text,timestamptz,text[]) from public,anon,authenticated;
grant execute on function public.glass_check_piece_codes(text,timestamptz,text[]),app_private.glass_check_piece_codes(text,timestamptz,text[]) to authenticated;

create function public.glass_customer_record(in_id uuid,in_revision bigint,in_name text,in_phone text,in_address text,in_notes text)
returns uuid language sql security invoker set search_path='' as $$
  select app_private.glass_customer_record(in_id,in_revision,in_name,in_phone,in_address,in_notes);
$$;
revoke all on function public.glass_customer_record(uuid,bigint,text,text,text,text),app_private.glass_customer_record(uuid,bigint,text,text,text,text) from public,anon,authenticated;
grant execute on function public.glass_customer_record(uuid,bigint,text,text,text,text),app_private.glass_customer_record(uuid,bigint,text,text,text,text) to authenticated;

create function public.glass_customer_payment(in_id uuid,in_customer uuid,in_revision bigint,in_paid date,in_amount numeric,in_reference text,in_void boolean)
returns uuid language sql security invoker set search_path='' as $$
  select app_private.glass_customer_payment(in_id,in_customer,in_revision,in_paid,in_amount,in_reference,in_void);
$$;
revoke all on function public.glass_customer_payment(uuid,uuid,bigint,date,numeric,text,boolean),app_private.glass_customer_payment(uuid,uuid,bigint,date,numeric,text,boolean) from public,anon,authenticated;
grant execute on function public.glass_customer_payment(uuid,uuid,bigint,date,numeric,text,boolean),app_private.glass_customer_payment(uuid,uuid,bigint,date,numeric,text,boolean) to authenticated;

create function public.glass_customer_statement(in_customer uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_private.glass_customer_statement(in_customer);
$$;
revoke all on function public.glass_customer_statement(uuid),app_private.glass_customer_statement(uuid) from public,anon,authenticated;
grant execute on function public.glass_customer_statement(uuid),app_private.glass_customer_statement(uuid) to authenticated;

create function public.glass_own_worksheet(in_job uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_private.glass_own_worksheet(in_job);
$$;
revoke all on function public.glass_own_worksheet(uuid),app_private.glass_own_worksheet(uuid) from public,anon,authenticated;
grant execute on function public.glass_own_worksheet(uuid),app_private.glass_own_worksheet(uuid) to authenticated;

create function public.glass_save_own_worksheet(in_job uuid,in_customer uuid,in_project text,in_date date,in_items jsonb,
  in_worksheet jsonb,in_total numeric,in_revision bigint)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.glass_save_own_worksheet(in_job,in_customer,in_project,in_date,in_items,in_worksheet,in_total,in_revision);
$$;
revoke all on function public.glass_save_own_worksheet(uuid,uuid,text,date,jsonb,jsonb,numeric,bigint),app_private.glass_save_own_worksheet(uuid,uuid,text,date,jsonb,jsonb,numeric,bigint) from public,anon,authenticated;
grant execute on function public.glass_save_own_worksheet(uuid,uuid,text,date,jsonb,jsonb,numeric,bigint),app_private.glass_save_own_worksheet(uuid,uuid,text,date,jsonb,jsonb,numeric,bigint) to authenticated;
notify pgrst,'reload schema';
