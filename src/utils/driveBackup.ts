import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { AppSettings } from '../types/models';
import {
  createFullBackupJSON,
  downloadFullBackup,
  downloadFullBackupWithPhotos,
  restoreFromBackupJSON,
} from './backup';
import {
  buildDriveBackupFilename,
  buildDriveFolderUrl,
  computeDriveBackupRetention,
  DRIVE_BACKUP_FOLDER_NAME,
  DRIVE_BACKUP_KEEP_RECENT,
  getLocalDateKeyVN,
  hasDailyBackupForDate,
  isAppBackupFile,
  parseBackupFileMeta,
} from './driveBackupLogic';
import { DriveApiError } from './driveClient';
import { formatDriveHttpErrorVN } from './friendlyError';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  formatGoogleAuthErrorVN,
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_DRIVE_SCOPE,
  hasDriveFileScope,
  hasValidAccessToken,
  isStandalonePwaMode,
  loadStoredGoogleSession,
  requestDriveFileScopePopup,
  startGoogleRedirectLogin,
  trySilentTokenRefresh,
  type GoogleAuthErrorInfo,
} from './googleAuth';
import { getLocalDeviceId, getLocalDeviceName } from './uuid';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

export interface DriveBackupItem {
  id: string;
  name: string;
  sizeBytes: number;
  createdTime: string;
  modifiedTime: string;
  deviceName: string;
  includesPhotos: boolean;
  webViewLink?: string;
}

export interface BackupNowResult {
  ok: boolean;
  mode: 'drive' | 'local' | 'redirected' | 'cancelled';
  message: string;
  uploadedAt?: string;
  folderId?: string;
  folderName?: string;
  folderUrl?: string;
  filename?: string;
  keptCount?: number;
  deletedOldCount?: number;
  photoCount?: number;
  error?: GoogleAuthErrorInfo;
}

async function getSettingsSafe(): Promise<AppSettings> {
  return (await db.settings.get('main')) ?? { ...DEFAULT_SETTINGS, deviceId: getLocalDeviceId() };
}

function getClientId(settings: AppSettings): string {
  return (settings.googleClientId || DEFAULT_GOOGLE_CLIENT_ID).trim();
}

async function driveJsonFetch<T>(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new DriveApiError(res.status, formatDriveHttpErrorVN(res.status, bodyText), bodyText);
  }
  if (res.status === 204) return undefined as unknown as T;
  return (await res.json()) as T;
}

/** Kiểm tra thư mục sao lưu theo folderId (kể cả khi người dùng đổi tên / kéo sang chỗ khác) */
export async function inspectDriveBackupFolder(
  accessToken: string,
  folderId: string
): Promise<{ status: 'ok' | 'trashed' | 'not_found'; name?: string }> {
  try {
    const url = `${DRIVE_FILES_API}/${encodeURIComponent(folderId)}?fields=id,name,trashed,mimeType`;
    const meta = await driveJsonFetch<{
      id: string;
      name: string;
      trashed?: boolean;
      mimeType?: string;
    }>(url, accessToken);
    if (meta.trashed) {
      return { status: 'trashed', name: meta.name };
    }
    if (meta.mimeType && meta.mimeType !== 'application/vnd.google-apps.folder') {
      return { status: 'not_found' };
    }
    return { status: 'ok', name: meta.name };
  } catch (err) {
    if (err instanceof DriveApiError && (err.status === 404 || err.status === 403)) {
      return { status: 'not_found' };
    }
    throw err;
  }
}

