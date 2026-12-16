const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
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

function getCloudReminderConfigPath() {
  return path.join(app.getPath("userData"), "cloud-reminders.enc");
}

function isValidCloudScriptUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "script.google.com" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) &&
      !url.search &&
      !url.hash;
  } catch {
    return false;
  }
}

async function loadCloudReminderConfig() {
  let encrypted;
  try {
    encrypted = await fs.promises.readFile(getCloudReminderConfigPath(), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Secure storage is unavailable on this device.");
  }

  try {
    const result = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
    const saved = JSON.parse(result.result);
    if (!saved || !isValidCloudScriptUrl(saved.scriptUrl) ||
        typeof saved.token !== "string" || saved.token.length < 32) {
      throw new Error("Saved cloud reminder settings are invalid.");
    }
    return { scriptUrl: saved.scriptUrl, token: saved.token };
  } catch (error) {
    console.error("Unable to read saved cloud reminder settings", error);
    throw new Error("Saved cloud reminder settings could not be read. Configure them again.");
  }
}

async function saveCloudReminderConfig(scriptUrl, token) {
  if (!isValidCloudScriptUrl(scriptUrl)) {
    throw new Error("Enter the Google Apps Script Web App URL ending in /exec.");
  }
  const existing = await loadCloudReminderConfig();
  const normalizedToken = typeof token === "string" ? token.trim() : "";
  if (existing && existing.scriptUrl !== scriptUrl && !normalizedToken) {
    throw new Error("Enter the SYNC_TOKEN for the new Apps Script deployment.");
  }
  const savedToken = normalizedToken || existing?.token;
  if (!savedToken || savedToken.length < 32 || savedToken.length > 128) {
    throw new Error("Enter the SYNC_TOKEN from the Apps Script setup log.");
  }
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Secure credential storage is unavailable on this device.");
  }
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify({
    scriptUrl,
    token: savedToken,
  }));
  await fs.promises.writeFile(getCloudReminderConfigPath(), encrypted.toString("base64"), "utf8");
  return { scriptUrl, configured: true };
}

async function postCloudReminderSnapshot(config, alerts, recipientEmail) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await net.fetch(config.scriptUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: config.token,
        recipient: recipientEmail,
        alerts,
      }),
      signal: controller.signal,
    });
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`Cloud sync failed with HTTP ${response.status}.`);
    }
    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error("Cloud sync returned an unexpected response. Check that the Web App is deployed for anyone to access.");
    }
    if (!result.ok) {
      throw new Error(typeof result.error === "string" ? result.error : "Cloud sync was rejected.");
    }
    return result;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Cloud sync timed out. Check your internet connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function syncCloudReminderSnapshot(alerts, recipientEmail) {
  const config = await loadCloudReminderConfig();
  if (!config) throw new Error("Configure cloud email reminders first.");
  if (typeof recipientEmail !== "string" ||
      (recipientEmail && !isValidEmailAddress(recipientEmail))) {
    throw new Error("Save a valid notification email address before syncing.");
  }
  const normalizedAlerts = normalizeExpiryAlerts(alerts);
  if (!Array.isArray(alerts) || normalizedAlerts.length !== alerts.length) {
    throw new Error("The alert snapshot contains invalid data and was not synced.");
  }
  if (normalizedAlerts.length > 5000) {
    throw new Error("The alert list is too large to sync.");
  }
  return postCloudReminderSnapshot(config, normalizedAlerts, recipientEmail);
}

