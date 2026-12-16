import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  BellRing,
  Clock,
  Cloud,
  CloudOff,
  Droplets,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import {
  db,
  ensureInitialized,
  getDbNeedsReloadAfterVersionChange,
  subscribeDbVersionChange,
} from './db/database';
import { DEFAULT_SETTINGS } from './data/defaultCatalog';
import { applyPwaUpdate, usePwaUpdateState } from './utils/pwaUpdate';
import { useSyncEngineState } from './utils/syncStore';
import type { ContactRole, Inquiry, Job } from './types/models';
import { BottomNav, type TabKey } from './components/BottomNav';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { InquiryQuickSeed } from './components/InquiryQuickFormModal';
import type { SettingsFocusSection } from './components/SettingsView';
import { TodayView, type QuickJobPrefill } from './components/TodayView';
import type { InventorySubTab } from './components/InventoryView';
import type { MachineCatalogSubTab } from './components/MachineCatalogView';
import type { AiHubTab } from './components/AiQuickHubModal';
import { computeReviewSummary } from './utils/reviewEngine';
import { computeInventorySnapshot } from './utils/inventoryEngine';
import { computeReceivablesSummary } from './utils/paymentEngine';
import { todayISO } from './utils/format';
import {
  requestPersistentStorage,
  type StorageProtectionStatus,
} from './utils/storage';

const CALENDAR_ADDED_EVENT = 'mln:calendar-added';

