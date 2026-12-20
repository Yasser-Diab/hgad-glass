import assert from "node:assert/strict";
import test from "node:test";
import {buildPartyRelations,groupCustomerProjects} from "../src/desktop/relations.js";
import {buildSearchIndex,searchGlassWorkspace} from "../src/desktop/workspace.js";
import {buildSupplierStatement,filterSupplierOrders} from "../src/supplierStatements.js";

test("saved party IDs win over renamed and duplicate display names", () => {
  const directories = [{id:"a",name:"Updated supplier"},{id:"b",name:"Alias"},{id:"c",name:"Alias"}];
  const orders = [
    {id:"o1",supplierId:"a",supplierName:"Alias",date:"2026-12-03",status:"ordered"},
    {id:"o2",supplierName:"Alias",date:"2026-12-03",status:"ordered"},
    {id:"o3",supplierName:"  Updated   supplier ",date:"2026-12-03",status:"ordered"}
  ];
  const payments = [{id:"p",supplier_id:"b",supplier_name:"Updated supplier",amount:5,paid_at:"2026-12-03"}];
  const {groups,orderKeys} = buildPartyRelations(directories,orders,"supplier",payments);
  const linked = groups.find((item) => item.key === "id:a");
  assert.deepEqual(linked.orders,[orders[0],orders[2]]);
  assert.equal(linked.payments.length,0);
  assert.deepEqual(groups.find((item) => item.key === "id:b").payments,payments);
  assert.equal(groups.find((item) => item.key === orderKeys.get("o2")).ambiguous,true);
  assert.deepEqual(filterSupplierOrders({supplier:linked,orders:linked.orders,prelinkedParty:true}),linked.orders);
  const report = buildSupplierStatement({ supplier:linked,orders:linked.orders,payments:linked.payments,prelinkedParty:true,
    fromDate:"2026-12-01",toDate:"2026-12-31",getOrderCost:() => 100 });
  assert.deepEqual(report.orders.map((order) => order.orderId),["o1","o3"]);
});

test("customer project headings group their own orders and search links back to the party", () => {
  const orders = [{id:"order",orderNo:"GO-000042",project:"مَشروع ألف",customerId:"named",customerName:"Old name"},
    {id:"another",orderNo:"GO-000043",project:"مشروع الف",customerId:"named",customerName:"Current name"}];
  const {groups} = buildPartyRelations([{id:"named",name:"Current name"}],orders);
  assert.equal(groupCustomerProjects(groups[0].orders).length,1);
  const index = buildSearchIndex({orders,parties:[{ id:groups[0].key,kind:"customer",label:groups[0].name }]});
  assert.equal(searchGlassWorkspace(index,[],"current name")[0].id,"id:named");
  assert.equal(searchGlassWorkspace(index,[],"٤٢")[0].id,"order");
});
