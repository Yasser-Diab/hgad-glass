import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const sql = (name) => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), "utf8");
const labels = sql("20261219135141_issue_manufacturing_piece_labels");
const logistics = sql("20261219144559_glass_logistics_and_factory_access");
const leanSync = sql("20261219181442_linked_workspaces_and_lean_sync");
const supplyLogin = sql("20261220125901_supply_login_and_label_signal");
const accounts = sql("20261220190608_factory_customer_ledger_and_order_codes");
const linked = sql("20261220192456_supplier_beneficiaries_and_manual_receiving");
const team = sql("20261222141144_factory_team_settings");
const registration = sql("20261222155848_atomic_supply_registration");
const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12,"0")}`;
const date = "2026-12-19T12:00:00Z";

async function fixture(type = "text", connection, lean = false) {
  const db = connection || new PGlite();
  try {
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
      end $$;
      create schema auth; create schema app_private;
      grant usage on schema app_private to authenticated;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}');
      create table public.users(auth_user_id uuid,display_name text,role text,is_active boolean,id text default gen_random_uuid()::text,
        username text,email text,last_login_at timestamptz,can_view_costs boolean default false);
      create table public.suppliers(id ${type} primary key,name text);
      create table public.customers(id ${type} primary key,name text);
      create table public.supplier_payments(id ${type} primary key);
      create table public.learned_options(id ${type} primary key);
      create table public.app_settings(key text primary key);
      create table public.glass_orders(id ${type} primary key,supplier_id ${type},order_no text,status text,project text,customer_name text,
        order_date date default '2026-01-01',collected_pieces numeric default 0,status_revision bigint default 0,totals jsonb default '{}',supplier_lump_sum_cost numeric,created_at timestamptz default now(),updated_at timestamptz default '${date}');
      create table public.glass_order_rows(id ${type} primary key,order_id ${type},line_no int,code text,quantity numeric,description text,
        glass_mode text,notes text,layer_offset jsonb,extra_direction text, double_gap text,triplex_pvb text,layers jsonb,drawing jsonb default '{}',
        supplier_unit_price numeric,supplier_material_unit_price numeric,supplier_cost numeric,
        received_quantity numeric, receipt_history jsonb default '[]',deleted_at timestamptz,updated_at timestamptz default now());
      create table public.glass_sync_state(id boolean primary key,revision bigint default 0,updated_at timestamptz);
      insert into public.glass_sync_state(id) values(true);
      create function app_private.current_user_is_active() returns boolean language sql stable security definer as $$
        select exists(select 1 from public.users where auth_user_id = auth.uid() and is_active) $$;
      create function app_private.current_user_is_admin() returns boolean language sql stable security definer as $$
        select exists(select 1 from public.users where auth_user_id = auth.uid() and is_active and role = 'admin') $$;
      create function app_private.current_user_can_view_costs() returns boolean language sql stable security definer as $$
        select app_private.current_user_is_admin() $$;
      create function public.fixture_internal_loader() returns bigint language sql security definer as $$
        select count(*) from public.glass_orders where app_private.current_user_is_active() $$;
      create function public.save_glass_order_atomic(p_order jsonb,p_rows jsonb) returns jsonb language plpgsql security definer as $$
      begin
        update public.glass_orders set collected_pieces=(p_order ->> 'collected_pieces')::numeric, project=p_order ->> 'project' where id::text=p_order ->> 'id';
        update public.glass_order_rows row_data set received_quantity=(item ->> 'received_quantity')::numeric,receipt_history=item -> 'receipt_history'
        from jsonb_array_elements(p_rows) item where row_data.id::text=item ->> 'id';
        return jsonb_build_object('ok',true);
      end $$;
      insert into auth.users values
        ('${uuid(1)}','master@example.test',now(),'{}'),('${uuid(2)}','operator@example.test',now(),'{}'),
        ('${uuid(3)}','a@example.test',now(),'{"glass_factory_only":true,"supply_supplier":"${uuid(10)}","supply_master":"${uuid(1)}"}'),('${uuid(4)}','b@example.test',now(),'{"glass_factory_only":true,"supply_supplier":"${uuid(11)}","supply_master":"${uuid(1)}"}'),
        ('${uuid(5)}','guest@example.test',now(),'{}');
      insert into public.users values ('${uuid(1)}','Master','admin',true),('${uuid(2)}','Operator','user',true);
      insert into public.suppliers values ('${uuid(10)}','Factory A'),('${uuid(11)}','Factory B');
      insert into public.glass_orders(id,supplier_id,order_no,status,project,customer_name) values
        ('${uuid(20)}','${uuid(10)}','GO-0010','ready','Building A','Buyer'),('${uuid(21)}','${uuid(10)}','GO-0011','ordered','Building B','Buyer'),
        ('${uuid(22)}','${uuid(11)}','GO-0012','ready','Building C','Buyer'),('${uuid(23)}','${uuid(10)}','GO-0013','ready','','Buyer');
      insert into public.glass_order_rows(id,order_id,line_no,code,quantity,description,glass_mode,layers) values
        ('${uuid(30)}','${uuid(20)}',1,'A','2','Double','double','[{"width":"100","height":"50","unitPrice":"99"}]'),
        ('${uuid(31)}','${uuid(21)}',1,'B','2','Single','single','[{"width":"100","height":"50"}]'),
        ('${uuid(32)}','${uuid(22)}',1,'C','1','Single','single','[{"width":"100","height":"50"}]'),
        ('${uuid(33)}','${uuid(23)}',1,'D','1','Single','single','[{"width":"100","height":"50"}]');
    `);
    await db.exec(labels);
    await db.exec(logistics);
    if (lean) {
      await db.exec(`create trigger on_auth_user_created_create_app_profile after insert on auth.users
        for each row execute function app_private.handle_new_auth_user()`);
      await db.exec(leanSync + "\n" + supplyLogin + "\n" + accounts + "\n" + linked + "\n" + team + "\n" + registration);
    }
    return db;
  } catch (error) {
    if (!connection) await db.close();
    throw new Error(`${error.message} at SQL position ${error.position || error.internalPosition || "unknown"}`);
  }
}

