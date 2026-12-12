import { db } from '../db/database';
import type {
  Job,
  PurchaseReceipt,
  PurchaseReceiptItem,
  StockMovement,
} from '../types/models';
import { todayISO } from './format';
import {
  computeInventorySnapshot,
  computeJobStockDeltaMovements,
  computeMaterialBalanceAndAvgCost,
} from './inventoryEngine';
import { getLocalDeviceId, newUUID } from './uuid';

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
}): Promise<{ receipt: PurchaseReceipt; movementsCount: number }> {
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

  const [allMaterials, allMovements] = await Promise.all([
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
  ]);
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
        const bal = computeMaterialBalanceAndAvgCost({ material: mat, movements: matMovs });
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

  return { receipt, movementsCount: newMovements.length };
}

/** Xóa mềm 1 phiếu nhập kho cùng các dòng stockMovements gắn với receiptId đó */
export async function softDeletePurchaseReceipt(receiptId: string): Promise<void> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const tombstone = { deleted: true as const, updatedAt: nowISO, deviceId };

  await db.transaction('rw', [db.purchaseReceipts, db.stockMovements], async () => {
    const receipt = await db.purchaseReceipts.get(receiptId);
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
}

/**
 * Tự động trừ / hoàn kho cho 1 công việc khi lưu, sửa, chuyển trạng thái, hủy hoặc xóa.
 * - Dùng cơ chế append-only (chỉ thêm dòng chênh lệch `xuat` hoặc `hoan`), KHÔNG BAO GIỜ trừ 2 lần.
 * - Việc cũ nhập từ Excel đã "Đã xong" trước Chặng 5 không bị trừ ngược.
 */
export async function reconcileJobStock(params: {
  job: Job;
  prevJob?: Job;
  jobLabel?: string;
}): Promise<{ addedMovements: StockMovement[] }> {
  const [packages, materials, allMovements, settings] = await Promise.all([
    db.packages.filter((p) => !p.deleted).toArray(),
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
    db.settings.get('main'),
  ]);

  const today = todayISO();
  const snapshot = computeInventorySnapshot({
    materials,
    stockMovements: allMovements,
    settings,
    todayISO: today,
  });

  const existingJobMovements = allMovements.filter((m) => m.jobId === params.job.id);
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();

  const { movementsToAdd, markInventoryTracked } = computeJobStockDeltaMovements({
    job: params.job,
    prevJob: params.prevJob,
    existingJobMovements,
    packages,
    avgCostByMaterial: snapshot.avgCostByMaterial,
    deviceId,
    nowISO,
    todayISO: today,
    jobLabel: params.jobLabel,
  });

  if (movementsToAdd.length > 0 || (markInventoryTracked && !params.job.inventoryTracked)) {
    await db.transaction('rw', [db.stockMovements, db.jobs], async () => {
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
    });
  }

  return { addedMovements: movementsToAdd };
}

/** Xóa mềm 1 công việc và tự động hoàn kho nếu việc đó từng trừ kho */
export async function softDeleteJobWithStockRefund(jobId: string): Promise<void> {
  const existing = await db.jobs.get(jobId);
  if (!existing || existing.deleted) return;

  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const deletedJob: Job = {
    ...existing,
    deleted: true,
    updatedAt: nowISO,
    deviceId,
  };

  await db.jobs.put(deletedJob);
  await reconcileJobStock({ job: deletedJob, prevJob: existing });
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
