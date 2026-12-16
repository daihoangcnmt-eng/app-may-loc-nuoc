import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Job,
  PurchaseReceipt,
  PurchaseReceiptItem,
  StockAudit,
  StockAuditDraft,
  StockMovement,
} from '../types/models';
import { addDaysISO } from './dueEngine';
import { todayISO } from './format';
import {
  buildFinalizedAuditRecords,
  buildStockAuditSessionPreview,
  canUndoStockAudit,
  computeInventorySnapshot,
  computeJobStockDeltaMovements,
  computeMaterialBalanceAndAvgCost,
  getLatestStockAudit,
  isAuditLockedByOtherDevice,
  isDateBeforeAuditBaseline,
  type AuditSessionPreview,
} from './inventoryEngine';
import { getLocalDeviceId, getLocalDeviceName, newUUID } from './uuid';

export interface CreateReceiptLineInput {
  materialId: string;
  quantity: number;
  unitCost: number;
}

/**
 * Tạo 1 Phiếu nhập kho gồm nhiều dòng vật tư:
 * - Lưu 1 bản ghi `purchaseReceipts` (UUID)
 * - Sinh mỗi dòng vật tư thành 1 `stockMovements` loại `'nhap'` (UUID riêng, gắn `receiptId`)
 * - Cập nhật `materials.importPrice` theo giá vốn bình quân mới (nếu > 0) để tiện tham khảo cho việc mới
 *   (tuyệt đối KHÔNG chạm vào bất kỳ công việc cũ nào trong bảng `jobs`!)
 */
export async function createManualPurchaseReceipt(params: {
  date: string;
  supplier?: string;
  note?: string;
  lines: CreateReceiptLineInput[];
}): Promise<{ receipt: PurchaseReceipt; movementsCount: number; beforeAuditBaseline: boolean }> {
  const validLines = params.lines.filter(
    (l) => Boolean(l.materialId) && Number(l.quantity) > 0
  );
  if (validLines.length === 0) {
    throw new Error('Hãy thêm ít nhất 1 vật tư với số lượng > 0.');
  }

  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const receiptId = newUUID();
  const receiptDate = params.date || todayISO();

  const [allMaterials, allMovements, allAudits] = await Promise.all([
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
    db.stockAudits.filter((a) => !a.deleted).toArray(),
  ]);
  const latestAudit = getLatestStockAudit(allAudits);
  const beforeAuditBaseline = isDateBeforeAuditBaseline(receiptDate, latestAudit);
  const matById = new Map(allMaterials.map((m) => [m.id, m]));

  const receiptItems: PurchaseReceiptItem[] = [];
  const newMovements: StockMovement[] = [];
  let totalAmount = 0;

  for (const line of validLines) {
    const mat = matById.get(line.materialId);
    const qty = Math.max(1, Math.round(Number(line.quantity)));
    const unitCost = Math.max(0, Math.round(Number(line.unitCost) || 0));
    totalAmount += qty * unitCost;

    receiptItems.push({
      materialId: line.materialId,
      materialName: mat?.name || 'Vật tư',
      quantity: qty,
      unitCost,
    });

    newMovements.push({
      id: newUUID(),
      materialId: line.materialId,
      type: 'nhap',
      quantity: qty,
      unitCost,
      date: receiptDate,
      receiptId,
      supplier: params.supplier?.trim() || undefined,
      note:
        params.note?.trim() ||
        (params.supplier?.trim()
          ? `Nhập kho từ ${params.supplier.trim()}`
          : 'Nhập kho thủ công'),
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    });
  }

  const receipt: PurchaseReceipt = {
    id: receiptId,
    date: receiptDate,
    supplier: params.supplier?.trim() || undefined,
    items: receiptItems,
    totalAmount,
    note: params.note?.trim() || undefined,
    createdAt: nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };

  // Tính lại giá vốn bình quân sau phiếu nhập này cho từng vật tư liên quan
  const touchedMatIds = Array.from(new Set(validLines.map((l) => l.materialId)));
  const combinedMovements = [...allMovements, ...newMovements];

  await db.transaction(
    'rw',
    [db.purchaseReceipts, db.stockMovements, db.materials],
    async () => {
      await db.purchaseReceipts.put(receipt);
      await db.stockMovements.bulkPut(newMovements);

      for (const mid of touchedMatIds) {
        const mat = matById.get(mid);
        if (!mat) continue;
        const matMovs = combinedMovements.filter((m) => m.materialId === mid);
        const bal = computeMaterialBalanceAndAvgCost({
          material: mat,
          materialId: mid,
          movements: matMovs,
          stockAudits: allAudits,
        });
        if (bal.avgCost > 0) {
          await db.materials.update(mid, {
            importPrice: bal.avgCost,
            missingImportPrice: false,
            updatedAt: nowISO,
            deviceId,
          });
        }
      }
    }
  );

  return { receipt, movementsCount: newMovements.length, beforeAuditBaseline };
}