const one = async (db, query, args = []) => Object.values((await db.query(query,args)).rows[0])[0];
async function as(db, number, role = "authenticated") {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[number ? uuid(number) : ""]);
}
const issue = (db, order, count) => one(db,"select public.manufacturing_labels_for_order($1,$2::jsonb,$3,true)",[
  uuid(order), JSON.stringify(Array.from({length: count},(_,i) => ({key:[uuid(order + 10),null,i+1],width_mm:1000,height_mm:500}))), date
]);
const scan = (db, code, mode) => one(db,"select public.glass_resolve_scan($1,$2)",[code,mode]);
const dispatch = (db, number, codes) => one(db,"select public.glass_dispatch($1,'Truck 23',$2::text[])",[uuid(number),codes]);
const receive = (db, number, items) => one(db,"select public.glass_receive($1,$2::jsonb)",[uuid(number),JSON.stringify(items)]);
const received = (code) => ({code,state:"received"});

test("report code is stable without changing manual receipt; issued, replaced and void labels are checked",async t=>{
  const db=await fixture("text",null,true);
  t.after(()=>db.close());
  await as(db,1);
  const report=()=>one(db,"select public.glass_order_report_code($1,'GO-0010',$2)",[uuid(20),date]);
  const first=await report();
  assert.match(first.code,/^O\d{10}$/);
  assert.deepEqual(await report(),first);
  assert.deepEqual(await one(db,"select public.glass_order_logistics()"),[]);
  const result=await issue(db,20,2);
  assert.equal(result.orderCode,first.code);
  const check=()=>one(db,"select public.glass_check_piece_codes($1,$2,$3)",[uuid(20),date,result.labels.map(l=>l.code)]);
  assert.equal(await check(),true);
  await one(db,"select public.glass_void_unused_labels($1,$2)",[uuid(20),date]);
  assert.equal(await check(),false);
  const next=await report();
  assert.notEqual(next.code,first.code);
  assert.equal((await issue(db,20,2)).orderCode,next.code);
});

test("factory billing isolates worksheets and payments, protects issued parts and rejects stale edits",async t=>{
  const db=await fixture("uuid",null,true);
  t.after(()=>db.close());
  await db.query("insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role) values($1,$2,'A','manager'),($3,$4,'B','manager'),($5,$2,'C','dispatch')",[uuid(3),uuid(10),uuid(4),uuid(11),uuid(5)]);
  await as(db,3);
  const id=uuid(81),job=uuid(82);
  const write=(rev=0,name="Buyer")=>one(db,"select public.glass_customer_record($1,$2,$3,'123','Cairo','')",[id,rev,name]);
  const ledger=()=>one(db,"select public.glass_customer_statement($1)",[id]);
  const payment=(rev=0,value=25,voided=false)=>one(db,"select public.glass_customer_payment($1,$2,$3,'2026-01-02',$4,'Test',$5)",[uuid(83),id,rev,value,voided]);
  const create=(revision=0,width=500,price=100)=>one(db,"select public.glass_save_own_worksheet($1,$2,'Site','2026-01-01',$3::jsonb,$4::jsonb,$5,$6)",
    [job,id,JSON.stringify([{code:"A",description:"Clear",quantity:2,widthMm:width,heightMm:800,
      layers:[{width:40,height:80,price}]}]),JSON.stringify({rows:[{price}],beneficiary:"End customer"}),price,revision]);
  const read=()=>one(db,"select public.glass_own_worksheet($1)",[job]);
  await write();
  const first=await create();
  assert.deepEqual(await create(),first);
  assert.equal((await read()).worksheet.rows[0].price,100);
  assert.equal((await one(db,"select public.glass_factory_print_labels($1)",[job])).beneficiary,"End customer");
  assert.equal((await ledger()).orders[0].beneficiary,"End customer");
  assert.equal((await one(db,"select public.glass_supply_job($1)",[job])).details[0].layers[0].width,"40");
  assert.doesNotMatch(JSON.stringify(await one(db,"select public.glass_supply_job($1)",[job])),/price/);
  assert.equal((await create(1,500,120)).orderCode,first.orderCode);
  await assert.rejects(create(1),/RECORD_CHANGED/);
  const changed=await create(2,600,120);
  assert.notEqual(changed.orderCode,first.orderCode);
  await one(db,"select public.glass_factory_update_job($1,3,'acknowledged')",[job]);
  await assert.rejects(create(3,700),/JOB_LOCKED/);
  await write(1,"Buyer 2");
  await assert.rejects(write(1),/RECORD_CHANGED/);
  await payment();await payment();
  assert.equal((await ledger()).payments.length,1);
  await payment(1,35);
  await assert.rejects(payment(1,1),/RECORD_CHANGED/);
  await payment(2,35,true);
  const result=await ledger();
  assert.equal(result.customer.name,"Buyer 2");
  assert.equal(result.orders[0].amount,120);
  assert.equal(result.payments[0].voided,true);
  for(const actor of [4,5,2]) {
    await as(db,actor);
    for (const op of [ledger,read,payment,()=>create(3),()=>write(2)]) await assert.rejects(op(),/ACCESS_DENIED|RECORD_CHANGED/);
  }
});

