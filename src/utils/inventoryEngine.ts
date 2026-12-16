import type {
  ActiveStockAuditLock,
  AppSettings,
  InventoryItem,
  Job,
  Material,
  MaterialGroup,
  PackageComponent,
  ServicePackage,
  StockAudit,
  StockAuditDraftEntry,
  StockAuditItem,
  StockAuditReason,
  StockMovement,
  StockMovementType,
} from '../types/models.ts';
import { resolveDefaultMaterialForCoreGroup } from './defaultCoreMaterials.ts';
import { addDaysISO, diffDaysISO } from './dueEngine.ts';
import { formatMoney, MATERIAL_GROUP_LABELS } from './format.ts';
import { newUUID } from './uuid.ts';

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  'dau-ky': 'Tồn đầu kỳ',
  nhap: 'Nhập kho',
  xuat: 'Xuất dùng việc',
  hoan: 'Hoàn kho',
  'dieu-chinh': 'Kiểm kho / Điều chỉnh',
  'kiem-ke': 'Kiểm kê',
};

export const STOCK_AUDIT_REASON_LABELS: Record<StockAuditReason, string> = {
  dung_chua_ghi: 'Dùng chưa ghi',
  nhap_chua_ghi: 'Nhập chưa ghi',
  hong_bao_hanh: 'Hỏng/bảo hành',
  cho_tang: 'Cho/tặng',
  khong_ro: 'Không rõ',
};

export const STOCK_AUDIT_UNDO_MAX_DAYS = 7;

export const MATERIAL_GROUP_ORDER: MaterialGroup[] = [
  'loi_tho',
  'loi_ro',
  'cum_chuc_nang',
  'phu_kien',
  'may',
];

/**
 * Lấy bản Kiểm kho gần nhất chưa bị xóa (mốc chuẩn hiện hành).
 * Nếu truyền `upToDate`, chỉ lấy mốc có `auditDate <= upToDate`.
 */
export function getLatestStockAudit(
  stockAudits?: StockAudit[],
  upToDate?: string
): StockAudit | undefined {
  if (!stockAudits || stockAudits.length === 0) return undefined;
  const active = stockAudits.filter(
    (a) => !a.deleted && (!upToDate || (a.auditDate || '') <= upToDate)
  );
  if (active.length === 0) return undefined;
  active.sort((a, b) => {
    const ca = a.completedAt || a.auditDate || '';
    const cb = b.completedAt || b.auditDate || '';
    if (cb !== ca) return cb.localeCompare(ca);
    const da = a.auditDate || '';
    const db = b.auditDate || '';
    if (db !== da) return db.localeCompare(da);
    return b.id.localeCompare(a.id);
  });
  return active[0];
}

/** Kiểm tra 1 ngày YYYY-MM-DD có nằm TRƯỚC ngày chốt mốc kiểm kho gần nhất không */
export function isDateBeforeAuditBaseline(
  dateISO: string | undefined,
  latestAudit: StockAudit | undefined
): boolean {
  if (!latestAudit || !dateISO) return false;
  return dateISO.slice(0, 10) < latestAudit.auditDate.slice(0, 10);
}

/**
 * Kiểm tra 1 chuyển động kho có phát sinh SAU mốc kiểm kho chuẩn hay không:
 * - Bản thân dòng 'kiem-ke' gắn với mốc đó KHÔNG cộng đúp (đã nằm trong finalBaselineQty).
 * - Ngày < auditDate -> TRƯỚC mốc (bỏ qua, không ảnh hưởng tồn hiện tại).
 * - Ngày > auditDate -> SAU mốc (luôn cộng/trừ vào tồn).
 * - Ngày === auditDate -> so thời điểm createdAt/updatedAt > completedAt.
 */
export function isMovementAfterAuditBaseline(
  movement: Pick<StockMovement, 'date' | 'createdAt' | 'updatedAt' | 'auditId' | 'type'>,
  latestAudit: StockAudit | undefined
): boolean {
  if (!latestAudit) return true;
  if (movement.auditId && movement.auditId === latestAudit.id) return false;
  const mvDate = (movement.date || '').slice(0, 10);
  const auditDate = (latestAudit.auditDate || '').slice(0, 10);
  if (!mvDate) return false;
  if (mvDate < auditDate) return false;
  if (mvDate > auditDate) return true;
  const mvTs = movement.createdAt || movement.updatedAt || '';
  const auditTs = latestAudit.completedAt || '';
  if (mvTs && auditTs) {
    return mvTs > auditTs;
  }
  return false;
}

