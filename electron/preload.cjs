const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("procurementDesktop", {
  updateExpiryAlerts: (alerts) => ipcRenderer.send("expiry-alerts:update", alerts),
  onOpenAlerts: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("alerts:open", listener);
    return () => ipcRenderer.removeListener("alerts:open", listener);
  },
});
