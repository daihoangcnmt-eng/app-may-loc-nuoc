import {
  db,
  runWithRemoteSyncContext,
  setLocalMutationListener,
  SYNCED_TABLE_NAMES,
} from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  AppSettings,
  JobPhoto,
  SocialAsset,
  SyncConflictLog,
  SyncDeviceInfo,
  SyncLogEntry,
} from '../types/models';
import { APP_VERSION_SHORT } from './appVersion';
import {
  deleteDriveFile,
  downloadDeviceSnapshotFromDrive,
  downloadPhotoBlobFromDrive,
  DriveApiError,
  fetchDriveUserInfo,
  listAppDataFiles,
  setServerClockSkewListener,
  uploadDeviceSnapshotToDrive,
  uploadPhotoBlobToDrive,
  type DriveAppDataFile,
} from './driveClient';
import {
  consumeGoogleRedirectCallback,
  DEFAULT_GOOGLE_CLIENT_ID,
  formatGoogleAuthErrorVN,
  hasValidAccessToken,
  isStandalonePwaMode,
  loadStoredGoogleSession,
  requestGoogleTokenPopup,
  saveStoredGoogleSession,
  signOutGoogle,
  startGoogleRedirectLogin,
  trySilentTokenRefresh,
  type GoogleAuthErrorInfo,
  type StoredGoogleSession,
} from './googleAuth';
import {
  analyzeInitialMerge,
  buildDeviceSnapshot,
  checkRemoteSchemaCompatibility,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
  type ClockSkewEvaluation,
  type DeviceSyncSnapshot,
  type InitialMergeAnalysis,
} from './syncMerge';
import {
  getLocalDeviceId,
  getLocalDeviceName,
  newUUID,
  setLocalDeviceName,
} from './uuid';
import { ensureUuidMigrationOnDevice, readAllSyncTables } from './uuidMigrationRunner';
import {
  emitSyncEngineState,
  getSyncEngineState,
  loadJsonLS,
  PENDING_PUSH_KEY,
  saveJsonLS,
  SYNC_DEVICES_KEY,
  SYNC_LOGS_KEY,
  useSyncEngineState,
  type PendingInitialMergePrompt,
  type SyncEngineState,
  type SyncStatusKind,
} from './syncStore';

export {
  getSyncEngineState,
  useSyncEngineState,
  type PendingInitialMergePrompt,
  type SyncEngineState,
  type SyncStatusKind,
};

export interface SyncRuntimeOverrides {
  ensureValidAccessToken?: (settings: AppSettings) => Promise<string | null>;
  fetchDriveUserInfo?: (accessToken: string) => Promise<{ emailAddress?: string }>;
  listAppDataFiles?: (accessToken: string) => Promise<DriveAppDataFile[]>;
  downloadDeviceSnapshotFromDrive?: (
    accessToken: string,
    fileId: string
  ) => Promise<DeviceSyncSnapshot | null>;
  uploadDeviceSnapshotToDrive?: (params: {
    accessToken: string;
    deviceId: string;
    snapshot: DeviceSyncSnapshot;
    existingFileId?: string;
  }) => Promise<DriveAppDataFile>;
  uploadPhotoBlobToDrive?: (params: {
    accessToken: string;
    photoId: string;
    blob: Blob;
  }) => Promise<DriveAppDataFile>;
  deleteDriveFile?: (accessToken: string, fileId: string) => Promise<void>;
  skipAutoDailyBackup?: boolean;
}

let runtimeOverrides: SyncRuntimeOverrides | null = null;

/** Chỉ dùng cho kiểm thử tự động (tiêm lớp Drive giả chạy cùng fake-indexeddb) */
export function setSyncRuntimeOverridesForTest(overrides: SyncRuntimeOverrides | null): void {
  runtimeOverrides = overrides;
}

let engineState: SyncEngineState = getSyncEngineState();
let initialized = false;
let syncInProgress = false;
let localMutationSeq = 0;
let rerunRequestedWhileSyncing = false;
let debounceTimer: number | null = null;
let cachedDriveFiles: DriveAppDataFile[] = [];

function emit(patch: Partial<SyncEngineState>) {
  engineState = emitSyncEngineState(patch);
}

function setPendingPushFlag(val: boolean) {
  saveJsonLS(PENDING_PUSH_KEY, val);
  emit({
    pendingPush: val,
    status:
      !engineState.enabled
        ? 'disabled'
        : syncInProgress
          ? 'syncing'
          : val && typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline_pending'
            : engineState.status,
  });
}

