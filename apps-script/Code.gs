const ALERT_HEADERS = [
  "Type",
  "Product",
  "Batch",
  "Expiry date",
  "Days until expiry",
  "Quantity",
  "Unit",
  "At risk",
  "Reorder point",
];
const ALERT_TYPES = ["expired", "expiring", "low", "forecast"];

function setup() {
  const properties = PropertiesService.getScriptProperties();
  let token = properties.getProperty("SYNC_TOKEN");
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    properties.setProperty("SYNC_TOKEN", token);
  }

  let spreadsheetId = properties.getProperty("SPREADSHEET_ID");
  if (!spreadsheetId) {
    const spreadsheet = SpreadsheetApp.create("Procurement Monitoring Alerts");
    spreadsheetId = spreadsheet.getId();
    properties.setProperty("SPREADSHEET_ID", spreadsheetId);
  }
  ensureAlertSheet_(spreadsheetId);
  MailApp.getRemainingDailyQuota();

  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === "sendDailyReminder")
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger("sendDailyReminder")
    .timeBased()
    .atHour(10)
    .nearMinute(30)
    .everyDays(1)
    .create();

  Logger.log("Cloud alert spreadsheet: https://docs.google.com/spreadsheets/d/" + spreadsheetId);
  Logger.log("SYNC_TOKEN (copy into the desktop app): " + token);
  Logger.log("Set the Apps Script project timezone to your local timezone before relying on the schedule.");
}

function doPost(event) {
  try {
    const payload = JSON.parse(event.postData.contents);
    const expectedToken = PropertiesService.getScriptProperties().getProperty("SYNC_TOKEN");
    if (!expectedToken || typeof payload.token !== "string" || payload.token !== expectedToken) {
      return jsonResponse_({ ok: false, error: "Unauthorized sync request." });
    }

    if (!Array.isArray(payload.alerts) || payload.alerts.length > 5000) {
      return jsonResponse_({ ok: false, error: "Invalid alert snapshot." });
    }
    const recipient = typeof payload.recipient === "string" ? payload.recipient.trim() : "";
    if (recipient && !isValidEmail_(recipient)) {
      return jsonResponse_({ ok: false, error: "Invalid recipient email address." });
    }
    const rows = payload.alerts.map(normalizeAlert_);
    const spreadsheetId = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
    if (!spreadsheetId) {
      return jsonResponse_({ ok: false, error: "Run setup() in Apps Script before syncing." });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sheet = ensureAlertSheet_(spreadsheetId);
      sheet.clearContents();
      sheet.getRange(1, 1, 1, ALERT_HEADERS.length).setValues([ALERT_HEADERS]);
      if (rows.length) sheet.getRange(2, 1, rows.length, ALERT_HEADERS.length).setValues(rows);
      PropertiesService.getScriptProperties().setProperty("RECIPIENT", recipient);
      PropertiesService.getScriptProperties().setProperty("LAST_SYNC", new Date().toISOString());
    } finally {
      lock.releaseLock();
    }

    return jsonResponse_({ ok: true, alerts: rows.length });
  } catch (error) {
    console.error("Alert sync failed", error);
    return jsonResponse_({ ok: false, error: "Alert sync failed. Check the Apps Script execution log." });
  }
}

function sendDailyReminder() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const recipient = properties.getProperty("RECIPIENT") || "";
    if (!recipient || !isValidEmail_(recipient)) {
      console.log("Skipping daily alert email: no valid recipient is configured.");
      return;
    }

    const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    if (properties.getProperty("LAST_SENT_DATE") === today) return;

    const spreadsheetId = properties.getProperty("SPREADSHEET_ID");
    if (!spreadsheetId) throw new Error("Run setup() before sending reminders.");
    const sheet = ensureAlertSheet_(spreadsheetId);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      console.log("Skipping daily alert email: inventory has no active alerts.");
      return;
    }

    const rows = sheet.getRange(2, 1, lastRow - 1, ALERT_HEADERS.length).getValues();
    const alerts = rows.filter((row) => ALERT_TYPES.indexOf(row[0]) !== -1);
    if (!alerts.length) {
      console.log("Skipping daily alert email: inventory has no active alerts.");
      return;
    }

    const counts = { expired: 0, expiring: 0, low: 0, forecast: 0 };
    alerts.forEach((alert) => counts[alert[0]]++);
    const dateLabel = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "EEE, MMM d, yyyy");
    const subject = "Inventory attention summary: " + alerts.length + (alerts.length === 1 ? " alert" : " alerts") + " to review";
    const text = [
      "DAILY INVENTORY ATTENTION SUMMARY",
      "Report date: " + dateLabel,
      "Expired: " + counts.expired + " | Expiring soon: " + counts.expiring +
        " | Low stock: " + counts.low + " | Forecast risk: " + counts.forecast,
      "",
      "ALERT DETAILS",
    ].concat(alerts.map(formatAlertText_)).concat([
      "",
      "Open Procurement Monitoring and review Alerts & insights.",
    ]).join("\n");
    const html = formatAlertHtml_(alerts, counts, dateLabel);

    GmailApp.sendEmail(recipient, subject, text, { htmlBody: html });
    properties.setProperty("LAST_SENT_DATE", today);
    console.log("Daily inventory reminder sent to " + recipient + ".");
  } finally {
    lock.releaseLock();
  }
}

