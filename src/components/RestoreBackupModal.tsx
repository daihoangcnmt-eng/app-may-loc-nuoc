import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cloud,
  ExternalLink,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import { notifyLocalDataMutated } from '../db/database';
import {
  inspectBackupJSON,
  restoreFromBackupJSON,
  type BackupInspectionResult,
} from '../utils/backup';
import {
  downloadDriveBackupText,
  fetchDriveBackupsList,
  restoreFromDriveBackupFile,
  type DriveBackupItem,
} from '../utils/driveBackup';
import { buildDriveFolderUrl, DRIVE_BACKUP_FOLDER_NAME } from '../utils/driveBackupLogic';
import { formatBytesVN, formatDateTimeVN } from '../utils/format';

interface RestoreBackupModalProps {
  syncEnabled: boolean;
  folderId?: string;
  folderName?: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

interface PendingRestorePreview {
  source: 'drive' | 'local';
  fileName: string;
  rawText: string;
  inspection: BackupInspectionResult;
  driveItem?: DriveBackupItem;
}

export function RestoreBackupModal({
  syncEnabled,
  folderId,
  folderName,
  onClose,
  onNotify,
}: RestoreBackupModalProps) {
  const [tab, setTab] = useState<'drive' | 'local'>(syncEnabled ? 'drive' : 'local');
  const [loadingList, setLoadingList] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [driveItems, setDriveItems] = useState<DriveBackupItem[]>([]);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [resolvedFolderId, setResolvedFolderId] = useState<string | undefined>(folderId);
  const [resolvedFolderName, setResolvedFolderName] = useState<string>(
    folderName || DRIVE_BACKUP_FOLDER_NAME
  );
  const [pendingPreview, setPendingPreview] = useState<PendingRestorePreview | null>(null);
  const [confirmStep, setConfirmStep] = useState<0 | 1 | 2>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function loadDriveBackups() {
    setLoadingList(true);
    setDriveError(null);
    try {
      const res = await fetchDriveBackupsList();
      if (res.redirected) {
        onNotify(res.message || 'Đang chuyển sang Google để cấp quyền...');
        return;
      }
      if (!res.ok) {
        setDriveItems([]);
        setDriveError(res.message || 'Không tải được danh sách bản sao lưu trên Drive.');
      } else {
        setDriveItems(res.items);
        if (res.folderId) setResolvedFolderId(res.folderId);
        if (res.folderName) setResolvedFolderName(res.folderName);
        if (res.items.length === 0 && res.message) {
          setDriveError(res.message);
        }
      }
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    if (tab === 'drive') {
      void loadDriveBackups();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  async function startSelectDriveItem(item: DriveBackupItem) {
    setLoadingPreview(true);
    try {
      const rawText = await downloadDriveBackupText(item.id);
      const inspection = inspectBackupJSON(rawText);
      setPendingPreview({
        source: 'drive',
        fileName: item.name,
        rawText,
        inspection,
        driveItem: item,
      });
      setConfirmStep(1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được nội dung bản sao lưu này.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleLocalFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLoadingPreview(true);
    try {
      const rawText = await file.text();
      const inspection = inspectBackupJSON(rawText);
      setPendingPreview({
        source: 'local',
        fileName: file.name,
        rawText,
        inspection,
      });
      setConfirmStep(1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File sao lưu không hợp lệ.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function executePendingRestore() {
    if (!pendingPreview || restoring) return;
    setRestoring(true);
    try {
      if (pendingPreview.source === 'drive' && pendingPreview.driveItem) {
        const res = await restoreFromDriveBackupFile(
          pendingPreview.driveItem.id,
          pendingPreview.rawText
        );
        onNotify(
          `Đã khôi phục từ Google Drive (${res.apartmentsCount} căn hộ, ${res.jobsCount} việc${res.includedPhotos ? `, ${res.photosCount} ảnh` : ''}).`
        );
      } else {
        const res = await restoreFromBackupJSON(pendingPreview.rawText);
        notifyLocalDataMutated('settings');
        onNotify(
          `Khôi phục thành công (${res.apartmentsCount} căn hộ, ${res.jobsCount} việc${res.includedPhotos ? `, ${res.photosCount} ảnh` : ''}).`
        );
      }
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể khôi phục bản sao lưu này.');
    } finally {
      setRestoring(false);
    }
  }

  function renderConfirmationPanel() {
    if (!pendingPreview || confirmStep === 0) return null;
    const { inspection, driveItem } = pendingPreview;
    const nonEmptyTables = inspection.presentTables.filter((t) => t.count > 0);
    const emptyTables = inspection.presentTables.filter((t) => t.count === 0);

    return (
      <div className="rounded-2xl border-2 border-rose-300 bg-rose-50 p-3.5 space-y-3 text-xs text-rose-950">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-extrabold text-rose-800">
              {confirmStep === 1
                ? 'Bước 1/2: Kiểm tra nội dung file sao lưu'
                : 'Bước 2/2: Xác nhận lần cuối trước khi ghi đè'}
            </div>
            <div className="font-bold text-slate-900 break-all">{pendingPreview.fileName}</div>
            <div className="text-slate-700">
              Ngày file:{' '}
              <strong>
                {inspection.exportedAt
                  ? formatDateTimeVN(inspection.exportedAt)
                  : driveItem?.createdTime
                    ? formatDateTimeVN(driveItem.createdTime)
                    : 'Không rõ'}
              </strong>
              {inspection.version > 0 ? ` • DB v${inspection.version}` : ''}
              {driveItem ? ` • ${driveItem.deviceName} • ${formatBytesVN(driveItem.sizeBytes)}` : ''}
            </div>
          </div>
        </div>

        {/* Số bản ghi từng bảng có trong file */}
        <div className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-1.5 text-slate-700">
          <div className="font-extrabold text-slate-900">
            Dữ liệu CÓ trong file ({inspection.presentTables.length} bảng — sẽ thay thế dữ liệu hiện tại):
          </div>
          {nonEmptyTables.length > 0 ? (
            <div className="max-h-36 overflow-y-auto grid grid-cols-2 gap-x-3 gap-y-1">
              {nonEmptyTables.map((t) => (
                <div key={t.key} className="flex items-center justify-between gap-1">
                  <span className="truncate">{t.label}</span>
                  <strong className="shrink-0 text-slate-900">{t.count}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">Không có bảng nào chứa dữ liệu (&gt; 0).</div>
          )}
          {emptyTables.length > 0 && (
            <div className="border-t border-slate-100 pt-1 text-[11px] text-slate-500">
              Bảng có trong file nhưng rỗng (0 bản ghi): {emptyTables.map((t) => t.label).join(', ')}.
            </div>
          )}
        </div>

        {/* Danh sách bảng KHÔNG CÓ trong file -> sẽ giữ nguyên */}
        {inspection.missingTables.length > 0 && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-amber-950 space-y-1">
            <div className="font-extrabold text-amber-900">
              Bảng KHÔNG CÓ trong file ({inspection.missingTables.length} bảng — sẽ GIỮ NGUYÊN, không bị xóa):
            </div>
            <div className="text-[11px] leading-relaxed">
              {inspection.missingTables.map((m) => m.label).join(', ')}
            </div>
          </div>
        )}

        {/* Cảnh báo đồng bộ 2 máy */}
        <p className="rounded-xl border border-rose-200 bg-white/90 px-3 py-2 font-semibold leading-relaxed text-rose-900">
          {syncEnabled
            ? 'Khôi phục sẽ đè lên cả máy còn lại khi đồng bộ; nên đồng bộ xong và sao lưu hiện tại trước.'
            : 'Các bảng có trong file sẽ thay thế dữ liệu hiện tại trên điện thoại này.'}
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={restoring}
            onClick={() => {
              setPendingPreview(null);
              setConfirmStep(0);
            }}
            className="min-h-11 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700"
          >
            Hủy chọn
          </button>
          {confirmStep === 1 ? (
            <button
              type="button"
              onClick={() => setConfirmStep(2)}
              className="min-h-11 flex-1 rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white active:bg-amber-700"
            >
              Tiếp tục (Bước 2/2)
            </button>
          ) : (
            <button
              type="button"
              disabled={restoring}
              onClick={() => void executePendingRestore()}
              className="min-h-11 flex-1 rounded-xl bg-rose-600 px-3 text-xs font-extrabold text-white active:bg-rose-700 disabled:opacity-60"
            >
              {restoring ? 'Đang khôi phục...' : 'Xác nhận khôi phục'}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-4 pb-5 shadow-2xl space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
              <RotateCcw className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Khôi phục dữ liệu</h3>
              <p className="text-xs text-slate-500">Chọn bản sao lưu JSON để xem trước & khôi phục</p>
            </div>
          </div>
          <button
            type="button"
            disabled={restoring}
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2 Tab: Từ Google Drive / Từ file trên máy */}
        <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setTab('drive');
              setPendingPreview(null);
              setConfirmStep(0);
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold transition ${
              tab === 'drive'
                ? 'bg-white text-sky-700 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            <Cloud className="h-4 w-4" />
            Từ Google Drive
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('local');
              setPendingPreview(null);
              setConfirmStep(0);
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold transition ${
              tab === 'local'
                ? 'bg-white text-sky-700 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            <HardDrive className="h-4 w-4" />
            Từ file trên máy
          </button>
        </div>

        {loadingPreview ? (
          <div className="py-8 text-center text-xs font-semibold text-slate-500">
            Đang đọc và kiểm tra các bảng trong file sao lưu...
          </div>
        ) : pendingPreview && confirmStep > 0 ? (
          renderConfirmationPanel()
        ) : tab === 'drive' ? (
          <div className="space-y-3">
            {/* Thanh thông tin thư mục + Làm mới */}
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="truncate font-bold text-slate-800">{resolvedFolderName}</div>
                <div className="text-[11px] text-slate-500">
                  {driveItems.length} bản sao lưu trên Drive
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {resolvedFolderId && (
                  <a
                    href={buildDriveFolderUrl(resolvedFolderId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-8 items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 text-[11px] font-bold text-sky-700"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Mở Drive
                  </a>
                )}
                <button
                  type="button"
                  disabled={loadingList}
                  onClick={() => void loadDriveBackups()}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600"
                  aria-label="Tải lại danh sách"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loadingList ? (
              <div className="py-8 text-center text-xs font-semibold text-slate-500">
                Đang tải danh sách bản sao lưu từ Google Drive...
              </div>
            ) : driveError && driveItems.length === 0 ? (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center text-xs text-amber-950 space-y-2">
                <p className="font-semibold">{driveError}</p>
                <button
                  type="button"
                  onClick={() => void loadDriveBackups()}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Thử tải lại / Cấp quyền Drive
                </button>
              </div>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
                {driveItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void startSelectDriveItem(item)}
                    className="w-full rounded-2xl border border-slate-200 bg-white p-3 text-left transition active:bg-sky-50 hover:border-sky-300 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-slate-900">
                        {formatDateTimeVN(item.createdTime)}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.includesPhotos && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-800">
                            <ImageIcon className="h-2.5 w-2.5" />
                            Kèm ảnh
                          </span>
                        )}
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                          {formatBytesVN(item.sizeBytes)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="flex items-center gap-1 truncate">
                        <Smartphone className="h-3 w-3 shrink-0 text-slate-400" />
                        {item.deviceName}
                      </span>
                      <span className="truncate font-mono text-[10px] text-slate-400">
                        {item.name}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* TAB 2: TỪ FILE TRÊN MÁY */
          <div className="space-y-3">
            {syncEnabled && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 leading-relaxed">
                <strong>Lưu ý khi đang đồng bộ 2 máy:</strong> Khôi phục sẽ đè lên cả máy còn lại khi đồng bộ; nên đồng bộ xong và sao lưu hiện tại trước.
              </div>
            )}

            <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-5 text-center space-y-3">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-sky-600 shadow-xs">
                <Upload className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-extrabold text-slate-900">
                  Chọn file sao lưu JSON từ bộ nhớ máy
                </div>
                <p className="text-xs text-slate-500">
                  Xem trước ngày file, số bản ghi từng bảng và bảng không có trong file trước khi xác nhận.
                </p>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => fileInputRef.current?.click()}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
              >
                <Upload className="h-4 w-4" />
                {restoring ? 'Đang khôi phục...' : 'Chọn file .json trên điện thoại'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleLocalFileChange}
                className="hidden"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
