import type {
  Apartment,
  AppSettings,
  Contact,
  Job,
  JobPhoto,
  Machine,
  SyncConflictLog,
  SyncMeta,
} from '../types/models.ts';
import type { SyncTablesDataset } from './uuidMigration.ts';
import { slugText } from './reviewEngine.ts';

export interface SharedAppSettings {
  coreMonths: AppSettings['coreMonths'];
  reminderFollowUpDays: number;
  reminderStopDays: number;
  commissionMode: AppSettings['commissionMode'];
  commissionFixedDefault: number;
  commissionPercentDefault: number;
  backupRemindDays: number;
  zaloSearchTemplate?: string;
  zaloUnitFormat?: AppSettings['zaloUnitFormat'];
  defaultDurations?: AppSettings['defaultDurations'];
  workingHours?: AppSettings['workingHours'];
  travelMinutesDefault?: number;
  travelMinutesSameBuilding?: number;
  calendarRemindHoursPrimary?: number;
  calendarRemindHoursSecondary?: number;
  defaultMinStock?: number;
  driveBackupFolderId?: string;
  driveBackupFolderName?: string;
  lastDriveBackupAt?: string;
  lastDriveBackupDeviceName?: string;
  businessProfile?: AppSettings['businessProfile'];
  aiModel?: string;
  aiProModel?: string;
  aiFeatures?: AppSettings['aiFeatures'];
  syncApiKeyEnabled?: boolean;
  /** CHỈ điền khi người dùng chủ động bật tùy chọn đồng bộ khóa sang máy 2 */
  sharedApiKey?: string;
  bankAccount?: AppSettings['bankAccount'];
  tdsMaxThreshold?: number;
  tdsJumpThreshold?: number;
  thankYouFollowUpEnabled?: boolean;
  updatedAt: string;
  deviceId: string;
}

/** Metadata ảnh đồng bộ trong device-<id>.json (KHÔNG chứa Blob) */
export type JobPhotoSyncRecord = Omit<JobPhoto, 'blob'>;

export interface DeviceSyncSnapshot {
  schemaVersion: 1;
  deviceId: string;
  deviceName: string;
  exportedAt: string;
  appVersion?: string;
  tables: Omit<SyncTablesDataset, 'jobPhotos'> & {
    jobPhotos: JobPhotoSyncRecord[];
  };
  sharedSettings?: SharedAppSettings;
}

export const CLOCK_SKEW_THRESHOLD_MS = 2 * 60 * 1000; // 2 phút

export interface ClockSkewEvaluation {
  hasSkew: boolean;
  skewMs: number;
  skewMinutes: number;
  serverTimeISO?: string;
  warningMessage?: string;
}

/**
 * Kiểm tra lệch giờ điện thoại so với giờ máy chủ Drive (qua HTTP header `Date`).
 * Lệch quá 2 phút -> hiện cảnh báo bật Ngày giờ tự động.
 */
export function evaluateClockSkew(
  serverDateHeader: string | null | undefined,
  localNowMs = Date.now()
): ClockSkewEvaluation {
  if (!serverDateHeader) {
    return { hasSkew: false, skewMs: 0, skewMinutes: 0 };
  }
  const serverMs = Date.parse(serverDateHeader);
  if (Number.isNaN(serverMs)) {
    return { hasSkew: false, skewMs: 0, skewMinutes: 0 };
  }
  const skewMs = Math.abs(localNowMs - serverMs);
  const hasSkew = skewMs > CLOCK_SKEW_THRESHOLD_MS;
  const skewMinutes = Math.max(1, Math.round(skewMs / 60000));
  return {
    hasSkew,
    skewMs,
    skewMinutes: hasSkew ? skewMinutes : 0,
    serverTimeISO: new Date(serverMs).toISOString(),
    warningMessage: hasSkew
      ? 'Giờ điện thoại không chính xác – bật Ngày giờ tự động'
      : undefined,
  };
}

