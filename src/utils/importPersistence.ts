import { db } from '../db/database';
import type { ParsedExcelResult } from './excelImporter';
import { downloadFullBackup } from './backup';
import { getLocalDeviceId } from './uuid';

export async function hasExistingCustomerData(): Promise<boolean> {
  const [jobs, apartments, contacts] = await Promise.all([
    db.jobs.toArray().then((l) => l.filter((x) => !x.deleted).length),
    db.apartments.toArray().then((l) => l.filter((x) => !x.deleted).length),
    db.contacts.toArray().then((l) => l.filter((x) => !x.deleted).length),
  ]);
  return jobs > 0 || apartments > 0 || contacts > 0;
}

/**
 * Ghi dữ liệu đã xem trước vào IndexedDB.
 * - Nếu replaceAll = true: TỰ ĐỘNG tải file sao lưu JSON trước.
 * - Khi đang bật đồng bộ Google Drive: "Xóa hết" tạo tombstone (deleted: true)
 *   thay vì clear() cứng để máy kia cũng xóa đúng bản ghi cũ, tránh nhân đôi!
 */
export async function commitExcelImport(
  parsed: ParsedExcelResult,
  options: { replaceAll: boolean }
): Promise<{ backupExported: boolean }> {
  let backupExported = false;
  if (options.replaceAll) {
    await downloadFullBackup();
    backupExported = true;
  }

  const importedAt = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const settings = await db.settings.get('main');
  const syncEnabled = Boolean(settings?.syncEnabled);

  const stampAll = <T extends Record<string, unknown>>(list: T[]): T[] =>
    list.map((item) => ({
      ...item,
      deleted: false,
      updatedAt: importedAt,
      deviceId,
    }));

  const tombstoneTable = async (
    table: { toArray: () => Promise<Array<{ id: string; deleted?: boolean }>>; bulkPut: (rows: never[]) => Promise<unknown> }
  ) => {
    const existing = await table.toArray();
    const toMark = existing
      .filter((r) => !r.deleted)
      .map((r) => ({ ...r, deleted: true, updatedAt: importedAt, deviceId }));
    if (toMark.length > 0) {
      await table.bulkPut(toMark as never[]);
    }
  };

  await db.transaction(
    'rw',
    [
      db.apartments,
      db.machines,
      db.contacts,
      db.jobs,
      db.jobPhotos,
      db.materials,
      db.referrers,
      db.notebook,
      db.inventory,
      db.stockMovements,
      db.reminderCycles,
      db.mergeCandidates,
      db.settings,
    ],
    async () => {
      if (options.replaceAll) {
        if (syncEnabled) {
          // Đang bật đồng bộ -> tạo tombstone cho toàn bộ bản ghi cũ để máy kia cũng xóa!
          await Promise.all([
            tombstoneTable(db.apartments),
            tombstoneTable(db.machines),
            tombstoneTable(db.contacts),
            tombstoneTable(db.jobs),
            tombstoneTable(db.referrers),
            tombstoneTable(db.notebook),
            tombstoneTable(db.inventory),
            tombstoneTable(db.stockMovements),
            tombstoneTable(db.reminderCycles),
            tombstoneTable(db.mergeCandidates),
          ]);
        } else {
          await Promise.all([
            db.apartments.clear(),
            db.machines.clear(),
            db.contacts.clear(),
            db.jobs.clear(),
            db.referrers.clear(),
            db.notebook.clear(),
            db.inventory.clear(),
            db.stockMovements.clear(),
            db.reminderCycles.clear(),
            db.mergeCandidates.clear(),
          ]);
        }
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
    }
  );

  return { backupExported };
}
