import { db, runWithRemoteSyncContext } from '../db/database';
import { autoCloseExpiredInquiriesInDb, migrateLegacyInquiryJobsInDb } from './inquiryActions';
import { migrateLegacyPartialPaymentJob } from './paymentEngine';
import { migrateJobLegacyTdsFields } from './tdsEngine';
import { getLocalDeviceId } from './uuid';
import {
  migrateDatasetToUUIDs,
  needsUuidMigration,
  type SyncTablesDataset,
} from './uuidMigration';

export interface UpgradeBackupResult {
  ok: boolean;
  uploadedAt?: string;
  reason?: string;
}

/**
 * Ghi nhận các mốc đã sao lưu nâng cấp — CHỈ gọi khi Drive trả về upload thành công
 * hoặc người dùng đã bấm nút "Sao lưu ngay" và tải/upload xong (Chặng 7B.2 – A4).
 */
export async function markUpgradeBackupCompleted(timestampISO?: string): Promise<void> {
  const existingSettings = await db.settings.get('main');
  if (!existingSettings) return;
  const nowISO = timestampISO || new Date().toISOString();
  await db.settings.update('main', {
    stage5BackedUpAt: existingSettings.stage5BackedUpAt || nowISO,
    stage5bBackedUpAt: existingSettings.stage5bBackedUpAt || nowISO,
    stage6aBackedUpAt: existingSettings.stage6aBackedUpAt || nowISO,
    stage6bBackedUpAt: existingSettings.stage6bBackedUpAt || nowISO,
    stage6b1BackedUpAt: existingSettings.stage6b1BackedUpAt || nowISO,
    stage6b2BackedUpAt: existingSettings.stage6b2BackedUpAt || nowISO,
    stage6c2BackedUpAt: existingSettings.stage6c2BackedUpAt || nowISO,
    stage6c3BackedUpAt: existingSettings.stage6c3BackedUpAt || nowISO,
    stage6dBackedUpAt: existingSettings.stage6dBackedUpAt || nowISO,
    stage6e1BackedUpAt: nowISO,
    ...(!existingSettings.uuidMigratedAt ? { uuidMigratedAt: nowISO } : {}),
  });
}

/**
 * Đọc toàn bộ 14 bảng đồng bộ từ Dexie.
 */
export async function readAllSyncTables(): Promise<SyncTablesDataset> {
  const [
    apartments,
    machines,
    contacts,
    jobs,
    jobPhotos,
    materials,
    packages,
    referrers,
    templates,
    notebook,
    inventory,
    stockMovements,
    stockAudits,
    purchaseReceipts,
    materialAliases,
    machineProducts,
    aiLearningExamples,
    aiPeriodicRuns,
    troubleshootingLogs,
    bankReceiptFingerprints,
    dailyBatchSendCounts,
    reminderCycles,
    mergeCandidates,
    socialGroups,
    socialPromotions,
    socialAssets,
    socialHolidays,
    socialPostHistory,
    inquiries,
  ] = await Promise.all([
    db.apartments.toArray(),
    db.machines.toArray(),
    db.contacts.toArray(),
    db.jobs.toArray(),
    db.jobPhotos.toArray(),
    db.materials.toArray(),
    db.packages.toArray(),
    db.referrers.toArray(),
    db.templates.toArray(),
    db.notebook.toArray(),
    db.inventory.toArray(),
    db.stockMovements.toArray(),
    db.stockAudits.toArray(),
    db.purchaseReceipts.toArray(),
    db.materialAliases.toArray(),
    db.machineProducts.toArray(),
    db.aiLearningExamples.toArray(),
    db.aiPeriodicRuns.toArray(),
    db.troubleshootingLogs.toArray(),
    db.bankReceiptFingerprints.toArray(),
    db.dailyBatchSendCounts.toArray(),
    db.reminderCycles.toArray(),
    db.mergeCandidates.toArray(),
    db.socialGroups.toArray(),
    db.socialPromotions.toArray(),
    db.socialAssets.toArray(),
    db.socialHolidays.toArray(),
    db.socialPostHistory.toArray(),
    db.inquiries.toArray(),
  ]);

  return {
    apartments,
    machines,
    contacts,
    jobs,
    jobPhotos,
    materials,
    packages,
    referrers,
    templates,
    notebook,
    inventory,
    stockMovements,
    stockAudits,
    purchaseReceipts,
    materialAliases,
    machineProducts,
    aiLearningExamples,
    aiPeriodicRuns,
    troubleshootingLogs,
    bankReceiptFingerprints,
    dailyBatchSendCounts,
    reminderCycles,
    mergeCandidates,
    socialGroups,
    socialPromotions,
    socialAssets,
    socialHolidays,
    socialPostHistory,
    inquiries,
  };
}