/**
 * Trích xuất CHỈ các cài đặt nghiệp vụ dùng chung (tuyệt đối KHÔNG chứa apiKey,
 * cấu hình mở Zalo/Lịch riêng thiết bị, deviceId/deviceName, googleClientId, gợi ý đã tắt).
 */
export function extractSharedSettings(
  settings: AppSettings,
  deviceId: string
): SharedAppSettings {
  return {
    coreMonths: { ...settings.coreMonths },
    reminderFollowUpDays: settings.reminderFollowUpDays,
    reminderStopDays: settings.reminderStopDays,
    commissionMode: settings.commissionMode,
    commissionFixedDefault: settings.commissionFixedDefault,
    commissionPercentDefault: settings.commissionPercentDefault,
    backupRemindDays: settings.backupRemindDays,
    zaloSearchTemplate: settings.zaloSearchTemplate,
    zaloUnitFormat: settings.zaloUnitFormat,
    defaultDurations: settings.defaultDurations ? { ...settings.defaultDurations } : undefined,
    workingHours: settings.workingHours
      ? Object.fromEntries(
          Object.entries(settings.workingHours).map(([k, v]) => [k, { ...v }])
        ) as AppSettings['workingHours']
      : undefined,
    travelMinutesDefault: settings.travelMinutesDefault,
    travelMinutesSameBuilding: settings.travelMinutesSameBuilding,
    calendarRemindHoursPrimary: settings.calendarRemindHoursPrimary,
    calendarRemindHoursSecondary: settings.calendarRemindHoursSecondary,
    defaultMinStock: settings.defaultMinStock,
    driveBackupFolderId: settings.driveBackupFolderId,
    driveBackupFolderName: settings.driveBackupFolderName,
    lastDriveBackupAt: settings.lastDriveBackupAt,
    lastDriveBackupDeviceName: settings.lastDriveBackupDeviceName,
    businessProfile: settings.businessProfile ? { ...settings.businessProfile } : undefined,
    aiModel: settings.aiModel,
    aiProModel: settings.aiProModel,
    aiFeatures: settings.aiFeatures ? { ...settings.aiFeatures } : undefined,
    syncApiKeyEnabled: settings.syncApiKeyEnabled || undefined,
    ...(settings.syncApiKeyEnabled && settings.apiKey ? { sharedApiKey: settings.apiKey } : {}),
    bankAccount: settings.bankAccount ? { ...settings.bankAccount } : undefined,
    tdsMaxThreshold: settings.tdsMaxThreshold,
    tdsJumpThreshold: settings.tdsJumpThreshold,
    thankYouFollowUpEnabled: settings.thankYouFollowUpEnabled,
    updatedAt: settings.sharedSettingsUpdatedAt || '2020-01-01T00:00:00.000Z',
    deviceId: settings.sharedSettingsDeviceId || deviceId,
  };
}

/**
 * Áp dụng phần cài đặt dùng chung từ máy khác nếu mới hơn, giữ nguyên 100% cài đặt riêng thiết bị.
 */
