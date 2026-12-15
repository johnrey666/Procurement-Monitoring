export type ProductStatus = "healthy" | "low" | "expiring" | "expired" | "attention";

export type SupplierOffer = {
  id: number;
  supplierId: number;
  supplierName: string;
  sku: string;
  unitCost: number; 
};

export type InventoryBatch = {
  id: number;
  batchCode: string;
  quantity: number;
  initialQuantity: number;
  receivedDate: string;
  expiryDate: string | null;
  daysUntilExpiry: number | null;
  atRisk: number;
  supplierId: number | null;
  supplierName: string | null;
  supplierSku: string | null;
  unitCost: number | null;
};

export type InventoryProduct = {
  id: number;
  name: string;
  sku: string;
  category: string;
  unit: string;
  unitCost: number;
  reorderLevel: number;
  image: string | null;
  quantity: number;
  averageMonthly: number;
  status: ProductStatus;
  nextExpiry: string | null;
  nextExpiryDays: number | null;
  batches: InventoryBatch[];
  supplierOffers: SupplierOffer[];
};

export type InventoryAlert = {
  id: string;
  type: "low" | "expiring" | "expired" | "forecast";
  productId: number;
  productName: string;
  image: string | null;
  unit: string;
  batchCode?: string;
  expiryDate?: string;
  daysUntilExpiry?: number;
  atRisk?: number;
  quantity: number;
  reorderLevel?: number;
};

export type InventoryMovement = {
  id: number;
  productId: number;
  productName: string;
  image: string | null;
  unit: string;
  type: string;
  quantity: number;
  batchCode: string | null;
  note: string | null;
  happenedAt: string;
  supplierId: number | null;
  supplierName: string | null;
};

export type MonthMovement = { label: string; received: number; used: number };

export type DashboardData = {
  products: InventoryProduct[];
  alerts: InventoryAlert[];
  movements: InventoryMovement[];
  monthly: MonthMovement[];
  settings: { expiryAlertDays: number; email: string };
  stats: {
    totalProducts: number;
    totalValue: number;
    lowStockCount: number;
    expiringBatchCount: number;
    attentionProductCount: number;
    forecastRiskProductCount: number;
    categoryCount: number;
    healthyCount: number;
    lowOnlyCount: number;
    expiringProductCount: number;
    receivedThisMonth: number;
    usedThisMonth: number;
  };
};