/** Tìm xem đã có thư mục "May Loc Nuoc - Sao luu" chưa bị xóa nào do app tạo trước đó không */
async function findExistingBackupFolderByName(
  accessToken: string
): Promise<{ id: string; name: string } | null> {
  const q = encodeURIComponent(
    `name = '${DRIVE_BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const url = `${DRIVE_FILES_API}?q=${q}&fields=files(id,name)&orderBy=createdTime%20asc&pageSize=5`;
  const data = await driveJsonFetch<{ files?: Array<{ id: string; name: string }> }>(
    url,
    accessToken
  );
  return data.files?.[0] ?? null;
}

/** Tạo mới thư mục "May Loc Nuoc - Sao luu" trong My Drive */
export async function createDriveBackupFolder(
  accessToken: string
): Promise<{ id: string; name: string }> {
  const data = await driveJsonFetch<{ id: string; name: string }>(
    `${DRIVE_FILES_API}?fields=id,name`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: DRIVE_BACKUP_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    }
  );
  return data;
}

/** Liệt kê toàn bộ file trong thư mục sao lưu (lọc đúng tiền tố `sao-luu-` khi trả về) */
async function listAllFilesInFolder(
  accessToken: string,
  folderId: string
): Promise<
  Array<{
    id: string;
    name: string;
    size?: string;
    createdTime?: string;
    modifiedTime?: string;
    appProperties?: Record<string, string>;
    webViewLink?: string;
  }>
> {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const fields = encodeURIComponent(
    'files(id,name,size,createdTime,modifiedTime,appProperties,webViewLink)'
  );
  const url = `${DRIVE_FILES_API}?q=${q}&fields=${fields}&orderBy=createdTime%20desc&pageSize=200`;
  const data = await driveJsonFetch<{
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      createdTime?: string;
      modifiedTime?: string;
      appProperties?: Record<string, string>;
      webViewLink?: string;
    }>;
  }>(url, accessToken);
  return data.files ?? [];
}

async function uploadJsonBackupToFolder(params: {
  accessToken: string;
  folderId: string;
  filename: string;
  jsonText: string;
  deviceName: string;
  includePhotos: boolean;
}): Promise<{ id: string; name: string; size?: string; createdTime?: string }> {
  const boundary = `mln_backup_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = {
    name: params.filename,
    parents: [params.folderId],
    mimeType: 'application/json',
    description: `Sao lưu app Quản Lý Máy Lọc Nước (${params.deviceName})`,
    appProperties: {
      app: 'app-may-loc-nuoc',
      deviceName: params.deviceName.slice(0, 80),
      includesPhotos: params.includePhotos ? '1' : '0',
    },
  };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${params.jsonText}\r\n` +
    `--${boundary}--`;

  return driveJsonFetch<{ id: string; name: string; size?: string; createdTime?: string }>(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,size,createdTime`,
    params.accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
}

async function deleteFileFromDrive(accessToken: string, fileId: string): Promise<void> {
  await driveJsonFetch<void>(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'DELETE',
  });
}

async function downloadFileTextFromDrive(accessToken: string, fileId: string): Promise<string> {
  const res = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new DriveApiError(res.status, formatDriveHttpErrorVN(res.status, t), t);
  }
  return res.text();
}

/**
 * Xin quyền `drive.file` theo kiểu tăng dần (`include_granted_scopes: true`).
 * - Nếu token còn hạn và đã có `drive.file` -> dùng ngay.
 * - Nếu silentOnly = true -> chỉ thử xin im lặng, không hiện popup.
 * - Nếu interactive = true -> gọi popup xin thêm quyền `drive.file`, tự dự phòng Redirect nếu PWA standalone chặn popup.
 */
async function ensureDriveFileToken(
  settings: AppSettings,
  options: { interactive: boolean; postRedirectAction?: string }
): Promise<{ accessToken?: string; redirected?: boolean; error?: GoogleAuthErrorInfo }> {
  const stored = loadStoredGoogleSession();
  if (stored && hasValidAccessToken(stored) && hasDriveFileScope(stored)) {
    return { accessToken: stored.accessToken };
  }

  const clientId = getClientId(settings);

  // Thử xin lại im lặng nếu đã từng cấp drive.file trước đó
  if (stored?.grantedScopes?.includes(GOOGLE_DRIVE_FILE_SCOPE)) {
    const silent = await trySilentTokenRefresh(clientId, {
      scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_DRIVE_FILE_SCOPE}`,
    });
    if (silent && hasValidAccessToken(silent) && hasDriveFileScope(silent)) {
      return { accessToken: silent.accessToken };
    }
  }

  if (!options.interactive) {
    return {};
  }

  try {
    const session = await requestDriveFileScopePopup(clientId);
    return { accessToken: session.accessToken };
  } catch (err) {
    const authErr =
      err && typeof err === 'object' && 'friendlyMessage' in err
        ? (err as GoogleAuthErrorInfo)
        : formatGoogleAuthErrorVN('drive_file_scope_error', err instanceof Error ? err.message : String(err));

    if (
      isStandalonePwaMode() &&
      (authErr.code.includes('popup_failed') || authErr.code.includes('popup_blocked'))
    ) {
      startGoogleRedirectLogin(clientId, 'consent', {
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_DRIVE_FILE_SCOPE}`,
        postAction: options.postRedirectAction ?? 'drive_backup',
      });
      return { redirected: true };
    }
    return { error: authErr };
  }
}

