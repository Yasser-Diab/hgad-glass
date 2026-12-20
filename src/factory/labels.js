import { ticketRegistryKey } from "../manufacturingTickets.js";
import { glassRpc } from "../logistics/model.js";

export async function factoryLabelDocument(client,jobId,settings = {}) {
  const [data,{ticketPrintHtml,panelCode}] = await Promise.all([
    glassRpc(client,"glass_factory_print_labels",{in_job:jobId}),
    import("../main.jsx")
  ]);
  if (!data.labels.length) throw new Error("GLASS_ISSUE_CURRENT_LABELS_FIRST");
  const codes = new Map();
  const pieces = new Map();
  const tickets = data.labels.map((label,index)=>{
    const rowIndex = (label.line || index+1)-1;
    const line = data.lines?.[rowIndex] || {};
    const rowPieceIndex = label.piece ? Number(label.piece)-1 : pieces.get(rowIndex) || 0;
    pieces.set(rowIndex,rowPieceIndex+1);
    const panel=line.panels?.find(p=>p.id===label.panel);
    const ticket = {
      id:label.code, panel, row:{id:label.code,layers:line.layers,glassMode:line.mode},
      rowIndex,rowPieceIndex,rowQuantity:line.panels?.length || line.quantity || 1,orderPieceIndex:index,totalPieces:data.labels.length,
      code:panel ? panelCode({code:label.glassCode},panel,rowPieceIndex) : label.glassCode || `R${rowIndex+1}-${rowPieceIndex+1}`, description:label.detail,
      widthMm:label.width_mm,heightMm:label.height_mm,
      qrPayload:{orderNo:data.orderNo,customer:data.customer,beneficiary:data.beneficiary,
        project:data.project,documentIssueDate:data.date,supplier:data.supplier}
    };
    codes.set(ticketRegistryKey(ticket),label.code);
    return ticket;
  });
  return ticketPrintHtml(tickets,{...settings,issued:true},codes);
}
