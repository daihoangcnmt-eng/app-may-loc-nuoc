import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FlaskConical,
  MessageCircle,
  Package,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  Wrench,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  ZaloOpenMethodNoPhone,
  ZaloOpenMethodWithPhone,
  ZaloUnitFormat,
} from '../types/models';
import type { StorageProtectionStatus } from '../utils/storage';
import { requestPersistentStorage } from '../utils/storage';
import { downloadFullBackup, restoreFromBackupJSON } from '../utils/backup';
import { formatDateTimeVN, formatMoney } from '../utils/format';
import { canNativeShare, shareMessageNative } from '../utils/messaging';
import {
  buildZaloAutoKeyword,
  buildZaloUrl,
  launchZaloUrl,
  normalizePhoneVN,
  ZALO_SEARCH_PRESETS,
  type ZaloTestMethod,
} from '../utils/zalo';

interface SettingsViewProps {
  storageStatus: StorageProtectionStatus;
  urgentReviewCount: number;
  onStorageStatusChange: (status: StorageProtectionStatus) => void;
  onOpenReview: () => void;
  onOpenCatalog: (section: 'materials' | 'packages') => void;
  onOpenExcelImport: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  storageStatus,
  urgentReviewCount,
  onStorageStatusChange,
  onOpenReview,
  onOpenCatalog,
  onOpenExcelImport,
  onNotify,
}: SettingsViewProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const materialCount = useLiveQuery(() => db.materials.count(), []) ?? 0;
  const packageCount = useLiveQuery(() => db.packages.count(), []) ?? 0;
  const jobCount = useLiveQuery(() => db.jobs.count(), []) ?? 0;

  // Lấy 1 khách thật có mã căn từ IndexedDB để xem trước Mẫu tên gợi nhớ Zalo
  const previewSample = useLiveQuery(async () => {
    const apts = await db.apartments.toArray();
    const withCode = apts.find((a) => a.unitCode || a.normalizedUnitCode);
    if (!withCode) return null;
    const cid =
      withCode.currentTenantContactId ||
      withCode.ownerContactId ||
      withCode.occupancyHistory?.[0]?.contactId;
    const ct = cid ? await db.contacts.get(cid) : undefined;
    return {
      name: ct?.name || 'Trúc',
      apartment: withCode,
    };
  }, []);

  const [showSafetyGuide, setShowSafetyGuide] = useState(false);
  const [showRulesEditor, setShowRulesEditor] = useState(false);
  const [showZaloSettings, setShowZaloSettings] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showZaloTester, setShowZaloTester] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const zaloTemplate = settings.zaloSearchTemplate || '{ten} {ma_can}';
  const zaloUnitFormat: ZaloUnitFormat = settings.zaloUnitFormat || 'normalized';
  const withPhoneMethod: ZaloOpenMethodWithPhone = settings.zaloOpenMethodWithPhone || 'C';
  const rawNoPhone = settings.zaloOpenMethodNoPhone as string | undefined;
  const noPhoneMethod: ZaloOpenMethodNoPhone = rawNoPhone === 'D' ? 'D' : 'E';

  async function updateZaloSetting(
    patch: Partial<{
      zaloSearchTemplate: string;
      zaloUnitFormat: ZaloUnitFormat;
      zaloOpenMethodWithPhone: ZaloOpenMethodWithPhone;
      zaloOpenMethodNoPhone: ZaloOpenMethodNoPhone;
    }>
  ) {
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      ...patch,
    });
  }

  const previewKeyword = buildZaloAutoKeyword({
    name: previewSample?.name || 'Trúc',
    apartment: previewSample?.apartment ?? {
      unitCode: 'a2 23 08',
      normalizedUnitCode: 'A2.23.08',
      detailAddress: 'a2 23 08',
    },
    template: zaloTemplate,
    unitFormat: zaloUnitFormat,
  });

  const normalizedTestPhone = normalizePhoneVN(testPhone);

  function handleRunZaloTest(method: ZaloTestMethod) {
    if ((method === 'C' || method === 'D') && !normalizedTestPhone) {
      onNotify('Hãy nhập SĐT thử trước khi bấm cách này!');
      return;
    }
    const url = launchZaloUrl(method, normalizedTestPhone);
    onNotify(`Đang thử cách ${method}: ${url.slice(0, 48)}...`);
  }

  async function handleTestShareAPI() {
    if (!canNativeShare()) {
      onNotify('Trình duyệt hiện tại không hỗ trợ Web Share API (navigator.share).');
      return;
    }
    const ok = await shareMessageNative(
      'Tin nhắn thử từ app Quản Lý Máy Lọc Nước — kiểm tra chia sẻ qua Zalo trên Samsung S20 FE.'
    );
    if (ok) onNotify('Đã mở hộp thoại Chia sẻ thành công!');
  }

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

      {/* Danh mục Cần kiểm tra, Nhập Excel, Bảng giá & Gói mẫu */}
      <section className="rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden shadow-xs">
        <button
          type="button"
          onClick={onOpenReview}
          className="flex min-h-[68px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                urgentReviewCount > 0
                  ? 'bg-amber-100 text-amber-700'
                  : 'bg-emerald-100 text-emerald-700'
              }`}
            >
              <ClipboardCheck className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-900">Cần kiểm tra</span>
                {urgentReviewCount > 0 ? (
                  <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-extrabold text-white">
                    {urgentReviewCount}
                  </span>
                ) : (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                    Sạch lỗi ✓
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 truncate">
                {urgentReviewCount > 0
                  ? `${urgentReviewCount} mục cần sửa ngay (trùng căn, ngày sai, thiếu thông tin...)`
                  : 'Không có lỗi cần sửa ngay • Xem tổng Bổ sung dần'}
              </div>
            </div>
          </div>
          <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
        </button>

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

      {/* Cài đặt Mẫu tên gợi nhớ Zalo & Cách mở Zalo */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <button
          type="button"
          onClick={() => setShowZaloSettings((v) => !v)}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
              <MessageCircle className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Mẫu tên gợi nhớ & Cách mở Zalo</div>
              <div className="text-xs text-slate-500">
                Mẫu: "{zaloTemplate}" • Mở Zalo: {withPhoneMethod}/{noPhoneMethod}
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showZaloSettings ? 'rotate-180' : ''}`}
          />
        </button>

        {showZaloSettings && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            {/* Mẫu tên gợi nhớ */}
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Mẫu tên gợi nhớ Zalo (khi khách chưa có SĐT)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ZALO_SEARCH_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => updateZaloSetting({ zaloSearchTemplate: p.value })}
                    className={`rounded-xl px-3 py-2 text-xs font-bold ${
                      zaloTemplate === p.value
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={zaloTemplate}
                onChange={(e) => updateZaloSetting({ zaloSearchTemplate: e.target.value })}
                placeholder="{ten} {ma_can}"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
              />
            </div>

            {/* Cách viết mã căn trong mẫu */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Cách viết mã căn trong mẫu
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => updateZaloSetting({ zaloUnitFormat: 'normalized' })}
                  className={`h-11 rounded-xl border text-xs font-bold ${
                    zaloUnitFormat === 'normalized'
                      ? 'border-sky-600 bg-sky-50 text-sky-800'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Chuẩn hóa (A2.23.08)
                </button>
                <button
                  type="button"
                  onClick={() => updateZaloSetting({ zaloUnitFormat: 'raw' })}
                  className={`h-11 rounded-xl border text-xs font-bold ${
                    zaloUnitFormat === 'raw'
                      ? 'border-sky-600 bg-sky-50 text-sky-800'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Giữ nguyên dữ liệu
                </button>
              </div>
            </div>

            {/* Ô xem trước với 1 khách thật */}
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 text-xs">
              <div className="text-slate-500">
                Xem trước {previewSample ? '(từ 1 khách thật trong app)' : '(mẫu ví dụ)'}:
              </div>
              <div className="mt-1 text-base font-extrabold text-sky-900">"{previewKeyword}"</div>
            </div>

            {/* Chọn cách mở Zalo lưu trong Cài đặt */}
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Cách mở Zalo trên Android (iPhone tự dùng cách D)
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Khi CÓ SĐT</label>
                  <select
                    value={withPhoneMethod}
                    onChange={(e) =>
                      updateZaloSetting({
                        zaloOpenMethodWithPhone: e.target.value as ZaloOpenMethodWithPhone,
                      })
                    }
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  >
                    <option value="C">Cách C (Intent app → tự sang D sau 1,5s)</option>
                    <option value="D">Cách D (https://zalo.me)</option>
                    <option value="E">Cách E (zalo://)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Khi CHƯA có SĐT (nút phụ)</label>
                  <select
                    value={noPhoneMethod}
                    onChange={(e) =>
                      updateZaloSetting({
                        zaloOpenMethodNoPhone: e.target.value as ZaloOpenMethodNoPhone,
                      })
                    }
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  >
                    <option value="E">Cách E (zalo:// — mặc định)</option>
                    <option value="D">Cách D (https://zalo.me)</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Mục NÂNG CAO (thu gọn Trang Thử mở Zalo ở cuối Cài đặt) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-600">
              <FlaskConical className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Nâng cao</div>
              <div className="text-xs text-slate-500">
                Thử mở Zalo (A–F) • Ghi chú tương thích thiết bị
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
        </button>

        {showAdvanced && (
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs font-semibold text-amber-950">
              S20 FE: C ✓, D ✓, E ✓ (bấm thêm 1 lần), A ✗, B ✗
            </div>

            <button
              type="button"
              onClick={() => setShowZaloTester((v) => !v)}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-left text-sm font-bold text-slate-800"
            >
              <span>Thử mở Zalo (6 cách A–F)</span>
              <ChevronDown
                className={`h-4 w-4 text-slate-500 transition-transform ${showZaloTester ? 'rotate-180' : ''}`}
              />
            </button>

            {showZaloTester && (
              <div className="space-y-3 pt-1">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Nhập SĐT thử (tự bỏ dấu/khoảng trắng, đổi +84 → 0)
                  </label>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="Ví dụ: +84 983.700.089 hoặc 0983700089"
                    className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-base font-bold"
                  />
                  {testPhone.trim() && (
                    <div className="mt-1 text-xs text-slate-500">
                      SĐT sau chuẩn hóa:{' '}
                      <strong className="text-sky-700">{normalizedTestPhone || 'Chưa hợp lệ'}</strong>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => handleRunZaloTest('A')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      A. Mở app Zalo (không SĐT — MAIN/LAUNCHER) — S20 FE ✗
                    </div>
                    <div className="mt-0.5 break-all text-[11px] text-slate-500">
                      {buildZaloUrl('A')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunZaloTest('B')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      B. Mở app Zalo (không SĐT — intent:// package) — S20 FE ✗
                    </div>
                    <div className="mt-0.5 break-all text-[11px] text-slate-500">
                      {buildZaloUrl('B')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunZaloTest('C')}
                    className="w-full rounded-2xl border border-sky-200 bg-sky-50/70 p-3 text-left active:bg-sky-100"
                  >
                    <div className="text-sm font-extrabold text-sky-900">
                      C. Chat theo SĐT (Android Intent + fallback web) — S20 FE ✓
                    </div>
                    <div className="mt-0.5 break-all text-[11px] text-sky-800/80">
                      {buildZaloUrl('C', normalizedTestPhone || '0900000000')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunZaloTest('D')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      D. Chat theo SĐT (https://zalo.me) — S20 FE ✓
                    </div>
                    <div className="mt-0.5 break-all text-[11px] text-slate-500">
                      {buildZaloUrl('D', normalizedTestPhone || '0900000000')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunZaloTest('E')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      E. Scheme zalo:// — S20 FE ✓ (bấm thêm 1 lần "Mở")
                    </div>
                    <div className="mt-0.5 break-all text-[11px] text-slate-500">
                      {buildZaloUrl('E', normalizedTestPhone)}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={handleTestShareAPI}
                    className="flex w-full items-center justify-between rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-left active:bg-emerald-100"
                  >
                    <div>
                      <div className="text-sm font-extrabold text-emerald-900">
                        F. Chia sẻ tin nhắn qua Web Share API (navigator.share)
                      </div>
                      <div className="mt-0.5 text-[11px] text-emerald-800">
                        Mở bảng Chia sẻ Android → chạm Zalo → chọn khách trong danh sách
                      </div>
                    </div>
                    <Share2 className="h-5 w-5 shrink-0 text-emerald-700" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
