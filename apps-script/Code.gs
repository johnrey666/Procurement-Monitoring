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

  function setup() {
    const properties = PropertiesService.getScriptProperties();
    let token = properties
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
    const dateLabel = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "EEEE, MMMM d, yyyy");
    const subject = "Inventory attention summary: " + alerts.length + (alerts.length === 1 ? " alert" : " alerts") + " to review";
    const text = [
      "DAILY INVENTORY ATTENTION SUMMARY",
      "Report date: " + dateLabel,
      "Alerts needing attention: " + alerts.length,
      "Expired: " + counts.expired + " | Expiring soon: " + counts.expiring +
        " | Low stock: " + counts.low + " | Forecast risk: " + counts.forecast,
      "",
      "BATCH DETAILS",
    ].concat(alerts.map(formatAlertText_)).concat([
      "",
      "Open Procurement Monitoring and review Alerts & insights.",
    ]).join("\n");
    const html = formatAlertHtml_(alerts, counts, dateLabel);

    // Reserve today's send before calling Gmail. This prevents concurrent or
    // retried trigger executions from sending the same reminder twice.
    properties.setProperty("LAST_SENT_DATE", today);
    GmailApp.sendEmail(recipient, subject, text, { htmlBody: html });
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
  const batch = alert[2] ? "Batch " + alert[2] : "Batch not recorded";
  const quantity = alert[5] !== "" && alert[6]
    ? alert[5] + " " + alert[6] + " remaining"
    : "Remaining quantity not recorded";
  return "- " + type + ": " + alert[1] +
    " | " + batch +
    " | " + expiryStatus_(alert[0], alert[4], alert[7], alert[8]) +
    " | Expiry: " + formatAlertDate_(alert[3]) +
    " | " + quantity;
}

function formatAlertHtml_(alerts, counts, dateLabel) {
  const rows = alerts.map((alert) => {
    const statusConfig = {
      expired: ["Expired", "background:#fff0ed;color:#a94f3e;"],
      expiring: ["Expiring soon", "background:#fff6e8;color:#9a6a20;"],
      low: ["Low stock", "background:#fff1ed;color:#b34d36;"],
      forecast: ["Forecast risk", "background:#eef4ff;color:#4d6598;"],
    }[alert[0]];
    const batch = alert[2]
      ? "<div style=\"margin-top:4px;font-size:12px;color:#78877c;\">Batch " + escapeHtml_(alert[2]) + "</div>"
      : "";
    const quantity = alert[5] !== "" && alert[6]
      ? escapeHtml_(alert[5] + " " + alert[6])
      : "&#8212;";
    return "<tr>" +
      "<td style=\"padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;\"><span style=\"display:inline-block;padding:5px 8px;border-radius:5px;font-size:11px;font-weight:bold;white-space:nowrap;" + statusConfig[1] + "\">" + statusConfig[0] + "</span></td>" +
      "<td style=\"padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:13px;font-weight:bold;color:#34483a;\">" + escapeHtml_(alert[1]) + batch + "</td>" +
      "<td style=\"padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:12px;color:#53675a;white-space:nowrap;\">" + escapeHtml_(formatAlertDate_(alert[3])) +
      "<div style=\"margin-top:4px;color:#89968c;\">" + escapeHtml_(expiryStatus_(alert[0], alert[4], alert[7], alert[8])) + "</div></td>" +
      "<td style=\"padding:13px 10px;border-bottom:1px solid #edf1ed;vertical-align:top;font-size:12px;color:#53675a;white-space:nowrap;\">" + quantity + "</td>" +
      "</tr>";
  }).join("");
  const content =
    "<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" style=\"margin:0 0 22px;border-collapse:separate;border-spacing:6px 0;\"><tr>" +
    summaryCard_("EXPIRED", counts.expired, "#fff2ef", "#a94f3e", "#713d34") +
    summaryCard_("EXPIRING SOON", counts.expiring, "#fff7e9", "#9a6a20", "#70572e") +
    summaryCard_("LOW STOCK", counts.low, "#fff1ed", "#b34d36", "#7f3d31") +
    summaryCard_("FORECAST RISK", counts.forecast, "#eef4ff", "#4d6598", "#465879") +
    "</tr></table>" +
    "<h2 style=\"margin:0 0 8px;font-size:15px;color:#34483a;\">Inventory alerts to review</h2>" +
    "<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" style=\"border-collapse:collapse;\"><thead><tr style=\"background:#f6f8f6;text-align:left;\">" +
    "<th style=\"padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;\">STATUS</th>" +
    "<th style=\"padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;\">ITEM / BATCH</th>" +
    "<th style=\"padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;\">EXPIRY</th>" +
    "<th style=\"padding:10px;font-size:10px;letter-spacing:.5px;color:#78877c;\">REMAINING</th>" +
    "</tr></thead><tbody>" + rows + "</tbody></table>";
  return emailHtmlShell_(alerts.length + (alerts.length === 1 ? " alert needs your attention" : " alerts need your attention"), dateLabel, content);
}