function appendSyncLog(entry: SyncLogEntry) {
  const next = [entry, ...engineState.logs].slice(0, 20);
  saveJsonLS(SYNC_LOGS_KEY, next);
  emit({ logs: next });
}

function updateKnownDevices(devices: SyncDeviceInfo[]) {
  saveJsonLS(SYNC_DEVICES_KEY, devices);
  emit({ knownDevices: devices });
}

async function getSettingsSafe(): Promise<AppSettings> {
  return (await db.settings.get('main')) ?? { ...DEFAULT_SETTINGS, deviceId: getLocalDeviceId() };
}

function getEffectiveClientId(settings: AppSettings): string {
  return (settings.googleClientId || DEFAULT_GOOGLE_CLIENT_ID).trim();
}

function scheduleDebouncedSync() {
  if (!engineState.enabled) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emit({ status: 'offline_pending' });
    return;
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  // 5 giây sau lần lưu gần nhất (gom nhiều thao tác sửa liên tiếp thành 1 lần đồng bộ)
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void runSyncNow({ reason: 'auto_debounce' });
  }, 5000);
}

/**
 * Khởi động Sync Engine 1 lần khi app mở:
 * - Xử lý callback Redirect OAuth nếu vừa quay về từ Google
 * - Nạp trạng thái sync từ settings
 * - Gắn Dexie local mutation hook (5s debounce, có cờ chống vòng lặp!)
 * - Gắn visibilitychange & online listener
 */
export async function initSyncEngine(): Promise<{
  redirectError?: GoogleAuthErrorInfo;
  redirectSignedIn?: boolean;
  redirectPostAction?: string;
}> {
  if (initialized) return {};
  initialized = true;

  setServerClockSkewListener((evalRes) => {
    emit({ clockSkew: evalRes });
  });

  setLocalMutationListener(() => {
    localMutationSeq += 1;
    if (!engineState.enabled) return;
    setPendingPushFlag(true);
    if (syncInProgress) {
      rerunRequestedWhileSyncing = true;
    }
    scheduleDebouncedSync();
  });

  const redirectRes = consumeGoogleRedirectCallback();
  const settings = await getSettingsSafe();
  const storedSession = redirectRes.session ?? loadStoredGoogleSession();

  const deviceId = settings.deviceId || getLocalDeviceId();
  const deviceName = settings.deviceName || getLocalDeviceName();
  setLocalDeviceName(deviceName);

  const enabled = Boolean(settings.syncEnabled || redirectRes.session);
  if (redirectRes.session && !settings.syncEnabled) {
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      deviceId,
      deviceName,
      syncEnabled: true,
    });
  }

  emit({
    enabled,
    email: storedSession?.email || settings.syncEmail,
    deviceId,
    deviceName,
    lastSyncedAt: settings.lastSyncedAt,
    lastError: redirectRes.error ?? null,
    status: !enabled
      ? 'disabled'
      : redirectRes.error
        ? 'error'
        : typeof navigator !== 'undefined' && !navigator.onLine
          ? engineState.pendingPush
            ? 'offline_pending'
            : 'synced'
          : 'synced',
  });

  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && engineState.enabled) {
        void runSyncNow({ reason: 'visibility' });
      }
    });
    window.addEventListener('online', () => {
      if (engineState.enabled) {
        void runSyncNow({ reason: 'online' });
      }
    });
    window.addEventListener('offline', () => {
      if (engineState.enabled && engineState.pendingPush) {
        emit({ status: 'offline_pending' });
      }
    });
  }

  // Nếu đã bật đồng bộ (hoặc vừa đăng nhập redirect về) -> chạy đồng bộ ngay khi mở app
  if (enabled && navigator.onLine && !redirectRes.error) {
    void runSyncNow({ reason: 'startup' });
  }

  return {
    redirectError: redirectRes.error,
    redirectSignedIn: Boolean(redirectRes.session),
    redirectPostAction: redirectRes.postAction,
  };
}

/**
 * Đảm bảo có access token hợp lệ:
 * - Còn hạn -> dùng luôn
 * - Hết hạn -> thử xin lại im lặng (prompt='')
 * - Không xin được -> trả null và đặt trạng thái needs_reauth ("Đăng nhập lại")
 */
async function ensureValidAccessToken(settings: AppSettings): Promise<string | null> {
  const existing = loadStoredGoogleSession();
  if (existing && hasValidAccessToken(existing)) {
    return existing.accessToken;
  }
  const clientId = getEffectiveClientId(settings);
  const refreshed = await trySilentTokenRefresh(clientId);
  if (refreshed && hasValidAccessToken(refreshed)) {
    return refreshed.accessToken;
  }
  emit({
    status: 'needs_reauth',
    lastError: formatGoogleAuthErrorVN('token_expired', 'Không thể gia hạn token im lặng'),
  });
  return null;
}