/**
 * Tự động kiểm tra và chuyển toàn bộ ID cũ sang UUID v4 (1 lần duy nhất) + chạy các bước chuyển đổi dữ liệu.
 * Chặng 7B.2 (A4):
 * - KHÔNG gọi tải file ngầm khi khởi động (trình duyệt Android có thể chặn).
 * - Nếu đã bật đồng bộ Drive: thử sao lưu lên Drive; CHỈ ghi cờ khi upload trả về thành công.
 * - Nếu chưa bật Drive hoặc Drive lỗi: KHÔNG ghi cờ, trả về `needsManualBackup = true` để hiện thanh nhắc 1 dòng.
 * - Migration không bao giờ bị chặn chờ sao lưu.
 */
export async function ensureUuidMigrationOnDevice(options?: {
  autoDownloadBackup?: boolean;
  driveBackupFn?: () => Promise<UpgradeBackupResult>;
}): Promise<{
  migrated: boolean;
  remappedCount: number;
  backupTriggered: boolean;
  needsManualBackup: boolean;
}> {
  const dataset = await readAllSyncTables();

  const tryUpgradeBackupIfNeeded = async (
    syncEnabled: boolean
  ): Promise<{ backupTriggered: boolean; needsManualBackup: boolean }> => {
    if (options?.autoDownloadBackup === false) {
      return { backupTriggered: false, needsManualBackup: false };
    }
    if (syncEnabled) {
      try {
        const runDriveBackup =
          options?.driveBackupFn ??
          (await import('./driveBackup')).trySilentDriveUpgradeBackup;
        const res = await runDriveBackup();
        if (res.ok) {
          await markUpgradeBackupCompleted(res.uploadedAt);
          return { backupTriggered: true, needsManualBackup: false };
        }
      } catch {
        // Drive lỗi -> không ghi cờ, giữ thanh nhắc
      }
      return { backupTriggered: false, needsManualBackup: true };
    }
    // Chưa bật Drive: KHÔNG tải file ngầm, KHÔNG ghi cờ -> hiện thanh nhắc người dùng bấm
    return { backupTriggered: false, needsManualBackup: true };
  };

  if (!needsUuidMigration(dataset)) {
    const existingSettings = await db.settings.get('main');
    const nowISO = new Date().toISOString();
    let backedUpV7 = false;
    let needsManualBackup = false;
    const hasData =
      dataset.jobs.length > 0 || dataset.apartments.length > 0 || dataset.contacts.length > 0;
    const needsUpgradeBackup =
      Boolean(existingSettings) &&
      (!existingSettings!.stage5BackedUpAt ||
        !existingSettings!.stage5bBackedUpAt ||
        !existingSettings!.stage6aBackedUpAt ||
        !existingSettings!.stage6bBackedUpAt ||
        !existingSettings!.stage6b1BackedUpAt ||
        !existingSettings!.stage6b2BackedUpAt ||
        !existingSettings!.stage6c2BackedUpAt ||
        !existingSettings!.stage6c3BackedUpAt ||
        !existingSettings!.stage6dBackedUpAt ||
        !existingSettings!.stage6e1BackedUpAt);
    if (existingSettings && needsUpgradeBackup && hasData) {
      const bRes = await tryUpgradeBackupIfNeeded(Boolean(existingSettings.syncEnabled));
      backedUpV7 = bRes.backupTriggered;
      needsManualBackup = bRes.needsManualBackup;
    } else if (existingSettings && needsUpgradeBackup && !hasData) {
      // Máy mới hoàn toàn chưa có dữ liệu khách -> không cần nhắc sao lưu rỗng
      await markUpgradeBackupCompleted(nowISO);
    } else if (existingSettings && !existingSettings.uuidMigratedAt) {
      await db.settings.update('main', {
        uuidMigratedAt: nowISO,
      });
    }

    // Chuyển đổi dữ liệu "Thu một phần" cũ (6B.1) & TDS 2 ô + điểm đo cũ sang 3 ô đo độc lập (6B.2)
    const deviceId = existingSettings?.deviceId || getLocalDeviceId();
    const migratedJobs = dataset.jobs
      .map((j) => {
        const payRes = migrateLegacyPartialPaymentJob(j, { deviceId, nowISO });
        const tdsRes = migrateJobLegacyTdsFields(payRes.job);
        return { job: tdsRes.job, changed: payRes.migrated || tdsRes.migrated };
      })
      .filter((r) => r.changed)
      .map((r) => r.job);
    if (migratedJobs.length > 0) {
      await runWithRemoteSyncContext(async () => {
        await db.jobs.bulkPut(migratedJobs);
      });
    }

    // Chặng 6E-1: chuyển dữ liệu việc hỏi giá cũ sang bảng inquiries (không sửa/xóa jobs) & tự chuyển quá hạn nhắc 2 sang Không tiềm năng
    await migrateLegacyInquiryJobsInDb();
    await autoCloseExpiredInquiriesInDb();

    return {
      migrated: false,
      remappedCount: 0,
      backupTriggered: backedUpV7,
      needsManualBackup,
    };
  }

  const existingSettings = await db.settings.get('main');
  const hasCustomerData =
    dataset.jobs.length > 0 || dataset.apartments.length > 0 || dataset.contacts.length > 0;

  let backupTriggered = false;
  let needsManualBackup = false;
  if (hasCustomerData) {
    const bRes = await tryUpgradeBackupIfNeeded(Boolean(existingSettings?.syncEnabled));
    backupTriggered = bRes.backupTriggered;
    needsManualBackup = bRes.needsManualBackup;
  }

  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const result = migrateDatasetToUUIDs(dataset, { deviceId, nowISO });

  if (result.danglingReferences.length > 0) {
    console.warn('Cảnh báo khóa ngoại sau chuyển UUID:', result.danglingReferences);
  }

  const ds = result.dataset;

  await runWithRemoteSyncContext(async () => {
    await db.transaction(
      'rw',
      [
        db.apartments,
        db.machines,
        db.contacts,
        db.jobs,
        db.jobPhotos,
        db.materials,
        db.packages,
        db.referrers,
        db.templates,
        db.notebook,
        db.inventory,
        db.stockMovements,
        db.reminderCycles,
        db.mergeCandidates,
        db.settings,
      ],
      async () => {
        await Promise.all([
          db.apartments.clear(),
          db.machines.clear(),
          db.contacts.clear(),
          db.jobs.clear(),
          db.jobPhotos.clear(),
          db.materials.clear(),
          db.packages.clear(),
          db.referrers.clear(),
          db.templates.clear(),
          db.notebook.clear(),
          db.inventory.clear(),
          db.stockMovements.clear(),
          db.reminderCycles.clear(),
          db.mergeCandidates.clear(),
        ]);

        if (ds.apartments.length) await db.apartments.bulkPut(ds.apartments);
        if (ds.machines.length) await db.machines.bulkPut(ds.machines);
        if (ds.contacts.length) await db.contacts.bulkPut(ds.contacts);
        if (ds.jobs.length) await db.jobs.bulkPut(ds.jobs);
        if (ds.jobPhotos.length) await db.jobPhotos.bulkPut(ds.jobPhotos);
        if (ds.materials.length) await db.materials.bulkPut(ds.materials);
        if (ds.packages.length) await db.packages.bulkPut(ds.packages);
        if (ds.referrers.length) await db.referrers.bulkPut(ds.referrers);
        if (ds.templates.length) await db.templates.bulkPut(ds.templates);
        if (ds.notebook.length) await db.notebook.bulkPut(ds.notebook);
        if (ds.inventory.length) await db.inventory.bulkPut(ds.inventory);
        if (ds.stockMovements.length) await db.stockMovements.bulkPut(ds.stockMovements);
        if (ds.reminderCycles.length) await db.reminderCycles.bulkPut(ds.reminderCycles);
        if (ds.mergeCandidates.length) await db.mergeCandidates.bulkPut(ds.mergeCandidates);

        await db.settings.update('main', { uuidMigratedAt: nowISO });
      }
    );
  });

  return {
    migrated: true,
    remappedCount: result.remappedCount,
    backupTriggered,
    needsManualBackup,
  };
}