test("lean sync sends only changed documents, masks supplier prices and handles deletes", async (t) => {
  const db = await fixture("text",null,true);
  t.after(() => db.close());
  await db.query("update public.glass_orders set project='New project',supplier_lump_sum_cost=500,totals='{\"supplierCost\":500}' where id=$1",[uuid(20)]);
  await db.query("update public.glass_order_rows set supplier_cost=500,layers=jsonb_set(layers,'{0,supplierUnitPrice}','50') where id=$1",[uuid(30)]);
  await as(db,2);
  const since = (revision) => one(db,"select public.glass_sync_delta($1)",[revision]);
  const patch = await since(0);
  assert.deepEqual(patch.keys,[uuid(20)]);
  assert.equal(patch.orders.length,1);
  assert.equal(patch.orders[0].project,"New project");
  assert.equal(patch.orders[0].supplier_lump_sum_cost,null);
  assert.equal(patch.rows[0].supplier_cost,0);
  assert.equal(patch.rows[0].layers[0].supplierUnitPrice,0);
  assert.deepEqual(await since(patch.revision),{revision:patch.revision});
  assert.equal((await since(999)).full,true);
  await as(db,3);
  await assert.rejects(since(0),/GLASS_INTERNAL_REQUIRED/);
  await as(db,1);
  assert.equal((await since(0)).orders[0].supplier_lump_sum_cost,500);
  await db.exec("reset role");
  await db.query("delete from public.glass_order_rows where id=$1",[uuid(30)]);
  await db.query("delete from public.glass_orders where id=$1",[uuid(20)]);
  await db.query("insert into public.customers values ($1,'Fixture')",[uuid(91)]);
  await as(db,2);
  const removed = await since(patch.revision);
  assert.deepEqual(removed.keys,[uuid(20)]);
  assert.ok(removed.scopes.includes("customers"));
  assert.deepEqual(removed.orders,[]);
  assert.deepEqual(removed.rows,[]);
});

test("Supply onboarding isolates existing Manager users and restricts resumption to the same supplier and master", async (t) => {
  const db = await fixture("text",null,true);
  t.after(() => db.close());
  const lookup = (email,supplier=10,actor=1) => one(db,"select public.glass_supply_login_state($1,$2,$3)",[uuid(actor),email,uuid(supplier)]);
  await db.query("update auth.users set email='office@example.test' where id=$1",[uuid(2)]);
  await db.query("update auth.users set raw_app_meta_data=$1::jsonb where id=$2",[JSON.stringify({glass_factory_only:true,supply_supplier:uuid(10),supply_master:uuid(1)}),uuid(3)]);
  await as(db,1,"service_role");
  await one(db,"select public.glass_set_factory_master($1)",[uuid(1)]);
  assert.deepEqual(await lookup("OFFICE@example.test"),{state:"email_in_use"});
  assert.deepEqual(await lookup("office+supply@example.test"),{state:"new"});
  assert.deepEqual(await lookup("a@example.test"),{state:"pending",id:uuid(3)});
  assert.deepEqual(await lookup("a@example.test",11),{state:"email_in_use"});
  await assert.rejects(lookup("a@example.test",10,2),/GLASS_MASTER_REQUIRED/);
  await one(db,"select public.glass_provision_factory_member($1,$2,$3,'Staff','manager')",[uuid(1),uuid(3),uuid(10)]);
  assert.deepEqual(await lookup("a@example.test"),{state:"already_active"});
  assert.deepEqual(await lookup("a@example.test",11),{state:"another_supplier"});
  await as(db,1);
  await assert.rejects(lookup("a@example.test"),/permission denied/);
  await one(db,"select public.glass_manage_factory_member($1,'manager',false)",[uuid(3)]);
  await as(db,1,"service_role");
  assert.deepEqual(await lookup("a@example.test"),{state:"disabled"});
  await as(db,2);
  assert.equal((await one(db,"select public.glass_sync_delta(0)")).revision,0);
  await issue(db,20,2);
  const delta = await one(db,"select public.glass_sync_delta(0)");
  assert.equal(delta.revision,1);
  assert.equal(delta.logistics[0].labelled,true);
  assert.equal(delta.logistics[0].tracked,false);
  assert.deepEqual(delta.orders,[]);
  await issue(db,20,2);
  assert.deepEqual(await one(db,"select public.glass_sync_delta(1)"),{revision:1});
});

