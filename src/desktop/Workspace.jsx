import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Barcode, ChevronLeft, ClipboardList, Eye, EyeOff, Home, Pin, PinOff, Search, Settings2, X } from "lucide-react";
import { parseGlassScan } from "../logistics/model.js";
import { buildSearchIndex, searchGlassWorkspace, WORKSPACE_GROUPS } from "./workspace.js";
import "./workspace.css";

export function GlassDesktop({ tabs, layout, onLayout, onOpen, metrics = {} }) {
  const [arrange,setArrange] = useState(false);
  function toggle(field,id) {
    onLayout({ ...layout,[field]:layout[field].includes(id) ? layout[field].filter((item) => item !== id) : [...layout[field],id] });
  }
  function move(ids,id,offset) {
    const next = [...ids];
    const index = next.indexOf(id);
    [next[index],next[index + offset]] = [next[index + offset],next[index]];
    onLayout({ ...layout,order:[...layout.order.filter((other) => !ids.includes(other)),...next] });
  }
  return <section className="glass-desktop" aria-label="سطح المكتب">
    {WORKSPACE_GROUPS.map(({title,tabs:group}) => {
      const ids = [...layout.order.filter((id) => group.includes(id)),...group.filter((id) => !layout.order.includes(id))].filter((id) => tabs.some(([tab]) => tab === id));
      const visible = ids.filter((id) => arrange || !layout.hidden.includes(id));
      if (!visible.length) return null;
      return <section className="glass-desktop-group" key={title}><h3>{title}</h3><div className="glass-desktop-tiles">
        {visible.map((id) => {
          const [,label,Icon] = tabs.find(([tab]) => tab === id) || [];
          if (!Icon) return null;
          const pinned = layout.pinned.includes(id);
          const hidden = layout.hidden.includes(id);
          const index = ids.indexOf(id);
          return <div className={`glass-desktop-tile${hidden ? " is-hidden" : ""}`} data-tile={id} key={id}>
            <button type="button" onClick={() => onOpen(id)} disabled={arrange}><span className="glass-tile-glyph"><Icon size={24} /></span><span className="glass-tile-label"><strong>{label}</strong>{metrics[id] && <small>{metrics[id]}</small>}</span>{pinned ? <Pin size={15} /> : <ChevronLeft size={16} />}</button>
            {arrange && <div className="glass-tile-actions">
              <button type="button" title={pinned ? "إلغاء التثبيت" : "تثبيت"} aria-label={`${pinned ? "إلغاء تثبيت" : "تثبيت"} ${label}`} onClick={() => toggle("pinned",id)}>{pinned ? <PinOff size={15} /> : <Pin size={15} />}</button>
              <button type="button" title={hidden ? "إظهار" : "إخفاء"} aria-label={`${hidden ? "إظهار" : "إخفاء"} ${label}`} onClick={() => toggle("hidden",id)}>{hidden ? <Eye size={15} /> : <EyeOff size={15} />}</button>
              <button type="button" title="تقديم" aria-label={`تقديم ${label}`} disabled={index === 0} onClick={() => move(ids,id,-1)}><ArrowUp size={15} /></button>
              <button type="button" title="تأخير" aria-label={`تأخير ${label}`} disabled={index === ids.length - 1} onClick={() => move(ids,id,1)}><ArrowDown size={15} /></button>
            </div>}
          </div>;
        })}
      </div></section>;
    })}
    <div className="glass-desktop-arrange">{arrange && <button type="button" onClick={() => onLayout({ ...layout,order:[],pinned:[],hidden:[] })}>استعادة الترتيب</button>}<button type="button" aria-pressed={arrange} onClick={() => setArrange(!arrange)} title="تخصيص سطح المكتب" aria-label="تخصيص سطح المكتب"><Settings2 size={17} />{arrange && "تم"}</button></div>
  </section>;
}