export function mergeSharedSettings(
  local: AppSettings,
  remote?: SharedAppSettings
): { updated: AppSettings; changed: boolean } {
  if (!remote || !remote.updatedAt) return { updated: local, changed: false };
  const localTs = Date.parse(local.sharedSettingsUpdatedAt || '2020-01-01T00:00:00.000Z') || 0;
  const remoteTs = Date.parse(remote.updatedAt) || 0;

  const remoteWins =
    remoteTs > localTs ||
    (remoteTs === localTs &&
      (remote.deviceId || '') > (local.sharedSettingsDeviceId || ''));

  if (!remoteWins) return { updated: local, changed: false };

  return {
    changed: true,
    updated: {
      ...local,
      coreMonths: { ...remote.coreMonths },
      reminderFollowUpDays: remote.reminderFollowUpDays,
      reminderStopDays: remote.reminderStopDays,
      commissionMode: remote.commissionMode,
      commissionFixedDefault: remote.commissionFixedDefault,
      commissionPercentDefault: remote.commissionPercentDefault,
      backupRemindDays: remote.backupRemindDays,
      zaloSearchTemplate: remote.zaloSearchTemplate ?? local.zaloSearchTemplate,
      zaloUnitFormat: remote.zaloUnitFormat ?? local.zaloUnitFormat,
      defaultDurations: remote.defaultDurations ?? local.defaultDurations,
      workingHours: remote.workingHours ?? local.workingHours,
      travelMinutesDefault: remote.travelMinutesDefault ?? local.travelMinutesDefault,
      travelMinutesSameBuilding:
        remote.travelMinutesSameBuilding ?? local.travelMinutesSameBuilding,
      calendarRemindHoursPrimary:
        remote.calendarRemindHoursPrimary ?? local.calendarRemindHoursPrimary,
      calendarRemindHoursSecondary:
        remote.calendarRemindHoursSecondary ?? local.calendarRemindHoursSecondary,
      defaultMinStock: remote.defaultMinStock ?? local.defaultMinStock,
      driveBackupFolderId: remote.driveBackupFolderId ?? local.driveBackupFolderId,
      driveBackupFolderName: remote.driveBackupFolderName ?? local.driveBackupFolderName,
      lastDriveBackupAt: remote.lastDriveBackupAt ?? local.lastDriveBackupAt,
      lastDriveBackupDeviceName:
        remote.lastDriveBackupDeviceName ?? local.lastDriveBackupDeviceName,
      businessProfile: remote.businessProfile ?? local.businessProfile,
      aiModel: remote.aiModel ?? local.aiModel,
      aiProModel: remote.aiProModel ?? local.aiProModel,
      aiFeatures: remote.aiFeatures ?? local.aiFeatures,
      syncApiKeyEnabled: remote.syncApiKeyEnabled ?? local.syncApiKeyEnabled,
      ...(remote.syncApiKeyEnabled && remote.sharedApiKey
        ? { apiKey: remote.sharedApiKey }
        : {}),
      bankAccount: remote.bankAccount ?? local.bankAccount,
      tdsMaxThreshold: remote.tdsMaxThreshold ?? local.tdsMaxThreshold,
      tdsJumpThreshold: remote.tdsJumpThreshold ?? local.tdsJumpThreshold,
      thankYouFollowUpEnabled:
        remote.thankYouFollowUpEnabled ?? local.thankYouFollowUpEnabled,
      sharedSettingsUpdatedAt: remote.updatedAt,
      sharedSettingsDeviceId: remote.deviceId,
    },
  };
}

/** Tạo snapshot JSON để đẩy lên file `device-<deviceId>.json` (bỏ Blob khỏi jobPhotos) */
export function buildDeviceSnapshot(params: {
  deviceId: string;
  deviceName: string;
  dataset: SyncTablesDataset;
  settings: AppSettings;
  appVersion?: string;
  exportedAt?: string;
}): DeviceSyncSnapshot {
  const { deviceId, deviceName, dataset, settings, appVersion } = params;
  const exportedAt = params.exportedAt ?? new Date().toISOString();

  const photoMetas: JobPhotoSyncRecord[] = dataset.jobPhotos.map((p) => {
    const { blob: _omitBlob, ...meta } = p;
    return meta;
  });

  return {
    schemaVersion: 1,
    deviceId,
    deviceName,
    exportedAt,
    appVersion,
    tables: {
      ...dataset,
      jobPhotos: photoMetas,
    },
    sharedSettings: extractSharedSettings(settings, deviceId),
  };
}

function parseUtcMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function isRecordEqualIgnoringLocalOnly(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const clean = (obj: Record<string, unknown>) => {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (key === 'blob' || key === 'driveUploaded') continue;
      if (obj[key] !== undefined) copy[key] = obj[key];
    }
    return JSON.stringify(copy);
  };
  return clean(a) === clean(b);
}