test("Supply binds both signup orders atomically without promoting an inactive Manager profile", async t=>{
  const db=await fixture("text",null,true);
  t.after(()=>db.close());
  await one(db,"select public.glass_set_factory_master($1)",[uuid(1)]);
  const tags={glass_factory_only:true,supply_master:uuid(1),supply_supplier:uuid(10),supply_initial_role:"manager",supply_initial_name:"Factory user"};
  const signup=(id,meta)=>db.query(`insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
    values($1,$2,$3::jsonb,'{"display_name":"Factory user"}')`,[uuid(id),"member"+id+"@example.test",JSON.stringify(meta)]);
  const tag=(id,meta)=>db.query("update auth.users set raw_app_meta_data=$1::jsonb where id=$2",[JSON.stringify(meta),uuid(id)]);
  const lookup=id=>one(db,"select public.glass_supply_login_state($1,$2,$3)",[uuid(1),"member"+id+"@example.test",uuid(10)]);
  const provision=(id,role="manager")=>one(db,"select public.glass_provision_factory_member($1,$2,$3,'Factory user',$4)",[uuid(1),uuid(id),uuid(10),role]);
  const reset=id=>one(db,"select public.glass_supply_reset_allowed($1,$2,$3)",[uuid(1),uuid(10),uuid(id)]);
  const member=id=>one(db,"select role from app_private.glass_factory_members where auth_user_id=$1",[uuid(id)]);
  const profile=id=>one(db,"select to_jsonb(u) from public.users u where auth_user_id=$1",[uuid(id)]);
  await signup(6,tags);
  assert.equal(await member(6),"manager");
  assert.equal(await one(db,"select count(*)::int from public.users where auth_user_id=$1",[uuid(6)]),0);
  await signup(7,{});
  const shadow=await profile(7);
  assert.equal(shadow.is_active,false);
  await tag(7,tags);
  assert.equal(await member(7),"manager");
  assert.deepEqual(await profile(7),shadow);
  await provision(7);
  assert.equal((await lookup(7)).state,"already_active");
  assert.equal(await reset(7),true);
  await as(db,7);
  const scope=await one(db,"select public.glass_supply_workspace()");
  assert.equal(scope.profile.supplierId,uuid(10));
  assert.equal(scope.profile.role,"manager");
  assert.equal(await one(db,"select public.fixture_internal_loader()"),0);
  await as(db,1);
  await one(db,"select public.glass_manage_factory_member($1,'dispatch',false)",[uuid(7)]);
  await db.exec("reset role");
  await tag(7,{...tags,provider:"email"});
  await assert.rejects(provision(7),/GLASS_FACTORY_MEMBER_CONFLICT/);
  assert.equal((await lookup(7)).state,"disabled");
  assert.equal(await member(7),"dispatch");

  // Recovery for an interrupted login on an older release.
  const legacy={glass_factory_only:true,supply_master:uuid(1),supply_supplier:uuid(10)};
  await signup(8,{});
  await tag(8,legacy);
  assert.deepEqual(await lookup(8),{state:"pending",id:uuid(8)});
  await provision(8);
  assert.equal(await member(8),"manager");
  await db.query("update public.users set username='member8-aaaaaaaa' where auth_user_id=$1",[uuid(8)]);
  assert.equal(await reset(8),true);
  for(const change of ["is_active=true","role='admin'","can_view_costs=true","last_login_at=now()","username='real_profile'","email='other@example.test'"]){
    await db.exec("begin");
    await db.query("update public.users set "+change+" where auth_user_id=$1",[uuid(8)]);
    assert.equal(await reset(8),false);
    assert.equal((await lookup(8)).state,"email_in_use");
    await assert.rejects(provision(8),/GLASS_INVALID_FACTORY_MEMBER/);
    await db.exec("rollback");
  }
  await db.query("insert into public.users(email,username,role,is_active) values('member9@example.test','existing','user',false)");
  assert.equal((await lookup(9)).state,"email_in_use");
  await assert.rejects(signup(12,{...tags,supply_master:uuid(2)}),/GLASS_MASTER_REQUIRED/);
  assert.equal((await lookup(12)).state,"new");
  await assert.rejects(signup(13,{...tags,supply_supplier:uuid(99)}),/GLASS_INVALID_FACTORY_MEMBER/);
  assert.equal((await lookup(13)).state,"new");
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'member14@example.test',$2::jsonb)",[uuid(14),JSON.stringify(tags)]);
  assert.equal((await lookup(14)).state,"email_in_use");
  assert.equal(await one(db,"select count(*)::int from app_private.glass_factory_members where auth_user_id=$1",[uuid(14)]),0);
});