/** Đăng nhập Google & kích hoạt Đồng bộ (hỗ trợ Popup GIS + tự dự phòng Redirect khi PWA standalone chặn popup) */
export async function signInAndEnableSync(options?: {
  forceRedirect?: boolean;
}): Promise<{ ok: boolean; redirected?: boolean; error?: GoogleAuthErrorInfo }> {
  const settings = await getSettingsSafe();
  const clientId = getEffectiveClientId(settings);

  if (options?.forceRedirect) {
    startGoogleRedirectLogin(clientId, 'select_account');
    return { ok: true, redirected: true };
  }

  try {
    const session = await requestGoogleTokenPopup(clientId, { prompt: 'select_account' });
    await finalizeSignInSession(session);
    return { ok: true };
  } catch (err) {
    const authErr =
      err && typeof err === 'object' && 'friendlyMessage' in err
        ? (err as GoogleAuthErrorInfo)
        : formatGoogleAuthErrorVN('signin_error', err instanceof Error ? err.message : String(err));

    // Nếu đang ở chế độ PWA standalone và bị chặn popup -> tự động chuyển sang Redirect dự phòng!
    if (
      isStandalonePwaMode() &&
      (authErr.code.includes('popup_failed') || authErr.code.includes('popup_blocked'))
    ) {
      startGoogleRedirectLogin(clientId, 'select_account');
      return { ok: true, redirected: true };
    }

    emit({ lastError: authErr, status: engineState.enabled ? 'needs_reauth' : 'error' });
    return { ok: false, error: authErr };
  }
}

async function finalizeSignInSession(session: StoredGoogleSession): Promise<void> {
  let email = session.email;
  try {
    const user = await fetchDriveUserInfo(session.accessToken);
    if (user.emailAddress) {
      email = user.emailAddress;
      saveStoredGoogleSession({ ...session, email });
    }
  } catch {
    // Sẽ lấy lại khi chạy sync
  }

  const settings = await getSettingsSafe();
  const deviceId = settings.deviceId || getLocalDeviceId();
  const deviceName = settings.deviceName || getLocalDeviceName();

  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...settings,
    id: 'main',
    deviceId,
    deviceName,
    syncEnabled: true,
    syncEmail: email || settings.syncEmail,
  });

  emit({
    enabled: true,
    email: email || settings.syncEmail,
    deviceId,
    deviceName,
    lastError: null,
    status: 'synced',
  });

  await runSyncNow({ reason: 'signin' });
}

export async function signOutAndDisableSync(): Promise<void> {
  signOutGoogle();
  const settings = await getSettingsSafe();
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...settings,
    id: 'main',
    syncEnabled: false,
  });
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  emit({
    enabled: false,
    status: 'disabled',
    lastError: null,
    pendingInitialMerge: null,
  });
}

export async function updateDeviceNameSetting(name: string): Promise<void> {
  const clean = name.trim() || 'Điện thoại của tôi';
  setLocalDeviceName(clean);
  const settings = await getSettingsSafe();
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...settings,
    id: 'main',
    deviceName: clean,
  });
  emit({ deviceName: clean });
  if (engineState.enabled) {
    setPendingPushFlag(true);
    scheduleDebouncedSync();
  }
}

export async function updateGoogleClientIdSetting(clientId: string): Promise<void> {
  const clean = clientId.trim() || DEFAULT_GOOGLE_CLIENT_ID;
  const settings = await getSettingsSafe();
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...settings,
    id: 'main',
    googleClientId: clean,
  });
}

/** Ghi các thay đổi nhận từ Drive xuống Dexie trong ngữ cảnh chống vòng lặp (KHÔNG đổi updatedAt/deviceId, KHÔNG pendingPush) */
async function applyRemoteWritesToDexie(
  writesByTable: Partial<Awaited<ReturnType<typeof readAllSyncTables>>>,
  mergedSettings?: AppSettings,
  settingsChanged?: boolean
): Promise<void> {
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
        for (const tableName of SYNCED_TABLE_NAMES) {
          const rows = writesByTable[tableName];
          if (rows && rows.length > 0) {
            await db.table(tableName).bulkPut(rows as never[]);
          }
        }
        if (settingsChanged && mergedSettings) {
          await db.settings.put(mergedSettings);
        }
      }
    );
  });
}

