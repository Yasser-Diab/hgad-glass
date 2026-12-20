import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const appSource = readFileSync(new URL("../src/main.jsx", import.meta.url), "utf8");
const styleSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const themeV013Source = readFileSync(new URL("../src/styles/theme-v013.css", import.meta.url), "utf8");
const workspaceStyles = readFileSync(new URL("../src/styles/workspaces.css", import.meta.url), "utf8");
const ticketStyles = readFileSync(new URL("../src/styles/tickets.css", import.meta.url), "utf8");
const groupingSource = readFileSync(new URL("../src/glassGrouping.js", import.meta.url), "utf8");

function sourceBetween(start, end) {
  const startIndex = appSource.indexOf(start);
  const endIndex = appSource.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `missing source marker: ${start}`);
  assert.notEqual(endIndex, -1, `missing source marker: ${end}`);
  return appSource.slice(startIndex, endIndex);
}

test("report previews contain no edit-order controls while interactive screens retain them", () => {
  const previewModal = sourceBetween("function PreviewModal(", "function OrderReport(");
  const statusReport = sourceBetween("function OrderStatusReport(", "function SupplierStatementOrderBlock(");
  const supplierReports = sourceBetween("function SupplierStatementOrderBlock(", "function ReportHeader(");

  for (const reportSource of [previewModal, statusReport, supplierReports]) {
    assert.doesNotMatch(reportSource, /title="تعديل الطلب"/);
    assert.doesNotMatch(reportSource, /onEditOrder|onOpenOrder/);
    assert.doesNotMatch(reportSource, /<Pencil\b/);
  }

  assert.match(appSource, /className="status-actions"[\s\S]*title="تعديل الطلب"[\s\S]*openOrderEditor\(order\)/);
  assert.match(appSource, /<StatementTable statement=\{statement\} onOpen=\{onOpen\} canEditOrder=\{canEditOrder\}/);
});

