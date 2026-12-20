import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  normalizeTicketPreferences, ticketDimensions, ticketLabelsByKey, ticketLayerDimensions,
  ticketPaperSize, ticketRegistryInventory, ticketRegistryKey
} from "../src/manufacturingTickets.js";

const migration = readFileSync(new URL("../supabase/migrations/20261219135141_issue_manufacturing_piece_labels.sql", import.meta.url), "utf8");

test("100 x 50 mm replaces the old automatic default without overwriting custom or printer paper", () => {
  assert.deepEqual(ticketPaperSize(), { widthMm: 100, heightMm: 50 });
  assert.equal(normalizeTicketPreferences({ widthMm: 90, heightMm: 55 }).widthMm, 100);
  assert.equal(normalizeTicketPreferences({ widthMm: 90, heightMm: 55, printerName: "Label printer" }).widthMm, 90);
  assert.equal(normalizeTicketPreferences({ widthMm: 90, heightMm: 55, paperSizeVersion: 1 }).widthMm, 90);
  assert.equal(normalizeTicketPreferences({ widthMm: 60, heightMm: 40, measurementUnit: "cm" }).heightMm, 40);
  assert.deepEqual(ticketPaperSize({ widthMm: "0", heightMm: "oops" }), { widthMm: 100, heightMm: 50 });
});

test("unit conversion is presentation only and preserves a fractional measurement", () => {
  const dimensions = [1205.25, 804.5];
  assert.deepEqual(ticketDimensions(...dimensions), { width: "1205.25", height: "804.5", unit: "\u0645\u0645", latinUnit: "mm" });
  assert.deepEqual(ticketDimensions(...dimensions, "cm"), { width: "120.525", height: "80.45", unit: "\u0633\u0645", latinUnit: "cm" });
  assert.deepEqual(dimensions, [1205.25, 804.5]);
});

test("unequal glass layers show both dimensions but equal layers and drawn panels do not repeat them", () => {
  const layer = { width: "120.525", height: "80.45", thickness: "10mm" };
  const equal = { row: { layers: [layer, { ...layer, thickness: "6mm" }] } };
  const unequal = { row: { layers: [layer, { ...layer, width: "120.5" }] } };
  assert.deepEqual(ticketLayerDimensions(equal, "cm"), []);
  assert.deepEqual(ticketLayerDimensions({ ...unequal, panel: { id: "panel" } }, "mm"), []);
  assert.deepEqual(ticketLayerDimensions(unequal, "cm").map((size) => size.width), ["120.525", "120.5"]);
  assert.deepEqual(ticketLayerDimensions(unequal, "mm").map((size) => size.width), ["1205.25", "1205"]);
});

const USER = "00000000-0000-4000-8000-000000000001";
const ORDER = "00000000-0000-4000-8000-000000000002";
const OLD_ORDER = "00000000-0000-4000-8000-000000000004";
const ROW = "00000000-0000-4000-8000-000000000003";
const PANEL_ROW = "00000000-0000-4000-8000-000000000005";
const LEGACY_ROW = "00000000-0000-4000-8000-000000000006";
const SIGNED = "2026-12-19T12:00:00Z";