async function disableCloudReminderConfig() {
  const config = await loadCloudReminderConfig();
  if (config) await postCloudReminderSnapshot(config, [], "");
  try {
    await fs.promises.unlink(getCloudReminderConfigPath());
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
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

async function sendGmailMessage(sender, recipient, subject, text, html) {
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
      html,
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

function applyDailyReminderTask() {
  if (!app.isPackaged || process.platform !== "win32") return;

  const taskName = "Procurement Monitoring - Daily Expiry Reminders";
  const taskCommand = `"${process.execPath}" --hidden --daily-reminders`;
  const args = [
    "/Create",
    "/TN", taskName,
    "/TR", taskCommand,
    "/SC", "DAILY",
    "/ST", "10:30",
    "/RL", "LIMITED",
    "/F",
  ];

  execFile("schtasks.exe", args, (error, stdout, stderr) => {
    if (error) {
      console.error("Unable to register the daily expiry reminder task", error.message, stderr || stdout);
      return;
    }
    console.log("Daily expiry reminder task registered");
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
  const alertCount = alerts.length;
  const alertLabel = alertCount === 1 ? "alert" : "alerts";
  const productLabel = productNames.length === 1 ? "product" : "products";
  const verb = alertCount === 1 ? "needs" : "need";

  return {
    title: "Expiry reminder",
    body: `${alertCount} ${alertLabel} across ${productNames.length} ${productLabel} ${verb} attention: ${productSummary}${remainder}.`,
  };
}

function escapeEmailHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatEmailDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "Not recorded";
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function getExpiryStatusCopy(alert) {
  if (alert.type === "low") {
    return Number.isFinite(alert.reorderLevel)
      ? `Low stock · reorder at ${alert.reorderLevel}`
      : "Low stock";
  }
  if (alert.type === "forecast") {
    return Number.isFinite(alert.atRisk)
      ? `Forecast risk · ~${alert.atRisk} may expire unused`
      : "Forecast risk";
  }
  if (alert.type === "expired") {
    if (Number.isInteger(alert.daysUntilExpiry) && alert.daysUntilExpiry < 0) {
      const days = Math.abs(alert.daysUntilExpiry);
      return days === 1 ? "Expired yesterday" : `Expired ${days} days ago`;
    }
    return "Expired";
  }
  if (alert.daysUntilExpiry === 0) return "Expires today";
  if (alert.daysUntilExpiry === 1) return "Expires tomorrow";
  if (Number.isInteger(alert.daysUntilExpiry)) return `Expires in ${alert.daysUntilExpiry} days`;
  return "Expiring soon";
}

function emailHtmlShell({ title, dateLabel, intro, content }) {
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px 12px;background:#f3f6f3;font-family:Arial,Helvetica,sans-serif;color:#29382f;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:680px;border-collapse:collapse;background:#ffffff;border:1px solid #e5ebe5;border-radius:12px;overflow:hidden;">
          <tr><td style="padding:22px 28px;background:#286449;color:#ffffff;">
            <div style="font-size:11px;font-weight:bold;letter-spacing:1.4px;">PROCUREMENT MONITORING</div>
            <div style="margin-top:5px;font-size:13px;color:#d9eadf;">Inventory email</div>
          </td></tr>
          <tr><td style="padding:28px 28px 8px;">
            <div style="font-size:12px;color:#78877c;">${escapeEmailHtml(dateLabel)}</div>
            <h1 style="margin:8px 0 10px;font-size:24px;line-height:1.3;color:#26382c;">${escapeEmailHtml(title)}</h1>
            <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#68776c;">${escapeEmailHtml(intro)}</p>
            ${content}
          </td></tr>
          <tr><td style="padding:18px 28px;border-top:1px solid #edf1ed;font-size:11px;line-height:1.6;color:#89968c;">
            This message was sent by Procurement Monitoring. Review your inventory in the desktop app.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

function getExpiryEmailCopy(alerts, date = new Date()) {
  const expiredCount = alerts.filter((alert) => alert.type === "expired").length;
  const expiringCount = alerts.filter((alert) => alert.type === "expiring").length;
  const lowStockCount = alerts.filter((alert) => alert.type === "low").length;
  const forecastCount = alerts.filter((alert) => alert.type === "forecast").length;
  const formattedDate = date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const lines = alerts.map((alert) => {
    const status = {
      expired: "EXPIRED",
      expiring: "EXPIRING SOON",
      low: "LOW STOCK",
      forecast: "FORECAST RISK",
    }[alert.type];
    const batch = alert.batchCode ? `Batch ${alert.batchCode}` : "Batch not recorded";
    const quantity = Number.isFinite(alert.quantity) && alert.unit
      ? `${alert.quantity} ${alert.unit} remaining`
      : "Remaining quantity not recorded";
    return `- ${status}: ${alert.productName} | ${batch} | ${getExpiryStatusCopy(alert)} | Expiry: ${formatEmailDate(alert.expiryDate)} | ${quantity}`;
  });
  const rows = alerts.map((alert) => {
    const statusConfig = {
      expired: ["Expired", "background:#fff0ed;color:#a94f3e;"],
      expiring: ["Expiring soon", "background:#fff6e8;color:#9a6a20;"],
      low: ["Low stock", "background:#fff1ed;color:#b34d36;"],
      forecast: ["Forecast risk", "background:#eef4ff;color:#4d6598;"],
    }[alert.type];
    const status = statusConfig[0];
    const badgeStyle = statusConfig[1];
    const batch = alert.batchCode
      ? `<div style="margin-top:4px;font-size:12px;color:#78877c;">Batch ${escapeEmailHtml(alert.batchCode)}</div>`
      : "";
    const quantity = Number.isFinite(alert.quantity) && alert.unit
      ? `${alert.quantity} ${alert.unit}`
      : "—";
    return `<tr>
      <td style="padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;"><span style="display:inline-block;padding:5px 8px;border-radius:5px;font-size:11px;font-weight:bold;white-space:nowrap;${badgeStyle}">${status}</span></td>
      <td style="padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:13px;font-weight:bold;color:#34483a;">${escapeEmailHtml(alert.productName)}${batch}</td>
      <td style="padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:12px;color:#53675a;white-space:nowrap;">${escapeEmailHtml(formatEmailDate(alert.expiryDate))}<div style="margin-top:4px;color:#89968c;">${escapeEmailHtml(getExpiryStatusCopy(alert))}</div></td>
      <td style="padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:12px;color:#53675a;white-space:nowrap;">${escapeEmailHtml(quantity)}</td>
    </tr>`;
  });
  const subject = `Inventory attention summary: ${alerts.length} ${alerts.length === 1 ? "alert" : "alerts"} to review`;
  const summary = [
    "DAILY INVENTORY ATTENTION SUMMARY",
    `Report date: ${formattedDate}`,
    `Alerts needing attention: ${alerts.length}`,
    `Expired: ${expiredCount} | Expiring soon: ${expiringCount} | Low stock: ${lowStockCount} | Forecast risk: ${forecastCount}`,
    "",
    "BATCH DETAILS",
    ...lines,
    "",
    "Open Procurement Monitoring and review Alerts & insights.",
  ].join("\n");
  const content = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-collapse:separate;border-spacing:6px 0;">
      <tr>
        <td style="width:25%;padding:12px 10px;background:#fff2ef;border-radius:8px;">
          <div style="font-size:11px;font-weight:bold;letter-spacing:.5px;color:#a94f3e;">EXPIRED</div>
          <div style="margin-top:5px;font-size:22px;font-weight:bold;color:#713d34;">${expiredCount}</div>
        </td>
        <td style="width:25%;padding:12px 10px;background:#fff7e9;border-radius:8px;">
          <div style="font-size:11px;font-weight:bold;letter-spacing:.5px;color:#9a6a20;">EXPIRING SOON</div>
          <div style="margin-top:5px;font-size:22px;font-weight:bold;color:#70572e;">${expiringCount}</div>
        </td>
        <td style="width:25%;padding:12px 10px;background:#fff1ed;border-radius:8px;">
          <div style="font-size:11px;font-weight:bold;letter-spacing:.5px;color:#b34d36;">LOW STOCK</div>
          <div style="margin-top:5px;font-size:22px;font-weight:bold;color:#7f3d31;">${lowStockCount}</div>
        </td>
        <td style="width:25%;padding:12px 10px;background:#eef4ff;border-radius:8px;">
          <div style="font-size:11px;font-weight:bold;letter-spacing:.5px;color:#4d6598;">FORECAST RISK</div>
          <div style="margin-top:5px;font-size:22px;font-weight:bold;color:#465879;">${forecastCount}</div>
        </td>
      </tr>
    </table>
    <h2 style="margin:0 0 8px;font-size:15px;color:#34483a;">Inventory alerts to review</h2>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <thead><tr style="background:#f6f8f6;text-align:left;">
        <th style="padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;">STATUS</th>
        <th style="padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;">ITEM / BATCH</th>
        <th style="padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;">EXPIRY</th>
        <th style="padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;">REMAINING</th>
      </tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>`;
  return {
    subject,
    text: summary,
    html: emailHtmlShell({
      title: `${alerts.length} ${alerts.length === 1 ? "alert needs" : "alerts need"} your attention`,
      dateLabel: formattedDate,
      intro: "Here is your daily summary of inventory that needs attention.",
      content,
    }),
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
    if (await loadCloudReminderConfig()) return;
    const sender = await loadEmailSender();
    if (!sender) {
      nextEmailRetryAt = Date.now() + 5 * 60_000;
      console.error("Daily expiry email was not sent because no Gmail sender is configured.");
      return;
    }
    const message = getExpiryEmailCopy(expiryAlerts);
    await sendGmailMessage(sender, expiryAlertsRecipient, message.subject, message.text, message.html);
    reminderState.lastEmailSentDate = today;
    nextEmailRetryAt = 0;
    saveReminderState();
  } catch (error) {
    console.error("Unable to send the daily expiry email", error);
    nextEmailRetryAt = Date.now() + 5 * 60_000;
  } finally {
    emailSendInProgress = false;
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
      !["expired", "expiring", "low", "forecast"].includes(alert.type)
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
      atRisk: Number.isFinite(alert.atRisk) ? alert.atRisk : null,
      quantity: Number.isFinite(alert.quantity) ? alert.quantity : null,
      reorderLevel: Number.isFinite(alert.reorderLevel) ? alert.reorderLevel : null,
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
  ipcMain.handle("cloud-reminders:status", async (event) => {
    assertTrustedRenderer(event);
    const config = await loadCloudReminderConfig();
    return {
      scriptUrl: config?.scriptUrl ?? "",
      configured: Boolean(config),
    };
  });
  ipcMain.handle("cloud-reminders:configure", async (event, scriptUrl, token) => {
    assertTrustedRenderer(event);
    return saveCloudReminderConfig(
      typeof scriptUrl === "string" ? scriptUrl.trim() : "",
      typeof token === "string" ? token : "",
    );
  });
  ipcMain.handle("cloud-reminders:sync", async (event, alerts, recipientEmail) => {
    assertTrustedRenderer(event);
    return syncCloudReminderSnapshot(alerts, recipientEmail);
  });
  ipcMain.handle("cloud-reminders:disable", async (event) => {
    assertTrustedRenderer(event);
    await disableCloudReminderConfig();
    return true;
  });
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
      "Your Procurement Monitoring email setup is working.\n\nThis is a test message confirming that your saved Gmail sender can deliver email. Daily expiry reminders are scheduled for 10:30 AM local time when batches need attention.",
      emailHtmlShell({
        title: "Email setup is working",
        dateLabel: new Date().toLocaleDateString("en-US", {
          weekday: "long",
          month: "long",
          day: "numeric",
          year: "numeric",
        }),
        intro: "Your Gmail sender is configured and able to deliver email.",
        content: `<div style="padding:16px;background:#f2f7f3;border:1px solid #e3eee5;border-radius:8px;font-size:13px;line-height:1.7;color:#53675a;">
          This is a test message. Daily expiry reminders are scheduled for <strong>10:30 AM local time</strong> when inventory batches need attention.
        </div>`,
      }),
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
    { label: "A Windows task starts reminders even after closing", enabled: false },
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
  app.on("second-instance", (_event, argv) => {
    if (argv.some((argument) => argument === "--hidden" || argument === "--daily-reminders")) {
      checkExpiryReminder();
      return;
    }
    showMainWindow();
  });
  app.whenReady().then(() => {
    if (process.platform === "win32") app.setAppUserModelId("com.procurementmonitoring.desktop");
    loadReminderState();
    applyLoginSetting();
    applyDailyReminderTask();
    installAppProtocol();
    installTray();
    createWindow(!process.argv.includes("--hidden"));
    void registerEmailHandlers();
    ipcMain.on("expiry-alerts:update", (event, alerts, recipientEmail) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) return;
      expiryAlerts = normalizeExpiryAlerts(alerts);
      expiryAlertsRecipient = isValidEmailAddress(recipientEmail) ? recipientEmail.trim() : "";
      alertSnapshotReady = true;
      nextEmailRetryAt = 0;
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
