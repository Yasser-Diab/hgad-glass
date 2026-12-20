// Chromium rounds custom paper to printer points. Restore the requested media
// box without rasterizing text or bars, and reject an unexpected page break.
async function exactTicketPdf(buffer, {widthMm,heightMm,pageCount}) {
  const {PDFDocument} = require("pdf-lib");
  const pdf = await PDFDocument.load(buffer, {updateMetadata:false});
  if (!Number.isInteger(pageCount) || pageCount < 1 || pdf.getPageCount() !== pageCount)
    throw new Error("عدد صفحات الملف لا يطابق عدد التذاكر. راجع مقاس الورق.");
  const w = widthMm * 72 / 25.4, h = heightMm * 72 / 25.4;
  for (const page of pdf.getPages()) {
    if (Math.abs(page.getWidth()-w)>2 || Math.abs(page.getHeight()-h)>2)
      throw new Error("لم تطابق أبعاد الملف مقاس التذكرة.");
    page.setMediaBox(0,0,w,h);
    page.setCropBox(0,0,w,h);
  }
  return Buffer.from(await pdf.save());
}
module.exports = {exactTicketPdf};
