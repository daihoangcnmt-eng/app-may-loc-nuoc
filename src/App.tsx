import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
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
import { TodayView, type QuickJobPrefill } from './components/TodayView';
import { QuickJobForm } from './components/QuickJobForm';
import {
  requestPersistentStorage,
  type StorageProtectionStatus,
} from './utils/storage';

type MoreSubView = null | 'materials' | 'packages' | 'excel_import';

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('today');
  const [moreSubView, setMoreSubView] = useState<MoreSubView>(null);
  const [jobPrefill, setJobPrefill] = useState<QuickJobPrefill | undefined>(undefined);
  const [jobFormKey, setJobFormKey] = useState(0);

  const [storageStatus, setStorageStatus] = useState<StorageProtectionStatus>({
    supported: true,
    persisted: false,
  });
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<string | null>(null);

  const unresolvedMerges = useLiveQuery(async () => {
    const all = await db.mergeCandidates.toArray();
    return all.filter((m) => !m.resolved).length;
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
    if (tab === 'new_job') {
      setJobPrefill(undefined);
      setJobFormKey((k) => k + 1);
    }
    setActiveTab(tab);
  }

  function openMoreSubView(sub: MoreSubView) {
    setActiveTab('more');
    setMoreSubView(sub);
  }

  function openQuickJob(prefill?: QuickJobPrefill) {
    setJobPrefill(prefill);
    setJobFormKey((k) => k + 1);
    setMoreSubView(null);
    setActiveTab('new_job');
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
    new_job: jobPrefill?.jobId ? 'Cập nhật công việc' : 'Tạo việc nhanh',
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
          <TodayView
            onOpenQuickJob={openQuickJob}
            onOpenExcelImport={() => openMoreSubView('excel_import')}
            onNotify={notify}
          />
        ) : activeTab === 'new_job' ? (
          <QuickJobForm
            key={jobFormKey}
            prefill={jobPrefill}
            onDone={() => {
              setJobPrefill(undefined);
              setActiveTab('today');
            }}
            onNotify={notify}
          />
        ) : (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xs space-y-3">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
              <Droplets className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-bold text-slate-900">{pageTitle[activeTab]}</h2>
            <p className="text-sm text-slate-500 leading-relaxed">
              {activeTab === 'apartments'
                ? 'Chặng 4: Quản lý Khách & Căn hộ (Chủ nhà / Khách thuê, đổi người thuê, lịch sử), Người giới thiệu & Hoa hồng, Sổ tay và mục Cần kiểm tra.'
                : 'Chặng 4–6: Thống kê tháng theo vai trò & nguồn (Chặng 4), Báo cáo Kho Nhập–Xuất–Tồn (Chặng 5), Danh mục máy bán (Chặng 5b) và Trợ lý AI Gemini (Chặng 6).'}
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => openMoreSubView('excel_import')}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white active:bg-emerald-700"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Mở Nhập dữ liệu Excel
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('today')}
                className="flex h-11 w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-5 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Quay về màn hình Hôm nay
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
        reviewBadge={unresolvedMerges ?? 0}
      />
    </div>
  );
}
