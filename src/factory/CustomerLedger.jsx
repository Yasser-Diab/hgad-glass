import React,{useEffect,useMemo,useRef,useState} from "react";
import { ArrowRight, Banknote, CircleOff, Pencil, Plus, Printer, RefreshCw, Search, UserPlus } from "lucide-react";
import { glassRpc } from "../logistics/model.js";
import { printLogisticsDocument } from "../logistics/ScanDesk.jsx";
import { normalizeSearch } from "../desktop/workspace.js";
import { useWindowDetail } from "../desktop/WindowBar.jsx";
import { RecordTools,useRecords } from "../desktop/RecordTools.jsx";
import { billingError,statement } from "./ledger.js";

const currency=new Intl.NumberFormat("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const money=amount=>currency.format(amount/100);
const numberOrEmpty=value=>value===""||value==null?null:Number(value);

function OrderPricing({form,change,busy,save}) {
  const gross=numberOrEmpty(form.gross);
  const costs=form.lines.map((line,i)=>{
    const rate=numberOrEmpty(form.rates[i]);
    return rate===null?null:Math.round(line.area*rate*100);
  });
  const calculated=costs.reduce((sum,value)=>sum+(value||0),0);
  const rateChange=(index,value)=>{
    const rates=[...form.rates];
    rates[index]=value;
    change({...form,rates});
  };
  return <form className="billing-editor" onSubmit={e=>{e.preventDefault();save(form);}}>
    <header><h2>تسعير طلب HGAD · <bdi>{form.number}</bdi></h2>
      <div>المستفيد: <bdi>{form.beneficiary}</bdi> · المشروع: <bdi>{form.project}</bdi></div>
    </header>
    <div className="billing-rates">{form.lines.map((line,i)=><div key={i}>
      <div><strong>{line.code} {line.description}</strong><div>{line.quantity} قطعة · <bdi>{line.area}</bdi> م²</div></div>
      <label>سعر المتر المربع<input type="number" min="0" max="9999999999.99" step="0.01" dir="ltr"
        value={form.rates[i]??""} onChange={e=>rateChange(i,e.target.value)} required={gross===null}/></label>
      <bdi dir="ltr">{costs[i]===null?"-":money(costs[i])}</bdi>
    </div>)}</div>
    <div className="billing-fields">
      <label>قيمة الفاتورة بدلاً من البنود (اختياري)<input type="number" min="0" step="0.01" dir="ltr"
        value={form.gross??""} placeholder={money(calculated)} onChange={e=>change({...form,gross:e.target.value})}/></label>
      <strong>إجمالي الطلب: <bdi dir="ltr">{money(gross===null?calculated:Math.round(gross*100))}</bdi></strong>
    </div>
    <div className="actions"><button type="submit" className="primary" disabled={busy}>حفظ السعر</button>
      <button type="button" disabled={busy} onClick={()=>change(null)}>إلغاء</button></div>
  </form>;
}
const dateNow=()=>new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
const blank=()=>({id:crypto.randomUUID(),revision:0,name:"",phone:"",address:"",notes:""});
const jobLabels={new:"جديد",acknowledged:"تم التأكيد",production:"قيد التصنيع",ready:"جاهز",dispatched:"تم الشحن",withdrawn:"مسحوب"};
const printStyles="body{direction:rtl;font:14px Arial;color:#141a1f} table{width:100%;border-collapse:collapse;text-align:right}th,td{padding:8px;border:1px solid #ccd2d7}th,tfoot{background:#eef3f5}tr{break-inside:avoid}h2,header{margin-bottom:14px}button,.ledger-action{display:none}bdi{unicode-bidi:isolate} @page{size:A4;margin:12mm}";
export function CustomerLedger({client,customers,profile,request,onEntry,notify,refresh,desktopPrint,pulse}) {
  const [id,select]=useState("");
  const [data,setData]=useState(null);
  const [retry,setRetry]=useState(0);
  const [query,search]=useState("");
  const [form,setForm]=useState(null);
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState("");
  const [from,setFrom]=useState("");
  const [to,setTo]=useState("");
  const last=useRef(null);
  const priced=useRef(null);
  const page=useRef(null);
  const controls=useRecords("factory-clients","name");
  const current=data?.customer.id===id?data:null;
  const report=useMemo(()=>current?statement(current,from,to):null,[current,from,to]);
  const invalid=!!(from&&to&&from>to);
  function open(key) {
    select(key); setForm(null);setFailure("");setFrom("");setTo("");
  }
  useWindowDetail(form?.type==="customer" ? (form.revision?"تعديل العميل":"عميل جديد") :
    form?.type==="price" ? "تسعير "+form.number : form?.type==="payment" ? "دفعة العميل" : current?.customer.name,()=>{
      if (!form) open("");
      else if (!busy && window.confirm("إلغاء التعديلات غير المحفوظة؟")) setForm(null);
    });
  useEffect(()=>{
    if(!request?.pricing || request.id!==id || request!==last.current || request===priced.current)return;
    let active=true;
    setBusy(true);
    glassRpc(client,"glass_hgad_pricing",{in_job:request.pricing})
      .then(value=>{if(active){priced.current=request;setForm({...value,type:"price"});}})
      .catch(error=>{if(active)notify(billingError(error));})
      .finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;setBusy(false);};
  },[request,id]);
  useEffect(()=>{
    if(!request||last.current===request)return;
    last.current=request;
    open(request.id||"");
    if(request.create)setForm({...blank(),type:"customer"});
  },[request]);
  useEffect(()=>{
    if(!id)return;
    let active=true;
    setFailure("");
    glassRpc(client,"glass_customer_statement",{in_customer:id})
      .then(value=>{if(active)setData(value);})
      .catch(error=>{if(active){setData(null);setFailure(billingError(error));}});
    return ()=>{active=false;};
  },[id,pulse,retry]);
  const visible=customers.filter(c=>normalizeSearch(c.name).includes(normalizeSearch(query)))
    .sort((a,b)=>a.name.localeCompare(b.name,"ar")*(controls.sort==="reverse"?-1:1));

  async function save(record) {
    if(busy)return;
    setBusy(true);
    try{
      if(record.type==="customer"){
        const saved=await glassRpc(client,"glass_customer_record",{in_id:record.id,in_revision:record.revision,
          in_name:record.name.trim(),in_phone:record.phone.trim(),in_address:record.address.trim(),in_notes:record.notes.trim()});
        select(saved);
        notify("تم حفظ بيانات العميل.");
        void refresh();
      }else if(record.type==="price"){
        await glassRpc(client,"glass_hgad_pricing",{in_job:record.id,in_revision:record.revision,
          in_rates:record.lines.map((_,i)=>numberOrEmpty(record.rates[i])),in_gross:numberOrEmpty(record.gross)});
        notify("تم حفظ قيمة الطلب في حساب HGAD.");
      }else{
        await glassRpc(client,"glass_customer_payment",{in_id:record.id,in_customer:id,in_revision:record.revision,in_paid:record.date,
          in_amount:Number(record.amount),in_reference:record.reference,in_void:!!record.voided});
        notify(record.voided?"تم إلغاء الدفعة مع الاحتفاظ بسجلها.":"تم تسجيل الدفعة.");
      }
      setForm(null);setRetry(n=>n+1);
    }catch(e){notify(billingError(e));}
    finally{setBusy(false);}
  }
  function input(key,label,type="text",maxLength=160) {
    return <label>{label}<input type={type} value={form[key]??""} readOnly={key==="name"&&form.is_hgad} maxLength={maxLength} required={["name","date","amount"].includes(key)}
      min={type==="number"?"0.01":undefined} step={type==="number"?"0.01":undefined}
      onChange={e=>setForm({...form,[key]:e.target.value})}/></label>;
  }
  async function editOrder(job) {
    setBusy(true);
    try{onEntry({job:await glassRpc(client,"glass_own_worksheet",{in_job:job})});}
    catch(e){notify(billingError(e));}finally{setBusy(false);}
  }
  function print() {
    if(invalid || !page.current)return;
    const html='<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>'+printStyles+'</style></head><body>'+page.current.outerHTML+'</body></html>';
    printLogisticsDocument(html,desktopPrint).catch(()=>notify("تعذرت طباعة كشف الحساب."));
  }
  async function priceOrder(key) {
    if(busy)return;
    setBusy(true);
    try{setForm({...await glassRpc(client,"glass_hgad_pricing",{in_job:key}),type:"price"});}
    catch(e){notify(billingError(e));}finally{setBusy(false);}
  }
  if(form?.type==="price")return <OrderPricing form={form} change={setForm} busy={busy} save={save}/>;
  if(form) return <form className="billing-editor" onSubmit={e=>{e.preventDefault();save(form);}}>
    <h2>{form.type==="customer"?(form.revision?"تعديل بيانات العميل":"عميل جديد"):(form.revision?"تعديل الدفعة":"تسجيل دفعة")} {form.type==="payment"&&current?.customer.name}</h2>
    <div className="billing-fields">{form.type==="customer"?<>
      {input("name","اسم العميل")}{input("phone","الهاتف","tel",64)}{input("address","العنوان","text",300)}{input("notes","ملاحظات","text",1000)}
    </>:<>{input("date","تاريخ الدفع","date")}{input("amount","المبلغ","number")}{input("reference","رقم الإيصال أو البيان","text",300)}</>}</div>
    <div className="actions"><button disabled={busy||(!(form.name||"").trim()&&form.type==="customer")} className="primary" type="submit">حفظ</button>
      <button disabled={busy} type="button" onClick={()=>setForm(null)}>إلغاء</button></div>
  </form>;
  if(!id)return <section className="billing-view">
    <RecordTools label="العملاء" controls={controls} sorts={[["name","الاسم تصاعدياً"],["reverse","الاسم تنازلياً"]]}>
      <Search size={16}/><input type="search" placeholder="بحث باسم العميل" value={query} onChange={e=>search(e.target.value)}/>
      <button className="primary" onClick={()=>setForm({...blank(),type:"customer"})}><UserPlus size={16}/>عميل جديد</button>
    </RecordTools>
    <div className="record-grid" data-view={controls.view}>{visible.map(c=><button key={c.id} onClick={()=>open(c.id)}><strong>{c.name}</strong><span>كشف الحساب</span></button>)}</div>
    {!visible.length&&<p>لا يوجد عملاء مطابقون.</p>}
  </section>;
  return <section className="billing-view">
    <div className="actions">
      <button onClick={()=>open("")}><ArrowRight size={16}/>العملاء</button>
      <button title="تحديث الحساب" onClick={()=>setRetry(n=>n+1)}><RefreshCw size={16}/></button>
      {current&&<>
        <button onClick={()=>setForm({...current.customer,type:"customer"})}><Pencil size={16}/>تعديل العميل</button>
        <button onClick={()=>onEntry(current.customer)}><Plus size={16}/>طلب جديد</button>
        <button className="primary" onClick={()=>setForm({type:"payment",id:crypto.randomUUID(),revision:0,date:dateNow(),amount:"",reference:""})}><Banknote size={16}/>تسجيل دفعة</button>
        <button disabled={invalid} onClick={print}><Printer size={16}/>طباعة الكشف</button>
      </>}
    </div>
    {!current?<p role="status">{failure||"جار تحميل الحساب…"}</p>:<>
      <div className="billing-fields">
        <label>من تاريخ<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
        <label>إلى تاريخ<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
        <button onClick={()=>{setFrom("");setTo("");}}>كل الفترات</button>
      </div>
      {invalid?<p role="alert">تاريخ البداية بعد تاريخ النهاية.</p>:<div ref={page} className="billing-report">
        <header><h2>كشف حساب {current.customer.name}</h2>
          <div>{[profile.supplier,current.customer.phone,current.customer.address].filter(Boolean).join(" · ")}</div>
          <div>{from?"من "+from:"من بداية الحساب"} {to?"إلى "+to:"حتى آخر حركة"}</div>
        </header>
        <div className="billing-summary">{[["الرصيد الافتتاحي",report.opening],["إجمالي الطلبات",report.debit],["المدفوع",report.credit],
          [report.closing<0?"رصيد لصالح العميل":"المستحق على العميل",Math.abs(report.closing)]].map(([label,v])=><div key={label}>{label} <bdi dir="ltr">{money(v)}</bdi></div>)}</div>
        <div className="billing-scroll"><table>
          <thead><tr><th>التاريخ</th><th>البيان</th><th>مدين</th><th>دائن</th><th>الرصيد</th><th className="ledger-action">إجراءات</th></tr></thead>
          <tbody>{report.entries.map(line=><tr key={line.kind+line.id}>
            <td><bdi>{line.date}</bdi></td><td>{line.kind==="invoice"?<><bdi>{line.number}</bdi> {[line.beneficiary,line.project].filter(Boolean).join(" / ")} · {jobLabels[line.state]}</>:<>دفعة {line.reference}</>}</td>
            {[line.debit,line.credit,line.balance].map((v,i)=><td key={i}><bdi dir="ltr">{money(v)}</bdi></td>)}
            <td className="ledger-action">{line.kind==="payment"?<>
              <button title="تعديل الدفعة" onClick={()=>setForm({...line,type:"payment"})}><Pencil size={15}/></button>
              <button title="إلغاء الدفعة" disabled={busy} onClick={()=>{if(confirm("إلغاء الدفعة بقيمة "+money(line.credit)+"؟"))save({...line,voided:true});}}><CircleOff size={15}/></button>
            </>:line.linked?<button title="تعديل سعر الطلب" disabled={busy} onClick={()=>priceOrder(line.id)}><Banknote size={16}/></button>:line.editable&&<button title="فتح الطلب" disabled={busy} onClick={()=>editOrder(line.id)}><Pencil size={15}/></button>}</td>
          </tr>)}</tbody>
        </table></div>
        {!report.entries.length&&<p>لا توجد حركات في هذه الفترة.</p>}
        {report.unpriced.length>0&&<div className="unpriced-orders"><h3>طلبات بانتظار التسعير خارج الرصيد</h3>
          {report.unpriced.map(o=><div key={o.id}><bdi>{o.number}</bdi>
            <span>{[o.beneficiary,o.project].filter(Boolean).join(" / ")}</span>
            {o.linked&&<button disabled={busy} onClick={()=>priceOrder(o.id)}><Banknote size={16}/>تسعير الطلب</button>}
          </div>)}
        </div>}
      </div>}
      {current.payments.some(p=>p.voided)&&<details><summary>الدفعات الملغاة</summary>{current.payments.filter(p=>p.voided).map(p=><p key={p.id}>{p.date} · {p.amount} · {p.reference}</p>)}</details>}
    </>}
  </section>;
}
