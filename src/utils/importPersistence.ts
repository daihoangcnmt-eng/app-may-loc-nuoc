import { db } from '../db/database';
import type { ParsedExcelResult } from './excelImporter';
import { downloadFullBackup } from './backup';

export async function hasExistingCustomerData(): Promise<boolean> {
  const [jobs, apartments, contacts] = await Promise.all([
    db.jobs.count(),
    db.apartments.count(),
    db.contacts.count(),
  ]);
  return jobs > 0 || apartments > 0 || contacts > 0;
}

/**
 * Ghi dữ liệu đã xem trước vào IndexedDB.
 * Nếu replaceAll = true (khi đã có dữ liệu cũ), TỰ ĐỘNG tải file sao lưu JSON trước khi xóa sạch và ghi mới.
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

  await db.transaction(
    'rw',
    [
      db.apartments,
      db.machines,
      db.contacts,
      db.jobs,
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

      if (parsed.newMaterials.length > 0) {
        await db.materials.bulkPut(parsed.newMaterials);
      }
      if (parsed.apartments.length > 0) await db.apartments.bulkPut(parsed.apartments);
      if (parsed.machines.length > 0) await db.machines.bulkPut(parsed.machines);
      if (parsed.contacts.length > 0) await db.contacts.bulkPut(parsed.contacts);
      if (parsed.jobs.length > 0) await db.jobs.bulkPut(parsed.jobs);
      if (parsed.referrers.length > 0) await db.referrers.bulkPut(parsed.referrers);
      if (parsed.notebook.length > 0) await db.notebook.bulkPut(parsed.notebook);
      if (parsed.inventory.length > 0) await db.inventory.bulkPut(parsed.inventory);
      if (parsed.stockMovements.length > 0) await db.stockMovements.bulkPut(parsed.stockMovements);
      if (parsed.mergeCandidates.length > 0) await db.mergeCandidates.bulkPut(parsed.mergeCandidates);

      await db.settings.update('main', { lastImportAt: importedAt });
    }
  );

  return { backupExported };
}
