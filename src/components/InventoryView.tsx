import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CloudUpload,
  Copy,
  FileSpreadsheet,
  History,
  Loader2,
  PackagePlus,
  Plus,
  ReceiptText,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { PurchaseReceipt, StockMovement } from '../types/models';
import {
  formatDateVN,
  formatMoney,
  MATERIAL_GROUP_LABELS,
  todayISO,
} from '../utils/format';
import {
  applyStockAuditAdjustments,
  createManualPurchaseReceipt,
  softDeletePurchaseReceipt,
  updateMaterialStockConfig,
} from '../utils/inventoryActions';
import {
  buildPurchaseListText,
  computeInventorySnapshot,
  computeMonthlyInventoryReport,
  getMovementSignedDelta,
  STOCK_MOVEMENT_LABELS,
  type MaterialInventorySummary,
} from '../utils/inventoryEngine';
import { exportMonthlyInventoryToExcel } from '../utils/excelExportRunner';
import { copyToClipboard } from '../utils/messaging';
import { shiftMonthKey } from '../utils/statsEngine';
import { stripVietnameseAccents } from '../utils/templatesNotebookLogic';
import { getAiAvailability, runReportCommentaryAI } from '../ai/aiActions';
import { formatDefaultCoreMaterialsForPrompt } from '../utils/defaultCoreMaterials';
import type { ReportCommentaryResult } from '../ai/schemas';
import type { QuickJobPrefill } from './TodayView';

export type InventorySubTab = 'stock' | 'purchase' | 'audit' | 'report';

interface InventoryViewProps {
  initialTab?: InventorySubTab;
  onBack: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenCatalog: (section: 'materials' | 'packages') => void;
  onOpenAiBillScanner?: () => void;
  onNotify: (msg: string) => void;
}

interface PurchaseDraftLine {
  key: string;
  materialId: string;
  quantity: string;
  unitCost: string;
}

type StockFilterMode = 'all' | 'low_out' | 'in_stock' | 'negative';

function formatMonthLabelVN(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  return `Tháng ${Number(m)}/${y}`;
}

