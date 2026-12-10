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
  safeStorage,
} = require("electron");
const nodemailer = require("nodemailer");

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
let expiryAlertsRecipient = "";
let emailSendInProgress = false;
let nextEmailRetryAt = 0;
let isQuitting = false;

const reminderState = {
  lastCheckedDate: null,
  lastEmailSentDate: null,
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

function getEmailSenderPath() {
  return path.join(app.getPath("userData"), "email-sender.enc");
}

function loadReminderState() {
  try {
    const saved = JSON.parse(fs.readFileSync(getReminderStatePath(), "utf8"));
    if (typeof saved.lastCheckedDate === "string") {
      reminderState.lastCheckedDate = saved.lastCheckedDate;
    }
    if (typeof saved.lastEmailSentDate === "string") {
      reminderState.lastEmailSentDate = saved.lastEmailSentDate;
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

function isValidEmailAddress(value) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function loadEmailSender() {
  let encrypted;
  try {
    encrypted = await fs.promises.readFile(getEmailSenderPath(), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }

  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Secure storage is unavailable on this device.");
  }

  let decrypted;
  try {
    const encryptedBuffer = Buffer.from(encrypted, "base64");
    decrypted = await safeStorage.decryptStringAsync(encryptedBuffer);
    if (decrypted.shouldReEncrypt) {
      decrypted = await safeStorage.decryptStringAsync(encryptedBuffer);
    }
  } catch (error) {
    console.error("Unable to decrypt saved Gmail sender settings", error);
    throw new Error("Saved Gmail sender settings could not be read. Save the sender details again.");
  }
  let saved;
  try {
    saved = JSON.parse(decrypted.result);
  } catch (error) {
    console.error("Saved Gmail sender settings are not valid JSON", error);
    throw new Error("Saved Gmail sender settings are invalid. Save the sender details again.");
  }
  if (!saved || !isValidEmailAddress(saved.senderEmail) || typeof saved.appPassword !== "string") {
    throw new Error("Saved Gmail sender settings are invalid. Save the sender details again.");
  }
  return { senderEmail: saved.senderEmail, appPassword: saved.appPassword };
}

async function saveEmailSender(senderEmail, appPassword) {
  if (!isValidEmailAddress(senderEmail)) {
    throw new Error("Enter a valid Gmail sender address.");
  }
  const normalizedPassword = appPassword.replace(/\s/g, "");
  if (normalizedPassword.length !== 16) {
    throw new Error("Enter the 16-character Google App Password, not your regular Google password.");
  }
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Secure credential storage is unavailable on this device.");
  }

  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify({
    senderEmail,
    appPassword: normalizedPassword,
  }));
  await fs.promises.writeFile(getEmailSenderPath(), encrypted.toString("base64"), "utf8");
  return { senderEmail, configured: true };
}

async function sendGmailMessage(sender, recipient, subject, text) {
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: sender.senderEmail, pass: sender.appPassword },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  try {
    await transporter.sendMail({
      from: sender.senderEmail,
      to: recipient,
      subject,
      text,
    });
  } catch (error) {
    console.error("Gmail email delivery failed", error);
    throw new Error("Gmail could not send the email. Check the sender address, App Password, and internet connection.");
  } finally {
    transporter.close();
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

function getExpiryEmailCopy(alerts, date = new Date()) {
  const lines = alerts.map((alert) => {
    const status = alert.type === "expired"
      ? `EXPIRED${alert.expiryDate ? ` on ${alert.expiryDate}` : ""}`
      : `expires ${alert.expiryDate || "soon"}${Number.isInteger(alert.daysUntilExpiry) ? ` (${alert.daysUntilExpiry} days)` : ""}`;
    const batch = alert.batchCode ? `, batch ${alert.batchCode}` : "";
    const quantity = Number.isFinite(alert.quantity) && alert.unit
      ? ` — ${alert.quantity} ${alert.unit}`
      : "";
    return `- ${alert.productName}${batch}: ${status}${quantity}`;
  });
  return {
    subject: `Daily inventory expiry reminder — ${alerts.length} ${alerts.length === 1 ? "batch" : "batches"}`,
    text: [
      `Inventory expiry summary for ${date.toLocaleDateString("en-US")}:`,
      "",
      ...lines,
      "",
      "Open Procurement Monitoring to review these batches.",
    ].join("\n"),
  };
}

async function sendDailyExpiryEmail(today) {
  if (
    !expiryAlerts.length ||
    !expiryAlertsRecipient ||
    reminderState.lastEmailSentDate === today ||
    emailSendInProgress ||
    Date.now() < nextEmailRetryAt
  ) return;

  emailSendInProgress = true;
  try {
    const sender = await loadEmailSender();
    if (!sender) return;
    const message = getExpiryEmailCopy(expiryAlerts);
    await sendGmailMessage(sender, expiryAlertsRecipient, message.subject, message.text);
    reminderState.lastEmailSentDate = today;
    saveReminderState();
  } catch (error) {
    console.error("Unable to send the daily expiry email", error);
  } finally {
    emailSendInProgress = false;
    nextEmailRetryAt = Date.now() + 5 * 60_000;
  }
}

function checkExpiryReminder() {
  if (!alertSnapshotReady) return;

  const now = new Date();
  const today = localDateKey(now);
  if (now.getHours() < 10 || (now.getHours() === 10 && now.getMinutes() < 30)) return;

  if (reminderState.lastCheckedDate !== today) {
    reminderState.lastCheckedDate = today;
    saveReminderState();

    if (expiryAlerts.length) {
      if (!Notification.isSupported()) {
        console.error("System notifications are not supported on this device.");
      } else {
        const notification = new Notification(getExpiryNotificationCopy(expiryAlerts));
        notification.on("click", () => showMainWindow(true));
        notification.show();
      }
    }
  }

  void sendDailyExpiryEmail(today);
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
    return [{
      type: alert.type,
      productName: alert.productName.replace(/[\r\n]/g, " ").slice(0, 120),
      batchCode: typeof alert.batchCode === "string" ? alert.batchCode.replace(/[\r\n]/g, " ").slice(0, 80) : "",
      expiryDate: typeof alert.expiryDate === "string" ? alert.expiryDate.slice(0, 10) : "",
      daysUntilExpiry: Number.isInteger(alert.daysUntilExpiry) ? alert.daysUntilExpiry : null,
      quantity: Number.isFinite(alert.quantity) ? alert.quantity : null,
      unit: typeof alert.unit === "string" ? alert.unit.replace(/[\r\n]/g, " ").slice(0, 30) : "",
    }];
  });
}

function assertTrustedRenderer(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error("Email settings are only available from the Procurement Monitoring window.");
  }
}

