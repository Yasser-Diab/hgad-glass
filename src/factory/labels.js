import { fitTicketCard, ticketInkLogo, ticketDimensions, ticketLayoutStyle, ticketPaperSize } from "../manufacturingTickets.js";
import { glassRpc } from "../logistics/model.js";
import companyLogo from "../../icons/hgad-company-logo.png?inline";

const escape = (value) => String(value ?? "").replace(/[&<>"']/g,(char) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);

export async function factoryLabelDocument(client,jobId,settings = {}) {
  const [data,QR,barcode,style] = await Promise.all([glassRpc(client,"glass_factory_print_labels",{in_job:jobId}),import("qrcode"),import("jsbarcode"),import("../styles/tickets.css?inline")]);
  if (!data.labels.length) throw new Error("GLASS_ISSUE_CURRENT_LABELS_FIRST");
  const {widthMm,heightMm} = ticketPaperSize(settings);
  const compact = widthMm < 54 || heightMm < 34;
  const inkLogo = await ticketInkLogo(companyLogo);
  const properties = Object.entries(ticketLayoutStyle({...settings,issued:true})).map(([key,value]) => `${key}:${value}`).join(";");
  const canvas = document.createElement("canvas");
  const rows = [];
  for (const [index,label] of data.labels.entries()) {
    const qr = await (QR.default || QR).toDataURL(label.code,{margin:4,width:220});
    barcode.default(canvas,label.code,{format:"CODE128",width:4,marginLeft:40,marginRight:40,marginTop:0,marginBottom:0,height:96,displayValue:false});
    const size = ticketDimensions(label.width_mm,label.height_mm,settings.measurementUnit);
    rows.push(`<article class="ticket-card ticket-${compact ? "compact" : "full"}"><div class="ticket-top"><img class="ticket-company" src="${inkLogo}" alt="HGAD"><div class="ticket-identity"><strong class="ticket-code">${escape(label.glassCode || label.code)}</strong><bdi class="ticket-order-no">${escape(data.orderNo)}</bdi></div></div><div class="ticket-content has-qr"><div class="ticket-body"><strong class="ticket-measurement" dir="rtl"><bdi dir="ltr">${size.width} × ${size.height}</bdi> <bdi dir="rtl" class="measurement-unit">${size.unit}</bdi></strong><p class="ticket-description">${escape(label.detail)}</p></div><div class="ticket-qr"><img src="${qr}" alt="QR"></div></div><div class="ticket-footer has-barcode"><div class="ticket-counters"><bdi>${index+1}/${data.labels.length}</bdi></div><div class="ticket-barcode" dir="ltr"><img src="${canvas.toDataURL()}" alt="Code 128"><bdi>${escape(label.code)}</bdi></div></div></article>`);
  }
  const markup = (body) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>${escape(data.orderNo)}</title><style>@page{size:${widthMm}mm ${heightMm}mm;margin:0}body{margin:0}${style.default}</style><body class="ticket-print"><main class="ticket-sheet" style="${properties}">${body}</main></body></html>`;
  const html = markup(rows.join(""));
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset-inline-start:-10000px;width:600px;height:600px;border:0";
  frame.setAttribute("aria-hidden","true");
  try {
    await new Promise((resolve) => { frame.onload = resolve; frame.srcdoc = html; document.body.append(frame); });
    await frame.contentDocument.fonts?.ready;
    const cards = [...frame.contentDocument.querySelectorAll(".ticket-card")];
    if (cards.some((card) => !fitTicketCard(card))) throw new Error("GLASS_LABEL_OVERFLOW");
    return markup(cards.map((card) => card.outerHTML).join(""));
  } finally { frame.remove(); }
}
