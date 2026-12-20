import React, {useState} from "react";
import {ArrowDownWideNarrow, ChevronsLeft, ChevronsRight, LayoutGrid, List, ListFilter} from "lucide-react";
import "./records.css";

export const orderSort = [["recent","الأحدث"],["old","الأقدم"],["number","رقم الطلب"],["customerName","العميل"],["supplierName","المورد"]];
export const partySort = [["name","الاسم"],["orders","عدد الطلبات"],["recent","آخر طلب"]];
export const partyFilters = [["","الكل"],["orders","لديهم طلبات"],["empty","بدون طلبات"]];
export const collate = new Intl.Collator("ar",{numeric:true,sensitivity:"base"});
const dateOf = (item) => item.date || item.updated_at || item.updatedAt || item.dispatchedAt || "";
export function sortedOrders(items,sort) {
  return [...items].sort((a,b) => {
    if (sort === "old") return dateOf(a).localeCompare(dateOf(b)) || collate.compare(a.orderNo,b.orderNo);
    if (sort === "number") return collate.compare(b.orderNo,a.orderNo);
    if (sort !== "recent") return collate.compare(a[sort],b[sort]);
    return dateOf(b).localeCompare(dateOf(a)) || collate.compare(b.orderNo,a.orderNo);
  });
}
export function partyResults(items,{sort,filter}) {
  const latest = (p) => p.orders.reduce((last,o) => last > o.date ? last : o.date || last,"");
  return items.filter((p) => !filter || Boolean(p.orders.length) === (filter === "orders"))
    .sort((a,b) => (sort === "orders" ? b.orders.length - a.orders.length : sort === "recent" ? latest(b).localeCompare(latest(a)) : 0) || collate.compare(a.name,b.name));
}
export function useRecords(id,sort="recent",initialView="cards",filter="") {
  const key = "glass.collection." + id;
  const [state,setState] = useState(() => {
    try {
      const view = sessionStorage.getItem(key);
      return {view:["list","cards"].includes(view) ? view : initialView,sort,filter};
    } catch {return {view:initialView,sort,filter:""};}
  });
  return {...state, change(patch) {
    setState((old) => ({...old,...patch}));
    if (patch.view) try {sessionStorage.setItem(key,patch.view);} catch { /* optional */ }
  }};
}
export function RecordTools({controls,sorts=orderSort,filters,children,onChange,label="السجلات"}) {
  const patch = (values) => {controls.change(values);onChange?.();};
  return <div className="record-tools" aria-label={label}>
    {children}
    {filters && <label><ListFilter size={15}/><select aria-label={`تصفية ${label}`} value={controls.filter} onChange={(e) => patch({filter:e.target.value})}>{filters.map(([key,name]) => <option key={key} value={key}>{name}</option>)}</select></label>}
    {sorts?.length > 0 && <label><ArrowDownWideNarrow size={15}/><select aria-label={`ترتيب ${label}`} value={controls.sort} onChange={(e) => patch({sort:e.target.value})}>{sorts.map(([key,name]) => <option key={key} value={key}>{name}</option>)}</select></label>}
    <div role="group" aria-label={`عرض ${label}`}>{[["cards","بطاقات",LayoutGrid],["list","قائمة",List]].map(([id,title,Icon]) =>
      <button type="button" key={id} title={title} aria-label={title} aria-pressed={controls.view === id} onClick={() => patch({view:id})}><Icon size={17}/></button>)}</div>
  </div>;
}

export function RecordPages({page,pageSize,count,onPage}) {
  if (count <= pageSize) return null;
  return <div className="record-paging">
    <button type="button" disabled={!page} onClick={() => onPage(page-1)} title="السابق" aria-label="السابق"><ChevronsRight size={16}/></button>
    <span><bdi dir="ltr">{page*pageSize+1} - {Math.min((page+1)*pageSize,count)}</bdi> من {count}</span>
    <button type="button" disabled={(page+1)*pageSize>=count} onClick={() => onPage(page+1)} title="التالي" aria-label="التالي"><ChevronsLeft size={16}/></button>
  </div>;
}
