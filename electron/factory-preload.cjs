const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("glassFactoryDesktop", {
  notify: (summary) => ipcRenderer.invoke("glass-factory:notify",summary),
  print: (html,size) => ipcRenderer.invoke("glass-factory:print",html,size),
  onOpenJob: (callback) => {
    const listener = (_event,id) => callback(id);
    ipcRenderer.on("glass-factory:open-job",listener);
    return () => ipcRenderer.removeListener("glass-factory:open-job",listener);
  }
});
