import type { InventoryAlert } from "../lib/types";

type DesktopExpiryAlert = Pick<
  InventoryAlert,
  "type" | "productName" | "batchCode" | "expiryDate" | "daysUntilExpiry" | "atRisk" | "quantity" | "reorderLevel" | "unit"
>;
type DesktopEmailSenderStatus = { senderEmail: string; configured: boolean };

declare global {
  interface Window {
    procurementDesktop?: {
      updateExpiryAlerts: (alerts: DesktopExpiryAlert[], recipientEmail: string) => void;
      getEmailSenderStatus: () => Promise<DesktopEmailSenderStatus>;
      saveEmailSender: (senderEmail: string, appPassword: string) => Promise<DesktopEmailSenderStatus>;
      sendTestEmail: (recipientEmail: string) => Promise<boolean>;
      onOpenAlerts: (callback: () => void) => () => void;
    };
  }
}

export {};
