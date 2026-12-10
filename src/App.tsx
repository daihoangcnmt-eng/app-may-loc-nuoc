import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  Droplets,
  FileSpreadsheet,
  ShieldCheck,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import { db, ensureInitialized } from './db/database';
import { BottomNav, type TabKey } from './components/BottomNav';
import { CatalogManager } from './components/CatalogManager';
import { SettingsView } from './components/SettingsView';
import {
  requestPersistentStorage,
  type StorageProtectionStatus,
} from './utils/storage';

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('today');
  const [catalogSection, setCatalogSection] = useState<'materials' | 'packages' | null>(null);
  const [storageStatus, setStorageStatus] = useState<StorageProtectionStatus>({
    supported: true,
    persisted: false,
  });
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<string | null>(null);

  const counts = useLiveQuery(async () => {
    const [apartments, jobs, materials, packages] = await Promise.all([
      db.apartments.count(),
      db.jobs.count(),
      db.materials.count(),
      db.packages.count(),
    ]);
    return { apartments, jobs, materials, packages };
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
    setCatalogSection(null);
    setActiveTab(tab);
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
              <h1 className="text-lg font-extrabold leading-tight">
                {catalogSection ? 'Bảng giá & Gói mẫu' : pageTitle[activeTab]}
              </h1>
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
        {activeTab === 'more' && catalogSection ? (
          <CatalogManager
            initialSection={catalogSection}
            onBack={() => setCatalogSection(null)}
          />
        ) : activeTab === 'more' ? (
          <SettingsView
            storageStatus={storageStatus}
            onStorageStatusChange={setStorageStatus}
            onOpenCatalog={(sec) => setCatalogSection(sec)}
            onNotify={notify}
          />
        ) : activeTab === 'today' ? (
          <div className="space-y-4">
            {/* Banner trạng thái Chặng 1 */}
            <div className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-5 text-white shadow-md">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-bold">
                <CheckCircle2 className="h-4 w-4" />
                Bản Chặng 1 đã sẵn sàng offline
              </div>
              <h2 className="mt-2.5 text-xl font-extrabold leading-snug">
                Nền tảng dữ liệu & Bảng giá đã sẵn sàng trên điện thoại
              </h2>
              <p className="mt-1.5 text-sm text-sky-100 leading-relaxed">
                Toàn bộ dữ liệu lưu riêng trên máy bạn, không gửi đi đâu. Hãy cài app ra Màn hình chính rồi qua Chặng 2 để nhập file Excel thật!
              </p>
            </div>

            {/* Số liệu nền hiện có */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('more');
                  setCatalogSection('materials');
                }}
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
                onClick={() => {
                  setActiveTab('more');
                  setCatalogSection('packages');
                }}
                className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs active:bg-slate-50"
              >
                <div className="text-xs font-semibold text-slate-500">Gói dịch vụ mẫu</div>
                <div className="mt-1 text-2xl font-extrabold text-emerald-700">
                  {counts?.packages ?? 0}
                </div>
                <div className="mt-1 text-xs font-medium text-emerald-600">Gồm 3 gói Chủ nhà →</div>
              </button>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">Căn hộ / Địa điểm</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-800">
                  {counts?.apartments ?? 0}
                </div>
                <div className="mt-1 text-xs text-slate-400">Chờ nhập ở Chặng 2</div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">Công việc đã lưu</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-800">
                  {counts?.jobs ?? 0}
                </div>
                <div className="mt-1 text-xs text-slate-400">Chờ nhập ở Chặng 2</div>
              </div>
            </div>

            {/* Thẻ giới thiệu Chặng tiếp theo */}
            <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <FileSpreadsheet className="h-5 w-5" />
                </span>
                <div>
                  <div className="font-bold text-slate-900">Sắp có ở Chặng 2: Nhập Excel</div>
                  <div className="text-xs text-slate-500">
                    Đọc file thật, xem trước, chống nhập trùng, đối chiếu khớp 100%
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleTabChange('more')}
                className="flex h-12 w-full items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sm font-bold text-sky-700 active:bg-sky-100"
              >
                Kiểm tra Bảo vệ dữ liệu & Cài đặt ngay
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xs">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
              <Droplets className="h-7 w-7" />
            </div>
            <h2 className="mt-3 text-lg font-bold text-slate-900">{pageTitle[activeTab]}</h2>
            <p className="mt-1.5 text-sm text-slate-500 leading-relaxed">
              {activeTab === 'new_job'
                ? 'Chức năng Tạo/Sửa việc nhanh (gợi ý gói Chủ nhà/Khách thuê, tự tính lợi nhuận & hoa hồng) sẽ mở ở Chặng 3.'
                : activeTab === 'apartments'
                  ? 'Danh sách Căn hộ, Chủ nhà / Khách thuê & Lịch sử thay lõi sẽ hiển thị sau khi nhập Excel ở Chặng 2 và hoàn thiện ở Chặng 4.'
                  : 'Thống kê doanh thu, lợi nhuận, nguồn quảng cáo & hoa hồng người giới thiệu sẽ hoàn thiện ở Chặng 4.'}
            </p>
            <button
              type="button"
              onClick={() => handleTabChange('more')}
              className="mt-4 inline-flex h-11 items-center justify-center rounded-xl bg-sky-600 px-5 text-sm font-bold text-white active:bg-sky-700"
            >
              Mở Bảng giá & Cài đặt
            </button>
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
      <BottomNav activeTab={activeTab} onChange={handleTabChange} />
    </div>
  );
}