// Chặng 7A: Tách tải lười các màn nặng / màn phụ để lần mở đầu hiện Hôm nay nhanh (<= 600 KB JS)
const CatalogManager = lazy(() =>
  import('./components/CatalogManager').then((m) => ({ default: m.CatalogManager }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const ExcelImportView = lazy(() =>
  import('./components/ExcelImportView').then((m) => ({ default: m.ExcelImportView }))
);
const ScheduleView = lazy(() =>
  import('./components/ScheduleView').then((m) => ({ default: m.ScheduleView }))
);
const QuickJobForm = lazy(() =>
  import('./components/QuickJobForm').then((m) => ({ default: m.QuickJobForm }))
);
const ApartmentsView = lazy(() =>
  import('./components/ApartmentsView').then((m) => ({ default: m.ApartmentsView }))
);
const ApartmentDetailView = lazy(() =>
  import('./components/ApartmentDetailView').then((m) => ({ default: m.ApartmentDetailView }))
);
const ReviewCenterView = lazy(() =>
  import('./components/ReviewCenterView').then((m) => ({ default: m.ReviewCenterView }))
);
const ReferrersView = lazy(() =>
  import('./components/ReferrersView').then((m) => ({ default: m.ReferrersView }))
);
const TemplatesManagerView = lazy(() =>
  import('./components/TemplatesManagerView').then((m) => ({ default: m.TemplatesManagerView }))
);
const NotebookView = lazy(() =>
  import('./components/NotebookView').then((m) => ({ default: m.NotebookView }))
);
const InventoryView = lazy(() =>
  import('./components/InventoryView').then((m) => ({ default: m.InventoryView }))
);
const MachineCatalogView = lazy(() =>
  import('./components/MachineCatalogView').then((m) => ({ default: m.MachineCatalogView }))
);
const AiSettingsView = lazy(() =>
  import('./components/AiSettingsView').then((m) => ({ default: m.AiSettingsView }))
);
const AiQuickHubModal = lazy(() =>
  import('./components/AiQuickHubModal').then((m) => ({ default: m.AiQuickHubModal }))
);
const ReceivablesView = lazy(() =>
  import('./components/ReceivablesView').then((m) => ({ default: m.ReceivablesView }))
);
const BackfillQueueView = lazy(() =>
  import('./components/BackfillQueueView').then((m) => ({ default: m.BackfillQueueView }))
);
const SocialGroupsView = lazy(() =>
  import('./components/SocialGroupsView').then((m) => ({ default: m.SocialGroupsView }))
);
const InquiriesView = lazy(() =>
  import('./components/InquiriesView').then((m) => ({ default: m.InquiriesView }))
);
const InquiryQuickFormModal = lazy(() =>
  import('./components/InquiryQuickFormModal').then((m) => ({ default: m.InquiryQuickFormModal }))
);
const DailyPackingModal = lazy(() =>
  import('./components/DailyPackingModal').then((m) => ({ default: m.DailyPackingModal }))
);
const ServiceReceiptModal = lazy(() =>
  import('./components/ServiceReceiptModal').then((m) => ({ default: m.ServiceReceiptModal }))
);
const TroubleshooterModal = lazy(() =>
  import('./components/TroubleshooterModal').then((m) => ({ default: m.TroubleshooterModal }))
);
const CareCenterModal = lazy(() =>
  import('./components/CareCenterModal').then((m) => ({ default: m.CareCenterModal }))
);
const KnowledgeQaModal = lazy(() =>
  import('./components/KnowledgeQaModal').then((m) => ({ default: m.KnowledgeQaModal }))
);
const StatsView = lazy(() =>
  import('./components/StatsView').then((m) => ({ default: m.StatsView }))
);
const InitialMergeModal = lazy(() =>
  import('./components/InitialMergeModal').then((m) => ({ default: m.InitialMergeModal }))
);

function ScreenLoadingFallback() {
  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xs">
      <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-sky-600 border-t-transparent" />
      <p className="mt-3 text-sm font-semibold text-slate-600">Đang tải màn hình...</p>
    </div>
  );
}

type MoreSubView =
  | null
  | 'materials'
  | 'packages'
  | 'excel_import'
  | 'review'
  | 'receivables'
  | 'backfill'
  | 'social_groups'
  | 'inquiries'
  | 'inventory'
  | 'machine_catalog'
  | 'ai_settings'
  | 'referrers'
  | 'templates'
  | 'notebook'
  | 'app_settings'
  | 'sync_backup';

interface ReturnDestination {
  tab: TabKey;
  moreSubView?: MoreSubView;
  apartmentId?: string | null;
  scheduleView?: boolean;
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('today');
  const [showScheduleView, setShowScheduleView] = useState(false);
  const [moreSubView, setMoreSubView] = useState<MoreSubView>(null);
  const [settingsFocus, setSettingsFocus] = useState<{
    section: SettingsFocusSection;
    nonce: number;
  } | null>(null);
  const [inventoryInitialTab, setInventoryInitialTab] = useState<InventorySubTab>('stock');
  const [machineCatalogSeed, setMachineCatalogSeed] = useState<{
    tab: MachineCatalogSubTab;
    apartmentId?: string;
    nonce: number;
  }>({ tab: 'catalog', nonce: 0 });
  const [aiHubTab, setAiHubTab] = useState<AiHubTab | null>(null);
  const [showPackingModal, setShowPackingModal] = useState(false);
  const [showCareCenter, setShowCareCenter] = useState(false);
  const [quickInquiryModal, setQuickInquiryModal] = useState<{
    seed?: InquiryQuickSeed;
    initial?: Inquiry;
  } | null>(null);
  const [showKnowledgeQa, setShowKnowledgeQa] = useState(false);
  const [troubleshooterSeed, setTroubleshooterSeed] = useState<{
    apartmentId?: string;
    machineId?: string;
    description?: string;
  } | null>(null);
  const [selectedApartmentId, setSelectedApartmentId] = useState<string | null>(null);
  const [apartmentsFilterSeed, setApartmentsFilterSeed] = useState<{
    role: 'all' | ContactRole;
    nonce: number;
  }>({ role: 'all', nonce: 0 });

  const [jobPrefill, setJobPrefill] = useState<QuickJobPrefill | undefined>(undefined);
  const [jobFormKey, setJobFormKey] = useState(0);
  const [jobFormKeepAlive, setJobFormKeepAlive] = useState(false);
  const [hasUnsavedJobDraft, setHasUnsavedJobDraft] = useState(false);
  const [showUpdateConfirmModal, setShowUpdateConfirmModal] = useState(false);
  const [dbNeedsReload, setDbNeedsReload] = useState(() =>
    getDbNeedsReloadAfterVersionChange()
  );
  const [returnToNewJobFromSettings, setReturnToNewJobFromSettings] = useState(false);
  const [returnAfterJob, setReturnAfterJob] = useState<ReturnDestination | null>(null);

  const [storageStatus, setStorageStatus] = useState<StorageProtectionStatus>({
    supported: true,
    persisted: false,
  });
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<string | null>(null);
  const [recentDoneBarJob, setRecentDoneBarJob] = useState<Job | null>(null);
  const [quickReceiptJob, setQuickReceiptJob] = useState<Job | null>(null);
  const recentDoneBarTimerRef = useRef<number | null>(null);
  const [showCalendarHint, setShowCalendarHint] = useState(false);
  const [needsUpgradeBackupBanner, setNeedsUpgradeBackupBanner] = useState(false);
  const [upgradeBackupBusy, setUpgradeBackupBusy] = useState(false);
  const pwaUpdate = usePwaUpdateState();
  const syncState = useSyncEngineState();

  // Tính tổng số mục "Cần sửa ngay" cho huy hiệu trên tab Thêm (chỉ đếm Cần sửa ngay, không đếm Bổ sung dần)
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const mergeCandidates =
    useLiveQuery(() => db.mergeCandidates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.filter((x) => !x.deleted).toArray(), []) ?? [];
  const inventory =
    useLiveQuery(() => db.inventory.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const appSettings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const urgentReviewCount = useMemo(() => {
    const base = computeReviewSummary({
      apartments,
      machines,
      contacts,
      jobs,
      mergeCandidates,
    }).urgentTotalCount;
    const negStock = computeInventorySnapshot({
      materials,
      stockMovements,
      inventory,
      settings: appSettings,
      todayISO: todayISO(),
    }).negativeItems.length;
    const missingDealerPrice = machineProducts.filter(
      (p) => p.status === 'dang_ban' && (p.dealerPrice <= 0 || p.missingDealerPrice)
    ).length;
    return base + negStock + missingDealerPrice;
  }, [apartments, machines, contacts, jobs, mergeCandidates, materials, stockMovements, inventory, machineProducts, appSettings]);

  const unpaidJobsCount = useMemo(
    () => computeReceivablesSummary({ jobs, apartments, contacts }).totalJobs,
    [jobs, apartments, contacts]
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      await ensureInitialized();
      // Chuyển ID tự tăng/cũ sang UUID + sao lưu an toàn (Chặng 7B.2 – A4)
      const { ensureUuidMigrationOnDevice, markUpgradeBackupCompleted } = await import(
        './utils/uuidMigrationRunner'
      );
      const migRes = await ensureUuidMigrationOnDevice({ autoDownloadBackup: true });
      const status = await requestPersistentStorage();
      const { initSyncEngine } = await import('./utils/syncEngine');
      const syncInit = await initSyncEngine();
      if (mounted) {
        setNeedsUpgradeBackupBanner(migRes.needsManualBackup);
        setStorageStatus(status);
        setReady(true);
        if (syncInit.redirectError) {
          notify(syncInit.redirectError.friendlyMessage);
        } else if (
          syncInit.redirectSignedIn &&
          (syncInit.redirectPostAction === 'drive_backup' ||
            syncInit.redirectPostAction === 'drive_backup_photos')
        ) {
          const includePhotos = syncInit.redirectPostAction === 'drive_backup_photos';
          const { performBackupNow } = await import('./utils/driveBackup');
          const bRes = await performBackupNow({ includePhotos });
          if (bRes.ok && bRes.mode !== 'redirected') {
            await markUpgradeBackupCompleted(bRes.uploadedAt);
            setNeedsUpgradeBackupBanner(false);
          }
          notify(bRes.message);
        } else if (syncInit.redirectSignedIn) {
          notify('Đã đăng nhập Google và đang đồng bộ dữ liệu!');
        }
      }
    })();

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onCalendarAdded = async () => {
      const current = await db.settings.get('main');
      if (!current?.calendarHintDismissed) {
        setShowCalendarHint(true);
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(CALENDAR_ADDED_EVENT, onCalendarAdded);
    const unsubVersionChange = subscribeDbVersionChange(() => {
      setDbNeedsReload(true);
    });
    return () => {
      mounted = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(CALENDAR_ADDED_EVENT, onCalendarAdded);
      unsubVersionChange();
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
    setShowScheduleView(false);
    if (tab === 'apartments') {
      setSelectedApartmentId(null);
    }
    if (tab === 'new_job') {
      setReturnToNewJobFromSettings(false);
      if (!jobFormKeepAlive) {
        setJobPrefill(undefined);
        setReturnAfterJob(null);
        setJobFormKey((k) => k + 1);
        setJobFormKeepAlive(true);
      }
    }
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openMoreSubView(sub: MoreSubView) {
    setReturnToNewJobFromSettings(false);
    setActiveTab('more');
    setMoreSubView(sub);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openSettingsSection(section: SettingsFocusSection) {
    if (activeTab === 'new_job') {
      setJobFormKeepAlive(true);
      setReturnToNewJobFromSettings(true);
    }
    setShowScheduleView(false);
    setMoreSubView('app_settings');
    setActiveTab('more');
    setSettingsFocus((prev) => ({ section, nonce: (prev?.nonce ?? 0) + 1 }));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openInventorySubView(tab: InventorySubTab = 'stock') {
    setInventoryInitialTab(tab);
    setActiveTab('more');
    setMoreSubView('inventory');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openMachineCatalogSubView(tab: MachineCatalogSubTab = 'catalog', apartmentId?: string) {
    setMachineCatalogSeed((s) => ({ tab, apartmentId, nonce: s.nonce + 1 }));
    setActiveTab('more');
    setMoreSubView('machine_catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openApartmentDetail(aptId: string) {
    setMoreSubView(null);
    setSelectedApartmentId(aptId);
    setActiveTab('apartments');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openQuickJob(prefill?: QuickJobPrefill, returnTo?: ReturnDestination) {
    setJobPrefill(prefill);
    setReturnAfterJob(returnTo ?? null);
    setJobFormKey((k) => k + 1);
    setJobFormKeepAlive(true);
    setReturnToNewJobFromSettings(false);
    setMoreSubView(null);
    setActiveTab('new_job');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function requestPwaUpdate() {
    if (hasUnsavedJobDraft || Boolean(quickInquiryModal)) {
      setShowUpdateConfirmModal(true);
      return;
    }
    void applyPwaUpdate();
  }

  function finishJobForm(info?: { savedDoneJob?: Job }) {
    setJobPrefill(undefined);
    setJobFormKeepAlive(false);
    setHasUnsavedJobDraft(false);
    setReturnToNewJobFromSettings(false);
    if (returnAfterJob) {
      setActiveTab(returnAfterJob.tab);
      setMoreSubView(returnAfterJob.moreSubView ?? null);
      setShowScheduleView(Boolean(returnAfterJob.scheduleView));
      if (returnAfterJob.apartmentId !== undefined) {
        setSelectedApartmentId(returnAfterJob.apartmentId);
      }
      setReturnAfterJob(null);
    } else {
      setActiveTab('today');
    }
    if (info?.savedDoneJob) {
      setRecentDoneBarJob(info.savedDoneJob);
      if (recentDoneBarTimerRef.current !== null) {
        window.clearTimeout(recentDoneBarTimerRef.current);
      }
      recentDoneBarTimerRef.current = window.setTimeout(() => {
        setRecentDoneBarJob(null);
        recentDoneBarTimerRef.current = null;
      }, 8000);
    }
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
    today: showScheduleView ? 'Lịch hẹn' : 'Hôm nay',
    apartments: selectedApartmentId ? 'Chi tiết căn hộ' : 'Khách & Căn hộ',
    new_job: jobPrefill?.jobId ? 'Cập nhật công việc' : 'Tạo việc nhanh',
    stats: 'Thống kê',
    more: 'Thêm',
  };

  const headerTitle =
    activeTab === 'more' && moreSubView === 'backfill'
      ? 'Nhập bù việc cũ'
      : activeTab === 'more' && moreSubView === 'social_groups'
        ? 'Nhóm đăng bài'
        : activeTab === 'more' && moreSubView === 'inquiries'
          ? 'Khách hỏi giá'
          : activeTab === 'more' && moreSubView === 'receivables'
            ? 'Chưa thu tiền'
            : activeTab === 'more' && moreSubView === 'review'
              ? 'Dữ liệu cần kiểm tra'
              : activeTab === 'more' && moreSubView === 'inventory'
                ? 'Kho vật tư'
                : activeTab === 'more' && moreSubView === 'machine_catalog'
                  ? 'Máy bán và tư vấn'
                  : activeTab === 'more' && moreSubView === 'ai_settings'
                    ? 'Trợ lý AI'
                    : activeTab === 'more' && moreSubView === 'referrers'
                      ? 'Người giới thiệu & Hoa hồng'
                      : activeTab === 'more' && moreSubView === 'templates'
                        ? 'Tin nhắn mẫu'
                        : activeTab === 'more' && moreSubView === 'notebook'
                          ? 'Sổ tay'
                          : activeTab === 'more' && moreSubView === 'app_settings'
                            ? 'Cài đặt'
                            : activeTab === 'more' && moreSubView === 'sync_backup'
                              ? 'Đồng bộ và sao lưu'
                              : activeTab === 'more' && moreSubView === 'excel_import'
                                ? 'Nhập file Excel'
                                : activeTab === 'more' &&
                                    (moreSubView === 'materials' || moreSubView === 'packages')
                                  ? 'Bảng giá & Gói mẫu'
                                  : pageTitle[activeTab];

  // 1 biểu tượng trạng thái duy nhất trên thanh tiêu đề (gộp Đồng bộ + Bảo vệ dữ liệu → bấm mở Đồng bộ và sao lưu)
  const headerStatus = (() => {
    if (!isOnline) {
      return {
        tone: 'bg-slate-900/35 text-white',
        icon: 'offline' as const,
        label: 'Offline',
        title: 'Đang Offline — bấm xem Đồng bộ và sao lưu',
      };
    }
    if (syncState.enabled) {
      if (syncState.status === 'syncing') {
        return {
          tone: 'bg-white/25 text-white',
          icon: 'syncing' as const,
          label: 'Đồng bộ',
          title: 'Đang đồng bộ Google Drive...',
        };
      }
      if (
        syncState.status === 'needs_reauth' ||
        syncState.status === 'needs_app_update' ||
        syncState.status === 'error'
      ) {
        return {
          tone: 'bg-rose-500 text-white',
          icon: 'error' as const,
          label: 'Lỗi đồng bộ',
          title: 'Lỗi đồng bộ — bấm để kiểm tra Đồng bộ và sao lưu',
        };
      }
      if (
        syncState.status === 'offline_pending' ||
        syncState.status === 'awaiting_merge_confirm'
      ) {
        return {
          tone: 'bg-amber-400 text-amber-950',
          icon: 'warn' as const,
          label: 'Chờ đồng bộ',
          title: 'Đang chờ đồng bộ — bấm để xem Đồng bộ và sao lưu',
        };
      }
      return {
        tone: storageStatus.persisted
          ? 'bg-emerald-500/30 text-white'
          : 'bg-amber-400 text-amber-950',
        icon: storageStatus.persisted ? ('cloud_ok' as const) : ('warn_shield' as const),
        label: storageStatus.persisted ? 'An toàn' : 'Chưa bảo vệ',
        title: 'Đã đồng bộ & trạng thái bảo vệ dữ liệu — bấm mở Đồng bộ và sao lưu',
      };
    }
    return {
      tone: storageStatus.persisted
        ? 'bg-emerald-500/25 text-white'
        : 'bg-amber-400 text-amber-950',
      icon: storageStatus.persisted ? ('shield_ok' as const) : ('warn_shield' as const),
      label: storageStatus.persisted ? 'An toàn' : 'Chưa bảo vệ',
      title: 'Trạng thái bảo vệ dữ liệu — bấm mở Đồng bộ và sao lưu',
    };
  })();

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      {/* Header gọn 1 dòng (Chặng 7C-1) */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-sky-600 text-white shadow-xs safe-top">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <Droplets className="h-4.5 w-4.5 text-white" />
            </span>
            <h1 className="truncate whitespace-nowrap text-base font-extrabold leading-tight">
              {headerTitle}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => openMoreSubView('sync_backup')}
            title={headerStatus.title}
            aria-label={headerStatus.title}
            className={`flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-extrabold ${headerStatus.tone}`}
          >
            {headerStatus.icon === 'offline' ? (
              <WifiOff className="h-4 w-4 shrink-0" />
            ) : headerStatus.icon === 'syncing' ? (
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            ) : headerStatus.icon === 'error' ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : headerStatus.icon === 'warn' ? (
              <CloudOff className="h-4 w-4 shrink-0" />
            ) : headerStatus.icon === 'cloud_ok' ? (
              <Cloud className="h-4 w-4 shrink-0" />
            ) : headerStatus.icon === 'shield_ok' ? (
              <ShieldCheck className="h-4 w-4 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0" />
            )}
            <span>{headerStatus.label}</span>
          </button>
        </div>
      </header>

      {/* Cảnh báo chặn đồng bộ khi máy này có schema thấp hơn Drive (Chặng 6B.1 mục 5) */}
      {syncState.status === 'needs_app_update' && (
        <div className="border-b border-rose-300 bg-rose-600 text-white shadow-sm">
          <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-2">
            <div className="flex items-center gap-2 text-xs font-extrabold">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>Máy này cần cập nhật trước khi đồng bộ</span>
            </div>
            <button
              type="button"
              onClick={requestPwaUpdate}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-white px-3 text-xs font-extrabold text-rose-700 shadow-xs active:bg-rose-50"
            >
              Cập nhật ngay
            </button>
          </div>
        </div>
      )}

      {/* Cảnh báo lệch giờ điện thoại so với giờ máy chủ Google (> 2 phút) */}
      {syncState.clockSkew.hasSkew && (
        <div className="border-b border-rose-300 bg-rose-600 text-white">
          <div className="mx-auto flex max-w-md items-center gap-2 px-4 py-2 text-xs font-extrabold">
            <Clock className="h-4 w-4 shrink-0" />
            <span>Giờ điện thoại không chính xác – bật Ngày giờ tự động</span>
          </div>
        </div>
      )}

      {/* Thanh thông báo cập nhật PWA mới (chỉ cập nhật vỏ app, giữ nguyên 100% IndexedDB) */}
      {pwaUpdate.needRefresh && (
        <div className="sticky top-[62px] z-30 border-b border-emerald-300 bg-emerald-600 text-white shadow-sm">
          <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-2">
            <div className="flex items-center gap-2 text-xs font-extrabold">
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
              <span>Có bản cập nhật mới</span>
            </div>
            <button
              type="button"
              onClick={requestPwaUpdate}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-white px-3 text-xs font-extrabold text-emerald-800 shadow-xs active:bg-emerald-50"
            >
              Cập nhật ngay
            </button>
          </div>
        </div>
      )}

      {/* Thanh cảnh báo khi tab khác nâng cấp IndexedDB (Chặng 7B.2 – A7) */}
      {dbNeedsReload && (
        <div className="border-b border-rose-300 bg-rose-700 text-white shadow-sm">
          <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-1.5">
            <div className="flex min-w-0 items-center gap-2 text-xs font-extrabold">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="truncate">Cơ sở dữ liệu đã cập nhật ở tab khác — Cần tải lại app</span>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-white px-3 text-xs font-extrabold text-rose-700 shadow-xs active:bg-rose-50"
            >
              Tải lại ngay
            </button>
          </div>
        </div>
      )}

      {/* Thanh nhắc sao lưu 1 dòng không chặn dùng app (Chặng 7B.2 – A4) */}
      {needsUpgradeBackupBanner && (
        <div className="border-b border-amber-300 bg-amber-50 text-amber-950">
          <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-bold">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <span className="truncate">Chưa có bản sao lưu</span>
            </div>
            <button
              type="button"
              disabled={upgradeBackupBusy}
              onClick={async () => {
                setUpgradeBackupBusy(true);
                try {
                  const { performBackupNow } = await import('./utils/driveBackup');
                  const { markUpgradeBackupCompleted } = await import(
                    './utils/uuidMigrationRunner'
                  );
                  const res = await performBackupNow({ includePhotos: false });
                  if (res.ok && res.mode !== 'redirected') {
                    await markUpgradeBackupCompleted(res.uploadedAt);
                    setNeedsUpgradeBackupBanner(false);
                  }
                  if (res.message) notify(res.message);
                } catch (err) {
                  notify(
                    `Lỗi sao lưu: ${err instanceof Error ? err.message : String(err)}`
                  );
                } finally {
                  setUpgradeBackupBusy(false);
                }
              }}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white shadow-xs active:bg-amber-700 disabled:opacity-60"
            >
              {upgradeBackupBusy ? 'Đang lưu...' : 'Sao lưu ngay'}
            </button>
          </div>
        </div>
      )}

      {/* Nội dung chính */}
      <main className="mx-auto max-w-md px-4 pt-4">
        <ErrorBoundary
          resetKey={`${activeTab}:${moreSubView || ''}:${selectedApartmentId || ''}:${showScheduleView ? 1 : 0}`}
          onGoHome={() => {
            setShowScheduleView(false);
            setMoreSubView(null);
            setSelectedApartmentId(null);
            setActiveTab('today');
          }}
        >
        <Suspense fallback={<ScreenLoadingFallback />}>
        {activeTab === 'more' && moreSubView === 'backfill' ? (
          <BackfillQueueView
            onBack={() => setMoreSubView(null)}
            onOpenInventory={() => openInventorySubView('stock')}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'social_groups' ? (
          <SocialGroupsView
            onBack={() => setMoreSubView(null)}
            onGoToTodayProposal={() => handleTabChange('today')}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'receivables' ? (
          <ReceivablesView
            onBack={() => setMoreSubView(null)}
            onOpenQuickJob={(prefill) =>
              openQuickJob(prefill, { tab: 'more', moreSubView: 'receivables' })
            }
            onOpenBankSettings={() => openSettingsSection('bank')}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'review' ? (
          <ReviewCenterView
            onBack={() => setMoreSubView(null)}
            onOpenQuickJob={(prefill) =>
              openQuickJob(prefill, { tab: 'more', moreSubView: 'review' })
            }
            onOpenApartment={openApartmentDetail}
            onOpenApartmentsUnknownRole={() => {
              setMoreSubView(null);
              setSelectedApartmentId(null);
              setApartmentsFilterSeed((s) => ({ role: 'chua_ro', nonce: s.nonce + 1 }));
              setActiveTab('apartments');
            }}
            onOpenInventory={() => openInventorySubView('stock')}
            onOpenMachineCatalog={() => openMachineCatalogSubView('catalog')}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'inventory' ? (
          <InventoryView
            key={inventoryInitialTab}
            initialTab={inventoryInitialTab}
            onBack={() => setMoreSubView(null)}
            onOpenQuickJob={(prefill) =>
              openQuickJob(prefill, { tab: 'more', moreSubView: 'inventory' })
            }
            onOpenCatalog={(sec) => setMoreSubView(sec)}
            onOpenAiBillScanner={() => setAiHubTab('bill')}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'ai_settings' ? (
          <AiSettingsView
            onBack={() => setMoreSubView(null)}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'inquiries' ? (
          <InquiriesView
            onBack={() => setMoreSubView(null)}
            onOpenQuickJob={(prefill) =>
              openQuickJob(prefill, { tab: 'more', moreSubView: 'inquiries' })
            }
            onOpenApartment={(aptId) => openApartmentDetail(aptId)}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'machine_catalog' ? (
          <MachineCatalogView
            key={machineCatalogSeed.nonce}
            initialTab={machineCatalogSeed.tab}
            preselectedApartmentId={machineCatalogSeed.apartmentId}
            onBack={() => {
              if (machineCatalogSeed.apartmentId) {
                openApartmentDetail(machineCatalogSeed.apartmentId);
              } else {
                setMoreSubView(null);
              }
            }}
            onSellMachine={({ product, apartmentId }) =>
              openQuickJob(
                {
                  apartmentId,
                  serviceTypes: ['lap_dat'],
                  soldMachineProductId: product.id,
                  status: 'hen',
                },
                apartmentId
                  ? { tab: 'apartments', apartmentId }
                  : { tab: 'more', moreSubView: 'machine_catalog' }
              )
            }
            onQuickAddInquiry={(seed) => setQuickInquiryModal({ seed })}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'referrers' ? (
          <ReferrersView
            onBack={() => setMoreSubView(null)}
            onOpenQuickJob={(prefill) =>
              openQuickJob(prefill, { tab: 'more', moreSubView: 'referrers' })
            }
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'templates' ? (
          <TemplatesManagerView
            onBack={() => setMoreSubView(null)}
            onNotify={notify}
          />
        ) : activeTab === 'more' && moreSubView === 'notebook' ? (
          <NotebookView
            onBack={() => setMoreSubView(null)}
            onOpenKnowledgeQa={() => setShowKnowledgeQa(true)}
            onNotify={notify}
          />
        ) : activeTab === 'more' && (moreSubView === 'materials' || moreSubView === 'packages') ? (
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
          <div className="space-y-3">
            {returnToNewJobFromSettings && (
              <button
                type="button"
                onClick={() => {
                  setReturnToNewJobFromSettings(false);
                  setActiveTab('new_job');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-sm active:bg-sky-700"
              >
                ← Quay lại Form việc đang nhập
              </button>
            )}
            <SettingsView
              mode={
                moreSubView === 'app_settings'
                  ? 'app_settings'
                  : moreSubView === 'sync_backup'
                    ? 'sync_backup'
                    : 'hub'
              }
              onBack={() => setMoreSubView(null)}
              storageStatus={storageStatus}
              urgentReviewCount={urgentReviewCount}
              unpaidJobsCount={unpaidJobsCount}
              focusSection={settingsFocus}
              onStorageStatusChange={setStorageStatus}
              onOpenReview={() => setMoreSubView('review')}
              onOpenReceivables={() => setMoreSubView('receivables')}
              onOpenBackfill={() => setMoreSubView('backfill')}
              onOpenSocialGroups={() => setMoreSubView('social_groups')}
              onOpenInquiries={() => setMoreSubView('inquiries')}
              onOpenInventory={() => openInventorySubView('stock')}
              onOpenMachineCatalog={() => openMachineCatalogSubView('catalog')}
              onOpenAiSettings={() => setMoreSubView('ai_settings')}
              onOpenAppSettings={() => setMoreSubView('app_settings')}
              onOpenSyncBackup={() => setMoreSubView('sync_backup')}
              onOpenReferrers={() => setMoreSubView('referrers')}
              onOpenTemplates={() => setMoreSubView('templates')}
              onOpenNotebook={() => setMoreSubView('notebook')}
              onOpenCatalog={(sec) => setMoreSubView(sec)}
              onOpenExcelImport={() => setMoreSubView('excel_import')}
              onNotify={notify}
            />
          </div>
        ) : activeTab === 'today' ? (
          showScheduleView ? (
            <ScheduleView
              onBack={() => setShowScheduleView(false)}
              onOpenQuickJob={(prefill) =>
                openQuickJob(prefill, { tab: 'today', scheduleView: true })
              }
              onNotify={notify}
            />
          ) : (
            <TodayView
              onOpenQuickJob={(prefill) => openQuickJob(prefill, { tab: 'today' })}
              onOpenApartment={(aptId) => openApartmentDetail(aptId)}
              onOpenSchedule={() => {
                setShowScheduleView(true);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onOpenExcelImport={() => openMoreSubView('excel_import')}
              onOpenInventory={(tab) => openInventorySubView(tab ?? 'stock')}
              onOpenAiHub={(tab) => setAiHubTab(tab ?? 'voice')}
              onOpenPackingList={() => setShowPackingModal(true)}
              onOpenTroubleshooter={(seed) => setTroubleshooterSeed(seed ?? {})}
              onOpenCareList={() => setShowCareCenter(true)}
              onOpenInquiries={() => openMoreSubView('inquiries')}
              onQuickAddInquiry={(seed) => setQuickInquiryModal({ seed })}
              onOpenKnowledgeQa={() => setShowKnowledgeQa(true)}
              onOpenReceivables={() => openMoreSubView('receivables')}
              onOpenReferrers={() => openMoreSubView('referrers')}
              onOpenSocialGroups={() => openMoreSubView('social_groups')}
              onOpenStats={() => handleTabChange('stats')}
              onNotify={notify}
            />
          )
        ) : activeTab === 'apartments' ? (
          selectedApartmentId ? (
            <ApartmentDetailView
              apartmentId={selectedApartmentId}
              onBack={() => setSelectedApartmentId(null)}
              onOpenQuickJob={(prefill) =>
                openQuickJob(prefill, {
                  tab: 'apartments',
                  apartmentId: selectedApartmentId,
                })
              }
              onOpenSellMachine={(aptId) => openMachineCatalogSubView('catalog', aptId)}
              onNotify={notify}
            />
          ) : (
            <ApartmentsView
              key={apartmentsFilterSeed.nonce}
              initialRoleFilter={apartmentsFilterSeed.role}
              onSelectApartment={openApartmentDetail}
              onQuickAddInquiry={() => setQuickInquiryModal({})}
              onNotify={notify}
            />
          )
        ) : activeTab === 'new_job' ? null : (
          <StatsView
            onOpenQuickJob={(prefill) => openQuickJob(prefill, { tab: 'stats' })}
            onOpenApartment={openApartmentDetail}
            onNotify={notify}
          />
        )}
        {(activeTab === 'new_job' || jobFormKeepAlive) && (
          <div className={activeTab === 'new_job' ? '' : 'hidden'}>
            <QuickJobForm
              key={jobFormKey}
              prefill={jobPrefill}
              onDone={finishJobForm}
              onCancel={returnAfterJob ? finishJobForm : undefined}
              onOpenSettingsSection={openSettingsSection}
              onOpenAiHub={(tab) => setAiHubTab(tab)}
              onDirtyChange={setHasUnsavedJobDraft}
              onNotify={notify}
            />
          </div>
        )}
        </Suspense>
        </ErrorBoundary>
      </main>

      {/* Hộp xác nhận trước khi cập nhật nếu đang có việc nhập dở (Chặng 7B.2 – A7) */}
      {showUpdateConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-extrabold text-slate-900">
                  Đang có việc nhập dở
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Cập nhật sẽ tải lại trang và xóa phần chưa lưu. Bạn muốn xử lý thế nào?
                </p>
              </div>
            </div>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowUpdateConfirmModal(false);
                  if (hasUnsavedJobDraft) {
                    setMoreSubView(null);
                    setShowScheduleView(false);
                    setActiveTab('new_job');
                  }
                }}
                className="min-h-11 w-full rounded-2xl bg-sky-600 px-4 text-sm font-extrabold text-white active:bg-sky-700"
              >
                Lưu trước rồi cập nhật
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateConfirmModal(false);
                  void applyPwaUpdate();
                }}
                className="min-h-11 w-full rounded-2xl border border-rose-200 bg-rose-50 px-4 text-sm font-extrabold text-rose-700 active:bg-rose-100"
              >
                Cập nhật và bỏ nháp
              </button>
              <button
                type="button"
                onClick={() => setShowUpdateConfirmModal(false)}
                className="min-h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Hủy
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Trợ lý AI Nói / Chụp / Dán (Chặng 6A) */}
      {aiHubTab && (
        <Suspense fallback={null}>
          <AiQuickHubModal
            initialTab={aiHubTab}
            onClose={() => setAiHubTab(null)}
            onOpenQuickJob={(prefill) => openQuickJob(prefill, { tab: 'today' })}
            onOpenQuickInquiry={(seed) => setQuickInquiryModal({ seed })}
            onOpenAiSettings={() => openMoreSubView('ai_settings')}
            onOpenMachineConsult={() => openMachineCatalogSubView('consult')}
            onOpenTroubleshooter={(seed) => setTroubleshooterSeed(seed ?? {})}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Modal Đồ cần mang hôm nay (Chặng 6B — 100% offline) */}
      {showPackingModal && (
        <Suspense fallback={null}>
          <DailyPackingModal
            onClose={() => setShowPackingModal(false)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Modal Chẩn đoán sự cố AI & Sổ tay sự cố (Chặng 6B) */}
      {troubleshooterSeed && (
        <Suspense fallback={null}>
          <TroubleshooterModal
            initialApartmentId={troubleshooterSeed.apartmentId}
            initialMachineId={troubleshooterSeed.machineId}
            initialDescription={troubleshooterSeed.description}
            onCreateRepairJob={(prefill) => openQuickJob(prefill, { tab: 'today' })}
            onClose={() => setTroubleshooterSeed(null)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Modal Nhắc chăm sóc lại (Chặng 6C) */}
      {showCareCenter && (
        <Suspense fallback={null}>
          <CareCenterModal
            onClose={() => setShowCareCenter(false)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Modal nhập nhanh Khách hỏi giá ≤ 15 giây (Chặng 6E-1) */}
      {quickInquiryModal && (
        <Suspense fallback={null}>
          <InquiryQuickFormModal
            initial={quickInquiryModal.initial}
            seed={quickInquiryModal.seed}
            onClose={() => setQuickInquiryModal(null)}
            onSaved={(saved) => {
              setQuickInquiryModal(null);
              notify(`Đã lưu "${saved.customerName}" vào Sổ khách hỏi giá!`);
            }}
            onOpenExistingInquiry={(existing) => setQuickInquiryModal({ initial: existing })}
            onOpenApartment={(aptId) => {
              setQuickInquiryModal(null);
              openApartmentDetail(aptId);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Modal Hỏi đáp Sổ tay & Kỹ thuật AI (Chặng 6C) */}
      {showKnowledgeQa && (
        <Suspense fallback={null}>
          <KnowledgeQaModal
            onOpenApartment={(aptId) => openApartmentDetail(aptId)}
            onOpenNotebook={() => openMoreSubView('notebook')}
            onOpenMaterials={() => openMoreSubView('materials')}
            onOpenMachineCatalog={() => openMachineCatalogSubView('catalog')}
            onClose={() => setShowKnowledgeQa(false)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Màn hình Xác nhận gộp lần đầu khi cả máy và Google Drive đều có dữ liệu */}
      {syncState.pendingInitialMerge && (
        <Suspense fallback={null}>
          <InitialMergeModal
            pending={syncState.pendingInitialMerge}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Hướng dẫn 1 lần SAU KHI bấm "Thêm vào lịch" lần đầu */}
      {showCalendarHint && !appSettings.calendarHintDismissed && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                <BellRing className="h-6 w-6" />
              </span>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Mẹo tự nhắc trước 6 tiếng trên Google Calendar
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
                  Để tự nhắc trước 6 tiếng: trên máy tính vào{' '}
                  <strong>calendar.google.com &gt; ⚙ Cài đặt &gt; chọn lịch của bạn &gt; Thông báo sự kiện &gt; Thêm 6 giờ</strong>.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowCalendarHint(false)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600"
              >
                Để sau
              </button>
              <button
                type="button"
                onClick={async () => {
                  await db.settings.put({
                    ...DEFAULT_SETTINGS,
                    ...appSettings,
                    id: 'main',
                    calendarHintDismissed: true,
                  });
                  setShowCalendarHint(false);
                  notify('Đã lưu! App sẽ không nhắc lại hướng dẫn này.');
                }}
                className="h-11 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
              >
                Đã cài, không nhắc lại
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Thanh nhỏ ngay sau khi bấm Đã xong: "Đã lưu – Mở căn / Gửi phiếu" (Chặng 6D.1) */}
      {recentDoneBarJob && (
        <div className="fixed bottom-20 left-1/2 z-50 flex w-[94%] max-w-md -translate-x-1/2 items-center justify-between gap-2 rounded-2xl border border-emerald-400 bg-emerald-950 px-3.5 py-2.5 text-white shadow-2xl">
          <span className="truncate text-xs font-extrabold text-emerald-100">
            ✓ Đã lưu xong
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const aptId = recentDoneBarJob.apartmentId;
                setRecentDoneBarJob(null);
                openApartmentDetail(aptId);
              }}
              className="rounded-xl bg-white/15 px-3 py-1.5 text-xs font-extrabold text-white active:bg-white/25"
            >
              Mở căn
            </button>
            <button
              type="button"
              onClick={() => {
                const j = recentDoneBarJob;
                setRecentDoneBarJob(null);
                setQuickReceiptJob(j);
              }}
              className="rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-extrabold text-white active:bg-emerald-600"
            >
              Gửi phiếu
            </button>
            <button
              type="button"
              onClick={() => setRecentDoneBarJob(null)}
              className="rounded-lg px-1.5 py-1 text-xs font-bold text-emerald-200"
              aria-label="Đóng"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {quickReceiptJob && (
        <Suspense fallback={null}>
          <ServiceReceiptModal
            job={quickReceiptJob}
            onClose={() => setQuickReceiptJob(null)}
            onNotify={notify}
          />
        </Suspense>
      )}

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
        reviewBadge={unpaidJobsCount}
      />
    </div>
  );
}
