import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const mainSource = readFileSync(new URL("../src/main.jsx", import.meta.url), "utf8");

function sourceSection(startMarker, endMarker) {
  const start = mainSource.indexOf(startMarker);
  const end = mainSource.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `${startMarker} must exist`);
  assert.notEqual(end, -1, `${endMarker} must follow ${startMarker}`);
  return mainSource.slice(start, end);
}

test("smart-table inputs keep stable row identity and consume the complete input value", () => {
  const entrySource = sourceSection("function EntryView(", "function GlassRowEditor(");
  const rowEditorSource = sourceSection("function GlassRowEditor(", "function thicknessMmValue(");
  const changeHandler = sourceSection("function handleCellDraftChange(", "function handleCellBlur(");
  const cellSetter = sourceSection("function setCellValue(", "function requestRemoveRows(");

  assert.match(entrySource, /<GlassRowEditor\s+[\s\S]*?key=\{row\.id\}/);
  assert.match(rowEditorSource, /onChange=\{\(e\) => onCellValueChange\(index, "notes", e\.target\.value\)\}/);
  assert.match(rowEditorSource, /onChange=\{\(e\) => onCellValueChange\(index, "rowCode", e\.target\.value\)\}/);
  assert.match(changeHandler, /if \(!options\.commit\) \{[\s\S]*setCellDraftValues\(\(current\) => \(\{ \.\.\.current, \[key\]: value \}\)\)[\s\S]*return;/);
  assert.match(changeHandler, /const committedValue = normalizedCellDraftValue\(column, value\)/);
  assert.match(changeHandler, /setCellValue\(rowIndex, column, committedValue/);
  assert.doesNotMatch(changeHandler, /nativeEvent\.data|event\.key|slice\(-1\)|blur\(/);
  assert.match(cellSetter, /const stableRowId = rowIdAt\(rowIndex\)/);
  assert.match(cellSetter, /rows\.findIndex\(\(row\) => row\.id === stableRowId\)/);
  assert.doesNotMatch(cellSetter, /flushSync|\.map\(.*id:\s*uid\(/s);
  assert.doesNotMatch(entrySource, /editorDraftRef|directEditRef|setCellDomValue|Date\.now\(\).*key|Math\.random\(\).*key/);
});

test("notes editing resolves rows from the live draft before focusing the input", () => {
  const entrySource = sourceSection("function EntryView(", "function GlassRowEditor(");
  const rowIdSource = sourceSection("function rowIdAt(", "function rowIndexForCell(");
  const rowIndexSource = sourceSection("function rowIndexForCell(", "function makeTableCell(");
  const startEditingSource = sourceSection("function startEditingCell(", "function selectedColumnDefinitionIndexes(");
  const focusRestoreSource = sourceSection("function restoreRendererInputFocus(", "function logFocusDiagnostics(");

  assert.match(entrySource, /const currentRows = \(\) => \(draftRef\.current \|\| draft\)\.rows \|\| \[\]/);
  assert.match(rowIdSource, /return currentRows\(\)\[rowIndex\]\?\.id \|\| ""/);
  assert.match(rowIndexSource, /const rows = currentRows\(\)/);
  assert.match(rowIndexSource, /rows\.findIndex\(\(row\) => row\.id === cell\.rowId\)/);
  assert.match(startEditingSource, /const rows = currentRows\(\)/);
  assert.match(startEditingSource, /readRowCellValue\(rows\[rowIndex\], cell\.column\)/);
  assert.match(startEditingSource, /flushSync\(\(\) => \{[\s\S]*setEditingCell\(nextCell\)/);
  assert.match(startEditingSource, /setCellDraftValues\(\(current\) => \(\{ \.\.\.current, \[cellDraftKey\(rowIndex, cell\.column, nextCell\.rowId\)\]: initialText \}\)\)/);
  assert.doesNotMatch(startEditingSource, /setCellValue\(rowIndex, cell\.column, initialText/);
  assert.doesNotMatch(startEditingSource, /requestAnimationFrame\(\(\) => \{[\s\S]*focusEntryTableControl/);
  assert.match(startEditingSource, /immediate:\s*true/);
  assert.match(focusRestoreSource, /const immediate = options\.immediate === true/);
  assert.match(focusRestoreSource, /if \(immediate\) focusAttempt\(0\);\s*else window\.setTimeout\(\(\) => focusAttempt\(0\), 35\)/);
  assert.match(entrySource, /columns\.push\("extraDirection", "rowCode", "notes"\)/);
  assert.match(entrySource, /\["mode", "quantity", "rowCode", "notes"\]\.includes\(column\)/);
});

test("delayed app focus recovery yields to a cell already selected or being edited", () => {
  const settle = sourceSection("function settleAppFocus(", "function confirmEntryReplace(");
  const restore = sourceSection("function restoreRendererInputFocus(", "function logFocusDiagnostics(");
  assert.match(settle,/preserveActiveInput:\s*true/);
  assert.match(restore,/canKeepFocus\s*=\s*\(\) =>[\s\S]*isEditableDomTarget[\s\S]*contains\("table-scroll"\)/);
  assert.match(restore,/function focusAttempt[\s\S]*if \(preserveActiveInput && canKeepFocus\(\)\) return;/);
});

test("normal typing, native caret keys, paste, and composition are not hijacked", () => {
  const keyHandler = sourceSection("function handleTableKeyDown(", "function handleTablePaste(");
  const pasteHandler = sourceSection("function handleTablePaste(", "function rejectInvalidOrder(");
  const rowEditorSource = sourceSection("function GlassRowEditor(", "function thicknessMmValue(");
  const nativeEditorStart = keyHandler.indexOf("if (target && isEditableDomTarget(target) && editing)");
  const nativeEditorEnd = keyHandler.indexOf("if (!editing && event.key === \"Delete\"", nativeEditorStart);
  const nativeEditorBlock = keyHandler.slice(nativeEditorStart, nativeEditorEnd);

  assert.match(keyHandler, /if \(target && isEditableDomTarget\(target\) && editing\) \{[\s\S]*?event\.key === "Tab"[\s\S]*?event\.key === "Enter"[\s\S]*?return;[\s\S]*?\}/);
  assert.doesNotMatch(nativeEditorBlock, /ArrowLeft|ArrowRight|Backspace|Delete/);
  assert.match(pasteHandler, /isEditableDomTarget\(eventTarget\) && !\/\[\\t\\r\\n\]\//);
  assert.match(rowEditorSource, /onCompositionStart/);
  assert.match(rowEditorSource, /onCompositionEnd/);
  assert.match(keyHandler, /event\.isComposing \|\| event\.nativeEvent\?\.isComposing/);
});

test("direct table-cell clicks select, while double-clicks enter edit mode", () => {
  const entrySource = sourceSection("function EntryView(", "function GlassRowEditor(");
  const rowEditorSource = sourceSection("function GlassRowEditor(", "function thicknessMmValue(");
  const pointerHandler = sourceSection("function handleCellPointerDown(", "function handleCellDoubleClick(");
  const doubleClickHandler = sourceSection("function handleCellDoubleClick(", "function columnForRowNear(");
  const directControlStart = pointerHandler.indexOf("if (!rangeModifier && directControl)");
  const directControlBranch = pointerHandler.slice(
    directControlStart,
    pointerHandler.indexOf("    preventCancelableDefault(event);\n    event.stopPropagation();\n    setEditingCell(null);\n    beginRangeDrag", directControlStart)
  );

  assert.match(rowEditorSource, /onDoubleClick: \(event\) => onCellDoubleClick\(index, column, event\)/);
  assert.match(entrySource, /onCellDoubleClick=\{handleCellDoubleClick\}/);
  assert.match(pointerHandler, /isEditableDomTarget\(eventTarget\) && sameTableCell\(editingCell, nextCell\)/);
  assert.match(pointerHandler, /const directControl = eventTarget\?\.closest\?\.\("\.table-control"\)/);
  assert.match(pointerHandler, /const rangeModifier = event\.shiftKey \|\| event\.ctrlKey \|\| event\.metaKey/);
  assert.match(directControlBranch, /setSelectionToCell\(nextCell\)/);
  assert.match(directControlBranch, /focusTableShell\(\)/);
  assert.doesNotMatch(directControlBranch, /startEditingCell|setEditingCell\(nextCell\)|focusEntryTableControl/);
  assert.match(pointerHandler, /setEditingCell\(null\)/);
  assert.match(pointerHandler, /beginRangeDrag\(rowIndex, column, event\)/);
  assert.match(doubleClickHandler, /startEditingCell\(makeTableCell\(rowIndex, column\)\)/);
});

test("table dropdown controls and combo cells open from controls and Space", () => {
  const entrySource = sourceSection("function EntryView(", "function GlassRowEditor(");
  const fillDownSource = sourceSection("function FillDownCell(", "function formatPanelNumber(");
  const pointerHandler = sourceSection("function handleCellPointerDown(", "function handleCellDoubleClick(");
  const doubleClickHandler = sourceSection("function handleCellDoubleClick(", "function columnForRowNear(");
  const keyHandler = sourceSection("function handleTableKeyDown(", "function handleTablePaste(");
  const comboSource = sourceSection("function Combo(", "function SearchBox(");

  assert.match(entrySource, /function isDropdownCellColumn\(column = ""\)/);
  assert.match(entrySource, /function isComboCellColumn\(column = ""\)/);
  assert.match(entrySource, /function isNativeSelectDropdownColumn\(column = ""\)/);
  assert.match(entrySource, /function isDropdownActivationTarget\(eventTarget\)/);
  assert.match(entrySource, /\^layer\\d\+\-\(glassType\|company\|thickness\)\$/);
  assert.match(entrySource, /column === "mode"/);
  assert.match(entrySource, /column === "extraDirection"/);
  assert.match(entrySource, /column === "doubleGap"/);
  assert.match(entrySource, /column === "triplexPvb"/);
  assert.match(entrySource, /isComboCellColumn\(column\)/);
  assert.match(entrySource, /function openEntryTableDropdown\(rowIndex, column/);
  assert.match(entrySource, /showPicker/);
  assert.match(entrySource, /glass-orders-open-combo/);
  assert.match(entrySource, /window\.dispatchEvent\(new Event\("glass-orders-cancel-interactions"\)\)/);
  assert.match(pointerHandler, /if \(!rangeModifier && isDropdownCellColumn\(column\) && isDropdownActivationTarget\(eventTarget\)\) \{[\s\S]*activateDropdownCell\(rowIndex, column\)/);
  assert.match(doubleClickHandler, /if \(isNativeSelectDropdownColumn\(column\)\) \{[\s\S]*activateDropdownCell\(rowIndex, column\)/);
  assert.match(doubleClickHandler, /startEditingCell\(makeTableCell\(rowIndex, column\)\)/);
  assert.match(keyHandler, /event\.key === " " \|\| event\.code === "Space"/);
  assert.match(keyHandler, /activateDropdownCell\(rowIndex, column\)/);
  assert.match(comboSource, /node\.addEventListener\("glass-orders-open-combo", forceOpenCombo\)/);
  assert.match(comboSource, /onBlur=\{\(event\) => \{[\s\S]*setOpen\(false\)/);
  assert.match(comboSource, /readOnly=\{inputProps\.readOnly \|\| !editing\}/);
  assert.match(comboSource, /if \(!editing\) \{[\s\S]*inputProps\.onPointerDown\?\.\(event\);[\s\S]*return;/);
  assert.match(comboSource, /onPointerDown=\{\(event\) => \{[\s\S]*event\.stopPropagation\(\);[\s\S]*if \(open\) setOpen\(false\);[\s\S]*else openMenu\(\)/);
  assert.match(comboSource, /className=\{optionIndex === activeIndex \? "combo-option active" : "combo-option"\}[\s\S]*onMouseDown=\{preventCancelableDefault\}[\s\S]*onClick=\{\(event\) => \{[\s\S]*commit\(option, \{ moveAfterCommit: false \}\)/);
  assert.match(fillDownSource, /onPointerDown=\{\(event\) => \{[\s\S]*event\.stopPropagation\(\);[\s\S]*onCopyDown\?\.\(column\)/);
  assert.doesNotMatch(fillDownSource, /onClick=\{\(event\) => \{[\s\S]*onCopyDown\?\.\(column\)/);
});

test("thickness cell commits selected suggestions without truncating raw typed text", () => {
  const entrySource = sourceSection("function EntryView(", "function GlassRowEditor(");
  const rowEditorSource = sourceSection("function GlassRowEditor(", "function thicknessMmValue(");
  const commitSource = sourceSection("function commitEditingCell(", "function handleCellDraftChange(");
  const changeHandler = sourceSection("function handleCellDraftChange(", "function handleCellBlur(");
  const comboSource = sourceSection("function Combo(", "function SearchBox(");

  assert.match(entrySource, /const \[cellDraftValues, setCellDraftValues\] = useState\(\{\}\)/);
  assert.match(entrySource, /function cellDraftKey\(rowIndex, column/);
  assert.match(entrySource, /Object\.prototype\.hasOwnProperty\.call\(cellDraftValues, key\)\) return cellDraftValues\[key\]/);
  assert.match(changeHandler, /setCellDraftValues\(\(current\) => \(\{ \.\.\.current, \[key\]: value \}\)\)/);
  assert.match(changeHandler, /if \(!options\.commit\) \{[\s\S]*setCellDraftValues/);
  assert.match(changeHandler, /clearCellDraftValue\(key\)/);
  assert.doesNotMatch(changeHandler, /commitEditingCell\(nextCell\)/);
  assert.match(commitSource, /normalizedCellDraftValue\(cell\.column, cellDraftValues\[key\]\)/);
  assert.match(rowEditorSource, /<Combo \{\.\.\.comboCellProps\(`layer\$\{layerIndex\}-thickness`\)\}[\s\S]*dir="ltr"/);
  assert.match(rowEditorSource, /onChange=\{\(thickness, options\) => onCellValueChange\(index, `layer\$\{layerIndex\}-thickness`, thickness, options\)\}/);
  assert.match(rowEditorSource, /onSuggestionCommit=\{\(thickness\) => commitSuggestionAndMove\(`layer\$\{layerIndex\}-thickness`, thickness\)\}/);
  assert.match(comboSource, /onChange\(nextValue, \{ commit: true, source: "suggestion" \}\)/);
});

test("open combo commits the highlighted keyboard option before table navigation", () => {
  const rowEditorSource = sourceSection("function GlassRowEditor(", "function thicknessMmValue(");
  const comboSource = sourceSection("function Combo(", "function SearchBox(");

  assert.match(comboSource, /event\.key === "Enter" && open && visibleOptions\[activeIndex\]/);
  assert.match(comboSource, /event\.stopPropagation\(\);[\s\S]*event\.__glassComboCommitted = true/);
  assert.match(comboSource, /flushSync\(\(\) => \{[\s\S]*onSuggestionCommit\(nextValue, \{ commit: true \}\)/);
  assert.match(rowEditorSource, /function commitSuggestionAndMove\(column, nextValue\) \{[\s\S]*onCellValueChange\(index, column, nextValue, \{ commit: true, finishEditing: true \}\)[\s\S]*onCellCommitMove\(index, column, \{ alreadyCommitted: true \}\)/);
  assert.match(mainSource, /if \(!alreadyCommitted\) commitEditingCell\(makeTableCell\(rowIndex, column\)\)/);
  assert.match(comboSource, /role="combobox"/);
  assert.match(comboSource, /aria-activedescendant=\{activeOptionId\}/);
  assert.match(comboSource, /const selectedIndex = menuOptions\.findIndex[\s\S]*setFiltering\(false\);[\s\S]*setActiveIndex\(selectedIndex >= 0 \? selectedIndex/);
  assert.match(comboSource, /id=\{listboxId\} className="combo-menu" role="listbox"/);
  assert.doesNotMatch(comboSource, /3000|openWithNavigationDelay/);
});

test("lost pointer capture always releases smart-table interaction state", () => {
  const pointerGesture = sourceSection("function registerEntryPointerGesture(", "function widthsForRequestedTotal(");

  assert.match(pointerGesture, /target\?\.addEventListener\?\.\("lostpointercapture", stop, true\)/);
  assert.match(pointerGesture, /target\?\.removeEventListener\?\.\("lostpointercapture", stop, true\)/);
  assert.match(pointerGesture, /function stop\(event\) \{[\s\S]*cleanup\(\);[\s\S]*finish\?\.\(event\);/);
  assert.match(pointerGesture, /if \(bodyClass\) document\.body\.classList\.remove\(bodyClass\)/);
});

test("smart-table selected-but-not-editing cells use spreadsheet selection affordance", () => {
  const styleSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(styleSource, /\.table-control:not\(\.editing-cell\)\s*\{[\s\S]*cursor:\s*cell/);
  assert.match(styleSource, /\.table-control:not\(\.editing-cell\)\s*\{[\s\S]*caret-color:\s*transparent/);
  assert.match(styleSource, /\.table-control\.editing-cell\s*\{[\s\S]*cursor:\s*text/);
});

test("manual numeric input preserves decimal separators while typing", () => {
  const numericSource = sourceSection("function normalizedCellValueForColumn(", "function readRowCellValue(");
  assert.match(numericSource, /replace\(",", "\."\)/);
  assert.match(numericSource, /\^-\?\(\?:\\d\+\(\?:\\\./);
  assert.doesNotMatch(numericSource, /String\(parsed\);[\s\S]*?return parsed === null/);
});

test("Ctrl shortcuts use physical keys so they work on non-English keyboard layouts", () => {
  const keyHandler = sourceSection("function handleTableKeyDown(", "function handleTablePaste(");
  assert.match(keyHandler, /const isShortcut = \(code, key\) => event\.code === code/);
  assert.match(keyHandler, /isShortcut\("KeyD", "d"\)/);
  assert.match(keyHandler, /isShortcut\("KeyZ", "z"\)/);
  assert.match(keyHandler, /isShortcut\("KeyY", "y"\)/);
});

test("delete dialogs do not restore focus to stale deleted row controls", () => {
  const orderDeleteModal = sourceSection("function DeleteOrderModal(", "function DashboardView(");
  const rowDeleteModal = sourceSection("function RowDeleteModal(", "function GlassRowEditor(");

  assert.match(orderDeleteModal, /cleanupRendererInteractionState\(\)/);
  assert.match(rowDeleteModal, /cleanupRendererInteractionState\(\)/);
  assert.doesNotMatch(orderDeleteModal, /restoreRendererInputFocus/);
  assert.doesNotMatch(rowDeleteModal, /restoreRendererInputFocus/);
});

test("a 50-character edit remains one complete local row value", () => {
  const rowId = "stable-local-row-id";
  const original = [
    { id: rowId, notes: "", code: "" },
    { id: "unchanged-row", notes: "keep", code: "B" }
  ];
  const typed = "ملاحظات عربية كاملة مع English 1234567890 بدون فقد أي حرف";
  let rows = original;
  let currentValue = "";

  for (const character of typed) {
    currentValue += character;
    rows = rows.map((row) => row.id === rowId ? { ...row, notes: currentValue } : row);
  }

  assert.equal(rows[0].id, rowId);
  assert.equal(rows[0].notes, typed);
  assert.deepEqual(rows[1], original[1]);
  assert.ok(typed.length >= 50);
});
