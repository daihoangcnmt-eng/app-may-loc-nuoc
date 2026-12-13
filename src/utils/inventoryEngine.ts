import type {
  AppSettings,
  InventoryItem,
  Job,
  Material,
  MaterialGroup,
  PackageComponent,
  ServicePackage,
  StockMovement,
  StockMovementType,
} from '../types/models.ts';
import { resolveDefaultMaterialForCoreGroup } from './defaultCoreMaterials.ts';
import { addDaysISO } from './dueEngine.ts';
import { newUUID } from './uuid.ts';

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  'dau-ky': 'Tồn đầu kỳ',
  nhap: 'Nhập kho',
  xuat: 'Xuất dùng việc',
  hoan: 'Hoàn kho',
  'dieu-chinh': 'Kiểm kho / Điều chỉnh',
};

export function getDefaultUnitForGroup(group: MaterialGroup): string {
  if (group === 'loi_tho' || group === 'cum_chuc_nang') return 'bộ';
  return 'cái';
}

/** Lấy danh sách thành phần vật tư chuẩn hóa của 1 gói (ưu tiên components, fallback defaultMaterialIds) */
export function getPackageComponents(
  pkg?: Pick<ServicePackage, 'components' | 'defaultMaterialIds'>
): PackageComponent[] {
  if (!pkg) return [];
  if (Array.isArray(pkg.components) && pkg.components.length > 0) {
    return pkg.components
      .filter((c) => Boolean(c.materialId) && Number(c.quantity) > 0)
      .map((c) => ({ materialId: c.materialId, quantity: Number(c.quantity) }));
  }
  return (pkg.defaultMaterialIds ?? [])
    .filter(Boolean)
    .map((materialId) => ({ materialId, quantity: 1 }));
}

/**
 * Quy đổi 1 công việc thành số lượng từng `materialId` cần xuất kho.
 * - Chỉ tính khi việc chưa xóa và trạng thái === 'da_xong' (hoặc khi tính nhu cầu việc Hẹn với ignoreStatus = true).
 * - Ưu tiên `job.items` (nếu đã chọn vật tư cụ thể); nếu items trống mà có `packageId` thì bung thành phần gói.
 */
export function resolveJobMaterialQuantities(
  job: Pick<Job, 'status' | 'deleted' | 'items' | 'packageId'>,
  packages: ServicePackage[],
  options?: { ignoreStatus?: boolean }
): Map<string, number> {
  const result = new Map<string, number>();
  if (job.deleted) return result;
  if (!options?.ignoreStatus && job.status !== 'da_xong') return result;

  const itemsWithMat = (job.items ?? []).filter(
    (it) => Boolean(it.materialId) && Number(it.quantity) > 0
  );

  if (itemsWithMat.length > 0) {
    for (const it of itemsWithMat) {
      const mid = it.materialId!;
      result.set(mid, (result.get(mid) ?? 0) + Number(it.quantity));
    }
    return result;
  }

  if (job.packageId) {
    const pkg = packages.find((p) => !p.deleted && p.id === job.packageId);
    for (const comp of getPackageComponents(pkg)) {
      result.set(comp.materialId, (result.get(comp.materialId) ?? 0) + comp.quantity);
    }
  }

  return result;
}

/** Chênh lệch tồn kho có dấu của 1 dòng phát sinh trong sổ stockMovements */
export function getMovementSignedDelta(m: Pick<StockMovement, 'type' | 'quantity'>): number {
  const q = Number(m.quantity) || 0;
  switch (m.type) {
    case 'dau-ky':
    case 'nhap':
    case 'hoan':
      return Math.abs(q);
    case 'xuat':
      return -Math.abs(q);
    case 'dieu-chinh':
      return q;
  }
}

