import React,{useEffect,useMemo,useRef,useState} from "react";
import { EntryView,createDraft,orderTotals,buildSmartOptions,buildPriceHistory,rowTicketItems,rowDescription,
  PreviewModal,exportOrderExcel,exportOrderPdf,learnTableOptionValue } from "../main.jsx";
import {validateOrderForSave} from "../orderSaveValidation.js";
import {glassRpc} from "../logistics/model.js";
import {billingError,cents} from "./ledger.js";
import {useWindowDetail} from "../desktop/WindowBar.jsx";
import { UserPlus, ListChecks } from "lucide-react";

function readPreference(key,initial) {
  try {return JSON.parse(sessionStorage.getItem(key)) || initial;} catch {return initial;}
}

function productionItems(rows) {
  const items=[];
  for(const [index,row] of rows.entries()) {
    const description=rowDescription(row);
    const panelled=row.glassMode==="single" && row.drawing?.panels?.length;
    if(!panelled && (!Number.isInteger(Number(row.quantity)) || Number(row.quantity)>5000))
      throw new Error("GLASS_INVALID_JOB");
    const pieces=rowTicketItems(row,index);
    if(!pieces.length) throw new Error("GLASS_INVALID_JOB");
    for(const piece of pieces) {
      const layers=!piece.panel && row.layers.length>1 ? row.layers.map(({width,height,glassType,thickness})=>({width,height,glassType,thickness})) : [];
      items.push({code:piece.panel ? piece.code : row.code||"",description,widthMm:piece.width,heightMm:piece.height,layers,
        quantity:piece.panel ? 1 : pieces.length});
      if(!piece.panel) break;
    }
  }
  return items;
}

