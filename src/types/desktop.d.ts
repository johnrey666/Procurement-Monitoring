import type { InventoryAlert } from "../lib/types";

type DesktopExpiryAlert = Pick<InventoryAlert, "type" | "productName">;

declare global {
  interface Window {
    procurementDesktop?: {
      updateExpiryAlerts: (alerts: DesktopExpiryAlert[]) => void;
      onOpenAlerts: (callback: () => void) => () => void;
    };
  }
}

export {};
