const { app, BrowserWindow, ipcMain, Menu, Notification, Tray, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const title = "Y.D Glass Supply";
const appId = "com.hgad.glasssupply";
const icon = path.join(__dirname,"..","icons","app-icon.ico");
const appPage = path.join(__dirname,"..","dist-factory","factory.html");
const dev = !app.isPackaged && process.env.GLASS_FACTORY_DEV_URL;
app.setName(title);
app.setPath("userData",path.join(app.getPath("appData"),title));
if (process.platform === "win32") app.setAppUserModelId(appId);
let windowRef;
let tray;
let quitting = false;
const notifications = new Set();

function show() {
  if (!windowRef || windowRef.isDestroyed()) return;
  if (windowRef.isMinimized()) windowRef.restore();
  windowRef.show();
  windowRef.focus();
}

function createWindow() {
  const {width,height}=screen.getPrimaryDisplay().workAreaSize;
  windowRef = new BrowserWindow({ title,icon,width:Math.min(1250,Math.floor(width*.94)),height:Math.min(850,Math.floor(height*.92)),minWidth:380,minHeight:480,
    webPreferences:{ preload:path.join(__dirname,"factory-preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false } });
  windowRef.webContents.setWindowOpenHandler(() => ({ action:"deny" }));
  windowRef.webContents.on("will-navigate",(event) => event.preventDefault());
  windowRef.webContents.session.setPermissionRequestHandler((_contents,permission,respond) => respond(permission === "media" && _contents === windowRef.webContents));
  windowRef.on("close",(event) => { if (!quitting && tray) { event.preventDefault(); windowRef.hide(); } });
  if (dev) windowRef.loadURL(dev); else windowRef.loadFile(appPage);
}

function fromFactory(event) {
  return windowRef && !windowRef.isDestroyed() && event.sender === windowRef.webContents && event.senderFrame === windowRef.webContents.mainFrame;
}

ipcMain.handle("glass-factory:notify",(event,value = {}) => {
  if (!fromFactory(event) || !Notification.isSupported()) return {ok:false};
  const count = Math.max(1,Math.min(999,Math.trunc(Number(value.count) || 1)));
  const jobId = /^[a-f0-9-]{36}$/i.test(value.jobId || "") ? value.jobId : null;
  const toast = new Notification({ title,body:count === 1 ? "لديك تنبيه مصنع جديد" : `لديك ${count} تنبيهات مصنع جديدة`,icon });
  notifications.add(toast);
  toast.on("click",() => { show(); if (jobId) windowRef.webContents.send("glass-factory:open-job",jobId); notifications.delete(toast); });
  toast.on("close",() => notifications.delete(toast));
  toast.show();
  return {ok:true};
});

ipcMain.handle("glass-factory:print",async (event,html,size) => {
  if (!fromFactory(event) || typeof html !== "string" || html.length > 8000000) return {ok:false};
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"glass-factory-print-"));
  const file = path.join(dir,"delivery.html");
  const printer = new BrowserWindow({ show:false,webPreferences:{ javascript:false,sandbox:true,nodeIntegration:false,contextIsolation:true } });
  try {
    const contentPolicy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">";
    await fs.writeFile(file,html.replace(/(<html\b[^>]*>)/i,`$1${contentPolicy}`),"utf8");
    await printer.loadFile(file);
    if (size) return await require("./label-output.cjs").printLabel(windowRef,printer.webContents,size);
    return await new Promise((resolve) => printer.webContents.print({silent:false,printBackground:true},(ok) => resolve({ok})));
  } finally { printer.destroy(); await fs.rm(file,{force:true}); await fs.rmdir(dir).catch(() => {}); }
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance",show);
  app.on("before-quit",() => { quitting = true; });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    if (process.platform === "win32") {
      tray = new Tray(icon);
      tray.setToolTip(title);
      tray.on("click",show);
      tray.setContextMenu(Menu.buildFromTemplate([{ label:"فتح المصنع",click:show },{ label:"خروج",click:() => app.quit() }]));
    }
  });
  app.on("window-all-closed",() => { if (!tray) app.quit(); });
}
