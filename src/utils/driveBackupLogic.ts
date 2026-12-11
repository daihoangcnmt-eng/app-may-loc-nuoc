/**
 * Hàm thuần cho Sao lưu Google Drive (có unit test trong scripts/test-drive-backup.mjs):
 * - Đặt tên file chuẩn `sao-luu-YYYY-MM-DD-HHmm.json` (và `-kem-anh.json` khi kèm ảnh)
 * - Kiểm tra đã có bản sao lưu cùng ngày chưa (để mỗi ngày chỉ 1 máy tự sao lưu)
 * - Chính sách dọn bản cũ: giữ 30 bản gần nhất + bản cuối mỗi tháng (CHỈ xóa file bắt đầu bằng `sao-luu-`)
 * - Kiểm tra nhắc sao lưu trên màn Hôm nay
 */

export const DRIVE_BACKUP_FOLDER_NAME = 'May Loc Nuoc - Sao luu';
export const DRIVE_BACKUP_PREFIX = 'sao-luu-';
export const DRIVE_BACKUP_KEEP_RECENT = 30;

export interface DriveBackupFileLike {
  id: string;
  name: string;
  size?: string | number;
  createdTime?: string;
  modifiedTime?: string;
  appProperties?: Record<string, string>;
  webViewLink?: string;
}

export interface ParsedBackupMeta {
  dateKey: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  sortKey: number; // epoch ms (hoặc giá trị so sánh chuẩn)
  includesPhotos: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Lấy các phần ngày giờ theo múi giờ Việt Nam (Asia/Ho_Chi_Minh) */
export function getVNDateParts(date: Date = new Date()): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: get('hour') === '24' ? '00' : get('hour'),
      minute: get('minute'),
    };
  } catch {
    return {
      year: String(date.getFullYear()),
      month: pad2(date.getMonth() + 1),
      day: pad2(date.getDate()),
      hour: pad2(date.getHours()),
      minute: pad2(date.getMinutes()),
    };
  }
}

export function getLocalDateKeyVN(date: Date = new Date()): string {
  const p = getVNDateParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Tạo tên file sao lưu chuẩn trên Google Drive:
 * - Mặc định: `sao-luu-YYYY-MM-DD-HHmm.json`
 * - Kèm ảnh: `sao-luu-YYYY-MM-DD-HHmm-kem-anh.json`
 */
export function buildDriveBackupFilename(
  date: Date = new Date(),
  options?: { includePhotos?: boolean }
): string {
  const p = getVNDateParts(date);
  const suffix = options?.includePhotos ? '-kem-anh' : '';
  return `${DRIVE_BACKUP_PREFIX}${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}${suffix}.json`;
}

export function buildDriveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

/** Kiểm tra file có đúng là file sao lưu do app tạo (bắt đầu bằng `sao-luu-`) */
export function isAppBackupFile(file: Pick<DriveBackupFileLike, 'name'>): boolean {
  const name = (file.name || '').trim();
  return name.startsWith(DRIVE_BACKUP_PREFIX) && name.toLowerCase().endsWith('.json');
}

/** Phân tích ngày/tháng/mốc sắp xếp từ tên file `sao-luu-YYYY-MM-DD-HHmm*.json` */
export function parseBackupFileMeta(file: DriveBackupFileLike): ParsedBackupMeta {
  const name = file.name || '';
  const includesPhotos =
    name.includes('-kem-anh') || file.appProperties?.includesPhotos === '1';

  const m = name.match(/^sao-luu-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})(\d{2}))?/);
  if (m) {
    const [, y, mo, d, hh = '00', mm = '00'] = m;
    const dateKey = `${y}-${mo}-${d}`;
    const monthKey = `${y}-${mo}`;
    const sortKey = Date.parse(`${y}-${mo}-${d}T${hh}:${mm}:00+07:00`) || 0;
    return { dateKey, monthKey, sortKey, includesPhotos };
  }

  const fallbackMs = Date.parse(file.createdTime || file.modifiedTime || '') || 0;
  const fallbackDate = fallbackMs > 0 ? new Date(fallbackMs) : new Date(0);
  const p = getVNDateParts(fallbackDate);
  return {
    dateKey: `${p.year}-${p.month}-${p.day}`,
    monthKey: `${p.year}-${p.month}`,
    sortKey: fallbackMs,
    includesPhotos,
  };
}

