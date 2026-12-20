-- Label issuance is separate from order save and receipt history. Keep the
-- registry after an order is deleted so no old barcode can be reassigned.
create table app_private.manufacturing_label_orders (
  order_id text primary key,
  serial bigint generated always as identity unique,
  specification jsonb not null,
  issued_by uuid not null,
  issued_at timestamptz not null default now()
);

create table app_private.manufacturing_piece_labels (
  id uuid primary key default gen_random_uuid(),
  serial bigint generated always as identity unique,
  order_id text not null references app_private.manufacturing_label_orders(order_id),
  voided_at timestamptz,
  piece_key jsonb not null,
  width_mm numeric not null check (width_mm > 0),
  height_mm numeric not null check (height_mm > 0)
);
create unique index manufacturing_piece_labels_active_key
  on app_private.manufacturing_piece_labels(order_id, piece_key) where voided_at is null;

alter table app_private.manufacturing_label_orders enable row level security;
alter table app_private.manufacturing_piece_labels enable row level security;
revoke all on app_private.manufacturing_label_orders, app_private.manufacturing_piece_labels
  from public, anon, authenticated;

create function app_private.manufacturing_specification(p_order_id public.glass_orders.id%type)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('supplier', saved_order.supplier_id, 'order_no', saved_order.order_no, 'created_at', saved_order.created_at, 'rows', (
    select jsonb_agg(jsonb_build_object(
      'id', row_data.id, 'code', row_data.code, 'mode', row_data.glass_mode, 'notes', row_data.notes,
      'quantity', row_data.quantity, 'drawing', row_data.drawing,
      'gap', row_data.double_gap, 'pvb', row_data.triplex_pvb, 'offset', row_data.layer_offset,
      'direction', row_data.extra_direction,
      'layers', (select jsonb_agg(layer.value - array['unitPrice', 'supplierUnitPrice', 'unit_price', 'supplier_unit_price'] order by layer.ordinality)
        from jsonb_array_elements(row_data.layers) with ordinality as layer(value, ordinality))
    ) order by row_data.id)
    from public.glass_order_rows row_data where row_data.order_id = saved_order.id and row_data.deleted_at is null
  )) from public.glass_orders saved_order where saved_order.id = p_order_id;
$$;

create function app_private.glass_scan_code(prefix text, serial bigint)
returns text language sql immutable strict set search_path = '' as $$
  select prefix || lpad(serial::text, greatest(10, length(serial::text)), '0');
$$;

revoke all on function app_private.manufacturing_specification(public.glass_orders.id%type) from public, anon, authenticated;
revoke all on function app_private.glass_scan_code(text, bigint) from public, anon, authenticated;

