import type { DashboardData, MonthMovement } from "./types";

export function emptyMonthly(): MonthMovement[] {
  const now = new Date();
  return Array.from({ length: 6 }, (_, index) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (5 - index), 1));
    return {
      label: month.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
      received: 0,
      used: 0,
    };
  });
}

export function emptyDashboard(): DashboardData {
  return {
    products: [],
    alerts: [],
    movements: [],
    monthly: emptyMonthly(),
    settings: { expiryAlertDays: 30, email: "" },
    stats: {
      totalProducts: 0,
      totalValue: 0,
      lowStockCount: 0,
      expiringBatchCount: 0,
      attentionProductCount: 0,
      forecastRiskProductCount: 0,
      categoryCount: 0, 
      healthyCount: 0,
      lowOnlyCount: 0,
      expiringProductCount: 0,
      receivedThisMonth: 0,
      usedThisMonth: 0,
    },
  };
}
