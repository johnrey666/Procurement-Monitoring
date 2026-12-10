const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  net,
  protocol,
} = require("electron");

const trayIcon = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAZklEQVR42mNgGAUEgEqM639K8KgDRh0wdBxAiqHff3zFiilyGKWWk+oIihxAjhxFDth5dS9ZeNQBw8cBhFI+OTli1AFkO4CUgmo0CkbTwNAKAXztBEocQJUW0YA7YLRROrIdMOwBAFiVBlFWCwjyAAAAAElFTkSuQmCC",
  "base64",
);

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      allowServiceWorkers: true,
    },
  },
]);

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

let mainWindow;
let tray;
let reminderTimer;
let showWhenReady = false;
let windowReady = false;
let alertSnapshotReady = false;
let expiryAlerts = [];
let isQuitting = false;

const reminderState = {
  lastCheckedDate: null,
  openAtLogin: app.isPackaged && process.platform === "win32",
};

function getStaticRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "out")
    : path.resolve(__dirname, "..", "out");
}

function getReminderStatePath() {
  return path.join(app.getPath("userData"), "expiry-reminders.json");
}

function loadReminderState() {
  try {
    const saved = JSON.parse(fs.readFileSync(getReminderStatePath(), "utf8"));
    if (typeof saved.lastCheckedDate === "string") {
      reminderState.lastCheckedDate = saved.lastCheckedDate;
    }
    if (typeof saved.openAtLogin === "boolean") {
      reminderState.openAtLogin = saved.openAtLogin;
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Unable to read expiry reminder settings", error);
    }
  }
}

function saveReminderState() {
  try {
    fs.writeFileSync(getReminderStatePath(), JSON.stringify(reminderState), "utf8");
  } catch (error) {
    console.error("Unable to save expiry reminder settings", error);
  }
}

function applyLoginSetting() {
  if (process.platform !== "win32") return;
  app.setLoginItemSettings({
    openAtLogin: reminderState.openAtLogin,
    args: ["--hidden"],
  });
}

function installAppProtocol() {
  const staticRoot = getStaticRoot();

  protocol.handle("app", async (request) => {
    const requestUrl = new URL(request.url);
    if (requestUrl.hostname !== "bundle") {
      return new Response("Not found", { status: 404 });
    }

    let requestPath;
    try {
      requestPath = decodeURIComponent(requestUrl.pathname);
    } catch (error) {
      console.error("Invalid desktop asset path", error);
      return new Response("Bad request", { status: 400 });
    }

    const relativePath = requestPath.replace(/^[/\\]+/, "") || "index.html";
    const assetPath = path.resolve(staticRoot, relativePath);
    const relativeAssetPath = path.relative(staticRoot, assetPath);
    if (relativeAssetPath.startsWith("..") || path.isAbsolute(relativeAssetPath)) {
      return new Response("Not found", { status: 404 });
    }

    try {
      return await net.fetch(pathToFileURL(assetPath).href);
    } catch (error) {
      console.error(`Unable to load desktop asset: ${relativeAssetPath}`, error);
      return new Response("Not found", { status: 404 });
    }
  });
}

function notifyRendererToOpenAlerts() {
  if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once("did-finish-load", notifyRendererToOpenAlerts);
    return;
  }
  mainWindow.webContents.send("alerts:open");
}

function showMainWindow(openAlerts = false) {
  if (!mainWindow) {
    createWindow(true);
  } else {
    showWhenReady = true;
    if (windowReady) mainWindow.show();
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  if (openAlerts) notifyRendererToOpenAlerts();
}

function createWindow(showOnReady) {
  showWhenReady = showOnReady;
  windowReady = false;

  const window = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    title: "Procurement Monitoring",
    autoHideMenuBar: true,
    backgroundColor: "#f7f8f5",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://bundle/")) event.preventDefault();
  });
  window.once("ready-to-show", () => {
    windowReady = true;
    if (showWhenReady) window.show();
  });
  window.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  window.loadURL("app://bundle/");
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getExpiryNotificationCopy(alerts) {
  const productNames = [...new Set(alerts.map((alert) => alert.productName))];
  const productSummary = productNames.slice(0, 3).join(", ");
  const remainder = productNames.length > 3 ? ` and ${productNames.length - 3} more` : "";
  const batchCount = alerts.length;
  const batchLabel = batchCount === 1 ? "batch" : "batches";
  const productLabel = productNames.length === 1 ? "product" : "products";
  const verb = batchCount === 1 ? "needs" : "need";

  return {
    title: "Expiry reminder",
    body: `${batchCount} ${batchLabel} across ${productNames.length} ${productLabel} ${verb} attention: ${productSummary}${remainder}.`,
  };
}

function checkExpiryReminder() {
  if (!alertSnapshotReady) return;

  const now = new Date();
  const today = localDateKey(now);
  if (now.getHours() < 10 || (now.getHours() === 10 && now.getMinutes() < 30)) return;
  if (reminderState.lastCheckedDate === today) return;

  reminderState.lastCheckedDate = today;
  saveReminderState();

  if (!expiryAlerts.length) return;
  if (!Notification.isSupported()) {
    console.error("System notifications are not supported on this device.");
    return;
  }

  const notification = new Notification(getExpiryNotificationCopy(expiryAlerts));
  notification.on("click", () => showMainWindow(true));
  notification.show();
}

function normalizeExpiryAlerts(alerts) {
  if (!Array.isArray(alerts)) {
    console.error("Received invalid expiry alert data from the dashboard.");
    return [];
  }

  return alerts.flatMap((alert) => {
    if (
      !alert ||
      typeof alert.productName !== "string" ||
      (alert.type !== "expired" && alert.type !== "expiring")
    ) {
      console.error("Ignored an invalid expiry alert from the dashboard.");
      return [];
    }
    return [{ type: alert.type, productName: alert.productName.slice(0, 120) }];
  });
}

function installTray() {
  const icon = nativeImage.createFromBuffer(trayIcon);
  if (icon.isEmpty()) throw new Error("Unable to create the system tray icon.");
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip("Procurement Monitoring");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Procurement Monitoring", click: () => showMainWindow() },
    { type: "separator" },
    { label: "Expiry reminders run daily at 10:30 AM", enabled: false },
    { label: "Close the window to keep reminders running", enabled: false },
    { type: "separator" },
    {
      label: "Launch at Windows sign-in",
      type: "checkbox",
      checked: reminderState.openAtLogin,
      click: (item) => {
        reminderState.openAtLogin = item.checked;
        applyLoginSetting();
        saveReminderState();
      },
    },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]));
  tray.on("click", () => showMainWindow());
}

if (hasSingleInstanceLock) {
  app.on("second-instance", () => showMainWindow());
  app.whenReady().then(() => {
    if (process.platform === "win32") app.setAppUserModelId("com.procurementmonitoring.desktop");
    loadReminderState();
    applyLoginSetting();
    installAppProtocol();
    installTray();
    createWindow(!process.argv.includes("--hidden"));
    ipcMain.on("expiry-alerts:update", (event, alerts) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return;
      expiryAlerts = normalizeExpiryAlerts(alerts);
      alertSnapshotReady = true;
      checkExpiryReminder();
    });
    reminderTimer = setInterval(checkExpiryReminder, 30_000);

    app.on("activate", () => showMainWindow());
  }).catch((error) => {
    console.error("Unable to start Procurement Monitoring", error);
    app.quit();
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  if (reminderTimer) clearInterval(reminderTimer);
  if (tray) tray.destroy();
});
