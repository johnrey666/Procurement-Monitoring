import {
  date,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 140 }).notNull(),
  sku: varchar("sku", { length: 60 }).notNull().unique(),
  category: varchar("category", { length: 80 }).notNull(),
  unit: varchar("unit", { length: 30 }).notNull(),
  unitCost: doublePrecision("unit_cost").notNull().default(0),
  reorderLevel: doublePrecision("reorder_level").notNull().default(0),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const batches = pgTable("batches", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  batchCode: varchar("batch_code", { length: 80 }).notNull(),
  initialQuantity: doublePrecision("initial_quantity").notNull(),
  quantity: doublePrecision("quantity").notNull(),
  receivedDate: date("received_date").notNull(),
  expiryDate: date("expiry_date"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const movements = pgTable("movements", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  batchId: integer("batch_id").references(() => batches.id, { onDelete: "set null" }),
  type: varchar("type", { length: 20 }).notNull(),
  quantity: doublePrecision("quantity").notNull(),
  note: text("note"),
  happenedAt: timestamp("happened_at", { withTimezone: true }).notNull().defaultNow(),
});

export const inventorySettings = pgTable("inventory_settings", {
  id: integer("id").primaryKey().default(1),
  expiryAlertDays: integer("expiry_alert_days").notNull().default(30),
  email: text("email").notNull().default(""),
});