async function registerEmailHandlers() {
  ipcMain.handle("email:status", async (event) => {
    assertTrustedRenderer(event);
    const sender = await loadEmailSender();
    return { senderEmail: sender?.senderEmail ?? "", configured: Boolean(sender) };
  });
  ipcMain.handle("email:configure", async (event, senderEmail, appPassword) => {
    assertTrustedRenderer(event);
    return saveEmailSender(
      typeof senderEmail === "string" ? senderEmail.trim() : "",
      typeof appPassword === "string" ? appPassword : "",
    );
  });
  ipcMain.handle("email:test", async (event, recipientEmail) => {
    assertTrustedRenderer(event);
    const recipient = typeof recipientEmail === "string" ? recipientEmail.trim() : "";
    if (!isValidEmailAddress(recipient)) {
      throw new Error("Save a valid notification email address in Inventory settings first.");
    }
    const sender = await loadEmailSender();
    if (!sender) throw new Error("Save a Gmail sender and App Password first.");
    await sendGmailMessage(
      sender,
      recipient,
      "Procurement Monitoring test email",
      "This is a test email. Your Gmail sender is configured for daily expiry reminders.",
    );
    return true;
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
    void registerEmailHandlers();
    ipcMain.on("expiry-alerts:update", (event, alerts, recipientEmail) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return;
      expiryAlerts = normalizeExpiryAlerts(alerts);
      expiryAlertsRecipient = isValidEmailAddress(recipientEmail) ? recipientEmail.trim() : "";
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