/**
 * Kiểm tra đã có bản sao lưu JSON tự động/thủ công cùng ngày (từ BẤT KỲ máy nào) hay chưa.
 * Chỉ tính các file sao lưu thường (không tính riêng file kèm ảnh nếu muốn đảm bảo bản chuẩn mỗi ngày,
 * hoặc tính cả 2 đều chứa đủ dữ liệu). Vì bản kèm ảnh cũng chứa đầy đủ 100% bảng JSON, nên tính cả 2!
 */
export function hasDailyBackupForDate(
  files: DriveBackupFileLike[],
  dateKey: string
): boolean {
  return files.some((f) => {
    if (!isAppBackupFile(f)) return false;
    return parseBackupFileMeta(f).dateKey === dateKey;
  });
}

export interface RetentionPlanResult<T extends DriveBackupFileLike> {
  kept: T[];
  toDelete: T[];
  ignoredNonAppFiles: T[];
}

/**
 * Chính sách giữ bản sao lưu trên Google Drive:
 * - CHỈ xử lý file do app tạo (tiền tố `sao-luu-`, đuôi `.json`); tuyệt đối không đụng file khác của người dùng!
 * - Giữ `keepRecent` bản mới nhất (mặc định 30 bản)
 * - CỘNG THÊM bản mới nhất (bản cuối) của mỗi tháng
 * - Các bản cũ hơn ngoài 2 tập trên → đưa vào danh sách `toDelete`.
 */
export function computeDriveBackupRetention<T extends DriveBackupFileLike>(
  files: T[],
  keepRecent: number = DRIVE_BACKUP_KEEP_RECENT
): RetentionPlanResult<T> {
  const appFiles: Array<{ file: T; meta: ParsedBackupMeta }> = [];
  const ignoredNonAppFiles: T[] = [];

  for (const f of files) {
    if (!isAppBackupFile(f)) {
      ignoredNonAppFiles.push(f);
      continue;
    }
    appFiles.push({ file: f, meta: parseBackupFileMeta(f) });
  }

  // Sắp xếp mới nhất lên đầu (ổn định theo id nếu trùng phút)
  appFiles.sort((a, b) => {
    if (b.meta.sortKey !== a.meta.sortKey) return b.meta.sortKey - a.meta.sortKey;
    return b.file.id.localeCompare(a.file.id);
  });

  const keepIds = new Set<string>();

  // 1) Giữ 30 bản gần nhất
  for (let i = 0; i < Math.min(keepRecent, appFiles.length); i++) {
    keepIds.add(appFiles[i].file.id);
  }

  // 2) Giữ bản cuối cùng (mới nhất) của mỗi tháng
  const seenMonth = new Set<string>();
  for (const item of appFiles) {
    if (!seenMonth.has(item.meta.monthKey)) {
      seenMonth.add(item.meta.monthKey);
      keepIds.add(item.file.id);
    }
  }

  const kept: T[] = [];
  const toDelete: T[] = [];
  for (const item of appFiles) {
    if (keepIds.has(item.file.id)) kept.push(item.file);
    else toDelete.push(item.file);
  }

  return { kept, toDelete, ignoredNonAppFiles };
}

/**
 * Kiểm tra đã đến lúc hiện thẻ nhắc sao lưu trên màn Hôm nay hay chưa.
 */
export function isBackupReminderDue(params: {
  lastBackupAt?: string;
  lastDriveBackupAt?: string;
  backupRemindDays?: number;
  nowMs?: number;
}): boolean {
  const days = Math.max(1, params.backupRemindDays ?? 7);
  const nowMs = params.nowMs ?? Date.now();
  const latestMs = Math.max(
    Date.parse(params.lastBackupAt || '') || 0,
    Date.parse(params.lastDriveBackupAt || '') || 0
  );
  if (latestMs <= 0) return true;
  return nowMs - latestMs >= days * 24 * 60 * 60 * 1000;
}
