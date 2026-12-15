"use client";

import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  ChevronRight,
  Clock3,
  Info,
  MoreHorizontal,
  Package,
  PackageCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { DashboardData, InventoryAlert, InventoryMovement, InventoryProduct, MonthMovement, ProductStatus } from "@/lib/types";

export const number = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
export const money = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
export function dateLabel(value: string | null, includeYear = false) {
  if (!value) return "No expiry";
  return new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(includeYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}
export function expiryLabel(days: number | null) {
  if (days === null) return "No expiry";
  if (days < 0) return `Expired ${Math.abs(days)}d ago`;
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `In ${days} days`;
}
export function activityDateTime(value: string) {
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function ProductImage({ product, size = "normal" }: { product: { image: string | null; name?: string; productName?: string }; size?: "normal" | "small" | "large" }) {
  return <span className={`product-image product-image--${size}`}>{product.image ? <img src={product.image} alt="" /> : <Package size={size === "large" ? 23 : 17} strokeWidth={1.7} />}</span>;
}

export function StatusPill({ status }: { status: ProductStatus }) {
  const label = { healthy: "In stock", low: "Low stock", expiring: "Expiring soon", expired: "Expired", attention: "Needs attention" }[status];
  const styleStatus = status === "attention" ? "expiring" : status;
  return <span className={`status-pill status-${styleStatus}`}><span className="status-dot" />{label}</span>;
}

export function MetricCard({ title, value, detail, icon: Icon, tone, onClick }: { title: string; value: string | number; detail: string; icon: LucideIcon; tone: string; onClick?: () => void }) {
  const content = <><div className="metric-top"><span>{title}</span><span className={`metric-icon metric-icon--${tone}`}><Icon size={18} strokeWidth={1.8} /></span></div><div className="metric-value">{value}</div><div className="metric-detail"><span className={`metric-detail-dot metric-detail-dot--${tone}`} />{detail}</div></>;
  return onClick ? <button className="metric-card metric-card--button" onClick={onClick}>{content}</button> : <div className="metric-card">{content}</div>;
}

export function MovementChart({
  monthly,
  onViewActivity,
  productFilter,
  productFilterOptions,
  onProductFilterChange,
}: {
  monthly: MonthMovement[];
  onViewActivity: () => void;
  productFilter?: string;
  productFilterOptions?: Array<{ value: string; label: string }>;
  onProductFilterChange?: (value: string) => void;
}) {
  const max = Math.max(100, ...monthly.flatMap((month) => [month.received, month.used]));
  const interval = Math.max(50, Math.ceil(max / 4 / 50) * 50);
  const ceiling = interval * 4;
  const base = 153;
  const top = 16;
  const chartHeight = base - top;
  const xStart = 72;
  const groupWidth = 93;
  return <section className="panel chart-card">
    <div className="panel-heading chart-heading">
      <div><div className="heading-with-icon"><h2>Stock movement</h2><span className="info-icon" title="Quantities received and used each month"><Info size={14} /></span></div><p>See how your stock is moving over time</p></div>
      <div className="chart-heading-controls">
        {productFilterOptions && onProductFilterChange && (
          <select
            className="chart-product-filter"
            aria-label="Filter stock movement by product"
            value={productFilter}
            onChange={(event) => onProductFilterChange(event.target.value)}
          >
            {productFilterOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        )}
        <span className="period-pill"><Clock3 size={13} /> Last 6 months</span>
      </div>
    </div>
    <div className="chart-legend"><span><i className="legend-dot received-dot" />Stock received</span><span><i className="legend-dot used-dot" />Stock used</span><button onClick={onViewActivity}>View activity <ArrowRight size={13} /></button></div>
    <div className="chart-wrap">
      <svg viewBox="0 0 660 188" role="img" aria-label="Bar chart of stock received and used over the last six months" preserveAspectRatio="none">
        {[0, 1, 2, 3, 4].map((step) => {
          const y = base - (step / 4) * chartHeight;
          return <g key={step}><line x1="42" x2="650" y1={y} y2={y} stroke="#edf0ec" strokeDasharray={step === 0 ? undefined : "3 4"} /><text x="31" y={y + 4} textAnchor="end" className="chart-axis">{number(interval * step)}</text></g>;
        })}
        {monthly.map((month, index) => {
          const x = xStart + index * groupWidth;
          const receivedHeight = Math.max(month.received > 0 ? 2 : 0, (month.received / ceiling) * chartHeight);
          const usedHeight = Math.max(month.used > 0 ? 2 : 0, (month.used / ceiling) * chartHeight);
          return <g key={`${month.label}-${index}`}>
            <rect x={x} y={base - receivedHeight} width="22" height={receivedHeight} rx="4" fill="#2c7054"><title>{`${month.label}: ${number(month.received)} received`}</title></rect>
            <rect x={x + 27} y={base - usedHeight} width="22" height={usedHeight} rx="4" fill="#bdd9c9"><title>{`${month.label}: ${number(month.used)} used`}</title></rect>
            <text x={x + 24} y="178" textAnchor="middle" className="chart-month">{month.label}</text>
          </g>;
        })}
      </svg>
    </div>
    <div className="chart-caption">Quantities across all product units <span>•</span> Updated with every movement</div>
  </section>;
}

export function StockHealth({ stats, onAlerts }: { stats: DashboardData["stats"]; onAlerts: () => void }) {
  const total = stats.totalProducts;
  const healthy = total ? (stats.healthyCount / total) * 100 : 0;
  const lowEnd = total ? healthy + (stats.lowOnlyCount / total) * 100 : 0;
  const expiringEnd = total ? lowEnd + (stats.expiringProductCount / total) * 100 : 0;
  const background = total ? `conic-gradient(#4c9675 0% ${healthy}%, #e8b660 ${healthy}% ${lowEnd}%, #e5896b ${lowEnd}% ${expiringEnd}%, #d48f76 ${expiringEnd}% 100%)` : "#edf1ed";
  return <section className="panel health-card">
    <div className="panel-heading"><div><h2>Stock health</h2><p>A little pulse check on your inventory</p></div><span className="info-icon" title="Each product is counted once: expiry, forecasted waste, low stock, then healthy"><Info size={15} /></span></div>
    <div className="health-content">
      <div className="donut" style={{ background }}><div className="donut-hole"><strong>{total}</strong><span>products</span></div></div>
      <div className="health-legend">
        <div><span><i className="legend-dot health-good" />Healthy</span><strong>{stats.healthyCount}</strong></div>
        <div><span><i className="legend-dot health-low" />Low stock</span><strong>{stats.lowOnlyCount}</strong></div>
        <div><span><i className="legend-dot health-expiring" />Expiring</span><strong>{stats.expiringProductCount}</strong></div>
        <div><span><i className="legend-dot health-attention" />Needs attention</span><strong>{stats.forecastRiskProductCount}</strong></div>
      </div>
    </div>
    <button className="health-footer" onClick={onAlerts}><span><span className="health-footer-icon"><AlertCircle size={14} /></span>{stats.attentionProductCount === 0 ? "Everything is looking good" : `${stats.attentionProductCount} products need attention`}</span><ArrowRight size={15} /></button>
  </section>;
}

export function InventoryTable({ products, totalCount, compact, onViewAll, onDetails, onAddProduct }: { products: InventoryProduct[]; totalCount: number; compact?: boolean; onViewAll?: () => void; onDetails: (id: number) => void; onAddProduct: () => void }) {
  return <section className={`panel inventory-panel ${compact ? "inventory-panel--compact" : ""}`}>
    <div className="panel-heading inventory-heading">
      <div><h2>{compact ? "Inventory overview" : "All products"} <span className="count-badge">{totalCount}</span></h2><p>{compact ? "A closer look at what's on your shelves" : "Manage your products and their stock levels"}</p></div>
      {compact && <button className="small-outline-button" onClick={onViewAll}>View all <ArrowRight size={14} /></button>}
    </div>
    <div className="table-scroll-hint">Swipe to see more <ArrowRight size={12} /></div><div className="table-scroll"><table className="inventory-table">
      <thead><tr><th>PRODUCT</th><th>IN STOCK</th><th>AVG. MONTHLY <span title="Usage in the last 12 calendar months divided by the number of months with recorded usage"><Info size={12} /></span></th><th>NEXT EXPIRY</th><th>STATUS</th><th aria-label="Actions" /></tr></thead>
      <tbody>{products.map((product) => {
        const progress = Math.min(100, Math.max(4, (product.quantity / Math.max(product.reorderLevel * 2, product.quantity, 1)) * 100));
        return <tr key={product.id}>
          <td><button className="product-cell" onClick={() => onDetails(product.id)}><ProductImage product={product} /><span className="product-name-wrap"><strong>{product.name}</strong><small>{product.sku} <span className="table-dot">·</span> {product.category}</small></span></button></td>
          <td><div className="stock-cell"><strong>{number(product.quantity)} <span>{product.unit}</span></strong><span className="stock-track"><i className={product.quantity <= product.reorderLevel ? "track-low" : ""} style={{ width: `${progress}%` }} /></span></div></td>
          <td><span className="table-main">{product.averageMonthly ? `${number(product.averageMonthly)} ${product.unit}` : "—"}</span><small className="table-sub">{product.averageMonthly ? "per month" : "No usage yet"}</small></td>
          <td><span className="table-main">{dateLabel(product.nextExpiry, true)}</span><small className={`table-sub ${product.status === "expiring" || product.status === "expired" ? "expiry-sub" : ""}`}>{product.nextExpiry ? expiryLabel(product.nextExpiryDays) : "—"}</small></td>
          <td><StatusPill status={product.status} /></td>
          <td><button className="icon-button row-more" title={`View ${product.name} batches`} aria-label={`View ${product.name} batches`} onClick={() => onDetails(product.id)}><MoreHorizontal size={18} /></button></td>
        </tr>;
      })}</tbody>
    </table></div>
    {products.length === 0 && <div className="empty-table"><span><Package size={22} /></span><strong>No products found</strong><p>{totalCount ? "Try a different search or filter." : "Add your first product to start tracking stock."}</p>{!totalCount && <button onClick={onAddProduct}>Add a product <ArrowRight size={14} /></button>}</div>}
    <div className="table-footer"><span>Showing <strong>{products.length}</strong> of <strong>{totalCount}</strong> products</span>{compact && totalCount > products.length && <button onClick={onViewAll}>See all products <ArrowRight size={14} /></button>}</div>
  </section>;
}

function alertDescription(alert: InventoryAlert) {
  if (alert.type === "low") return `Only ${number(alert.quantity)} ${alert.unit} left · reorder at ${number(alert.reorderLevel ?? 0)}`;
  return `${alert.batchCode} · ${number(alert.quantity)} ${alert.unit} ${alert.type === "expired" ? "expired" : "in this batch"}`;
}
export function AlertRows({ alerts, onDetails, limit }: { alerts: InventoryAlert[]; onDetails: (id: number) => void; limit?: number }) {
  const visible = limit ? alerts.slice(0, limit) : alerts;
  if (!visible.length) return <div className="empty-alerts"><PackageCheck size={24} /><strong>All caught up!</strong><span>No stock alerts right now.</span></div>;
  return <div className="alert-list">{visible.map((alert) => <button className="alert-row" key={alert.id} onClick={() => onDetails(alert.productId)}>
    <span className={`alert-icon ${alert.type === "low" ? "alert-icon--low" : alert.type === "forecast" ? "alert-icon--forecast" : ""}`}>{alert.type === "low" || alert.type === "forecast" ? <TriangleAlert size={16} /> : <CalendarClock size={16} />}</span>
    <span className="alert-copy"><strong>{alert.productName}</strong><span>{alertDescription(alert)}</span><small className={alert.type === "low" || alert.type === "forecast" ? "low-alert-text" : ""}>{alert.type === "low" ? "Low stock" : alert.type === "expired" ? "Expired · discard before use" : alert.type === "forecast" ? `~${number(alert.atRisk ?? 0)} ${alert.unit} may expire unused · ${expiryLabel(alert.daysUntilExpiry ?? null)}` : `${expiryLabel(alert.daysUntilExpiry ?? null)}${(alert.atRisk ?? 0) > 0 ? ` · ~${number(alert.atRisk!)} ${alert.unit} at risk` : " · likely to be used in time"}`}</small></span>
    <ChevronRight size={15} className="alert-chevron" />
  </button>)}</div>;
}

export function AttentionCard({ alerts, onDetails, onViewAll }: { alerts: InventoryAlert[]; onDetails: (id: number) => void; onViewAll: () => void }) {
  return <section className="panel attention-card"><div className="panel-heading"><div><h2>Needs attention <span className="attention-count">{alerts.length}</span></h2><p>A few things to keep an eye on</p></div><span className="attention-heading-icon"><AlertCircle size={16} /></span></div><AlertRows alerts={alerts} onDetails={onDetails} limit={3} /><button className="panel-bottom-link" onClick={onViewAll}>View all alerts <ArrowRight size={14} /></button></section>;
}

export function ActivityRows({ movements, onDetails, limit, emptyMessage = "No activity yet." }: { movements: InventoryMovement[]; onDetails: (id: number) => void; limit?: number; emptyMessage?: string }) {
  const visible = limit ? movements.slice(0, limit) : movements;
  if (!visible.length) return <div className="empty-alerts"><Clock3 size={24} /><strong>{emptyMessage}</strong><span>Stock movements will appear here.</span></div>;
  return <div className="activity-list">{visible.map((movement) => <button className="activity-row" key={movement.id} onClick={() => onDetails(movement.productId)}>
    <span className={`activity-icon ${movement.type === "received" ? "activity-in" : movement.type === "discarded" ? "activity-discarded" : "activity-out"}`}>{movement.type === "received" ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}</span>
    <span className="activity-copy"><strong>{movement.productName}</strong><span>{movement.type === "received" ? "Stock received" : movement.type === "discarded" ? "Stock discarded" : "Stock used"} {movement.batchCode ? `· ${movement.batchCode}` : ""}{movement.supplierName ? ` · ${movement.supplierName}` : ""}</span>{movement.note && <small className="activity-note">{movement.note}</small>}</span>
    <span className="activity-meta"><strong className={movement.type === "received" ? "positive-amount" : ""}>{movement.type === "received" ? "+" : "−"}{number(movement.quantity)} {movement.unit}</strong><small suppressHydrationWarning>{activityDateTime(movement.happenedAt)}</small></span>
  </button>)}</div>;
}

export function ActivityCard({ movements, onDetails, onViewAll }: { movements: InventoryMovement[]; onDetails: (id: number) => void; onViewAll: () => void }) {
  return <section className="panel activity-card"><div className="panel-heading"><div><h2>Recent activity</h2><p>The latest from your inventory</p></div></div><ActivityRows movements={movements} onDetails={onDetails} limit={3} /><button className="panel-bottom-link" onClick={onViewAll}>View all activity <ArrowRight size={14} /></button></section>;
}