export function GlassTaskbar({ tabs, open, pinned, active, dirty, onNavigate, onClose, onToggle, onSearch, version }) {
  const strip = useRef(null);
  useEffect(() => {
    strip.current?.querySelector(".glass-task.current")?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[active]);
  return <nav className="glass-taskbar" aria-label="شريط المهام">
    <button type="button" className="glass-taskbar-home" title="سطح المكتب" aria-label="سطح المكتب" aria-current={active === "desktop" ? "page" : undefined} onClick={() => onNavigate("desktop")}><Home size={17} /></button>
    {onSearch && <button type="button" className="glass-taskbar-search" title="بحث شامل" aria-label="بحث شامل" onClick={onSearch}><Search size={17} /><span>بحث شامل</span></button>}
    <div className="glass-taskbar-tabs" ref={strip}>{pinned.filter(id=>!open.includes(id)).map(id=>{
      const [,label,Icon] = tabs.find(([tab])=>tab===id)||[];
      return Icon && <button key={id} type="button" className="glass-shortcut" title={label} aria-label={`فتح ${label}`} onClick={()=>onNavigate(id)}><Icon size={16}/></button>;
    })}{open.map((id) => {
      const [,label,Icon] = tabs.find(([tab]) => tab === id) || [];
      if (!Icon) return null;
      return <div key={id} className={`glass-task${active === id ? " current" : ""}`}>
        <button type="button" aria-current={active === id ? "page" : undefined} aria-label={label} title={dirty && id === "entry" ? `${label}: مسودة غير محفوظة` : label} onClick={() => active === id ? onToggle(id) : onNavigate(id)}><Icon size={16} /><span>{label}</span>{dirty && id === "entry" && <i aria-hidden="true" />}</button>
        <button type="button" className="glass-close-task" title={`إغلاق ${label}`} aria-label={`إغلاق ${label}`} onClick={() => onClose(id)}><X size={13} /></button>
      </div>;
    })}</div>
    <small className="glass-taskbar-version" dir="ltr">v{version}</small>
  </nav>;
}

export function GlassSearch({ data, tabs, onClose, onSelect }) {
  const dialog = useRef(null);
  const field = useRef(null);
  const [value,setValue] = useState("");
  const [selected,setSelected] = useState(0);
  const query = useDeferredValue(value);
  const index = useMemo(() => buildSearchIndex(data),[data.orders,data.parties]);
  const code = parseGlassScan(query);
  const results = useMemo(() => searchGlassWorkspace(index,tabs,query),[index,tabs,query]);
  const items = code ? [{ ...code,scanKind:code.kind,kind:"scan",id:code.code,label:code.code,detail:"الاستلام بالمسح",Icon:Barcode },...results] : results;
  const active = Math.min(selected,items.length - 1);
  useEffect(() => {
    dialog.current.showModal();
    field.current.focus();
    return () => { dialog.current?.close(); };
  }, []);
  useEffect(() => { document.getElementById(`glass-search-${active}`)?.scrollIntoView({block:"nearest"}); },[active]);
  return <dialog ref={dialog} className="glass-search-dialog" dir="rtl" onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === dialog.current && !event.target.closest(".glass-search-body")) onClose(); }}>
    <div className="glass-search-body"><div className="glass-search-input"><Search size={20} /><input ref={field} aria-label="بحث شامل" aria-controls="glass-search-results" autoComplete="off" value={value} placeholder="طلب، إذن، عميل، مشروع أو باركود" onChange={(event) => { setValue(event.target.value); setSelected(0); }} onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setSelected(Math.max(0,Math.min(items.length - 1,active + (event.key === "ArrowDown" ? 1 : -1)))); }
      else if (event.key === "Enter" && items[active]) { event.preventDefault(); if (query === value) onSelect(items[active]); }
    }} /><button type="button" title="إغلاق البحث" aria-label="إغلاق البحث" onClick={onClose}><X size={17} /></button></div>
      <div className="glass-search-results" id="glass-search-results">{items.length ? items.map((item,index) => {
        const Glyph = item.Icon || ClipboardList;
        return <button key={`${item.kind}:${item.id}`} id={`glass-search-${index}`} type="button" className={index === active ? "current" : ""} onClick={() => onSelect(item)}><Glyph size={17} /><strong dir="auto">{item.label}</strong>{item.detail && <small>{item.detail}</small>}<ChevronLeft size={15} /></button>;
      }) : <p>لا توجد نتائج مطابقة.</p>}</div>
    </div>
  </dialog>;
}
