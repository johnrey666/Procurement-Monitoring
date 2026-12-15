"use client";

import type { Database } from "sql.js";
import { get, set } from "idb-keyval";
import { forecastBatchRisk } from "./expiry-forecast";
import { calculateAverageMonthlyUsage } from "./usage-average";
import type { DashboardData, InventoryAlert, InventoryBatch, InventoryProduct, MonthMovement, ProductStatus, SupplierOffer } from "./types";

const DB_KEY = "stockroom-local-sqlite-v1";
const DAY = 86_400_000;
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const todayString = () => new Date().toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();
const dateOffset = (days: number) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
};
const daysUntil = (date: string) => {
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((new Date(`${date}T00:00:00Z`).getTime() - today) / DAY);
};

type Row = Record<string, unknown>;
type ProductRow = { id: number; name: string; sku: string; category: string; unit: string; unit_cost: number; reorder_level: number; image: string | null };
type BatchRow = { id: number; product_id: number; batch_code: string; initial_quantity: number; quantity: number; received_date: string; expiry_date: string | null; supplier_id: number | null; supplier_sku: string | null; unit_cost: number | null };
type MovementRow = { id: number; product_id: number; batch_id: number | null; type: string; quantity: number; note: string | null; happened_at: string };
type SupplierOfferRow = { id: number; product_id: number; supplier_id: number; supplier_name: string; sku: string; unit_cost: number };
type SettingRow = { id: number; expiry_alert_days: number; email: string };

function compareBatchPriority(a: BatchRow, b: BatchRow) {
  if (a.expiry_date !== b.expiry_date) {
    if (!a.expiry_date) return 1;
    if (!b.expiry_date) return -1;
    const expiryOrder = a.expiry_date.localeCompare(b.expiry_date);
    if (expiryOrder) return expiryOrder;
  }
  return a.received_date.localeCompare(b.received_date) || a.id - b.id;
}

let sqlPromise: Promise<{ default: import("sql.js").InitSqlJsStatic }> | null = null;
let dbPromise: Promise<Database> | null = null;

function queryAll<T = Row>(db: Database, sql: string, values: unknown[] = []): T[] {
  const statement = db.prepare(sql);
  if (values.length) statement.bind(values as never[]);
  const rows: T[] = [];
  while (statement.step()) rows.push(statement.getAsObject() as unknown as T);
  statement.free();
  return rows;
}

function execute(db: Database, sql: string, values: unknown[] = []) {
  db.run(sql, values as never[]);
}

function lastId(db: Database) {
  const result = db.exec("SELECT last_insert_rowid() AS id");
  return Number(result[0]?.values[0]?.[0] ?? 0);
}