function getRecordLabel(table: string, row: Record<string, unknown>): string {
  if (table === 'apartments') {
    const a = row as unknown as Apartment;
    return a.normalizedUnitCode || a.unitCode || a.detailAddress || a.project || a.id.slice(0, 8);
  }
  if (table === 'contacts') {
    const c = row as unknown as Contact;
    return c.name || c.phone || c.id.slice(0, 8);
  }
  if (table === 'machines') {
    const m = row as unknown as Machine;
    return `${m.brand || ''} ${m.model || ''}`.trim() || m.id.slice(0, 8);
  }
  if (table === 'jobs') {
    const j = row as unknown as Job;
    return j.stt ? `Việc #${j.stt}` : `Việc ngày ${j.executionDate || j.scheduledDate || j.contactDate || ''}`.trim();
  }
  return String(row.name || row.title || row.id || '').slice(0, 32);
}

/**
 * Gộp 1 bảng theo quy tắc Last-Write-Wins (so updatedAt theo UTC; deleted theo cùng quy tắc).
 * Chống vòng lặp: chỉ trả về `toWriteLocally` cho các bản ghi thực sự thay đổi từ máy khác.
 */
export function mergeTableLWW<T extends { id: string } & SyncMeta>(params: {
  tableName: string;
  localRows: T[];
  remoteRows: T[];
  remoteDeviceName: string;
  localDeviceName: string;
  lastSyncedAt?: string;
  preserveLocalBlob?: boolean;
}): {
  mergedRows: T[];
  toWriteLocally: T[];
  pulledCount: number;
  conflicts: SyncConflictLog[];
} {
  const {
    tableName,
    localRows,
    remoteRows,
    remoteDeviceName,
    localDeviceName,
    lastSyncedAt,
    preserveLocalBlob,
  } = params;

  const lastSyncMs = parseUtcMs(lastSyncedAt);
  const localMap = new Map<string, T>(localRows.map((r) => [r.id, r]));
  const mergedMap = new Map<string, T>(localMap);
  const toWriteLocally: T[] = [];
  const conflicts: SyncConflictLog[] = [];

  for (const remote of remoteRows) {
    const local = mergedMap.get(remote.id);

    if (!local) {
      mergedMap.set(remote.id, remote);
      toWriteLocally.push(remote);
      continue;
    }

    const localMs = parseUtcMs(local.updatedAt);
    const remoteMs = parseUtcMs(remote.updatedAt);

    // Nếu nội dung và updatedAt y hệt -> không làm gì (tránh ghi thừa & chống vòng lặp!)
    if (
      localMs === remoteMs &&
      (local.deviceId || '') === (remote.deviceId || '') &&
      Boolean(local.deleted) === Boolean(remote.deleted)
    ) {
      continue;
    }

    const remoteWins =
      remoteMs > localMs ||
      (remoteMs === localMs && (remote.deviceId || '') > (local.deviceId || ''));

    // Phát hiện xung đột khi 2 máy khác nhau cùng sửa 1 bản ghi sau lần đồng bộ trước
    const bothModifiedSinceLastSync =
      lastSyncMs > 0 &&
      localMs > lastSyncMs &&
      remoteMs > lastSyncMs &&
      (local.deviceId || '') !== (remote.deviceId || '') &&
      !isRecordEqualIgnoringLocalOnly(
        local as unknown as Record<string, unknown>,
        remote as unknown as Record<string, unknown>
      );

    if (bothModifiedSinceLastSync) {
      conflicts.push({
        table: tableName,
        recordId: remote.id,
        label: getRecordLabel(tableName, (remoteWins ? remote : local) as unknown as Record<string, unknown>),
        winner: remoteWins ? 'remote' : 'local',
        winnerDeviceName: remoteWins ? remoteDeviceName : localDeviceName,
        localUpdatedAt: local.updatedAt || '',
        remoteUpdatedAt: remote.updatedAt || '',
      });
    }

    if (remoteWins) {
      let nextRecord = remote;
      // Giữ lại Blob ảnh đã tải về cục bộ (nếu ảnh không bị xóa)
      if (preserveLocalBlob) {
        const localPhoto = local as unknown as JobPhoto;
        const remotePhoto = remote as unknown as JobPhoto;
        nextRecord = {
          ...remotePhoto,
          blob: remotePhoto.deleted ? undefined : localPhoto.blob,
          driveUploaded: remotePhoto.driveUploaded ?? localPhoto.driveUploaded ?? true,
        } as unknown as T;
      }
      mergedMap.set(remote.id, nextRecord);
      toWriteLocally.push(nextRecord);
    }
  }

  return {
    mergedRows: Array.from(mergedMap.values()),
    toWriteLocally,
    pulledCount: toWriteLocally.length,
    conflicts,
  };
}