/**
 * Đảm bảo có thư mục sao lưu hợp lệ (nếu bị xóa / vào thùng rác → báo & hỏi tạo lại khi interactive).
 */
async function resolveOrCreateBackupFolder(params: {
  accessToken: string;
  settings: AppSettings;
  interactive: boolean;
  confirmRecreate?: (reason: 'trashed' | 'not_found', oldName?: string) => boolean;
}): Promise<{ folderId?: string; folderName?: string; cancelled?: boolean; trashedNotice?: string }> {
  const { accessToken, settings, interactive } = params;

  if (settings.driveBackupFolderId) {
    const check = await inspectDriveBackupFolder(accessToken, settings.driveBackupFolderId);
    if (check.status === 'ok') {
      return {
        folderId: settings.driveBackupFolderId,
        folderName: check.name || settings.driveBackupFolderName || DRIVE_BACKUP_FOLDER_NAME,
      };
    }

    // Thư mục đã bị xóa hoặc đưa vào Thùng rác!
    if (!interactive) {
      return {
        trashedNotice: 'Thư mục sao lưu trên Google Drive đã bị xóa hoặc nằm trong Thùng rác.',
      };
    }

    const oldName = check.name || settings.driveBackupFolderName || DRIVE_BACKUP_FOLDER_NAME;
    const confirmed = params.confirmRecreate
      ? params.confirmRecreate(check.status, oldName)
      : window.confirm(
          `Thư mục sao lưu "${oldName}" trên Google Drive đã bị xóa hoặc nằm trong Thùng rác.\n\nBạn có muốn tạo lại thư mục "${DRIVE_BACKUP_FOLDER_NAME}" mới để tiếp tục sao lưu không?`
        );
    if (!confirmed) {
      return { cancelled: true };
    }
    const created = await createDriveBackupFolder(accessToken);
    return { folderId: created.id, folderName: created.name };
  }

  // Lần đầu: kiểm tra xem đã có thư mục tên chuẩn do app tạo chưa, nếu chưa thì tạo mới
  const existing = await findExistingBackupFolderByName(accessToken);
  if (existing) {
    return { folderId: existing.id, folderName: existing.name };
  }
  const created = await createDriveBackupFolder(accessToken);
  return { folderId: created.id, folderName: created.name };
}

/** Cập nhật thông tin thư mục & thời gian sao lưu Drive vào settings và đồng bộ sang máy kia */
async function saveDriveBackupSettings(patch: {
  driveBackupFolderId?: string;
  driveBackupFolderName?: string;
  lastDriveBackupAt?: string;
  lastBackupAt?: string;
  lastDriveBackupDeviceName?: string;
  driveBackupCount?: number;
  syncShared?: boolean;
}) {
  const current = await getSettingsSafe();
  const nowISO = new Date().toISOString();
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...current,
    id: 'main',
    ...(patch.driveBackupFolderId !== undefined
      ? { driveBackupFolderId: patch.driveBackupFolderId }
      : {}),
    ...(patch.driveBackupFolderName !== undefined
      ? { driveBackupFolderName: patch.driveBackupFolderName }
      : {}),
    ...(patch.lastDriveBackupAt !== undefined
      ? { lastDriveBackupAt: patch.lastDriveBackupAt }
      : {}),
    ...(patch.lastBackupAt !== undefined ? { lastBackupAt: patch.lastBackupAt } : {}),
    ...(patch.lastDriveBackupDeviceName !== undefined
      ? { lastDriveBackupDeviceName: patch.lastDriveBackupDeviceName }
      : {}),
    ...(patch.driveBackupCount !== undefined
      ? { driveBackupCount: patch.driveBackupCount }
      : {}),
    ...(patch.syncShared
      ? {
          sharedSettingsUpdatedAt: nowISO,
          sharedSettingsDeviceId: current.deviceId || getLocalDeviceId(),
        }
      : {}),
  });
  if (patch.syncShared) {
    notifyLocalDataMutated('settings');
  }
}

