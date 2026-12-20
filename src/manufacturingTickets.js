export const DEFAULT_TICKET_WIDTH_MM = 100;
export const DEFAULT_TICKET_HEIGHT_MM = 50;
export const TICKET_PREVIEW_BATCH = 12;
export const TICKET_PRESETS = [{ widthMm: 100, heightMm: 50 }, { widthMm: 75, heightMm: 40 }, { widthMm: 60, heightMm: 35 }, { widthMm: 50, heightMm: 30 }];

function numeric(value) {
  return Number(String(value ?? "").trim().replace(",", "."));
}

function paperDimension(value, minimum, fallback) {
  const dimension = numeric(value);
  return Number.isFinite(dimension) && dimension >= minimum && dimension <= 500 ? dimension : fallback;
}

export function ticketMeasurementUnit(value) {
  return value === "cm" ? "cm" : "mm";
}

export function ticketPaperSize(settings = {}) {
  return {
    widthMm: paperDimension(settings.widthMm, 25, DEFAULT_TICKET_WIDTH_MM),
    heightMm: paperDimension(settings.heightMm, 12, DEFAULT_TICKET_HEIGHT_MM)
  };
}

export function ticketLayoutMetrics(settings = {}) {
  const { widthMm, heightMm } = ticketPaperSize(settings);
  const shortSide = Math.min(widthMm,heightMm);
  const scale = Math.min(2.4,widthMm / 100,heightMm / 50);
  const sized = (base,min,max) => Math.min(max,Math.max(min,base * scale));
  const qrMm = settings.issued ? sized(24,10,48) : sized(28,13,50);
  return { widthMm,heightMm,qrMm,logoMm:heightMm<=25?sized(8,3.2,5):sized(10,4,22),codeMm:sized(7.5,3,16),
    bodyMm:sized(4.45,2.5,10),measurementMm:sized(10,4.3,24),labelMm:sized(3.55,2.1,8),
    barcodeMm:sized(10,heightMm<=25?5.9:6.8,19),gapMm:sized(.69,.23,1.6),paddingMm:sized(1.25,.65,3),
    barcodeWidthMm:Math.min(widthMm - 4,Math.max(38,shortSide * 1.36)) };
}

// Thermal output is bilevel. Convert the ink once, including custom logos with
// a white background, so a PDF rasterizer need not interpret CSS filters.
let lastLogo;
export function ticketInkLogo(src) {
  if (lastLogo?.src === src) return lastLogo.result;
  const result = (async () => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1,640 / Math.max(image.naturalWidth,image.naturalHeight));
    canvas.width = Math.max(1,Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1,Math.round(image.naturalHeight * ratio));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
    const ink = pixels.data;
    for (let i=0;i<ink.length;i+=4) {
      const color = ink[i]*.299 + ink[i+1]*.587 + ink[i+2]*.114 < 238 ? 0 : 255;
      ink[i] = ink[i+1] = ink[i+2] = color;
    }
    ctx.putImageData(pixels,0,0);
    return canvas.toDataURL("image/png");
  })();
  lastLogo = {src,result};
  return result;
}

export const isPdfPrinter = (name) => /\bpdf\b/i.test(name || "");

export function ticketLayoutStyle(settings = {}) {
  const {widthMm,heightMm,qrMm,logoMm,codeMm,bodyMm,measurementMm,labelMm,barcodeMm,gapMm,paddingMm,barcodeWidthMm} = ticketLayoutMetrics(settings);
  return Object.fromEntries(Object.entries({w:widthMm,h:heightMm,qr:qrMm,logo:logoMm,"code-size":codeMm,
    "body-size":bodyMm,"measurement-size":measurementMm,"label-size":labelMm,"barcode-height":barcodeMm,
    "barcode-width":barcodeWidthMm,gap:gapMm,padding:paddingMm}).map(([key,value]) => [`--ticket-${key}`,`${value}mm`]));
}

