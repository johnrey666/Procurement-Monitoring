import type { InventoryAlert } from "../lib/types";

type DesktopExpiryAlert = Pick<
  InventoryAlert,
  "type" | "productName" | "batchCode" | "expiryDate" | "daysUntilExpiry" | "atRisk" | "quantity" | "reorderLevel" | "unit"
>;
type DesktopEmailSenderStatus = { senderEmail: string; configured: boolean };
type DesktopCloudReminderStatus = { scriptUrl: string; configured: boolean };
type DesktopCloudReminderSyncResult = { ok: true; alerts: number };

declare global {
  interface Window {
    procurementDesktop?: {
      updateExpiryAlerts: (alerts: DesktopExpiryAlert[], recipientEmail: string) => void;
      getEmailSenderStatus: () => Promise<DesktopEmailSenderStatus>;
      saveEmailSender: (senderEmail: string, appPassword: string) => Promise<DesktopEmailSenderStatus>;
      sendTestEmail: (recipientEmail: string) => Promise<boolean>;
      getCloudReminderStatus: () => Promise<DesktopCloudReminderStatus>;
      configureCloudReminders: (scriptUrl: string, token: string) => Promise<DesktopCloudReminderStatus>;
      syncCloudReminderData: (alerts: DesktopExpiryAlert[], recipientEmail: string) => Promise<DesktopCloudReminderSyncResult>;
      disableCloudReminders: () => Promise<boolean>;
      onOpenAlerts: (callback: () => void) => () => void;
    };
  }
}

export {};