/**
 * Nút "Sao lưu ngay" (Cài đặt & thẻ nhắc trên Hôm nay):
 * - Nếu có mạng + đã bật đồng bộ Google: xin quyền `drive.file` tăng dần (chỉ hỏi lần đầu),
 *   upload thẳng lên thư mục "May Loc Nuoc - Sao luu", dọn bản cũ giữ 30 bản gần nhất + bản cuối mỗi tháng.
 * - Nếu offline hoặc chưa đăng nhập Google: tải file JSON về máy như cũ + ghi chú "Chưa lên Drive".
 */
export async function performBackupNow(options?: {
  includePhotos?: boolean;
}): Promise<BackupNowResult> {
  const includePhotos = Boolean(options?.includePhotos);
  const settings = await getSettingsSafe();
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const isSignedInForDrive = Boolean(settings.syncEnabled || loadStoredGoogleSession());

  // Offline hoặc chưa đăng nhập → tải về máy như cũ + ghi chú "Chưa lên Drive"
  if (!isOnline || !isSignedInForDrive) {
    if (includePhotos) {
      const res = await downloadFullBackupWithPhotos();
      return {
        ok: true,
        mode: 'local',
        uploadedAt: res.exportedAt,
        photoCount: res.photoCount,
        message: `Đã tải file sao lưu kèm ${res.photoCount} ảnh về máy (Chưa lên Drive).`,
      };
    }
    const exportedAt = await downloadFullBackup();
    return {
      ok: true,
      mode: 'local',
      uploadedAt: exportedAt,
      message: 'Đã tải file sao lưu JSON về máy (Chưa lên Drive).',
    };
  }

  // Online + đã đăng nhập → Sao lưu lên Google Drive (My Drive > May Loc Nuoc - Sao luu)
  const tokenRes = await ensureDriveFileToken(settings, {
    interactive: true,
    postRedirectAction: includePhotos ? 'drive_backup_photos' : 'drive_backup',
  });
  if (tokenRes.redirected) {
    return {
      ok: true,
      mode: 'redirected',
      message: 'Đang chuyển sang Google để cấp quyền lưu vào thư mục Sao lưu...',
    };
  }
  if (!tokenRes.accessToken) {
    return {
      ok: false,
      mode: 'drive',
      error: tokenRes.error,
      message:
        tokenRes.error?.friendlyMessage ||
        'Không cấp được quyền Google Drive để tạo thư mục sao lưu.',
    };
  }

  try {
    const folderRes = await resolveOrCreateBackupFolder({
      accessToken: tokenRes.accessToken,
      settings,
      interactive: true,
    });
    if (folderRes.cancelled || !folderRes.folderId) {
      return {
        ok: false,
        mode: 'cancelled',
        message: 'Đã hủy sao lưu lên Google Drive.',
      };
    }

    const now = new Date();
    const deviceName = settings.deviceName || getLocalDeviceName();
    const { json, exportedAt, photoCount } = await createFullBackupJSON({ includePhotos });
    const filename = buildDriveBackupFilename(now, { includePhotos });

    await uploadJsonBackupToFolder({
      accessToken: tokenRes.accessToken,
      folderId: folderRes.folderId,
      filename,
      jsonText: json,
      deviceName,
      includePhotos,
    });

    // Dọn các bản cũ ngoài (30 bản gần nhất + bản cuối mỗi tháng) — chỉ xóa file tiền tố `sao-luu-`
    const allFiles = await listAllFilesInFolder(tokenRes.accessToken, folderRes.folderId);
    const retention = computeDriveBackupRetention(allFiles, DRIVE_BACKUP_KEEP_RECENT);
    let deletedOldCount = 0;
    for (const oldFile of retention.toDelete) {
      try {
        await deleteFileFromDrive(tokenRes.accessToken, oldFile.id);
        deletedOldCount++;
      } catch {
        // Bỏ qua nếu không xóa được 1 file cũ
      }
    }

    await saveDriveBackupSettings({
      driveBackupFolderId: folderRes.folderId,
      driveBackupFolderName: folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME,
      lastDriveBackupAt: exportedAt,
      lastBackupAt: exportedAt,
      lastDriveBackupDeviceName: deviceName,
      driveBackupCount: retention.kept.length,
      syncShared: true,
    });

    return {
      ok: true,
      mode: 'drive',
      uploadedAt: exportedAt,
      folderId: folderRes.folderId,
      folderName: folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME,
      folderUrl: buildDriveFolderUrl(folderRes.folderId),
      filename,
      keptCount: retention.kept.length,
      deletedOldCount,
      photoCount,
      message: includePhotos
        ? `Đã lưu bản sao lưu kèm ${photoCount} ảnh lên Google Drive!`
        : 'Đã sao lưu thành công lên Google Drive!',
    };
  } catch (err) {
    const authErr = formatGoogleAuthErrorVN(
      err instanceof DriveApiError && err.status === 401 ? 'token_expired' : 'drive_backup_error',
      err instanceof Error ? err.message : String(err)
    );
    return {
      ok: false,
      mode: 'drive',
      error: authErr,
      message: `Lỗi sao lưu lên Drive: ${authErr.friendlyMessage}`,
    };
  }
}