test("Supply managers administer their own team and defaults without access to another factory", async t=>{
  const db=await fixture("uuid",null,true);
  t.after(()=>db.close());
  const staff=(supplier=null)=>one(db,"select public.glass_factory_staff($1)",[supplier && uuid(supplier)]);
  const provision=(actor,user,factory,role="manager")=>one(db,"select public.glass_provision_factory_member($1,$2,$3,'Member',$4)",[uuid(actor),uuid(user),uuid(factory),role]);
  const manage=(id,role,enabled=true)=>one(db,"select public.glass_manage_factory_member($1,$2,$3)",[uuid(id),role,enabled]);
  const reset=(actor,factory,id)=>one(db,"select public.glass_supply_reset_allowed($1,$2,$3)",[uuid(actor),uuid(factory),uuid(id)]);
  const defaults=(revision=0)=>one(db,"select public.glass_save_factory_settings(75,40,'cm',$1)",[revision]);
  const workspace=()=>one(db,"select public.glass_supply_workspace()");
  await db.query("update auth.users set raw_app_meta_data=$1::jsonb where id=$2",[JSON.stringify({glass_factory_only:true,supply_supplier:uuid(10),supply_master:uuid(3)}),uuid(5)]);
  await as(db,1,"service_role");
  await one(db,"select public.glass_set_factory_master($1)",[uuid(1)]);
  await provision(1,3,10);
  await provision(1,4,11);
  await assert.rejects(provision(3,5,11),/GLASS_MASTER_REQUIRED/);
  await assert.rejects(provision(4,5,11),/GLASS_INVALID_FACTORY_MEMBER/);
  assert.equal((await one(db,"select public.glass_supply_login_state($1,'guest@example.test',$2)",[uuid(3),uuid(10)])).state,"pending");
  await provision(3,5,10,"production");
  assert.equal(await reset(3,10,5),true);
  assert.equal(await reset(1,11,4),true);
  for (const id of [1,2,3,4]) assert.equal(await reset(3,10,id),false);
  await assert.rejects(reset(3,11,4),/GLASS_MASTER_REQUIRED/);
  await assert.rejects(reset(5,10,3),/GLASS_MASTER_REQUIRED/);
  await as(db,3);
  assert.deepEqual((await staff()).map(m=>m.supplier_id),[uuid(10),uuid(10)]);
  await assert.rejects(staff(11),/GLASS_ACCESS_DENIED/);
  await assert.rejects(reset(1,10,5),/permission denied/);
  await assert.rejects(provision(1,5,10),/permission denied/);
  await assert.rejects(manage(4,"production"),/GLASS_MASTER_REQUIRED/);
  await assert.rejects(manage(3,"dispatch",false),/GLASS_ACCESS_DENIED/);
  await assert.rejects(manage(5,"master"),/GLASS_INVALID_FACTORY_MEMBER/);
  const before=await workspace();
  assert.equal(before.profile.supplierId,uuid(10));
  assert.equal(await defaults(),1);
  await assert.rejects(defaults(),/GLASS_SETTINGS_CONFLICT/);
  await assert.rejects(one(db,"select * from app_private.glass_factory_settings"),/permission denied/);
  assert.notDeepEqual((await workspace()).pulse,before.pulse);
  await manage(5,"dispatch");
  await as(db,5);
  const {profile}=await workspace();
  assert.equal(profile.role,"dispatch");
  assert.deepEqual(profile.ticketDefaults,{widthMm:75,heightMm:40,measurementUnit:"cm",revision:1});
  await assert.rejects(staff(),/GLASS_MASTER_REQUIRED/);
  await assert.rejects(defaults(1),/GLASS_ACCESS_DENIED/);
  await assert.rejects(manage(3,"dispatch"),/GLASS_MASTER_REQUIRED/);
  await as(db,4);
  assert.equal((await staff()).length,1);
  assert.equal((await workspace()).profile.ticketDefaults,null);
  await as(db,3);
  await manage(5,"manager",false);
  await as(db,5);
  await assert.rejects(workspace(),/GLASS_FACTORY_ACCESS_REQUIRED/);
  await assert.rejects(staff(),/GLASS_MASTER_REQUIRED/);
  await as(db,3);
  await manage(5,"manager");
  await as(db,5);
  assert.equal((await staff()).length,2);
  await as(db,1);
  assert.equal((await staff()).length,3);
  await manage(5,"production");
});

