import { db, SYNCED_TABLE_NAMES, type SyncedTableName } from '../db/database';
import type { AppSettings, JobPhoto } from '../types/models';
import { base64ToBlob, blobToBase64 } from './photoUtils';
import { migrateJobLegacyTdsFields } from './tdsEngine';
import { getLocalDeviceId } from './uuid';

export interface SerializedJobPhoto extends Omit<JobPhoto, 'blob'> {
  base64: string;
}

export interface FullBackupPayload {
  app: 'app-may-loc-nuoc';
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;
  exportedAt: string;
  includesPhotos?: boolean;
  tables: {
    apartments: unknown[];
    machines: unknown[];
    contacts: unknown[];
    jobs: unknown[];
    jobPhotos?: SerializedJobPhoto[];
    materials: unknown[];
    packages: unknown[];
    referrers: unknown[];
    templates: unknown[];
    notebook: unknown[];
    inventory: unknown[];
    stockMovements?: unknown[];
    stockAudits?: unknown[];
    purchaseReceipts?: unknown[];
    materialAliases?: unknown[];
    machineProducts?: unknown[];
    aiLearningExamples?: unknown[];
    aiPeriodicRuns?: unknown[];
    troubleshootingLogs?: unknown[];
    bankReceiptFingerprints?: unknown[];
    dailyBatchSendCounts?: unknown[];
    reminderCycles?: unknown[];
    mergeCandidates: unknown[];
    socialGroups?: unknown[];
    socialPromotions?: unknown[];
    socialAssets?: unknown[];
    socialHolidays?: unknown[];
    socialPostHistory?: unknown[];
    inquiries?: unknown[];
    settings: unknown[];
  };
}

function sanitizeSettingsForExport(rows: AppSettings[]): Omit<AppSettings, 'apiKey'>[] {
  return rows.map((row) => {
    const clone = { ...row } as Record<string, unknown>;
    delete clone.apiKey;
    delete clone.geminiApiKey;
    return clone as Omit<AppSettings, 'apiKey'>;
  });
}

function buildBackupStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function createFullBackupJSON(options?: {
  includePhotos?: boolean;
}): Promise<{ filename: string; json: string; exportedAt: string; photoCount: number }> {
  const includePhotos = Boolean(options?.includePhotos);
  const exportedAt = new Date().toISOString();
  const rawSettings = await db.settings.toArray();

  let serializedPhotos: SerializedJobPhoto[] | undefined;
  if (includePhotos) {
    const photos = (await db.jobPhotos.toArray()).filter((p) => !p.deleted && Boolean(p.blob));
    serializedPhotos = [];
    for (const p of photos) {
      if (!p.blob) continue;
      const base64 = await blobToBase64(p.blob);
      const { blob: _omit, ...rest } = p;
      serializedPhotos.push({ ...rest, base64 });
    }
  }

  const active = async <T extends { deleted?: boolean }>(p: Promise<T[]>) =>
    (await p).filter((r) => !r.deleted);

  const payload: FullBackupPayload = {
    app: 'app-may-loc-nuoc',
    version: 16,
    exportedAt,
    includesPhotos: includePhotos,
    tables: {
      apartments: await active(db.apartments.toArray()),
      machines: await active(db.machines.toArray()),
      contacts: await active(db.contacts.toArray()),
      jobs: await active(db.jobs.toArray()),
      ...(includePhotos ? { jobPhotos: serializedPhotos } : {}),
      materials: await active(db.materials.toArray()),
      packages: await active(db.packages.toArray()),
      referrers: await active(db.referrers.toArray()),
      templates: await active(db.templates.toArray()),
      notebook: await active(db.notebook.toArray()),
      inventory: await active(db.inventory.toArray()),
      stockMovements: await active(db.stockMovements.toArray()),
      stockAudits: await active(db.stockAudits.toArray()),
      purchaseReceipts: await active(db.purchaseReceipts.toArray()),
      materialAliases: await active(db.materialAliases.toArray()),
      machineProducts: await active(db.machineProducts.toArray()),
      aiLearningExamples: await active(db.aiLearningExamples.toArray()),
      aiPeriodicRuns: await active(db.aiPeriodicRuns.toArray()),
      troubleshootingLogs: await active(db.troubleshootingLogs.toArray()),
      bankReceiptFingerprints: await active(db.bankReceiptFingerprints.toArray()),
      dailyBatchSendCounts: await active(db.dailyBatchSendCounts.toArray()),
      reminderCycles: await active(db.reminderCycles.toArray()),
      mergeCandidates: await active(db.mergeCandidates.toArray()),
      socialGroups: await active(db.socialGroups.toArray()),
      socialPromotions: await active(db.socialPromotions.toArray()),
      socialAssets: (await active(db.socialAssets.toArray())).map(({ blob: _omit, ...meta }) => meta),
      socialHolidays: await active(db.socialHolidays.toArray()),
      socialPostHistory: await active(db.socialPostHistory.toArray()),
      inquiries: await active(db.inquiries.toArray()),
      settings: sanitizeSettingsForExport(rawSettings),
    },
  };

  const stamp = buildBackupStamp();
  const filename = includePhotos
    ? `sao-luu-kem-anh-may-loc-nuoc_${stamp}.json`
    : `sao-luu-may-loc-nuoc_${stamp}.json`;

  return {
    filename,
    json: JSON.stringify(payload, null, includePhotos ? 0 : 2),
    exportedAt,
    photoCount: serializedPhotos?.length ?? 0,
  };
}