export function OwnOrders({client,profile,customers,jobs,request,notify,onAccounts,onSaved,onDirty}) {
  const factory=profile.supplier||"المصنع";
  const key="supply-entry:"+profile.id;
  const empty=()=>createDraft({orderNo:"طلب جديد",supplierName:factory,supplierId:profile.id});
  const [draft,write]=useState(empty);
  const [saved,setSaved]=useState(null);
  const [busy,setBusy]=useState(false);
  const [preview,setPreview]=useState(null);
  const [learned,setLearned]=useState(()=>readPreference(key+":options",{}));
  const [prices,setPrices]=useState(()=>readPreference(key+":prices",[]));
  const history=useRef({past:[],future:[]});
  const lastRequest=useRef(null);
  const saving=useRef(false);
  const dirty=useRef(false);
  const totals=useMemo(()=>orderTotals(draft),[draft]);
  const smartOptions=useMemo(()=>buildSmartOptions({learnedTableOptions:learned}),[learned]);
  const projects=useMemo(()=>[...new Set(jobs.map(job=>job.project).filter(Boolean))],[jobs]);
  useWindowDetail(saved?.orderNo,()=>{
    if (!dirty.current || window.confirm("إغلاق الطلب والعودة دون حفظ التعديلات؟")) reset(empty());
  });
  function mark(value) {dirty.current=value;onDirty(value);}
  function setDraft(next){ mark(true);write(next); }
  function reset(order,record=null) {
    history.current={past:[],future:[]};
    write(order);setSaved(record);mark(false);
  }
  useEffect(()=>{
    if(!request || lastRequest.current===request) return;
    if(saving.current) return;
    lastRequest.current=request;
    if(dirty.current && !window.confirm("استبدال الطلب غير المحفوظ؟"))return;
    if(request.job) {
      const item=request.job;
      reset(createDraft({...item.worksheet,...item,supplierId:profile.id,supplierName:factory}),item);
    } else reset({...empty(),customerId:request.id||"",customerName:request.name||""});
  },[request,busy]);
  useEffect(()=>{
    const warn=e=>{if(dirty.current){e.preventDefault();e.returnValue="";}};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[]);
  function remember(label,options={}) {
    const {past,future}=history.current;
    const last=past.at(-1);
    if(!last || options.force || last.key!==options.key || Date.now()-last.time>=options.coalesceMs || !options.coalesceMs)
      past.push({draft,key:options.key,time:Date.now(),label});
    if(past.length>60)past.shift();
    future.length=0;
  }
  function revert(from,to) {
    const step=history.current[from].pop();
    if(!step || saving.current)return;
    history.current[to].push({draft,label:step.label});
    setDraft(step.draft);
  }
  function learn(kind,value) {
    const options=learnTableOptionValue(learned,kind,value);
    setLearned(options);
    try{sessionStorage.setItem(key+":options",JSON.stringify(options));}catch{}
  }
  function report(order) {
    return {...order,factoryOrder:true,uncommitted:dirty.current,orderCode:saved?.orderCode||"",supplierName:factory};
  }
  async function save(order) {
    if(saving.current)return;
    saving.current=true;
    setBusy(true);
    try {
      const customer=customers.find(c=>c.id===order.customerId && c.name===order.customerName.trim());
      if(!customer)throw new Error("GLASS_CUSTOMER_REQUIRED");
      if(saved && saved.customerId!==customer.id)throw new Error("GLASS_CUSTOMER_LOCKED");
      const {payloadRows:rows,isValid}=validateOrderForSave(order);
      if(!isValid) throw new Error("GLASS_INVALID_JOB");
      const items=productionItems(rows);
      if(saved && JSON.stringify(items)!==JSON.stringify(productionItems(saved.worksheet.rows)) &&
        !window.confirm("تغيّرت مواصفات القطع. سيُلغى الباركود السابق ويجب إعادة طباعة التذاكر. هل تريد المتابعة؟")) return;
      const worksheet={rows,beneficiary:(order.beneficiary || "").trim(),entryMode:order.entryMode,notes:order.notes,code:order.code,documentId:order.documentId,
        supplierLumpSumCost:order.supplierLumpSumCost};
      const result=await glassRpc(client,"glass_save_own_worksheet",{in_job:order.clientDocumentId,in_customer:customer.id,
        in_project:order.project.trim(),in_date:order.date,in_items:items,in_worksheet:worksheet,
        in_total:cents(orderTotals({...order,rows}).total)/100,in_revision:saved?.revision||0});
      const recent=[...buildPriceHistory([{...order,rows}]),...prices].slice(0,350);
      setPrices(recent);
      try{sessionStorage.setItem(key+":prices",JSON.stringify(recent));}catch{}
      reset({...order,rows,id:result.id,orderNo:result.orderNo},{...result,customerId:customer.id,worksheet});
      notify("تم حفظ الطلب "+result.orderNo+(result.changed?" · أعد طباعة تذاكر القطع":""));
      onSaved(result.id);
    }catch(error){notify(billingError(error));}
    finally{saving.current=false;setBusy(false);}
  }
  const user={display_name:profile.name};
  return <>
    <div className="supply-entry-tools">
      <button onClick={()=>onAccounts(draft.customerId)}><ListChecks size={16}/>حساب العميل</button>
      <button onClick={()=>onAccounts("",true)}><UserPlus size={16}/>عميل جديد</button>
      <button onClick={()=>{if(!dirty.current||window.confirm("بدء طلب جديد دون حفظ التعديلات؟"))reset(empty());}} disabled={busy}>طلب جديد</button>
    </div>
    <div className="supply-sheet workspace" inert={busy}>
      <EntryView factory key={draft.clientDocumentId} draft={draft} setDraft={setDraft} customers={customers} suppliers={[]}
        learnedOptions={smartOptions.gaps} smartOptions={smartOptions} projectOptions={projects} priceHistory={prices} totals={totals}
        canViewCosts saving={busy} onSave={save} notify={notify} onLearnTableOption={learn}
        recordHistory={remember} onUndo={()=>revert("past","future")} onRedo={()=>revert("future","past")}
        historyStatus={{canUndo:!!history.current.past.length,canRedo:!!history.current.future.length}}
        onPreview={o=>setPreview({type:"order",order:report(o)})}
        onExportPdf={o=>exportOrderPdf(report(o),user)} onExportExcel={o=>exportOrderExcel(report(o))}
        onCancel={()=>{if(!dirty.current||window.confirm("مسح بيانات الإدخال؟"))reset(empty());}}/>
    </div>
    {preview && <PreviewModal preview={preview} currentUser={user} onClose={()=>setPreview(null)}/>}
  </>;
}
