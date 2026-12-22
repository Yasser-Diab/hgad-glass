import assert from "node:assert/strict";
import test from "node:test";
import {accountMessage,changeOwnPassword,createFactoryMember,resetFactoryPassword,supplyAlias} from "../src/factory/accounts.js";
import {isPdfPrinter,ticketLayoutMetrics} from "../src/manufacturingTickets.js";

test("own changes use the current password while staff resets send only the assigned identity",async()=>{
  const client={auth:{updateUser:async args=>{
    assert.deepEqual(args,{current_password:"old password",password:"replacement password"});
    return {data:{user:{id:"caller"}}};
  }},functions:{invoke:async(name,{body})=>{
    assert.equal(name,"glass-factory-admin");
    assert.deepEqual(body,{action:"reset-password",memberId:"staff",supplierId:"one",password:"new staff password"});
    return {data:{ok:true}};
  }}};
  await changeOwnPassword(client,"old password","replacement password");
  await resetFactoryPassword(client,{id:"staff",supplier_id:"one",role:"manager"},"new staff password");
  client.auth.updateUser=async()=>({error:{code:"invalid_credentials"}});
  await assert.rejects(changeOwnPassword(client,"wrong","unused"),e=>/الحالية/.test(accountMessage(e)));
});

test("duplicate Supply login is explained without silently trying a new address", async () => {
  const calls=[];
  const client={functions:{invoke:async (endpoint,{body})=>{
    calls.push([endpoint,body.email]);
    return {error:{context:new Response(JSON.stringify({code:"email_in_use"}),{status:409})}};
  }}};
  await assert.rejects(createFactoryMember(client,{name:"Member",email:"  Employee@Example.test "}),e=>{
    assert.equal(e.code,"email_in_use");
    assert.match(accountMessage(e),/البريد مسجل/);
    return true;
  });
  assert.deepEqual(calls,[["glass-factory-admin","employee@example.test"]]);
  assert.equal(supplyAlias("Employee@Example.test"),"employee+ydsupply@example.test");
  assert.equal(supplyAlias("employee+ydsupply@example.test"),"");
  assert.notEqual(accountMessage({code:"disabled"}),accountMessage({code:"already_active"}));
});

test("registration errors distinguish a real pending link from a rejected or unconfirmed assignment",()=>{
  assert.match(accountMessage({code:"assignment_pending"}),/لم يكتمل/);
  assert.match(accountMessage({code:"assignment_conflict"}),/لا تطابق/);
  assert.match(accountMessage({code:"assignment_unconfirmed"}),/حدّث قائمة الموظفين/);
  for (const code of ["assignment_conflict","assignment_unconfirmed","access_denied"]) {
    assert.doesNotMatch(accountMessage({code}),/تم إنشاء|كلمة المرور الأولى/);
  }
});

test("provisioning retries return the server result and never accept malformed responses",async()=>{
  const input={name:"Example",email:"member@example.test",supplierId:"A",role:"manager"};
  const client={functions:{invoke:async (_, {body})=>{
    assert.deepEqual(body,{...input,action:"create-member"});
    return {data:{ok:true,resumed:true}};
  }}};
  assert.equal((await createFactoryMember(client,input)).resumed,true);
  client.functions.invoke=async()=>({data:{ok:false}});
  await assert.rejects(createFactoryMember(client,input));
});

test("ticket paper orientation and PDF printer detection keep driver defaults out of label dimensions",()=>{
  assert.equal(isPdfPrinter("Microsoft Print to PDF"),true);
  assert.equal(isPdfPrinter("Thermal 100x50"),false);
  for (const [w,h] of [[100,50],[50,100],[50,30],[40,24]]) {
    const layout=ticketLayoutMetrics({widthMm:w,heightMm:h,issued:true});
    assert.equal(layout.widthMm,w);
    assert.equal(layout.heightMm,h);
    assert.ok(layout.barcodeWidthMm<=w-4);
    assert.ok(layout.logoMm+layout.barcodeMm<h/2);
  }
})
