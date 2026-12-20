import { latinDigits } from "../logistics/model.js";

export const WORKSPACE_GROUPS = [
  { title: "الطلبات", tabs: ["library","entry","orders","dashboard"] },
  { title: "التصنيع والاستلام", tabs: ["manufacturing","receiving"] },
  { title: "الحسابات", tabs: ["customers","suppliers"] },
  { title: "التقارير والإدارة", tabs: ["statements","settings"] }
];

export function normalizeSearch(value) {
  return latinDigits(value).normalize("NFKC").toLowerCase()
    .replace(/[\u0640\u064b-\u065f\u0670]/g,"").replace(/[\u0622\u0623\u0625\u0671]/g,"\u0627").replace(/\u0649/g,"\u064a")
    .trim().replace(/\s+/g," ");
}

function orderNumber(value) {
  const match = normalizeSearch(value).match(/^(?:go\s*[-_ ]?\s*)?([0-9]+)$/);
  return match ? match[1].replace(/^0+(?=\d)/,"") : "";
}

export function buildSearchIndex(data) {
  const index = (data?.orders || []).map((order) => {
    const codes = [order.code,...(order.rows || []).flatMap((row) => [row.code,...(row.drawing?.panels || []).map((panel) => panel.code)])].filter(Boolean);
    const fields = [order.orderNo,order.documentId || order.orderNo,order.customerName,order.project,order.supplierName,...codes].map(normalizeSearch).filter(Boolean);
    return { order, fields, internal:orderNumber(order.orderNo), permit:normalizeSearch(order.documentId), codes:codes.map(normalizeSearch) };
  });
  index.parties = (data?.parties || []).map((party) => ({ ...party, terms: normalizeSearch(party.label) }));
  return index;
}

export function searchGlassWorkspace(index, tabs, value, limit = 25) {
  const query = normalizeSearch(value);
  if (!query) return tabs.filter(([id]) => id !== "desktop").map(([id,label,Icon]) => ({ kind:"tab",id,label,Icon,score:1 }));
  const queryNumber = orderNumber(query);
  const words = query.split(" ");
  const results = [];
  for (const [id,label,Icon] of tabs) {
    const name = normalizeSearch(label);
    if (name.includes(query)) results.push({ kind:"tab",id,label,Icon,score:name === query ? 95 : 45 });
  }
  for (const {terms,...party} of index.parties || []) {
    if (words.every((word) => terms.includes(word))) results.push({ ...party, score:terms === query ? 97 : terms.startsWith(query) ? 75 : 57 });
  }
  for (const item of index) {
    const { order,fields } = item;
    let score = 0;
    if ((queryNumber && queryNumber === item.internal) || fields[0] === query) score = 120;
    else if (item.permit === query) score = 110;
    else if (item.codes.includes(query)) score = 105;
    else if (fields.some((field) => field.startsWith(query))) score = 70;
    else if (words.every((word) => fields.some((field) => field.includes(word)))) score = 55;
    if (score) results.push({ kind:"order",id:order.id || order.orderNo,label:order.orderNo,score,order,
      detail:[order.customerName,order.project,order.documentId].filter(Boolean).join(" / ") });
  }
  return results.sort((a,b) => b.score - a.score).slice(0,limit);
}

export function workspaceLayout(prefs, tabs) {
  const ids = new Set(tabs.map(([id]) => id));
  const clean = (values) => [...new Set(Array.isArray(values) ? values.filter((value) => ids.has(value) && value !== "desktop") : [])];
  return { order:clean(prefs?.order), pinned:clean(prefs?.pinned), hidden:clean(prefs?.hidden), open:clean(prefs?.open) };
}