function expiryStatus_(type, days, atRisk, reorderLevel) {
  if (type === "low") {
    return reorderLevel !== "" ? "Low stock · reorder at " + reorderLevel : "Low stock";
  }
  if (type === "forecast") {
    return atRisk !== "" ? "Forecast risk · ~" + atRisk + " may expire unused" : "Forecast risk";
  }
  if (type === "expired") {
    if (days !== "" && days < 0) {
      const elapsed = Math.abs(days);
      return elapsed === 1 ? "Expired yesterday" : "Expired " + elapsed + " days ago";
    }
    return "Expired";
  }
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  if (days !== "") return "Expires in " + days + " days";
  return "";
}

function formatAlertDate_(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "Not recorded";
  const parts = value.split("-");
  const date = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  return Utilities.formatDate(date, "UTC", "MMM d, yyyy");
}

function summaryCard_(label, count, background, labelColor, countColor) {
  return "<td style=\"width:25%;padding:12px 10px;background:" + background + ";border-radius:8px;\">" +
    "<div style=\"font-size:11px;font-weight:bold;letter-spacing:.5px;color:" + labelColor + ";\">" + label + "</div>" +
    "<div style=\"margin-top:5px;font-size:22px;font-weight:bold;color:" + countColor + ";\">" + count + "</div></td>";
}

function emailHtmlShell_(title, dateLabel, content) {
  return "<!doctype html><html lang=\"en\"><body style=\"margin:0;padding:24px 12px;background:#f3f6f3;font-family:Arial,Helvetica,sans-serif;color:#29382f;\">" +
    "<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" style=\"border-collapse:collapse;\"><tr><td align=\"center\">" +
    "<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" style=\"max-width:680px;border-collapse:collapse;background:#ffffff;border:1px solid #e5ebe5;border-radius:12px;overflow:hidden;\">" +
    "<tr><td style=\"padding:22px 28px;background:#286449;color:#ffffff;\"><div style=\"font-size:11px;font-weight:bold;letter-spacing:1.4px;\">PROCUREMENT MONITORING</div>" +
    "<div style=\"margin-top:5px;font-size:13px;color:#d9eadf;\">Inventory email</div></td></tr>" +
    "<tr><td style=\"padding:28px 28px 8px;\"><div style=\"font-size:12px;color:#78877c;\">" + escapeHtml_(dateLabel) + "</div>" +
    "<h1 style=\"margin:8px 0 10px;font-size:24px;line-height:1.3;color:#26382c;\">" + escapeHtml_(title) + "</h1>" +
    "<p style=\"margin:0 0 22px;font-size:14px;line-height:1.6;color:#68776c;\">Here is your daily summary of inventory that needs attention.</p>" +
    content + "</td></tr>" +
    "<tr><td style=\"padding:18px 28px;border-top:1px solid #edf1ed;font-size:11px;line-height:1.6;color:#89968c;\">This message was sent by Procurement Monitoring. Review your inventory in the desktop app.</td></tr>" +
    "</table></td></tr></table></body></html>";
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
