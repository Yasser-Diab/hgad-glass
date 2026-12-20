const { dialog } = require("electron");
const fs = require("node:fs/promises");

// The Windows Print To PDF driver uses its own forms (normally A4) even when
// Chromium submits custom media. Keep virtual output out of that driver.
async function printLabel(owner,contents,{widthMm,heightMm,printerName}) {
  if (!(widthMm >= 25 && widthMm <= 500 && heightMm >= 12 && heightMm <= 500)) throw new Error("مقاس التذكرة غير صالح.");
  const printers = await contents.getPrintersAsync();
  const selected = printers.find((p) => p.name === printerName) || (!printerName && printers.find((p) => p.isDefault));
  const physical = printers.filter((p) => !/\bpdf\b/i.test(p.name)).sort((a,b) => Number(b === selected)-Number(a === selected));
  const size = `${widthMm} × ${heightMm} mm`;
  const options = [...physical.map((p) => p.displayName || p.name),"حفظ PDF","إلغاء"];
  const {response} = await dialog.showMessageBox(owner,{
    type:"question",title:"طباعة التذاكر",message:`طباعة تذاكر بمقاس ⁦${size}⁩`,
    detail:"تأكد من ضبط ورق الطابعة على المقاس نفسه. اختر اسم الطابعة لإرسال التذاكر مباشرة.",
    buttons:options,cancelId:options.length-1,defaultId:selected && physical.includes(selected) ? 0 : physical.length
  });
  if (response === options.length-1) return {ok:false,canceled:true};
  if (response === physical.length) {
    const {canceled,filePath} = await dialog.showSaveDialog(owner,{
      defaultPath:`Tickets-${widthMm}x${heightMm}.pdf`,filters:[{name:"PDF",extensions:["pdf"]}]
    });
    if (canceled || !filePath) return {ok:false,canceled:true};
    const pdf = await contents.printToPDF({ preferCSSPageSize:true,printBackground:true,
      pageSize:{width:widthMm/25.4,height:heightMm/25.4},margins:{top:0,right:0,bottom:0,left:0} });
    await fs.writeFile(filePath,pdf);
    return {ok:true,filePath};
  }
  return new Promise((resolve,reject) => contents.print({
    deviceName:physical[response].name, silent:true, printBackground:true, color:false,
    pageSize:{width:Math.round(widthMm*1000),height:Math.round(heightMm*1000)},
    margins:{marginType:"none"}
  },(ok,reason) => ok ? resolve({ok:true}) : reject(new Error(reason || "تعذرت طباعة التذاكر."))));
}

module.exports = {printLabel};