/** Xóa mềm 1 phiếu nhập kho cùng các dòng stockMovements gắn với receiptId đó */
export async function softDeletePurchaseReceipt(
  receiptId: string
): Promise<{ beforeAuditBaseline: boolean }> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const tombstone = { deleted: true as const, updatedAt: nowISO, deviceId };
  const [receipt, allAudits] = await Promise.all([
    db.purchaseReceipts.get(receiptId),
    db.stockAudits.filter((a) => !a.deleted).toArray(),
  ]);
  const latestAudit = getLatestStockAudit(allAudits);
  const beforeAuditBaseline = isDateBeforeAuditBaseline(receipt?.date, latestAudit);

  await db.transaction('rw', [db.purchaseReceipts, db.stockMovements], async () => {
    if (receipt) {
      await db.purchaseReceipts.update(receiptId, tombstone);
    }
    const movs = await db.stockMovements.where('receiptId').equals(receiptId).toArray();
    for (const m of movs) {
      if (!m.deleted) {
        await db.stockMovements.update(m.id, tombstone);
      }
    }
  });
  return { beforeAuditBaseline };
}

/**
 * Chạy logic trừ/hoàn kho ngay trong transaction đang mở (hoặc độc lập nếu được bọc bởi caller).
 * Chặng 7B.2 (A5): tách phần đọc+tính+ghi để dùng chung trong 1 db.transaction duy nhất khi Lưu/Xóa việc.
 */
export async function reconcileJobStockInTx(params: {
  job: Job;
  prevJob?: Job;
  jobLabel?: string;
  nowISO?: string;
  deviceId?: string;
  today?: string;
  _injectFaultAtStepForTest?: 'before_stock_write';
}): Promise<{ addedMovements: StockMovement[]; blockedByAuditBaseline?: boolean }> {
  const [packages, materials, allMovements, allAudits, settings] = await Promise.all([
    db.packages.filter((p) => !p.deleted).toArray(),
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
    db.stockAudits.filter((a) => !a.deleted).toArray(),
    db.settings.get('main'),
  ]);

  const today = params.today ?? todayISO();
  const snapshot = computeInventorySnapshot({
    materials,
    stockMovements: allMovements,
    stockAudits: allAudits,
    settings,
    todayISO: today,
  });

  const existingJobMovements = allMovements.filter((m) => m.jobId === params.job.id);
  const nowISO = params.nowISO ?? new Date().toISOString();
  const deviceId = params.deviceId ?? getLocalDeviceId();

  const { movementsToAdd, markInventoryTracked, blockedByAuditBaseline } =
    computeJobStockDeltaMovements({
      job: params.job,
      prevJob: params.prevJob,
      existingJobMovements,
      packages,
      avgCostByMaterial: snapshot.avgCostByMaterial,
      deviceId,
      nowISO,
      todayISO: today,
      jobLabel: params.jobLabel,
      stockAudits: allAudits,
    });

  if (params._injectFaultAtStepForTest === 'before_stock_write') {
    throw new Error('Injected test fault before_stock_write');
  }

  if (movementsToAdd.length > 0) {
    await db.stockMovements.bulkPut(movementsToAdd);
  }
  if (markInventoryTracked && !params.job.inventoryTracked && !params.job.deleted) {
    await db.jobs.update(params.job.id, {
      inventoryTracked: true,
      updatedAt: nowISO,
      deviceId,
    });
  }

  return { addedMovements: movementsToAdd, blockedByAuditBaseline };
}