export interface FullMergeResult {
  mergedDataset: SyncTablesDataset;
  writesByTable: Partial<SyncTablesDataset>;
  totalPulled: number;
  conflicts: SyncConflictLog[];
  mergedSettings: AppSettings;
  settingsChanged: boolean;
}

/**
 * Gộp lần lượt tất cả các file `device-*.json` của máy khác vào dữ liệu cục bộ.
 */
export function mergeAllRemoteSnapshots(params: {
  localDataset: SyncTablesDataset;
  localSettings: AppSettings;
  localDeviceName: string;
  remoteSnapshots: DeviceSyncSnapshot[];
  lastSyncedAt?: string;
}): FullMergeResult {
  const { localSettings, localDeviceName, remoteSnapshots, lastSyncedAt } = params;

  let currentDataset: SyncTablesDataset = {
    apartments: [...params.localDataset.apartments],
    machines: [...params.localDataset.machines],
    contacts: [...params.localDataset.contacts],
    jobs: [...params.localDataset.jobs],
    jobPhotos: [...params.localDataset.jobPhotos],
    materials: [...params.localDataset.materials],
    packages: [...params.localDataset.packages],
    referrers: [...params.localDataset.referrers],
    templates: [...params.localDataset.templates],
    notebook: [...params.localDataset.notebook],
    inventory: [...params.localDataset.inventory],
    stockMovements: [...params.localDataset.stockMovements],
    purchaseReceipts: [...(params.localDataset.purchaseReceipts ?? [])],
    materialAliases: [...(params.localDataset.materialAliases ?? [])],
    machineProducts: [...(params.localDataset.machineProducts ?? [])],
    aiLearningExamples: [...(params.localDataset.aiLearningExamples ?? [])],
    aiPeriodicRuns: [...(params.localDataset.aiPeriodicRuns ?? [])],
    troubleshootingLogs: [...(params.localDataset.troubleshootingLogs ?? [])],
    reminderCycles: [...params.localDataset.reminderCycles],
    mergeCandidates: [...params.localDataset.mergeCandidates],
  };

  let currentSettings = localSettings;
  let settingsChanged = false;
  const allConflicts: SyncConflictLog[] = [];

  const writtenMaps: Record<keyof SyncTablesDataset, Map<string, unknown>> = {
    apartments: new Map(),
    machines: new Map(),
    contacts: new Map(),
    jobs: new Map(),
    jobPhotos: new Map(),
    materials: new Map(),
    packages: new Map(),
    referrers: new Map(),
    templates: new Map(),
    notebook: new Map(),
    inventory: new Map(),
    stockMovements: new Map(),
    purchaseReceipts: new Map(),
    materialAliases: new Map(),
    machineProducts: new Map(),
    aiLearningExamples: new Map(),
    aiPeriodicRuns: new Map(),
    troubleshootingLogs: new Map(),
    reminderCycles: new Map(),
    mergeCandidates: new Map(),
  };

  // Sắp xếp snapshot theo exportedAt tăng dần để gộp ổn định
  const sortedSnaps = [...remoteSnapshots].sort((a, b) =>
    (a.exportedAt || '').localeCompare(b.exportedAt || '')
  );

  const tableKeys = Object.keys(writtenMaps) as Array<keyof SyncTablesDataset>;

  for (const snap of sortedSnaps) {
    if (!snap?.tables) continue;

    for (const key of tableKeys) {
      const remoteList = (snap.tables[key] ?? []) as Array<{ id: string } & SyncMeta>;
      const localList = (currentDataset[key] ?? []) as Array<{ id: string } & SyncMeta>;

      const res = mergeTableLWW({
        tableName: key,
        localRows: localList,
        remoteRows: remoteList,
        remoteDeviceName: snap.deviceName || snap.deviceId.slice(0, 8),
        localDeviceName,
        lastSyncedAt,
        preserveLocalBlob: key === 'jobPhotos',
      });

      (currentDataset as unknown as Record<string, unknown>)[key] = res.mergedRows;
      for (const row of res.toWriteLocally) {
        writtenMaps[key].set(row.id, row);
      }
      if (res.conflicts.length) {
        allConflicts.push(...res.conflicts);
      }
    }

    if (snap.sharedSettings) {
      const sRes = mergeSharedSettings(currentSettings, snap.sharedSettings);
      if (sRes.changed) {
        currentSettings = sRes.updated;
        settingsChanged = true;
      }
    }
  }

  const writesByTable: Partial<SyncTablesDataset> = {};
  let totalPulled = 0;
  for (const key of tableKeys) {
    const arr = Array.from(writtenMaps[key].values());
    if (arr.length > 0) {
      (writesByTable as unknown as Record<string, unknown>)[key] = arr;
      totalPulled += arr.length;
    }
  }

  return {
    mergedDataset: currentDataset,
    writesByTable,
    totalPulled,
    conflicts: allConflicts,
    mergedSettings: currentSettings,
    settingsChanged,
  };
}