function compareMovementsChrono(a: StockMovement, b: StockMovement): number {
  const da = a.date || '';
  const db = b.date || '';
  if (da !== db) return da.localeCompare(db);
  // Tồn đầu kỳ luôn xếp trước nhập/xuất trong cùng ngày
  const rank = (t: StockMovementType) =>
    t === 'dau-ky' ? 0 : t === 'nhap' ? 1 : t === 'hoan' ? 2 : t === 'xuat' ? 3 : 4;
  if (rank(a.type) !== rank(b.type)) return rank(a.type) - rank(b.type);
  const ta = a.createdAt || a.updatedAt || '';
  const tb = b.createdAt || b.updatedAt || '';
  if (ta !== tb) return ta.localeCompare(tb);
  return a.id.localeCompare(b.id);
}

/**
 * Tính tồn kho & giá vốn bình quân di động cho 1 vật tư từ toàn bộ sổ phát sinh đến mốc ngày (tùy chọn).
 * - Tồn kho LUÔN tính từ tổng sổ phát sinh (CRDT-safe cho đồng bộ 2 máy).
 * - Giá vốn bình quân cập nhật theo bình quân gia quyền mỗi lần Nhập kho / Tồn đầu kỳ.
 */
export function computeMaterialBalanceAndAvgCost(params: {
  material?: Pick<Material, 'importPrice'>;
  movements: StockMovement[];
  upToDate?: string; // ISO YYYY-MM-DD (bao gồm ngày này)
}): { stockQty: number; avgCost: number; stockValue: number } {
  const list = params.movements
    .filter((m) => !m.deleted && (!params.upToDate || (m.date || '') <= params.upToDate))
    .sort(compareMovementsChrono);

  const fallbackPrice = Math.max(0, Number(params.material?.importPrice) || 0);
  if (list.length === 0) {
    return { stockQty: 0, avgCost: fallbackPrice, stockValue: 0 };
  }

  let qty = 0;
  let avgCost = fallbackPrice;
  let hasPricedIn = false;

  for (const m of list) {
    const delta = getMovementSignedDelta(m);
    const unitCost = Math.max(0, Number(m.unitCost) || 0);

    if (m.type === 'dau-ky' || m.type === 'nhap') {
      const addQty = Math.abs(delta);
      const effectiveInCost = unitCost > 0 ? unitCost : hasPricedIn ? avgCost : fallbackPrice;
      if (qty > 0 && (hasPricedIn || effectiveInCost > 0)) {
        const baseCost = hasPricedIn ? avgCost : effectiveInCost;
        avgCost = Math.round((qty * baseCost + addQty * effectiveInCost) / (qty + addQty));
      } else if (effectiveInCost > 0) {
        avgCost = Math.round(effectiveInCost);
      }
      if (effectiveInCost > 0) hasPricedIn = true;
      qty += addQty;
    } else if (m.type === 'hoan') {
      const addQty = Math.abs(delta);
      if (qty >= 0 && unitCost > 0 && hasPricedIn && qty + addQty > 0) {
        avgCost = Math.round((qty * avgCost + addQty * unitCost) / (qty + addQty));
      } else if (!hasPricedIn && unitCost > 0) {
        avgCost = Math.round(unitCost);
        hasPricedIn = true;
      }
      qty += addQty;
    } else if (m.type === 'xuat') {
      qty -= Math.abs(delta);
    } else if (m.type === 'dieu-chinh') {
      if (!hasPricedIn && unitCost > 0 && delta > 0) {
        avgCost = Math.round(unitCost);
        hasPricedIn = true;
      }
      qty += delta;
    }
  }

  return {
    stockQty: qty,
    avgCost: Math.max(0, Math.round(avgCost)),
    stockValue: Math.round(qty * Math.max(0, Math.round(avgCost))),
  };
}

