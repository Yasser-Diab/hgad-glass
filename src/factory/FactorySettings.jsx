import React, {useState} from "react";
import {KeyRound,Printer,Save,UsersRound} from "lucide-react";
import {glassRpc} from "../logistics/model.js";
import {TICKET_PRESETS} from "../manufacturingTickets.js";
import {useWindowDetail} from "../desktop/WindowBar.jsx";
import {FactoryAdmin,factoryRoles} from "./FactoryAdmin.jsx";
import {PasswordForm} from "./PasswordForm.jsx";
import {accountMessage,changeOwnPassword} from "./accounts.js";
import "./settings.css";

export function FactorySettings({client,profile,email,refresh}) {
  const manager=profile.role==="manager";
  const sections=[
    ...(manager?[["team","المستخدمون والصلاحيات",UsersRound],["tickets","تذاكر التصنيع",Printer]]:[]),
    ["password","كلمة مروري",KeyRound]
  ];
  const [page,setPage]=useState("");
  const selected=sections.find(([id])=>id===page);
  const root=React.useRef(null);
  function navigate(id) {
    if (page && page!==id && root.current?.querySelector('[data-unsaved="true"]') && !confirm("مغادرة القسم دون حفظ التعديلات؟")) return;
    setPage(id);
  }
  useWindowDetail(selected?.[1],()=>navigate(""));
  return <div className="factory-settings" ref={root}>
    <header><div><h2>{profile.supplier || profile.name}</h2>
      <span>{profile.name} · {factoryRoles[profile.role] || "مسؤول التوريد الرئيسي"} · <bdi>{email}</bdi></span></div>
      {manager && <nav aria-label="أقسام الإعدادات">{sections.map(([id,label,Icon])=>
        <button key={id} type="button" onClick={()=>navigate(id)} aria-pressed={page===id}><Icon size={17}/>{label}</button>)}</nav>}
    </header>
    {manager && page==="team" && <FactoryAdmin client={client} profile={profile}
      suppliers={[{id:profile.supplierId,name:profile.supplier}]}/>}
    {manager && page==="tickets" && <TicketDefaults client={client} saved={profile.ticketDefaults} refresh={refresh}/>}
    {(page==="password" || (!manager && !page)) && <section className="panel">
      <h2>تغيير كلمة مروري</h2>
      <PasswordForm submit={(current,next)=>changeOwnPassword(client,current,next)}/>
    </section>}
  </div>;
}

function TicketDefaults({client,saved,refresh}) {
  const [draft,edit]=useState(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const paper=draft || saved || {...TICKET_PRESETS[0],measurementUnit:"mm",revision:0};
  function change(patch) {edit({...paper,...patch});setNotice("");}
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await glassRpc(client,"glass_save_factory_settings",{
        in_width:paper.widthMm,in_height:paper.heightMm,in_unit:paper.measurementUnit,in_revision:paper.revision
      });
      await refresh();
      edit(null);
      setNotice("تم حفظ إعدادات التذاكر لجميع مستخدمي المصنع.");
    } catch (error) {
      if (error.code==="40001") {
        await refresh();
        setNotice("عدّل مسؤول آخر الإعدادات. اضغط إلغاء لعرض آخر مقاس محفوظ.");
      } else setNotice(accountMessage(error));
    } finally {setBusy(false);}
  }
  return <section className="panel">
    <h2>المقاس الافتراضي لتذاكر المصنع</h2>
    <form onSubmit={save} data-unsaved={Boolean(draft)||busy}>
      <fieldset className="factory-form" disabled={busy}>
        <label>مقاس الورق (مم)<select dir="ltr" value={paper.widthMm}
          onChange={e=>change(TICKET_PRESETS.find(size=>size.widthMm===Number(e.target.value)))}>
          {TICKET_PRESETS.map(size=><option key={size.widthMm} value={size.widthMm}>{size.widthMm} × {size.heightMm}</option>)}
        </select></label>
        <label>وحدة مقاس الزجاج<select value={paper.measurementUnit} onChange={e=>change({measurementUnit:e.target.value})}>
          <option value="mm">مليمتر (مم)</option><option value="cm">سنتيمتر (سم)</option>
        </select></label>
        <button className="primary" type="submit" disabled={!draft&&!!saved}><Save size={16}/>حفظ للمصنع</button>
        {draft && <button type="button" onClick={()=>{edit(null);setNotice("");}}>إلغاء</button>}
      </fieldset>
    </form>
    {notice && <p role="status" className="scan-message">{notice}</p>}
  </section>;
}
