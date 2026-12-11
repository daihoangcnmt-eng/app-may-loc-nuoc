import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Package,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  Wrench,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { StorageProtectionStatus } from '../utils/storage';
import { requestPersistentStorage } from '../utils/storage';
import { downloadFullBackup, restoreFromBackupJSON } from '../utils/backup';
import { formatDateTimeVN, formatMoney } from '../utils/format';

interface SettingsViewProps {
  storageStatus: StorageProtectionStatus;
  onStorageStatusChange: (status: StorageProtectionStatus) => void;
  onOpenCatalog: (section: 'materials' | 'packages') => void;
  onOpenExcelImport: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  storageStatus,
  onStorageStatusChange,
  onOpenCatalog,
  onOpenExcelImport,
  onNotify,
}: SettingsViewProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const materialCount = useLiveQuery(() => db.materials.count(), []) ?? 0;
  const packageCount = useLiveQuery(() => db.packages.count(), []) ?? 0;
  const jobCount = useLiveQuery(() => db.jobs.count(), []) ?? 0;

  const [showSafetyGuide, setShowSafetyGuide] = useState(false);
  const [showRulesEditor, setShowRulesEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Editable rules state synced when opening editor
  const [thoMonths, setThoMonths] = useState(String(settings.coreMonths.loi_tho));
  const [cnMonths, setCnMonths] = useState(String(settings.coreMonths.cum_chuc_nang));
  const [roMonths, setRoMonths] = useState(String(settings.coreMonths.loi_ro));
  const [followUpDays, setFollowUpDays] = useState(String(settings.reminderFollowUpDays));
  const [stopDays, setStopDays] = useState(String(settings.reminderStopDays));
  const [commMode, setCommMode] = useState<'fixed' | 'percent'>(settings.commissionMode);
  const [commFixed, setCommFixed] = useState(String(settings.commissionFixedDefault));
  const [commPercent, setCommPercent] = useState(String(settings.commissionPercentDefault));

  function openRules() {
    setThoMonths(String(settings.coreMonths.loi_tho));
    setCnMonths(String(settings.coreMonths.cum_chuc_nang));
    setRoMonths(String(settings.coreMonths.loi_ro));
    setFollowUpDays(String(settings.reminderFollowUpDays));
    setStopDays(String(settings.reminderStopDays));
    setCommMode(settings.commissionMode);
    setCommFixed(String(settings.commissionFixedDefault));
    setCommPercent(String(settings.commissionPercentDefault));
    setShowRulesEditor((v) => !v);
  }

  async function saveRules() {
    await db.settings.put({
      ...settings,
      id: 'main',
      coreMonths: {
        loi_tho: Math.max(1, Number(thoMonths) || 9),
        cum_chuc_nang: Math.max(1, Number(cnMonths) || 18),
        loi_ro: Math.max(1, Number(roMonths) || 24),
      },
      reminderFollowUpDays: Math.max(1, Number(followUpDays) || 3),
      reminderStopDays: Math.max(2, Number(stopDays) || 7),
      commissionMode: commMode,
      commissionFixedDefault: Math.max(0, Number(commFixed) || 45000),
      commissionPercentDefault: Math.max(0, Math.min(100, Number(commPercent) || 15)),
    });
    setShowRulesEditor(false);
    onNotify('Đã lưu cài đặt mới.');
  }

  async function handleRequestPersist() {
    setBusy(true);
    const next = await requestPersistentStorage();
    onStorageStatusChange(next);
    setBusy(false);
    onNotify(
      next.persisted
        ? 'Trình duyệt đã bật bảo vệ dữ liệu vĩnh viễn.'
        : 'Trình duyệt chưa cấp quyền tự động — hãy cài app ra Màn hình chính rồi thử lại, và sao lưu hàng tuần.'
    );
  }

  async function handleBackupNow() {
    setBusy(true);
    try {
      await downloadFullBackup();
      onNotify('Đã tải file sao lưu đầy đủ về máy!');
    } catch {
      onNotify('Không thể tạo file sao lưu. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const confirmed = window.confirm(
      'Khôi phục từ file sao lưu sẽ THAY THẾ toàn bộ dữ liệu hiện đang có trên máy. Bạn có chắc muốn tiếp tục?'
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      const text = await file.text();
      const result = await restoreFromBackupJSON(text);
      onNotify(`Khôi phục thành công (${result.apartmentsCount} căn hộ, ${result.jobsCount} việc).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File sao lưu không hợp lệ.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-6">
      {/* Thẻ Bảo vệ dữ liệu & Sao lưu */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
                storageStatus.persisted ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
              }`}
            >
              {storageStatus.persisted ? (
                <ShieldCheck className="h-7 w-7" />
              ) : (
                <ShieldAlert className="h-7 w-7" />
              )}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Bảo vệ dữ liệu trên máy</h2>
              <p className="mt-0.5 text-sm">
                Dữ liệu được bảo vệ:{' '}
                <strong className={storageStatus.persisted ? 'text-emerald-700' : 'text-amber-700'}>
                  {storageStatus.persisted ? 'Có' : 'Không'}
                </strong>
              </p>
            </div>
          </div>
          {!storageStatus.persisted && (
            <button
              type="button"
              disabled={busy}
              onClick={handleRequestPersist}
              className="flex h-10 shrink-0 items-center gap-1 rounded-xl bg-amber-50 px-3 text-xs font-bold text-amber-800 border border-amber-200 active:bg-amber-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Bật ngay
            </button>
          )}
        </div>

        <div className="mt-3 rounded-2xl bg-slate-50 p-3 text-sm text-slate-700 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Sao lưu gần nhất:</span>
            <strong className="text-slate-900">{formatDateTimeVN(settings.lastBackupAt)}</strong>
          </div>
          {typeof storageStatus.usageMB === 'number' && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Dung lượng đang dùng:</span>
              <strong className="text-slate-900">{storageStatus.usageMB} MB</strong>
            </div>
          )}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleBackupNow}
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-bold text-white shadow-xs active:bg-sky-700"
          >
            <Download className="h-4 w-4" />
            Sao lưu ngay
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="flex h-12 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <Upload className="h-4 w-4" />
            Khôi phục
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleRestoreFile}
            className="hidden"
          />
        </div>

        {/* Hướng dẫn thao tác cần tránh để không mất dữ liệu */}
        <button
          type="button"
          onClick={() => setShowSafetyGuide((v) => !v)}
          className="mt-3 flex w-full items-center justify-between rounded-2xl bg-amber-50/80 px-3.5 py-3 text-left text-sm font-semibold text-amber-900 border border-amber-200/80"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            Những thao tác trên điện thoại có thể làm mất dữ liệu (cần tránh)
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 transition-transform ${showSafetyGuide ? 'rotate-180' : ''}`}
          />
        </button>

        {showSafetyGuide && (
          <div className="mt-2 rounded-2xl border border-amber-200 bg-amber-50/40 p-3.5 text-sm leading-relaxed text-slate-700 space-y-2">
            <p>Vì app lưu dữ liệu 100% trong điện thoại (không gửi lên máy chủ), bạn cần tránh:</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong>Xóa dữ liệu duyệt web / Dữ liệu trang web</strong> trong Chrome hoặc Samsung Internet (chọn "Xóa dữ liệu trang web" sẽ xóa sạch sổ sách).
              </li>
              <li>
                <strong>Gỡ cài đặt hoặc Xóa dữ liệu ứng dụng</strong> của trình duyệt (Chrome / Samsung Internet) trong Cài đặt điện thoại Samsung.
              </li>
              <li>
                <strong>Dùng chế độ Ẩn danh (Incognito)</strong> — đóng tab ẩn danh là mất ngay dữ liệu vừa nhập.
              </li>
              <li>
                <strong>Khôi phục cài đặt gốc / Đổi điện thoại mới</strong> mà chưa bấm nút "Sao lưu ngay" để gửi file sao lưu qua Zalo Cloud của mình hoặc Google Drive.
              </li>
            </ul>
            <p className="rounded-xl bg-emerald-50 p-2.5 text-xs font-medium text-emerald-800">
              Mẹo an toàn: Cài app ra Màn hình chính (để điện thoại tự bật bảo vệ dữ liệu) và mỗi tuần bấm "Sao lưu ngay" rồi gửi file đó vào mục "Cloud của tôi" trên Zalo là an toàn tuyệt đối!
            </p>
          </div>
        )}
      </section>

      {/* Danh mục Nhập Excel, Bảng giá & Gói mẫu */}
      <section className="rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden shadow-xs">
        <button
          type="button"
          onClick={onOpenExcelImport}
          className="flex min-h-[64px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Nhập dữ liệu từ file Excel</div>
              <div className="text-xs text-slate-500">
                {jobCount > 0
                  ? `Đang có ${jobCount} việc • Có xem trước & chống nhập trùng`
                  : 'Nhập nhật ký việc, Sổ tay & Tồn kho đầu kỳ (.xlsx)'}
              </div>
            </div>
          </div>
          <ChevronRight className="h-5 w-5 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onOpenCatalog('materials')}
          className="flex min-h-[64px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
              <Wrench className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Bảng giá vật tư</div>
              <div className="text-xs text-slate-500">
                Đang có {materialCount} vật tư (xem, thêm, sửa giá nhập & tham khảo)
              </div>
            </div>
          </div>
          <ChevronRight className="h-5 w-5 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onOpenCatalog('packages')}
          className="flex min-h-[64px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
              <Package className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Gói giá mẫu</div>
              <div className="text-xs text-slate-500">
                Đang có {packageCount} gói (gồm cả 3 gói thay toàn bộ cho Chủ nhà)
              </div>
            </div>
          </div>
          <ChevronRight className="h-5 w-5 text-slate-400" />
        </button>
      </section>

      {/* Cài đặt quy tắc nhắc lõi & hoa hồng */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <button
          type="button"
          onClick={openRules}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-50 text-violet-700">
              <SlidersHorizontal className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Cài đặt hạn lõi, nhắc khách & hoa hồng</div>
              <div className="text-xs text-slate-500">
                Thô {settings.coreMonths.loi_tho}th • CN {settings.coreMonths.cum_chuc_nang}th • RO {settings.coreMonths.loi_ro}th • Hoa hồng{' '}
                {settings.commissionMode === 'fixed'
                  ? formatMoney(settings.commissionFixedDefault)
                  : `${settings.commissionPercentDefault}%`}
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showRulesEditor ? 'rotate-180' : ''}`}
          />
        </button>

        {showRulesEditor && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Chu kỳ thay lõi (tháng)
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Lõi thô 1-2-3</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={thoMonths}
                    onChange={(e) => setThoMonths(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Chức năng 5-10</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={cnMonths}
                    onChange={(e) => setCnMonths(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Lõi RO</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={roMonths}
                    onChange={(e) => setRoMonths(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Quy trình nhắc 2 lần (số ngày)
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Hiện "Nhắc lần 2" sau</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={followUpDays}
                    onChange={(e) => setFollowUpDays(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Tự dừng nhắc sau</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={stopDays}
                    onChange={(e) => setStopDays(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Hoa hồng người giới thiệu mặc định
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCommMode('fixed')}
                  className={`h-11 rounded-xl border text-sm font-bold ${
                    commMode === 'fixed'
                      ? 'border-sky-600 bg-sky-50 text-sky-700'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Cố định (đ/việc)
                </button>
                <button
                  type="button"
                  onClick={() => setCommMode('percent')}
                  className={`h-11 rounded-xl border text-sm font-bold ${
                    commMode === 'percent'
                      ? 'border-sky-600 bg-sky-50 text-sky-700'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Theo % giá thu
                </button>
              </div>
              <div className="mt-2">
                {commMode === 'fixed' ? (
                  <input
                    type="number"
                    inputMode="numeric"
                    value={commFixed}
                    onChange={(e) => setCommFixed(e.target.value)}
                    placeholder="45000"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
                  />
                ) : (
                  <input
                    type="number"
                    inputMode="numeric"
                    value={commPercent}
                    onChange={(e) => setCommPercent(e.target.value)}
                    placeholder="15"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
                  />
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={saveRules}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white active:bg-sky-700"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu cài đặt
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