function normalizeAlert_(alert) {
  if (!alert || ALERT_TYPES.indexOf(alert.type) === -1 ||
      typeof alert.productName !== "string" || !alert.productName.trim()) {
    throw new Error("Invalid alert record.");
  }
  return [
    alert.type,
    cleanText_(alert.productName, 120),
    cleanText_(alert.batchCode, 80),
    cleanText_(alert.expiryDate, 10),
    finiteNumber_(alert.daysUntilExpiry),
    finiteNumber_(alert.quantity),
    cleanText_(alert.unit, 30),
    finiteNumber_(alert.atRisk),
    finiteNumber_(alert.reorderLevel),
  ];
}

function formatAlertText_(alert) {
  const type = {
    expired: "EXPIRED",
    expiring: "EXPIRING SOON",
    low: "LOW STOCK",
    forecast: "FORECAST RISK",
  }[alert[0]];
  const details = [];
  if (alert[2]) details.push("Batch " + alert[2]);
  if (alert[3]) details.push("Expiry: " + alert[3]);
  if (alert[4] !== "") details.push(expiryStatus_(alert[0], alert[4]));
  if (alert[5] !== "") details.push("Remaining: " + alert[5] + (alert[6] ? " " + alert[6] : ""));
  if (alert[7] !== "") details.push("At risk: ~" + alert[7] + (alert[6] ? " " + alert[6] : ""));
  if (alert[8] !== "") details.push("Reorder at: " + alert[8]);
  return "- " + type + ": " + alert[1] + (details.length ? " | " + details.join(" | ") : "");
}

function formatAlertHtml_(alerts, counts, dateLabel) {
  const rows = alerts.map((alert) => {
    const detail = formatAlertText_(alert).slice(2);
    return "<tr><td style=\"padding:9px;border-bottom:1px solid #e8eee8\">" +
      escapeHtml_(detail) + "</td></tr>";
  }).join("");
  return "<div style=\"font-family:Arial,sans-serif;color:#34483a;max-width:680px\">" +
    "<p style=\"color:#78877c\">" + escapeHtml_(dateLabel) + "</p>" +
    "<h2>Daily inventory attention summary</h2>" +
    "<p>Expired: " + counts.expired + " · Expiring soon: " + counts.expiring +
    " · Low stock: " + counts.low + " · Forecast risk: " + counts.forecast + "</p>" +
    "<table style=\"width:100%;border-collapse:collapse\"><tbody>" + rows + "</tbody></table>" +
    "<p>Open Procurement Monitoring and review Alerts &amp; insights.</p></div>";
}

function expiryStatus_(type, days) {
  if (type === "expired") return "Expired " + Math.abs(days) + " days ago";
  if (type === "expiring") return days === 0 ? "Expires today" : "Expires in " + days + " days";
  return "";
}

function ensureAlertSheet_(spreadsheetId) {
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  let sheet = spreadsheet.getSheetByName("Alerts");
  if (!sheet) {
    const firstSheet = spreadsheet.getSheets()[0];
    if (firstSheet && firstSheet.getLastRow() === 0) {
      firstSheet.setName("Alerts");
      sheet = firstSheet;
    } else {
      sheet = spreadsheet.insertSheet("Alerts");
    }
  }
  return sheet;
}

function isValidEmail_(value) {
  return typeof value === "string" && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function cleanText_(value, maxLength) {
  return typeof value === "string" ? value.replace(/[\r\n]/g, " ").trim().slice(0, maxLength) : "";
}

function finiteNumber_(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function escapeHtml_(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

function jsonResponse_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