function ensureColumn(db: Database, table: string, column: string, definition: string) {
  const columns = queryAll<{ name: string }>(db, `PRAGMA table_info(${table})`);
  if (!columns.some((entry) => entry.name === column)) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function initialize(db: Database) {
  db.run("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      unit TEXT NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0,
      reorder_level REAL NOT NULL DEFAULT 0,
      image TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS suppliers_name_unique ON suppliers(name COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS product_suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      sku TEXT NOT NULL,
      unit_cost REAL NOT NULL,
      UNIQUE(product_id, supplier_id)
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      batch_code TEXT NOT NULL,
      initial_quantity REAL NOT NULL,
      quantity REAL NOT NULL,
      received_date TEXT NOT NULL,
      expiry_date TEXT,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      supplier_sku TEXT,
      unit_cost REAL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      quantity REAL NOT NULL,
      note TEXT,
      happened_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      expiry_alert_days INTEGER NOT NULL DEFAULT 30,
      email TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO settings (id, expiry_alert_days) VALUES (1, 30);
  `);
  ensureColumn(db, "batches", "supplier_id", "INTEGER REFERENCES suppliers(id) ON DELETE SET NULL");
  ensureColumn(db, "batches", "supplier_sku", "TEXT");
  ensureColumn(db, "batches", "unit_cost", "REAL");
  ensureColumn(db, "settings", "email", "TEXT NOT NULL DEFAULT ''");
}

async function persist(db: Database) {
  const bytes = db.export();
  await set(DB_KEY, bytes);
}

export async function openLocalDatabase(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = (async () => {
      if (!sqlPromise) sqlPromise = import("sql.js");
      const imported = await sqlPromise;
      const initSql = imported?.default;
      if (!initSql) throw new Error("SQLite could not be loaded on this device.");
      const saved = await get<unknown>(DB_KEY);
      let bytes: Uint8Array | undefined;
      if (saved instanceof Uint8Array) bytes = saved;
      else if (saved instanceof ArrayBuffer) bytes = new Uint8Array(saved);
      const sql = await initSql({ locateFile: () => "/sql/sql-wasm.wasm" });
      const database = bytes ? new sql.Database(bytes) : new sql.Database();
      const schemaVersion = queryAll<{ user_version: number }>(database, "PRAGMA user_version")[0]?.user_version ?? 0;
      initialize(database);
      if (!bytes || schemaVersion < 1) {
        database.run("PRAGMA user_version = 1");
        await persist(database);
      }
      return database;
    })().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

function computeDashboard(db: Database): DashboardData {
  const allProducts = queryAll<ProductRow>(db, "SELECT * FROM products ORDER BY id ASC");
  const allBatches = queryAll<BatchRow>(db, "SELECT * FROM batches ORDER BY received_date ASC, id ASC");
  const allMovements = queryAll<MovementRow>(db, "SELECT * FROM movements ORDER BY happened_at DESC, id DESC");
  const supplierNameLookup = new Map(queryAll<{ id: number; name: string }>(db, "SELECT id, name FROM suppliers").map((supplier) => [supplier.id, supplier.name]));
  const supplierOffersByProduct = new Map<number, SupplierOffer[]>();
  for (const offer of queryAll<SupplierOfferRow>(db, "SELECT ps.id, ps.product_id, ps.supplier_id, s.name AS supplier_name, ps.sku, ps.unit_cost FROM product_suppliers ps JOIN suppliers s ON s.id = ps.supplier_id ORDER BY ps.id")) {
    const offers = supplierOffersByProduct.get(offer.product_id) ?? [];
    offers.push({ id: offer.id, supplierId: offer.supplier_id, supplierName: offer.supplier_name, sku: offer.sku, unitCost: offer.unit_cost });
    supplierOffersByProduct.set(offer.product_id, offers);
  }
  const settingRows = queryAll<SettingRow>(db, "SELECT * FROM settings WHERE id = 1 LIMIT 1");
  const expiryAlertDays = settingRows[0]?.expiry_alert_days ?? 30;
  const email = settingRows[0]?.email ?? "";
  const now = Date.now();
  const alerts: InventoryAlert[] = [];

  const products: InventoryProduct[] = allProducts.map((product) => {
    const supplierOffers = supplierOffersByProduct.get(product.id) ?? [];
    const productBatches = allBatches.filter((batch) => batch.product_id === product.id && batch.quantity > 0.000001).sort(compareBatchPriority);
    const quantity = round(productBatches.reduce((sum, batch) => sum + batch.quantity, 0));
    const stockValue = productBatches.reduce((sum, batch) => sum + batch.quantity * (batch.unit_cost ?? product.unit_cost), 0);
    const supplierSkus = Array.from(new Set(supplierOffers.map((offer) => offer.sku)));
    const displaySku = supplierSkus.length > 1 ? "Varies by supplier" : supplierSkus[0] ?? product.sku;
    const averageMonthly = round(calculateAverageMonthlyUsage(allMovements, product.id, now));
    const riskByBatch = forecastBatchRisk(
      productBatches.map((batch) => ({
        id: batch.id,
        quantity: batch.quantity,
        daysUntilExpiry: batch.expiry_date ? daysUntil(batch.expiry_date) : null,
      })),
      averageMonthly,
    );
    const batches: InventoryBatch[] = productBatches.map((batch) => {
      const days = batch.expiry_date ? daysUntil(batch.expiry_date) : null;
      const atRisk = round(riskByBatch.get(batch.id) ?? 0);
      const withinAlertWindow = days !== null && days <= expiryAlertDays;
      if (days !== null && (withinAlertWindow || (averageMonthly > 0 && atRisk > 0))) {
        alerts.push({
          id: `expiry-${batch.id}`,
          type: days < 0 ? "expired" : withinAlertWindow ? "expiring" : "forecast",
          productId: product.id,
          productName: product.name,
          image: product.image,
          unit: product.unit,
          batchCode: batch.batch_code,
          expiryDate: batch.expiry_date!,
          daysUntilExpiry: days,
          atRisk,
          quantity: round(batch.quantity),
        });
      }
      return {
        id: batch.id,
        batchCode: batch.batch_code,
        quantity: round(batch.quantity),
        initialQuantity: round(batch.initial_quantity),
        receivedDate: batch.received_date,
        expiryDate: batch.expiry_date,
        daysUntilExpiry: days,
        atRisk,
        supplierId: batch.supplier_id,
        supplierName: batch.supplier_id === null ? null : supplierNameLookup.get(batch.supplier_id) ?? null,
        supplierSku: batch.supplier_sku,
        unitCost: batch.unit_cost,
      };
    });
    const expired = batches.some((batch) => batch.daysUntilExpiry !== null && batch.daysUntilExpiry < 0);
    const expiring = batches.some((batch) => batch.daysUntilExpiry !== null && batch.daysUntilExpiry <= expiryAlertDays);
    const forecastRisk = averageMonthly > 0 && batches.some((batch) => batch.daysUntilExpiry !== null && batch.daysUntilExpiry > expiryAlertDays && batch.atRisk > 0);
    const low = quantity <= product.reorder_level;
    if (low) alerts.push({ id: `low-${product.id}`, type: "low", productId: product.id, productName: product.name, image: product.image, unit: product.unit, quantity, reorderLevel: product.reorder_level });
    const nextExpiry = batches.filter((batch) => batch.expiryDate).sort((a, b) => a.expiryDate!.localeCompare(b.expiryDate!))[0];
    const status: ProductStatus = expired ? "expired" : expiring ? "expiring" : forecastRisk ? "attention" : low ? "low" : "healthy";
    return {
      id: product.id,
      name: product.name,
      sku: displaySku,
      category: product.category,
      unit: product.unit,
      unitCost: quantity > 0 ? stockValue / quantity : supplierOffers[0]?.unitCost ?? product.unit_cost,
      reorderLevel: product.reorder_level,
      image: product.image,
      quantity,
      averageMonthly,
      status,
      nextExpiry: nextExpiry?.expiryDate ?? null,
      nextExpiryDays: nextExpiry?.daysUntilExpiry ?? null,
      batches,
      supplierOffers,
    };
  });

  const rank: Record<InventoryAlert["type"], number> = { expired: 0, expiring: 1, forecast: 2, low: 3 };
  alerts.sort((a, b) => rank[a.type] - rank[b.type] || (a.daysUntilExpiry ?? 0) - (b.daysUntilExpiry ?? 0));

  const monthly: MonthMovement[] = Array.from({ length: 6 }, (_, index) => {
    const month = new Date(Date.UTC(nowDate().getUTCFullYear(), nowDate().getUTCMonth() - (5 - index), 1));
    const rows = allMovements.filter((movement) => {
      const time = new Date(movement.happened_at).getTime();
      const date = new Date(time);
      return date.getUTCFullYear() === month.getUTCFullYear() && date.getUTCMonth() === month.getUTCMonth() && time <= now;
    });
    return {
      label: month.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
      received: round(rows.filter((row) => row.type === "received").reduce((sum, row) => sum + row.quantity, 0)),
      used: round(rows.filter((row) => row.type === "used").reduce((sum, row) => sum + row.quantity, 0)),
    };
  });

  const productLookup = new Map(allProducts.map((product) => [product.id, product]));
  const batchLookup = new Map(allBatches.map((batch) => [batch.id, batch]));
  const movements = allMovements.map((movement) => {
    const product = productLookup.get(movement.product_id);
    const batch = movement.batch_id === null ? undefined : batchLookup.get(movement.batch_id);
    return {
      id: movement.id,
      productId: movement.product_id,
      productName: product?.name ?? "Removed product",
      image: product?.image ?? null,
      unit: product?.unit ?? "",
      type: movement.type,
      quantity: round(movement.quantity),
      batchCode: batch?.batch_code ?? null,
      note: movement.note,
      happenedAt: movement.happened_at,
      supplierId: batch?.supplier_id ?? null,
      supplierName: batch?.supplier_id == null ? null : supplierNameLookup.get(batch.supplier_id) ?? null,
    };
  });

  return {
    products,
    alerts,
    movements,
    monthly,
    settings: { expiryAlertDays, email },
    stats: {
      totalProducts: products.length,
      totalValue: round(products.reduce((sum, product) => sum + product.quantity * product.unitCost, 0)),
      lowStockCount: products.filter((product) => product.quantity <= product.reorderLevel).length,
      expiringBatchCount: alerts.filter((alert) => alert.type === "expired" || alert.type === "expiring").length,
      attentionProductCount: new Set(alerts.map((alert) => alert.productId)).size,
      forecastRiskProductCount: products.filter((product) => product.status === "attention").length,
      categoryCount: new Set(products.map((product) => product.category)).size,
      healthyCount: products.filter((product) => product.status === "healthy").length,
      lowOnlyCount: products.filter((product) => product.status === "low").length,
      expiringProductCount: products.filter((product) => product.status === "expired" || product.status === "expiring").length,
      receivedThisMonth: monthly[5]?.received ?? 0,
      usedThisMonth: monthly[5]?.used ?? 0,
    },
  };
}

function nowDate() {
  return new Date();
}

function text(value: unknown, name: string, max = 140) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required.`);
  if (value.trim().length > max) throw new Error(`${name} is too long.`);
  return value.trim();
}

function positive(value: unknown, name: string, allowZero = false) {
  if (value === "" || value === null || value === undefined) throw new Error(`${name} is required.`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (!allowZero && number === 0) || number > 10_000_000) throw new Error(`${name} must be ${allowZero ? "zero or greater" : "greater than zero"}.`);
  const rounded = round(number);
  if (!allowZero && rounded <= 0) throw new Error(`${name} must be at least 0.01.`);
  return rounded;
}

function validDate(value: unknown, name: string, optional = false): string | null {
  if ((value === "" || value === null || value === undefined) && optional) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`Please enter a valid ${name.toLowerCase()}.`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error(`Please enter a valid ${name.toLowerCase()}.`);
  return value;
}

function productId(value: unknown) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Please select a product.");
  return id;
}

function batchCode(value: unknown) {
  if (typeof value === "string" && value.trim()) return text(value, "Batch number", 80);
  return `B-${todayString().replaceAll("-", "")}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function checkDates(receivedDate: string, expiryDate: string | null) {
  if (receivedDate > todayString()) throw new Error("Received date cannot be in the future.");
  if (expiryDate && expiryDate < receivedDate) throw new Error("Expiry date cannot be before the received date.");
}

function addSupplierOffer(db: Database, productId: number, input: Record<string, unknown>) {
  const supplierName = text(input.supplierName, "Supplier name", 120);
  const sku = text(input.supplierSku, "Product SKU", 60).toUpperCase();
  const unitCost = positive(input.supplierUnitCost, "Supplier unit cost", true);
  let supplier = queryAll<{ id: number; name: string }>(db, "SELECT id, name FROM suppliers WHERE name = ? COLLATE NOCASE LIMIT 1", [supplierName])[0];
  if (!supplier) {
    execute(db, "INSERT INTO suppliers (name) VALUES (?)", [supplierName]);
    supplier = { id: lastId(db), name: supplierName };
  }
  const existing = queryAll<{ id: number }>(db, "SELECT id FROM product_suppliers WHERE product_id = ? AND supplier_id = ? LIMIT 1", [productId, supplier.id])[0];
  if (existing) {
    execute(db, "UPDATE product_suppliers SET sku = ?, unit_cost = ? WHERE id = ?", [sku, unitCost, existing.id]);
    return { id: existing.id, supplierId: supplier.id, supplierName: supplier.name, sku, unitCost };
  }
  execute(db, "INSERT INTO product_suppliers (product_id, supplier_id, sku, unit_cost) VALUES (?, ?, ?, ?)", [productId, supplier.id, sku, unitCost]);
  return { id: lastId(db), supplierId: supplier.id, supplierName: supplier.name, sku, unitCost };
}

function hasSupplierOfferInput(input: Record<string, unknown>) {
  return [input.supplierName, input.supplierSku, input.supplierUnitCost].some((value) => value !== null && value !== undefined && String(value).trim() !== "");
}

function getExpiryDate(input: Record<string, unknown>) {
  if (input.noExpiryDate === "on" || input.noExpiryDate === true) return null;
  return validDate(input.expiryDate, "Expiry date")!;
}

export async function loadLocalDashboard(): Promise<DashboardData> {
  const db = await openLocalDatabase();
  return computeDashboard(db);
}

export async function performLocalAction(input: Record<string, unknown>): Promise<DashboardData> {
  const db = await openLocalDatabase();
  let committed = false;
  db.run("BEGIN");
  try {
    const action = input.action;
    if (action === "create-product") {
      const name = text(input.name, "Product name");
      const category = text(input.category, "Category", 80);
      const unit = text(input.unit, "Unit", 30);
      const reorderLevel = positive(input.reorderLevel ?? 0, "Reorder level", true);
      const initialQuantity = positive(input.quantity === "" ? 0 : input.quantity ?? 0, "Starting quantity", true);
      const receivedDate = validDate(input.receivedDate || todayString(), "Received date")!;
      const expiryDate = getExpiryDate(input);
      checkDates(receivedDate, expiryDate);
      const internalSku = `LOCAL-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
      execute(db, "INSERT INTO products (name, sku, category, unit, unit_cost, reorder_level, image, created_at) VALUES (?, ?, ?, ?, 0, ?, NULL, ?)", [name, internalSku, category, unit, reorderLevel, nowIso()]);
      const productRef = lastId(db);
      const supplierOffer = addSupplierOffer(db, productRef, input);
      execute(db, "UPDATE products SET unit_cost = ? WHERE id = ?", [supplierOffer.unitCost, productRef]);
      if (initialQuantity > 0) {
        execute(db, "INSERT INTO batches (product_id, batch_code, initial_quantity, quantity, received_date, expiry_date, supplier_id, supplier_sku, unit_cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [productRef, batchCode(input.batchCode), initialQuantity, initialQuantity, receivedDate, expiryDate, supplierOffer.supplierId, supplierOffer.sku, supplierOffer.unitCost, nowIso()]);
        execute(db, "INSERT INTO movements (product_id, batch_id, type, quantity, note, happened_at) VALUES (?, ?, 'received', ?, ?, ?)", [productRef, lastId(db), initialQuantity, "Opening stock", nowIso()]);
      }
    } else if (action === "update-product") {
      const id = productId(input.productId);
      const name = text(input.name, "Product name");
      const category = text(input.category, "Category", 80);
      const unit = text(input.unit, "Unit", 30);
      const reorderLevel = positive(input.reorderLevel ?? 0, "Reorder level", true);
      if (!queryAll(db, "SELECT id FROM products WHERE id = ? LIMIT 1", [id]).length) throw new Error("Product not found.");
      execute(db, "UPDATE products SET name = ?, category = ?, unit = ?, reorder_level = ? WHERE id = ?", [name, category, unit, reorderLevel, id]);
      if (hasSupplierOfferInput(input)) addSupplierOffer(db, id, input);
    } else if (action === "delete-product") {
      const id = productId(input.productId);
      execute(db, "DELETE FROM movements WHERE product_id = ?", [id]);
      execute(db, "DELETE FROM batches WHERE product_id = ?", [id]);
      execute(db, "DELETE FROM products WHERE id = ?", [id]);
    } else if (action === "clear-all") {
      execute(db, "DELETE FROM movements");
      execute(db, "DELETE FROM batches");
      execute(db, "DELETE FROM products");
    } else if (action === "receive") {
      const id = productId(input.productId);
      const quantity = positive(input.quantity, "Quantity");
      const receivedDate = validDate(input.receivedDate || todayString(), "Received date")!;
      const expiryDate = getExpiryDate(input);
      checkDates(receivedDate, expiryDate);
      if (!queryAll(db, "SELECT id FROM products WHERE id = ? LIMIT 1", [id]).length) throw new Error("Product not found.");
      const offerId = productId(input.supplierOfferId);
      const supplierOffer = queryAll<{ supplier_id: number; sku: string; unit_cost: number }>(db, "SELECT supplier_id, sku, unit_cost FROM product_suppliers WHERE id = ? AND product_id = ? LIMIT 1", [offerId, id])[0];
      if (!supplierOffer) throw new Error("Please choose a supplier associated with this product.");
      execute(db, "INSERT INTO batches (product_id, batch_code, initial_quantity, quantity, received_date, expiry_date, supplier_id, supplier_sku, unit_cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [id, batchCode(input.batchCode), quantity, quantity, receivedDate, expiryDate, supplierOffer.supplier_id, supplierOffer.sku, supplierOffer.unit_cost, nowIso()]);
      const batchRef = lastId(db);
      const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 300) : "Stock received";
      execute(db, "INSERT INTO movements (product_id, batch_id, type, quantity, note, happened_at) VALUES (?, ?, 'received', ?, ?, ?)", [id, batchRef, quantity, note, nowIso()]);
    } else if (action === "use") {
      const id = productId(input.productId);
      const quantity = positive(input.quantity, "Quantity");
      const discarded = input.discard === "on" || input.discard === true;
      const note = discarded
        ? text(input.note, "Note", 300)
        : typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 300) : "Stock used";
      const product = queryAll<{ unit: string }>(db, "SELECT unit FROM products WHERE id = ? LIMIT 1", [id])[0];
      if (!product) throw new Error("Product not found.");
      const available = queryAll<BatchRow>(db, "SELECT * FROM batches WHERE product_id = ? AND quantity > 0", [id]).sort(compareBatchPriority);
      const total = round(available.reduce((sum, batch) => sum + batch.quantity, 0));
      if (quantity > total + 0.000001) throw new Error(`Not enough stock. Only ${total} ${product.unit} available.`);
      let remaining = quantity;
      for (const batch of available) {
        if (remaining <= 0.000001) break;
        if (!discarded && batch.expiry_date && batch.expiry_date < todayString()) throw new Error(`Batch ${batch.batch_code} has expired. Discard it from the batch details before recording usage.`);
        const used = round(Math.min(batch.quantity, remaining));
        execute(db, "UPDATE batches SET quantity = ? WHERE id = ?", [round(batch.quantity - used), batch.id]);
        execute(db, "INSERT INTO movements (product_id, batch_id, type, quantity, note, happened_at) VALUES (?, ?, ?, ?, ?, ?)", [id, batch.id, discarded ? "discarded" : "used", used, note, nowIso()]);
        remaining = round(remaining - used);
      }
    } else if (action === "discard") {
      const id = productId(input.productId);
      const batchId = productId(input.batchId);
      const batch = queryAll<BatchRow>(db, "SELECT * FROM batches WHERE id = ? AND product_id = ? LIMIT 1", [batchId, id])[0];
      if (!batch || batch.quantity <= 0) throw new Error("Batch not found or already empty.");
      if (!batch.expiry_date || batch.expiry_date >= todayString()) throw new Error("Only expired batches can be discarded here.");
      execute(db, "UPDATE batches SET quantity = 0 WHERE id = ?", [batchId]);
      execute(db, "INSERT INTO movements (product_id, batch_id, type, quantity, note, happened_at) VALUES (?, ?, 'discarded', ?, ?, ?)", [id, batchId, batch.quantity, "Expired stock discarded", nowIso()]);
    } else if (action === "settings") {
      const days = Number(input.expiryAlertDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("Alert window must be between 1 and 365 days.");
      const email = typeof input.email === "string" ? input.email.trim() : "";
      if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        throw new Error("Enter a valid email address.");
      }
      execute(db, "UPDATE settings SET expiry_alert_days = ?, email = ? WHERE id = 1", [days, email]);
    } else {
      throw new Error("Unknown action.");
    }
    db.run("COMMIT");
    committed = true;
    await persist(db);
    return computeDashboard(db);
  } catch (error) {
    if (!committed) db.run("ROLLBACK");
    throw error;
  }
}

export async function exportDatabaseFile(): Promise<Blob> {
  const db = await openLocalDatabase();
  const bytes = db.export().slice();
  return new Blob([bytes.buffer as ArrayBuffer], { type: "application/x-sqlite3" });
}
