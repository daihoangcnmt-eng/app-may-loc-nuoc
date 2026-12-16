import {
  ALL_DATA_TABLE_NAMES,
  db,
  DEFAULT_SEED_TIMESTAMP,
} from '../db/database';
import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SOCIAL_HOLIDAYS,
  DEFAULT_TEMPLATES,
} from '../data/defaultCatalog';
import type { Material } from '../types/models';
import type { ParsedExcelResult } from './excelImporter';
import { downloadFullBackup } from './backup';
import { getLocalDeviceId } from './uuid';

export interface DataWipeGroupCount {
  key: string;
  label: string;
  count: number;
}

export async function hasExistingCustomerData(): Promise<boolean> {
  const [jobs, apartments, contacts] = await Promise.all([
    db.jobs.toArray().then((l) => l.filter((x) => !x.deleted).length),
    db.apartments.toArray().then((l) => l.filter((x) => !x.deleted).length),
    db.contacts.toArray().then((l) => l.filter((x) => !x.deleted).length),
  ]);
  return jobs > 0 || apartments > 0 || contacts > 0;
}

/**
 * Đếm số bản ghi đang có theo từng nhóm dữ liệu để hiện trên màn xác nhận "Xóa hết rồi nhập lại Excel".
 */
export async function getDataCountsByGroup(): Promise<{
  total: number;
  groups: DataWipeGroupCount[];
}> {
  const countActive = async (tableName: (typeof ALL_DATA_TABLE_NAMES)[number]): Promise<number> => {
    const rows = (await db.table(tableName).toArray()) as Array<{ deleted?: boolean }>;
    return rows.filter((r) => !r.deleted).length;
  };

  const countsEntries = await Promise.all(
    ALL_DATA_TABLE_NAMES.map(async (t) => [t, await countActive(t)] as const)
  );
  const byTable = Object.fromEntries(countsEntries) as Record<
    (typeof ALL_DATA_TABLE_NAMES)[number],
    number
  >;

  const groups: DataWipeGroupCount[] = [
    {
      key: 'customers',
      label: 'Căn hộ, khách hàng & máy lọc',
      count: byTable.apartments + byTable.contacts + byTable.machines + byTable.mergeCandidates,
    },
    {
      key: 'jobs',
      label: 'Công việc, ảnh chụp & đợt nhắc',
      count: byTable.jobs + byTable.jobPhotos + byTable.reminderCycles + byTable.bankReceiptFingerprints,
    },
    {
      key: 'inventory',
      label: 'Kho, phiếu nhập & kiểm kho',
      count:
        byTable.inventory +
        byTable.stockMovements +
        byTable.stockAudits +
        byTable.purchaseReceipts +
        byTable.materialAliases,
    },
    {
      key: 'inquiries',
      label: 'Khách hỏi giá, người giới thiệu & sổ tay',
      count:
        byTable.inquiries +
        byTable.referrers +
        byTable.notebook +
        byTable.troubleshootingLogs +
        byTable.dailyBatchSendCounts,
    },
    {
      key: 'catalog_social',
      label: 'Nhóm đăng bài, máy bán & học AI',
      count:
        byTable.socialGroups +
        byTable.socialPromotions +
        byTable.socialAssets +
        byTable.socialPostHistory +
        byTable.machineProducts +
        byTable.aiLearningExamples +
        byTable.aiPeriodicRuns,
    },
    {
      key: 'local_drafts',
      label: 'Nháp cục bộ (nhập bù, kiểm kho, đề xuất đăng bài)',
      count: byTable.backfillDrafts + byTable.stockAuditDrafts + byTable.socialProposals,
    },
  ];

  const total = groups.reduce((acc, g) => acc + g.count, 0);
  return { total, groups };
}

/**
 * Ghi dữ liệu đã xem trước vào IndexedDB.
 * Chặng 7B.2 (A8):
 * - Nếu đang bật đồng bộ Google Drive (`syncEnabled = true`) và `replaceAll = true`:
 *   CHẶN hoàn toàn (ném lỗi rõ ràng) vì xóa cứng cục bộ sẽ bị bản trên Drive/máy kia hồi sinh gây nhân đôi.
 * - Khi `replaceAll = true` (đã tắt đồng bộ): xóa MỌI bảng DỮ LIỆU trong `ALL_DATA_TABLE_NAMES`
 *   (29 bảng đồng bộ + 3 bảng nháp cục bộ), GIỮ NGUYÊN 100% `db.settings` (khóa AI, VietQR, deviceId...),
 *   rồi gieo lại 4 danh mục mặc định + ghi dữ liệu Excel mới trong CÙNG 1 transaction.
 */