/**
 * Kiểm tra 1 công việc có thuộc kỳ TRƯỚC mốc kiểm kho gần nhất không:
 * - Nếu ngày thi công (hoặc ngày cũ của prevJob) < latestAudit.auditDate -> TRƯỚC mốc (tạo/sửa/xóa KHÔNG đổi tồn).
 * - Nếu cùng ngày với latestAudit.auditDate và đã từng tạo/xuất kho trước lúc chốt mốc -> TRƯỚC mốc.
 */
export function isJobBeforeAuditBaseline(
  job: Pick<Job, 'executionDate' | 'scheduledDate' | 'contactDate' | 'createdAt'>,
  latestAudit: StockAudit | undefined,
  prevJob?: Pick<Job, 'executionDate' | 'scheduledDate' | 'contactDate' | 'createdAt'>,
  existingJobMovements?: StockMovement[]
): boolean {
  if (!latestAudit) return false;
  const effectiveDate = (
    job.executionDate ||
    prevJob?.executionDate ||
    job.scheduledDate ||
    job.contactDate ||
    ''
  ).slice(0, 10);
  const auditDate = (latestAudit.auditDate || '').slice(0, 10);
  if (effectiveDate && effectiveDate < auditDate) {
    return true;
  }
  if (effectiveDate && effectiveDate === auditDate && latestAudit.completedAt) {
    const earliestMvTs = (existingJobMovements ?? [])
      .filter((m) => !m.deleted)
      .map((m) => m.createdAt || m.updatedAt || '')
      .filter(Boolean)
      .sort()[0];
    if (earliestMvTs && earliestMvTs <= latestAudit.completedAt) {
      return true;
    }
    const createdTs = prevJob?.createdAt || job.createdAt || '';
    if (createdTs && createdTs <= latestAudit.completedAt) {
      return true;
    }
  }
  return false;
}

export function getDefaultUnitForGroup(group: MaterialGroup): string {
  if (group === 'loi_tho' || group === 'cum_chuc_nang') return 'bộ';
  return 'cái';
}

/** Gộp các dòng thành phần gói trùng materialId bằng cách cộng dồn số lượng (không tạo dòng trùng) */
export function mergePackageComponents(components: PackageComponent[]): PackageComponent[] {
  const byId = new Map<string, number>();
  for (const c of components) {
    if (!c?.materialId) continue;
    const qty = Math.round(Number(c.quantity) || 0);
    if (qty <= 0) continue;
    byId.set(c.materialId, (byId.get(c.materialId) ?? 0) + qty);
  }
  return Array.from(byId.entries()).map(([materialId, quantity]) => ({ materialId, quantity }));
}

/** Thêm 1 vật tư vào danh sách thành phần gói; nếu đã tồn tại thì cộng dồn số lượng, không tạo dòng trùng */
export function addOrMergePackageComponent(
  list: PackageComponent[],
  materialId: string,
  quantity = 1
): PackageComponent[] {
  const cleanId = (materialId || '').trim();
  const addQty = Math.max(1, Math.round(Number(quantity) || 1));
  if (!cleanId) return mergePackageComponents(list);
  return mergePackageComponents([...list, { materialId: cleanId, quantity: addQty }]);
}

/** Lấy danh sách thành phần vật tư chuẩn hóa của 1 gói (ưu tiên components, fallback defaultMaterialIds, tự gộp trùng) */
export function getPackageComponents(
  pkg?: Pick<ServicePackage, 'components' | 'defaultMaterialIds'>
): PackageComponent[] {
  if (!pkg) return [];
  if (Array.isArray(pkg.components) && pkg.components.length > 0) {
    return mergePackageComponents(pkg.components);
  }
  return mergePackageComponents(
    (pkg.defaultMaterialIds ?? [])
      .filter(Boolean)
      .map((materialId) => ({ materialId, quantity: 1 }))
  );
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
    case 'kiem-ke':
      return q;
  }
}

function compareMovementsChrono(a: StockMovement, b: StockMovement): number {
  const da = a.date || '';
  const db = b.date || '';
  if (da !== db) return da.localeCompare(db);
  // Tồn đầu kỳ luôn xếp trước nhập/xuất trong cùng ngày
  const rank = (t: StockMovementType) =>
    t === 'dau-ky'
      ? 0
      : t === 'nhap'
        ? 1
        : t === 'hoan'
          ? 2
          : t === 'xuat'
            ? 3
            : t === 'dieu-chinh'
              ? 4
              : 5;
  if (rank(a.type) !== rank(b.type)) return rank(a.type) - rank(b.type);
  const ta = a.createdAt || a.updatedAt || '';
  const tb = b.createdAt || b.updatedAt || '';
  if (ta !== tb) return ta.localeCompare(tb);
  return a.id.localeCompare(b.id);
}

