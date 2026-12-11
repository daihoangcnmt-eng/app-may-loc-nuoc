import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  Droplets,
  FileSpreadsheet,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { db, ensureInitialized } from './db/database';
import { BottomNav, type TabKey } from './components/BottomNav';
import { CatalogManager } from './components/CatalogManager';
import { SettingsView } from './components/SettingsView';
import { ExcelImportView } from './components/ExcelImportView';
import {
  requestPersistentStorage,
  type StorageProtectionStatus,
} from './utils/storage';

type MoreSubView = null | 'materials' | 'packages' | 'excel_import';

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('today');
  const [moreSubView, setMoreSubView] = useState<MoreSubView>(null);
  const [storageStatus, setStorageStatus] = useState<StorageProtectionStatus>({
    supported: true,
    persisted: false,
  });
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<string | null>(null);

  const counts = useLiveQuery(async () => {
    const [apartments, machines, contacts, jobs, materials, packages, stockMovements, mergeCandidates] =
      await Promise.all([
        db.apartments.count(),
        db.machines.count(),
        db.contacts.count(),
        db.jobs.count(),
        db.materials.count(),
        db.packages.count(),
        db.stockMovements.count(),
        db.mergeCandidates.where('resolved').equals(0).count().catch(() => 0),
      ]);
    const unresolvedMerges =
      mergeCandidates || (await db.mergeCandidates.toArray()).filter((m) => !m.resolved).length;
    return {
      apartments,
      machines,
      contacts,
      jobs,
      materials,
      packages,
      stockMovements,
      unresolvedMerges,
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await ensureInitialized();
      const status = await requestPersistentStorage();
      if (mounted) {
        setStorageStatus(status);
        setReady(true);
      }
    })();

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      mounted = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  function notify(msg: string) {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }

  function handleTabChange(tab: TabKey) {
    setMoreSubView(null);
    setActiveTab(tab);
  }

  function openMoreSubView(sub: MoreSubView) {
    setActiveTab('more');
    setMoreSubView(sub);
  }

  if (!ready) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-sky-600 text-white shadow-lg">
          <Droplets className="h-9 w-9" />
        </div>
        <p className="mt-4 text-base font-semibold text-slate-700">Đang khởi động app...</p>
      </div>
    );
  }

  const pageTitle: Record<TabKey, string> = {
    today: 'Hôm nay',
    apartments: 'Khách & Căn hộ',
    new_job: 'Tạo việc nhanh',
    stats: 'Thống kê',
    more: 'Quản lý & Cài đặt',
  };

  const headerTitle =
    activeTab === 'more' && moreSubView === 'excel_import'
      ? 'Nhập file Excel'
      : activeTab === 'more' && (moreSubView === 'materials' || moreSubView === 'packages')
        ? 'Bảng giá & Gói mẫu'
        : pageTitle[activeTab];

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      {/* Header gọn gàng cho màn hình dọc */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-sky-600 text-white shadow-xs safe-top">
        <div className="mx-auto flex max-w-md items-center justify-between px-4 pb-3 pt-1">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15">
              <Droplets className="h-5 w-5 text-white" />
            </span>
            <div>
              <h1 className="text-lg font-extrabold leading-tight">{headerTitle}</h1>
              <p className="text-[11px] text-sky-100">Quản lý dịch vụ máy lọc nước</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {!isOnline && (
              <span className="flex items-center gap-1 rounded-full bg-slate-900/30 px-2.5 py-1 text-[11px] font-bold">
                <WifiOff className="h-3.5 w-3.5" />
                Offline
              </span>
            )}
            <button
              type="button"
              onClick={() => handleTabChange('more')}
              title="Trạng thái bảo vệ dữ liệu"
              className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                storageStatus.persisted
                  ? 'bg-emerald-500/25 text-white'
                  : 'bg-amber-400/90 text-amber-950'
              }`}
            >
              {storageStatus.persisted ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" />
              )}
              {storageStatus.persisted ? 'Đã bảo vệ' : 'Chưa bảo vệ'}
            </button>
          </div>
        </div>
      </header>

      {/* Nội dung chính */}
      <main className="mx-auto max-w-md px-4 pt-4">
        {activeTab === 'more' && (moreSubView === 'materials' || moreSubView === 'packages') ? (
          <CatalogManager
            initialSection={moreSubView}
            onBack={() => setMoreSubView(null)}
          />
        ) : activeTab === 'more' && moreSubView === 'excel_import' ? (
          <ExcelImportView
            onBack={() => setMoreSubView(null)}
            onNotify={notify}
          />
        ) : activeTab === 'more' ? (
          <SettingsView
            storageStatus={storageStatus}
            onStorageStatusChange={setStorageStatus}
            onOpenCatalog={(sec) => setMoreSubView(sec)}
            onOpenExcelImport={() => setMoreSubView('excel_import')}
            onNotify={notify}
          />
        ) : activeTab === 'today' ? (
          <div className="space-y-4">
            {/* Banner trạng thái Chặng 2 */}
            <div className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-5 text-white shadow-md">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-bold">
                <CheckCircle2 className="h-4 w-4" />
                Chặng 2: Đã có Nhập Excel & Tồn đầu kỳ
              </div>
              <h2 className="mt-2.5 text-xl font-extrabold leading-snug">
                {(counts?.jobs ?? 0) > 0
                  ? `Đã nạp ${counts?.jobs} việc & ${counts?.apartments} căn hộ trên máy`
                  : 'Sẵn sàng nhập dữ liệu từ file Excel thật'}
              </h2>
              <p className="mt-1.5 text-sm text-sky-100 leading-relaxed">
                {(counts?.jobs ?? 0) > 0
                  ? 'Dữ liệu khách hàng đang lưu offline trên điện thoại. Chặng 3 sẽ mở màn hình Nhắc thay lõi Hôm nay & Tạo việc nhanh.'
                  : 'Bấm nút bên dưới để chọn file Excel trên điện thoại, xem trước số liệu khớp 100% rồi bấm xác nhận nhập.'}
              </p>
              <button
                type="button"
                onClick={() => openMoreSubView('excel_import')}
                className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white text-sm font-extrabold text-sky-700 shadow-sm active:bg-sky-50"
              >
                <FileSpreadsheet className="h-5 w-5" />
                {(counts?.jobs ?? 0) > 0 ? 'Xem / Nhập lại file Excel' : 'Nhập file Excel ngay'}
              </button>
            </div>

            {/* Số liệu hiện có trong IndexedDB */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">Căn hộ / Địa điểm</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900">
                  {counts?.apartments ?? 0}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {counts?.machines ?? 0} máy • {counts?.contacts ?? 0} khách
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">Công việc đã lưu</div>
                <div className="mt-1 text-2xl font-extrabold text-sky-700">
                  {counts?.jobs ?? 0}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {counts?.stockMovements ?? 0} dòng tồn đầu kỳ
                </div>
              </div>

              <button
                type="button"
                onClick={() => openMoreSubView('materials')}
                className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs active:bg-slate-50"
              >
                <div className="text-xs font-semibold text-slate-500">Bảng giá vật tư</div>
                <div className="mt-1 text-2xl font-extrabold text-sky-700">
                  {counts?.materials ?? 0}
                </div>
                <div className="mt-1 text-xs font-medium text-sky-600">Chạm để xem & sửa →</div>
              </button>

              <button
                type="button"
                onClick={() => openMoreSubView('packages')}
                className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs active:bg-slate-50"
              >
                <div className="text-xs font-semibold text-slate-500">Gói dịch vụ mẫu</div>
                <div className="mt-1 text-2xl font-extrabold text-emerald-700">
                  {counts?.packages ?? 0}
                </div>
                <div className="mt-1 text-xs font-medium text-emerald-600">Gồm 3 gói Chủ nhà →</div>
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xs space-y-3">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
              <Droplets className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-bold text-slate-900">{pageTitle[activeTab]}</h2>
            <p className="text-sm text-slate-500 leading-relaxed">
              {activeTab === 'new_job'
                ? 'Chặng 3: Tạo/sửa việc nhanh (chọn vật tư, gợi ý gói Chủ nhà/Khách thuê, tự tính lợi nhuận & hoa hồng) cùng màn hình Hôm nay, Nhắn 2 chạm và Nhắc hàng loạt.'
                : activeTab === 'apartments'
                  ? 'Chặng 4: Quản lý Khách & Căn hộ (Chủ nhà / Khách thuê, đổi người thuê, lịch sử), Người giới thiệu & Hoa hồng, Sổ tay và mục Cần kiểm tra.'
                  : 'Chặng 4–6: Thống kê tháng theo vai trò & nguồn (Chặng 4), Báo cáo Kho Nhập–Xuất–Tồn (Chặng 5), và Trợ lý AI Gemini phân tích báo cáo & đọc bill (Chặng 6).'}
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => openMoreSubView('excel_import')}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white active:bg-emerald-700"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Mở Nhập dữ liệu Excel (Chặng 2)
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('more')}
                className="flex h-11 w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Mở Bảng giá & Cài đặt
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Thông báo nổi (Toast) */}
      {toast && (
        <div className="fixed bottom-24 left-1/2 z-50 w-[90%] max-w-sm -translate-x-1/2 rounded-2xl bg-slate-900 px-4 py-3 text-center text-sm font-medium text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* Thanh điều hướng 5 nút ở đáy màn hình */}
      <BottomNav
        activeTab={activeTab}
        onChange={handleTabChange}
        reviewBadge={counts?.unresolvedMerges ?? 0}
      />
    </div>
  );
}