/**
 * Sao lưu im lặng lên Google Drive trước nâng cấp (Chặng 7B.2 – A4).
 * Chỉ chạy khi đã bật đồng bộ và đã có token quyền `drive.file` (không mở popup, không tải file ngầm).
 * CHỈ trả về `ok: true` khi tải lên Drive thành công thật sự.
 */
export async function trySilentDriveUpgradeBackup(): Promise<{
  ok: boolean;
  uploadedAt?: string;
  reason?: string;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, reason: 'offline' };
  }
  const settings = await getSettingsSafe();
  if (!settings.syncEnabled) {
    return { ok: false, reason: 'sync_disabled' };
  }
  const tokenRes = await ensureDriveFileToken(settings, { interactive: false });
  if (!tokenRes.accessToken) {
    return { ok: false, reason: 'no_drive_file_token' };
  }
  try {
    const folderRes = await resolveOrCreateBackupFolder({
      accessToken: tokenRes.accessToken,
      settings,
      interactive: false,
    });
    if (!folderRes.folderId) {
      return { ok: false, reason: folderRes.trashedNotice || 'folder_missing' };
    }
    const now = new Date();
    const deviceName = settings.deviceName || getLocalDeviceName();
    const { json, exportedAt } = await createFullBackupJSON({ includePhotos: false });
    const filename = buildDriveBackupFilename(now, { includePhotos: false });

    await uploadJsonBackupToFolder({
      accessToken: tokenRes.accessToken,
      folderId: folderRes.folderId,
      filename,
      jsonText: json,
      deviceName,
      includePhotos: false,
    });

    const allFiles = await listAllFilesInFolder(tokenRes.accessToken, folderRes.folderId);
    const retention = computeDriveBackupRetention(allFiles, DRIVE_BACKUP_KEEP_RECENT);
    for (const oldFile of retention.toDelete) {
      try {
        await deleteFileFromDrive(tokenRes.accessToken, oldFile.id);
      } catch {
        // ignore single retention cleanup error
      }
    }

    await saveDriveBackupSettings({
      driveBackupFolderId: folderRes.folderId,
      driveBackupFolderName: folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME,
      lastDriveBackupAt: exportedAt,
      lastBackupAt: exportedAt,
      lastDriveBackupDeviceName: deviceName,
      driveBackupCount: retention.kept.length,
      syncShared: true,
    });

    return { ok: true, uploadedAt: exportedAt };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

let lastAutoBackupCheckedDateKey = '';
let autoBackupRunning = false;

/**
 * Tự động sao lưu 1 lần/ngày khi có mạng và đã đăng nhập (chỉ chạy im lặng khi đã có quyền `drive.file`).
 * - Kiểm tra thư mục trên Drive: nếu ĐÃ CÓ file sao lưu cùng ngày (từ máy này hoặc máy kia) thì bỏ qua!
 * - Giữ 30 bản gần nhất + bản cuối mỗi tháng.
 */
export async function maybeRunAutoDailyDriveBackup(): Promise<{
  ran: boolean;
  reason?: string;
}> {
  if (autoBackupRunning) return { ran: false, reason: 'busy' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ran: false, reason: 'offline' };
  }

  const todayKey = getLocalDateKeyVN(new Date());
  if (lastAutoBackupCheckedDateKey === todayKey) {
    return { ran: false, reason: 'checked_today' };
  }

  const settings = await getSettingsSafe();
  if (!settings.syncEnabled) return { ran: false, reason: 'sync_disabled' };

  // Chỉ tự sao lưu nếu máy có dữ liệu thật (tránh đẩy file rỗng khi máy vừa cài)
  const [aptCount, jobCount] = await Promise.all([
    db.apartments.filter((a) => !a.deleted).count(),
    db.jobs.filter((j) => !j.deleted).count(),
  ]);
  if (aptCount === 0 && jobCount === 0) {
    return { ran: false, reason: 'empty_db' };
  }

  // Chỉ chạy im lặng khi đã cấp quyền `drive.file` từ trước (không bật popup bất ngờ!)
  const tokenRes = await ensureDriveFileToken(settings, { interactive: false });
  if (!tokenRes.accessToken) {
    return { ran: false, reason: 'no_drive_file_scope_yet' };
  }

  autoBackupRunning = true;
  try {
    const folderRes = await resolveOrCreateBackupFolder({
      accessToken: tokenRes.accessToken,
      settings,
      interactive: false,
    });
    if (!folderRes.folderId) {
      return { ran: false, reason: folderRes.trashedNotice || 'folder_missing' };
    }

    const existingFiles = await listAllFilesInFolder(tokenRes.accessToken, folderRes.folderId);

    // Chỉ 1 máy sao lưu trong ngày: nếu máy kia (hoặc máy này) đã có bản cùng ngày thì bỏ qua!
    if (hasDailyBackupForDate(existingFiles, todayKey)) {
      const appCount = existingFiles.filter(isAppBackupFile).length;
      await saveDriveBackupSettings({
        driveBackupFolderId: folderRes.folderId,
        driveBackupFolderName: folderRes.folderName,
        driveBackupCount: appCount,
        syncShared: false,
      });
      lastAutoBackupCheckedDateKey = todayKey;
      return { ran: false, reason: 'already_backed_up_today' };
    }

    const now = new Date();
    const deviceName = settings.deviceName || getLocalDeviceName();
    const { json, exportedAt } = await createFullBackupJSON({ includePhotos: false });
    const filename = buildDriveBackupFilename(now, { includePhotos: false });

    const uploaded = await uploadJsonBackupToFolder({
      accessToken: tokenRes.accessToken,
      folderId: folderRes.folderId,
      filename,
      jsonText: json,
      deviceName,
      includePhotos: false,
    });

    const combinedFiles = [
      {
        id: uploaded.id,
        name: uploaded.name,
        size: uploaded.size,
        createdTime: uploaded.createdTime || exportedAt,
        modifiedTime: uploaded.createdTime || exportedAt,
      },
      ...existingFiles,
    ];
    const retention = computeDriveBackupRetention(combinedFiles, DRIVE_BACKUP_KEEP_RECENT);
    for (const oldFile of retention.toDelete) {
      try {
        await deleteFileFromDrive(tokenRes.accessToken, oldFile.id);
      } catch {
        // ignore single delete error
      }
    }

    await saveDriveBackupSettings({
      driveBackupFolderId: folderRes.folderId,
      driveBackupFolderName: folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME,
      lastDriveBackupAt: exportedAt,
      lastBackupAt: exportedAt,
      lastDriveBackupDeviceName: deviceName,
      driveBackupCount: retention.kept.length,
      syncShared: true,
    });

    lastAutoBackupCheckedDateKey = todayKey;
    return { ran: true };
  } catch (err) {
    console.warn('Tự sao lưu Google Drive hằng ngày thất bại:', err);
    return { ran: false, reason: 'error' };
  } finally {
    autoBackupRunning = false;
  }
}