export function fitTicketCard(card) {
  const portrait=card.clientHeight>card.clientWidth;
  card.classList.toggle("ticket-portrait",portrait);
  // Font ink can extend past its CSS line box. Measure the body/grid and
  // horizontal text bounds instead of treating descenders as overflow.
  const boxes = [card,...card.querySelectorAll(".ticket-content, .ticket-body, .ticket-top, .ticket-footer")];
  const text = [...card.querySelectorAll(".ticket-measurement, .ticket-description, .ticket-layer-sizes, .ticket-extra-item")];
  const fits = () => boxes.every((part) => part.scrollHeight <= part.clientHeight + 1 && part.scrollWidth <= part.clientWidth + 1)
    && text.every((part) => part.scrollWidth <= part.clientWidth + 1);
  card.style.removeProperty("--ticket-detail-scale");
  for (const scale of [1,.94,.88,.82,.76,.7,.64,.58]) {
    card.style.setProperty("--ticket-text-scale",String(scale));
    if (!fits()) continue;
    // Expand short specifications into available space without shrinking the ID.
    for (const detail of portrait?[2.25,2,1.75,1.5,1.25,1]:[1.65,1.45,1.3,1.15,1]) {
      card.style.setProperty("--ticket-detail-scale",String(detail));
      if (fits()) return true;
    }
  }
  return false;
}

export function normalizeTicketPreferences(settings = {}) {
  const priorDefault = !settings.paperSizeVersion && !settings.printerName && numeric(settings.widthMm) === 90 && numeric(settings.heightMm) === 55;
  return {
    ...settings,
    ...ticketPaperSize(priorDefault ? {} : settings),
    paperSizeVersion: 1,
    measurementUnit: ticketMeasurementUnit(settings.measurementUnit)
  };
}

export function ticketDimensionMm(value) {
  const dimension = numeric(value);
  return Number.isFinite(dimension) ? Number(dimension.toFixed(3)) : 0;
}

export function ticketDimensions(widthMm, heightMm, unit = "mm") {
  const centimeters = ticketMeasurementUnit(unit) === "cm";
  const format = (value) => String(Number((ticketDimensionMm(value) / (centimeters ? 10 : 1)).toFixed(centimeters ? 4 : 3)));
  return {
    width: format(widthMm), height: format(heightMm),
    unit: centimeters ? "\u0633\u0645" : "\u0645\u0645",
    latinUnit: centimeters ? "cm" : "mm"
  };
}

export function ticketLayerDimensions(ticket, unit) {
  const layers = ticket.panel ? [] : (ticket.row?.layers || []);
  if (layers.length < 2) return [];
  const sizes = layers.map((layer) => [numeric(layer.width) * 10, numeric(layer.height) * 10]);
  if (!sizes.every((size) => size.every((value) => Number.isFinite(value) && value > 0))) return [];
  if (sizes.every(([width, height]) => ticketDimensionMm(width) === ticketDimensionMm(sizes[0][0]) && ticketDimensionMm(height) === ticketDimensionMm(sizes[0][1]))) return [];
  return sizes.map(([width, height]) => ticketDimensions(width, height, unit));
}

function ticketPieceIdentity(ticket) {
  return [String(ticket.row?.id || ""), ticket.panel ? String(ticket.panel.id || "") : null, ticket.panel ? null : ticket.rowPieceIndex + 1];
}

export function ticketRegistryKey(ticket) {
  return JSON.stringify(ticketPieceIdentity(ticket));
}

export function ticketRegistryInventory(tickets) {
  return tickets.map((ticket) => ({
    key: ticketPieceIdentity(ticket),
    width_mm: ticketDimensionMm(ticket.widthMm),
    height_mm: ticketDimensionMm(ticket.heightMm)
  }));
}

export function ticketLabelsByKey(result) {
  return new Map((result?.labels || []).map((label) => [JSON.stringify(label.key), label.code]));
}