/**
 * Thực hiện 1 chu kỳ đồng bộ đầy đủ với Google Drive appDataFolder:
 * 1) Đảm bảo dữ liệu máy đã chuyển sang UUID (tự sao lưu trước nếu cần)
 * 2) Liệt kê file trên appDataFolder
 * 3) Tải & gộp file của các máy khác (chống vòng lặp!)
 * 4) Nếu lần đầu cả 2 bên có dữ liệu -> dừng và bật màn hình xác nhận gộp (cảnh báo nếu nghi nhập Excel 2 nơi!)
 * 5) Đẩy file `device-<deviceId>.json` của riêng máy này (chỉ khi có thay đổi cục bộ hoặc chưa có file trên Drive)
 * 6) Đẩy ảnh mới (`photo-<id>.jpg`) & xóa ảnh đã bị xóa mềm trên Drive (KHÔNG tự tải Blob ảnh máy khác — tải lười khi xem!)
 */
export async function runSyncNow(options?: {
  reason?: 'startup' | 'visibility' | 'auto_debounce' | 'manual' | 'online' | 'signin' | 'initial_confirm';
  forcePush?: boolean;
  /** Giới hạn nội bộ chống lặp vô hạn khi tự chạy lại sau ghi cục bộ giữa chu kỳ */
  _followUpDepth?: number;
}): Promise<{ ok: boolean; pushed: number; pulled: number; message?: string }> {
  if (syncInProgress) {
    rerunRequestedWhileSyncing = true;
    return { ok: true, pushed: 0, pulled: 0, message: 'Đang đồng bộ...' };
  }

  const settings = await getSettingsSafe();
  if (!settings.syncEnabled) {
    return { ok: false, pushed: 0, pulled: 0, message: 'Chưa bật đồng bộ Google Drive.' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emit({ status: 'offline_pending' });
    return { ok: false, pushed: 0, pulled: 0, message: 'Đang offline — thay đổi đã xếp hàng chờ mạng.' };
  }

  // Nếu đang chờ người dùng xác nhận gộp lần đầu -> không tự ý ghi đè
  if (engineState.pendingInitialMerge && options?.reason !== 'initial_confirm') {
    emit({ status: 'awaiting_merge_confirm' });
    return { ok: false, pushed: 0, pulled: 0, message: 'Đang chờ xác nhận gộp dữ liệu lần đầu.' };
  }

  const seqAtCycleStart = localMutationSeq;
  let seqAtSnapshotRead = seqAtCycleStart;
  let cycleSucceeded = false;
  rerunRequestedWhileSyncing = false;
  syncInProgress = true;
  emit({ status: 'syncing', lastError: null });

  try {
    // Bước 0: đảm bảo chuyển ID sang UUID hoàn tất trước khi đẩy lên Drive
    await ensureUuidMigrationOnDevice({ autoDownloadBackup: !runtimeOverrides });

    const accessToken = runtimeOverrides?.ensureValidAccessToken
      ? await runtimeOverrides.ensureValidAccessToken(settings)
      : await ensureValidAccessToken(settings);
    if (!accessToken) {
      return { ok: false, pushed: 0, pulled: 0, message: 'Phiên Google đã hết hạn — bấm Đăng nhập lại.' };
    }

    // Cập nhật email nếu chưa có
    let email = engineState.email || settings.syncEmail;
    if (!email) {
      const user = runtimeOverrides?.fetchDriveUserInfo
        ? await runtimeOverrides.fetchDriveUserInfo(accessToken)
        : await fetchDriveUserInfo(accessToken);
      if (user.emailAddress) {
        email = user.emailAddress;
        const stored = loadStoredGoogleSession();
        if (stored) saveStoredGoogleSession({ ...stored, email });
        await db.settings.update('main', { syncEmail: email });
        emit({ email });
      }
    }

    const myDeviceId = settings.deviceId || getLocalDeviceId();
    const myDeviceName = settings.deviceName || getLocalDeviceName();

    // Bước 1: Liệt kê các file trên appDataFolder
    const driveFiles = runtimeOverrides?.listAppDataFiles
      ? await runtimeOverrides.listAppDataFiles(accessToken)
      : await listAppDataFiles(accessToken);
    cachedDriveFiles = driveFiles;

    const myFileName = `device-${myDeviceId}.json`;
    const myDriveFile = driveFiles.find((f) => f.name === myFileName);
    const otherDeviceFiles = driveFiles.filter(
      (f) => f.name.startsWith('device-') && f.name.endsWith('.json') && f.name !== myFileName
    );
    const photoFilesByName = new Map(
      driveFiles
        .filter((f) => f.name.startsWith('photo-') && f.name.endsWith('.jpg'))
        .map((f) => [f.name, f])
    );

    // Bước 2: Tải snapshot của các máy khác
    const remoteSnapshots: DeviceSyncSnapshot[] = [];
    const devicesFound: SyncDeviceInfo[] = [];

    for (const file of otherDeviceFiles) {
      try {
        const snap = runtimeOverrides?.downloadDeviceSnapshotFromDrive
          ? await runtimeOverrides.downloadDeviceSnapshotFromDrive(accessToken, file.id)
          : await downloadDeviceSnapshotFromDrive(accessToken, file.id);
        if (snap && snap.tables) {
          remoteSnapshots.push(snap);
          const count =
            (snap.tables.apartments?.filter((a) => !a.deleted).length ?? 0) +
            (snap.tables.jobs?.filter((j) => !j.deleted).length ?? 0);
          devicesFound.push({
            deviceId: snap.deviceId,
            deviceName: snap.deviceName || snap.deviceId.slice(0, 8),
            lastSyncedAt: snap.exportedAt || file.modifiedTime || '',
            fileId: file.id,
            recordCount: count,
          });
        }
      } catch (err) {
        console.warn('Bỏ qua file Drive không đọc được:', file.name, err);
      }
    }

    // Bước 2b: Bảo vệ đồng bộ khác phiên bản (Chặng 6B.1 mục 5)
    // Nếu file trên Drive có schemaVersion > phiên bản app này -> CHẶN ĐẨY & yêu cầu cập nhật app!
    const schemaCompat = checkRemoteSchemaCompatibility(
      remoteSnapshots,
      CURRENT_SYNC_SCHEMA_VERSION
    );
    if (!schemaCompat.compatible) {
      const msg = schemaCompat.message || 'Máy này cần cập nhật trước khi đồng bộ';
      updateKnownDevices(devicesFound);
      appendSyncLog({
        id: newUUID(),
        timestamp: new Date().toISOString(),
        status: 'error',
        pushedRecords: 0,
        pulledRecords: 0,
        photosUploaded: 0,
        photosDownloaded: 0,
        conflicts: [],
        message: msg,
      });
      emit({
        status: 'needs_app_update',
        schemaBlockReason: msg,
      });
      return { ok: false, pushed: 0, pulled: 0, message: msg };
    }

    seqAtSnapshotRead = localMutationSeq;
    const localDataset = await readAllSyncTables();

    // Bước 3: Kiểm tra tình huống MÁY MỚI / LẦN ĐẦU GHÉP ĐÔI
    if (!settings.syncInitialCompleted && remoteSnapshots.length > 0) {
      const analysis = analyzeInitialMerge(localDataset, remoteSnapshots);
      if (analysis.needsConfirmation) {
        emit({
          status: 'awaiting_merge_confirm',
          pendingInitialMerge: {
            analysis,
            remoteSnapshots,
            driveFiles,
          },
          knownDevices: devicesFound,
        });
        return {
          ok: false,
          pushed: 0,
          pulled: 0,
          message: 'Phát hiện dữ liệu ở cả máy này và Google Drive — hãy xác nhận cách gộp.',
        };
      }
    }

    // Bước 4: Gộp dữ liệu từ các máy khác vào cục bộ (trong runWithRemoteSyncContext để CHỐNG VÒNG LẶP!)
    const mergeRes = mergeAllRemoteSnapshots({
      localDataset,
      localSettings: settings,
      localDeviceName: myDeviceName,
      remoteSnapshots,
      lastSyncedAt: settings.lastSyncedAt,
    });

    if (mergeRes.totalPulled > 0 || mergeRes.settingsChanged) {
      await applyRemoteWritesToDexie(
        mergeRes.writesByTable,
        mergeRes.mergedSettings,
        mergeRes.settingsChanged
      );
    }

    // Bước 5: Xử lý ảnh hiện trạng (đẩy ảnh chưa upload, xóa file ảnh đã bị xóa mềm)
    let photosUploaded = 0;
    let latestDataset = localDataset;
    if (mergeRes.totalPulled > 0) {
      seqAtSnapshotRead = localMutationSeq;
      latestDataset = await readAllSyncTables();
    }

    for (const photo of latestDataset.jobPhotos) {
      const fname = `photo-${photo.id}.jpg`;
      const existingDrivePhoto = photoFilesByName.get(fname);

      if (photo.deleted) {
        if (existingDrivePhoto) {
          try {
            if (runtimeOverrides?.deleteDriveFile) {
              await runtimeOverrides.deleteDriveFile(accessToken, existingDrivePhoto.id);
            } else {
              await deleteDriveFile(accessToken, existingDrivePhoto.id);
            }
          } catch {
            // Bỏ qua nếu đã xóa trước đó
          }
        }
        continue;
      }

      if (photo.blob && !photo.driveUploaded && !existingDrivePhoto) {
        const uploaded = runtimeOverrides?.uploadPhotoBlobToDrive
          ? await runtimeOverrides.uploadPhotoBlobToDrive({
              accessToken,
              photoId: photo.id,
              blob: photo.blob,
            })
          : await uploadPhotoBlobToDrive({
              accessToken,
              photoId: photo.id,
              blob: photo.blob,
            });
        photoFilesByName.set(fname, uploaded);
        photosUploaded++;
        // Đánh dấu driveUploaded trong ngữ cảnh remote để KHÔNG đổi updatedAt & KHÔNG gây vòng lặp!
        await runWithRemoteSyncContext(async () => {
          await db.jobPhotos.update(photo.id, { driveUploaded: true });
        });
        photo.driveUploaded = true;
      }
    }

    // Đồng bộ lười ảnh Kho nội dung đăng bài (socialAssets — giống hệt jobPhotos 4E)
    for (const asset of latestDataset.socialAssets ?? []) {
      const drivePhotoId = `asset-${asset.id}`;
      const fname = `photo-${drivePhotoId}.jpg`;
      const existingDrivePhoto = photoFilesByName.get(fname);

      if (asset.deleted) {
        if (existingDrivePhoto) {
          try {
            await deleteDriveFile(accessToken, existingDrivePhoto.id);
          } catch {
            // Bỏ qua nếu đã xóa trước đó
          }
        }
        continue;
      }

      if (asset.blob && !asset.driveUploaded && !existingDrivePhoto) {
        const uploaded = await uploadPhotoBlobToDrive({
          accessToken,
          photoId: drivePhotoId,
          blob: asset.blob,
        });
        photoFilesByName.set(fname, uploaded);
        photosUploaded++;
        await runWithRemoteSyncContext(async () => {
          await db.socialAssets.update(asset.id, { driveUploaded: true });
        });
        asset.driveUploaded = true;
      }
    }

    // Bước 6: Quyết định có cần đẩy `device-<myDeviceId>.json` lên Drive không
    // Chống vòng lặp: nếu B vừa nhận bản ghi từ A và B KHÔNG có thay đổi cục bộ (`!pendingPush`)
    // và file của B đã có trên Drive -> KHÔNG đẩy thừa!
    const shouldPushSnapshot =
      Boolean(options?.forcePush) ||
      engineState.pendingPush ||
      !myDriveFile ||
      photosUploaded > 0;

    let pushedRecords = 0;
    const syncedAtISO = new Date().toISOString();

    if (shouldPushSnapshot) {
      const currentSettingsAfterMerge = mergeRes.settingsChanged
        ? mergeRes.mergedSettings
        : settings;
      const snapshot = buildDeviceSnapshot({
        deviceId: myDeviceId,
        deviceName: myDeviceName,
        dataset: latestDataset,
        settings: currentSettingsAfterMerge,
        appVersion: APP_VERSION_SHORT,
        exportedAt: syncedAtISO,
      });

      const uploadedFile = runtimeOverrides?.uploadDeviceSnapshotToDrive
        ? await runtimeOverrides.uploadDeviceSnapshotToDrive({
            accessToken,
            deviceId: myDeviceId,
            snapshot,
            existingFileId: myDriveFile?.id,
          })
        : await uploadDeviceSnapshotToDrive({
            accessToken,
            deviceId: myDeviceId,
            snapshot,
            existingFileId: myDriveFile?.id,
          });

      pushedRecords = SYNCED_TABLE_NAMES.reduce(
        (sum, k) => sum + (latestDataset[k]?.length ?? 0),
        0
      );

      devicesFound.unshift({
        deviceId: myDeviceId,
        deviceName: `${myDeviceName} (máy này)`,
        lastSyncedAt: syncedAtISO,
        fileId: uploadedFile.id,
        recordCount:
          latestDataset.apartments.filter((a) => !a.deleted).length +
          latestDataset.jobs.filter((j) => !j.deleted).length,
      });
    } else if (myDriveFile) {
      devicesFound.unshift({
        deviceId: myDeviceId,
        deviceName: `${myDeviceName} (máy này)`,
        lastSyncedAt: settings.lastSyncedAt || myDriveFile.modifiedTime || syncedAtISO,
        fileId: myDriveFile.id,
        recordCount:
          latestDataset.apartments.filter((a) => !a.deleted).length +
          latestDataset.jobs.filter((j) => !j.deleted).length,
      });
    }

    await db.settings.update('main', {
      syncInitialCompleted: true,
      lastSyncedAt: syncedAtISO,
    });

    // Chặng 7B.1 (A3): CHỈ xóa cờ pendingPush nếu KHÔNG có thay đổi cục bộ mới trong lúc chu kỳ đang chạy
    const hadNewMutationDuringCycle =
      localMutationSeq !== seqAtSnapshotRead || localMutationSeq !== seqAtCycleStart;
    if (!hadNewMutationDuringCycle) {
      setPendingPushFlag(false);
    }
    cycleSucceeded = true;
    updateKnownDevices(devicesFound);

    const logEntry: SyncLogEntry = {
      id: newUUID(),
      timestamp: syncedAtISO,
      status: 'success',
      pushedRecords,
      pulledRecords: mergeRes.totalPulled,
      photosUploaded,
      photosDownloaded: 0,
      conflicts: mergeRes.conflicts as SyncConflictLog[],
      message:
        pushedRecords === 0 && mergeRes.totalPulled === 0 && photosUploaded === 0
          ? 'Dữ liệu đã khớp mới nhất (không có thay đổi)'
          : undefined,
    };
    appendSyncLog(logEntry);

    emit({
      status: 'synced',
      lastSyncedAt: syncedAtISO,
      lastError: null,
      schemaBlockReason: undefined,
    });

    // Tự động sao lưu 1 lần/ngày lên thư mục Google Drive (im lặng, chỉ chạy nếu đã cấp quyền drive.file & hôm nay chưa máy nào sao lưu)
    if (!runtimeOverrides?.skipAutoDailyBackup) {
      void import('./driveBackup').then(({ maybeRunAutoDailyDriveBackup }) =>
        maybeRunAutoDailyDriveBackup()
      );
    }

    return {
      ok: true,
      pushed: pushedRecords,
      pulled: mergeRes.totalPulled,
    };
  } catch (err) {
    const is401 = err instanceof DriveApiError && err.status === 401;
    const authErr = is401
      ? formatGoogleAuthErrorVN('token_expired', err.message)
      : formatGoogleAuthErrorVN(
          'sync_error',
          err instanceof Error ? err.message : String(err)
        );

    appendSyncLog({
      id: newUUID(),
      timestamp: new Date().toISOString(),
      status: 'error',
      pushedRecords: 0,
      pulledRecords: 0,
      photosUploaded: 0,
      photosDownloaded: 0,
      conflicts: [],
      message: authErr.friendlyMessage,
    });

    emit({
      status: is401 ? 'needs_reauth' : 'error',
      lastError: authErr,
    });

    return { ok: false, pushed: 0, pulled: 0, message: authErr.friendlyMessage };
  } finally {
    syncInProgress = false;
    const needsFollowUp =
      cycleSucceeded &&
      engineState.enabled &&
      (localMutationSeq !== seqAtSnapshotRead || rerunRequestedWhileSyncing) &&
      (options?._followUpDepth ?? 0) < 2;
    if (needsFollowUp) {
      rerunRequestedWhileSyncing = false;
      const nextDepth = (options?._followUpDepth ?? 0) + 1;
      setTimeout(() => {
        void runSyncNow({ reason: 'auto_debounce', _followUpDepth: nextDepth });
      }, 0);
    }
  }
}

/**
 * Xử lý lựa chọn của người dùng trên màn hình Xác nhận gộp lần đầu:
 * - 'merge': Sao lưu JSON trước rồi gộp cả 2 bên theo LWW
 * - 'use_drive_discard_local': Sao lưu JSON trước, bỏ dữ liệu máy này và lấy nguyên dữ liệu chuẩn trên Drive (tránh nhân đôi khi 2 máy cùng nhập Excel!)
 */
export async function resolveInitialMergeChoice(
  choice: 'merge' | 'use_drive_discard_local'
): Promise<{ ok: boolean; message: string }> {
  const pending = engineState.pendingInitialMerge;
  if (!pending) return { ok: false, message: 'Không có yêu cầu gộp nào đang chờ.' };

  // Luôn tự sao lưu JSON máy này trước khi gộp hoặc thay thế!
  try {
    const { downloadFullBackup } = await import('./backup');
    await downloadFullBackup();
  } catch {
    // Vẫn tiếp tục nếu người dùng đã xác nhận
  }

  const settings = await getSettingsSafe();

  if (choice === 'use_drive_discard_local') {
    const emptyDs: Awaited<ReturnType<typeof readAllSyncTables>> = {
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
      stockAudits: [],
      purchaseReceipts: [],
      materialAliases: [],
      machineProducts: [],
      aiLearningExamples: [],
      aiPeriodicRuns: [],
      troubleshootingLogs: [],
      bankReceiptFingerprints: [],
      dailyBatchSendCounts: [],
      reminderCycles: [],
      mergeCandidates: [],
      socialGroups: [],
      socialPromotions: [],
      socialAssets: [],
      socialHolidays: [],
      socialPostHistory: [],
      inquiries: [],
    };
    const mergedFromDrive = mergeAllRemoteSnapshots({
      localDataset: emptyDs,
      localSettings: settings,
      localDeviceName: engineState.deviceName,
      remoteSnapshots: pending.remoteSnapshots,
    });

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
          await Promise.all(SYNCED_TABLE_NAMES.map((t) => db.table(t).clear()));
          for (const t of SYNCED_TABLE_NAMES) {
            const rows = mergedFromDrive.mergedDataset[t] ?? [];
            if (rows.length) await db.table(t).bulkPut(rows as never[]);
          }
          await db.settings.put({
            ...mergedFromDrive.mergedSettings,
            syncInitialCompleted: true,
          });
        }
      );
    });

    emit({ pendingInitialMerge: null });
    const res = await runSyncNow({ reason: 'initial_confirm', forcePush: true });
    return {
      ok: res.ok,
      message: res.ok
        ? 'Đã sao lưu máy cũ và lấy sạch dữ liệu chuẩn từ Google Drive!'
        : res.message || 'Lỗi đồng bộ sau khi lấy từ Drive.',
    };
  }

  // 'merge': đánh dấu đã xác nhận và chạy đồng bộ gộp 2 bên + đẩy kết quả lên Drive
  await db.settings.update('main', { syncInitialCompleted: true });
  emit({ pendingInitialMerge: null });
  setPendingPushFlag(true);
  const res = await runSyncNow({ reason: 'initial_confirm', forcePush: true });
  return {
    ok: res.ok,
    message: res.ok
      ? `Đã sao lưu & gộp thành công (nhận ${res.pulled} bản ghi từ Drive)!`
      : res.message || 'Không thể gộp dữ liệu.',
  };
}

