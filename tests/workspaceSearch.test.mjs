import assert from "node:assert/strict";
import test from "node:test";
import {buildSearchIndex,searchGlassWorkspace,workspaceLayout} from "../src/desktop/workspace.js";
import {confirmedBatch,parseGlassScan,stageScannedPieces} from "../src/logistics/model.js";

test("desktop search gives exact identifiers precedence and indexes safe fields only",() => {
  const order = {id:"a",orderNo:"GO-001245",documentId:"464097",customerName:"\u0623\u062d\u0645\u062f",project:"Mall Hub",rows:[{code:"MH-B9",supplierUnitPrice:27001,notes:"secret"}]};
  const tabs = [["desktop","Desktop"],["orders","Orders"]];
  const index = buildSearchIndex({orders:[order,{id:"b",orderNo:"GO-002456",documentId:"1245"}]});
  assert.equal(searchGlassWorkspace(index,tabs,"\u0661\u0662\u0664\u0665")[0].id,"a");
  for (const query of ["go1245","464097","MH-B9","Mall Hub","\u0627\u062d\u0645\u062f"]) assert.equal(searchGlassWorkspace(index,tabs,query)[0].id,"a");
  assert.deepEqual(searchGlassWorkspace(index,tabs,"27001"),[]);
  assert.deepEqual(searchGlassWorkspace(index,tabs,"secret"),[]);
  assert.equal(searchGlassWorkspace(index,tabs,"Orders")[0].kind,"tab");
  assert.deepEqual(workspaceLayout({pinned:["desktop","orders","orders","unknown"],open:["orders"]},tabs),{pinned:["orders"],open:["orders"],order:[],hidden:[]});
});

test("a scanned candidate is staged once and cannot mix factory-private and buyer loads",() => {
  assert.deepEqual(parseGlassScan(" p\u0660\u0660\u0660\u0660\u0660\u0660\u0660\u0660\u0660\u0661\n"),{code:"P0000000001",kind:"piece"});
  assert.equal(parseGlassScan("https://example.test/P0000000001"),null);
  const piece = {state:"ready",code:"P0000000001",supplier_id:"s",factory_only:false};
  const other = {...piece,code:"P0000000002",factory_only:true};
  const ready = stageScannedPieces([], [piece,piece,other],"load");
  assert.equal(ready.length,1);
  assert.deepEqual(confirmedBatch("load","batch"," truck ",ready),{in_batch:"batch",in_vehicle:"truck",in_codes:[piece.code]});
  assert.equal(confirmedBatch("receive","batch","",[{...ready[0],outcome:"damaged"}]),null);
  assert.equal(confirmedBatch("receive","batch","",[{...ready[0],outcome:"damaged",note:" broken "}]).in_items[0].note,"broken");
});