create function app_private.manufacturing_labels_for_order(
  p_order_id public.glass_orders.id%type,
  p_inventory jsonb,
  p_order_updated_at timestamptz,
  p_issue boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  saved_order public.glass_orders%rowtype;
  current_specification jsonb;
  issued_specification jsonb;
  expected_inventory jsonb;
  submitted_inventory jsonb;
  expected_count numeric;
  label_count integer;
begin
  if auth.uid() is null or (select app_private.current_user_is_active()) is not true then
    raise exception 'Active internal user required.' using errcode = '42501';
  end if;

  -- Serialize issuance and changes with the established order saver.
  if p_issue then
    select * into saved_order from public.glass_orders where id = p_order_id for update;
  else
    select * into saved_order from public.glass_orders where id = p_order_id for share;
  end if;
  if not found then return jsonb_build_object('state', 'missing'); end if;

  select registered.specification into issued_specification
  from app_private.manufacturing_label_orders registered where registered.order_id = saved_order.id::text and exists (
    select 1 from app_private.manufacturing_piece_labels label where label.order_id = registered.order_id and label.voided_at is null
  );
  if issued_specification is null and not coalesce(p_issue, false) then
    return jsonb_build_object('state', 'unissued');
  end if;
  if p_order_updated_at is distinct from saved_order.updated_at then
    return jsonb_build_object('state', 'stale');
  end if;
  if jsonb_typeof(p_inventory) is distinct from 'array' then
    return jsonb_build_object('state', 'invalid');
  end if;
  if jsonb_array_length(p_inventory) not between 1 and 5000 then
    return jsonb_build_object('state', 'invalid');
  end if;

  perform 1 from public.glass_order_rows where order_id = saved_order.id and deleted_at is null for share;
  if issued_specification is null and (
    coalesce(saved_order.status, '') not in ('ordered', 'fabrication', 'ready')
    or coalesce(saved_order.collected_pieces, 0) > 0
    or exists (
      select 1 from public.glass_order_rows row_data
      where row_data.order_id = saved_order.id and row_data.deleted_at is null and (
        coalesce(row_data.received_quantity, 0) > 0 or coalesce(row_data.receipt_history, '[]'::jsonb) <> '[]'::jsonb
      )
    )
  ) then return jsonb_build_object('state', 'ineligible'); end if;

  current_specification := app_private.manufacturing_specification(saved_order.id);

  if issued_specification is not null and current_specification is distinct from issued_specification then
    return jsonb_build_object('state', 'changed');
  end if;

  if issued_specification is null then
    select sum(coalesce(nullif(case when row_data.glass_mode = 'single' and jsonb_typeof(row_data.drawing -> 'panels') = 'array'
      then jsonb_array_length(row_data.drawing -> 'panels') end, 0), greatest(0, floor(row_data.quantity))))
    into expected_count from public.glass_order_rows row_data
    where row_data.order_id = saved_order.id and row_data.deleted_at is null;
    if expected_count is distinct from jsonb_array_length(p_inventory)::numeric then
      return jsonb_build_object('state', 'stale');
    end if;

    with sources as (
      select row_data.*, case
        when row_data.glass_mode = 'single' and jsonb_typeof(row_data.drawing -> 'panels') = 'array'
        then row_data.drawing -> 'panels' else '[]'::jsonb end as panels
      from public.glass_order_rows row_data where row_data.order_id = saved_order.id and row_data.deleted_at is null
    ), piece_dimensions as (
      select jsonb_build_array(source.id::text, panel.value ->> 'id', null) as key,
        round(nullif(replace(panel.value ->> 'width', ',', '.'), '')::numeric, 3) as width_mm,
        round(nullif(replace(panel.value ->> 'height', ',', '.'), '')::numeric, 3) as height_mm
      from sources source cross join lateral jsonb_array_elements(source.panels) panel
      union all
      select jsonb_build_array(source.id::text, null, piece.number), dimensions.width_mm, dimensions.height_mm
      from sources source
      cross join lateral (select
        round(max(nullif(replace(layer.value ->> 'width', ',', '.'), '')::numeric) * 10, 3) as width_mm,
        round(max(nullif(replace(layer.value ->> 'height', ',', '.'), '')::numeric) * 10, 3) as height_mm
        from jsonb_array_elements(source.layers) layer) dimensions
      cross join lateral generate_series(1, least(5001, greatest(0, floor(source.quantity)))::integer) piece(number)
      where jsonb_array_length(source.panels) = 0
    )
    select count(*)::integer, jsonb_agg(to_jsonb(piece_dimensions) order by key)
    into label_count, expected_inventory from piece_dimensions;
    if label_count not between 1 and 5000 then return jsonb_build_object('state', 'invalid'); end if;
  else
    select jsonb_agg(jsonb_build_object('key', label.piece_key, 'width_mm', label.width_mm, 'height_mm', label.height_mm) order by label.piece_key)
    into expected_inventory from app_private.manufacturing_piece_labels label
    where label.order_id = saved_order.id::text and label.voided_at is null;
  end if;

  select jsonb_agg(entry.value order by entry.value -> 'key') into submitted_inventory
  from jsonb_array_elements(p_inventory) entry;
  if expected_inventory is distinct from submitted_inventory then
    return jsonb_build_object('state', 'stale');
  end if;

  if issued_specification is null then
    insert into app_private.manufacturing_label_orders (order_id, specification, issued_by)
    values (saved_order.id::text, current_specification, auth.uid())
    on conflict (order_id) do update set specification = excluded.specification, issued_by = excluded.issued_by,
      issued_at = now(), serial = default;
    insert into app_private.manufacturing_piece_labels (order_id, piece_key, width_mm, height_mm)
    select saved_order.id::text, entry.value -> 'key', (entry.value ->> 'width_mm')::numeric, (entry.value ->> 'height_mm')::numeric
    from jsonb_array_elements(expected_inventory) entry order by entry.value -> 'key';
  end if;

  return jsonb_build_object('state', 'issued', 'orderCode', (
    select app_private.glass_scan_code('O', registered.serial)
    from app_private.manufacturing_label_orders registered where registered.order_id = saved_order.id::text
  ), 'labels', (
    select jsonb_agg(jsonb_build_object('key', label.piece_key, 'id', label.id,
      'code', app_private.glass_scan_code('P', label.serial)) order by label.piece_key)
    from app_private.manufacturing_piece_labels label where label.order_id = saved_order.id::text and label.voided_at is null
  ));
end;
$$;

create function public.manufacturing_labels_for_order(
  p_order_id public.glass_orders.id%type,
  p_inventory jsonb,
  p_order_updated_at timestamptz,
  p_issue boolean default false
) returns jsonb
language sql security invoker set search_path = ''
as $$ select app_private.manufacturing_labels_for_order(p_order_id, p_inventory, p_order_updated_at, p_issue); $$;

revoke all on function public.manufacturing_labels_for_order(public.glass_orders.id%type, jsonb, timestamptz, boolean)
  from public, anon;
revoke all on function app_private.manufacturing_labels_for_order(public.glass_orders.id%type, jsonb, timestamptz, boolean)
  from public, anon;
grant execute on function public.manufacturing_labels_for_order(public.glass_orders.id%type, jsonb, timestamptz, boolean)
  to authenticated;
grant execute on function app_private.manufacturing_labels_for_order(public.glass_orders.id%type, jsonb, timestamptz, boolean)
  to authenticated;

notify pgrst, 'reload schema';