export async function commitExcelImport(
  parsed: ParsedExcelResult,
  options: { replaceAll: boolean; skipBackupDownload?: boolean }
): Promise<{ backupExported: boolean }> {
  const settings = await db.settings.get('main');
  const syncEnabled = Boolean(settings?.syncEnabled);

  if (options.replaceAll && syncEnabled) {
    throw new Error(
      'Đang bật đồng bộ Google Drive — không cho phép "Xóa hết rồi nhập lại Excel" để tránh dữ liệu cũ hồi sinh hoặc lệch 2 máy. Hãy tắt đồng bộ hoặc khôi phục từ file sao lưu.'
    );
  }

  let backupExported = false;
  if (options.replaceAll && !options.skipBackupDownload) {
    await downloadFullBackup();
    backupExported = true;
  }

  const importedAt = new Date().toISOString();
  const deviceId = getLocalDeviceId();

  const stampAll = <T extends Record<string, unknown>>(list: T[]): T[] =>
    list.map((item) => ({
      ...item,
      deleted: false,
      updatedAt: importedAt,
      deviceId,
    }));

  // Thu thập các materialId được tham chiếu trong parsed để không làm đứt liên kết nếu caller parse từ bảng materials cũ
  const referencedMaterialIds = new Set<string>();
  for (const job of parsed.jobs) {
    for (const item of job.items ?? []) {
      if (item.materialId) referencedMaterialIds.add(item.materialId);
    }
  }
  for (const inv of parsed.inventory) {
    if (inv.materialId) referencedMaterialIds.add(inv.materialId);
  }
  for (const mov of parsed.stockMovements) {
    if (mov.materialId) referencedMaterialIds.add(mov.materialId);
  }

  const txTables = [
    ...ALL_DATA_TABLE_NAMES.map((name) => db.table(name)),
    db.settings,
  ];

  await db.transaction('rw', txTables, async () => {
    let preservedReferencedMaterials: Material[] = [];
    if (options.replaceAll) {
      const prevMaterials = await db.materials.toArray();
      const defaultMatIds = new Set(DEFAULT_MATERIALS.map((m) => m.id));
      const newMatIds = new Set(parsed.newMaterials.map((m) => m.id));
      preservedReferencedMaterials = prevMaterials.filter(
        (m) =>
          !m.deleted &&
          referencedMaterialIds.has(m.id) &&
          !defaultMatIds.has(m.id) &&
          !newMatIds.has(m.id)
      );

      // Xóa SẠCH mọi bảng dữ liệu (KHÔNG đụng db.settings)
      await Promise.all(ALL_DATA_TABLE_NAMES.map((name) => db.table(name).clear()));

      // Gieo lại 4 danh mục mặc định chuẩn
      await Promise.all([
        db.materials.bulkPut(
          DEFAULT_MATERIALS.map((m) => ({
            ...m,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        ),
        db.packages.bulkPut(
          DEFAULT_PACKAGES.map((p) => ({
            ...p,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        ),
        db.templates.bulkPut(
          DEFAULT_TEMPLATES.map((t) => ({
            ...t,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        ),
        db.socialHolidays.bulkPut(
          DEFAULT_SOCIAL_HOLIDAYS.map((h) => ({
            ...h,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        ),
      ]);
    }

    if (preservedReferencedMaterials.length > 0) {
      await db.materials.bulkPut(stampAll(preservedReferencedMaterials as never[]) as never[]);
    }
    if (parsed.newMaterials.length > 0) {
      await db.materials.bulkPut(stampAll(parsed.newMaterials as never[]) as never[]);
    }
    if (parsed.apartments.length > 0) await db.apartments.bulkPut(stampAll(parsed.apartments as never[]) as never[]);
    if (parsed.machines.length > 0) await db.machines.bulkPut(stampAll(parsed.machines as never[]) as never[]);
    if (parsed.contacts.length > 0) await db.contacts.bulkPut(stampAll(parsed.contacts as never[]) as never[]);
    if (parsed.jobs.length > 0) await db.jobs.bulkPut(stampAll(parsed.jobs as never[]) as never[]);
    if (parsed.referrers.length > 0) await db.referrers.bulkPut(stampAll(parsed.referrers as never[]) as never[]);
    if (parsed.notebook.length > 0) await db.notebook.bulkPut(stampAll(parsed.notebook as never[]) as never[]);
    if (parsed.inventory.length > 0) await db.inventory.bulkPut(stampAll(parsed.inventory as never[]) as never[]);
    if (parsed.stockMovements.length > 0) await db.stockMovements.bulkPut(stampAll(parsed.stockMovements as never[]) as never[]);
    if (parsed.mergeCandidates.length > 0) await db.mergeCandidates.bulkPut(stampAll(parsed.mergeCandidates as never[]) as never[]);

    await db.settings.update('main', { lastImportAt: importedAt });
  });

  return { backupExported };
}