/**
 * Lấy danh sách các bản sao lưu trong thư mục "May Loc Nuoc - Sao luu" cho tab "Khôi phục từ Google Drive".
 */
export async function fetchDriveBackupsList(): Promise<{
  ok: boolean;
  items: DriveBackupItem[];
  folderId?: string;
  folderName?: string;
  folderTrashed?: boolean;
  redirected?: boolean;
  message?: string;
}> {
  const settings = await getSettingsSafe();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, items: [], message: 'Đang offline — không thể tải danh sách từ Google Drive.' };
  }

  const tokenRes = await ensureDriveFileToken(settings, {
    interactive: true,
    postRedirectAction: 'drive_restore',
  });
  if (tokenRes.redirected) {
    return {
      ok: false,
      items: [],
      redirected: true,
      message: 'Đang chuyển sang Google để cấp quyền xem thư mục sao lưu...',
    };
  }
  if (!tokenRes.accessToken) {
    return {
      ok: false,
      items: [],
      message: tokenRes.error?.friendlyMessage || 'Hãy đăng nhập Google để xem bản sao lưu trên Drive.',
    };
  }

  try {
    let folderId = settings.driveBackupFolderId;
    let folderName = settings.driveBackupFolderName || DRIVE_BACKUP_FOLDER_NAME;

    if (folderId) {
      const check = await inspectDriveBackupFolder(tokenRes.accessToken, folderId);
      if (check.status !== 'ok') {
        return {
          ok: false,
          items: [],
          folderTrashed: true,
          message: `Thư mục sao lưu "${check.name || folderName}" đã bị xóa hoặc nằm trong Thùng rác trên Google Drive.`,
        };
      }
      if (check.name) folderName = check.name;
    } else {
      const existing = await findExistingBackupFolderByName(tokenRes.accessToken);
      if (!existing) {
        return {
          ok: true,
          items: [],
          message: 'Chưa có bản sao lưu nào trên Google Drive.',
        };
      }
      folderId = existing.id;
      folderName = existing.name;
    }

    const rawFiles = await listAllFilesInFolder(tokenRes.accessToken, folderId);
    const items: DriveBackupItem[] = rawFiles
      .filter(isAppBackupFile)
      .map((f) => {
        const meta = parseBackupFileMeta(f);
        return {
          id: f.id,
          name: f.name,
          sizeBytes: Number(f.size) || 0,
          createdTime: f.createdTime || f.modifiedTime || '',
          modifiedTime: f.modifiedTime || f.createdTime || '',
          deviceName: f.appProperties?.deviceName || 'Không rõ máy',
          includesPhotos: meta.includesPhotos,
          webViewLink: f.webViewLink,
        };
      })
      .sort((a, b) => {
        const ma = parseBackupFileMeta(a).sortKey;
        const mb = parseBackupFileMeta(b).sortKey;
        return mb - ma;
      });

    await saveDriveBackupSettings({
      driveBackupFolderId: folderId,
      driveBackupFolderName: folderName,
      driveBackupCount: items.length,
      syncShared: false,
    });

    return { ok: true, items, folderId, folderName };
  } catch (err) {
    const info = formatGoogleAuthErrorVN(
      err instanceof DriveApiError && err.status === 401 ? 'token_expired' : 'list_backups_error',
      err instanceof Error ? err.message : String(err)
    );
    return { ok: false, items: [], message: info.friendlyMessage };
  }
}

