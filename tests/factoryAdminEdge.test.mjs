import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {transform} from "esbuild";

const source=readFileSync(new URL("../supabase/functions/glass-factory-admin/index.ts",import.meta.url),"utf8");
const {code}=await transform(source.replace(/^import .*;\r?\n/,""),{loader:"ts"});
const target="20000000-0000-4000-8000-000000000001";
const password="fake password for tests";

function handler(service) {
  const caller={auth:{getUser:async token=>({data:{user:token==="fixture"?{id:"authenticated-id"}:null}})}};
  const deno={env:{get:key=>key},serve:fn=>{deno.handler=fn;}};
  const respond=new Function("Deno","createClient",code+"\nreturn Deno.handler;")(
    deno,(_,key)=>key==="SUPABASE_ANON_KEY"?caller:service
  );
  return (body,token="fixture")=>respond(new Request("https://example.test/accounts",{
    method:"POST",headers:{Authorization:"Bearer "+token},body:JSON.stringify(body)
  }));
}

test("employee resets fail closed and never trust a caller-supplied actor",async()=>{
  const updates=[];
  const service={auth:{admin:{updateUserById:async(...args)=>{updates.push(args);return {data:{user:{id:target}}};}}}};
  const call=handler(service);
  const body={action:"reset-password",actor:"master",supplierId:"one",memberId:target,password};
  assert.equal((await call(body,"bad")).status,401);
  assert.equal((await call({...body,memberId:"invalid"})).status,400);
  for(const result of [{data:false},{error:{code:"42501"}},{data:null},{data:true}]){
    service.rpc=async(name,params)=>{
      assert.equal(name,"glass_supply_reset_allowed");
      assert.deepEqual(params,{in_actor:"authenticated-id",in_target:target,in_supplier:"one"});
      return result;
    };
    const response=await call(body);
    assert.equal(response.status,result.data?200:403);
    assert(!JSON.stringify(await response.json()).includes(password));
  }
  assert.deepEqual(updates,[[target,{password}]]);
});

test("a factory manager can provision only after server-side supplier authorization",async()=>{
  const calls=[];
  let allowed=false;
  const call=handler({
    auth:{admin:{createUser:async args=>{
      calls.push(args.app_metadata);return {data:{user:{id:target}}};
    }}},
    rpc:async(name,args)=>{
      assert.equal(args.in_actor,"authenticated-id");
      assert.equal(args.in_supplier,"one");
      if(name==="glass_supply_login_state")return allowed?{data:{state:"new"}}:{error:{code:"42501"}};
      assert.equal(name,"glass_provision_factory_member");
      assert.equal(args.in_auth_id,target);
      return {};
    }
  });
  const body={action:"create-member",email:"new@example.test",name:"Staff",role:"dispatch",supplierId:"one",password};
  assert.equal((await call(body)).status,403);
  assert.equal(calls.length,0);
  allowed=true;
  assert.equal((await call(body)).status,201);
  assert.deepEqual(calls,[{glass_factory_only:true,supply_master:"authenticated-id",supply_supplier:"one"}]);
});