/**
 * Tính tồn kho & giá vốn bình quân di động cho 1 vật tư từ sổ phát sinh và mốc kiểm kho chuẩn.
 * - Nếu đã có mốc kiểm kho gần nhất (Chặng 6C.3) bao gồm vật tư này:
 *   tồn hiện tại = `finalBaselineQty` ở mốc kiểm kho + tổng nhập/xuất phát sinh SAU mốc.
 *   Các phát sinh ngày TRƯỚC mốc không làm thay đổi tồn hiện tại, nhưng lịch sử nhập/xuất vẫn được giữ nguyên.
 * - Nếu chưa có mốc kiểm kho: tồn tính từ tổng sổ phát sinh như trước đây.
 * - Giá vốn bình quân cập nhật theo bình quân gia quyền từ toàn bộ lịch sử nhập kho.
 */
export function computeMaterialBalanceAndAvgCost(params: {
  material?: Pick<Material, 'importPrice'> & { id?: string };
  materialId?: string;
  movements: StockMovement[];
  stockAudits?: StockAudit[];
  upToDate?: string; // ISO YYYY-MM-DD (bao gồm ngày này)
}): { stockQty: number; avgCost: number; stockValue: number } {
  const explicitMatId = params.materialId || params.material?.id;
  const list = params.movements
    .filter(
      (m) =>
        !m.deleted &&
        (!explicitMatId || m.materialId === explicitMatId) &&
        (!params.upToDate || (m.date || '') <= params.upToDate)
    )
    .sort(compareMovementsChrono);

  const fallbackPrice = Math.max(0, Number(params.material?.importPrice) || 0);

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
    } else if (m.type === 'dieu-chinh' || m.type === 'kiem-ke') {
      if (!hasPricedIn && unitCost > 0 && delta > 0) {
        avgCost = Math.round(unitCost);
        hasPricedIn = true;
      }
      qty += delta;
    }
  }

  // Áp dụng MỐC CHUẨN từ lần kiểm kho gần nhất (nếu có)
  const matId = params.materialId || params.material?.id || list[0]?.materialId;
  const latestAudit = getLatestStockAudit(params.stockAudits, params.upToDate);
  if (latestAudit && matId) {
    const auditItem = latestAudit.items.find((it) => it.materialId === matId);
    if (auditItem) {
      let baselineQty =
        typeof auditItem.finalBaselineQty === 'number'
          ? auditItem.finalBaselineQty
          : auditItem.countedQty + (auditItem.concurrentDelta ?? 0);
      for (const m of list) {
        if (isMovementAfterAuditBaseline(m, latestAudit)) {
          baselineQty += getMovementSignedDelta(m);
        }
      }
      qty = baselineQty;
      if (!hasPricedIn && auditItem.unitCost > 0) {
        avgCost = Math.round(auditItem.unitCost);
      }
    }
  }

  const roundedAvg = Math.max(0, Math.round(avgCost));
  return {
    stockQty: qty,
    avgCost: roundedAvg,
    stockValue: Math.round(qty * roundedAvg),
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
  stockAudits?: StockAudit[];
}): {
  movementsToAdd: StockMovement[];
  markInventoryTracked: boolean;
  blockedByAuditBaseline?: boolean;
} {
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
    stockAudits,
  } = params;

  // Chặng 6C.3: Việc có ngày TRƯỚC mốc kiểm kho gần nhất -> tạo mới, sửa hay xóa đều KHÔNG làm đổi tồn hiện tại
  // (kể cả việc nhập bù 6C.2 có bật "Trừ kho").
  const latestAudit = getLatestStockAudit(stockAudits);
  if (isJobBeforeAuditBaseline(job, latestAudit, prevJob, existingJobMovements)) {
    return {
      movementsToAdd: [],
      markInventoryTracked: Boolean(job.inventoryTracked),
      blockedByAuditBaseline: true,
    };
  }

  const activeJobMovements = existingJobMovements.filter(
    (m) => !m.deleted && m.jobId === job.id
  );

  // Tính tổng đã xuất ròng cho việc này (xuat - hoan) & đơn giá vốn lúc xuất gốc (Chặng 7B.3 – B7)
  const deductedByMat = new Map<string, number>();
  const exportCostStatsByMat = new Map<string, { totalQty: number; totalValue: number }>();
  for (const m of activeJobMovements) {
    if (m.type === 'xuat') {
      const q = Math.abs(m.quantity);
      deductedByMat.set(m.materialId, (deductedByMat.get(m.materialId) ?? 0) + q);
      const uc = Math.max(0, Number(m.unitCost) || 0);
      if (q > 0 && uc > 0) {
        const cur = exportCostStatsByMat.get(m.materialId) ?? { totalQty: 0, totalValue: 0 };
        cur.totalQty += q;
        cur.totalValue += q * uc;
        exportCostStatsByMat.set(m.materialId, cur);
      }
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
      const origExport = exportCostStatsByMat.get(materialId);
      const refundUnitCost =
        origExport && origExport.totalQty > 0
          ? Math.round(origExport.totalValue / origExport.totalQty)
          : unitCost;
      movementsToAdd.push({
        id: newUUID(),
        materialId,
        type: 'hoan',
        quantity: Math.abs(diff),
        unitCost: refundUnitCost,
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
  latestAudit?: StockAudit;
}

/**
 * Tổng hợp toàn bộ trạng thái tồn kho, giá vốn bình quân, cảnh báo sắp hết & dự báo 90 ngày + lịch hẹn.
 */
export function computeInventorySnapshot(params: {
  materials: Material[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
  inventory?: InventoryItem[];
  jobs?: Job[];
  packages?: ServicePackage[];
  settings?: Pick<AppSettings, 'defaultMinStock' | 'defaultCoreMaterials'>;
  todayISO: string;
}): InventorySnapshot {
  const activeMaterials = params.materials.filter((m) => !m.deleted);
  const activeMovements = params.stockMovements.filter((m) => !m.deleted);
  const activeAudits = (params.stockAudits ?? []).filter((a) => !a.deleted);
  const latestAudit = getLatestStockAudit(activeAudits);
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
      materialId: mat.id,
      movements: movs,
      stockAudits: activeAudits,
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
    const latestAuditItem = latestAudit?.items.find((ai) => ai.materialId === mat.id);
    const inLatestAudit = Boolean(
      latestAuditItem &&
        (latestAuditItem.finalBaselineQty !== 0 ||
          latestAuditItem.diff !== 0 ||
          (latestAuditItem.counted && latestAuditItem.countedQty > 0))
    );
    const isTrackedInStock =
      movs.length > 0 ||
      inLatestAudit ||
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
    latestAudit,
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
  /** Chặng 6C.3: Hao hụt kiểm kho theo tháng (tổng giá trị thiếu theo giá vốn — KHÔNG tính mốc ban đầu) */
  monthlyShortageQty: number;
  monthlyShortageValue: number;
  monthlySurplusQty: number;
  monthlySurplusValue: number;
  /** Số lần kiểm kho định kỳ (có tính hao hụt) trong tháng */
  monthAuditCount: number;
  /** Số lần kiểm kho được gắn cờ Mốc ban đầu trong tháng (không tính vào hao hụt) */
  monthInitialBaselineCount: number;
}

export function computeMonthlyInventoryReport(params: {
  monthKey: string; // YYYY-MM
  materials: Material[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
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
        else if (mv.type === 'dieu-chinh' || mv.type === 'kiem-ke') adjustNetQty += mv.quantity;
      }
    }

    const closingQty = openingQty + inQty - outQty;
    // Chỉ đưa vào báo cáo tháng các vật tư có số dư hoặc có phát sinh
    if (openingQty === 0 && inQty === 0 && outQty === 0 && closingQty === 0) continue;

    const balAtEnd = computeMaterialBalanceAndAvgCost({
      material: mat,
      materialId: mat.id,
      movements: movs,
      stockAudits: params.stockAudits,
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

  const monthAuditsAll = (params.stockAudits ?? []).filter(
    (a) => !a.deleted && (a.monthKey === monthKey || (a.auditDate || '').startsWith(monthKey))
  );
  const monthAuditsForLoss = monthAuditsAll.filter((a) => !a.isInitialBaseline);
  const monthInitialBaselineCount = monthAuditsAll.length - monthAuditsForLoss.length;
  const monthlyShortageQty = monthAuditsForLoss.reduce((s, a) => s + (a.totalShortageQty || 0), 0);
  const monthlyShortageValue = monthAuditsForLoss.reduce(
    (s, a) => s + (a.totalShortageValue || 0),
    0
  );
  const monthlySurplusQty = monthAuditsForLoss.reduce((s, a) => s + (a.totalSurplusQty || 0), 0);
  const monthlySurplusValue = monthAuditsForLoss.reduce(
    (s, a) => s + (a.totalSurplusValue || 0),
    0
  );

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
    monthlyShortageQty,
    monthlyShortageValue,
    monthlySurplusQty,
    monthlySurplusValue,
    monthAuditCount: monthAuditsForLoss.length,
    monthInitialBaselineCount,
  };
}

/**
 * Tạo dòng số liệu hao hụt kiểm kho để gửi vào AI nhận xét báo cáo kho tháng.
 * Nếu tháng chưa có lần kiểm kho định kỳ (hoặc chỉ có Mốc ban đầu không tính hao hụt) -> trả về '' (không gửi AI).
 */
export function buildInventoryAiShortageLine(
  report: Pick<
    MonthlyInventoryReport,
    | 'monthAuditCount'
    | 'monthlyShortageQty'
    | 'monthlyShortageValue'
    | 'monthlySurplusQty'
    | 'monthlySurplusValue'
  >
): string {
  if (!report.monthAuditCount || report.monthAuditCount <= 0) return '';
  return `- Kiểm kho trong tháng: ${report.monthAuditCount} lần | Hao hụt theo tháng (tổng thiếu theo giá vốn): ${report.monthlyShortageQty} món (${formatMoney(report.monthlyShortageValue)}) | Thừa: ${report.monthlySurplusQty} món (${formatMoney(report.monthlySurplusValue)})`;
}

// =========================================================================
// CHẶNG 6C.3: KIỂM KHO HÀNG THÁNG — MỐC CHUẨN, PHÁT SINH ĐỒNG THỜI, HOÀN TÁC, NHẮC ĐẦU THÁNG
// =========================================================================

export interface AuditSessionPreview {
  items: StockAuditItem[];
  countedCount: number;
  uncountedCount: number;
  totalCount: number;
  discrepantItems: StockAuditItem[];
  discrepantCount: number;
  totalShortageQty: number;
  totalSurplusQty: number;
  totalShortageValue: number;
  totalSurplusValue: number;
  netDiffValue: number;
  concurrentMovements: StockMovement[];
  concurrentSummary: string[];
  canFinalizeWithoutKeepUncounted: boolean;
}

/**
 * Tính bản xem trước / chốt cho 1 phiên Kiểm kho:
 * - Món đã đếm: dùng `entry.countedQty`; món chưa đếm: nếu `keepUncountedAsAppQty = true` thì giữ nguyên số app.
 * - Chuyển động do MÁY KHÁC tạo SAU `startedAt` (và có ngày >= `auditDate`):
 *   tự động cộng/trừ tiếp lên số đếm thực tế (`finalBaselineQty = countedQty + concurrentDelta`)
 *   và liệt kê rõ trong `concurrentSummary`.
 */
export function buildStockAuditSessionPreview(params: {
  snapshot: InventorySnapshot;
  stockMovements: StockMovement[];
  entries: Record<string, StockAuditDraftEntry>;
  sessionDeviceId: string;
  startedAt: string;
  auditDate: string;
  completedAt?: string;
  keepUncountedAsAppQty?: boolean;
}): AuditSessionPreview {
  const {
    snapshot,
    stockMovements,
    entries,
    sessionDeviceId,
    startedAt,
    auditDate,
    completedAt,
    keepUncountedAsAppQty = true,
  } = params;

  const matNameById = new Map(snapshot.items.map((it) => [it.material.id, it.material.name]));
  const unitById = new Map(snapshot.items.map((it) => [it.material.id, it.unit]));

  // Tìm chuyển động do MÁY KHÁC tạo trong lúc đang đếm (sau startedAt, ngày >= auditDate)
  const concurrentMovements = stockMovements.filter((m) => {
    if (m.deleted) return false;
    if (m.type === 'kiem-ke') return false;
    if (!m.deviceId || m.deviceId === sessionDeviceId) return false;
    if ((m.date || '') < auditDate) return false;
    const mvTs = m.createdAt || m.updatedAt || '';
    if (!mvTs || mvTs <= startedAt) return false;
    if (completedAt && mvTs > completedAt) return false;
    return true;
  });

  const concurrentDeltaByMat = new Map<string, number>();
  const concurrentSummary: string[] = [];
  for (const m of concurrentMovements) {
    const delta = getMovementSignedDelta(m);
    concurrentDeltaByMat.set(m.materialId, (concurrentDeltaByMat.get(m.materialId) ?? 0) + delta);
    const matName = matNameById.get(m.materialId) || m.materialId;
    const unit = unitById.get(m.materialId) || '';
    const signStr = delta > 0 ? `+${delta}` : `${delta}`;
    concurrentSummary.push(
      `${matName}: ${signStr} ${unit} (${STOCK_MOVEMENT_LABELS[m.type]} trên máy khác lúc ${(m.createdAt || m.updatedAt || '').slice(11, 16)})`
    );
  }

  const items: StockAuditItem[] = [];
  let countedCount = 0;
  let uncountedCount = 0;
  let totalShortageQty = 0;
  let totalSurplusQty = 0;
  let totalShortageValue = 0;
  let totalSurplusValue = 0;

  for (const sum of snapshot.items) {
    const matId = sum.material.id;
    const draft = entries[matId];
    const hasCount =
      draft !== undefined &&
      typeof draft.countedQty === 'number' &&
      Number.isFinite(draft.countedQty);

    const concurrentDelta = concurrentDeltaByMat.get(matId) ?? 0;
    // Số sổ app TRƯỚC khi có phát sinh đồng thời từ máy kia
    const appQtyAtStart = sum.stockQty - concurrentDelta;

    const countedQty = hasCount
      ? Math.round(draft!.countedQty!)
      : keepUncountedAsAppQty
        ? appQtyAtStart
        : appQtyAtStart;

    if (hasCount) countedCount++;
    else uncountedCount++;

    const diff = hasCount ? countedQty - appQtyAtStart : 0;
    const finalBaselineQty = countedQty + concurrentDelta;
    const unitCost = Math.max(0, Math.round(sum.avgCost || sum.material.importPrice || 0));
    const diffValue = Math.round(diff * unitCost);

    if (diff < 0) {
      totalShortageQty += Math.abs(diff);
      totalShortageValue += Math.abs(diffValue);
    } else if (diff > 0) {
      totalSurplusQty += diff;
      totalSurplusValue += diffValue;
    }

    items.push({
      materialId: matId,
      materialName: sum.material.name,
      unit: sum.unit,
      appQty: appQtyAtStart,
      countedQty,
      ...(concurrentDelta !== 0 ? { concurrentDelta } : {}),
      finalBaselineQty,
      diff,
      unitCost,
      diffValue,
      reason: diff !== 0 ? draft?.reason : undefined,
      note: draft?.note?.trim() || undefined,
      counted: hasCount,
    });
  }

  const discrepantItems = items.filter((it) => it.diff !== 0);

  return {
    items,
    countedCount,
    uncountedCount,
    totalCount: items.length,
    discrepantItems,
    discrepantCount: discrepantItems.length,
    totalShortageQty,
    totalSurplusQty,
    totalShortageValue,
    totalSurplusValue,
    netDiffValue: totalSurplusValue - totalShortageValue,
    concurrentMovements,
    concurrentSummary,
    canFinalizeWithoutKeepUncounted: uncountedCount === 0,
  };
}

/**
 * Tạo bản ghi `StockAudit` và danh sách `StockMovement` loại `'kiem-ke'` cho món lệch (chống trùng theo `auditId`).
 */
export function buildFinalizedAuditRecords(params: {
  sessionId: string;
  auditDate: string;
  startedAt: string;
  completedAt: string;
  deviceId: string;
  deviceName?: string;
  note?: string;
  preview: AuditSessionPreview;
  uncountedKeptAppQty: boolean;
  isInitialBaseline?: boolean;
  existingAuditMovements?: StockMovement[];
}): { audit: StockAudit; movements: StockMovement[] } {
  const {
    sessionId,
    auditDate,
    startedAt,
    completedAt,
    deviceId,
    deviceName,
    note,
    preview,
    uncountedKeptAppQty,
    isInitialBaseline,
    existingAuditMovements = [],
  } = params;

  const existingByMat = new Map(
    existingAuditMovements
      .filter((m) => !m.deleted && m.auditId === sessionId)
      .map((m) => [m.materialId, m])
  );

  const audit: StockAudit = {
    id: sessionId,
    monthKey: auditDate.slice(0, 7),
    auditDate,
    startedAt,
    completedAt,
    deviceName,
    items: preview.items,
    discrepantCount: preview.discrepantCount,
    totalShortageQty: preview.totalShortageQty,
    totalSurplusQty: preview.totalSurplusQty,
    totalShortageValue: preview.totalShortageValue,
    totalSurplusValue: preview.totalSurplusValue,
    netDiffValue: preview.netDiffValue,
    uncountedKeptAppQty,
    uncountedCount: preview.uncountedCount,
    concurrentMovementsCount: preview.concurrentMovements.length,
    concurrentSummary: preview.concurrentSummary.length > 0 ? preview.concurrentSummary : undefined,
    ...(isInitialBaseline ? { isInitialBaseline: true } : {}),
    note: note?.trim() || undefined,
    createdAt: completedAt,
    updatedAt: completedAt,
    deviceId,
    deleted: false,
  };

  const movements: StockMovement[] = [];
  for (const item of preview.discrepantItems) {
    const existing = existingByMat.get(item.materialId);
    const reasonText = item.reason ? STOCK_AUDIT_REASON_LABELS[item.reason] : 'Kiểm kho tháng';
    const noteParts = [
      `Kiểm kê ${auditDate}: Sổ ${item.appQty} → Đếm ${item.countedQty}`,
      item.concurrentDelta
        ? `phát sinh máy khác ${item.concurrentDelta > 0 ? `+${item.concurrentDelta}` : item.concurrentDelta} → Mốc ${item.finalBaselineQty}`
        : undefined,
      reasonText,
      item.note,
    ].filter(Boolean);

    movements.push({
      id: existing?.id || newUUID(),
      materialId: item.materialId,
      type: 'kiem-ke',
      quantity: item.diff,
      unitCost: item.unitCost,
      date: auditDate,
      auditId: sessionId,
      note: noteParts.join(' • '),
      createdAt: completedAt,
      updatedAt: completedAt,
      deviceId,
      deleted: false,
    });
  }

  return { audit, movements };
}

/**
 * Kiểm tra 1 lần kiểm kho có được phép Hoàn tác hay không:
 * - CHỈ hoàn tác được lần kiểm kho GẦN NHẤT
 * - Trong vòng 7 ngày kể từ ngày kiểm kho
 */
export function canUndoStockAudit(params: {
  audit: StockAudit;
  allAudits: StockAudit[];
  todayISO: string;
}): { allowed: boolean; reason?: string; daysSince: number } {
  if (params.audit.deleted) {
    return { allowed: false, reason: 'Bản kiểm kho này đã bị hoàn tác.', daysSince: 0 };
  }
  const latest = getLatestStockAudit(params.allAudits);
  if (!latest || latest.id !== params.audit.id) {
    return {
      allowed: false,
      reason: 'Chỉ hoàn tác được lần kiểm kho gần nhất.',
      daysSince: diffDaysISO(params.audit.auditDate, params.todayISO),
    };
  }
  const daysSince = diffDaysISO(params.audit.auditDate, params.todayISO);
  if (daysSince > STOCK_AUDIT_UNDO_MAX_DAYS) {
    return {
      allowed: false,
      reason: `Đã quá ${STOCK_AUDIT_UNDO_MAX_DAYS} ngày (cách đây ${daysSince} ngày), không thể hoàn tác.`,
      daysSince,
    };
  }
  return { allowed: true, daysSince: Math.max(0, daysSince) };
}

export interface MonthlyAuditReminderStatus {
  show: boolean;
  kind: 'none' | 'no_baseline' | 'monthly_due';
  monthKey: string;
  monthNumber: number;
  remindDay: number;
  title: string;
  subtitle: string;
}

/**
 * Đánh giá nhắc kiểm kho đầu tháng trên Bản tin sáng & màn Hôm nay:
 * - Chưa có mốc kiểm kho nào -> hiện ngay "Chưa có mốc kiểm kho – tồn kho đang theo file Excel cũ"
 * - Đã có mốc: từ ngày `auditRemindDay` (mặc định 1) cho tới khi hoàn tất kiểm kho tháng đó
 *   -> hiện "Đến kỳ kiểm kho tháng X"
 * - Nếu người dùng bấm "Hoãn 1 ngày" (`auditSnoozedUntil > todayISO`) -> tạm ẩn trong hôm nay.
 */
export function evaluateMonthlyAuditReminder(params: {
  stockAudits?: StockAudit[];
  settings?: Pick<AppSettings, 'auditRemindDay' | 'auditSnoozedUntil'>;
  todayISO: string;
}): MonthlyAuditReminderStatus {
  const monthKey = params.todayISO.slice(0, 7);
  const monthNumber = Math.max(1, Math.min(12, Number(params.todayISO.slice(5, 7)) || 1));
  const dayOfMonth = Math.max(1, Math.min(31, Number(params.todayISO.slice(8, 10)) || 1));
  const rawDay = Number(params.settings?.auditRemindDay);
  const remindDay =
    Number.isFinite(rawDay) && rawDay >= 1 ? Math.min(28, Math.round(rawDay)) : 1;

  const snoozedUntil = params.settings?.auditSnoozedUntil;
  if (snoozedUntil && params.todayISO < snoozedUntil) {
    return {
      show: false,
      kind: 'none',
      monthKey,
      monthNumber,
      remindDay,
      title: '',
      subtitle: '',
    };
  }

  const activeAudits = (params.stockAudits ?? []).filter((a) => !a.deleted);
  if (activeAudits.length === 0) {
    return {
      show: true,
      kind: 'no_baseline',
      monthKey,
      monthNumber,
      remindDay,
      title: 'Chưa có mốc kiểm kho – tồn kho đang theo file Excel cũ',
      subtitle: 'Hãy đếm kho thực tế lần đầu để chốt mốc chuẩn tồn kho chính xác.',
    };
  }

  const completedThisMonth = activeAudits.some(
    (a) => a.monthKey === monthKey || (a.auditDate || '').startsWith(monthKey)
  );
  if (!completedThisMonth && dayOfMonth >= remindDay) {
    return {
      show: true,
      kind: 'monthly_due',
      monthKey,
      monthNumber,
      remindDay,
      title: `Đến kỳ kiểm kho tháng ${monthNumber}`,
      subtitle: `Từ ngày ${remindDay} hàng tháng • Đếm nhanh để chốt mốc tồn kho tháng ${monthNumber}.`,
    };
  }

  return {
    show: false,
    kind: 'none',
    monthKey,
    monthNumber,
    remindDay,
    title: '',
    subtitle: '',
  };
}

/** Kiểm tra xem có máy khác đang mở phiên kiểm kho không (tự hết hạn sau 24 giờ tránh kẹt khóa vĩnh viễn) */
export function isAuditLockedByOtherDevice(params: {
  lock?: ActiveStockAuditLock | null;
  localDeviceId: string;
  nowMs?: number;
}): { locked: boolean; deviceName?: string; startedAt?: string } {
  const { lock, localDeviceId } = params;
  if (!lock || !lock.deviceId || lock.deviceId === localDeviceId) {
    return { locked: false };
  }
  const nowMs = params.nowMs ?? Date.now();
  const updatedMs = Date.parse(lock.updatedAt || lock.startedAt || '');
  if (Number.isFinite(updatedMs) && nowMs - updatedMs > 24 * 60 * 60 * 1000) {
    return { locked: false };
  }
  return {
    locked: true,
    deviceName: lock.deviceName || 'Máy khác',
    startedAt: lock.startedAt,
  };
}

/** Xuất danh sách kiểm kho dạng chữ (nhóm theo loại, đơn vị rõ ràng) để in/xem khi đếm ở kho */
export function buildAuditCountSheetText(params: {
  snapshot: InventorySnapshot;
  auditDate: string;
  includeAppQty?: boolean;
}): string {
  const { snapshot, auditDate, includeAppQty = true } = params;
  const [y, m, d] = auditDate.split('-');
  const dateLabel = d && m && y ? `${d}/${m}/${y}` : auditDate;
  const lines: string[] = [
    `PHIẾU ĐẾM KIỂM KHO — NGÀY ${dateLabel}`,
    `Tổng mặt hàng: ${snapshot.items.length}`,
    '',
  ];

  const byGroup = new Map<MaterialGroup, MaterialInventorySummary[]>();
  for (const item of snapshot.items) {
    const arr = byGroup.get(item.material.group) ?? [];
    arr.push(item);
    byGroup.set(item.material.group, arr);
  }

  let stt = 1;
  for (const grp of MATERIAL_GROUP_ORDER) {
    const groupItems = byGroup.get(grp);
    if (!groupItems || groupItems.length === 0) continue;
    lines.push(`=== ${MATERIAL_GROUP_LABELS[grp].toUpperCase()} (${groupItems.length}) ===`);
    for (const item of groupItems) {
      const appHint = includeAppQty ? ` (App: ${item.stockQty})` : '';
      lines.push(`${stt}. ${item.material.name} [${item.unit}]${appHint} — Thực tế: ____`);
      stt++;
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}
