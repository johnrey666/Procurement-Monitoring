"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  AlertCircle, ArrowDownLeft, ArrowDownUp, ArrowRight, ArrowUpRight, Bell, Boxes,
  CalendarClock, Check, CheckCircle2, ChevronDown, ChevronRight,
  ClipboardList, Database, Download, HelpCircle, LayoutDashboard, LogOut, Mail, Menu, MonitorDown, MoreHorizontal,
  Package, PackageCheck, PackagePlus, Plus, Search, Settings2, ShieldCheck, SlidersHorizontal,
  Sparkles, Trash2, TrendingDown, X,
} from "lucide-react";
import type { DashboardData, InventoryProduct, MonthMovement, SupplierOffer } from "@/lib/types";
import { exportDatabaseFile, loadLocalDashboard, performLocalAction } from "@/lib/local-db";
import { ActivityCard, ActivityRows, AlertRows, AttentionCard, dateLabel, expiryLabel, InventoryTable, MetricCard, money, MovementChart, number, ProductImage, StatusPill, StockHealth } from "./dashboard-parts";

type View = "overview" | "inventory" | "activity" | "alerts";
type Modal = "receive" | "create" | "use" | "detail" | "edit" | "settings" | "help" | "install" | null;
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

const navItems: { id: View; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "inventory", label: "Inventory", icon: Boxes },
  { id: "activity", label: "Stock activity", icon: ArrowDownUp },
  { id: "alerts", label: "Alerts & insights", icon: Bell },
];
const labels: Record<View, string> = { overview: "Overview", inventory: "Inventory", activity: "Stock activity", alerts: "Alerts & insights" };
const today = () => new Date().toISOString().slice(0, 10);

function ModalShell({ children, close, wide = false }: { children: ReactNode; close: () => void; wide?: boolean }) {
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><div className={`modal ${wide ? "modal--wide" : ""}`} role="dialog" aria-modal="true"><button className="modal-close icon-button" aria-label="Close dialog" onClick={close}><X size={19} /></button>{children}</div></div>;
}
function ModalHeading({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <div className="modal-heading"><span className="modal-heading-icon">{icon}</span><div><h2>{title}</h2><p>{description}</p></div></div>;
}
function ModalError({ message }: { message: string }) {
  return message ? <div className="form-error" role="alert"><AlertCircle size={16} />{message}</div> : null;
}
function ProductFields({ product }: { product?: InventoryProduct }) {
  return <>
    <div className="form-grid"><label className="field field--full"><span>Product name <em>*</em></span><input name="name" required maxLength={140} defaultValue={product?.name} placeholder="e.g. House Blend Coffee Beans" /></label>
      <label className="field"><span>Category <em>*</em></span><input name="category" required maxLength={80} list="categories" defaultValue={product?.category} placeholder="e.g. Coffee & tea" /><datalist id="categories"><option value="Coffee & tea" /><option value="Dairy" /><option value="Bakery" /><option value="Packaging" /><option value="Dry goods" /><option value="Syrups" /><option value="Other" /></datalist></label>
      <label className="field"><span>Unit of measure <em>*</em></span><select name="unit" defaultValue={product?.unit ?? "pcs"}><option value="pcs">Pieces (pcs)</option><option value="kg">Kilograms (kg)</option><option value="g">Grams (g)</option><option value="L">Litres (L)</option><option value="mL">Millilitres (mL)</option><option value="boxes">Boxes</option><option value="bottles">Bottles</option><option value="packs">Packs</option><option value="units">Units</option></select></label>
      <label className="field field--full"><span>Low stock / reorder point</span><input name="reorderLevel" type="number" min="0" step="0.01" defaultValue={product?.reorderLevel ?? 0} required /><small>We&apos;ll alert you when stock reaches this amount or less.</small></label>
    </div>
    {product && <p className="form-note">Changing the unit does not convert existing stock or usage quantities.</p>}
  </>;
}

function SupplierOfferFields({ offers, required = false }: { offers?: SupplierOffer[]; required?: boolean }) {
  return <>
    {offers && <div className="supplier-offers-list">{offers.length ? offers.map((offer) => <div className="supplier-offer-summary" key={offer.id}><strong>{offer.supplierName}</strong><span>SKU {offer.sku}</span><span>{money(offer.unitCost)} / unit</span></div>) : <p>No suppliers added yet.</p>}</div>}
    <div className="form-section-title">{required ? "First supplier" : "Add or update a supplier"} {required && <span>required</span>}</div>
    <div className="form-grid">
      <label className="field"><span>Supplier name {required && <em>*</em>}</span><input name="supplierName" required={required} maxLength={120} placeholder="e.g. Northside Wholesale" /></label>
      <label className="field"><span>Product SKU {required && <em>*</em>}</span><input name="supplierSku" required={required} maxLength={60} placeholder="SKU used with this supplier" /></label>
      <label className="field field--full"><span>Supplier unit cost (PHP) {required && <em>*</em>}</span><input name="supplierUnitCost" type="number" min="0" step="0.01" required={required} placeholder="0.00" /><small>SKU and cost are saved for this supplier only.</small></label>
    </div>
  </>;
}

function ExpiryDateField() {
  const [noExpiryDate, setNoExpiryDate] = useState(false);

  return <div className="expiry-field field--full">
    <label className="field"><span>Expiry date {!noExpiryDate && <em>*</em>}</span><input name="expiryDate" type="date" required={!noExpiryDate} disabled={noExpiryDate} /></label>
    <label className="expiry-toggle"><input name="noExpiryDate" type="checkbox" checked={noExpiryDate} onChange={(event) => setNoExpiryDate(event.target.checked)} /><span>No expiry date</span></label>
  </div>;
}

function SearchableProductSelect({ products, selectedId, inputId, onSelect }: {
  products: InventoryProduct[];
  selectedId: number | null;
  inputId: string;
  onSelect: (id: number | null) => void;
}) {
  const selectedProduct = products.find((product) => product.id === selectedId);
  const selectedLabel = selectedProduct ? `${selectedProduct.name} (${selectedProduct.sku})` : "";
  const [query, setQuery] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const filteredProducts = products.filter((product) =>
    `${product.name} ${product.sku}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const activeProduct = filteredProducts[activeIndex];

  function chooseProduct(product: InventoryProduct) {
    onSelect(product.id);
    setQuery(`${product.name} (${product.sku})`);
    setOpen(false);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.min(index + 1, filteredProducts.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" && open && activeProduct) {
      event.preventDefault();
      chooseProduct(activeProduct);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      setQuery(selectedLabel);
    }
  }

  return <>
    <div className="field field--full">
      <label className="searchable-product-label" htmlFor={inputId}>Product <em>*</em></label>
      <div className="product-search-control">
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${inputId}-options`}
          aria-activedescendant={open && activeProduct ? `${inputId}-option-${activeProduct.id}` : undefined}
          autoComplete="off"
          placeholder="Search products by name or SKU"
          value={query}
          onFocus={() => { setOpen(true); setQuery(""); setActiveIndex(0); }}
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            setOpen(true);
            setActiveIndex(0);
            const exactProduct = products.find((product) => `${product.name} (${product.sku})` === value);
            onSelect(exactProduct?.id ?? null);
          }}
          onBlur={() => {
            setOpen(false);
            setQuery(selectedLabel);
          }}
          onKeyDown={handleKeyDown}
        />
        {open && <div id={`${inputId}-options`} className="product-search-dropdown" role="listbox">
          {filteredProducts.length ? filteredProducts.map((product, index) => (
            <button
              id={`${inputId}-option-${product.id}`}
              key={product.id}
              type="button"
              role="option"
              aria-selected={product.id === selectedId}
              className={index === activeIndex ? "is-active" : ""}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseProduct(product)}
            >
              <span>{product.name}</span><small>{product.sku}</small>
            </button>
          )) : <div className="product-search-empty" role="status">No matching products.</div>}
        </div>}
      </div>
    </div>
    <input type="hidden" name="productId" value={selectedId ?? ""} />
  </>;
}