export function cancelPendingInitialMerge(): void {
  emit({ pendingInitialMerge: null, status: 'synced' });
}

/**
 * Tải lười (lazy load) 1 ảnh `photo-<id>.jpg` từ Drive khi người dùng mở xem thư viện/lightbox.
 * Lưu đệm Blob vào Dexie trong `runWithRemoteSyncContext` (KHÔNG đổi updatedAt, KHÔNG gây vòng lặp).
 */
export async function ensurePhotoBlobLoaded(photo: JobPhoto): Promise<Blob | null> {
  if (photo.blob) return photo.blob;
  if (!engineState.enabled) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const settings = await getSettingsSafe();
  const accessToken = await ensureValidAccessToken(settings);
  if (!accessToken) return null;

  const fileName = `photo-${photo.id}.jpg`;
  let file = cachedDriveFiles.find((f) => f.name === fileName);
  if (!file) {
    cachedDriveFiles = await listAppDataFiles(accessToken);
    file = cachedDriveFiles.find((f) => f.name === fileName);
  }
  if (!file) return null;

  const blob = await downloadPhotoBlobFromDrive(accessToken, file.id);
  await runWithRemoteSyncContext(async () => {
    await db.jobPhotos.update(photo.id, { blob, driveUploaded: true });
  });
  return blob;
}

/** Tải lười (lazy load) 1 ảnh Kho nội dung đăng bài `photo-asset-<id>.jpg` từ Drive */
export async function ensureSocialAssetBlobLoaded(asset: SocialAsset): Promise<Blob | null> {
  if (asset.blob) return asset.blob;
  if (!engineState.enabled) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const settings = await getSettingsSafe();
  const accessToken = await ensureValidAccessToken(settings);
  if (!accessToken) return null;

  const fileName = `photo-asset-${asset.id}.jpg`;
  let file = cachedDriveFiles.find((f) => f.name === fileName);
  if (!file) {
    cachedDriveFiles = await listAppDataFiles(accessToken);
    file = cachedDriveFiles.find((f) => f.name === fileName);
  }
  if (!file) return null;

  const blob = await downloadPhotoBlobFromDrive(accessToken, file.id);
  await runWithRemoteSyncContext(async () => {
    await db.socialAssets.update(asset.id, { blob, driveUploaded: true });
  });
  return blob;
}
