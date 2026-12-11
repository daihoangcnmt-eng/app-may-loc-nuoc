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
import { restoreFromBackupJSON } from '../utils/backup';
import {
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

export function RestoreBackupModal({
  syncEnabled,
  folderId,
  folderName,
  onClose,
  onNotify,
}: RestoreBackupModalProps) {
  const [tab, setTab] = useState<'drive' | 'local'>(syncEnabled ? 'drive' : 'local');
  const [loadingList, setLoadingList] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [driveItems, setDriveItems] = useState<DriveBackupItem[]>([]);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [resolvedFolderId, setResolvedFolderId] = useState<string | undefined>(folderId);
  const [resolvedFolderName, setResolvedFolderName] = useState<string>(
    folderName || DRIVE_BACKUP_FOLDER_NAME
  );
  const [selectedItem, setSelectedItem] = useState<DriveBackupItem | null>(null);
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

  function startSelectDriveItem(item: DriveBackupItem) {
    setSelectedItem(item);
    setConfirmStep(1);
  }

  async function executeDriveRestore() {
    if (!selectedItem || restoring) return;
    setRestoring(true);
    try {
      const res = await restoreFromDriveBackupFile(selectedItem.id);
      onNotify(
        `Đã khôi phục từ Google Drive (${res.apartmentsCount} căn hộ, ${res.jobsCount} việc${res.includedPhotos ? `, ${res.photosCount} ảnh` : ''}).`
      );
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể khôi phục bản sao lưu này.');
    } finally {
      setRestoring(false);
    }
  }

  async function handleLocalFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (syncEnabled) {
      const step1 = window.confirm(
        'BƯỚC 1/2 — CẢNH BÁO ĐỒNG BỘ 2 MÁY:\nApp đang bật Đồng bộ Google Drive! Khôi phục từ file sao lưu sẽ THAY THẾ dữ liệu máy này và đặt mốc thời gian mới để LAN SANG CẢ ĐIỆN THOẠI KIA. Bạn muốn tiếp tục?'
      );
      if (!step1) return;
      const step2 = window.confirm(
        `BƯỚC 2/2 — XÁC NHẬN LẦN CUỐI:\nChắc chắn khôi phục file "${file.name}" và ghi đè sang cả 2 máy?`
      );
      if (!step2) return;
    } else {
      const step1 = window.confirm(
        'BƯỚC 1/2: Khôi phục từ file sao lưu sẽ THAY THẾ toàn bộ dữ liệu hiện đang có trên máy. Tiếp tục?'
      );
      if (!step1) return;
      const step2 = window.confirm(
        `BƯỚC 2/2: Xác nhận khôi phục dữ liệu từ file "${file.name}"?`
      );
      if (!step2) return;
    }

    setRestoring(true);
    try {
      const text = await file.text();
      const result = await restoreFromBackupJSON(text);
      onNotify(
        `Khôi phục thành công (${result.apartmentsCount} căn hộ, ${result.jobsCount} việc${result.includedPhotos ? `, ${result.photosCount} ảnh` : ''}).`
      );
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File sao lưu không hợp lệ.');
    } finally {
      setRestoring(false);
    }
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
              <p className="text-xs text-slate-500">Chọn nguồn bản sao lưu JSON để khôi phục</p>
            </div>
          </div>
          <button
            type="button"
            disabled={restoring}
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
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
              setSelectedItem(null);
              setConfirmStep(0);
            }}
            className={`flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold transition ${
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
              setSelectedItem(null);
              setConfirmStep(0);
            }}
            className={`flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold transition ${
              tab === 'local'
                ? 'bg-white text-sky-700 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            <HardDrive className="h-4 w-4" />
            Từ file trên máy
          </button>
        </div>

        {/* TAB 1: TỪ GOOGLE DRIVE */}
        {tab === 'drive' ? (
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

            {/* Xác nhận 2 bước khi đã chọn 1 bản trên Drive */}
            {selectedItem && confirmStep > 0 ? (
              <div className="rounded-2xl border-2 border-rose-300 bg-rose-50 p-3.5 space-y-3 text-xs text-rose-950">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                  <div className="space-y-1">
                    <div className="font-extrabold text-rose-800">
                      {confirmStep === 1
                        ? 'Bước 1/2: Xác nhận khôi phục bản sao lưu'
                        : 'Bước 2/2: Xác nhận lần cuối trước khi ghi đè'}
                    </div>
                    <div className="font-bold text-slate-900 break-all">{selectedItem.name}</div>
                    <div className="text-slate-700">
                      Tạo lúc: <strong>{formatDateTimeVN(selectedItem.createdTime)}</strong> • Máy:{' '}
                      <strong>{selectedItem.deviceName}</strong> •{' '}
                      <strong>{formatBytesVN(selectedItem.sizeBytes)}</strong>
                    </div>
                  </div>
                </div>

                <p className="leading-relaxed text-rose-900">
                  {syncEnabled
                    ? 'Đang bật Đồng bộ Google Drive: dữ liệu khôi phục sẽ được đặt mốc thời gian mới và TỰ ĐỘNG GHI ĐÈ SANG CẢ ĐIỆN THOẠI KIA (các bản ghi mới hơn không có trong bản sao lưu này sẽ bị ẩn/xóa).'
                    : 'Toàn bộ dữ liệu hiện tại trên điện thoại này sẽ bị thay thế bằng bản sao lưu đã chọn.'}
                </p>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => {
                      setSelectedItem(null);
                      setConfirmStep(0);
                    }}
                    className="h-11 flex-1 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700"
                  >
                    Hủy chọn
                  </button>
                  {confirmStep === 1 ? (
                    <button
                      type="button"
                      onClick={() => setConfirmStep(2)}
                      className="h-11 flex-1 rounded-xl bg-amber-600 text-xs font-extrabold text-white active:bg-amber-700"
                    >
                      Tiếp tục (Bước 2/2)
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void executeDriveRestore()}
                      className="h-11 flex-1 rounded-xl bg-rose-600 text-xs font-extrabold text-white active:bg-rose-700 disabled:opacity-60"
                    >
                      {restoring ? 'Đang khôi phục...' : 'Xác nhận khôi phục ngay'}
                    </button>
                  )}
                </div>
              </div>
            ) : loadingList ? (
              <div className="py-8 text-center text-xs font-semibold text-slate-500">
                Đang tải danh sách bản sao lưu từ Google Drive...
              </div>
            ) : driveError && driveItems.length === 0 ? (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center text-xs text-amber-950 space-y-2">
                <p className="font-semibold">{driveError}</p>
                <button
                  type="button"
                  onClick={() => void loadDriveBackups()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white"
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
                    onClick={() => startSelectDriveItem(item)}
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
                <strong>Lưu ý khi đang đồng bộ 2 máy:</strong> Khôi phục từ file JSON trên máy sẽ đặt mốc thời gian mới để lan sang cả điện thoại kia (hỏi xác nhận 2 bước).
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
                  Đọc được cả file sao lưu thường lẫn file sao lưu kèm ảnh (`.json`).
                </p>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => fileInputRef.current?.click()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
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