test("Supply loads scoped summaries and job details, only Supply dispatches", async (t) => {
  const db = await fixture("text",null,true);
  t.after(() => db.close());
  await as(db,1,"service_role");
  await one(db,"select public.glass_set_factory_master($1)",[uuid(1)]);
  for (const [member,supplier] of [[3,10],[4,11]]) await one(db,"select public.glass_provision_factory_member($1,$2,$3,'Supplier staff','manager')",[uuid(1),uuid(member),uuid(supplier)]);
  await as(db,1);
  assert.equal((await one(db,"select public.glass_supply_master_profile()")).role,"master");
  const set = await issue(db,20,2);
  const job = await one(db,"select public.glass_release_factory_job($1,$2)",[uuid(20),date]);
  await assert.rejects(dispatch(db,91,[set.labels[0].code]),/GLASS_FACTORY_ACCESS_REQUIRED/);
  await assert.rejects(scan(db,set.orderCode,"load"),/GLASS_FACTORY_ACCESS_REQUIRED/);
  await as(db,4);
  assert.deepEqual((await one(db,"select public.glass_supply_workspace()")).jobs,[]);
  await assert.rejects(one(db,"select public.glass_supply_job($1)",[job.id]),/GLASS_ACCESS_DENIED/);
  await as(db,3);
  const roster = await one(db,"select public.glass_supply_workspace()");
  assert.equal(roster.jobs.length,1);
  assert.equal(Object.hasOwn(roster.jobs[0],"details"),false);
  assert.deepEqual(roster.pulse,await one(db,"select public.glass_supply_pulse()"));
  const selected = await one(db,"select public.glass_supply_job($1)",[job.id]);
  assert.equal(selected.details.length,1);
  const buyer=roster.customers.find(c=>c.is_hgad);
  assert.equal(buyer.name,"HGAD");
  assert.equal(selected.customer,"HGAD");
  assert.equal(selected.beneficiary,"Buyer");
  const tickets=await one(db,"select public.glass_factory_print_labels($1)",[job.id]);
  assert.deepEqual([tickets.customer,tickets.beneficiary,tickets.project,tickets.labels[1].piece],["HGAD","Buyer","Building A","2"]);
  const costs=(rev=null,rates=null,total=null)=>one(db,"select public.glass_hgad_pricing($1,$2,$3,$4)",[job.id,rev,rates,total]);
  const statement=()=>one(db,"select public.glass_customer_statement($1)",[buyer.id]);
  assert.equal((await statement()).orders[0].amount,null);
  assert.equal((await costs()).lines[0].area,1);
  await assert.rejects(costs(1,'[null]'),/GLASS_INVALID_PRICE/);
  assert.deepEqual(await costs(1,'[250]',410),{total:410});
  await assert.rejects(costs(1,'[4]'),/GLASS_RECORD_CHANGED/);
  assert.deepEqual(await costs(2,'[250]'),{total:250});
  assert.equal((await statement()).orders[0].amount,250);
  await one(db,"select public.glass_customer_payment($1,$2,0,'2026-01-02',150,'Receipt',false)",[uuid(89),buyer.id]);
  assert.equal((await statement()).payments[0].amount,150);
  await assert.rejects(one(db,"select public.glass_customer_record($1,1,'Renamed','','','')",[buyer.id]),/GLASS_RESERVED_CUSTOMER/);
  await as(db,4);
  await assert.rejects(costs(),/GLASS_ACCESS_DENIED/);
  await assert.rejects(statement(),/GLASS_ACCESS_DENIED/);
  await as(db,3);
  assert.doesNotMatch(JSON.stringify(selected),/unitPrice|supplierUnitPrice/);
  for (const [i,state] of ["acknowledged","production","ready"].entries()) await one(db,"select public.glass_factory_update_job($1,$2,$3)",[job.id,i+1,state]);
  assert.notDeepEqual(roster.pulse,await one(db,"select public.glass_supply_pulse()"));
  const truck = await dispatch(db,92,set.labels.map((label) => label.code));
  await as(db,2);
  assert.equal((await scan(db,truck.code,"receive")).pieces.length,2);
  await receive(db,93,set.labels.map((label) => received(label.code)));
  const changes = await one(db,"select public.glass_sync_delta(0)");
  assert.ok(changes.scopes.includes("logistics"));
  assert.equal(changes.orders[0].collected_pieces,2);
  assert.equal(changes.logistics[0].tracked,true);
});

test("manual quantities survive issue and dispatch, only a confirmed scan locks a row", async t=>{
  const db=await fixture("uuid",null,true);
  t.after(()=>db.close());
  await db.query("insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role) values($1,$2,'A','manager')",[uuid(3),uuid(10)]);
  await as(db,1);
  const batch=await issue(db,20,2);
  const job=await one(db,"select public.glass_release_factory_job($1,$2)",[uuid(20),date]);
  const manual=async value=>{
    await db.exec("reset role");
    await db.query("update public.glass_orders set collected_pieces=$1 where id=$2",[value,uuid(20)]);
    await db.query("update public.glass_order_rows set received_quantity=$1 where id=$2",[value,uuid(30)]);
  };
  await manual(0);
  await as(db,3);
  for (const [i,state] of ["acknowledged","production","ready"].entries()) await one(db,"select public.glass_factory_update_job($1,$2,$3)",[job.id,i+1,state]);
  const codes=batch.labels.map(l=>l.code);
  await dispatch(db,80,codes);
  await manual(1);
  await as(db,1);
  await assert.rejects(receive(db,81,codes.map(received)),/GLASS_MANUAL_RECEIPT_LIMIT/);
  assert.equal((await one(db,"select public.glass_sync_delta(0)")).logistics[0].tracked,false);
  await receive(db,82,[received(codes[1])]);
  await assert.rejects(manual(0),/GLASS_USE_SCAN_RECEIVING/);
  await assert.rejects(db.query("update public.glass_order_rows set received_quantity=0 where id=$1",[uuid(30)]),/GLASS_USE_SCAN_RECEIVING/);
  assert.equal(Number(await one(db,"select collected_pieces from public.glass_orders where id=$1",[uuid(20)])),2);
});