export function triggerFileDownload(filename: string, content: BlobPart, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Sao lưu JSON mặc định (KHÔNG kèm ảnh — nhẹ, nhanh) */
export async function downloadFullBackup(): Promise<string> {
  const { filename, json, exportedAt } = await createFullBackupJSON({ includePhotos: false });
  triggerFileDownload(filename, json, 'application/json;charset=utf-8');
  await db.settings.update('main', { lastBackupAt: exportedAt });
  return exportedAt;
}

/** Sao lưu kèm toàn bộ ảnh hiện trạng (file riêng) */
export async function downloadFullBackupWithPhotos(): Promise<{
  exportedAt: string;
  photoCount: number;
}> {
  const { filename, json, exportedAt, photoCount } = await createFullBackupJSON({
    includePhotos: true,
  });
  triggerFileDownload(filename, json, 'application/json;charset=utf-8');
  await db.settings.update('main', { lastBackupAt: exportedAt });
  return { exportedAt, photoCount };
}

export const BACKUP_TABLE_LABELS: Record<SyncedTableName, string> = {
  apartments: 'Căn hộ',
  machines: 'Máy lọc nước',
  contacts: 'Khách hàng',
  jobs: 'Công việc',
  jobPhotos: 'Ảnh chụp công việc',
  materials: 'Bảng giá vật tư',
  packages: 'Gói giá mẫu',
  referrers: 'Người giới thiệu',
  templates: 'Tin nhắn mẫu',
  notebook: 'Sổ tay',
  inventory: 'Tồn kho đầu kỳ',
  stockMovements: 'Nhập / Xuất kho',
  stockAudits: 'Phiếu kiểm kho',
  purchaseReceipts: 'Phiếu nhập hàng',
  materialAliases: 'Tên gọi khác vật tư',
  machineProducts: 'Danh mục máy bán',
  aiLearningExamples: 'Dữ liệu học AI',
  aiPeriodicRuns: 'Lịch chạy AI định kỳ',
  troubleshootingLogs: 'Sổ tay sự cố',
  bankReceiptFingerprints: 'Dấu vết biên lai ngân hàng',
  dailyBatchSendCounts: 'Giới hạn tin nhắn/ngày',
  reminderCycles: 'Đợt nhắc thay lõi',
  mergeCandidates: 'Nhóm nghi trùng căn',
  socialGroups: 'Nhóm đăng bài',
  socialPromotions: 'Chương trình khuyến mãi',
  socialAssets: 'Thư viện ảnh đăng bài',
  socialHolidays: 'Ngày lễ đăng bài',
  socialPostHistory: 'Lịch sử đăng bài',
  inquiries: 'Sổ khách hỏi giá',
};

export interface BackupInspectionTableEntry {
  key: SyncedTableName;
  label: string;
  count: number;
}

export interface BackupInspectionResult {
  exportedAt: string;
  version: number;
  includesPhotos: boolean;
  presentTables: BackupInspectionTableEntry[];
  missingTables: Array<{ key: SyncedTableName; label: string }>;
}

/**
 * Đọc xem trước nội dung file sao lưu JSON trước khi khôi phục (Chặng 7B.2 – A9):
 * trả về ngày file, phiên bản, số bản ghi từng bảng có trong file và danh sách bảng KHÔNG CÓ trong file.
 */
export function inspectBackupJSON(text: string): BackupInspectionResult {
  const parsed = JSON.parse(text) as FullBackupPayload;
  if (!parsed || parsed.app !== 'app-may-loc-nuoc' || !parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error('File này không phải file sao lưu hợp lệ của app Quản Lý Máy Lọc Nước.');
  }

  const tablesObj = parsed.tables as Record<string, unknown>;
  const hasPhotoTable =
    Array.isArray(parsed.tables.jobPhotos) &&
    (parsed.includesPhotos === true || parsed.tables.jobPhotos.length > 0);

  const presentTables: BackupInspectionTableEntry[] = [];
  const missingTables: Array<{ key: SyncedTableName; label: string }> = [];

  for (const tableName of SYNCED_TABLE_NAMES) {
    const rawVal = tablesObj[tableName];
    const hasOwnArray =
      Object.prototype.hasOwnProperty.call(tablesObj, tableName) && Array.isArray(rawVal);
    if (tableName === 'jobPhotos' && !hasPhotoTable) {
      missingTables.push({ key: tableName, label: BACKUP_TABLE_LABELS[tableName] });
      continue;
    }
    if (hasOwnArray) {
      presentTables.push({
        key: tableName,
        label: BACKUP_TABLE_LABELS[tableName],
        count: rawVal.length,
      });
    } else {
      missingTables.push({ key: tableName, label: BACKUP_TABLE_LABELS[tableName] });
    }
  }

  return {
    exportedAt: parsed.exportedAt || '',
    version: parsed.version ?? 0,
    includesPhotos: hasPhotoTable,
    presentTables,
    missingTables,
  };
}

/**
 * Khôi phục từ file sao lưu JSON (đọc được cả bản không ảnh lẫn bản kèm ảnh).
 * Chặng 7B.2 (A9):
 * - Bảng KHÔNG CÓ key trong file (file sao lưu phiên bản cũ) -> BỎ QUA hoàn toàn, KHÔNG xóa và KHÔNG tạo dấu xóa tombstone.
 * - Bảng CÓ mặt trong file với mảng rỗng `[]` -> vẫn hiểu là rỗng thật và xóa/tombstone như bình thường.
 * Khi đang bật đồng bộ Google Drive:
 * - Bản ghi khôi phục được đặt updatedAt = thời điểm khôi phục & deviceId máy này để lan sang máy kia.
 * - Các bản ghi cũ trong các bảng CÓ trong file nhưng không có ID trong file sao lưu được chuyển sang tombstone (deleted: true).
 */
export async function restoreFromBackupJSON(
  text: string
): Promise<{
  jobsCount: number;
  apartmentsCount: number;
  photosCount: number;
  includedPhotos: boolean;
  skippedMissingTables: SyncedTableName[];
}> {
  const parsed = JSON.parse(text) as FullBackupPayload;
  if (!parsed || parsed.app !== 'app-may-loc-nuoc' || !parsed.tables) {
    throw new Error('File này không phải file sao lưu hợp lệ của app Quản Lý Máy Lọc Nước.');
  }

  const existingMainSettings = await db.settings.get('main');
  const existingApiKey = existingMainSettings?.apiKey;
  const syncEnabled = Boolean(existingMainSettings?.syncEnabled);
  const localDeviceId = existingMainSettings?.deviceId || getLocalDeviceId();
  const restoreNowISO = new Date().toISOString();

  const hasPhotoTable =
    Array.isArray(parsed.tables.jobPhotos) &&
    (parsed.includesPhotos === true || parsed.tables.jobPhotos.length > 0);

  const restoredPhotos: JobPhoto[] = hasPhotoTable
    ? (parsed.tables.jobPhotos ?? [])
        .filter((p) => p && typeof p.base64 === 'string' && p.base64.length > 0)
        .map((p) => {
          const { base64, ...rest } = p;
          const blob = base64ToBlob(base64, rest.mimeType || 'image/jpeg');
          return {
            ...rest,
            blob,
            sizeBytes: rest.sizeBytes || blob.size,
            deleted: false,
            driveUploaded: false,
            updatedAt: restoreNowISO,
            deviceId: localDeviceId,
          };
        })
    : [];

  const stampRestored = (rows?: unknown[]): Array<Record<string, unknown>> =>
    (rows ?? []).map((r) => ({
      ...(r as Record<string, unknown>),
      deleted: false,
      updatedAt: restoreNowISO,
      deviceId: localDeviceId,
    }));

  const skippedMissingTables: SyncedTableName[] = [];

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
      db.stockAudits,
      db.purchaseReceipts,
      db.materialAliases,
      db.machineProducts,
      db.aiLearningExamples,
      db.aiPeriodicRuns,
      db.troubleshootingLogs,
      db.bankReceiptFingerprints,
      db.dailyBatchSendCounts,
      db.reminderCycles,
      db.mergeCandidates,
      db.socialGroups,
      db.socialPromotions,
      db.socialAssets,
      db.socialHolidays,
      db.socialPostHistory,
      db.inquiries,
      db.settings,
    ],
    async () => {
      const t = parsed.tables;
      const tablesObj = t as Record<string, unknown>;
      const incomingByTable: Record<string, Array<Record<string, unknown>>> = {
        apartments: stampRestored(t.apartments),
        machines: stampRestored(t.machines),
        contacts: stampRestored(t.contacts),
        jobs: stampRestored(t.jobs).map((j) => migrateJobLegacyTdsFields(j).job),
        materials: stampRestored(t.materials),
        packages: stampRestored(t.packages),
        referrers: stampRestored(t.referrers),
        templates: stampRestored(t.templates),
        notebook: stampRestored(t.notebook),
        inventory: stampRestored(t.inventory),
        stockMovements: stampRestored(t.stockMovements),
        stockAudits: stampRestored(t.stockAudits),
        purchaseReceipts: stampRestored(t.purchaseReceipts),
        materialAliases: stampRestored(t.materialAliases),
        machineProducts: stampRestored(t.machineProducts),
        aiLearningExamples: stampRestored(t.aiLearningExamples),
        aiPeriodicRuns: stampRestored(t.aiPeriodicRuns),
        troubleshootingLogs: stampRestored(t.troubleshootingLogs),
        bankReceiptFingerprints: stampRestored(t.bankReceiptFingerprints),
        dailyBatchSendCounts: stampRestored(t.dailyBatchSendCounts),
        reminderCycles: stampRestored(t.reminderCycles),
        mergeCandidates: stampRestored(t.mergeCandidates),
        socialGroups: stampRestored(t.socialGroups),
        socialPromotions: stampRestored(t.socialPromotions),
        socialAssets: stampRestored(t.socialAssets),
        socialHolidays: stampRestored(t.socialHolidays),
        socialPostHistory: stampRestored(t.socialPostHistory),
        inquiries: stampRestored(t.inquiries),
        ...(hasPhotoTable ? { jobPhotos: restoredPhotos as unknown as Array<Record<string, unknown>> } : {}),
      };

      for (const tableName of SYNCED_TABLE_NAMES) {
        if (tableName === 'jobPhotos' && !hasPhotoTable) {
          skippedMissingTables.push(tableName);
          continue;
        }
        // Chặng 7B.2 (A9): Bảng KHÔNG CÓ trong file sao lưu cũ -> bỏ qua hoàn toàn (KHÔNG xóa, KHÔNG tạo dấu xóa tombstone!)
        const hasOwnArray =
          Object.prototype.hasOwnProperty.call(tablesObj, tableName) &&
          Array.isArray(tablesObj[tableName]);
        if (!hasOwnArray) {
          skippedMissingTables.push(tableName);
          continue;
        }

        const incoming = incomingByTable[tableName] ?? [];
        const tbl = db.table(tableName);

        if (syncEnabled) {
          // Đánh dấu tombstone cho bản ghi cục bộ không có trong file sao lưu để lan sang máy kia
          const incomingIds = new Set(incoming.map((r) => String(r.id)));
          const existing = (await tbl.toArray()) as Array<{ id: string; deleted?: boolean }>;
          const tombstones = existing
            .filter((r) => !r.deleted && !incomingIds.has(r.id))
            .map((r) => ({
              ...r,
              deleted: true,
              ...(tableName === 'jobPhotos' ? { blob: undefined } : {}),
              updatedAt: restoreNowISO,
              deviceId: localDeviceId,
            }));
          if (tombstones.length) await tbl.bulkPut(tombstones as never[]);
        } else {
          await tbl.clear();
        }

        if (incoming.length) {
          await tbl.bulkPut(incoming as never[]);
        }
      }

      if (t.settings?.length) {
        const restoredSettings = (t.settings as AppSettings[]).map((s) => {
          const clean: AppSettings = { ...s };
          delete clean.apiKey;
          if (clean.id === 'main') {
            if (existingApiKey) clean.apiKey = existingApiKey;
            // Giữ nguyên cấu hình riêng thiết bị & trạng thái đồng bộ của máy đang khôi phục
            clean.deviceId = localDeviceId;
            clean.deviceName = existingMainSettings?.deviceName ?? clean.deviceName;
            clean.syncEnabled = existingMainSettings?.syncEnabled;
            clean.syncEmail = existingMainSettings?.syncEmail;
            clean.googleClientId = existingMainSettings?.googleClientId;
            clean.syncInitialCompleted = existingMainSettings?.syncInitialCompleted;
            clean.sharedSettingsUpdatedAt = restoreNowISO;
            clean.sharedSettingsDeviceId = localDeviceId;
          }
          return clean;
        });
        await db.settings.bulkPut(restoredSettings);
      }
    }
  );

  return {
    jobsCount: parsed.tables.jobs?.length ?? 0,
    apartmentsCount: parsed.tables.apartments?.length ?? 0,
    photosCount: restoredPhotos.length,
    includedPhotos: hasPhotoTable,
    skippedMissingTables,
  };
}