/**
 * Tính các dòng phát sinh `stockMovements` cần thêm mới (append-only) để đồng bộ tồn kho cho 1 công việc:
 * - Chuyển sang "Đã xong" -> thêm dòng `xuat` theo đúng vật tư/gói.
 * - Lưu lại việc đã xong không đổi số lượng -> trả về mảng rỗng (KHÔNG BAO GIỜ trừ 2 lần).
 * - Sửa tăng/giảm số lượng hoặc đổi vật tư -> chỉ ghi đúng phần chênh lệch (`xuat` thêm hoặc `hoan` lại).
 * - Hủy, xóa hoặc chuyển ngược khỏi "Đã xong" -> tự tạo dòng `hoan` toàn bộ số đã xuất.
 * - Việc cũ nhập từ Excel đã "Đã xong" từ trước Chặng 5 -> KHÔNG trừ ngược kho, giữ nguyên vốn cũ lệch 0đ!
 */
export function computeJobStockDeltaMovements(params: {
  job: Job;
  prevJob?: Job;
  existingJobMovements: StockMovement[];
  packages: ServicePackage[];
  avgCostByMaterial: Map<string, number>;
  deviceId: string;
  nowISO: string;
  todayISO: string;
  jobLabel?: string;
}): { movementsToAdd: StockMovement[]; markInventoryTracked: boolean } {
  const {
    job,
    prevJob,
    existingJobMovements,
    packages,
    avgCostByMaterial,
    deviceId,
    nowISO,
    todayISO,
    jobLabel,
  } = params;

  const activeJobMovements = existingJobMovements.filter(
    (m) => !m.deleted && m.jobId === job.id
  );

  // Tính tổng đã xuất ròng cho việc này (xuat - hoan)
  const deductedByMat = new Map<string, number>();
  for (const m of activeJobMovements) {
    if (m.type === 'xuat') {
      deductedByMat.set(m.materialId, (deductedByMat.get(m.materialId) ?? 0) + Math.abs(m.quantity));
    } else if (m.type === 'hoan') {
      deductedByMat.set(m.materialId, (deductedByMat.get(m.materialId) ?? 0) - Math.abs(m.quantity));
    }
  }

  const hasEverDeducted = Array.from(deductedByMat.values()).some((v) => v > 0);

  // Quy tắc mục 3.7 & Chặng 6C.2:
  // - KHÔNG trừ ngược kho cho việc cũ nhập từ Excel đã "Đã xong" trước Chặng 5!
  // - Việc nhập bù (`isBackfill`) mặc định KHÔNG trừ kho trừ khi người dùng chủ động bật công tắc Trừ kho (`inventoryTracked = true`).
  if (
    job.isBackfill &&
    !job.inventoryTracked &&
    !hasEverDeducted &&
    !job.deleted
  ) {
    return { movementsToAdd: [], markInventoryTracked: false };
  }

  if (
    job.importedFromExcel &&
    !job.inventoryTracked &&
    !hasEverDeducted &&
    prevJob?.status === 'da_xong' &&
    job.status === 'da_xong' &&
    !job.deleted
  ) {
    return { movementsToAdd: [], markInventoryTracked: false };
  }

  const desiredByMat = resolveJobMaterialQuantities(job, packages);
  const allMatIds = new Set<string>([...deductedByMat.keys(), ...desiredByMat.keys()]);

  const itemImportPriceByMat = new Map<string, number>();
  for (const it of job.items ?? []) {
    if (it.materialId && it.importPrice > 0) {
      itemImportPriceByMat.set(it.materialId, it.importPrice);
    }
  }

  const movementsToAdd: StockMovement[] = [];
  const labelSuffix = jobLabel ? ` (${jobLabel})` : '';

  for (const materialId of allMatIds) {
    const prevNet = deductedByMat.get(materialId) ?? 0;
    const desired = desiredByMat.get(materialId) ?? 0;
    const diff = desired - prevNet;
    if (diff === 0) continue;

    const unitCost =
      avgCostByMaterial.get(materialId) ?? itemImportPriceByMat.get(materialId) ?? 0;

    if (diff > 0) {
      movementsToAdd.push({
        id: newUUID(),
        materialId,
        type: 'xuat',
        quantity: diff,
        unitCost,
        date: job.executionDate || todayISO,
        jobId: job.id,
        note: `Xuất dùng cho công việc Đã xong${labelSuffix}`,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    } else {
      const reason = job.deleted
        ? 'xóa việc'
        : job.status === 'huy'
          ? 'hủy việc'
          : job.status !== 'da_xong'
            ? 'chuyển trạng thái khỏi Đã xong'
            : 'giảm số lượng vật tư';
      movementsToAdd.push({
        id: newUUID(),
        materialId,
        type: 'hoan',
        quantity: Math.abs(diff),
        unitCost,
        date: todayISO,
        jobId: job.id,
        note: `Hoàn kho do ${reason}${labelSuffix}`,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    }
  }

  const markInventoryTracked =
    Boolean(job.inventoryTracked) ||
    hasEverDeducted ||
    (job.status === 'da_xong' && !job.deleted && desiredByMat.size > 0);

  return { movementsToAdd, markInventoryTracked };
}

export type StockAlertStatus = 'am' | 'het' | 'sap_het' | 'du' | 'chua_theo_doi';

export interface MaterialInventorySummary {
  material: Material;
  unit: string;
  stockQty: number;
  avgCost: number;
  stockValue: number;
  minStock: number;
  usedLast90Days: number;
  forecast30Days: number;
  scheduledDemand: number;
  effectiveThreshold: number;
  suggestedBuyQty: number;
  status: StockAlertStatus;
  isTrackedInStock: boolean;
  isLowOrOut: boolean;
  isNegative: boolean;
  isSlowMoving90Days: boolean;
  lastMovementDate?: string;
  movements: StockMovement[];
}

export interface InventorySnapshot {
  items: MaterialInventorySummary[];
  lowOrOutItems: MaterialInventorySummary[];
  negativeItems: MaterialInventorySummary[];
  slowMovingItems: MaterialInventorySummary[];
  totalStockQty: number;
  totalStockValue: number;
  avgCostByMaterial: Map<string, number>;
}

/**
 * Tổng hợp toàn bộ trạng thái tồn kho, giá vốn bình quân, cảnh báo sắp hết & dự báo 90 ngày + lịch hẹn.
 */
export function computeInventorySnapshot(params: {
  materials: Material[];
  stockMovements: StockMovement[];
  inventory?: InventoryItem[];
  jobs?: Job[];
  packages?: ServicePackage[];
  settings?: Pick<AppSettings, 'defaultMinStock' | 'defaultCoreMaterials'>;
  todayISO: string;
}): InventorySnapshot {
  const activeMaterials = params.materials.filter((m) => !m.deleted);
  const activeMovements = params.stockMovements.filter((m) => !m.deleted);
  const activeInv = (params.inventory ?? []).filter((i) => !i.deleted);
  const activeJobs = (params.jobs ?? []).filter((j) => !j.deleted);
  const activePkgs = (params.packages ?? []).filter((p) => !p.deleted);
  const defaultMin = Math.max(0, params.settings?.defaultMinStock ?? 2);
  const cutoff90 = addDaysISO(params.todayISO, -90);

  const invByMat = new Map<string, InventoryItem>();
  for (const inv of activeInv) {
    if (inv.materialId) invByMat.set(inv.materialId, inv);
  }

  const movementsByMat = new Map<string, StockMovement[]>();
  for (const m of activeMovements) {
    const arr = movementsByMat.get(m.materialId) ?? [];
    arr.push(m);
    movementsByMat.set(m.materialId, arr);
  }

  // Nhu cầu vật tư cho các việc đã Hẹn (dùng thêm vật tư mặc định thay lõi nếu việc hẹn chưa chọn vật tư/gói)
  const scheduledDemandByMat = new Map<string, number>();
  for (const j of activeJobs) {
    if (j.status !== 'hen') continue;
    const req = resolveJobMaterialQuantities(j, activePkgs, { ignoreStatus: true });
    if (req.size === 0 && j.serviceTypes?.includes('thay_loi')) {
      const targetGroups =
        j.coreGroupsReplaced && j.coreGroupsReplaced.length > 0
          ? j.coreGroupsReplaced
          : (['loi_tho'] as const);
      for (const cg of targetGroups) {
        if (cg === 'loi_tho' || cg === 'loi_ro') {
          const def = resolveDefaultMaterialForCoreGroup({
            coreGroup: cg,
            materials: activeMaterials,
            settings: params.settings,
          });
          if (def) {
            req.set(def.material.id, (req.get(def.material.id) ?? 0) + def.quantity);
          }
        }
      }
    }
    for (const [mid, q] of req.entries()) {
      scheduledDemandByMat.set(mid, (scheduledDemandByMat.get(mid) ?? 0) + q);
    }
  }

  const items: MaterialInventorySummary[] = [];
  const avgCostByMaterial = new Map<string, number>();

  for (const mat of activeMaterials) {
    const movs = movementsByMat.get(mat.id) ?? [];
    const invItem = invByMat.get(mat.id);
    const { stockQty, avgCost, stockValue } = computeMaterialBalanceAndAvgCost({
      material: mat,
      movements: movs,
    });
    avgCostByMaterial.set(mat.id, avgCost);

    const unit = mat.unit?.trim() || invItem?.unit?.trim() || getDefaultUnitForGroup(mat.group);
    const minStock =
      typeof mat.minStock === 'number'
        ? Math.max(0, mat.minStock)
        : typeof invItem?.minStock === 'number'
          ? Math.max(0, invItem.minStock)
          : defaultMin;

    let usedLast90Days = 0;
    let hasOutIn90Days = false;
    let oldestInDate = '';
    for (const m of movs) {
      if ((m.date || '') >= cutoff90) {
        if (m.type === 'xuat') {
          usedLast90Days += Math.abs(m.quantity);
          hasOutIn90Days = true;
        } else if (m.type === 'hoan') {
          usedLast90Days -= Math.abs(m.quantity);
        }
      }
      if ((m.type === 'dau-ky' || m.type === 'nhap') && m.date) {
        if (!oldestInDate || m.date < oldestInDate) oldestInDate = m.date;
      }
    }
    usedLast90Days = Math.max(0, usedLast90Days);
    const forecast30Days = usedLast90Days > 0 ? Math.ceil(usedLast90Days / 3) : 0;
    const scheduledDemand = scheduledDemandByMat.get(mat.id) ?? 0;

    // Ngưỡng hiệu dụng = max(mức tối thiểu, nhu cầu lịch hẹn + dự báo dùng 30 ngày nếu có tốc độ dùng)
    const effectiveThreshold = Math.max(minStock, scheduledDemand);
    const isTrackedInStock =
      movs.length > 0 ||
      typeof mat.minStock === 'number' ||
      Boolean(invItem) ||
      scheduledDemand > 0;

    const isNegative = stockQty < 0;
    let status: StockAlertStatus = 'chua_theo_doi';
    if (isNegative) {
      status = 'am';
    } else if (!isTrackedInStock) {
      status = 'chua_theo_doi';
    } else if (stockQty === 0) {
      status = 'het';
    } else if (stockQty <= effectiveThreshold) {
      status = 'sap_het';
    } else {
      status = 'du';
    }

    const isLowOrOut = status === 'am' || status === 'het' || status === 'sap_het';
    const targetRestock = Math.max(effectiveThreshold + 2, scheduledDemand + forecast30Days);
    const suggestedBuyQty = isLowOrOut ? Math.max(1, targetRestock - stockQty) : 0;

    const sortedDesc = [...movs].sort((a, b) => compareMovementsChrono(b, a));
    const isSlowMoving90Days =
      stockQty > 0 && !hasOutIn90Days && Boolean(oldestInDate) && oldestInDate <= cutoff90;

    items.push({
      material: mat,
      unit,
      stockQty,
      avgCost,
      stockValue,
      minStock,
      usedLast90Days,
      forecast30Days,
      scheduledDemand,
      effectiveThreshold,
      suggestedBuyQty,
      status,
      isTrackedInStock,
      isLowOrOut,
      isNegative,
      isSlowMoving90Days,
      lastMovementDate: sortedDesc[0]?.date,
      movements: sortedDesc,
    });
  }

  // Sắp xếp: Tồn âm -> Hết hàng -> Sắp hết -> Có tồn -> Chưa theo dõi
  const statusRank: Record<StockAlertStatus, number> = {
    am: 0,
    het: 1,
    sap_het: 2,
    du: 3,
    chua_theo_doi: 4,
  };
  items.sort((a, b) => {
    if (statusRank[a.status] !== statusRank[b.status]) {
      return statusRank[a.status] - statusRank[b.status];
    }
    if (b.stockQty !== a.stockQty && a.status === 'du') return b.stockQty - a.stockQty;
    return a.material.name.localeCompare(b.material.name, 'vi');
  });

  const lowOrOutItems = items.filter((i) => i.isLowOrOut);
  const negativeItems = items.filter((i) => i.isNegative);
  const slowMovingItems = items.filter((i) => i.isSlowMoving90Days);

  return {
    items,
    lowOrOutItems,
    negativeItems,
    slowMovingItems,
    totalStockQty: items.reduce((s, i) => s + i.stockQty, 0),
    totalStockValue: items.reduce((s, i) => s + i.stockValue, 0),
    avgCostByMaterial,
  };
}

/** Tạo nội dung "Danh sách đi mua vật tư" để chép gửi Zalo nhà cung cấp */
export function buildPurchaseListText(lowItems: MaterialInventorySummary[]): string {
  if (lowItems.length === 0) return 'Hiện tại kho vật tư đều đang đủ dùng.';
  const lines = ['Danh sách vật tư cần nhập thêm:'];
  lowItems.forEach((item, idx) => {
    const qty = Math.max(1, item.suggestedBuyQty);
    const statusNote =
      item.stockQty < 0
        ? `tồn âm ${item.stockQty}`
        : item.stockQty === 0
          ? 'đã hết'
          : `còn ${item.stockQty}`;
    lines.push(
      `${idx + 1}. ${item.material.name}: mua thêm ${qty} ${item.unit} (${statusNote})`
    );
  });
  return lines.join('\n');
}

// =========================================================================
// BÁO CÁO KHO THÁNG (Nhập – Xuất – Tồn: Đầu kỳ + Nhập - Xuất = Cuối kỳ)
// =========================================================================

export interface MonthlyInventoryRow {
  material: Material;
  unit: string;
  openingQty: number;
  /** Tổng tăng trong tháng (nhập + tồn đầu kỳ trong tháng + hoàn kho + điều chỉnh tăng) */
  inQty: number;
  /** Tổng giảm trong tháng (xuất dùng việc + điều chỉnh giảm) */
  outQty: number;
  /** Chi tiết phụ */
  purchaseInQty: number;
  refundInQty: number;
  jobOutQty: number;
  adjustNetQty: number;
  closingQty: number; // LUÔN bằng openingQty + inQty - outQty
  closingAvgCost: number;
  closingValue: number;
  inValue: number;
  outValue: number;
}

export interface MonthlyInventoryReport {
  monthKey: string; // YYYY-MM
  rows: MonthlyInventoryRow[];
  topUsed: MonthlyInventoryRow[];
  totalOpeningQty: number;
  totalInQty: number;
  totalOutQty: number;
  totalClosingQty: number;
  totalInValue: number;
  totalOutValue: number;
  totalClosingValue: number;
}

export function computeMonthlyInventoryReport(params: {
  monthKey: string; // YYYY-MM
  materials: Material[];
  stockMovements: StockMovement[];
  inventory?: InventoryItem[];
}): MonthlyInventoryReport {
  const { monthKey } = params;
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthStart = `${monthKey}-01`;
  const monthEnd = `${monthKey}-${String(lastDay).padStart(2, '0')}`;

  const activeMaterials = params.materials.filter((x) => !x.deleted);
  const activeMovements = params.stockMovements.filter((x) => !x.deleted);
  const invByMat = new Map(
    (params.inventory ?? [])
      .filter((i) => !i.deleted && i.materialId)
      .map((i) => [i.materialId!, i])
  );

  const movByMat = new Map<string, StockMovement[]>();
  for (const mv of activeMovements) {
    const arr = movByMat.get(mv.materialId) ?? [];
    arr.push(mv);
    movByMat.set(mv.materialId, arr);
  }

  const rows: MonthlyInventoryRow[] = [];

  for (const mat of activeMaterials) {
    const movs = movByMat.get(mat.id) ?? [];
    let openingQty = 0;
    let inQty = 0;
    let outQty = 0;
    let purchaseInQty = 0;
    let refundInQty = 0;
    let jobOutQty = 0;
    let adjustNetQty = 0;
    let inValue = 0;
    let outValue = 0;

    for (const mv of movs) {
      const d = mv.date || '';
      const delta = getMovementSignedDelta(mv);
      const cost = Math.max(0, Number(mv.unitCost) || mat.importPrice || 0);

      if (d < monthStart) {
        openingQty += delta;
      } else if (d >= monthStart && d <= monthEnd) {
        if (delta > 0) {
          inQty += delta;
          inValue += Math.round(delta * cost);
        } else if (delta < 0) {
          outQty += Math.abs(delta);
          outValue += Math.round(Math.abs(delta) * cost);
        }

        if (mv.type === 'nhap' || mv.type === 'dau-ky') purchaseInQty += Math.abs(mv.quantity);
        else if (mv.type === 'hoan') refundInQty += Math.abs(mv.quantity);
        else if (mv.type === 'xuat') jobOutQty += Math.abs(mv.quantity);
        else if (mv.type === 'dieu-chinh') adjustNetQty += mv.quantity;
      }
    }

    const closingQty = openingQty + inQty - outQty;
    // Chỉ đưa vào báo cáo tháng các vật tư có số dư hoặc có phát sinh
    if (openingQty === 0 && inQty === 0 && outQty === 0 && closingQty === 0) continue;

    const balAtEnd = computeMaterialBalanceAndAvgCost({
      material: mat,
      movements: movs,
      upToDate: monthEnd,
    });
    const invItem = invByMat.get(mat.id);
    const unit = mat.unit?.trim() || invItem?.unit?.trim() || getDefaultUnitForGroup(mat.group);

    rows.push({
      material: mat,
      unit,
      openingQty,
      inQty,
      outQty,
      purchaseInQty,
      refundInQty,
      jobOutQty,
      adjustNetQty,
      closingQty,
      closingAvgCost: balAtEnd.avgCost,
      closingValue: Math.round(closingQty * balAtEnd.avgCost),
      inValue,
      outValue,
    });
  }

  rows.sort((a, b) => {
    if (b.outQty !== a.outQty) return b.outQty - a.outQty;
    if (b.closingValue !== a.closingValue) return b.closingValue - a.closingValue;
    return a.material.name.localeCompare(b.material.name, 'vi');
  });

  const topUsed = [...rows]
    .filter((r) => r.jobOutQty > 0)
    .sort((a, b) => b.jobOutQty - a.jobOutQty)
    .slice(0, 5);

  return {
    monthKey,
    rows,
    topUsed,
    totalOpeningQty: rows.reduce((s, r) => s + r.openingQty, 0),
    totalInQty: rows.reduce((s, r) => s + r.inQty, 0),
    totalOutQty: rows.reduce((s, r) => s + r.outQty, 0),
    totalClosingQty: rows.reduce((s, r) => s + r.closingQty, 0),
    totalInValue: rows.reduce((s, r) => s + r.inValue, 0),
    totalOutValue: rows.reduce((s, r) => s + r.outValue, 0),
    totalClosingValue: rows.reduce((s, r) => s + r.closingValue, 0),
  };
}
