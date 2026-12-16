const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("procurementDesktop", {
  updateExpiryAlerts: (alerts, recipientEmail) => ipcRenderer.send("expiry-alerts:update", alerts, recipientEmail),
  getEmailSenderStatus: () => ipcRenderer.invoke("email:status"),
  saveEmailSender: (senderEmail, appPassword) => ipcRenderer.invoke("email:configure", senderEmail, appPassword),
  sendTestEmail: (recipientEmail) => ipcRenderer.invoke("email:test", recipientEmail),
  getCloudReminderStatus: () => ipcRenderer.invoke("cloud-reminders:status"),
  configureCloudReminders: (scriptUrl, token) => ipcRenderer.invoke("cloud-reminders:configure", scriptUrl, token),
  syncCloudReminderData: (alerts, recipientEmail) => ipcRenderer.invoke("cloud-reminders:sync", alerts, recipientEmail),
  disableCloudReminders: () => ipcRenderer.invoke("cloud-reminders:disable"),
  onOpenAlerts: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("alerts:open", listener);
    return () => ipcRenderer.removeListener("alerts:open", listener);
  },
});
