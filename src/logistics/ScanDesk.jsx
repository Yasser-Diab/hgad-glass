import React, { useEffect, useRef, useState } from "react";
import { Barcode, Camera, Check, ClipboardList, PackageCheck, Plus, Printer, RefreshCw, Truck, X } from "lucide-react";
import { confirmedBatch, glassRpc, groupStagedPieces, missingRpc, parseGlassScan, stageScannedPieces } from "./model.js";
import "./logistics.css";
import { nativeGlassPrint } from "./androidPrint.js";
import { RecordTools, useRecords, collate } from "../desktop/RecordTools.jsx";
import { normalizeSearch } from "../desktop/workspace.js";

const empty = () => ({ vehicle: "", pieces: [], scans: [], batch: null });
const stateNames = {
  ready: "متاح", received: "تم الاستلام", damaged: "تالف", dispatched: "تم الشحن",
  not_dispatched: "لم تُشحن", voided: "ملغاة", changed: "المواصفات تغيرت"
};
const errorNames = {
  GLASS_LOAD_CONFLICT: "تعذر التحميل: بعض القطع شُحنت أو تغيرت. راجع الرموز وحاول من جديد.",
  GLASS_RECEIVE_CONFLICT: "بعض القطع تغيّرت أو استُلِمت على جهاز آخر. راجعها قبل التأكيد.",
  GLASS_MANUAL_RECEIPT_LIMIT: "العدد يتجاوز المتبقي بعد الاستلام السابق. امسح القطع المتبقية فقط وراجع الكميات المستلمة يدويًا.",
  GLASS_MIXED_SUPPLIERS: "يجب أن يكون تحميل السيارة من مورد واحد.",
  GLASS_INTERNAL_REQUIRED: "هذه العملية لحسابات الاستلام الداخلية فقط.",
  GLASS_ACCESS_DENIED: "لا تملك صلاحية تنفيذ هذه العملية.",
  GLASS_BATCH_CONFLICT: "تغيّر محتوى الدفعة. راجع العملية قبل إعادة المحاولة.",
  GLASS_LABEL_OVERFLOW: "مواصفة الزجاج أطول من المساحة المتاحة. لم تُطبع تذكرة ناقصة.",
  GLASS_OFFLINE: "الاتصال غير متاح. تبقى الدفعة على هذا الجهاز حتى التأكيد."
};

function readDraft(key) {
  if (!key) return empty();
  try { return { ...empty(), ...JSON.parse(localStorage.getItem(key) || sessionStorage.getItem(key) || "{}") }; }
  catch { return empty(); }
}

function CameraReader({ onScan, onClose, onError }) {
  const video = useRef(null);
  const latest = useRef(onScan);
  latest.current = onScan;
  useEffect(() => {
    let stopped = false;
    let controls;
    let stream;
    let lastScan = { code: "", time: 0 };
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera unavailable");
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import("@zxing/browser"), import("@zxing/library")]);
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return; }
        const reader = new BrowserMultiFormatReader(new Map([[DecodeHintType.POSSIBLE_FORMATS,[BarcodeFormat.QR_CODE,BarcodeFormat.CODE_128]]]), { delayBetweenScanAttempts: 140 });
        controls = await reader.decodeFromStream(stream, video.current, (result) => {
          const code = result?.getText();
          if (!code || stopped || (code === lastScan.code && Date.now() - lastScan.time < 1800)) return;
          lastScan = { code, time: Date.now() };
          latest.current(code);
        });
        if (stopped) controls.stop();
      } catch {
        if (!stopped) onError("تعذر تشغيل الكاميرا. تحقق من الإذن أو أدخل الرمز يدوياً.");
        stream?.getTracks().forEach((track) => track.stop());
      }
    }
    start();
    const stop = () => { stopped = true; controls?.stop(); stream?.getTracks().forEach((track) => track.stop()); };
    const onVisibility = () => { if (document.hidden) { stop(); onError(""); } };
    document.addEventListener("visibilitychange",onVisibility);
    return () => { document.removeEventListener("visibilitychange",onVisibility); stop(); };
  }, [onError]);
  return <div className="scan-camera"><video ref={video} muted playsInline aria-label="معاينة الكاميرا" /><button type="button" onClick={onClose} title="إغلاق الكاميرا" aria-label="إغلاق الكاميرا"><X size={18} /></button></div>;
}