for (const type of ["text","uuid"]) test(`${type}: mixed dispatch, split arrivals, duplicate retry, damaged piece and legacy receipts`, async (t) => {
  const db = await fixture(type);
  t.after(() => db.close());
  await as(db,2);
  const a = await issue(db,20,2);
  const b = await issue(db,21,2);
  const c = await issue(db,22,1);
  const [a1,a2] = a.labels.map((item) => item.code);
  const [b1] = b.labels.map((item) => item.code);
  assert.equal((await scan(db,a1,"receive")).pieces[0].state,"not_dispatched");
  await assert.rejects(dispatch(db,40,[a1,c.labels[0].code]),/GLASS_MIXED_SUPPLIERS/);
  await assert.rejects(dispatch(db,40,[a1,a1]),/GLASS_LOAD_CONFLICT/);
  const truck = await dispatch(db,40,[a1,a2,b1]);
  assert.equal(truck.manifest.length,3);
  assert.deepEqual(await dispatch(db,40,[b1,a1,a2]),truck);
  await assert.rejects(dispatch(db,40,[a1]),/GLASS_BATCH_CONFLICT/);
  await assert.rejects(dispatch(db,41,[a1]),/GLASS_LOAD_CONFLICT/);
  assert.equal((await scan(db,a.orderCode,"receive")).pieces.length,2);
  assert.equal((await scan(db,b.orderCode,"receive")).state,"split_order");
  assert.equal((await scan(db,truck.code,"receive")).pieces.length,3);
  await assert.rejects(receive(db,50,[received(a1),received("P0000999999")]),/GLASS_RECEIVE_CONFLICT/);
  const batch = [received(a1),{code:a2,state:"damaged",note:"Broken corner"},received(b1)];
  assert.deepEqual(await receive(db,51,batch),{received:2,damaged:1});
  assert.deepEqual(await receive(db,51,[...batch].reverse()),{received:2,damaged:1});
  await assert.rejects(receive(db,52,[received(a1)]),/GLASS_RECEIVE_CONFLICT/);
  assert.equal((await scan(db,a2,"receive")).pieces[0].state,"damaged");
  const overview = await one(db,"select public.glass_order_logistics()");
  assert.equal(overview.find((item) => item.order_id === uuid(20)).in_transit,0);
  assert.equal(overview.find((item) => item.order_id === uuid(20)).damaged,1);
  assert.deepEqual(await one(db,"select public.save_glass_order_atomic($1::jsonb,$2::jsonb)",[
    JSON.stringify({id:uuid(20),project:"Updated project",collected_pieces:0}),JSON.stringify([{id:uuid(30),received_quantity:0,receipt_history:[]}])
  ]),{ok:true});
  await db.exec("reset role");
  assert.equal(await one(db,"select collected_pieces from public.glass_orders where id=$1",[uuid(20)]),"1");
  assert.equal(await one(db,"select status from public.glass_orders where id=$1",[uuid(20)]),"ready");
  assert.equal(await one(db,"select jsonb_array_length(receipt_history) from public.glass_order_rows where id=$1",[uuid(30)]),1);
  await assert.rejects(db.query("update public.glass_order_rows set received_quantity=0 where id=$1",[uuid(30)]),/GLASS_USE_SCAN_RECEIVING/);
  await db.query("update public.glass_order_rows set received_quantity=1 where id=$1",[uuid(33)]);
  assert.equal(await one(db,"select received_quantity from public.glass_order_rows where id=$1",[uuid(33)]),"1");
  const change = (id,code,state,reason) => one(db,"select public.glass_correct_piece($1,$2,$3,$4)",[uuid(id),code,state,reason]);
  await as(db,2);
  await assert.rejects(change(61,a1,"damaged","Verified damage"),/GLASS_ACCESS_DENIED/);
  await as(db,1);
  assert.equal((await change(61,a1,"damaged","Verified damage")).state,"damaged");
  assert.equal((await change(62,a1,"received","Checked acceptance")).state,"received");
  const replacement = await change(63,a2,"replace","Panel broken");
  assert.notEqual(replacement.code,a2);
  assert.deepEqual(await change(63,a2,"replace","Panel broken"),replacement);
  assert.equal((await scan(db,a2,"load")).pieces[0].state,"voided");
  assert.equal((await scan(db,replacement.code,"load")).pieces[0].state,"ready");
});