/**
 * Tự động trừ / hoàn kho cho 1 công việc khi lưu, sửa, chuyển trạng thái, hủy hoặc xóa.
 * - Dùng cơ chế append-only (chỉ thêm dòng chênh lệch `xuat` hoặc `hoan`), KHÔNG BAO GIỜ trừ 2 lần.
 * - Việc cũ nhập từ Excel đã "Đã xong" trước Chặng 5 không bị trừ ngược.
 * - Chặng 6C.3: Việc có ngày TRƯỚC mốc kiểm kho gần nhất không làm thay đổi tồn hiện tại.
 */
export async function reconcileJobStock(params: {
  job: Job;
  prevJob?: Job;
  jobLabel?: string;
}): Promise<{ addedMovements: StockMovement[]; blockedByAuditBaseline?: boolean }> {
  return db.transaction(
    'rw',
    [db.packages, db.materials, db.stockMovements, db.stockAudits, db.settings, db.jobs],
    async () => reconcileJobStockInTx(params)
  );
}

/**
 * Xóa mềm 1 công việc và tự động hoàn kho trong CÙNG 1 transaction (Chặng 7B.2 – A5).
 * Nếu bước hoàn kho lỗi, việc xóa mềm cũng được rollback toàn bộ.
 */
export async function softDeleteJobWithStockRefund(jobId: string): Promise<void> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const today = todayISO();

  await db.transaction(
    'rw',
    [db.jobs, db.stockMovements, db.packages, db.materials, db.stockAudits, db.settings],
    async () => {
      const existing = await db.jobs.get(jobId);
      if (!existing || existing.deleted) return;

      const deletedJob: Job = {
        ...existing,
        deleted: true,
        updatedAt: nowISO,
        deviceId,
      };

      await db.jobs.put(deletedJob);
      await reconcileJobStockInTx({
        job: deletedJob,
        prevJob: existing,
        nowISO,
        deviceId,
        today,
      });
    }
  );
}

/**
 * Kiểm kho: tạo các dòng `'dieu-chinh'` cho những vật tư có chênh lệch giữa đếm thực tế và sổ máy.
 */
export async function applyStockAuditAdjustments(params: {
  date?: string;
  reason: string;
  entries: Array<{
    materialId: string;
    systemQty: number;
    actualQty: number;
    avgCost: number;
  }>;
}): Promise<number> {
  const auditDate = params.date || todayISO();
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const reasonText = params.reason.trim() || 'Kiểm kho thực tế';

  const toAdd: StockMovement[] = [];
  for (const e of params.entries) {
    const diff = Math.round(e.actualQty - e.systemQty);
    if (diff === 0) continue;
    toAdd.push({
      id: newUUID(),
      materialId: e.materialId,
      type: 'dieu-chinh',
      quantity: diff,
      unitCost: Math.max(0, Math.round(e.avgCost || 0)),
      date: auditDate,
      note: `${reasonText} (Sổ: ${e.systemQty} → Thực tế: ${e.actualQty})`,
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    });
  }

  if (toAdd.length > 0) {
    await db.stockMovements.bulkPut(toAdd);
  }
  return toAdd.length;
}

/** Cập nhật mức tồn tối thiểu & đơn vị tính riêng của 1 vật tư */
export async function updateMaterialStockConfig(params: {
  materialId: string;
  unit?: string;
  minStock?: number;
}): Promise<void> {
  const nowISO = new Date().toISOString();
  await db.materials.update(params.materialId, {
    unit: params.unit?.trim() || undefined,
    minStock:
      typeof params.minStock === 'number' && Number.isFinite(params.minStock)
        ? Math.max(0, Math.round(params.minStock))
        : undefined,
    updatedAt: nowISO,
    deviceId: getLocalDeviceId(),
  });
}

// =========================================================================
// CHẶNG 6C.3: PHIÊN KIỂM KHO HÀNG THÁNG (NHÁP CỤC BỘ + KHÓA 1 MÁY + CHỐT MỐC + HOÀN TÁC)
// =========================================================================

/** Mở hoặc tiếp tục phiên kiểm kho trên máy này (báo khóa nếu máy kia đang kiểm kho) */
export async function startOrResumeAuditSession(options?: {
  auditDate?: string;
  forceTakeover?: boolean;
}): Promise<
  | { ok: true; draft: StockAuditDraft; resumed: boolean }
  | { ok: false; lockedByOtherDevice: true; otherDeviceName: string; startedAt?: string }
