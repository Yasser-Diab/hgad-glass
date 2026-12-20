import test from "node:test";
import assert from "node:assert/strict";
import {PDFDocument} from "pdf-lib";
import {exactTicketPdf} from "../electron/ticket-pdf.cjs";
import {cents,statement} from "../src/factory/ledger.js";

test("statements carry balances in cents across dates, exclude voids and flag unpriced legacy orders",()=>{
  const data={
    orders:[
      {id:"old",date:"2026-01-31",amount:45.10},
      {id:"legacy",date:null,amount:null},
      {id:"void",date:"2026-02-01",state:"withdrawn",amount:99},
      {id:"new",date:"2026-02-01",amount:120.20},
      {id:"next",date:"2026-03-01",amount:900}
    ],
    payments:[
      {id:"a",date:"2026-01-01",amount:15.30},
      {id:"b",date:"2026-02-01",amount:150.01},
      {id:"c",date:"2026-02-02",amount:33.80,voided:true}
    ]
  };
  const result=statement(data,"2026-02-01","2026-02-28");
  assert.deepEqual(result.entries.map(x=>[x.id,x.balance]),[["new",15000],["b",-1]]);
  assert.deepEqual([result.opening,result.debit,result.credit,result.closing],[2980,12020,15001,-1]);
  assert.deepEqual(result.unpriced.map(o=>o.id),["legacy"]);
  assert.equal(statement(data).closing,89999);
  assert.throws(()=>cents(-1));
  assert.throws(()=>cents(Infinity));
});

test("desktop ticket PDFs maintain one page per piece and exact physical dimensions",async()=>{
  const raw=await PDFDocument.create();
  raw.addPage([282.96,142.08]);
  raw.addPage([282.96,142.08]);
  const bytes=await raw.save();
  const options={widthMm:100,heightMm:50,pageCount:2};
  const fixed=await PDFDocument.load(await exactTicketPdf(bytes,options));
  for(const page of fixed.getPages()){
    assert.equal(page.getWidth(),100*72/25.4);
    assert.equal(page.getHeight(),50*72/25.4);
  }
  await assert.rejects(exactTicketPdf(bytes,{...options,pageCount:1}));
  await assert.rejects(exactTicketPdf(bytes,{...options,heightMm:100}));
});