export function InventoryView({
  initialTab = 'stock',
  onBack,
  onOpenQuickJob,
  onOpenCatalog,
  onOpenAiBillScanner,
  onNotify,
}: InventoryViewProps) {
  const materials =
    useLiveQuery(() => db.materials.filter((m) => !m.deleted).toArray(), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.filter((m) => !m.deleted).toArray(), []) ?? [];
  const inventory =
    useLiveQuery(() => db.inventory.filter((i) => !i.deleted).toArray(), []) ?? [];
  const purchaseReceipts =
    useLiveQuery(() => db.purchaseReceipts.filter((r) => !r.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((j) => !j.deleted).toArray(), []) ?? [];
  const apartments =
    useLiveQuery(() => db.apartments.filter((a) => !a.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((c) => !c.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((p) => !p.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const today = todayISO();
  const [subTab, setSubTab] = useState<InventorySubTab>(initialTab);
  const [selectedMaterialId, setSelectedMaterialId] = useState<string | null>(null);
  const [viewingReceipt, setViewingReceipt] = useState<PurchaseReceipt | null>(null);

  // Stock list search & filter
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilterMode>('all');

  // Detail config editor state
  const [editingConfigMatId, setEditingConfigMatId] = useState<string | null>(null);
  const [cfgUnit, setCfgUnit] = useState('');
  const [cfgMinStock, setCfgMinStock] = useState('');

  // Manual purchase receipt state
  const [receiptDate, setReceiptDate] = useState(today);
  const [receiptSupplier, setReceiptSupplier] = useState('');
  const [receiptNote, setReceiptNote] = useState('');
  const [draftLines, setDraftLines] = useState<PurchaseDraftLine[]>([
    { key: 'line-1', materialId: '', quantity: '1', unitCost: '' },
  ]);
  const [savingReceipt, setSavingReceipt] = useState(false);

  // Stock audit state
  const [auditDate, setAuditDate] = useState(today);
  const [auditReason, setAuditReason] = useState('Kiểm kho thực tế');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditOnlyTracked, setAuditOnlyTracked] = useState(true);
  const [auditCounts, setAuditCounts] = useState<Record<string, string>>({});
  const [savingAudit, setSavingAudit] = useState(false);

  // Monthly report state
  const [reportMonth, setReportMonth] = useState(() => today.slice(0, 7));
  const [exportingExcel, setExportingExcel] = useState(false);
  const touchStartXRef = useRef<number | null>(null);
  const [invAiBusy, setInvAiBusy] = useState(false);
  const [invCommentary, setInvCommentary] = useState<ReportCommentaryResult | null>(null);

  const snapshot = useMemo(
    () =>
      computeInventorySnapshot({
        materials,
        stockMovements,
        inventory,
        jobs,
        packages,
        settings,
        todayISO: today,
      }),
    [materials, stockMovements, inventory, jobs, packages, settings, today]
  );

  const monthlyReport = useMemo(
    () =>
      computeMonthlyInventoryReport({
        monthKey: reportMonth,
        materials,
        stockMovements,
        inventory,
      }),
    [reportMonth, materials, stockMovements, inventory]
  );

  const summaryByMatId = useMemo(
    () => new Map(snapshot.items.map((it) => [it.material.id, it])),
    [snapshot.items]
  );
  const jobById = useMemo(() => new Map(jobs.map((j) => [j.id, j])), [jobs]);
  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const receiptById = useMemo(
    () => new Map(purchaseReceipts.map((r) => [r.id, r])),
    [purchaseReceipts]
  );

  const sortedReceipts = useMemo(
    () =>
      [...purchaseReceipts].sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      }),
    [purchaseReceipts]
  );

  const recentSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const r of sortedReceipts) {
      if (r.supplier?.trim()) set.add(r.supplier.trim());
      if (set.size >= 5) break;
    }
    return Array.from(set);
  }, [sortedReceipts]);

  const sortedMaterialsForSelect = useMemo(
    () =>
      [...materials].sort((a, b) => {
        const sa = summaryByMatId.get(a.id)?.isTrackedInStock ? 0 : 1;
        const sb = summaryByMatId.get(b.id)?.isTrackedInStock ? 0 : 1;
        if (sa !== sb) return sa - sb;
        return a.name.localeCompare(b.name, 'vi');
      }),
    [materials, summaryByMatId]
  );

  const filteredStockItems = useMemo(() => {
    const q = stripVietnameseAccents(searchQuery.trim());
    return snapshot.items.filter((item) => {
      if (stockFilter === 'low_out' && !item.isLowOrOut) return false;
      if (stockFilter === 'in_stock' && item.stockQty <= 0) return false;
      if (stockFilter === 'negative' && !item.isNegative) return false;
      if (!q) return true;
      const hay = stripVietnameseAccents(
        `${item.material.name} ${MATERIAL_GROUP_LABELS[item.material.group]} ${item.unit}`
      );
      return hay.includes(q);
    });
  }, [snapshot.items, searchQuery, stockFilter]);

  const selectedMaterialSummary = selectedMaterialId
    ? summaryByMatId.get(selectedMaterialId) ?? null
    : null;

  // =========================================================================
  // HANDLERS
  // =========================================================================

  async function handleCopyPurchaseList() {
    const text = buildPurchaseListText(snapshot.lowOrOutItems);
    const ok = await copyToClipboard(text);
    onNotify(
      ok
        ? 'Đã chép Danh sách đi mua — dán vào Zalo nhà cung cấp nhé!'
        : 'Không thể sao chép vào bộ nhớ tạm.'
    );
  }

  function startQuickPurchaseForMaterial(materialId: string) {
    const sum = summaryByMatId.get(materialId);
    const suggestedQty = Math.max(1, sum?.suggestedBuyQty || 1);
    const defaultCost = sum?.avgCost || sum?.material.importPrice || 0;
    setSelectedMaterialId(null);
    setSubTab('purchase');
    setReceiptDate(today);
    setDraftLines([
      {
        key: `line-${Date.now()}`,
        materialId,
        quantity: String(suggestedQty),
        unitCost: defaultCost > 0 ? String(defaultCost) : '',
      },
    ]);
  }

  function openMaterialConfigEditor(sum: MaterialInventorySummary) {
    setEditingConfigMatId(sum.material.id);
    setCfgUnit(sum.unit);
    setCfgMinStock(String(sum.minStock));
  }

  async function saveMaterialConfig() {
    if (!editingConfigMatId) return;
    await updateMaterialStockConfig({
      materialId: editingConfigMatId,
      unit: cfgUnit,
      minStock: cfgMinStock.trim() === '' ? undefined : Number(cfgMinStock),
    });
    setEditingConfigMatId(null);
    onNotify('Đã lưu đơn vị & mức tồn tối thiểu!');
  }

  function addDraftLine() {
    setDraftLines((prev) => [
      ...prev,
      { key: `line-${Date.now()}-${prev.length}`, materialId: '', quantity: '1', unitCost: '' },
    ]);
  }

  function updateDraftLine(key: string, patch: Partial<PurchaseDraftLine>) {
    setDraftLines((prev) =>
      prev.map((line) => {
        if (line.key !== key) return line;
        const next = { ...line, ...patch };
        // Tự điền đơn giá gần nhất khi chọn vật tư mới
        if (patch.materialId && patch.materialId !== line.materialId) {
          const sum = summaryByMatId.get(patch.materialId);
          const autoCost = sum?.avgCost || sum?.material.importPrice || 0;
          if (autoCost > 0) {
            next.unitCost = String(autoCost);
          }
        }
        return next;
      })
    );
  }

  function removeDraftLine(key: string) {
    setDraftLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.key !== key)));
  }

  const draftTotalAmount = useMemo(() => {
    return draftLines.reduce((sum, l) => {
      const q = Math.max(0, Number(l.quantity) || 0);
      const c = Math.max(0, Number(l.unitCost) || 0);
      return sum + q * c;
    }, 0);
  }, [draftLines]);

  async function handleSavePurchaseReceipt() {
    if (savingReceipt) return;
    const valid = draftLines
      .filter((l) => Boolean(l.materialId) && Number(l.quantity) > 0)
      .map((l) => ({
        materialId: l.materialId,
        quantity: Math.max(1, Math.round(Number(l.quantity) || 0)),
        unitCost: Math.max(0, Math.round(Number(l.unitCost) || 0)),
      }));

    if (valid.length === 0) {
      onNotify('Hãy chọn ít nhất 1 vật tư và nhập số lượng > 0.');
      return;
    }

    setSavingReceipt(true);
    try {
      const res = await createManualPurchaseReceipt({
        date: receiptDate || today,
        supplier: receiptSupplier,
        note: receiptNote,
        lines: valid,
      });
      setDraftLines([{ key: `line-${Date.now()}`, materialId: '', quantity: '1', unitCost: '' }]);
      setReceiptNote('');
      onNotify(
        `Đã lưu phiếu nhập (${res.movementsCount} dòng • ${formatMoney(res.receipt.totalAmount)}) và tự tính lại giá vốn bình quân!`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể lưu phiếu nhập kho.');
    } finally {
      setSavingReceipt(false);
    }
  }

  async function handleDeleteReceipt(receipt: PurchaseReceipt) {
    const ok = window.confirm(
      `Xóa phiếu nhập ngày ${formatDateVN(receipt.date)} (${formatMoney(receipt.totalAmount)})?\n\nToàn bộ số lượng đã nhập của phiếu này sẽ bị rút khỏi tồn kho và đồng bộ sang máy kia.`
    );
    if (!ok) return;
    await softDeletePurchaseReceipt(receipt.id);
    setViewingReceipt(null);
    onNotify('Đã xóa phiếu nhập kho và cập nhật lại tồn kho.');
  }

  const auditVisibleItems = useMemo(() => {
    const hasTracked = snapshot.items.some((i) => i.isTrackedInStock);
    const q = stripVietnameseAccents(auditSearch.trim());
    return snapshot.items.filter((item) => {
      if (auditOnlyTracked && hasTracked && !item.isTrackedInStock && !(item.material.id in auditCounts)) {
        return false;
      }
      if (!q) return true;
      return stripVietnameseAccents(item.material.name).includes(q);
    });
  }, [snapshot.items, auditOnlyTracked, auditSearch, auditCounts]);

  const pendingAuditChanges = useMemo(() => {
    const list: Array<{
      summary: MaterialInventorySummary;
      actualQty: number;
      diff: number;
    }> = [];
    for (const [matId, raw] of Object.entries(auditCounts)) {
      if (raw.trim() === '') continue;
      const actualQty = Number(raw);
      if (!Number.isFinite(actualQty)) continue;
      const sum = summaryByMatId.get(matId);
      if (!sum) continue;
      const diff = Math.round(actualQty) - sum.stockQty;
      if (diff !== 0) {
        list.push({ summary: sum, actualQty: Math.round(actualQty), diff });
      }
    }
    return list;
  }, [auditCounts, summaryByMatId]);

  async function handleConfirmAudit() {
    if (savingAudit || pendingAuditChanges.length === 0) return;
    const summaryText = pendingAuditChanges
      .slice(0, 5)
      .map(
        (c) =>
          `• ${c.summary.material.name}: sổ ${c.summary.stockQty} → thực tế ${c.actualQty} (${c.diff > 0 ? `+${c.diff}` : c.diff})`
      )
      .join('\n');
    const extra =
      pendingAuditChanges.length > 5
        ? `\n... và ${pendingAuditChanges.length - 5} vật tư khác.`
        : '';
    const ok = window.confirm(
      `Xác nhận tạo ${pendingAuditChanges.length} dòng điều chỉnh kiểm kho?\n\n${summaryText}${extra}`
    );
    if (!ok) return;

    setSavingAudit(true);
    try {
      const count = await applyStockAuditAdjustments({
        date: auditDate || today,
        reason: auditReason,
        entries: pendingAuditChanges.map((c) => ({
          materialId: c.summary.material.id,
          systemQty: c.summary.stockQty,
          actualQty: c.actualQty,
          avgCost: c.summary.avgCost,
        })),
      });
      setAuditCounts({});
      onNotify(`Đã lưu ${count} dòng điều chỉnh kiểm kho!`);
    } finally {
      setSavingAudit(false);
    }
  }

  async function handleExportMonthlyExcel(alsoUploadToDrive: boolean) {
    if (exportingExcel) return;
    setExportingExcel(true);
    try {
      const res = await exportMonthlyInventoryToExcel({
        monthKey: reportMonth,
        alsoUploadToDrive,
      });
      onNotify(res.message);
    } catch {
      onNotify('Không thể xuất báo cáo kho Excel. Vui lòng thử lại.');
    } finally {
      setExportingExcel(false);
    }
  }

  function handleMovementTap(mv: StockMovement) {
    if (mv.jobId) {
      onOpenQuickJob({ jobId: mv.jobId });
      return;
    }
    if (mv.receiptId) {
      const rec = receiptById.get(mv.receiptId);
      if (rec) {
        setViewingReceipt(rec);
        return;
      }
    }
    onNotify(mv.note || STOCK_MOVEMENT_LABELS[mv.type]);
  }

  function describeMovementContext(mv: StockMovement): string {
    if (mv.jobId) {
      const job = jobById.get(mv.jobId);
      if (job) {
        const apt = aptById.get(job.apartmentId);
        const ct = contactById.get(job.contactId);
        const aptLabel = apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || apt?.project || '';
        return [aptLabel, ct?.name].filter(Boolean).join(' • ') || 'Công việc đã liên kết';
      }
      return 'Công việc đã liên kết';
    }
    if (mv.receiptId) {
      const rec = receiptById.get(mv.receiptId);
      if (rec?.supplier) return `Phiếu nhập • ${rec.supplier}`;
      return 'Phiếu nhập kho';
    }
    return mv.supplier || mv.note || '';
  }

  function renderStatusBadge(item: MaterialInventorySummary) {
    if (item.status === 'am') {
      return (
        <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
          Tồn âm
        </span>
      );
    }
    if (item.status === 'het') {
      return (
        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-extrabold text-rose-800">
          Hết hàng
        </span>
      );
    }
    if (item.status === 'sap_het') {
      return (
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
          Sắp hết
        </span>
      );
    }
    if (item.status === 'du') {
      return (
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
          Đủ dùng
        </span>
      );
    }
    return (
      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
        Chưa nhập kho
      </span>
    );
  }

  // =========================================================================
  // SUB-VIEW: CHI TIẾT & LỊCH SỬ TỪNG VẬT TƯ
  // =========================================================================
  if (selectedMaterialSummary) {
    const item = selectedMaterialSummary;
    const isEditingCfg = editingConfigMatId === item.material.id;

    return (
      <div className="space-y-4 pb-8">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setSelectedMaterialId(null);
              setEditingConfigMatId(null);
            }}
            className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            Danh sách kho
          </button>
          <button
            type="button"
            onClick={() => startQuickPurchaseForMaterial(item.material.id)}
            className="flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
          >
            <PackagePlus className="h-4 w-4" />
            Nhập thêm
          </button>
        </div>

        {/* Thẻ tổng quan vật tư */}
        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                {renderStatusBadge(item)}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  {MATERIAL_GROUP_LABELS[item.material.group]}
                </span>
              </div>
              <h2 className="mt-1.5 text-lg font-extrabold text-slate-900">
                {item.material.name}
              </h2>
            </div>
            <button
              type="button"
              onClick={() =>
                isEditingCfg ? setEditingConfigMatId(null) : openMaterialConfigEditor(item)
              }
              className="flex h-9 shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold text-slate-700"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Mức nhắc
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div
              className={`rounded-2xl p-2.5 ${
                item.stockQty < 0
                  ? 'bg-rose-50 text-rose-800'
                  : item.isLowOrOut
                    ? 'bg-amber-50 text-amber-900'
                    : 'bg-sky-50 text-sky-900'
              }`}
            >
              <div className="text-[11px] font-semibold opacity-80">Tồn hiện tại</div>
              <div className="mt-0.5 text-xl font-black">
                {item.stockQty}{' '}
                <span className="text-xs font-bold">{item.unit}</span>
              </div>
            </div>
            <div className="rounded-2xl bg-slate-50 p-2.5 text-slate-800">
              <div className="text-[11px] font-semibold text-slate-500">Giá vốn BQ</div>
              <div className="mt-0.5 text-sm font-extrabold">{formatMoney(item.avgCost)}</div>
            </div>
            <div className="rounded-2xl bg-emerald-50 p-2.5 text-emerald-900">
              <div className="text-[11px] font-semibold text-emerald-700">Giá trị tồn</div>
              <div className="mt-0.5 text-sm font-extrabold">{formatMoney(item.stockValue)}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="rounded-lg bg-slate-100 px-2 py-1 font-semibold">
              Mức tối thiểu: <strong>{item.minStock} {item.unit}</strong>
            </span>
            {item.scheduledDemand > 0 && (
              <span className="rounded-lg bg-sky-100 px-2 py-1 font-bold text-sky-800">
                Lịch hẹn cần: {item.scheduledDemand} {item.unit}
              </span>
            )}
            {item.usedLast90Days > 0 && (
              <span className="rounded-lg bg-slate-100 px-2 py-1 font-semibold">
                Dùng 90 ngày: {item.usedLast90Days} {item.unit}
              </span>
            )}
          </div>

          {isEditingCfg && (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 space-y-2.5">
              <div className="text-xs font-extrabold text-sky-900">
                Chỉnh đơn vị & mức cảnh báo sắp hết
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-slate-600">
                    Đơn vị tính
                  </label>
                  <input
                    type="text"
                    value={cfgUnit}
                    onChange={(e) => setCfgUnit(e.target.value)}
                    placeholder="bộ / cái / cục"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-slate-600">
                    Mức tối thiểu (mặc định {settings.defaultMinStock ?? 2})
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={cfgMinStock}
                    onChange={(e) => setCfgMinStock(e.target.value)}
                    placeholder={String(settings.defaultMinStock ?? 2)}
                    className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={saveMaterialConfig}
                  className="flex h-10 flex-1 items-center justify-center gap-1 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                >
                  <Check className="h-4 w-4" />
                  Lưu cấu hình
                </button>
                <button
                  type="button"
                  onClick={() => setEditingConfigMatId(null)}
                  className="h-10 rounded-xl bg-slate-200 px-3 text-xs font-bold text-slate-600"
                >
                  Hủy
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Lịch sử phát sinh nhập/xuất/hoàn/điều chỉnh */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-800">
              <History className="h-4 w-4 text-sky-600" />
              Sổ lịch sử nhập / xuất ({item.movements.length} dòng)
            </h3>
            <span className="text-[11px] text-slate-500">Bấm dòng để mở việc / phiếu</span>
          </div>

          {item.movements.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              Chưa có dòng nhập / xuất nào cho vật tư này.
            </div>
          ) : (
            <div className="space-y-2">
              {item.movements.map((mv) => {
                const delta = getMovementSignedDelta(mv);
                const isPositive = delta >= 0;
                const ctx = describeMovementContext(mv);
                const canOpen = Boolean(mv.jobId || (mv.receiptId && receiptById.has(mv.receiptId)));

                return (
                  <button
                    key={mv.id}
                    type="button"
                    onClick={() => handleMovementTap(mv)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-2xs active:bg-slate-50"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-extrabold ${
                            mv.type === 'nhap' || mv.type === 'dau-ky'
                              ? 'bg-emerald-100 text-emerald-800'
                              : mv.type === 'hoan'
                                ? 'bg-teal-100 text-teal-800'
                                : mv.type === 'xuat'
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-violet-100 text-violet-800'
                          }`}
                        >
                          {isPositive ? (
                            <ArrowDownLeft className="h-3 w-3" />
                          ) : (
                            <ArrowUpRight className="h-3 w-3" />
                          )}
                          {STOCK_MOVEMENT_LABELS[mv.type]}
                        </span>
                        <span className="text-xs font-bold text-slate-500">
                          {formatDateVN(mv.date)}
                        </span>
                      </div>
                      {ctx && <div className="text-xs font-bold text-slate-800">{ctx}</div>}
                      {mv.note && mv.note !== ctx && (
                        <div className="text-[11px] text-slate-500 line-clamp-2">{mv.note}</div>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <div
                        className={`text-base font-black ${
                          isPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {delta > 0 ? `+${delta}` : delta} {item.unit}
                      </div>
                      {mv.unitCost > 0 && (
                        <div className="text-[11px] font-semibold text-slate-500">
                          {formatMoney(mv.unitCost)}
                        </div>
                      )}
                      {canOpen && (
                        <div className="mt-0.5 text-[10px] font-extrabold text-sky-600">
                          {mv.jobId ? 'Mở việc ›' : 'Xem phiếu ›'}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Modal xem chi tiết phiếu nhập */}
        {viewingReceipt && (
          <ReceiptDetailModal
            receipt={viewingReceipt}
            onClose={() => setViewingReceipt(null)}
            onDelete={() => void handleDeleteReceipt(viewingReceipt)}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // MAIN VIEW: 4 TAB CON (Tồn kho / Nhập kho / Kiểm kho / Báo cáo)
  // =========================================================================
  return (
    <div className="space-y-4 pb-8">
      {/* Thanh Quay lại + lối tắt Sửa thành phần gói */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <button
          type="button"
          onClick={() => onOpenCatalog('packages')}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Thành phần gói
        </button>
      </div>

      {/* 4 Tab con */}
      <div className="grid grid-cols-4 gap-1 rounded-2xl bg-slate-200/80 p-1">
        {(
          [
            { key: 'stock', label: 'Tồn kho', icon: Boxes },
            { key: 'purchase', label: 'Nhập kho', icon: PackagePlus },
            { key: 'audit', label: 'Kiểm kho', icon: ClipboardCheck },
            { key: 'report', label: 'Báo cáo', icon: BarChart3 },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key)}
              className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-extrabold transition-all ${
                active ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* =================================================================== */}
      {/* TAB 1: DANH SÁCH TỒN KHO                                            */}
      {/* =================================================================== */}
      {subTab === 'stock' && (
        <div className="space-y-3.5">
          {/* KPI Tổng quan kho */}
          <section className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-4 text-white shadow-md space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-sky-100">Tổng giá trị tồn kho</div>
                <div className="mt-0.5 text-2xl font-black">
                  {formatMoney(snapshot.totalStockValue)}
                </div>
              </div>
              <div className="rounded-2xl bg-white/15 px-3 py-1.5 text-right">
                <div className="text-[10px] font-semibold text-sky-100">Tổng SL tồn</div>
                <div className="text-base font-black">{snapshot.totalStockQty}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSubTab('purchase')}
                className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-white text-xs font-extrabold text-sky-800 shadow-xs active:bg-sky-50"
              >
                <PackagePlus className="h-4 w-4" />
                Tạo phiếu nhập kho
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPurchaseList()}
                className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-white/15 px-2 text-xs font-extrabold text-white active:bg-white/25"
              >
                <Copy className="h-4 w-4" />
                DS đi mua ({snapshot.lowOrOutItems.length})
              </button>
            </div>
          </section>

          {/* Cảnh báo tồn âm nếu có */}
          {snapshot.negativeItems.length > 0 && (
            <div className="rounded-2xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div className="flex-1">
                <strong>Có {snapshot.negativeItems.length} vật tư bị tồn âm:</strong>{' '}
                {snapshot.negativeItems
                  .map((x) => `${x.material.name} (${x.stockQty})`)
                  .join(', ')}
                . Bạn nên nhập bổ sung phiếu mua hoặc kiểm kho lại.
              </div>
            </div>
          )}

          {/* Tìm kiếm không dấu & Bộ lọc */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên lõi, vật tư không dấu (vd: mang ro, loi tho)..."
                className="h-11 w-full rounded-2xl border border-slate-300 bg-white pl-10 pr-9 text-sm font-semibold text-slate-800"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: 'all', label: `Tất cả (${snapshot.items.length})` },
                  { key: 'low_out', label: `Sắp hết / Hết (${snapshot.lowOrOutItems.length})` },
                  {
                    key: 'in_stock',
                    label: `Có tồn (${snapshot.items.filter((i) => i.stockQty > 0).length})`,
                  },
                  ...(snapshot.negativeItems.length > 0
                    ? [{ key: 'negative' as const, label: `Tồn âm (${snapshot.negativeItems.length})` }]
                    : []),
                ] as Array<{ key: StockFilterMode; label: string }>
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setStockFilter(f.key)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-extrabold ${
                    stockFilter === f.key
                      ? f.key === 'low_out'
                        ? 'bg-amber-500 text-white'
                        : f.key === 'negative'
                          ? 'bg-rose-600 text-white'
                          : 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Danh sách vật tư tồn kho */}
          {filteredStockItems.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              Không tìm thấy vật tư phù hợp bộ lọc hiện tại.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredStockItems.map((item) => (
                <button
                  key={item.material.id}
                  type="button"
                  onClick={() => setSelectedMaterialId(item.material.id)}
                  className={`flex w-full items-center justify-between gap-3 rounded-2xl border bg-white p-3.5 text-left shadow-2xs active:bg-slate-50 ${
                    item.isNegative
                      ? 'border-rose-300 ring-1 ring-rose-100'
                      : item.isLowOrOut
                        ? 'border-amber-200'
                        : 'border-slate-200'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderStatusBadge(item)}
                      <span className="text-[11px] font-semibold text-slate-400">
                        {MATERIAL_GROUP_LABELS[item.material.group]}
                      </span>
                    </div>
                    <div className="text-sm font-extrabold text-slate-900">
                      {item.material.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500">
                      <span>
                        Giá BQ: <strong className="text-slate-700">{formatMoney(item.avgCost)}</strong>
                      </span>
                      <span>
                        Giá trị: <strong className="text-emerald-700">{formatMoney(item.stockValue)}</strong>
                      </span>
                      <span>Tối thiểu: {item.minStock}</span>
                    </div>
                    {item.scheduledDemand > 0 && (
                      <div className="text-[11px] font-bold text-sky-700">
                        Lịch hẹn sắp tới cần: {item.scheduledDemand} {item.unit}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <div className="text-right">
                      <div
                        className={`text-xl font-black leading-none ${
                          item.stockQty < 0
                            ? 'text-rose-700'
                            : item.isLowOrOut
                              ? 'text-amber-700'
                              : item.stockQty > 0
                                ? 'text-slate-900'
                                : 'text-slate-400'
                        }`}
                      >
                        {item.stockQty}
                      </div>
                      <div className="mt-0.5 text-[11px] font-semibold text-slate-500">
                        {item.unit}
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-slate-400" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: NHẬP KHO BẰNG TAY (1 PHIẾU NHIỀU DÒNG)                       */}
      {/* =================================================================== */}
      {subTab === 'purchase' && (
        <div className="space-y-4">
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <PackagePlus className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">Tạo phiếu nhập kho</h2>
                  <p className="text-xs text-slate-500">
                    Nhập nhiều vật tư trong 1 phiếu • Tự tính lại giá vốn bình quân
                  </p>
                </div>
              </div>
              {onOpenAiBillScanner && (
                <button
                  type="button"
                  onClick={onOpenAiBillScanner}
                  className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-violet-600 px-2.5 text-[11px] font-extrabold text-white active:bg-violet-700"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Chụp bill AI
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Ngày nhập</label>
                <input
                  type="date"
                  value={receiptDate}
                  onChange={(e) => setReceiptDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm font-bold"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Nơi mua / Nhà cung cấp
                </label>
                <input
                  type="text"
                  value={receiptSupplier}
                  onChange={(e) => setReceiptSupplier(e.target.value)}
                  placeholder="Vd: Đại lý Karofi..."
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                />
              </div>
            </div>

            {recentSuppliers.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {recentSuppliers.map((sup) => (
                  <button
                    key={sup}
                    type="button"
                    onClick={() => setReceiptSupplier(sup)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-600 active:bg-sky-50"
                  >
                    {sup}
                  </button>
                ))}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">
                Ghi chú phiếu nhập (không bắt buộc)
              </label>
              <input
                type="text"
                value={receiptNote}
                onChange={(e) => setReceiptNote(e.target.value)}
                placeholder="Vd: Đơn nhập tháng 12, đã chuyển khoản..."
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold"
              />
            </div>

            {/* Danh sách dòng vật tư */}
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                  Vật tư trong phiếu ({draftLines.length} dòng)
                </span>
                <button
                  type="button"
                  onClick={addDraftLine}
                  className="flex h-8 items-center gap-1 rounded-lg bg-sky-100 px-2.5 text-xs font-extrabold text-sky-800 active:bg-sky-200"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Thêm dòng
                </button>
              </div>

              {draftLines.map((line, idx) => {
                const qtyNum = Math.max(0, Number(line.quantity) || 0);
                const costNum = Math.max(0, Number(line.unitCost) || 0);
                return (
                  <div
                    key={line.key}
                    className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold text-slate-500">
                        Dòng #{idx + 1}
                      </span>
                      {draftLines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeDraftLine(line.key)}
                          className="flex h-7 items-center gap-1 rounded-lg bg-rose-50 px-2 text-[11px] font-bold text-rose-700"
                        >
                          <Trash2 className="h-3 w-3" />
                          Bỏ dòng
                        </button>
                      )}
                    </div>

                    <select
                      value={line.materialId}
                      onChange={(e) => updateDraftLine(line.key, { materialId: e.target.value })}
                      className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800"
                    >
                      <option value="">-- Chọn vật tư cần nhập --</option>
                      {sortedMaterialsForSelect.map((m) => {
                        const s = summaryByMatId.get(m.id);
                        return (
                          <option key={m.id} value={m.id}>
                            {m.name} (tồn: {s?.stockQty ?? 0} {s?.unit ?? ''})
                          </option>
                        );
                      })}
                    </select>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                          Số lượng
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          value={line.quantity}
                          onChange={(e) => updateDraftLine(line.key, { quantity: e.target.value })}
                          className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-center text-sm font-black"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                          Đơn giá nhập (đ)
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={line.unitCost}
                          onChange={(e) => updateDraftLine(line.key, { unitCost: e.target.value })}
                          placeholder="0"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-right text-sm font-bold"
                        />
                      </div>
                    </div>

                    {qtyNum > 0 && costNum > 0 && (
                      <div className="text-right text-xs font-bold text-emerald-700">
                        Thành tiền: {formatMoney(qtyNum * costNum)}
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={addDraftLine}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-sky-300 bg-sky-50/50 text-xs font-extrabold text-sky-800 active:bg-sky-100"
              >
                <Plus className="h-4 w-4" />
                Thêm 1 vật tư nữa vào phiếu này
              </button>
            </div>

            <div className="flex items-center justify-between rounded-2xl bg-emerald-50 px-3.5 py-2.5 text-sm font-extrabold text-emerald-950">
              <span>Tổng tiền phiếu nhập:</span>
              <span className="text-base">{formatMoney(draftTotalAmount)}</span>
            </div>

            <button
              type="button"
              disabled={savingReceipt}
              onClick={() => void handleSavePurchaseReceipt()}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white shadow-sm active:bg-emerald-700 disabled:opacity-60"
            >
              <Check className="h-5 w-5" />
              {savingReceipt ? 'Đang lưu phiếu...' : 'Lưu phiếu nhập kho'}
            </button>
          </section>

          {/* Lịch sử các phiếu nhập gần đây */}
          <section className="space-y-2.5">
            <h3 className="flex items-center gap-1.5 px-1 text-sm font-extrabold text-slate-800">
              <ReceiptText className="h-4 w-4 text-sky-600" />
              Phiếu nhập đã lưu ({sortedReceipts.length})
            </h3>
            {sortedReceipts.length === 0 ? (
              <div className="rounded-3xl border border-slate-200 bg-white p-5 text-center text-xs text-slate-500">
                Chưa có phiếu nhập kho thủ công nào. Tồn đầu kỳ từ Excel vẫn nằm trong sổ từng vật tư.
              </div>
            ) : (
              <div className="space-y-2">
                {sortedReceipts.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => setViewingReceipt(rec)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-2xs active:bg-slate-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-800">
                          {formatDateVN(rec.date)}
                        </span>
                        <span className="truncate text-sm font-extrabold text-slate-900">
                          {rec.supplier || 'Phiếu nhập thủ công'}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-xs text-slate-500">
                        {rec.items.length} mặt hàng:{' '}
                        {rec.items.map((i) => `${i.materialName} (×${i.quantity})`).join(', ')}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-black text-emerald-700">
                        {formatMoney(rec.totalAmount)}
                      </div>
                      <div className="text-[10px] font-bold text-sky-600">Chi tiết ›</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: KIỂM KHO THỰC TẾ (TẠO DÒNG ĐIỀU CHỈNH)                       */}
      {/* =================================================================== */}
      {subTab === 'audit' && (
        <div className="space-y-3.5">
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                <ClipboardCheck className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-extrabold text-slate-900">Kiểm kho thực tế</h2>
                <p className="text-xs text-slate-500">
                  Nhập số đếm thực tế • App tự tính chênh lệch và tạo dòng điều chỉnh
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Ngày kiểm</label>
                <input
                  type="date"
                  value={auditDate}
                  onChange={(e) => setAuditDate(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Lý do</label>
                <input
                  type="text"
                  value={auditReason}
                  onChange={(e) => setAuditReason(e.target.value)}
                  placeholder="Kiểm kho đầu tháng..."
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Lọc nhanh tên vật tư..."
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-xs font-semibold"
                />
              </div>
              <button
                type="button"
                onClick={() => setAuditOnlyTracked((v) => !v)}
                className={`h-10 shrink-0 rounded-xl px-2.5 text-[11px] font-extrabold ${
                  auditOnlyTracked
                    ? 'bg-sky-100 text-sky-800 border border-sky-200'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                {auditOnlyTracked ? 'Đang theo dõi' : 'Tất cả'}
              </button>
            </div>
          </section>

          {/* Thanh xác nhận khi có chênh lệch */}
          {pendingAuditChanges.length > 0 && (
            <div className="sticky top-[68px] z-20 rounded-2xl border-2 border-violet-400 bg-violet-600 p-3 text-white shadow-lg flex items-center justify-between gap-2">
              <div className="text-xs font-bold">
                Có <strong>{pendingAuditChanges.length}</strong> vật tư chênh lệch cần điều chỉnh
              </div>
              <button
                type="button"
                disabled={savingAudit}
                onClick={() => void handleConfirmAudit()}
                className="h-10 shrink-0 rounded-xl bg-white px-3.5 text-xs font-extrabold text-violet-800 active:bg-violet-50 disabled:opacity-60"
              >
                {savingAudit ? 'Đang lưu...' : 'Xác nhận điều chỉnh'}
              </button>
            </div>
          )}

          <div className="space-y-2">
            {auditVisibleItems.map((item) => {
              const raw = auditCounts[item.material.id] ?? '';
              const hasVal = raw.trim() !== '' && Number.isFinite(Number(raw));
              const diff = hasVal ? Math.round(Number(raw)) - item.stockQty : 0;

              return (
                <div
                  key={item.material.id}
                  className={`flex items-center justify-between gap-3 rounded-2xl border bg-white p-3 ${
                    diff !== 0
                      ? 'border-violet-300 bg-violet-50/40'
                      : 'border-slate-200'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-slate-900">{item.material.name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>
                        Sổ máy: <strong className="text-slate-800">{item.stockQty} {item.unit}</strong>
                      </span>
                      {diff !== 0 && (
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[11px] font-extrabold ${
                            diff > 0
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          Chênh lệch: {diff > 0 ? `+${diff}` : diff}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="w-24 shrink-0">
                    <label className="mb-0.5 block text-center text-[10px] font-bold text-slate-400">
                      Thực tế
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={raw}
                      placeholder={String(item.stockQty)}
                      onChange={(e) =>
                        setAuditCounts((prev) => ({
                          ...prev,
                          [item.material.id]: e.target.value,
                        }))
                      }
                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-center text-sm font-black text-slate-900"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: BÁO CÁO KHO THÁNG (NHẬP – XUẤT – TỒN) + XUẤT EXCEL           */}
      {/* =================================================================== */}
      {subTab === 'report' && (
        <div
          className="space-y-4"
          onTouchStart={(e) => {
            touchStartXRef.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartXRef.current === null) return;
            const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartXRef.current;
            touchStartXRef.current = null;
            if (Math.abs(dx) > 55) {
              setReportMonth((m) => shiftMonthKey(m, dx < 0 ? 1 : -1));
            }
          }}
        >
          {/* Bộ chọn tháng (bấm nút hoặc vuốt trái/phải) */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-xs">
            <button
              type="button"
              onClick={() => setReportMonth((m) => shiftMonthKey(m, -1))}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 active:bg-slate-200"
              aria-label="Tháng trước"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="text-center">
              <div className="text-base font-extrabold text-slate-900">
                {formatMonthLabelVN(reportMonth)}
              </div>
              <div className="text-[10px] font-semibold text-slate-400">
                Vuốt trái / phải để chuyển tháng
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReportMonth((m) => shiftMonthKey(m, 1))}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 active:bg-slate-200"
              aria-label="Tháng sau"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>

          {/* AI nhận xét báo cáo kho tháng (Chặng 6C — chỉ gửi số tổng hợp) */}
          <div className="rounded-2xl border border-amber-200 bg-white p-3.5 shadow-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                <Sparkles className="h-4 w-4 text-amber-500" />
                AI nhận xét kho {formatMonthLabelVN(reportMonth)}
              </span>
              <button
                type="button"
                disabled={!getAiAvailability(settings, 'report_commentary').available || invAiBusy}
                onClick={async () => {
                  setInvAiBusy(true);
                  try {
                    const topUsed = [...monthlyReport.rows]
                      .sort((a, b) => b.outQty - a.outQty)
                      .slice(0, 5)
                      .map((r) => `${r.material.name}: xuất ${r.outQty}, còn ${r.closingQty}`)
                      .join('; ');
                    const lowList = snapshot.lowOrOutItems
                      .slice(0, 6)
                      .map((i) => `${i.material.name} (còn ${i.stockQty})`)
                      .join('; ');
                    const defaultCoresText = formatDefaultCoreMaterialsForPrompt({
                      materials,
                      settings,
                    });
                    const metricsText = [
                      `- Tổng tồn đầu kỳ: ${monthlyReport.totalOpeningQty} | Nhập trong tháng: ${monthlyReport.totalInQty} | Xuất trong tháng: ${monthlyReport.totalOutQty} | Tồn cuối kỳ: ${monthlyReport.totalClosingQty}`,
                      `- Giá trị tồn cuối kỳ: ${formatMoney(monthlyReport.totalClosingValue)}`,
                      `- Vật tư dùng nhiều nhất tháng: ${topUsed || 'Chưa có'}`,
                      `- Vật tư sắp hết/hết hàng: ${lowList || 'Đang đủ hàng'}`,
                      ...(defaultCoresText ? [`- Vật tư mặc định khi thay lõi (ưu tiên giữ đủ tồn):\n${defaultCoresText}`] : []),
                    ].join('\n');
                    const res = await runReportCommentaryAI({
                      reportType: 'inventory',
                      periodLabel: formatMonthLabelVN(reportMonth),
                      aggregatedMetricsText: metricsText,
                    });
                    setInvCommentary(res);
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'Không lấy được nhận xét kho.');
                  } finally {
                    setInvAiBusy(false);
                  }
                }}
                className="flex items-center gap-1 rounded-xl bg-amber-500 px-3 py-1.5 text-[11px] font-extrabold text-white active:bg-amber-600 disabled:opacity-45"
              >
                {invAiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {invCommentary ? 'Nhận xét lại' : 'AI gợi ý nhập hàng'}
              </button>
            </div>
            {invCommentary && (
              <div className="space-y-1.5 rounded-xl bg-amber-50/70 p-3 text-xs text-slate-800">
                <p className="font-bold text-slate-900">{invCommentary.summary}</p>
                {invCommentary.actionItems.map((a, i) => (
                  <p key={i} className="text-slate-700">
                    • {a}
                  </p>
                ))}
              </div>
            )}
          </div>

          {/* Nút Xuất Excel báo cáo kho tháng */}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={exportingExcel}
              onClick={() => void handleExportMonthlyExcel(false)}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border border-emerald-300 bg-emerald-50 text-xs font-extrabold text-emerald-900 active:bg-emerald-100 disabled:opacity-60"
            >
              <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
              {exportingExcel ? 'Đang xuất...' : 'Xuất Excel kho tháng'}
            </button>
            {settings.syncEnabled && (
              <button
                type="button"
                disabled={exportingExcel}
                onClick={() => void handleExportMonthlyExcel(true)}
                className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
              >
                <CloudUpload className="h-4 w-4" />
                Lên Drive
              </button>
            )}
          </div>

          {/* 4 ô KPI Nhập - Xuất - Tồn */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-2xl border border-slate-200 bg-white p-3">
              <div className="text-[11px] font-bold text-slate-500">Tồn đầu kỳ</div>
              <div className="mt-1 text-xl font-black text-slate-900">
                {monthlyReport.totalOpeningQty}
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3">
              <div className="text-[11px] font-bold text-emerald-700">Nhập / Hoàn trong tháng</div>
              <div className="mt-1 text-xl font-black text-emerald-800">
                +{monthlyReport.totalInQty}
              </div>
              <div className="text-[11px] font-semibold text-emerald-700">
                {formatMoney(monthlyReport.totalInValue)}
              </div>
            </div>
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3">
              <div className="text-[11px] font-bold text-sky-700">Xuất dùng trong tháng</div>
              <div className="mt-1 text-xl font-black text-sky-900">
                -{monthlyReport.totalOutQty}
              </div>
              <div className="text-[11px] font-semibold text-sky-700">
                {formatMoney(monthlyReport.totalOutValue)}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-900 p-3 text-white">
              <div className="text-[11px] font-semibold text-slate-300">Tồn cuối kỳ</div>
              <div className="mt-1 text-xl font-black">{monthlyReport.totalClosingQty}</div>
              <div className="text-[11px] font-bold text-emerald-300">
                {formatMoney(monthlyReport.totalClosingValue)}
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-emerald-50 px-3 py-2 text-center text-[11px] font-bold text-emerald-800 border border-emerald-200">
            Cân đối: Đầu ({monthlyReport.totalOpeningQty}) + Nhập ({monthlyReport.totalInQty}) − Xuất (
            {monthlyReport.totalOutQty}) = Cuối ({monthlyReport.totalClosingQty}) ✓
          </div>

          {/* Top vật tư dùng nhiều nhất tháng */}
          {monthlyReport.topUsed.length > 0 && (
            <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                Top vật tư dùng nhiều nhất tháng
              </h3>
              <div className="space-y-1.5">
                {monthlyReport.topUsed.map((r, i) => (
                  <div
                    key={r.material.id}
                    className="flex items-center justify-between text-xs font-bold text-slate-800"
                  >
                    <span className="truncate">
                      {i + 1}. {r.material.name}
                    </span>
                    <span className="shrink-0 rounded-lg bg-sky-100 px-2 py-0.5 text-sky-800">
                      {r.jobOutQty} {r.unit}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Chi tiết Nhập - Xuất - Tồn từng vật tư */}
          <section className="space-y-2">
            <h3 className="px-1 text-sm font-extrabold text-slate-800">
              Chi tiết Nhập – Xuất – Tồn ({monthlyReport.rows.length} mặt hàng)
            </h3>

            {monthlyReport.rows.length === 0 ? (
              <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                Không có số dư hoặc phát sinh nào trong {formatMonthLabelVN(reportMonth)}.
              </div>
            ) : (
              <div className="space-y-2">
                {monthlyReport.rows.map((r) => (
                  <button
                    key={r.material.id}
                    type="button"
                    onClick={() => setSelectedMaterialId(r.material.id)}
                    className="w-full rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-2xs active:bg-slate-50 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-extrabold text-slate-900">
                        {r.material.name}
                      </span>
                      <span className="shrink-0 text-xs font-extrabold text-emerald-700">
                        {formatMoney(r.closingValue)}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
                      <div className="rounded-xl bg-slate-50 py-1.5">
                        <div className="text-slate-400">Đầu kỳ</div>
                        <div className="font-black text-slate-700">{r.openingQty}</div>
                      </div>
                      <div className="rounded-xl bg-emerald-50 py-1.5">
                        <div className="text-emerald-600">Nhập</div>
                        <div className="font-black text-emerald-800">+{r.inQty}</div>
                      </div>
                      <div className="rounded-xl bg-sky-50 py-1.5">
                        <div className="text-sky-600">Xuất</div>
                        <div className="font-black text-sky-900">-{r.outQty}</div>
                      </div>
                      <div className="rounded-xl bg-slate-900 py-1.5 text-white">
                        <div className="text-slate-300">Cuối kỳ</div>
                        <div className="font-black">
                          {r.closingQty} {r.unit}
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Hàng tồn lâu chưa dùng (>90 ngày) */}
          {snapshot.slowMovingItems.length > 0 && (
            <section className="rounded-3xl border border-amber-200 bg-amber-50/60 p-4 space-y-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-amber-900">
                Hàng tồn lâu chưa dùng (&gt;90 ngày) — {snapshot.slowMovingItems.length} mặt hàng
              </h3>
              <div className="space-y-1.5">
                {snapshot.slowMovingItems.slice(0, 8).map((s) => (
                  <div
                    key={s.material.id}
                    className="flex items-center justify-between text-xs text-amber-950"
                  >
                    <span className="truncate font-semibold">{s.material.name}</span>
                    <span className="shrink-0 font-extrabold">
                      {s.stockQty} {s.unit} ({formatMoney(s.stockValue)})
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Modal xem chi tiết Phiếu nhập */}
      {viewingReceipt && (
        <ReceiptDetailModal
          receipt={viewingReceipt}
          onClose={() => setViewingReceipt(null)}
          onDelete={() => void handleDeleteReceipt(viewingReceipt)}
        />
      )}
    </div>
  );
}

function ReceiptDetailModal({
  receipt,
  onClose,
  onDelete,
}: {
  receipt: PurchaseReceipt;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-800">
              Phiếu nhập • {formatDateVN(receipt.date)}
            </span>
            <h3 className="mt-1.5 text-lg font-extrabold text-slate-900">
              {receipt.supplier || 'Phiếu nhập thủ công'}
            </h3>
            {receipt.note && <p className="mt-0.5 text-xs text-slate-500">{receipt.note}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-slate-50/70">
          {receipt.items.map((it, idx) => (
            <div key={`${it.materialId}-${idx}`} className="flex items-center justify-between gap-2 p-3 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-bold text-slate-900">{it.materialName}</div>
                <div className="text-slate-500">
                  SL: {it.quantity} × {formatMoney(it.unitCost)}
                </div>
              </div>
              <div className="shrink-0 font-extrabold text-emerald-700">
                {formatMoney(it.quantity * it.unitCost)}
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between rounded-2xl bg-emerald-50 px-3.5 py-2.5 text-sm font-extrabold text-emerald-950">
          <span>Tổng phiếu nhập</span>
          <span>{formatMoney(receipt.totalAmount)}</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onDelete}
            className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 text-xs font-extrabold text-rose-700 active:bg-rose-100"
          >
            <Trash2 className="h-4 w-4" />
            Xóa phiếu này
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-xl bg-slate-900 text-xs font-extrabold text-white"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