> {
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const deviceId = settings.deviceId || getLocalDeviceId();
  const deviceName = settings.deviceName || getLocalDeviceName();
  const nowISO = new Date().toISOString();

  if (!options?.forceTakeover) {
    const lockCheck = isAuditLockedByOtherDevice({
      lock: settings.activeAuditLock,
      localDeviceId: deviceId,
    });
    if (lockCheck.locked) {
      return {
        ok: false,
        lockedByOtherDevice: true,
        otherDeviceName: lockCheck.deviceName || 'Máy khác',
        startedAt: lockCheck.startedAt,
      };
    }
  }

  const existingDraft = await db.stockAuditDrafts.get('active');
  if (existingDraft) {
    // Cập nhật lại lock trên sharedSettings để máy kia biết máy này vẫn đang kiểm kho
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      activeAuditLock: {
        sessionId: existingDraft.sessionId,
        deviceId,
        deviceName,
        startedAt: existingDraft.startedAt,
        updatedAt: nowISO,
      },
      sharedSettingsUpdatedAt: nowISO,
      sharedSettingsDeviceId: deviceId,
    });
    notifyLocalDataMutated('settings');
    return { ok: true, draft: existingDraft, resumed: true };
  }

  const sessionId = newUUID();
  const draft: StockAuditDraft = {
    id: 'active',
    sessionId,
    auditDate: options?.auditDate || todayISO(),
    startedAt: nowISO,
    deviceId,
    deviceName,
    entries: {},
    updatedAt: nowISO,
  };

  await db.transaction('rw', [db.stockAuditDrafts, db.settings], async () => {
    await db.stockAuditDrafts.put(draft);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      activeAuditLock: {
        sessionId,
        deviceId,
        deviceName,
        startedAt: nowISO,
        updatedAt: nowISO,
      },
      sharedSettingsUpdatedAt: nowISO,
      sharedSettingsDeviceId: deviceId,
    });
  });
  notifyLocalDataMutated('settings');

  return { ok: true, draft, resumed: false };
}

/** Lưu nháp kiểm kho liên tục CHỈ trên máy đang đếm (không kích hoạt đồng bộ) */
export async function saveAuditDraftLocal(draft: StockAuditDraft): Promise<void> {
  await db.stockAuditDrafts.put({
    ...draft,
    id: 'active',
    updatedAt: new Date().toISOString(),
  });
}

/** Hủy phiên kiểm kho đang đếm dở (xóa nháp cục bộ & mở khóa cho máy kia) */
export async function cancelAuditSessionDraft(): Promise<void> {
  const settings = await db.settings.get('main');
  const deviceId = settings?.deviceId || getLocalDeviceId();
  const nowISO = new Date().toISOString();

  await db.transaction('rw', [db.stockAuditDrafts, db.settings], async () => {
    await db.stockAuditDrafts.delete('active');
    if (settings && (!settings.activeAuditLock || settings.activeAuditLock.deviceId === deviceId)) {
      await db.settings.put({
        ...DEFAULT_SETTINGS,
        ...settings,
        id: 'main',
        activeAuditLock: null,
        sharedSettingsUpdatedAt: nowISO,
        sharedSettingsDeviceId: deviceId,
      });
    }
  });
  notifyLocalDataMutated('settings');
}

/**
 * Hoàn tất phiên kiểm kho:
 * - Lưu 1 bản `StockAudit` làm MỐC CHUẨN tồn kho
 * - Tạo chuyển động loại `'kiem-ke'` cho món lệch (KHÔNG xóa lịch sử nhập/xuất cũ)
 * - Tự cộng/trừ chuyển động do máy kia tạo trong lúc đang đếm lên số đếm thực tế
 * - Xóa nháp cục bộ & nhả khóa phiên kiểm kho
 */