test("factory access, release, notifications, private orders and revocation", async (t) => {
  const db = await fixture();
  t.after(() => db.close());
  await as(db,1,"service_role");
  await one(db,"select public.glass_set_factory_master($1)",[uuid(1)]);
  for (const [member,supplier] of [[3,10],[4,11]]) await one(db,"select public.glass_provision_factory_member($1,$2,$3,'Factory staff','manager')",[uuid(1),uuid(member),uuid(supplier)]);
  await as(db,2);
  await assert.rejects(one(db,"select public.glass_factory_staff()"),/GLASS_MASTER_REQUIRED/);
  const a = await issue(db,20,2);
  const release = await one(db,"select public.glass_release_factory_job($1,$2)",[uuid(20),date]);
  await as(db,4);
  assert.deepEqual((await one(db,"select public.glass_factory_workspace()")).jobs,[]);
  assert.equal((await scan(db,a.orderCode,"load")).state,"unknown");
  assert.equal(await one(db,"select public.fixture_internal_loader()"),0);
  await assert.rejects(dispatch(db,80,[a.labels[0].code]),/GLASS_LOAD_CONFLICT/);
  await as(db,3);
  const get = () => one(db,"select public.glass_factory_workspace()");
  const initial = await get();
  assert.equal(initial.jobs.length,1);
  assert.equal(initial.notifications[0].read,false);
  assert.doesNotMatch(JSON.stringify(initial),/unitPrice|supplierUnitPrice/);
  await one(db,"select public.glass_factory_mark_read($1)",[initial.notifications[0].id]);
  assert.equal((await get()).notifications[0].read,true);
  for (const [i,state] of ["acknowledged","production","ready"].entries()) await one(db,"select public.glass_factory_update_job($1,$2,$3)",[release.id,i+1,state]);
  const shipped = await dispatch(db,81,a.labels.map((item) => item.code));
  assert.equal((await get()).jobs[0].state,"dispatched");
  assert.equal((await one(db,"select public.glass_read_shipment($1)",[shipped.code])).code,shipped.code);
  const own = await one(db,"select public.glass_factory_save_customer('Private customer')");
  await one(db,"select public.glass_factory_create_own_job($1,$2,'Private site',$3::jsonb)",[uuid(90),own,JSON.stringify([{description:"Single",quantity:2,widthMm:1000,heightMm:500}])]);
  const privateJob = (await get()).jobs.find((job) => job.own);
  assert.equal(privateJob.pieces,2);
  const privateLabels = await one(db,"select public.glass_factory_print_labels($1)",[privateJob.id]);
  assert.equal(privateLabels.labels.length,2);
  for (const [i,state] of ["acknowledged","production","ready"].entries()) await one(db,"select public.glass_factory_update_job($1,$2,$3)",[privateJob.id,i+1,state]);
  const privateTruck = await dispatch(db,92,privateLabels.labels.map((item) => item.code));
  assert.equal(privateTruck.manifest.length,2);
  await as(db,4);
  assert.equal(await one(db,"select public.glass_read_shipment($1)",[shipped.code]),null);
  assert.equal((await get()).customers.length,0);
  await assert.rejects(one(db,"select public.glass_factory_print_labels($1)",[privateJob.id]),/GLASS_ACCESS_DENIED/);
  await as(db,1);
  assert.equal(await one(db,"select public.glass_read_shipment($1)",[privateTruck.code]),null);
  assert.equal((await scan(db,privateJob.orderCode,"receive")).pieces.length,0);
  await one(db,"select public.glass_manage_factory_member($1,'manager',false)",[uuid(3)]);
  await as(db,3);
  await assert.rejects(get(),/GLASS_FACTORY_ACCESS_REQUIRED/);
  await assert.rejects(receive(db,82,[received(a.labels[0].code)]),/GLASS_INTERNAL_REQUIRED/);
});

const concurrencyTarget = process.env.GLASS_LOGISTICS_QA_PG;
test("two independent PostgreSQL sessions cannot dispatch or receive the same piece twice", {skip:!concurrencyTarget}, async () => {
  const url = new URL(concurrencyTarget);
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.port,"55439");
  assert.match(url.pathname,/^\/glass_logistics_(qa|final)$/);
  const first = new pg.Client({connectionString:concurrencyTarget});
  const second = new pg.Client({connectionString:concurrencyTarget});
  await first.connect();
  await second.connect();
  try {
    await fixture("uuid",{exec:(sql) => first.query(sql),query:(sql,args) => first.query(sql,args)},true);
    await first.query("insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role) values($1,$2,'A','manager')",[uuid(3),uuid(10)]);
    const clients = [first,second].map((client) => ({exec:(sql) => client.query(sql),query:(sql,args) => client.query(sql,args)}));
    await as(clients[0],2);
    await as(clients[1],2);
    const batch = await issue(clients[0],20,2);
    const codes = batch.labels.map((piece) => piece.code);
    const job=await one(clients[0],"select public.glass_release_factory_job($1,$2)",[uuid(20),date]);
    for(const client of clients) await as(client,3);
    const bill=await one(clients[0],"select public.glass_hgad_pricing($1)",[job.id]);
    assert.equal(bill.lines[0].quantity,2);
    for(const [i,state] of ["acknowledged","production","ready"].entries()) await one(clients[0],"select public.glass_factory_update_job($1,$2,$3)",[job.id,i+1,state]);
    const dispatches = await Promise.allSettled(clients.map((client,index) => dispatch(client,99 + index,codes)));
    assert.equal(dispatches.filter((result) => result.status === "fulfilled").length,1);
    assert.match(dispatches.find((result) => result.status === "rejected").reason.message,/GLASS_LOAD_CONFLICT/);
    for(const client of clients) await as(client,2);
    const results = await Promise.allSettled(clients.map((client,index) => receive(client,105 + index,codes.map(received))));
    assert.equal(results.filter((result) => result.status === "fulfilled").length,1);
    assert.match(results.find((result) => result.status === "rejected").reason.message,/GLASS_RECEIVE_CONFLICT/);
    await first.query("reset role");
    assert.equal(await one(clients[0],"select collected_pieces from public.glass_orders where id=$1",[uuid(20)]),"2");
    assert.equal(await one(clients[0],"select jsonb_array_length(receipt_history) from public.glass_order_rows where id=$1",[uuid(30)]),1);
    await first.query("insert into app_private.glass_factory_members(auth_user_id,supplier_id,display_name,role) values($1,$2,'Second','manager')",[uuid(5),uuid(10)]);
    await as(clients[0],3);
    await as(clients[1],5);
    const disable = (db,other)=>one(db,"select public.glass_manage_factory_member($1,'manager',false)",[uuid(other)]);
    await first.query("begin");
    await disable(clients[0],5);
    const competing = assert.rejects(disable(clients[1],3),{code:"42501"});
    await first.query("select pg_sleep(0.1)");
    await first.query("commit");
    await competing;
    const staff=await one(clients[0],"select public.glass_factory_staff()");
    assert.deepEqual(staff.filter(member=>member.active).map(member=>member.id),[uuid(3)]);
  } finally { await Promise.all([first.end(),second.end()]); }
});