export default function Dashboard({ initialData, onLogout }: { initialData: DashboardData; onLogout: () => void }) {
  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState<View>("overview");
  const [modal, setModal] = useState<Modal>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [formProductId, setFormProductId] = useState<number | null>(initialData.products[0]?.id ?? null);
  const [discardUsage, setDiscardUsage] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [activityFilter, setActivityFilter] = useState("all");
  const [activityProductFilter, setActivityProductFilter] = useState("all");
  const [activitySupplierFilter, setActivitySupplierFilter] = useState("all");
  const [overviewMovementFilter, setOverviewMovementFilter] = useState("all");
  const [activityMovementFilter, setActivityMovementFilter] = useState("all");
  const [activityLimit, setActivityLimit] = useState(20);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [toast, setToast] = useState("");
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [emailSender, setEmailSender] = useState("");
  const [savedEmailSender, setSavedEmailSender] = useState("");
  const [emailAppPassword, setEmailAppPassword] = useState("");
  const [emailSenderConfigured, setEmailSenderConfigured] = useState(false);
  const [emailSetupError, setEmailSetupError] = useState("");
  const [cloudScriptUrl, setCloudScriptUrl] = useState("");
  const [cloudSyncToken, setCloudSyncToken] = useState("");
  const [cloudReminderConfigured, setCloudReminderConfigured] = useState(false);
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudSyncMessage, setCloudSyncMessage] = useState("");
  const [cloudSyncError, setCloudSyncError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = data.products.find((product) => product.id === selectedId);
  const formProduct = data.products.find((product) => product.id === formProductId);
  const desktopEmailAvailable = typeof window !== "undefined" && Boolean(window.procurementDesktop);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    const onInstall = (event: Event) => { event.preventDefault(); setInstallEvent(event as InstallEvent); };
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (event.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === "Escape") { setEmailAppPassword(""); setModal(null); setSidebarOpen(false); }
    };
    window.addEventListener("beforeinstallprompt", onInstall);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("beforeinstallprompt", onInstall); window.removeEventListener("keydown", onKey); };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timeout);
  }, [toast]);
  useEffect(() => window.procurementDesktop?.onOpenAlerts(() => {
    setView("alerts");
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }), []);
  useEffect(() => {
    let active = true;
    const desktop = window.procurementDesktop;
    if (!desktop) return () => { active = false; };
    desktop.getEmailSenderStatus()
      .then((status) => {
        if (!active) return;
        setEmailSender(status.senderEmail);
        setSavedEmailSender(status.senderEmail);
        setEmailSenderConfigured(status.configured);
      })
      .catch((error) => {
        if (active) setEmailSetupError(error instanceof Error ? error.message : "Unable to load Gmail sender settings.");
      });
    return () => { active = false; };
  }, []);
  useEffect(() => {
      let active = true;
      const desktop = window.procurementDesktop;
      if (!desktop) return () => { active = false; };
      desktop.getCloudReminderStatus()
        .then((status) => {
          if (!active) return;
          setCloudScriptUrl(status.scriptUrl);
          setCloudReminderConfigured(status.configured);
        })
        .catch((error) => {
          if (active) setCloudSyncError(error instanceof Error ? error.message : "Unable to load cloud reminder settings.");
        });
      return () => { active = false; };
  }, []);

  function navigate(next: View) { setView(next); setSidebarOpen(false); window.scrollTo({ top: 0, behavior: "smooth" }); }
  function openModal(next: Modal, id?: number) {
    setFormError("");
      setEmailAppPassword("");
      setEmailSetupError("");
    if (next === "use") setDiscardUsage(false);
    if (id !== undefined) setSelectedId(id);
    setFormProductId(id ?? data.products[0]?.id ?? null);
    setModal(next);
    setSidebarOpen(false);
  }
  async function runAction(payload: Record<string, unknown>, success: string, close = true) {
    setBusy(true); setFormError("");
    try {
      const result = await performLocalAction(payload);
      setData(result);
      if (close) {
        setModal(null);
        setEmailAppPassword("");
        setEmailSetupError("");
      }
      setToast(success);
      return true;
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Something went wrong. Please try again.");
      return false;
    } finally { setBusy(false); }
  }
  async function submitForm(event: FormEvent<HTMLFormElement>, action: string, message: string) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const senderNeedsSaving = action === "settings" &&
      (emailAppPassword.length > 0 || emailSender.trim() !== savedEmailSender);
    await runAction(
      { ...values, action, ...(action === "update-product" ? { productId: selectedId } : {}) },
      senderNeedsSaving ? "Settings saved. Save the Gmail sender below to enable email reminders." : message,
      !senderNeedsSaving,
    );
  }
  async function saveEmailSender() {
    const desktop = window.procurementDesktop;
    if (!desktop) {
      setEmailSetupError("Gmail email delivery is available in the Windows desktop app only.");
      return;
    }
    setBusy(true);
    setEmailSetupError("");
    try {
      const status = await desktop.saveEmailSender(emailSender, emailAppPassword);
      setEmailSender(status.senderEmail);
      setSavedEmailSender(status.senderEmail);
      setEmailSenderConfigured(status.configured);
      setEmailAppPassword("");
      setToast("Gmail sender saved securely on this device.");
    } catch (error) {
      setEmailSetupError(error instanceof Error ? error.message : "Unable to save the Gmail sender.");
    } finally {
      setBusy(false);
    }
  }
  async function sendTestEmail() {
    const desktop = window.procurementDesktop;
    if (!desktop) {
      setEmailSetupError("Gmail email delivery is available in the Windows desktop app only.");
      return;
    }
    if (!data.settings.email) {
      setEmailSetupError("Add and save the notification email address before sending a test.");
      return;
    }
    setBusy(true);
    setEmailSetupError("");
    try {
      await desktop.sendTestEmail(data.settings.email);
      setToast(`Test email sent to ${data.settings.email}.`);
    } catch (error) {
      setEmailSetupError(error instanceof Error ? error.message : "Unable to send the test email.");
    } finally {
      setBusy(false);
    }
  }
  async function saveCloudReminderSettings() {
    const desktop = window.procurementDesktop;
    if (!desktop) {
      setCloudSyncError("Cloud reminders can only be configured in the Windows desktop app.");
      return;
    }
    setCloudSyncBusy(true);
    setCloudSyncError("");
    setCloudSyncMessage("");
    try {
      const status = await desktop.configureCloudReminders(cloudScriptUrl, cloudSyncToken);
      setCloudScriptUrl(status.scriptUrl);
      setCloudReminderConfigured(status.configured);
      setCloudSyncToken("");
      setCloudSyncMessage("Cloud reminders saved. Syncing your current alert snapshot…");
    } catch (error) {
      setCloudSyncError(error instanceof Error ? error.message : "Unable to save cloud reminder settings.");
    } finally {
      setCloudSyncBusy(false);
    }
  }
  async function syncCloudRemindersNow() {
    const desktop = window.procurementDesktop;
    if (!desktop) return;
    setCloudSyncBusy(true);
    setCloudSyncError("");
    setCloudSyncMessage("");
    try {
      const result = await desktop.syncCloudReminderData(
        data.alerts.map(({ type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit }) => ({
          type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit,
        })),
        data.settings.email,
      );
      setCloudSyncMessage(`Cloud snapshot synced (${result.alerts} ${result.alerts === 1 ? "alert" : "alerts"}).`);
    } catch (error) {
      setCloudSyncError(error instanceof Error ? error.message : "Unable to sync cloud reminders.");
    } finally {
      setCloudSyncBusy(false);
    }
  }
  async function disableCloudReminderSettings() {
    const desktop = window.procurementDesktop;
    if (!desktop) return;
    if (!window.confirm("Disable cloud reminders and clear the synced alert snapshot from Google Sheets?")) return;
    setCloudSyncBusy(true);
    setCloudSyncError("");
    setCloudSyncMessage("");
    try {
      await desktop.disableCloudReminders();
      setCloudReminderConfigured(false);
      setCloudScriptUrl("");
      setCloudSyncToken("");
      setCloudSyncMessage("Cloud reminders disabled and the cloud alert snapshot was cleared.");
    } catch (error) {
      setCloudSyncError(error instanceof Error ? error.message : "Unable to disable cloud reminders.");
    } finally {
      setCloudSyncBusy(false);
    }
  }
  function closeSettings() {
    setEmailAppPassword("");
    setEmailSetupError("");
    setModal(null);
  }
  async function discardBatch(product: InventoryProduct, id: number, code: string) {
    if (!window.confirm(`Discard all remaining stock in expired batch ${code}? This cannot be undone.`)) return;
    await runAction({ action: "discard", productId: product.id, batchId: id }, "Expired stock discarded.", false);
  }
  async function deleteProduct(product: InventoryProduct) {
    if (!window.confirm(`Delete ${product.name} and all of its batches and history? This cannot be undone.`)) return;
    await runAction({ action: "delete-product", productId: product.id }, "Product deleted.");
  }
  async function clearInventory() {
    if (!window.confirm("Delete ALL products, batches, and activity? This cannot be undone.")) return;
    if (await runAction({ action: "clear-all" }, "Inventory cleared. You're ready to start fresh.")) { setQuery(""); setStatusFilter("all"); setCategoryFilter("all"); setView("inventory"); }
  }
  function exportCSV() {
    const rows = [["Product", "SKU", "Category", "Stock", "Unit", "Average monthly usage (last 12 calendar months; usage months only)", "Reorder point", "Next expiry", "Unit cost (PHP)", "Stock value (PHP)", "Status"], ...data.products.map((p) => [p.name, p.sku, p.category, p.quantity, p.unit, p.averageMonthly, p.reorderLevel, p.nextExpiry ?? "", p.unitCost, Math.round(p.quantity * p.unitCost * 100) / 100, p.status])];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `procurement-inventory-${today()}.csv`; anchor.click(); URL.revokeObjectURL(url);
    setToast("Inventory report downloaded.");
  }
  async function exportDatabase() {
    try {
      const blob = await exportDatabaseFile();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `procurement-inventory-local-${today()}.sqlite`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setToast("Local SQLite database downloaded.");
    } catch {
      setToast("Could not download the database. Please try again.");
    }
  }
  async function installApp() {
    if (!installEvent) { openModal("install"); return; }
    await installEvent.prompt();
    await installEvent.userChoice;
    setInstallEvent(null);
  }
  const categories = useMemo(() => Array.from(new Set(data.products.map((p) => p.category))).sort(), [data.products]);
  const supplierOptions = useMemo(() => {
    const suppliers = new Map<number, string>();
    for (const product of data.products) {
      for (const offer of product.supplierOffers) suppliers.set(offer.supplierId, offer.supplierName);
    }
    return Array.from(suppliers, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [data.products]);
  const filteredProducts = data.products.filter((product) => {
    const supplierSearch = product.supplierOffers.map((offer) => `${offer.supplierName} ${offer.sku}`).join(" ");
    const match = `${product.name} ${product.sku} ${product.category} ${supplierSearch}`.toLowerCase().includes(query.toLowerCase().trim());
    const categoryMatch = categoryFilter === "all" || product.category === categoryFilter;
    const statusMatch = statusFilter === "all" || (statusFilter === "low" ? product.quantity <= product.reorderLevel : statusFilter === "expiring" ? product.status === "expiring" || product.status === "expired" : product.status === statusFilter);
    return match && categoryMatch && statusMatch;
  });
  const filteredMovements = data.movements.filter((movement) =>
    (activityFilter === "all" || movement.type === activityFilter) &&
    (activityProductFilter === "all" || String(movement.productId) === activityProductFilter) &&
    (activitySupplierFilter === "all" || (activitySupplierFilter === "none" ? movement.supplierId === null : String(movement.supplierId) === activitySupplierFilter)),
  );
  const overviewMovementOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [{ value: "all", label: "All products" }];
    const names = new Map<string, string>();
    for (const product of data.products) {
      names.set(product.name, `name:${product.name}`);
    }
    for (const [name, value] of Array.from(names).sort(([a], [b]) => a.localeCompare(b))) {
      options.push({ value, label: name });
    }
    return options;
  }, [data.products]);
  const overviewMonthly = useMemo<MonthMovement[]>(() => {
    const now = new Date();
    const nowTime = now.getTime();
    return Array.from({ length: 6 }, (_, index) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (5 - index), 1));
      const rows = data.movements.filter((movement) => {
        if (overviewMovementFilter !== "all") {
          if (overviewMovementFilter.startsWith("name:")) {
            const productName = overviewMovementFilter.slice("name:".length);
            if (movement.productName !== productName) return false;
          }
        }
        const time = new Date(movement.happenedAt).getTime();
        const date = new Date(time);
        return date.getUTCFullYear() === month.getUTCFullYear()
          && date.getUTCMonth() === month.getUTCMonth()
          && time <= nowTime;
      });
      const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
      return {
        label: month.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
        received: round(rows.filter((movement) => movement.type === "received").reduce((sum, movement) => sum + movement.quantity, 0)),
        used: round(rows.filter((movement) => movement.type === "used").reduce((sum, movement) => sum + movement.quantity, 0)),
      };
    });
  }, [data.movements, overviewMovementFilter]);
  const activityMonthly = useMemo<MonthMovement[]>(() => {
    const now = new Date();
    const nowTime = now.getTime();
    return Array.from({ length: 6 }, (_, index) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (5 - index), 1));
      const rows = data.movements.filter((movement) => {
        if (activityMovementFilter !== "all") {
          if (activityMovementFilter.startsWith("name:")) {
            const productName = activityMovementFilter.slice("name:".length);
            if (movement.productName !== productName) return false;
          }
        }
        const time = new Date(movement.happenedAt).getTime();
        const date = new Date(time);
        return date.getUTCFullYear() === month.getUTCFullYear()
          && date.getUTCMonth() === month.getUTCMonth()
          && time <= nowTime;
      });
      const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
      return {
        label: month.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
        received: round(rows.filter((movement) => movement.type === "received").reduce((sum, movement) => sum + movement.quantity, 0)),
        used: round(rows.filter((movement) => movement.type === "used").reduce((sum, movement) => sum + movement.quantity, 0)),
      };
    });
  }, [data.movements, activityMovementFilter]);
  const prettyDate = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

  useEffect(() => {
    let active = true;
    loadLocalDashboard()
      .then((result) => { if (active) { setData(result); setLoading(false); } })
      .catch((error) => { if (active) { setLoadError(error instanceof Error ? error.message : "Unable to open your local database."); setLoading(false); } });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (loading || loadError) return;
    window.procurementDesktop?.updateExpiryAlerts(
      data.alerts
        .map(({ type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit }) => ({
          type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit,
        })),
      data.settings.email,
    );
  }, [data.alerts, data.settings.email, loadError, loading]);
  useEffect(() => {
    if (!cloudReminderConfigured || loading || loadError) return;
    const desktop = window.procurementDesktop;
    if (!desktop) return;
    let active = true;
    const timeout = window.setTimeout(() => {
      desktop.syncCloudReminderData(
        data.alerts.map(({ type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit }) => ({
          type, productName, batchCode, expiryDate, daysUntilExpiry, atRisk, quantity, reorderLevel, unit,
        })),
        data.settings.email,
      )
        .then((result) => {
          if (!active) return;
          setCloudSyncError("");
          setCloudSyncMessage(`Cloud snapshot synced (${result.alerts} ${result.alerts === 1 ? "alert" : "alerts"}).`);
        })
        .catch((error) => {
          if (!active) return;
          setCloudSyncMessage("");
          setCloudSyncError(error instanceof Error ? error.message : "Unable to sync cloud reminders.");
        });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [cloudReminderConfigured, data.alerts, data.settings.email, loadError, loading]);

  if (loading) return <div className="app-loading"><span className="app-loading-mark"><Database size={25} /></span><strong>Opening procurement inventory…</strong><p>Loading SQLite data from this device.</p></div>;
  if (loadError) return <div className="app-loading app-loading--error"><span className="app-loading-mark"><AlertCircle size={25} /></span><strong>Could&apos;t open your database</strong><p>{loadError}</p><button className="button button-primary" onClick={() => window.location.reload()}>Try again</button></div>;

  return <div className={`app-shell ${sidebarOpen ? "sidebar-is-open" : ""}`}>
    {sidebarOpen && <button className="sidebar-scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark"><Package size={20} strokeWidth={2.1} /></span><div><strong>procurement<span>.</span></strong><small>INVENTORY MANAGEMENT</small></div></div>
      <div className="nav-caption">WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">{navItems.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${view === id ? "active" : ""}`} onClick={() => navigate(id)}><Icon size={18} strokeWidth={view === id ? 2.1 : 1.8} /><span>{label}</span>{id === "alerts" && data.alerts.length > 0 && <b>{data.alerts.length}</b>}</button>)}</nav>
      <div className="side-bottom">
        <div className="fifo-card"><div className="fifo-sparkle"><Sparkles size={16} /></div><strong>A little less waste,<br />a lot more flow.</strong><p>Use the nearest expiry first.</p><button onClick={() => openModal("help")}>How expiry-first usage works <ArrowUpRight size={13} /></button><div className="fifo-decoration fifo-decoration-one" /><div className="fifo-decoration fifo-decoration-two" /></div>
        <div className="nav-caption bottom-caption">PREFERENCES</div>
        <button className="nav-item" onClick={() => openModal("settings")}><Settings2 size={18} /><span>Settings</span></button>
        <button className="nav-item" onClick={installApp}><MonitorDown size={18} /><span>Install desktop app</span></button>
        <button className="nav-item" onClick={() => openModal("help")}><HelpCircle size={18} /><span>Help & guide</span></button>
        <button className="nav-item nav-item--signout" onClick={onLogout}><LogOut size={18} /><span>Sign out</span></button>
      </div>
      <div className="side-footer"><span className="side-footer-dot" /> Saved on this device <span className="version">v1.0</span></div>
    </aside>
    <div className="app-main">
      <header className="topbar"><div className="breadcrumbs"><button className="mobile-menu icon-button" aria-label="Open menu" onClick={() => setSidebarOpen(true)}><Menu size={20} /></button><span>Workspace</span><ChevronRight size={14} /><strong>{labels[view]}</strong></div>
        <div className="topbar-right"><label className="global-search"><Search size={16} /><input ref={searchRef} value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value) { setView("inventory"); setStatusFilter("all"); setCategoryFilter("all"); } }} placeholder="Search anything..." aria-label="Search products" /><kbd>/</kbd></label>
          <button className="mobile-search icon-button" aria-label="Search products" onClick={() => { navigate("inventory"); window.setTimeout(() => document.querySelector<HTMLInputElement>(".table-search input")?.focus(), 50); }}><Search size={18} /></button><button className="top-icon icon-button" onClick={() => navigate("alerts")} aria-label={`View ${data.alerts.length} alerts`}><Bell size={19} />{data.alerts.length > 0 && <span className="notification-dot" />}</button>
        </div>
      </header>
      <main className="content">
        {view === "overview" && <>
          <div className="page-intro"><div><div className="page-kicker"><span /> YOUR WORKSPACE <i> / </i> {prettyDate.toUpperCase()}</div><h1>Good to see you, Jessil <span className="wave" aria-hidden="true"><Sparkles size={21} /></span></h1><p>Here&apos;s what&apos;s happening with your inventory today.</p></div><div className="intro-actions"><button className="button button-secondary" onClick={() => openModal("use")}><ArrowUpRight size={16} /> Log usage</button><button className="button button-primary" onClick={() => openModal("receive")}><Plus size={17} /> Add stock</button></div></div>
          <div className="metrics-grid">
            <MetricCard title="Total products" value={data.stats.totalProducts} detail={`${data.stats.categoryCount} categories tracked`} icon={Package} tone="green" onClick={() => { setStatusFilter("all"); setCategoryFilter("all"); setQuery(""); navigate("inventory"); }} />
            <MetricCard title="Needs Attention" value={data.stats.attentionProductCount} detail="Products with active alerts" icon={AlertCircle} tone="rose" onClick={() => navigate("alerts")} />
            <MetricCard title="Low stock items" value={data.stats.lowStockCount} detail="At or below reorder point" icon={TrendingDown} tone="amber" onClick={() => { setStatusFilter("low"); setCategoryFilter("all"); setQuery(""); navigate("inventory"); }} />
            <MetricCard title="Expiring soon" value={data.stats.expiringBatchCount} detail={`Batches within ${data.settings.expiryAlertDays} days`} icon={CalendarClock} tone="rose" onClick={() => navigate("alerts")} />
          </div>
          <div className="overview-chart-grid"><MovementChart monthly={overviewMonthly} onViewActivity={() => navigate("activity")} productFilter={overviewMovementFilter} productFilterOptions={overviewMovementOptions} onProductFilterChange={setOverviewMovementFilter} /><StockHealth stats={data.stats} onAlerts={() => navigate("alerts")} /></div>
          <div className="overview-bottom-grid"><InventoryTable products={data.products.slice(0, 5)} totalCount={data.products.length} compact onViewAll={() => { setQuery(""); setStatusFilter("all"); setCategoryFilter("all"); navigate("inventory"); }} onDetails={(id) => openModal("detail", id)} onAddProduct={() => openModal("create")} /><div className="right-stack"><AttentionCard alerts={data.alerts} onDetails={(id) => openModal("detail", id)} onViewAll={() => navigate("alerts")} /><ActivityCard movements={data.movements} onDetails={(id) => openModal("detail", id)} onViewAll={() => navigate("activity")} /></div></div>
          <div className="page-end"><span>Saved locally with SQLite <span>✳</span></span><button onClick={exportCSV}><Download size={14} /> Export inventory report</button></div>
        </>}
        {view === "inventory" && <><div className="page-intro inner-intro"><div><div className="page-kicker"><span /> WORKSPACE <i> / </i> INVENTORY</div><h1>Inventory</h1><p>Everything you have, all in one place.</p></div><div className="intro-actions"><button className="button button-secondary" onClick={exportCSV}><Download size={16} /> Export report</button><button className="button button-secondary" onClick={() => openModal("use")}><ArrowUpRight size={16} /> Log usage</button><button className="button button-primary" onClick={() => openModal("receive")}><Plus size={17} /> Add stock</button></div></div>
          <div className="inventory-toolbar"><label className="table-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search products or SKU..." aria-label="Search products or SKU" />{query && <button aria-label="Clear search" onClick={() => setQuery("")}><X size={15} /></button>}</label><div className="filter-group"><span><SlidersHorizontal size={15} /> Filters</span><select aria-label="Filter by category" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{categories.map((category) => <option value={category} key={category}>{category}</option>)}</select><select aria-label="Filter by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="healthy">In stock</option><option value="low">Low stock</option><option value="expiring">Expiring</option><option value="expired">Expired</option><option value="attention">Needs attention</option></select></div></div>
          <InventoryTable products={filteredProducts} totalCount={data.products.length} onDetails={(id) => openModal("detail", id)} onAddProduct={() => openModal("create")} /><div className="inventory-hint"><ShieldCheck size={17} /><span><strong>Nearest expiry is always used first.</strong> When you log usage, the batch expiring soonest is used first. If expiry dates match, older received stock is used first.</span><button onClick={() => openModal("help")}>Learn more <ArrowRight size={14} /></button></div></>}
        {view === "alerts" && <><div className="page-intro inner-intro"><div><div className="page-kicker"><span /> WORKSPACE <i> / </i> ALERTS</div><h1>Alerts & insights</h1><p>A little heads-up, so nothing catches you by surprise.</p></div><div className="intro-actions"><button className="button button-secondary" onClick={() => openModal("settings")}><Settings2 size={16} /> Alert settings</button><button className="button button-primary" onClick={() => openModal("receive")}><Plus size={17} /> Add stock</button></div></div>
          <div className="insight-banner"><span className="insight-banner-icon"><Sparkles size={20} /></span><div><strong>A smarter way to stay ahead</strong><p>Expiry risk is estimated using each product&apos;s average monthly consumption over the last 12 calendar months, counting only months with recorded usage. Batches forecast to have stock left at expiry are flagged even when they fall outside your alert window.</p></div><button onClick={() => openModal("help")}>How it works <ArrowRight size={14} /></button></div>
          <div className="alert-stats"><div><CalendarClock size={18} /><span><strong>{data.stats.expiringBatchCount}</strong><small>expiring batches</small></span></div><div><TriangleAlertIcon /><span><strong>{data.stats.lowStockCount}</strong><small>low stock products</small></span></div><div><ClockIcon /><span><strong>{data.settings.expiryAlertDays} days</strong><small>expiry alert window</small></span></div></div>
          <section className="panel full-list-panel"><div className="panel-heading"><div><h2>All alerts <span className="count-badge">{data.alerts.length}</span></h2><p>Click an alert to see its product and batches</p></div></div><AlertRows alerts={data.alerts} onDetails={(id) => openModal("detail", id)} /></section></>}
        {view === "activity" && <><div className="page-intro inner-intro"><div><div className="page-kicker"><span /> WORKSPACE <i> / </i> STOCK ACTIVITY</div><h1>Stock activity</h1><p>Every stock movement, in one tidy timeline.</p></div><div className="intro-actions"><button className="button button-secondary" onClick={() => openModal("use")}><ArrowUpRight size={16} /> Log usage</button><button className="button button-primary" onClick={() => openModal("receive")}><Plus size={17} /> Add stock</button></div></div>
          <div className="activity-page-grid"><MovementChart monthly={activityMonthly} onViewActivity={() => document.getElementById("activity-history")?.scrollIntoView({ behavior: "smooth" })} productFilter={activityMovementFilter} productFilterOptions={overviewMovementOptions} onProductFilterChange={setActivityMovementFilter} /><div className="activity-explainer"><span><ArrowDownUp size={20} /></span><h2>Every movement matters.</h2><p>Keep your records up to date by receiving stock when it arrives and logging usage as you go.</p><div><strong>{number(data.stats.receivedThisMonth)}</strong><small>received this month</small></div><div><strong>{number(data.stats.usedThisMonth)}</strong><small>used this month</small></div></div></div>
          <section className="panel full-list-panel activity-history" id="activity-history"><div className="panel-heading"><div><h2>Activity history</h2><p>Your most recent stock movements</p></div><div className="activity-history-controls"><select className="activity-product-filter" aria-label="Filter by product" value={activityProductFilter} onChange={(event) => { setActivityProductFilter(event.target.value); setActivityLimit(20); }}><option value="all">All products</option>{data.products.map((product) => <option key={product.id} value={String(product.id)}>{product.name}</option>)}</select><select className="activity-supplier-filter" aria-label="Filter by supplier" value={activitySupplierFilter} onChange={(event) => { setActivitySupplierFilter(event.target.value); setActivityLimit(20); }}><option value="all">All suppliers</option><option value="none">No supplier recorded</option>{supplierOptions.map((supplier) => <option key={supplier.id} value={String(supplier.id)}>{supplier.name}</option>)}</select><div className="activity-filters">{[["all", "All"], ["received", "Received"], ["used", "Used"], ["discarded", "Discarded"]].map(([value, label]) => <button key={value} className={activityFilter === value ? "active" : ""} onClick={() => { setActivityFilter(value); setActivityLimit(20); }}>{label}</button>)}</div></div></div><ActivityRows movements={filteredMovements} onDetails={(id) => openModal("detail", id)} limit={activityLimit} emptyMessage="No movements match these filters." />{activityLimit < filteredMovements.length && <button className="panel-bottom-link" onClick={() => setActivityLimit((limit) => limit + 20)}>Show more activity <ArrowRight size={14} /></button>}</section></>}
      </main>
    </div>
    {toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}</div>}
    {(modal === "receive" || modal === "create") && <ModalShell close={() => setModal(null)} wide={modal === "create"}>
      <ModalHeading icon={<PackagePlus size={20} />} title="Add to your inventory" description="Keep your inventory accurate and up to date." />
      <div className="modal-tabs"><button className={modal === "receive" ? "active" : ""} onClick={() => { setModal("receive"); setFormError(""); }}>Receive stock</button><button className={modal === "create" ? "active" : ""} onClick={() => { setModal("create"); setFormError(""); }}>New product</button></div>
      {modal === "receive" ? (
        <form key="receive" onSubmit={(event) => submitForm(event, "receive", "Stock received and batch added.")}>
          <ModalError message={formError} />
          {data.products.length ? <>
            <div className="form-grid">
              <SearchableProductSelect products={data.products} selectedId={formProductId} inputId="receive-product-select" onSelect={setFormProductId} />
              <label className="field field--full"><span>Supplier <em>*</em></span><select name="supplierOfferId" key={formProduct?.id} defaultValue={String(formProduct?.supplierOffers[0]?.id ?? "")} required disabled={!formProduct?.supplierOffers.length}><option value="">Select supplier</option>{formProduct?.supplierOffers.map((offer) => <option key={offer.id} value={offer.id}>{offer.supplierName} · SKU {offer.sku} · {money(offer.unitCost)} / unit</option>)}</select></label>
              {formProduct && formProduct.supplierOffers.length === 0 && <div className="supplier-empty-callout field--full"><span>No suppliers have been added to this product yet.</span><button type="button" className="text-link" onClick={() => openModal("edit", formProduct.id)}>Add a supplier</button></div>}
              <label className="field"><span>Quantity received <em>*</em></span><div className="input-with-suffix"><input name="quantity" type="number" min="0.01" step="0.01" required placeholder="0" /><span>{formProduct?.unit}</span></div></label>
              <label className="field"><span>Batch number <small>optional</small></span><input name="batchCode" maxLength={80} placeholder="Auto-generated if blank" /></label>
              <label className="field"><span>Date received <em>*</em></span><input name="receivedDate" type="date" max={today()} defaultValue={today()} required /></label>
              <ExpiryDateField />
              <label className="field field--full"><span>Note <small>optional</small></span><input name="note" maxLength={300} placeholder="e.g. Weekly supplier delivery" /></label>
            </div>
            <div className="fifo-notice"><ShieldCheck size={17} /><span><strong>Expiry-first by default.</strong> Stock with the nearest expiry will be used first.</span></div>
          </> : <div className="modal-empty"><Package size={24} /><strong>Let&apos;s add a product first</strong><p>Create a product before receiving stock.</p><button type="button" onClick={() => setModal("create")}>Create a product <ArrowRight size={14} /></button></div>}
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button type="submit" className="button button-primary" disabled={busy || !data.products.length || !formProductId || !formProduct?.supplierOffers.length}>{busy ? "Saving..." : "Receive stock"}</button></div>
        </form>
      ) : (
        <form key="create" onSubmit={(event) => submitForm(event, "create-product", "Product added to your inventory.")}>
          <ModalError message={formError} />
          <ProductFields />
          <SupplierOfferFields required />
          <div className="form-section-title">Opening stock <span>optional</span></div>
          <div className="form-grid">
            <label className="field"><span>Starting quantity</span><input name="quantity" type="number" min="0" step="0.01" defaultValue="0" /></label>
            <label className="field"><span>Batch number <small>optional</small></span><input name="batchCode" maxLength={80} placeholder="Auto-generated if blank" /></label>
            <label className="field"><span>Date received</span><input name="receivedDate" type="date" max={today()} defaultValue={today()} /></label>
            <ExpiryDateField />
          </div>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? "Saving..." : "Add product"}</button></div>
        </form>
      )}
    </ModalShell>}
    {modal === "use" && <ModalShell close={() => setModal(null)}>
      <ModalHeading icon={<ArrowUpRight size={21} />} title="Log stock usage" description="Record usage or discard stock and we'll handle the rest." />
      <form onSubmit={(event) => submitForm(event, "use", discardUsage ? "Stock discarded and recorded in activity." : "Usage recorded using expiry-first stock rotation.")}>
        <ModalError message={formError} />
        {data.products.length ? <>
          <div className="form-grid">
            <SearchableProductSelect products={data.products} selectedId={formProductId} inputId="usage-product-select" onSelect={setFormProductId} />
            <label className="field field--full"><span>{discardUsage ? "Quantity to discard" : "Quantity used"} <em>*</em></span><div className="input-with-suffix"><input name="quantity" type="number" min="0.01" step="0.01" required placeholder={discardUsage ? "Enter quantity to discard" : "Enter quantity used"} /><span>{formProduct?.unit}</span></div><small>{number(formProduct?.quantity ?? 0)} {formProduct?.unit} currently in stock</small></label>
            <label className="expiry-toggle field--full"><input name="discard" type="checkbox" checked={discardUsage} onChange={(event) => setDiscardUsage(event.target.checked)} /><span>Discard</span></label>
            <label className="field field--full"><span>Note {discardUsage ? <em>*</em> : <small>optional</small>}</span><input name="note" maxLength={300} required={discardUsage} placeholder={discardUsage ? "Why is this stock being discarded?" : "e.g. Used for today's service"} /></label>
          </div>
          <div className="fifo-preview"><div><span className="fifo-preview-icon"><ShieldCheck size={18} /></span><span><strong>First expiring, first out</strong><small>We&apos;ll use the batch with the nearest expiry first.</small></span></div>{formProduct?.batches[0] ? <p>NEXT UP <b>{formProduct.batches[0].batchCode}</b> <span>·</span> {number(formProduct.batches[0].quantity)} {formProduct.unit} <span>·</span> received {dateLabel(formProduct.batches[0].receivedDate)}{formProduct.batches[0].expiryDate ? ` · expires ${dateLabel(formProduct.batches[0].expiryDate)}` : ""}</p> : <p>No stock available for this product yet.</p>}</div>
        </> : <div className="modal-empty"><Package size={24} /><strong>No products yet</strong><p>Add a product and receive some stock first.</p><button type="button" onClick={() => setModal("create")}>Create a product <ArrowRight size={14} /></button></div>}
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button type="submit" className="button button-primary" disabled={busy || !data.products.length || !formProductId}>{busy ? "Saving..." : discardUsage ? "Record discard" : "Record usage"}</button></div>
      </form>
    </ModalShell>}
    {modal === "detail" && selected && <ModalShell close={() => setModal(null)} wide><div className="detail-header"><ProductImage product={selected} size="large" /><div><div className="detail-eyebrow">PRODUCT DETAILS <span>·</span> {selected.sku}</div><h2>{selected.name}</h2><p>{selected.category} <span>·</span> Tracked in {selected.unit}</p></div><StatusPill status={selected.status} /></div><ModalError message={formError} /><div className="detail-stats"><div><small>IN STOCK</small><strong>{number(selected.quantity)} <span>{selected.unit}</span></strong></div><div><small>AVG. MONTHLY USAGE</small><strong>{number(selected.averageMonthly)} <span>{selected.unit}</span></strong></div><div><small>REORDER POINT</small><strong>{number(selected.reorderLevel)} <span>{selected.unit}</span></strong></div><div><small>STOCK VALUE</small><strong>{money(selected.quantity * selected.unitCost)}</strong></div></div>{selected.supplierOffers.length > 0 && <section className="supplier-offers-detail"><div className="detail-section-heading"><h3>Supplier SKUs &amp; costs</h3></div><div className="supplier-offers-list">{selected.supplierOffers.map((offer) => <div className="supplier-offer-summary" key={offer.id}><strong>{offer.supplierName}</strong><span>SKU {offer.sku}</span><span>{money(offer.unitCost)} / unit</span></div>)}</div></section>}<div className="detail-section-heading"><div><h3>Batch inventory <span className="count-badge">{selected.batches.length}</span></h3><p>Batches nearest to expiry are shown first.</p></div><button className="text-link" onClick={() => openModal("help")}>About expiry-first usage <ArrowRight size={13} /></button></div><div className="batch-table-wrap"><table className="batch-table"><thead><tr><th>BATCH</th><th>SUPPLIER</th><th>SUPPLIER SKU</th><th>UNIT COST</th><th>RECEIVED</th><th>EXPIRY</th><th>REMAINING</th><th /></tr></thead><tbody>{selected.batches.map((batch, index) => <tr key={batch.id}><td><strong>{batch.batchCode}</strong>{index === 0 && <span className="fifo-tag">NEXT TO USE</span>}</td><td>{batch.supplierName ?? "Not recorded"}</td><td>{batch.supplierSku ?? "—"}</td><td>{batch.unitCost === null ? "—" : money(batch.unitCost)}</td><td>{dateLabel(batch.receivedDate, true)}</td><td><span>{dateLabel(batch.expiryDate, true)}</span>{batch.expiryDate && <small className={batch.daysUntilExpiry !== null && batch.daysUntilExpiry <= data.settings.expiryAlertDays ? "expiry-sub" : ""}>{expiryLabel(batch.daysUntilExpiry)}</small>}</td><td><strong>{number(batch.quantity)} {selected.unit}</strong></td><td>{batch.daysUntilExpiry !== null && batch.daysUntilExpiry < 0 && <button className="discard-link" disabled={busy} onClick={() => discardBatch(selected, batch.id, batch.batchCode)}>Discard</button>}</td></tr>)}</tbody></table>{!selected.batches.length && <div className="batch-empty">No stock on hand. Receive stock to create a batch.</div>}</div><p className="detail-footnote"><InfoIcon /> Average monthly usage = total usage over the last 12 calendar months divided by the number of months with recorded usage.</p><div className="detail-actions"><button className="delete-button" onClick={() => deleteProduct(selected)} disabled={busy}><Trash2 size={15} /> Delete</button><span /><button className="button button-secondary" onClick={() => openModal("edit", selected.id)}>Edit product</button><button className="button button-secondary" onClick={() => openModal("use", selected.id)}><ArrowUpRight size={15} /> Log usage</button><button className="button button-primary" onClick={() => openModal("receive", selected.id)}><Plus size={16} /> Add stock</button></div></ModalShell>}
    {modal === "edit" && selected && <ModalShell close={() => setModal(null)} wide><ModalHeading icon={<SlidersHorizontal size={20} />} title="Edit product" description={`Update the details for ${selected.name}.`} /><form onSubmit={(event) => submitForm(event, "update-product", "Product details updated.")}><ModalError message={formError} /><ProductFields product={selected} /><SupplierOfferFields offers={selected.supplierOffers} /><div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => openModal("detail", selected.id)}>Back</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? "Saving..." : "Save changes"}</button></div></form></ModalShell>}
    {modal === "settings" && <ModalShell close={closeSettings}>
      <ModalHeading icon={<Settings2 size={20} />} title="Inventory settings" description="Manage your inventory and email reminders." />
      <form onSubmit={(event) => submitForm(event, "settings", "Settings saved.")}>
        <ModalError message={formError} />
        <div className="form-grid">
          <label className="field field--full">
            <span>Expiry alert window <em>*</em></span>
            <div className="input-with-suffix"><input name="expiryAlertDays" type="number" min="1" max="365" step="1" defaultValue={data.settings.expiryAlertDays} required /><span>days</span></div>
            <small>We&apos;ll flag batches that expire within this many days.</small>
          </label>
          <label className="field field--full">
            <span>Notification email</span>
            <input name="email" type="email" maxLength={254} autoComplete="email" defaultValue={data.settings.email} placeholder="you@example.com" />
            <small>On-device reminders use the Gmail sender below; cloud reminders send from the Google account that owns the script.</small>
          </label>
        </div>
        <section className="settings-email">
          <div className="settings-email-heading"><Mail size={17} /><div><strong>On-device email reminders</strong><p>When cloud reminders are off, inventory alerts are emailed once daily at 10:30 AM while the desktop app can run.</p></div></div>
          {!desktopEmailAvailable ? <p className="settings-email-note">Gmail delivery is available in the Windows desktop app. The browser/PWA version can save the recipient address, but cannot send email.</p> : <>
            <div className="form-grid">
              <label className="field field--full"><span>Gmail sender address</span><input type="email" autoComplete="username" value={emailSender} onChange={(event) => setEmailSender(event.target.value)} placeholder="your-sender@gmail.com" /><small>This Gmail account will send the reminder.</small></label>
              <label className="field field--full"><span>Google App Password</span><input type="password" autoComplete="new-password" maxLength={32} value={emailAppPassword} onChange={(event) => setEmailAppPassword(event.target.value)} placeholder="16-character App Password" /><small>Use an App Password, not your normal Google password. Find it at myaccount.google.com/apppasswords after enabling 2-Step Verification.</small></label>
            </div>
            <p className="settings-email-status">{emailSenderConfigured ? `Sender saved on this device: ${savedEmailSender}.` : "No Gmail sender has been saved on this device yet."} Once saved, the App Password is encrypted locally.</p>
            <ModalError message={emailSetupError} />
            <div className="settings-email-actions">
              <button type="button" className="button button-secondary" onClick={saveEmailSender} disabled={busy}>{busy ? "Saving..." : emailSenderConfigured ? "Update Gmail sender" : "Save Gmail sender"}</button>
              <button type="button" className="button button-primary" onClick={sendTestEmail} disabled={busy || !emailSenderConfigured || emailSender.trim() !== savedEmailSender || Boolean(emailAppPassword) || !data.settings.email}>{busy ? "Working..." : "Send test email"}</button>
            </div>
            <p className="settings-email-note">Save the notification email above before testing. The desktop app must be running and online at send time. The local Gmail sender is not used while cloud reminders are enabled.</p>
          </>}
        </section>
        <section className="settings-email cloud-reminders">
          <div className="settings-email-heading"><Mail size={17} /><div><strong>Cloud email reminders</strong><p>Sync alert details to a private Google Sheet and send from your Google account, even while this laptop is off.</p></div></div>
          {!desktopEmailAvailable ? <p className="settings-email-note">Cloud reminders can only be configured in the Windows desktop app.</p> : <>
            <ol className="cloud-reminder-steps">
              <li>In <a href="https://script.google.com/" target="_blank" rel="noreferrer">Google Apps Script</a>, create a project, set its time zone, paste the repository&apos;s <code>apps-script/Code.gs</code>, and run <code>setup()</code>.</li>
              <li>Deploy as a Web App that executes as you and allows anyone to access it. Copy the Web App URL and <code>SYNC_TOKEN</code> from the setup log.</li>
            </ol>
            <div className="form-grid">
              <label className="field field--full"><span>Apps Script Web App URL</span><input type="url" autoComplete="url" value={cloudScriptUrl} onChange={(event) => setCloudScriptUrl(event.target.value)} placeholder="https://script.google.com/macros/s/.../exec" /><small>Use the deployed URL ending in /exec.</small></label>
              <label className="field field--full"><span>Sync token</span><input type="password" autoComplete="off" value={cloudSyncToken} onChange={(event) => setCloudSyncToken(event.target.value)} placeholder={cloudReminderConfigured ? "Saved securely; enter only to replace" : "Paste SYNC_TOKEN from Apps Script setup log"} /><small>The token is encrypted locally with Windows secure storage.</small></label>
            </div>
            <p className="settings-email-status">{cloudReminderConfigured ? "Cloud reminders are enabled. The last synced alert snapshot is stored in your Google Sheet." : "Cloud reminders are not configured."}{!data.settings.email && " Save a notification email above to receive messages."}</p>
            {cloudSyncError && <ModalError message={cloudSyncError} />}
            {cloudSyncMessage && <p className="settings-email-status" role="status">{cloudSyncMessage}</p>}
            <div className="settings-email-actions">
              <button type="button" className="button button-secondary" onClick={saveCloudReminderSettings} disabled={cloudSyncBusy || !cloudScriptUrl.trim()}>{cloudSyncBusy ? "Working..." : cloudReminderConfigured ? "Save cloud settings" : "Enable cloud reminders"}</button>
              {cloudReminderConfigured && <button type="button" className="button button-secondary" onClick={syncCloudRemindersNow} disabled={cloudSyncBusy}>{cloudSyncBusy ? "Working..." : "Sync now"}</button>}
              {cloudReminderConfigured && <button type="button" className="button button-secondary" onClick={disableCloudReminderSettings} disabled={cloudSyncBusy}>Disable cloud reminders</button>}
            </div>
            <p className="settings-email-note">Only current alert details and the notification address sync—not full inventory, suppliers, costs, or movement history. Cloud emails come from the Google account that owns the script. Google controls its free quotas, trigger timing is approximate, and the laptop must sync again after inventory changes.</p>
          </>}
        </section>
        <div className="settings-info"><ShieldCheck size={18} /><div><strong>Low stock alerts</strong><p>Each product has its own reorder point. Edit a product to change it.</p></div></div>
        <div className="settings-backup"><div><strong>Back up your data</strong><p>Download a copy of this device&apos;s SQLite database.</p></div><button type="button" onClick={exportDatabase}><Database size={14} /> Download .sqlite</button></div>
        <div className="settings-danger"><div><strong>Start with a clean slate</strong><p>Remove all products, batches, and movement history.</p></div><button type="button" onClick={clearInventory} disabled={busy}>Clear inventory</button></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={closeSettings}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? "Saving..." : "Save settings"}</button></div>
      </form>
    </ModalShell>}
    {modal === "help" && <ModalShell close={() => setModal(null)}><ModalHeading icon={<Sparkles size={20} />} title="A little guide to expiry-first usage" description="Less guesswork, less waste, happier shelves." /><div className="help-list"><div><span>01</span><p><strong>First expiring, first out</strong>When you log usage, the batch expiring soonest is used first. If expiry dates match, it uses the older received batch first.</p></div><div><span>02</span><p><strong>Keep an eye on expiry</strong>Batches approaching their expiry date appear in Alerts. You can discard stock from batch details or choose Discard in Log usage; discarding requires a note.</p></div><div><span>03</span><p><strong>Know what might go to waste</strong>We estimate stock at risk using the last 12 calendar months of usage, divided by the number of months with recorded usage. It&apos;s a helpful forecast, not a guarantee.</p></div><div><span>04</span><p><strong>Make it yours</strong>This workspace starts empty. Add your own products whenever you&apos;re ready.</p></div></div><div className="modal-actions"><button className="button button-primary" onClick={() => setModal(null)}>Got it <Check size={16} /></button></div></ModalShell>}
    {modal === "install" && <ModalShell close={() => setModal(null)}><ModalHeading icon={<MonitorDown size={21} />} title="Procurement Inventory on your desktop" description="Keep your inventory just a click away." /><div className="install-copy"><p>Procurement Inventory can be installed as a standalone desktop app from a supported browser.</p><div><span>1</span>Open this page in Chrome or Edge.</div><div><span>2</span>Choose <strong>Install app</strong> from the address bar or browser menu.</div><div><span>3</span>Launch Procurement Inventory from your desktop or applications list.</div><p>Your inventory is stored in this browser&apos;s SQLite database. Installing keeps the same data on the same device and browser profile.</p></div><div className="modal-actions"><button className="button button-primary" onClick={() => setModal(null)}>Sounds good <Check size={16} /></button></div></ModalShell>}
  </div>;
}

function TriangleAlertIcon() { return <AlertCircle size={18} />; }
function ClockIcon() { return <CalendarClock size={18} />; }
function InfoIcon() { return <HelpCircle size={14} />; }