test("supplier account statements use concise order summaries without glass-line detail", () => {
  const supplierReports = sourceBetween("function SupplierStatementOrderSummaryHeader(", "function ReportHeader(");
  const supplierExcel = sourceBetween("async function exportSupplierExcel(", "function sanitizeOrderStatusReportCosts(");

  assert.match(supplierReports, /supplierOrderRowTone\(\{ status: order\.status, totalCost: order\.cost \}\)/);
  assert.match(supplierReports, /رقم الطلب[\s\S]*التاريخ[\s\S]*رقم الإذن[\s\S]*العميل \/ المشروع[\s\S]*إجمالي الطلب[\s\S]*حالة الأوردر/);
  assert.match(supplierReports, /SupplierStatementGroupEntries/);
  assert.doesNotMatch(supplierReports, /supplier-statement-detail-row|order\.rows\.map|تكلفة البند/);

  assert.match(styleSource, /\.supplier-statement-order-block\s*\{[\s\S]*border-left:\s*4px solid/);
  assert.match(styleSource, /\.supplier-statement-order-block--delivered\s*\{[\s\S]*--supplier-statement-tone/);
  assert.match(styleSource, /\.supplier-statement-order-block--ordered\s*\{[\s\S]*--supplier-statement-tone/);
  assert.match(styleSource, /\.supplier-statement-order-block--zero-cost\s*\{[\s\S]*--supplier-statement-tone/);

  assert.match(supplierExcel, /"إجمالي الطلب",\s*"حالة الأوردر"/);
  assert.doesNotMatch(supplierExcel, /transaction\.rows|order\.rows|تكلفة البند|المساحة م2/);
});

test("print and PDF clones physically remove report edit controls", () => {
  const selectorSource = sourceBetween("const REPORT_EDIT_CONTROL_SELECTOR", "function reportPrintDocumentHtml(");
  assert.match(selectorSource, /statement-order-edit/);
  assert.match(selectorSource, /button\[title="تعديل الطلب"\]/);
  assert.match(appSource, /function reportPrintDocumentHtml[\s\S]*removeReportEditControls\(clone\)[\s\S]*clone\.innerHTML/);
  assert.match(appSource, /function preparePdfClone[\s\S]*removeReportEditControls\(clonedElement\)/);
});

test("Orders Status preview uses an isolated toolbar and width-safe report grid", () => {
  const previewModal = sourceBetween("function PreviewModal(", "function OrderReport(");
  const orderStatusFileBase = sourceBetween("function orderStatusReportFileBase(", "function readJsonSetting(");
  const orderStatusExcel = sourceBetween("async function exportOrderStatusExcel(", "async function exportStatementPdf(");
  const orderStatusPdf = sourceBetween("async function exportOrderStatusPdf(", "function exportPreviewExcel(");
  const glassTypeGroups = sourceBetween("function orderGlassTypeGroups(", "function receiptRecordedBy(");
  assert.match(previewModal, /report-preview-modal/);
  assert.match(previewModal, /report-preview-toolbar/);
  assert.match(previewModal, /report-preview-scroll/);
  assert.match(previewModal, /order-status-preview-page/);
  assert.match(previewModal, /orderStatusReportFileBase\(preview\.report\)/);
  assert.match(orderStatusFileBase, /supplierPart/);
  assert.match(orderStatusFileBase, /statusPart/);
  assert.match(orderStatusFileBase, /تقرير حالة الطلبات - \$\{supplierPart\} - \$\{statusPart\}/);
  assert.match(orderStatusExcel, /orderStatusReportFileBase\(safeReport\)/);
  assert.match(orderStatusPdf, /orderStatusReportFileBase\(safeReport\)/);
  assert.doesNotMatch(orderStatusExcel, /OrdersStatus\.xlsx/);
  assert.doesNotMatch(orderStatusPdf, /OrdersStatus\.pdf/);

  assert.match(styleSource, /\.report-preview-modal\s*\{[\s\S]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/);
  assert.match(styleSource, /\.report-preview-scroll\s*\{[\s\S]*overflow:\s*auto/);
  assert.match(styleSource, /\.order-status-report-table\.without-cost \.order-status-report-row\s*\{[\s\S]*minmax\(0,\s*2\.14fr\)/);
  assert.match(styleSource, /\.order-status-report-table\.with-cost \.order-status-report-row\s*\{[\s\S]*minmax\(0,\s*1\.94fr\)/);
  assert.match(styleSource, /\.order-status-report-row\.supplier-subtotal\s*\{[\s\S]*border-block/);
  assert.match(styleSource, /\.order-status-report-row > span,\s*\.order-status-report-row > \.report-glass-breakdown\s*\{[\s\S]*border-inline-start/);
  assert.match(styleSource, /\.order-status-report-row > span,\s*\.order-status-report-row > \.report-glass-breakdown\s*\{[\s\S]*overflow-wrap:\s*break-word/);
  assert.match(styleSource, /\.order-status-report-row \.keep-line\s*\{[\s\S]*word-break:\s*normal/);
  assert.match(appSource, /import \{ groupGlassReceiptEntries \} from "\.\/glassGrouping\.js"/);
  assert.match(glassTypeGroups, /return groupGlassReceiptEntries\(order, orderReceiptSummary\(order\)\.entries\)/);
  assert.match(groupingSource, /function layerMaterialKey\(layer = \{\}\)/);
  assert.match(groupingSource, /export function glassMaterialGroupKeyForRow\(row = \{\}\)/);
  assert.match(groupingSource, /const groupKey = glassMaterialGroupKeyForRow\(sourceRow\) \|\| glassDescriptionGroupKey\(description\) \|\| description/);
});

test("order report splits only unequal double or triplex layer measurements into child layer rows", () => {
  const orderReport = sourceBetween("function OrderReport(", "function DrawingReportPage(");
  const drawingReport = sourceBetween("function DrawingReportPage(", "function PanelOverallLayoutPreview(");
  const layerSplitHelpers = sourceBetween("function rowHasLayerSizeDifference(", "function orderTotals(");

  assert.match(layerSplitHelpers, /function shouldSplitLayersInOrderReport\(row = \{\}\)/);
  assert.match(layerSplitHelpers, /\["double", "triplex"\]\.includes\(mode\) && rowHasLayerSizeDifference\(row\)/);
  assert.match(layerSplitHelpers, /row\.layers\.some\(\(layer, index\) => index > 0/);
  assert.match(layerSplitHelpers, /function orderReportLineItems\(row = \{\}, index = 0\)/);
  assert.match(layerSplitHelpers, /layerAreaM2\(layer, pieceCount\)/);
  assert.match(layerSplitHelpers, /orderReportLayerDescription\(layer, layerIndex\)/);
  assert.match(orderReport, /function OrderReportLineGroup\(\{ row, index \}\)/);
  assert.match(orderReport, /<span>NO\.<\/span><span className="code-header">الكود<\/span><span className="description-header">البيان<\/span>/);
  assert.match(orderReport, /className="report-row order-report-row split-layer-report-group"/);
  assert.match(orderReport, /"--split-layer-count": lines\.length/);
  assert.match(orderReport, /split-root-cell split-root-number/);
  assert.match(orderReport, /code-cell split-root-cell split-root-code/);
  assert.match(orderReport, /split-root-cell split-root-description/);
  assert.match(orderReport, /split-layer-list-item/);
  assert.match(orderReport, /split-layer-phrase/);
  assert.match(drawingReport, /<OrderReportLineGroup row=\{row\} index=\{index\} \/>/);
  assert.match(styleSource, /\.order-report-table \.order-report-row\s*\{[\s\S]*minmax\(54px,\s*\.54fr\)[\s\S]*minmax\(0,\s*4\.2fr\)/);
  assert.match(styleSource, /\.split-layer-report-group\s*\{[\s\S]*grid-template-rows:\s*repeat\(var\(--split-layer-count/);
  assert.match(styleSource, /--split-layer-separator:\s*color-mix\(in srgb,\s*var\(--report-border\) 36%,\s*transparent\)/);
  assert.match(styleSource, /\.split-root-cell\s*\{[\s\S]*grid-row:\s*1 \/ calc\(var\(--split-layer-count/);
  assert.match(styleSource, /\.split-root-cell\s*\{[\s\S]*border-bottom:\s*1px solid var\(--report-border\)/);
  assert.match(styleSource, /\.split-root-code\s*\{\s*grid-column:\s*2;\s*\}/);
  assert.match(styleSource, /\.split-root-description\s*\{[\s\S]*grid-column:\s*3/);
  assert.match(styleSource, /\.split-root-description\s*\{[\s\S]*display:\s*flex/);
  assert.match(styleSource, /\.split-root-description\s*\{[\s\S]*word-break:\s*normal/);
  assert.match(styleSource, /\.split-root-summary\s*\{[\s\S]*border-bottom:\s*0/);
  assert.match(styleSource, /\.split-layer-list\s*\{[\s\S]*grid-template-rows:\s*repeat\(var\(--split-layer-count,\s*2\),\s*minmax\(36px,\s*1fr\)\)/);
  assert.match(styleSource, /\.split-layer-list\s*\{[\s\S]*line-height:\s*1\.25/);
  assert.match(styleSource, /\.split-layer-phrase\s*\{[\s\S]*width:\s*100%/);
  assert.match(styleSource, /\.split-layer-list-item:not\(:last-child\),\s*\.split-layer-value:not\(\.last\)/);
  assert.match(styleSource, /\.split-layer-value\.last\s*\{[\s\S]*border-bottom-width:\s*1px/);
  assert.match(styleSource, /\.report-row\.split-layer-report-group > \.split-layer-value:not\(\.last\)\s*\{[\s\S]*border-bottom:\s*1px solid var\(--split-layer-separator\)/);
  assert.match(styleSource, /\.report-row\.split-layer-report-group > \.split-layer-value\.last,\s*\.report-row\.split-layer-report-group > \.split-root-cell\s*\{[\s\S]*border-bottom:\s*1px solid var\(--report-border\)/);
  assert.match(styleSource, /\.report-row > span\s*\{[\s\S]*border-left:\s*1px solid var\(--report-border\)/);
});

test("entry uses native disclosures while the table and primary commands stay outside them", () => {
  const entry = sourceBetween("function EntryView(", "function RowDeleteModal(");
  const disclosure = sourceBetween("function WorkspaceDisclosure(", "function FillDownCell(");
  assert.match(disclosure, /<details[^>]+>\s*<summary>/);
  assert.doesNotMatch(disclosure, /<details[^>]*\sopen=/);
  assert.match(entry, /className="entry-commandbar"[\s\S]*?onClick=\{addRow\}[\s\S]*?onClick=\{handleSave\}[\s\S]*?<\/header>\s*<div className="entry-disclosures"/);
  assert.match(entry, /className="entry-order-details"[\s\S]*?<SupplierCostOverrideControl[\s\S]*?<\/WorkspaceDisclosure>/);
  assert.match(entry, /className="entry-table-options"[\s\S]*?onClick=\{handleExportPdf\}[\s\S]*?<\/WorkspaceDisclosure>[\s\S]*?className="table-scroll"/);
  assert.match(entry, /details\.open = true;\s*const field = details\.querySelector/);
});

test("double-glass layer rows have visible section separators", () => {
  assert.match(styleSource, /\.layers-cell > \.layer-line \+ \.material-line > \*/);
  assert.match(styleSource, /\.layers-cell > \.material-line \+ \.layer-line > \*/);
  assert.match(styleSource, /border-top:\s*2px solid color-mix\(in srgb,\s*var\(--gold\) 58%,\s*var\(--table-line\)\)/);
  assert.match(styleSource, /\.layers-cell > \.material-line > \*\s*\{[\s\S]*var\(--table-cell-alt-bg\)/);
});

test("status-only mobile layout keeps cards and filters viewport-safe", () => {
  assert.match(styleSource, /\.status-only-content\s*\{[\s\S]*-webkit-overflow-scrolling:\s*touch/);
  assert.match(styleSource, /@media \(max-width: 680px\)\s*\{[\s\S]*\.status-app-shell\s*\{[\s\S]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/);
  assert.match(styleSource, /@media \(max-width: 680px\)\s*\{[\s\S]*\.status-filter-row\s*\{[\s\S]*grid-template-columns:\s*1fr/);
  assert.match(styleSource, /@media \(max-width: 680px\)\s*\{[\s\S]*\.status-card-actions\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
});

test("medium desktop order status table fits the workspace before adding optional costs", () => {
  assert.match(themeV013Source, /@media \(min-width: 681px\) and \(max-width: 1750px\)\s*\{[\s\S]*?\.status-table\.without-cost\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*0/);
  assert.match(themeV013Source, /\.status-table\.without-cost \.status-row\s*\{[\s\S]*?88px 92px 106px/);
  assert.match(themeV013Source, /\.status-table\.without-cost \.status-row select,[\s\S]*?width:\s*100%/);
});

test("dense order-status controls use concise workflow labels without changing report labels", () => {
  const orderStatusView = sourceBetween("function OrdersStatusView(", "function WorkflowStatusConfirmationDialog(");
  assert.match(appSource, /compactLabel: "تم الطلب"/);
  assert.match(appSource, /compactLabel: "قيد التصنيع"/);
  assert.match(appSource, /function compactStatusLabel\(value\)/);
  assert.match(orderStatusView, /aria-label=\{`حالة \$\{displayOrderNo\(order\.orderNo\)\}`\}/);
  assert.match(orderStatusView, /compactStatusLabel\(item\.value\)/);
  assert.match(appSource, /function statusLabel\(value\)\s*\{[\s\S]*?return orderStatusDef\(value\)\.label/);
});

test("mobile entry leaves room for measurements and preserves touch scrolling", () => {
  const entry = sourceBetween("function EntryView(", "function RowDeleteModal(");
  assert.match(workspaceStyles, /@media \(max-width: 700px\)\s*\{[\s\S]*--entry-description-limit:[\s\S]*--entry-mode-limit:/);
  assert.match(workspaceStyles, /\.entry-worksheet > \.table-scroll\s*\{[^}]*min-block-size:[^}]*touch-action: manipulation/);
  assert.match(entry, /event\.pointerType === "touch"[\s\S]*?setSelectionToCell\(nextCell\);\s*return;[\s\S]*?beginRangeDrag\(rowIndex, column, event\)/);
});

test("status search and reports stay visible with status filters folded in both builds", () => {
  for (const view of [
    sourceBetween("function OrdersStatusView(", "function WorkflowStatusConfirmationDialog("),
    sourceBetween("function StatusVariantApp(", "function SupplierFilterPopup(")
  ]) {
    assert.match(view, /className="status-workspace-commandbar"[\s\S]*?<SearchBox[\s\S]*?<WorkspaceDisclosure[^>]*status-workspace-filters/);
  }
});

test("appearance logo changes support admin global persistence and user local overrides", () => {
  const settingsView = sourceBetween("function SettingsView(", "function Field(");
  assert.match(appSource, /const APPEARANCE_GLOBAL_SETTING_KEY = "appearance"/);
  assert.match(appSource, /function loadGlobalAppearanceSettings\(/);
  assert.match(appSource, /function persistGlobalAppearancePatch\(/);
  assert.match(appSource, /function mergeAppearanceSettings\(globalSettings = \{\}, localSettings = \{\}\)/);
  assert.match(settingsView, /globalLogo/);
  assert.match(settingsView, /persistGlobalAppearancePatch\(\{ reportLogoDataUrl/);
});

test("manufacturing ticket screen uses Arabic operator-facing labels and readable ticket text", () => {
  const manufacturingView = sourceBetween("function ManufacturingView(", "function TicketSheet(");
  const ticketHelpers = sourceBetween("function ticketDescriptionForSettings(", "function TicketCard(");
  const ticketDescriptionStyle = ticketStyles.match(/\.ticket-description\s*\{[^}]+\}/)[0];

  assert.match(manufacturingView, /تذاكر التصنيع/);
  assert.match(manufacturingView, /حفظ PDF/);
  assert.match(manufacturingView, /طباعة/);
  assert.match(manufacturingView, /بحث برقم الطلب أو العميل أو المورد أو الكود/);
  assert.match(manufacturingView, /الطابعة الافتراضية/);
  assert.match(manufacturingView, /عرض التذكرة \(مم\)/);
  assert.match(manufacturingView, /ارتفاع التذكرة \(مم\)/);
  assert.match(manufacturingView, /وحدة مقاس الزجاج[\s\S]*ملليمتر[\s\S]*سنتيمتر/);
  assert.doesNotMatch(manufacturingView, /Manufacturing Tickets|Save as PDF|>Print<|Ticket width|Ticket height|Default printer|Search order|No matching saved orders/);

  assert.match(appSource, /const TICKET_FIELD_DEFS = \[[\s\S]*بيان الزجاج[\s\S]*الشركة المصنعة[\s\S]*ترقيم البند/);
  assert.match(appSource, /className="ticket-order-no"/);
  assert.match(ticketHelpers, /\["العميل"/);
  assert.match(ticketHelpers, /\["المورد"/);
  assert.match(ticketHelpers, /\["المشروع"/);
  assert.match(ticketHelpers, /\["التاريخ"/);
  assert.match(ticketHelpers, /\["العدد"/);
  assert.doesNotMatch(ticketHelpers, /\["Order"|\["Customer"|\["Supplier"|\["Project"|\["Date"|\["Qty"/);
  assert.match(ticketDescriptionStyle, /white-space:\s*normal/);
  assert.doesNotMatch(ticketDescriptionStyle, /line-clamp|text-overflow/);
});

test("manufacturing ticket order picker keeps a readable scrollable aside", () => {
  assert.match(styleSource, /\.workspace > \.panel\.manufacturing-panel > \.panel-head\s*\{[\s\S]*position:\s*static/);
  assert.match(styleSource, /\.manufacturing-layout\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\) minmax\(320px,\s*380px\)/);
  assert.match(styleSource, /\.manufacturing-layout\s*\{[\s\S]*grid-template-areas:\s*"main sidebar"/);
  assert.match(styleSource, /\.manufacturing-layout\s*\{[\s\S]*align-items:\s*stretch/);
  assert.match(styleSource, /\.manufacturing-layout\s*\{[\s\S]*height:\s*clamp\(520px,\s*calc\(100dvh - 220px\),\s*760px\)/);
  assert.match(styleSource, /\.manufacturing-sidebar\s*\{[\s\S]*grid-area:\s*sidebar[\s\S]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/);
  assert.match(styleSource, /\.manufacturing-main\s*\{[\s\S]*grid-area:\s*main[\s\S]*overflow:\s*auto/);
  assert.match(styleSource, /\.order-pick-list\s*\{[\s\S]*align-content:\s*start[\s\S]*min-height:\s*0[\s\S]*max-height:\s*none[\s\S]*overflow:\s*auto/);
  assert.match(styleSource, /\.order-pick-item\s*\{[^}]*min-height:\s*70px/);
  assert.match(styleSource, /\.order-pick-list \.order-pick-select\s*\{[^}]*min-height:\s*70px/);
  assert.match(styleSource, /@media \(max-width: 1050px\)\s*\{[\s\S]*grid-template-areas:\s*"sidebar"\s*"main"/);
  assert.match(styleSource, /@media \(max-width: 1050px\)\s*\{[\s\S]*\.order-pick-list\s*\{[^}]*max-height:\s*min\(32dvh, 218px\)/);
});