export async function finalizeStockAuditSession(params: {
  draft: StockAuditDraft;
  keepUncountedAsAppQty: boolean;
  isInitialBaseline?: boolean;
  note?: string;
}): Promise<{
  audit: StockAudit;
  movements: StockMovement[];
  preview: AuditSessionPreview;
}> {
  const [materials, stockMovements, stockAudits, inventory, jobs, packages, settingsRaw] =
    await Promise.all([
      db.materials.filter((m) => !m.deleted).toArray(),
      db.stockMovements.filter((m) => !m.deleted).toArray(),
      db.stockAudits.filter((a) => !a.deleted).toArray(),
      db.inventory.filter((i) => !i.deleted).toArray(),
      db.jobs.filter((j) => !j.deleted).toArray(),
      db.packages.filter((p) => !p.deleted).toArray(),
      db.settings.get('main'),
    ]);

  const settings = settingsRaw ?? DEFAULT_SETTINGS;
  const deviceId = settings.deviceId || getLocalDeviceId();
  const deviceName = settings.deviceName || getLocalDeviceName();
  const completedAt = new Date().toISOString();
  const auditDate = params.draft.auditDate || todayISO();

  const snapshot = computeInventorySnapshot({
    materials,
    stockMovements,
    stockAudits,
    inventory,
    jobs,
    packages,
    settings,
    todayISO: auditDate,
  });

  const preview = buildStockAuditSessionPreview({
    snapshot,
    stockMovements,
    entries: params.draft.entries,
    sessionDeviceId: params.draft.deviceId || deviceId,
    startedAt: params.draft.startedAt,
    auditDate,
    completedAt,
    keepUncountedAsAppQty: params.keepUncountedAsAppQty,
  });

  if (!params.keepUncountedAsAppQty && preview.uncountedCount > 0) {
    throw new Error(
      `Còn ${preview.uncountedCount} vật tư chưa đếm. Hãy đếm hết hoặc chọn "Món chưa đếm giữ nguyên số app".`
    );
  }

  const existingAuditMovements = stockMovements.filter(
    (m) => m.auditId === params.draft.sessionId
  );
  const { audit, movements } = buildFinalizedAuditRecords({
    sessionId: params.draft.sessionId,
    auditDate,
    startedAt: params.draft.startedAt,
    completedAt,
    deviceId,
    deviceName,
    note: params.note ?? params.draft.note,
    preview,
    uncountedKeptAppQty: params.keepUncountedAsAppQty && preview.uncountedCount > 0,
    isInitialBaseline: params.isInitialBaseline,
    existingAuditMovements,
  });

  await db.transaction(
    'rw',
    [db.stockAudits, db.stockMovements, db.stockAuditDrafts, db.settings],
    async () => {
      await db.stockAudits.put(audit);
      if (movements.length > 0) {
        await db.stockMovements.bulkPut(movements);
      }
      await db.stockAuditDrafts.delete('active');
      await db.settings.put({
        ...DEFAULT_SETTINGS,
        ...settings,
        id: 'main',
        activeAuditLock: null,
        auditSnoozedUntil: undefined,
        sharedSettingsUpdatedAt: completedAt,
        sharedSettingsDeviceId: deviceId,
      });
    }
  );
  notifyLocalDataMutated('settings');

  return { audit, movements, preview };
}

/** Hoàn tác lần kiểm kho GẦN NHẤT trong vòng 7 ngày (xóa mềm bản kiểm kho & các chuyển động 'kiem-ke' gắn với nó) */
export async function undoLatestStockAudit(auditId: string): Promise<void> {
  const allAudits = await db.stockAudits.toArray();
  const target = allAudits.find((a) => a.id === auditId);
  if (!target) {
    throw new Error('Không tìm thấy bản kiểm kho cần hoàn tác.');
  }
  const check = canUndoStockAudit({
    audit: target,
    allAudits,
    todayISO: todayISO(),
  });
  if (!check.allowed) {
    throw new Error(check.reason || 'Không thể hoàn tác bản kiểm kho này.');
  }

  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const tombstone = { deleted: true as const, updatedAt: nowISO, deviceId };

  await db.transaction('rw', [db.stockAudits, db.stockMovements], async () => {
    await db.stockAudits.update(auditId, tombstone);
    const linked = await db.stockMovements.where('auditId').equals(auditId).toArray();
    for (const m of linked) {
      if (!m.deleted) {
        await db.stockMovements.update(m.id, tombstone);
      }
    }
  });
}

/** Hoãn nhắc kiểm kho 1 ngày (chỉ lưu cục bộ trên máy này) */
export async function snoozeMonthlyAuditReminderOneDay(todayStr = todayISO()): Promise<string> {
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const until = addDaysISO(todayStr, 1);
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...settings,
    id: 'main',
    auditSnoozedUntil: until,
  });
  return until;
}