for (const identifierType of ["uuid", "text"]) {
  test(`piece labels (${identifierType}): exact saved inventory, stable reprints, no legacy or direct writes`, async (t) => {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema app_private;
      grant usage on schema app_private to authenticated;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
      create function app_private.current_user_is_active() returns boolean language sql stable
        as $$ select auth.uid() = '${USER}'::uuid; $$;
      create table public.glass_orders (
        id ${identifierType} primary key, order_no text, supplier_id ${identifierType},
        status text, collected_pieces numeric, updated_at timestamptz, created_at timestamptz default now()
      );
      create table public.glass_order_rows (
        id ${identifierType} primary key, order_id ${identifierType} not null, code text, glass_mode text,
        quantity numeric, drawing jsonb default '{}', double_gap text, triplex_pvb text, notes text,
        layer_offset jsonb, extra_direction text, layers jsonb, received_quantity numeric, receipt_history jsonb, deleted_at timestamptz
      );
      insert into public.glass_orders (id, order_no, supplier_id, status, collected_pieces, updated_at) values
        ('${ORDER}', 'GO-1000', null, 'ordered', 0, '${SIGNED}'),
        ('${OLD_ORDER}', 'GO-0999', null, 'partial', 1, '${SIGNED}');
      insert into public.glass_order_rows (id, order_id, glass_mode, quantity, layers, drawing, received_quantity) values
        ('${ROW}', '${ORDER}', 'double', 2, '[{"width":"120.525","height":"80.45","unitPrice":"1"},{"width":"100","height":"80"}]', '{}', null),
        ('${PANEL_ROW}', '${ORDER}', 'single', 1, '[{"width":"50","height":"40"}]', '{"panels":[{"id":"alpha","width":500,"height":402.1}]}', null),
        ('${LEGACY_ROW}', '${OLD_ORDER}', 'single', 2, '[{"width":"10","height":"10"}]', '{}', 1);
      insert into public.glass_order_rows (id, order_id, deleted_at, received_quantity)
      values ('00000000-0000-4000-8000-000000000007', '${ORDER}', now(), 10);
    `);
    await db.exec(migration);
    const orderBefore = (await db.query("select * from public.glass_orders order by id")).rows;
    const rowsBefore = (await db.query("select * from public.glass_order_rows order by id")).rows;
    const first = { row: { id: ROW }, rowPieceIndex: 0, widthMm: 1205.25, heightMm: 804.5 };
    const pieces = [first, { ...first, rowPieceIndex: 1 }, { row: { id: PANEL_ROW }, panel: { id: "alpha" }, widthMm: 500, heightMm: 402.1 }];
    const inventory = ticketRegistryInventory(pieces);
    const rpc = async (issue, items = inventory, updatedAt = SIGNED, order = ORDER) => (await db.query(
      "select public.manufacturing_labels_for_order($1, $2::jsonb, $3::timestamptz, $4) as result", [order, JSON.stringify(items), updatedAt, issue]
    )).rows[0].result;

    await db.exec("set role anon");
    await assert.rejects(rpc(true), /permission denied/);
    await db.exec("set role authenticated");
    await assert.rejects(rpc(true), /Active internal user required/);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ORDER]);
    await assert.rejects(rpc(true), /Active internal user required/);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [USER]);
    await assert.rejects(db.query("select * from app_private.manufacturing_piece_labels"), /permission denied/);
    assert.deepEqual(await rpc(false), { state: "unissued" });
    assert.equal((await rpc(true, inventory.slice(0, 2))).state, "stale");
    assert.equal((await rpc(true, [inventory[0], inventory[0], inventory[2]])).state, "stale");
    assert.equal((await rpc(true, inventory, "2026-12-19T13:00:00Z")).state, "stale");
    assert.equal((await rpc(true, inventory, SIGNED, OLD_ORDER)).state, "ineligible");
    const result = await rpc(true);
    assert.equal(result.state, "issued");
    assert.equal(result.labels.length, 3);
    assert.equal(new Set(result.labels.map((item) => item.id)).size, 3);
    const codeMap = ticketLabelsByKey(result);
    assert.match(codeMap.get(ticketRegistryKey(first)), /^P[0-9]{10}$/);
    assert.notEqual(codeMap.get(ticketRegistryKey(first)), codeMap.get(ticketRegistryKey(pieces[1])));
    assert.deepEqual(await rpc(false, [...inventory].reverse()), result);
    assert.deepEqual(await rpc(true), result);

    await db.exec("reset role");
    assert.deepEqual((await db.query("select * from public.glass_orders order by id")).rows, orderBefore);
    assert.deepEqual((await db.query("select * from public.glass_order_rows order by id")).rows, rowsBefore);
    await db.query("update public.glass_order_rows set layers = jsonb_set(layers, '{0,unitPrice}', '\"99\"') where id = $1", [ROW]);
    assert.deepEqual(await rpc(false), result);
    await db.query("update public.glass_order_rows set deleted_at = now() where id = $1", [PANEL_ROW]);
    assert.equal((await rpc(false)).state, "changed");
    await db.query("update public.glass_order_rows set deleted_at = null where id = $1", [PANEL_ROW]);
    await db.query("update public.glass_order_rows set notes = 'Drill 2 holes' where id = $1", [ROW]);
    assert.equal((await rpc(false)).state, "changed");
    await db.query("update public.glass_order_rows set notes = null where id = $1", [ROW]);
    await db.query("update public.glass_order_rows set layers = jsonb_set(layers, '{0,width}', '\"110\"') where id = $1", [ROW]);
    assert.equal((await rpc(false)).state, "changed");
    assert.equal((await rpc(true)).state, "changed");
    assert.equal((await db.query("select count(*)::int as total from app_private.manufacturing_piece_labels")).rows[0].total, 3);
  });
}