export interface InitialMergeAnalysis {
  localCounts: { apartments: number; machines: number; contacts: number; jobs: number; photos: number };
  remoteCounts: { apartments: number; machines: number; contacts: number; jobs: number; photos: number };
  localIsEmpty: boolean;
  remoteIsEmpty: boolean;
  needsConfirmation: boolean;
  /** Số căn có cùng (dự án + mã căn chuẩn hóa) nhưng KHÁC ID giữa máy & Drive */
  overlappingUnitCount: number;
  sampleOverlappingUnits: string[];
  suspectedDuplicateExcelImport: boolean;
  remoteDevices: Array<{ deviceId: string; deviceName: string; exportedAt: string }>;
}

/**
 * Phân tích trước khi đồng bộ lần đầu trên thiết bị:
 * - Máy trống -> tải thẳng từ Drive (không cần hỏi)
 * - Cả 2 bên có dữ liệu -> hiện màn hình xác nhận
 * - Phát hiện nhiều mã căn chuẩn hóa trùng nhau nhưng khác ID -> cảnh báo đỏ "Có vẻ cả 2 máy đều đã nhập Excel riêng"
 */
export function analyzeInitialMerge(
  localDataset: SyncTablesDataset,
  remoteSnapshots: DeviceSyncSnapshot[]
): InitialMergeAnalysis {
  const activeAptsLocal = localDataset.apartments.filter((a) => !a.deleted);
  const localCounts = {
    apartments: activeAptsLocal.length,
    machines: localDataset.machines.filter((m) => !m.deleted).length,
    contacts: localDataset.contacts.filter((c) => !c.deleted).length,
    jobs: localDataset.jobs.filter((j) => !j.deleted).length,
    photos: localDataset.jobPhotos.filter((p) => !p.deleted).length,
  };

  // Gộp toàn bộ snapshot từ xa lại thành 1 tập đại diện để đếm chuẩn không bị trùng giữa các máy trên Drive
  const emptyDs: SyncTablesDataset = {
    apartments: [],
    machines: [],
    contacts: [],
    jobs: [],
    jobPhotos: [],
    materials: [],
    packages: [],
    referrers: [],
    templates: [],
    notebook: [],
    inventory: [],
    stockMovements: [],
    reminderCycles: [],
    mergeCandidates: [],
  };

  const remoteCombined = mergeAllRemoteSnapshots({
    localDataset: emptyDs,
    localSettings: {
      id: 'main',
      coreMonths: { loi_tho: 9, cum_chuc_nang: 18, loi_ro: 24 },
      reminderFollowUpDays: 3,
      reminderStopDays: 7,
      commissionMode: 'fixed',
      commissionFixedDefault: 45000,
      commissionPercentDefault: 15,
      backupRemindDays: 7,
    },
    localDeviceName: '',
    remoteSnapshots,
  }).mergedDataset;

  const activeAptsRemote = remoteCombined.apartments.filter((a) => !a.deleted);
  const remoteCounts = {
    apartments: activeAptsRemote.length,
    machines: remoteCombined.machines.filter((m) => !m.deleted).length,
    contacts: remoteCombined.contacts.filter((c) => !c.deleted).length,
    jobs: remoteCombined.jobs.filter((j) => !j.deleted).length,
    photos: remoteCombined.jobPhotos.filter((p) => !p.deleted).length,
  };

  const localIsEmpty = localCounts.apartments === 0 && localCounts.jobs === 0 && localCounts.contacts === 0;
  const remoteIsEmpty = remoteCounts.apartments === 0 && remoteCounts.jobs === 0 && remoteCounts.contacts === 0;

  // So mã căn chuẩn hóa giữa máy và Drive (chỉ tính trường hợp TRÙNG MÃ CĂN nhưng KHÁC ID!)
  const remoteByNormUnit = new Map<string, Set<string>>();
  for (const apt of activeAptsRemote) {
    if (!apt.normalizedUnitCode) continue;
    const key = `${slugText(apt.project)}|${apt.normalizedUnitCode}`;
    const set = remoteByNormUnit.get(key) ?? new Set<string>();
    set.add(apt.id);
    remoteByNormUnit.set(key, set);
  }

  let localWithNormCount = 0;
  const overlappingUnits: string[] = [];
  for (const apt of activeAptsLocal) {
    if (!apt.normalizedUnitCode) continue;
    localWithNormCount++;
    const key = `${slugText(apt.project)}|${apt.normalizedUnitCode}`;
    const remoteIds = remoteByNormUnit.get(key);
    if (remoteIds && remoteIds.size > 0 && !remoteIds.has(apt.id)) {
      overlappingUnits.push(`${apt.normalizedUnitCode} (${apt.project})`);
    }
  }

  const overlappingUnitCount = overlappingUnits.length;
  const suspectedDuplicateExcelImport =
    !localIsEmpty &&
    !remoteIsEmpty &&
    (overlappingUnitCount >= 3 ||
      (localWithNormCount >= 2 && overlappingUnitCount / localWithNormCount >= 0.3));

  return {
    localCounts,
    remoteCounts,
    localIsEmpty,
    remoteIsEmpty,
    needsConfirmation: !localIsEmpty && !remoteIsEmpty,
    overlappingUnitCount,
    sampleOverlappingUnits: overlappingUnits.slice(0, 6),
    suspectedDuplicateExcelImport,
    remoteDevices: remoteSnapshots.map((s) => ({
      deviceId: s.deviceId,
      deviceName: s.deviceName || s.deviceId.slice(0, 8),
      exportedAt: s.exportedAt,
    })),
  };
}