export function ScanDesk({ client, userId, mode, onCommitted, seedCode = "", desktopPrint, canCorrect = false }) {
  const key = userId ? `glass-scan-draft:${userId}:${mode}` : "";
  const [draft, setDraft] = useState(() => readDraft(key));
  const draftRef = useRef(draft);
  const input = useRef(null);
  const blockedScan = useRef(false);
  const scanTail = useRef(Promise.resolve());
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const [value, setValue] = useState(seedCode);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState(false);
  const cameraError = useRef((notice) => { setCamera(false); if (notice) setMessage(notice); });
  const [options, setOptions] = useState(null);
  const [shipment, setShipment] = useState(null);
  const [shipmentCode, setShipmentCode] = useState("");
  const [detail, setDetail] = useState(false);
  const [review, setReview] = useState(false);
  const records = useRecords("scan-"+mode,"scan");
  const [search,setSearch] = useState("");
  const [correction,setCorrection] = useState(null);
  const [replacementCode,setReplacementCode] = useState("");
  const [online, setOnline] = useState(() => navigator.onLine);
  const loading = mode === "load";
  blockedScan.current = !!options || !!correction;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (seedCode) setValue(seedCode); }, [seedCode]);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online",update);
    window.addEventListener("offline",update);
    return () => { window.removeEventListener("online",update); window.removeEventListener("offline",update); };
  }, []);

  function change(next) {
    draftRef.current = typeof next === "function" ? next(draftRef.current) : next;
    if (key) {
      try {
        localStorage.setItem(key,JSON.stringify(draftRef.current));
        sessionStorage.removeItem(key);
      } catch { /* Keep the in-memory review usable. */ }
    }
    if (mounted.current) setDraft(draftRef.current);
  }

  function stage(pieces) {
    const prior = draftRef.current.pieces;
    const added = stageScannedPieces(prior,pieces,mode);
    change((current) => ({ ...current, pieces: added }));
    setReview(false);
    setMessage(added.length > prior.length ? `تمت إضافة ${added.length - prior.length} قطعة للمراجعة.` : "القطع مضافة بالفعل أو غير متاحة لهذه الدفعة.");
  }

  function closeGroup() {
    blockedScan.current = false;
    setOptions(null);
    input.current?.focus();
    drainPendingScans();
  }

  async function resolveCode(raw) {
    if (!mounted.current || draftRef.current.batch || busyRef.current || blockedScan.current) return;
    const parsed = parseGlassScan(raw);
    if (!parsed || (loading && parsed.kind === "shipment")) { setMessage("رمز غير صالح لهذه العملية."); return; }
    if (draftRef.current.pieces.some((piece) => piece.code === parsed.code)) { setMessage("هذه القطعة في قائمة المراجعة بالفعل."); return; }
    if (!navigator.onLine) {
      change((current) => ({ ...current, scans: [...new Set([...current.scans,parsed.code])] }));
      setMessage("تم حفظ المسح على الجهاز ولم يُؤكد بعد.");
      return;
    }
    try {
      const result = await glassRpc(client,"glass_resolve_scan",{ in_code: parsed.code, in_mode: mode });
      if (!mounted.current) return;
      change((current) => ({ ...current, scans: current.scans.filter((code) => code !== parsed.code) }));
      if (result.state === "split_order") {
        setOptions(null);
        setMessage("هذا الطلب موزع على أكثر من شحنة أو لم يخرج كاملاً. امسح رمز الشحنة أو كل قطعة.");
      } else if (result.state === "unknown") {
        setOptions(null);
        setMessage("الرمز غير معروف أو لا يتبع جهة العمل الحالية.");
      } else if (parsed.kind !== "piece") {
        blockedScan.current = true;
        setCamera(false);
        setOptions({ ...parsed, pieces: result.pieces });
        setMessage("");
      } else if (result.pieces[0]?.state === "ready") {
        stage(result.pieces);
      } else {
        const piece = result.pieces[0];
        if (!loading && canCorrect && ["received","damaged"].includes(piece?.state)) {
          blockedScan.current = true;
          setCamera(false);
          setCorrection({piece,action:piece.state === "received" ? "damaged" : "received",note:"",id:crypto.randomUUID()});
        }
        setMessage(stateNames[piece?.state] || "القطعة غير متاحة.");
      }
    } catch (error) {
      if (!mounted.current) return;
      if (isTransportFailure(error)) change((current) => ({ ...current, scans: [...new Set([...current.scans,parsed.code])] }));
      setMessage(scanError(error));
    }
  }

  function queueScan(raw) {
    const work = scanTail.current.then(() => resolveCode(raw));
    scanTail.current = work.catch(() => {});
    return work;
  }

  function drainPendingScans() {
    void (async () => {
      for (const code of [...draftRef.current.scans]) {
        if (blockedScan.current || draftRef.current.batch || !navigator.onLine || !mounted.current) break;
        await queueScan(code);
        if (draftRef.current.scans.includes(code)) break;
      }
    })();
  }

  useEffect(() => {
    if (online) drainPendingScans();
  }, [online]);

  async function commit() {
    if (busyRef.current) return;
    const current = draftRef.current;
    const payload = current.batch || confirmedBatch(mode,crypto.randomUUID(),current.vehicle,current.pieces);
    if (!payload || !navigator.onLine) return setMessage(!navigator.onLine ? errorNames.GLASS_OFFLINE : "أكمل البيانات المطلوبة قبل التأكيد.");
    busyRef.current = true;
    setBusy(true);
    setCamera(false);
    change((draft) => ({ ...draft, batch: payload }));
    try {
      const result = await glassRpc(client,loading ? "glass_dispatch" : "glass_receive",payload);
      change((draft) => ({ ...empty(), vehicle: loading ? "" : draft.vehicle, scans: draft.scans }));
      if (mounted.current) {
        setReview(false);
        setOptions(null);
        if (loading) setShipment(result);
        setMessage(loading ? "تم تأكيد خروج الشحنة." : `تم استلام ${result.received} قطعة، وتسجيل ${result.damaged} تالفة.`);
      }
      onCommitted?.(result);
      setTimeout(drainPendingScans,0);
    } catch (error) {
      if (!isTransportFailure(error)) change((draft) => ({ ...draft, batch: null }));
      if (mounted.current) setMessage(scanError(error));
    } finally { busyRef.current = false; if (mounted.current) { setBusy(false); input.current?.focus(); } }
  }

  function patchPiece(code, patch) {
    change((current) => ({ ...current, pieces: current.pieces.map((piece) => piece.code === code ? { ...piece, ...patch } : piece) }));
  }

  async function fetchNote(event) {
    event.preventDefault();
    const code = parseGlassScan(shipmentCode);
    if (code?.kind !== "shipment") return;
    try {
      const saved = await glassRpc(client,"glass_read_shipment",{in_code:code.code});
      if (!saved) return setMessage("لم يتم العثور على إذن التسليم.");
      setShipment(saved);
    } catch (error) { setMessage(scanError(error)); }
  }

  async function correctPiece(event) {
    event.preventDefault();
    if (busyRef.current || !correction?.note.trim()) return;
    busyRef.current = true; setBusy(true);
    try {
      const result = await glassRpc(client,"glass_correct_piece",{in_action_id:correction.id,in_code:correction.piece.code,in_action:correction.action,in_note:correction.note.trim()});
      setReplacementCode(result.code || "");
      setCorrection(null);
      blockedScan.current = false;
      setMessage(result.code ? "تم إصدار باركود جديد للقطعة البديلة. الرمز القديم ملغى." : "تم تسجيل تصحيح حالة القطعة.");
      onCommitted?.(result);
      setTimeout(drainPendingScans,0);
    } catch (error) { setMessage(scanError(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const groups = groupStagedPieces(draft.pieces);
  const showAll = review || draft.batch || !search.trim();
  const filtered = showAll ? groups : groups.map(group=>({...group,pieces:group.pieces.filter(p=>
    normalizeSearch([group.order,group.project,p.code,p.glass_code].join(" ")).includes(normalizeSearch(search))
  )})).filter(group=>group.pieces.length);
  const shown = records.sort==="scan" ? filtered : [...filtered].sort((a,b)=>collate.compare(a[records.sort],b[records.sort]));
  const locked = busy || !!draft.batch;
  return (
    <section className="panel scan-desk" dir="rtl" aria-label={loading ? "تحميل الشحنات" : "استلام بالمسح"}>
      <header className="scan-heading"><div><h2>{loading ? <Truck size={20} /> : <PackageCheck size={20} />}{loading ? "تحميل الشحنات" : "استلام بالمسح"}</h2><span>{draft.pieces.length} قطعة · {groups.length} طلب</span></div>
        {!!draft.scans.length && <button type="button" disabled={locked} onClick={() => queueScan(draft.scans[0])}><RefreshCw size={16} />{draft.scans.length} بانتظار التحقق</button>}</header>
      <form className="scan-command" onSubmit={(event) => { event.preventDefault(); if (value.trim()) { queueScan(value); setValue(""); } input.current?.focus(); }}>
        {loading && <label>رقم السيارة أو الشحنة<input value={draft.vehicle} maxLength={100} disabled={locked} onChange={(event) => change((current) => ({ ...current, vehicle: event.target.value }))} /></label>}
        <label>{loading ? "رمز القطعة أو الطلب" : "رمز القطعة أو الطلب أو الشحنة"}<input ref={input} dir="ltr" autoComplete="off" spellCheck={false} value={value} disabled={locked} onChange={(event) => setValue(event.target.value)} /></label>
        <button type="submit" className="primary" disabled={!value.trim() || locked}><Plus size={18} />إضافة</button>
        <button type="button" className="scan-camera-button" disabled={locked} onClick={() => setCamera(!camera)} title="المسح بالكاميرا" aria-label="المسح بالكاميرا" aria-pressed={camera}><Camera size={19} /></button>
      </form>
      {camera && <CameraReader onScan={queueScan} onClose={() => setCamera(false)} onError={cameraError.current} />}
      {message && <div className="scan-message" role="status">{message}</div>}
      {replacementCode && <ScanCode code={replacementCode} />}
      {correction && <form className="scan-options" onSubmit={correctPiece}><header><strong>تصحيح الاستلام</strong><bdi>{correction.piece.code}</bdi></header><div className="scan-command">
        <label>الإجراء<select value={correction.action} disabled={busy} onChange={(event) => setCorrection({...correction,action:event.target.value,id:crypto.randomUUID()})}>
          {correction.piece.state === "received" ? <option value="damaged">تسجيل تلف</option> : <><option value="received">تأكيد سلامة القطعة</option><option value="replace">إصدار قطعة بديلة</option></>}
        </select></label><label>سبب التصحيح<input required maxLength={400} value={correction.note} disabled={busy} onChange={(event) => setCorrection({...correction,note:event.target.value,id:crypto.randomUUID()})} /></label>
        <button className="primary" type="submit" disabled={busy || !correction.note.trim()}><Check size={16} />تأكيد التصحيح</button><button type="button" disabled={busy} onClick={() => setCorrection(null)}>إلغاء</button>
      </div></form>}
      {options && <section className="scan-options" aria-label="مراجعة الرمز المجمع"><header><strong dir="ltr">{options.code}</strong><span>{options.pieces.length} قطعة · {options.pieces.filter((p) => p.state === "ready").length} متاحة</span></header>
        <div className="scan-options-list">{options.pieces.map((piece) => <div key={piece.code}><bdi>{piece.code}</bdi><bdi>{piece.order_no}</bdi><span>{stateNames[piece.state]}</span>{piece.state === "ready" && <button type="button" className="icon-button" title="إضافة القطعة" aria-label={`إضافة ${piece.code}`} onClick={() => stage([piece])}><Plus size={16} /></button>}</div>)}</div>
        <div className="actions"><button type="button" onClick={() => { stage(options.pieces); closeGroup(); }} disabled={!options.pieces.some((piece) => piece.state === "ready")}><Check size={17} />إضافة القطع المتاحة للمراجعة</button><button type="button" onClick={closeGroup}>إغلاق</button></div>
      </section>}
      {!!groups.length && !review && !draft.batch && <RecordTools controls={records} label="القطع" sorts={[["scan","ترتيب المسح"],["order","رقم الطلب"],["project","المشروع"]]}>
        <input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="رقم الطلب أو القطعة أو المشروع"/>
        {!showAll && <span>{shown.reduce((n,g)=>n+g.pieces.length,0)} من {draft.pieces.length} قطعة</span>}
      </RecordTools>}
      <div className="scan-groups" data-view={records.view}>
        {!groups.length && <div className="scan-empty"><Barcode size={26} /><span>لا توجد قطع قيد المراجعة</span></div>}
        {shown.map((group) => <section key={group.pieces[0].order_id} className="scan-group"><header><bdi>{group.order}</bdi><span>{group.project}</span><strong>{group.pieces.length} قطعة</strong></header>
          {group.pieces.map((piece) => <div className="scan-row" key={piece.code}><bdi>{piece.code}</bdi><span>{piece.glass_code || "—"}</span><bdi>{piece.width_mm} × {piece.height_mm} مم</bdi>
            {!loading && <><select aria-label={`حالة ${piece.code}`} value={piece.outcome} disabled={locked} onChange={(event) => patchPiece(piece.code,{outcome:event.target.value})}><option value="received">سليمة</option><option value="damaged">تالفة</option></select>{piece.outcome === "damaged" && <input aria-label={`سبب التلف ${piece.code}`} placeholder="سبب التلف" value={piece.note} disabled={locked} maxLength={400} onChange={(event) => patchPiece(piece.code,{note:event.target.value})} />}</>}
            <button type="button" className="icon-button" disabled={locked} title="إزالة من المراجعة" aria-label={`إزالة ${piece.code}`} onClick={() => change((current) => ({ ...current, pieces: current.pieces.filter((item) => item.code !== piece.code) }))}><X size={16} /></button></div>)}</section>)}
      </div>
      {(draft.pieces.length > 0 || draft.batch) && <footer className="scan-footer">
        {review || draft.batch ? <><strong>{draft.batch ? "تأكيد لم يصل بعد" : `${draft.pieces.length} قطعة للتأكيد`}</strong><button className="primary" disabled={busy || !online || !confirmedBatch(mode,"review",draft.vehicle,draft.pieces) && !draft.batch} type="button" onClick={commit}><Check size={18} />{draft.batch ? "إعادة تأكيد نفس الدفعة" : loading ? "تأكيد خروج السيارة" : "تأكيد الاستلام"}</button>{!draft.batch && <button type="button" onClick={() => setReview(false)}>رجوع للمراجعة</button>}</> :
          <button className="primary" type="button" onClick={() => setReview(true)}><ClipboardList size={18} />مراجعة وتأكيد</button>}
      </footer>}
      {loading && <details className="scan-note-lookup"><summary>إذن تسليم سابق</summary><form className="scan-command" onSubmit={fetchNote}><label>رمز الشحنة<input dir="ltr" value={shipmentCode} onChange={(event) => setShipmentCode(event.target.value)} /></label><button type="submit" disabled={parseGlassScan(shipmentCode)?.kind !== "shipment"}>عرض الإذن</button></form></details>}
      {shipment && <DeliveryNote shipment={shipment} detailed={detail} onDetail={setDetail} onClose={() => setShipment(null)} desktopPrint={desktopPrint} />}
    </section>
  );
}

function isTransportFailure(error) {
  return error?.message === "GLASS_OFFLINE" || /fetch|network|timeout|abort/i.test(error?.message || "") || ["502","503","504"].includes(error?.code);
}

export function scanError(error) {
  if (missingRpc(error)) return "خدمة المسح غير مفعلة بعد على قاعدة البيانات الحالية.";
  if (isTransportFailure(error)) return errorNames.GLASS_OFFLINE;
  return errorNames[error?.message] || "تعذر تنفيذ العملية. تحقق من الاتصال والرموز ثم حاول مرة أخرى.";
}

export function ScanCode({ code }) {
  const [images,setImages] = useState(null);
  useEffect(() => {
    let active = true;
    if (parseGlassScan(code)) Promise.all([import("qrcode"),import("jsbarcode")]).then(async ([QR,barcode]) => {
      const canvas = document.createElement("canvas");
      barcode.default(canvas,code,{format:"CODE128",displayValue:false,margin:14,height:36,width:2});
      const qr = await (QR.default || QR).toDataURL(code,{margin:4,width:160});
      if (active) setImages({ code, qr, bar: canvas.toDataURL() });
    }).catch(() => {});
    return () => { active = false; };
  }, [code]);
  return <div className="glass-scan-code" dir="ltr">{images?.code === code && <><img src={images.qr} alt="QR" /><img src={images.bar} alt="Code 128" /></>}<bdi>{code}</bdi></div>;
}

export async function printLogisticsDocument(html,desktopPrint,size) {
  if (desktopPrint) {
    const result = await desktopPrint(html,size);
    if (result?.canceled) return result;
    if (result?.ok === false) throw new Error("GLASS_PRINT_FAILED");
    return result;
  }
  const nativePrint = nativeGlassPrint(html,"Y.D Glass",size);
  if (nativePrint) return nativePrint;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden","true");
  frame.style.cssText = "position:fixed;width:1px;height:1px;bottom:0;border:0";
  frame.onload = async () => {
    await frame.contentDocument?.fonts?.ready;
    await Promise.allSettled([...(frame.contentDocument?.images || [])].map((img) => img.decode()));
    frame.contentWindow?.print();
    window.setTimeout(() => frame.remove(),60000);
  };
  frame.srcdoc = html;
  document.body.append(frame);
}

export function DeliveryNote({ shipment, detailed, onDetail, onClose, desktopPrint }) {
  const paper = useRef(null);
  const [printError,setPrintError] = useState(false);
  const groups = groupStagedPieces(shipment.manifest || []);
  function print() {
    const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>${shipment.code}</title><style>@page{size:A4;margin:14mm}body{font:15px Tahoma,Arial,sans-serif;color:#111}h1{font-size:23px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:8px;text-align:start}thead{display:table-header-group}tr{break-inside:avoid}.glass-scan-code{display:flex;align-items:center;gap:12px;margin-block:12px}.glass-scan-code img:first-child{width:24mm}.glass-scan-code img:nth-child(2){width:62mm;max-height:12mm}</style><body>${paper.current.innerHTML}</body></html>`;
    setPrintError(false);
    void printLogisticsDocument(html,desktopPrint).catch(() => setPrintError(true));
  }
  return <section className="delivery-note" aria-label="إذن تسليم"><header><h3>إذن تسليم</h3><div className="actions"><label><input type="checkbox" checked={detailed} onChange={(event) => onDetail(event.target.checked)} />تفاصيل القطع</label><button type="button" onClick={print}><Printer size={16} />طباعة / PDF</button><button type="button" onClick={onClose} title="إغلاق" aria-label="إغلاق"><X size={16} /></button></div></header>
    {printError && <p className="scan-message" role="status">تعذر إرسال الإذن للطابعة.</p>}
    <div ref={paper} className="delivery-paper"><h2>إذن تسليم الزجاج</h2><p>السيارة: <bdi>{shipment.vehicle}</bdi> · {new Date(shipment.dispatchedAt).toLocaleString("ar-EG")}</p><ScanCode code={shipment.code} />
      <table><thead><tr><th>رقم الطلب</th><th>المشروع</th>{detailed ? <><th>كود القطعة</th><th>المقاس (مم)</th></> : <th>عدد القطع المحملة</th>}</tr></thead><tbody>
        {groups.flatMap((group) => detailed ? group.pieces.map((piece) => <tr key={piece.code}><td><bdi>{group.order}</bdi></td><td>{group.project}</td><td><bdi>{piece.code}</bdi></td><td><bdi>{piece.width_mm} × {piece.height_mm}</bdi></td></tr>) : [<tr key={group.order}><td><bdi>{group.order}</bdi></td><td>{group.project}</td><td>{group.pieces.length}</td></tr>])}
      </tbody></table><strong>إجمالي المحمّل: {shipment.manifest.length} قطعة</strong>
    </div></section>;
}