/**
 * Tải nội dung JSON của 1 file sao lưu trên Google Drive để xem trước các bảng trước khi khôi phục (Chặng 7B.2 – A9).
 */
export async function downloadDriveBackupText(fileId: string): Promise<string> {
  const settings = await getSettingsSafe();
  const tokenRes = await ensureDriveFileToken(settings, { interactive: true });
  if (!tokenRes.accessToken) {
    throw new Error(tokenRes.error?.friendlyMessage || 'Chưa có quyền truy cập Google Drive.');
  }
  return downloadFileTextFromDrive(tokenRes.accessToken, fileId);
}

/**
 * Tải 1 file sao lưu từ Google Drive và khôi phục vào Dexie (áp dụng đầy đủ quy tắc giữ bảng thiếu + tombstone khi đang đồng bộ).
 */
export async function restoreFromDriveBackupFile(
  fileId: string,
  preloadedText?: string
): Promise<{
  jobsCount: number;
  apartmentsCount: number;
  photosCount: number;
  includedPhotos: boolean;
}> {
  const text = preloadedText ?? (await downloadDriveBackupText(fileId));
  const res = await restoreFromBackupJSON(text);
  notifyLocalDataMutated('settings');
  return res;
}

/**
 * Tải THỦ CÔNG file Excel (.xlsx) lên thư mục "May Loc Nuoc - Sao luu" trên Google Drive.
 * - Chỉ chạy khi người dùng bấm tay (KHÔNG đưa vào sao lưu tự động hằng ngày).
 * - Quy tắc dọn bản cũ chỉ xóa file `.json` tiền tố `sao-luu-`, tuyệt đối KHÔNG xóa file `.xlsx`.
 */
