import React, { useEffect, useState } from "react";
import { Building2, Plus, RefreshCw, UserPlus } from "lucide-react";
import { glassRpc, missingRpc } from "../logistics/model.js";
import { accountMessage,createFactoryMember,supplyAlias } from "./accounts.js";
import { collate, RecordTools, useRecords } from "../desktop/RecordTools.jsx";
import { normalizeSearch } from "../desktop/workspace.js";
import "./factory.css";

export const factoryRoles = { manager:"مسؤول المصنع", production:"التصنيع", dispatch:"التحميل" };

export function FactoryAdmin({ client,suppliers,refresh }) {
  const [members,setMembers] = useState(null);
  const [supplier,setSupplier] = useState("");
  const [supplierName,setSupplierName] = useState("");
  const [draft,setDraft] = useState({ name:"",email:"",password:"",role:"production" });
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const [available,setAvailable] = useState(true);
  const [alias,setAlias] = useState("");
  const [search,setSearch] = useState("");
  const records = useRecords("staff","name");
  const staff = (members || []).filter((member) => (!supplier || member.supplier_id === supplier)
    && (!records.filter || (records.filter === "enabled") === member.active)
    && normalizeSearch([member.name,member.email,suppliers.find((s) => s.id===member.supplier_id)?.name].join(" ")).includes(normalizeSearch(search)))
    .sort((a,b) => collate.compare(a[records.sort],b[records.sort]));
  async function load() {
    try { setMembers(await glassRpc(client,"glass_factory_staff")); setAvailable(true); }
    catch (error) { setNotice(accountMessage(error)); if (missingRpc(error)) setAvailable(false); return false; }
    return true;
  }
  useEffect(() => { void load(); },[client]);
  async function mutate(action, success) {
    setBusy(true);
    setNotice("");
    setAlias("");
    try {
      const result = await action();
      const updated = await load();
      setNotice((typeof success === "function" ? success(result) : success) + (updated ? "" : " لم تُحدّث القائمة. اضغط تحديث."));
    } catch (reason) {
      if (reason?.code === "email_in_use") setAlias(supplyAlias(draft.email));
      if (["already_active","disabled"].includes(reason?.code)) await load();
      setNotice(accountMessage(reason));
    }
    finally { setBusy(false); }
  }
  function createMember(event) {
    event.preventDefault();
    if (busy || !supplier || !draft.name.trim()) return;
    void mutate(async () => {
      const result = await createFactoryMember(client,{...draft,supplierId:supplier});
      setDraft({...draft,name:"",email:"",password:""});
      setSearch(""); records.change({filter:""});
      return result;
    },(result) => result.resumed ? "اكتمل ربط الحساب. استخدم كلمة المرور الأولى للدخول." : "تم تفعيل حساب الموظف. يمكنه الآن تسجيل الدخول في Y.D Glass Supply.");
  }
  function createSupplier(event) {
    event.preventDefault();
    const found = suppliers.find((s) => normalizeSearch(s.name)===normalizeSearch(supplierName));
    if (found) {
      setSupplier(found.id);setNotice("المورد مسجل بالفعل. تم اختياره لإضافة الموظف.");return;
    }
    void mutate(async () => {
      const {data,error} = await client.from("suppliers").insert({ name:supplierName.trim() }).select("id").single();
      if (error) throw error;
      setSupplier(data.id); setSupplierName(""); await refresh?.();
    },"تمت إضافة المورد.");
  }
  return <section className="panel factory-admin" aria-label="حسابات المصانع">
    <div className="panel-head"><h2><Building2 size={18} />حسابات المصانع</h2><button type="button" disabled={busy} onClick={load} title="تحديث" aria-label="تحديث حسابات المصانع"><RefreshCw size={16} /></button></div>
    {notice && <div className="scan-message" role="status">{notice}
      {alias && <button type="button" onClick={() => {setDraft({...draft,email:alias});setAlias("");setNotice("راجع عنوان دخول المصنع ثم اضغط إنشاء حساب.");}}>استخدام <bdi dir="ltr">{alias}</bdi></button>}
    </div>}
    {!available ? <p className="hint">خدمة التوريد غير مفعّلة على قاعدة البيانات الحالية.</p> : members === null ?
      <p className="hint">{busy ? "جاري التحميل…" : "لم تُحمّل حسابات المصانع بعد."}</p> : <>
      <form className="factory-form" onSubmit={createSupplier}><label>مورد جديد<input required value={supplierName} maxLength={160} onChange={(event) => setSupplierName(event.target.value)} /></label><button type="submit" disabled={busy || !supplierName.trim()}><Plus size={16} />إضافة مورد</button></form>
      <form className="factory-form factory-member-create" autoComplete="off" onSubmit={createMember}>
        <label>المورد<select required disabled={busy} value={supplier} onChange={(event) => {setSupplier(event.target.value);setAlias("");setNotice("");}}><option value="">اختر المورد</option>{suppliers.filter((item) => item.id).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>اسم الموظف<input required disabled={busy} maxLength={160} value={draft.name} onChange={(event) => setDraft({...draft,name:event.target.value})} /></label>
        <label>البريد الإلكتروني<input type="email" disabled={busy} maxLength={254} dir="ltr" required value={draft.email} onChange={(event) => {setAlias("");setNotice("");setDraft({...draft,email:event.target.value});}} /></label>
        <label>كلمة المرور الأولية<input type="password" disabled={busy} dir="ltr" placeholder="12 حرفاً على الأقل" minLength={12} maxLength={128} autoComplete="new-password" required value={draft.password} onChange={(event) => setDraft({...draft,password:event.target.value})} /></label>
        <label>الصلاحية<select disabled={busy} value={draft.role} onChange={(event) => setDraft({...draft,role:event.target.value})}>{Object.entries(factoryRoles).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <button type="submit" className="primary" disabled={busy || !draft.name.trim() || !supplier}><UserPlus size={17} />إنشاء حساب</button>
      </form>
      <RecordTools label="الموظفين" controls={records} filters={[["","كل الحسابات"],["enabled","مفعّل"],["disabled","موقوف"]]} sorts={[["name","الاسم"],["email","البريد"],["role","الصلاحية"]]}>
        <input type="search" aria-label="بحث الموظفين" value={search} placeholder="اسم الموظف أو المورد أو البريد" onChange={(e) => setSearch(e.target.value)} />
      </RecordTools>
      <div className="record-grid factory-staff" data-view={records.view}>
        {staff.map((member) => <article className="factory-staff-row" key={member.id}>
          <div><strong>{member.name}</strong><small>{suppliers.find((s) => s.id===member.supplier_id)?.name}</small></div>
          <bdi dir="ltr">{member.email}</bdi>
          <span className={`factory-state state-${member.active?"ready":"withdrawn"}`}>{member.active?"مفعّل":"موقوف"}</span>
          <select aria-label={`صلاحية ${member.name}`} value={member.role} disabled={busy} onChange={(event) => mutate(() => glassRpc(client,"glass_manage_factory_member",{in_auth_id:member.id,in_role:event.target.value,in_active:member.active}),"تم تعديل الصلاحية.")}>{Object.entries(factoryRoles).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select>
          <button type="button" disabled={busy} onClick={() => mutate(() => glassRpc(client,"glass_manage_factory_member",{in_auth_id:member.id,in_role:member.role,in_active:!member.active}),"تم تحديث الحساب.")}>{member.active ? "إيقاف" : "تفعيل"}</button>
        </article>)}
        {!staff.length && <p className="hint">لا توجد حسابات مطابقة.</p>}
      </div>
      </>}
  </section>;
}
