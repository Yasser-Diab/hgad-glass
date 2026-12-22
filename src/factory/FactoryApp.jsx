import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import { Bell, ClipboardList, Factory, KeyRound, LogOut, Banknote, Printer, RefreshCw, Search, Settings, Truck, UsersRound } from "lucide-react";
import { DeliveryNote, ScanCode, ScanDesk, printLogisticsDocument, scanError } from "../logistics/ScanDesk.jsx";
import { glassRpc, missingRpc } from "../logistics/model.js";
import { normalizeSearch } from "../desktop/workspace.js";
import { Breadcrumbs, DesktopWindow, useDesktopWindows } from "../desktop/WindowBar.jsx";
import { GlassTaskbar } from "../desktop/Workspace.jsx";
import { CustomerLedger } from "./CustomerLedger.jsx";
import "../styles/manager-workspace.css";
import "./billing.css";
import { RecordTools, useRecords, sortedOrders } from "../desktop/RecordTools.jsx";
import appLogo from "../../icons/in-app-logo.png";
import "../styles.css";
import "../styles/theme-v013.css";
import "./factory.css";
import { factoryLabelDocument } from "./labels.js";
import { FactoryAdmin } from "./FactoryAdmin.jsx";
import { FactorySettings } from "./FactorySettings.jsx";
import { TICKET_PRESETS, normalizeTicketPreferences, ticketPaperSize } from "../manufacturingTickets.js";

const url = import.meta.env.VITE_SUPABASE_URL || "";
const key = import.meta.env.VITE_SUPABASE_ANON_KEY || "";
const client = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && key ? createClient(url,key,{
  auth:{ storageKey:`yd-glass-factory-auth:${new URL(url).hostname}`, persistSession:true,autoRefreshToken:true }
}) : null;
const labels = { new:"طلبات جديدة", acknowledged:"تم التأكيد", production:"قيد التصنيع", ready:"جاهز للتحميل", dispatched:"تم الشحن", withdrawn:"مسحوب" };
const nextStates = { new:"acknowledged", acknowledged:"production", production:"ready" };
const factoryThemes = { "standard-dark":"داكن قياسي", "premium-dark":"داكن فاخر", "sakura-light":"ساكورا فاتح" };
const OwnOrders=React.lazy(()=>import("./OwnOrders.jsx").then(module=>({default:module.OwnOrders})));
const title = "Y.D Glass Supply";
const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";

function FactoryLogin({ onLogin, error, pending }) {
  const [email,setEmail] = useState("");
  const [password,setPassword] = useState("");
  return <main className="factory-sign-in" dir="rtl"><form className="panel" onSubmit={(event) => { event.preventDefault(); onLogin(email,password); }}>
    <img src={appLogo} alt="Y.D" /><h1 dir="ltr">{title}</h1><small dir="ltr">v{version}</small>
    {error && <p role="alert">{error}</p>}
    <label>البريد الإلكتروني<input dir="ltr" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
    <label>كلمة المرور<input dir="ltr" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
    <button type="submit" className="primary" disabled={pending || !client}><KeyRound size={17} />دخول المصنع</button>
  </form></main>;
}