export async function uploadExcelBackupToDrive(params: {
  filename: string;
  bytes: Uint8Array;
}): Promise<{
  ok: boolean;
  redirected?: boolean;
  folderUrl?: string;
  uploadedAt?: string;
  message: string;
}> {
  const settings = await getSettingsSafe();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, message: 'Đang offline — file Excel đã tải về máy (chưa lên Drive).' };
  }

  const tokenRes = await ensureDriveFileToken(settings, { interactive: true });
  if (tokenRes.redirected) {
    return {
      ok: true,
      redirected: true,
      message: 'Đang chuyển sang Google để cấp quyền lưu file Excel lên Drive...',
    };
  }
  if (!tokenRes.accessToken) {
    return {
      ok: false,
      message:
        tokenRes.error?.friendlyMessage ||
        'Chưa cấp quyền Google Drive — file Excel đã tải về máy.',
    };
  }

  try {
    const folderRes = await resolveOrCreateBackupFolder({
      accessToken: tokenRes.accessToken,
      settings,
      interactive: true,
    });
    if (folderRes.cancelled || !folderRes.folderId) {
      return { ok: false, message: 'Đã hủy tải file Excel lên Google Drive.' };
    }

    const boundary = `mln_xlsx_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const deviceName = settings.deviceName || getLocalDeviceName();
    const metadata = {
      name: params.filename,
      parents: [folderRes.folderId],
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      description: `Xuất Excel app Quản Lý Máy Lọc Nước (${deviceName})`,
      appProperties: {
        app: 'app-may-loc-nuoc',
        deviceName: deviceName.slice(0, 80),
        format: 'xlsx',
      },
    };

    const bodyBlob = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(metadata),
      `\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
      params.bytes.buffer as ArrayBuffer,
      `\r\n--${boundary}--`,
    ]);

    const res = await fetch(
      `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,createdTime`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: bodyBlob,
      }
    );
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new DriveApiError(res.status, t || `HTTP ${res.status}`, t);
    }

    const uploadedAt = new Date().toISOString();
    if (!settings.driveBackupFolderId) {
      await saveDriveBackupSettings({
        driveBackupFolderId: folderRes.folderId,
        driveBackupFolderName: folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME,
        syncShared: true,
      });
    }

    return {
      ok: true,
      folderUrl: buildDriveFolderUrl(folderRes.folderId),
      uploadedAt,
      message: `Đã tải ${params.filename} lên thư mục "${folderRes.folderName || DRIVE_BACKUP_FOLDER_NAME}" trên Google Drive!`,
    };
  } catch (err) {
    const info = formatGoogleAuthErrorVN(
      err instanceof DriveApiError && err.status === 401 ? 'token_expired' : 'xlsx_upload_error',
      err instanceof Error ? err.message : String(err)
    );
    return {
      ok: false,
      message: `Lỗi tải Excel lên Drive: ${info.friendlyMessage}`,
    };
  }
}