function FactoryApp() {
  const [session,setSession] = useState(null);
  const [workspace,setWorkspace] = useState(null);
  const [pending,setPending] = useState(false);
  const [error,setError] = useState(client ? "" : "إعداد الاتصال بالمصنع غير متاح.");
  const desk=useDesktopWindows(session?.user?.id && workspace?.profile && "supply:"+session.user.id,"jobs");
  const {active:tab,show:setTab}=desk;
  const [accountsRequest,showAccounts]=useState(null);
  const [entryRequest,showEntry]=useState(null);
  const [message,notify]=useState("");
  const dirty=useRef(false);
  const [billVersion,bumpBills]=useState(0);
  useEffect(()=>{
    if(!message)return;
    const timeout=setTimeout(()=>notify(""),6500);
    return ()=>clearTimeout(timeout);
  },[message]);
  const jobs = useRecords("supply-jobs","number");
  const inbox = useRecords("supply-inbox");
  const shipments = useRecords("supply-shipments","code");
  const [vehicle,setVehicle] = useState("");
  const [jobId,setJobId] = useState("");
  const [filter,setFilter] = useState("");
  const [query,setQuery] = useState("");
  const [preload,setPreload] = useState("");
  const [shipment,setShipment] = useState(null);
  const [detailed,setDetailed] = useState(false);
  const [jobDetail,setJobDetail] = useState(null);
  const [pulseKey,setPulseKey] = useState("");
  const [adminSuppliers,setAdminSuppliers] = useState([]);
  const [theme,setTheme] = useState(() => localStorage.getItem("yd-glass-factory-theme") || "standard-dark");
  const notifying = useRef(false);
  const requestEpoch = useRef(0);
  const inFlight = useRef(false);
  const pulse = useRef(null);
  const profile = workspace?.profile;
  const role=profile?.role;
  useEffect(()=>{
    if (!role || role==="master") return;
    if (role!=="manager") {
      dirty.current=false;
      showAccounts(null);showEntry(null);
      desk.close("accounts");desk.close("own");
    }
    if (!["manager","dispatch"].includes(role)) {
      desk.close("load");setPreload("");setShipment(null);
    }
  },[role]);

  useEffect(() => {
    if (!client) return;
    client.auth.getSession().then(({data}) => setSession(data.session));
    const {data:{subscription}} = client.auth.onAuthStateChange((_event,next) => setSession(next));
    return () => subscription.unsubscribe();
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = Object.hasOwn(factoryThemes,theme) ? theme : "standard-dark";
    localStorage.setItem("yd-glass-factory-theme",theme);
  },[theme]);

  const refresh = useCallback(async (options = {}) => {
    if (!session?.user?.id || (options.poll && inFlight.current)) return;
    const epoch = ++requestEpoch.current;
    inFlight.current = true;
    try {
      if (options.poll && pulse.current === "master") return;
      if (options.poll && pulse.current && pulse.current !== "legacy") {
        const next = JSON.stringify(await glassRpc(client,"glass_supply_pulse"));
        if (next === pulse.current) return;
      }
      let loaded;
      try { loaded = await glassRpc(client,"glass_supply_workspace"); }
      catch (reason) {
        if (missingRpc(reason)) loaded = await glassRpc(client,"glass_factory_workspace");
        else if (reason?.code === "42501") {
          const profile = await glassRpc(client,"glass_supply_master_profile");
          loaded = {profile,jobs:[],shipments:[],customers:[],notifications:[]};
        } else throw reason;
      }
      if (epoch !== requestEpoch.current) return;
      const nextPulse = loaded.profile.role === "master" ? "master" : loaded.pulse ? JSON.stringify(loaded.pulse) : "legacy";
      pulse.current = nextPulse;
      setPulseKey(nextPulse);
      setWorkspace(loaded);
      setError("");
      const bridge = window.glassFactoryDesktop;
      if (!bridge || notifying.current) return;
      notifying.current = true;
      try {
        const storage = `yd-factory-toasts:${session.user.id}`;
        const sent = new Set(JSON.parse(localStorage.getItem(storage) || "[]"));
        const alerts = loaded.notifications.filter((item) => !item.read && !sent.has(item.id));
        if (alerts.length && (await bridge.notify({ count:alerts.length,jobId:alerts[0].jobId }))?.ok) {
          alerts.forEach((item) => sent.add(item.id));
          localStorage.setItem(storage,JSON.stringify([...sent].slice(-400)));
        }
      } finally { notifying.current = false; }
    } catch (reason) {
      if (epoch !== requestEpoch.current) return;
      if (reason?.code === "42501") {
        setWorkspace(null);
        setError("هذا الحساب غير مفعّل للمصنع. استخدم بريد الدخول المخصّص للتوريد، أو اطلب من المسؤول تفعيل حسابك.");
        await client.auth.signOut({scope:"local"});
      } else setError("تعذر تحديث بيانات المصنع. حاول مرة أخرى.");
    } finally { if (epoch === requestEpoch.current) inFlight.current = false; }
  },[session?.user?.id]);

  useEffect(() => {
    if (!session?.user?.id) {
      ++requestEpoch.current; inFlight.current=false; pulse.current=null;
      setPulseKey("");setJobDetail(null);setAdminSuppliers([]);setWorkspace(null);
      setJobId("");setPreload("");setFilter("");setQuery("");setVehicle("");setShipment(null);
      dirty.current=false;showAccounts(null);showEntry(null);notify("");
      return;
    }
    refresh();
    const check = () => { if (navigator.onLine && (document.visibilityState === "visible" || window.glassFactoryDesktop)) refresh({poll:true}); };
    const timer = window.setInterval(check,15000);
    window.addEventListener("online",check);
    window.addEventListener("focus",check);
    document.addEventListener("visibilitychange",check);
    return () => { ++requestEpoch.current; inFlight.current=false; clearInterval(timer); window.removeEventListener("online",check); window.removeEventListener("focus",check);document.removeEventListener("visibilitychange",check); };
  },[refresh,session?.user?.id]);

  const loadAdminSuppliers = useCallback(async () => {
    const {data,error} = await client.from("suppliers").select("id,name").order("name");
    if (error) throw error;
    setAdminSuppliers(data || []);
  },[]);

  useEffect(() => {
    if (profile?.role === "master") loadAdminSuppliers().catch(() => setError("تعذر تحميل قائمة الموردين."));
  },[profile?.role,loadAdminSuppliers]);

  useEffect(() => {
    if (!jobId || !profile || profile.role === "master" || pulseKey === "legacy" || tab !== "jobs") return;
    let active = true;
    glassRpc(client,"glass_supply_job",{in_job:jobId}).then((job) => { if (active) setJobDetail(job); })
      .catch(() => { if (active) { setJobDetail(null);setError("تعذر فتح تفاصيل الطلب."); } });
    return () => { active=false; };
  },[jobId,profile?.id,pulseKey,tab]);

  // The workspace pulse already invalidates the selected job on a production or shipment change.
  // Don't download its full drawings again on a second, independent timer.

  useEffect(() => window.glassFactoryDesktop?.onOpenJob((id) => { setJobId(id); setFilter(""); setQuery(""); setTab("jobs"); }),[]);

  async function signIn(email,password) {
    if (!client || pending) return;
    setPending(true); setError("");
    try {
      const result = await client.auth.signInWithPassword({email:email.trim(),password});
      if (result.error) setError("تعذر تسجيل الدخول. تحقق من البريد الإلكتروني وكلمة المرور.");
    } finally { setPending(false); }
  }

  async function action(fn) {
    setPending(true); setError("");
    try { await fn(); await refresh(); return true; }
    catch (reason) { setError(reason?.message === "GLASS_JOB_CHANGED" ? "تغير الطلب. حدّث القائمة وأعد المراجعة." : scanError(reason)); return false; }
    finally { setPending(false); }
  }

  if (!session) return <FactoryLogin onLogin={signIn} error={error} pending={pending} />;
  if (!workspace) return <main className="factory-sign-in" dir="rtl"><div className="panel" role="status">{error || "جاري تحميل المصنع…"}{error && <div className="actions"><button onClick={refresh}>تحديث</button><button onClick={() => client.auth.signOut({scope:"local"})}>خروج</button></div>}</div></main>;
  const canDispatch = ["manager","dispatch"].includes(profile.role);
  const canProduce = ["manager","production"].includes(profile.role);
  const unread = workspace.notifications.filter((notice) => !notice.read).length;
  const visible = sortedOrders(workspace.jobs.filter((job) => (!filter || job.state === filter) && (!query || normalizeSearch(`${job.orderNo} ${job.customer} ${job.beneficiary||""} ${job.project}`).includes(normalizeSearch(query)))),jobs.sort);
  const notices=sortedOrders(workspace.notifications.filter(n=>!inbox.filter||Boolean(n.read)===(inbox.filter==="read")),inbox.sort);
  const loads=sortedOrders(workspace.shipments.filter(s=>normalizeSearch([s.vehicle,s.code].join(" ")).includes(normalizeSearch(vehicle))),shipments.sort);
  const selected = pulseKey === "legacy" ? visible.find((job) => job.id === jobId) : jobDetail?.id === jobId ? jobDetail : null;
  const nav=profile.role==="master"?[["jobs","إدارة الموردين",Settings]]:[
    ["jobs","طلبات المصنع",ClipboardList],...(canDispatch?[["load","تحميل الشحنات",Truck]]:[]),["inbox","التنبيهات",Bell],
    ...(profile.role==="manager"?[["own","طلبات العملاء",UsersRound],["accounts","حسابات العملاء",Banknote]]:[])];
  const settingsTitle=profile.role==="master"?"إعدادات الحساب":"إعدادات المصنع";
  nav.push(["settings",settingsTitle,Settings]);
  function hasDraft(id) {
    return (id==="own" && dirty.current) || !!document.querySelector(
      `.desk-window[data-window="${id}"] :is([data-unsaved="true"],.billing-editor,.scan-footer)`
    );
  }
  function closeTab(id) {
    if (hasDraft(id) && !window.confirm("إغلاق النافذة؟ ستفقد أي بيانات لم تحفظها.")) return false;
    desk.close(id);
    if(id==="own"){dirty.current=false;showEntry(null);}
    if(id==="accounts")showAccounts(null);
    if(id==="jobs")setJobId("");
    if(id==="load"){setShipment(null);setPreload("");}
  }
  function openAccounts(id,create=false,pricing=null){
    if (hasDraft("accounts") && !window.confirm("إلغاء تعديلات الحساب غير المحفوظة؟")) return;
    showAccounts({id,create,pricing});setTab("accounts");
  }
  function openEntry(value){showEntry(value);setTab("own");}
  function onSaved(id){
    setJobId(id);setFilter("");setQuery("");bumpBills(n=>n+1);
    void refresh();
  }
  const desktopPrint = window.glassFactoryDesktop ? (html,size) => window.glassFactoryDesktop.print(html,size) : undefined;

  return <main className="factory-shell glass-manager-shell" dir="rtl">
    <header className="factory-header">
      <img src={appLogo} alt="Y.D"/>
      <div className="supply-title"><strong dir="ltr">{title}</strong><small>{[profile.supplier,profile.name].filter(Boolean).join(" · ")}</small></div>
      <Breadcrumbs desk={desk} onClose={closeTab} tabs={nav} detail={tab==="jobs"?selected?.orderNo:desk.detail?.name} onParent={tab==="jobs"?()=>setJobId(""):desk.detail?.back}/>
      <div className="actions">
        <select aria-label="المظهر" value={theme} onChange={(event)=>setTheme(event.target.value)}>{Object.entries(factoryThemes).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
        <button type="button" title={settingsTitle} aria-label={settingsTitle} onClick={()=>setTab("settings")}><Settings size={17}/></button>
        <button type="button" title="تحديث" aria-label="تحديث" onClick={()=>{bumpBills(n=>n+1);if(profile.role==="master")loadAdminSuppliers().catch(()=>setError("تعذر تحميل قائمة الموردين."));else refresh();}}><RefreshCw size={17}/></button>
        <button type="button" title="خروج" aria-label="خروج" onClick={()=>{if(!desk.open.some(hasDraft)||confirm("الخروج دون حفظ التعديلات؟"))client.auth.signOut({scope:"local"});}}><LogOut size={17}/></button>
      </div>
    </header>
    {(error||message)&&<div className="notice" role="status"><span>{error||message}</span><button onClick={()=>{notify("");setError("");}}>إغلاق</button></div>}
    <div className="desk-stage">
      <nav className="record-grid supply-launcher">{nav.map(([id,label,Icon])=><button type="button" key={id} onClick={()=>setTab(id)}><Icon size={20}/>{label}</button>)}</nav>
      {desk.open.filter(id=>nav.some(([key])=>key===id)).map((tab,index)=>
        <DesktopWindow key={desk.owner+tab} desk={desk} id={tab} index={index} title={nav.find(([id])=>id===tab)?.[1]} close={closeTab} access={profile.role} snapshot={workspace}>
    {tab==="jobs" && profile.role==="master" && <FactoryAdmin client={client} profile={profile} suppliers={adminSuppliers} refresh={loadAdminSuppliers} />}
    {tab==="settings" && <FactorySettings key={profile.role} client={client} profile={profile} email={session.user.email} refresh={refresh}/>}
    {tab === "jobs" && profile.role !== "master" && <section className="factory-jobs" aria-label="قائمة طلبات المصنع"><div className="factory-filters"><label><Search size={17} /><input aria-label="بحث الطلبات" placeholder="رقم الطلب أو العميل أو المستفيد أو المشروع" value={query} onChange={(event) => setQuery(event.target.value)} /></label><select aria-label="مرحلة التصنيع" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">كل المراحل</option>{Object.entries(labels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></div>
      <RecordTools label="طلبات المصنع" controls={jobs} sorts={[["number","رقم الطلب"],["customer","العميل"],["project","المشروع"]]}/>
      <div className="factory-job-layout"><div className="factory-job-list" data-view={jobs.view}>{visible.map((job) => <button key={job.id} className={job.id === jobId ? "active" : ""} type="button" onClick={() => setJobId(job.id)}><strong dir="ltr">{job.orderNo}</strong><span>{[job.customer,job.beneficiary,job.project].filter(Boolean).join(" / ")}</span><small className={`factory-state state-${job.state}`}>{labels[job.state]}</small></button>)}{!visible.length && <p>لا توجد طلبات مطابقة.</p>}</div>
      {selected ? <JobDetail key={profile.ticketDefaults?.revision || 0} defaults={profile.ticketDefaults} job={selected} pending={pending} onAccount={profile.role==="manager"&&selected.state!=="withdrawn"?async()=>{
        if(!selected.own){
          const buyer=workspace.customers.find(c=>c.is_hgad);
          if(!buyer){notify("لم يتم ربط الطلب بحساب HGAD. حدّث قائمة الطلبات.");return;}
          openAccounts(buyer.id,false,selected.changed?null:selected.id);
          return;
        }
        try {const order=await glassRpc(client,"glass_own_worksheet",{in_job:selected.id});
          if(order.worksheet)openEntry({job:order});else openAccounts(order.customerId);
        } catch {notify("تعذر تحميل بيانات الطلب.");}
      }:null} canDispatch={canDispatch} canProduce={canProduce} onNext={(state) => action(() => glassRpc(client,"glass_factory_update_job",{in_job:selected.id,in_revision:selected.revision,in_state:state}))} onLoad={() => { setPreload(selected.orderCode);setTab("load"); }} onPrint={(paper) => action(async () => printLogisticsDocument(await factoryLabelDocument(client,selected.id,paper),desktopPrint,ticketPaperSize(paper))) } /> : <div className="factory-placeholder"><Factory size={28} />{visible.length ? "اختر طلباً من القائمة" : "قائمة الإنتاج فارغة"}</div>}</div>
    </section>}
    {tab === "inbox" && <section className="panel factory-inbox"><h2>تنبيهات المصنع</h2><RecordTools label="التنبيهات" controls={inbox} sorts={[["recent","الأحدث"],["old","الأقدم"],["number","رقم الطلب"]]} filters={[["","الكل"],["new","غير مقروءة"],["read","مقروءة"]]}/>
      <div className="record-grid" data-view={inbox.view}>{notices.map((notice) => <button type="button" key={notice.id} className={notice.read ? "" : "unread"} onClick={async () => { await action(() => glassRpc(client,"glass_factory_mark_read",{in_notice:notice.id}));setJobId(notice.jobId);setTab("jobs");setFilter("");setQuery(""); }}><Bell size={16} /><bdi>{notice.orderNo}</bdi><span>{{withdrawn:"سُحب الطلب",changed:"تم تعديل الطلب",replacement:"قطعة بديلة"}[notice.event] || "طلب جديد"}</span><time>{new Date(notice.date).toLocaleString("ar-EG")}</time></button>)}</div>{notices.length === 0 && <p>لا توجد تنبيهات.</p>}</section>}
    {tab === "load" && canDispatch && <><ScanDesk mode="load" client={client} userId={profile.id} seedCode={preload} onCommitted={refresh} desktopPrint={desktopPrint} /><section className="panel factory-shipments"><h2>الشحنات السابقة</h2><RecordTools label="الشحنات" controls={shipments} sorts={[["code","رقم الشحنة"],["vehicle","السيارة"]]}><input type="search" value={vehicle} onChange={e=>setVehicle(e.target.value)} placeholder="رقم الشحنة أو السيارة"/></RecordTools>
      <div className="record-grid" data-view={shipments.view}>{loads.map((item) => <button key={item.code} type="button" onClick={() => action(async () => setShipment(await glassRpc(client,"glass_read_shipment",{in_code:item.code})))}><bdi>{item.code}</bdi><span>{item.vehicle}</span><span>{item.count} قطعة</span></button>)}</div>{shipment && <DeliveryNote shipment={shipment} detailed={detailed} onDetail={setDetailed} onClose={() => setShipment(null)} desktopPrint={desktopPrint} />}</section></>}
    {tab==="own"&&profile.role==="manager"&&<React.Suspense fallback={<p>جار فتح جدول الإدخال…</p>}>
      <OwnOrders client={client} profile={profile} request={entryRequest} customers={workspace.customers} jobs={workspace.jobs}
        onAccounts={openAccounts} onSaved={onSaved} onDirty={value=>{dirty.current=value;}} notify={notify}/>
    </React.Suspense>}
    {tab==="accounts"&&profile.role==="manager"&&<CustomerLedger client={client} customers={workspace.customers} profile={profile}
      request={accountsRequest} onEntry={openEntry} refresh={refresh} notify={notify} desktopPrint={desktopPrint} pulse={pulseKey+":"+billVersion}/>}
        </DesktopWindow>)}
    </div>
    <GlassTaskbar tabs={nav} open={desk.open} pinned={[]} active={tab} onNavigate={setTab}
      onClose={closeTab} onToggle={desk.minimize} version={version}/>
  </main>;
}

function JobDetail({job,defaults,pending,canDispatch,canProduce,onNext,onLoad,onPrint,onAccount}) {
  const [paper,setPaper] = useState(() => {
    if (defaults) return normalizeTicketPreferences(defaults);
    try { return normalizeTicketPreferences(JSON.parse(localStorage.getItem("yd-supply-ticket-paper") || "{}")); }
    catch { return normalizeTicketPreferences(); }
  });
  useEffect(() => {
    if (!defaults) localStorage.setItem("yd-supply-ticket-paper",JSON.stringify(paper));
  },[paper,defaults]);
  const next = nextStates[job.state];
  return <section className="factory-job-detail" aria-label="تفاصيل الطلب"><header><div><h2 dir="ltr">{job.orderNo}</h2><span>العميل: <bdi>{job.customer}</bdi></span>
      {job.beneficiary&&<div>المستفيد: <bdi>{job.beneficiary}</bdi></div>}
      {job.project&&<div>المشروع: <bdi>{job.project}</bdi></div>}</div><span className={`factory-state state-${job.state}`}>{labels[job.state]}</span></header>
    {job.changed && job.state !== "withdrawn" && <p className="scan-message">تغير الطلب لدى العميل. انتظر إعادة إرساله قبل البدء أو التحميل.</p>}
    {!!job.pieces && <div className="factory-counts"><span>المطلوب <bdi>{job.pieces}</bdi></span><span>تم تحميله <bdi>{job.loaded}</bdi></span><span>المتبقي <bdi>{Math.max(0,job.pieces-job.loaded)}</bdi></span></div>}
    {job.details.map((item,i) => <article key={item.id || i} className="factory-line"><strong>{item.description || item.code}</strong><bdi>{item.quantity} قطعة</bdi>{item.widthMm && <bdi>{item.widthMm} × {item.heightMm} مم</bdi>}{item.layers?.map((layer,index) => <span key={index}>{layer.glassType} {layer.thickness} <bdi>{layer.width} × {layer.height} سم</bdi></span>)}{item.notes && <small>{item.notes}</small>}{item.drawing?.panels?.map((panel) => <small key={panel.id}><bdi>{panel.code || panel.label}: {panel.width} × {panel.height} مم</bdi></small>)}</article>)}
    {job.orderCode && !job.changed && job.state !== "withdrawn" && <ScanCode code={job.orderCode} />}
    <div className="actions">{onAccount && <button onClick={onAccount}><Banknote size={16}/>{job.own?"فتح طلب العميل":job.changed?"حساب HGAD":"تسعير الطلب"}</button>}{next && canProduce && !job.changed && <button type="button" className="primary" disabled={pending} onClick={() => onNext(next)}>{labels[next]}</button>}{canDispatch && job.orderCode && job.state === "ready" && !job.changed && <button type="button" onClick={onLoad}><Truck size={17} />تحميل الطلب</button>}{job.orderCode && !job.changed && job.state !== "withdrawn" && <>
      <select aria-label="مقاس الورق" value={String(paper.widthMm)} onChange={(event) => setPaper({...paper,...TICKET_PRESETS.find((item) => String(item.widthMm) === event.target.value)})}>{TICKET_PRESETS.map(({widthMm,heightMm}) => <option key={widthMm} value={String(widthMm)}>{widthMm} × {heightMm} مم</option>)}</select>
      <select aria-label="وحدة مقاس الزجاج" value={paper.measurementUnit} onChange={(event) => setPaper({...paper,measurementUnit:event.target.value})}><option value="mm">مم</option><option value="cm">سم</option></select><button type="button" disabled={pending} onClick={() => onPrint(paper)}><Printer size={17} />تذاكر القطع</button></>}</div>
  </section>;
}


createRoot(document.getElementById("root")).render(<FactoryApp />);
