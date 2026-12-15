import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Cloud,
  CloudUpload,
  Coins,
  ExternalLink,
  FileSpreadsheet,
  FlaskConical,
  FolderOpen,
  History,
  Image as ImageIcon,
  Megaphone,
  MessageCircle,
  MessageSquareText,
  Package,
  QrCode,
  RefreshCw,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Store,
  Upload,
  Wallet,
  Wrench,
} from 'lucide-react';
import { db, notifyLocalDataMutated } from '../db/database';
import {
  DEFAULT_SERVICE_DURATIONS,
  DEFAULT_SETTINGS,
  DEFAULT_WORKING_HOURS,
} from '../data/defaultCatalog';
import type {
  CalendarOpenMethod,
  DayOfWeekKey,
  DayWorkingHours,
  ServiceType,
  ZaloOpenMethodNoPhone,
  ZaloOpenMethodWithPhone,
  ZaloUnitFormat,
} from '../types/models';
import type { StorageProtectionStatus } from '../utils/storage';
import { requestPersistentStorage } from '../utils/storage';
import { performBackupNow, type BackupNowResult } from '../utils/driveBackup';
import { buildDriveFolderUrl, DRIVE_BACKUP_FOLDER_NAME } from '../utils/driveBackupLogic';
import { exportFullDataToExcel } from '../utils/excelExportRunner';
import {
  ALL_DAYS_ORDER,
  DAY_OF_WEEK_LABELS,
  formatBytesVN,
  formatDateTimeVN,
  formatMoney,
  SERVICE_LABELS,
  todayISO,
} from '../utils/format';
import { computeInquirySummary } from '../utils/inquiryEngine';
import { computeInventorySnapshot } from '../utils/inventoryEngine';
import {
  computeDefaultCoreQuantity,
  inspectAutoDefaultCoreMaterials,
  resolveDefaultMaterialForCoreGroup,
} from '../utils/defaultCoreMaterials';
import { canNativeShare, shareMessageNative } from '../utils/messaging';
import {
  buildAndroidCalendarIntentUrl,
  buildGoogleCalendarUrl,
  launchAddToCalendar,
  type CalendarEventData,
} from '../utils/calendar';
import {
  buildZaloAutoKeyword,
  buildZaloUrl,
  launchZaloUrl,
  normalizePhoneVN,
  ZALO_SEARCH_PRESETS,
  type ZaloTestMethod,
} from '../utils/zalo';
import { APP_VERSION_LABEL } from '../utils/appVersion';
import {
  applyPwaUpdate,
  checkForPwaUpdate,
  usePwaUpdateState,
} from '../utils/pwaUpdate';
import { getLocalDeviceId } from '../utils/uuid';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  formatGoogleAuthErrorVN,
  getCurrentRedirectUri,
  hasValidAccessToken,
  isStandalonePwaMode,
  loadStoredGoogleSession,
  requestGoogleTokenPopup,
  startGoogleRedirectLogin,
  trySilentTokenRefresh,
} from '../utils/googleAuth';
import { fetchDriveUserInfo, listAppDataFiles } from '../utils/driveClient';
import { GoogleSyncSection } from './GoogleSyncSection';
import { RestoreBackupModal } from './RestoreBackupModal';
import {
  AI_FEATURE_LABELS,
  clearAiLogs,
  getCurrentMonthAiUsage,
  loadAiLogs,
} from '../ai/aiLogs';
import { computeReceivablesSummary } from '../utils/paymentEngine';
import { useSyncEngineState } from '../utils/syncStore';
import { findBankByBin, isBankAccountConfigured, VIETNAM_BANKS } from '../utils/vietqr';

export type SettingsFocusSection = 'default_cores' | 'bank';
export type SettingsViewMode = 'hub' | 'app_settings' | 'sync_backup';

function formatTimeHHMM(iso?: string): string {
  if (!iso) return 'chưa có';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'chưa có';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

interface SettingsViewProps {
  mode?: SettingsViewMode;
  onBack?: () => void;
  storageStatus: StorageProtectionStatus;
  urgentReviewCount: number;
  unpaidJobsCount: number;
  focusSection?: { section: SettingsFocusSection; nonce: number } | null;
  onStorageStatusChange: (status: StorageProtectionStatus) => void;
  onOpenReview: () => void;
  onOpenReceivables: () => void;
  onOpenBackfill: () => void;
  onOpenSocialGroups: () => void;
  onOpenInquiries?: () => void;
  onOpenInventory: () => void;
  onOpenMachineCatalog: () => void;
  onOpenAiSettings: () => void;
  onOpenAppSettings?: () => void;
  onOpenSyncBackup?: () => void;
  onOpenReferrers: () => void;
  onOpenTemplates: () => void;
  onOpenNotebook: () => void;
  onOpenCatalog: (section: 'materials' | 'packages') => void;
  onOpenExcelImport: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  mode = 'hub',
  onBack,
  storageStatus,
  urgentReviewCount,
  unpaidJobsCount,
  focusSection,
  onStorageStatusChange,
  onOpenReview,
  onOpenReceivables,
  onOpenBackfill,
  onOpenSocialGroups,
  onOpenInquiries,
  onOpenInventory,
  onOpenMachineCatalog,
  onOpenAiSettings,
  onOpenAppSettings,
  onOpenSyncBackup,
  onOpenReferrers,
  onOpenTemplates,
  onOpenNotebook,
  onOpenCatalog,
  onOpenExcelImport,
  onNotify,
}: SettingsViewProps) {
  const syncState = useSyncEngineState();
  const [quickSyncBusy, setQuickSyncBusy] = useState(false);
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const materialCount =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).count(), []) ?? 0;
  const packageCount =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).count(), []) ?? 0;
  const jobCount =
    useLiveQuery(() => db.jobs.filter((x) => !x.deleted).count(), []) ?? 0;
  const templateCount =
    useLiveQuery(() => db.templates.filter((x) => !x.deleted).count(), []) ?? 0;
  const notebookCount =
    useLiveQuery(() => db.notebook.filter((x) => !x.deleted).count(), []) ?? 0;
  const machineProductSummaryMini = useLiveQuery(async () => {
    const all = await db.machineProducts.filter((x) => !x.deleted).toArray();
    const active = all.filter((x) => x.status === 'dang_ban').length;
    return { total: all.length, active };
  }, []) ?? { total: 0, active: 0 };
  const referrerSummaryMini = useLiveQuery(async () => {
    const [refs, allJobs] = await Promise.all([
      db.referrers.filter((x) => !x.deleted).count(),
      db.jobs
        .filter(
          (j) =>
            !j.deleted &&
            j.status !== 'huy' &&
            Boolean(j.referrerId) &&
            (j.commissionAmount || 0) > 0 &&
            j.commissionStatus !== 'da_tra'
        )
        .toArray(),
    ]);
    const unpaid = allJobs.reduce((s, j) => s + (j.commissionAmount || 0), 0);
    return { count: refs, unpaid };
  }, []) ?? { count: 0, unpaid: 0 };
  const photoStats = useLiveQuery(async () => {
    const all = await db.jobPhotos.filter((x) => !x.deleted).toArray();
    const totalBytes = all.reduce((s, p) => s + (p.sizeBytes || p.blob?.size || 0), 0);
    return { count: all.length, totalBytes };
  }, []) ?? { count: 0, totalBytes: 0 };

  const inventorySummaryMini = useLiveQuery(async () => {
    const [mats, movs, audits, inv, allJobs, pkgs, cfg] = await Promise.all([
      db.materials.filter((x) => !x.deleted).toArray(),
      db.stockMovements.filter((x) => !x.deleted).toArray(),
      db.stockAudits.filter((x) => !x.deleted).toArray(),
      db.inventory.filter((x) => !x.deleted).toArray(),
      db.jobs.filter((x) => !x.deleted && x.status === 'hen').toArray(),
      db.packages.filter((x) => !x.deleted).toArray(),
      db.settings.get('main'),
    ]);
    const snap = computeInventorySnapshot({
      materials: mats,
      stockMovements: movs,
      stockAudits: audits,
      inventory: inv,
      jobs: allJobs,
      packages: pkgs,
      settings: cfg ?? DEFAULT_SETTINGS,
      todayISO: todayISO(),
    });
    return {
      lowOrOutCount: snap.lowOrOutItems.length,
      negativeCount: snap.negativeItems.length,
      totalStockValue: snap.totalStockValue,
      totalStockQty: snap.totalStockQty,
    };
  }, []) ?? { lowOrOutCount: 0, negativeCount: 0, totalStockValue: 0, totalStockQty: 0 };

  // Lấy 1 khách thật có mã căn từ IndexedDB để xem trước Mẫu tên gợi nhớ Zalo
  const previewSample = useLiveQuery(async () => {
    const apts = await db.apartments.filter((x) => !x.deleted).toArray();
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

  const receivablesSummaryMini = useLiveQuery(async () => {
    const [allJobs, allApts, allCts] = await Promise.all([
      db.jobs.filter((x) => !x.deleted).toArray(),
      db.apartments.filter((x) => !x.deleted).toArray(),
      db.contacts.filter((x) => !x.deleted).toArray(),
    ]);
    return computeReceivablesSummary({ jobs: allJobs, apartments: allApts, contacts: allCts });
  }, []) ?? { items: [], totalUnpaidAmount: 0, totalJobs: 0 };

  const pendingBackfillCount =
    useLiveQuery(
      () => db.backfillDrafts.where('status').equals('pending').count(),
      []
    ) ?? 0;
  const socialGroupsCount =
    useLiveQuery(
      () => db.socialGroups.filter((g) => !g.deleted && g.enabled).count(),
      []
    ) ?? 0;
  const allInquiries =
    useLiveQuery(() => db.inquiries.filter((i) => !i.deleted).toArray(), []) ?? [];
  const inquirySummary = computeInquirySummary({
    inquiries: allInquiries,
    todayISO: todayISO(),
    settings,
  });

  const allMaterials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted && x.active).toArray(), []) ?? [];
  const [showSafetyGuide, setShowSafetyGuide] = useState(false);
  const [showRulesEditor, setShowRulesEditor] = useState(false);
  const [showDefaultCoreEditor, setShowDefaultCoreEditor] = useState(false);
  const [showBankEditor, setShowBankEditor] = useState(false);
  const [showScheduleEditor, setShowScheduleEditor] = useState(false);
  const [showZaloSettings, setShowZaloSettings] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showZaloTester, setShowZaloTester] = useState(false);
  const [showCalendarTester, setShowCalendarTester] = useState(false);
  const [showGoogleTester, setShowGoogleTester] = useState(false);
  const [showAiLogs, setShowAiLogs] = useState(false);
  const [aiLogsRefresh, setAiLogsRefresh] = useState(0);
  const [googleTestOutput, setGoogleTestOutput] = useState<{
    ok: boolean;
    summary: string;
    rawDetail: string;
  } | null>(null);
  const [googleTestBusy, setGoogleTestBusy] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [lastBackupBanner, setLastBackupBanner] = useState<BackupNowResult | null>(null);
  const pwaUpdate = usePwaUpdateState();

  async function handleCheckPwaUpdate() {
    const res = await checkForPwaUpdate();
    if (res === 'update_found') {
      onNotify('Đã tìm thấy bản cập nhật mới — bấm "Cập nhật ngay" để áp dụng!');
    } else if (res === 'offline') {
      onNotify('Đang Offline — kết nối mạng để kiểm tra bản cập nhật mới.');
    } else if (res === 'unsupported') {
      onNotify('Đang mở ở chế độ trình duyệt thường — dữ liệu vẫn an toàn 100%.');
    } else {
      onNotify('Bạn đang dùng phiên bản mới nhất rồi!');
    }
  }

  // State sửa cấu hình Lịch hẹn, Giờ làm việc & Nhắc hẹn
  const [durState, setDurState] = useState<Record<ServiceType, string>>(() => ({
    thay_loi: String(settings.defaultDurations?.thay_loi ?? DEFAULT_SERVICE_DURATIONS.thay_loi),
    sua_chua: String(settings.defaultDurations?.sua_chua ?? DEFAULT_SERVICE_DURATIONS.sua_chua),
    lap_dat: String(settings.defaultDurations?.lap_dat ?? DEFAULT_SERVICE_DURATIONS.lap_dat),
    tu_van: String(settings.defaultDurations?.tu_van ?? DEFAULT_SERVICE_DURATIONS.tu_van),
    bao_hanh: String(settings.defaultDurations?.bao_hanh ?? DEFAULT_SERVICE_DURATIONS.bao_hanh),
  }));
  const [travelDefault, setTravelDefault] = useState(String(settings.travelMinutesDefault ?? 30));
  const [travelSameBldg, setTravelSameBldg] = useState(String(settings.travelMinutesSameBuilding ?? 5));
  const [remindPrimary, setRemindPrimary] = useState(String(settings.calendarRemindHoursPrimary ?? 6));
  const [remindSecondary, setRemindSecondary] = useState(String(settings.calendarRemindHoursSecondary ?? 1));
  const [workHours, setWorkHours] = useState<Record<DayOfWeekKey, DayWorkingHours>>(
    () => settings.workingHours ?? DEFAULT_WORKING_HOURS
  );

  function openScheduleEditor() {
    setDurState({
      thay_loi: String(settings.defaultDurations?.thay_loi ?? DEFAULT_SERVICE_DURATIONS.thay_loi),
      sua_chua: String(settings.defaultDurations?.sua_chua ?? DEFAULT_SERVICE_DURATIONS.sua_chua),
      lap_dat: String(settings.defaultDurations?.lap_dat ?? DEFAULT_SERVICE_DURATIONS.lap_dat),
      tu_van: String(settings.defaultDurations?.tu_van ?? DEFAULT_SERVICE_DURATIONS.tu_van),
      bao_hanh: String(settings.defaultDurations?.bao_hanh ?? DEFAULT_SERVICE_DURATIONS.bao_hanh),
    });
    setTravelDefault(String(settings.travelMinutesDefault ?? 30));
    setTravelSameBldg(String(settings.travelMinutesSameBuilding ?? 5));
    setRemindPrimary(String(settings.calendarRemindHoursPrimary ?? 6));
    setRemindSecondary(String(settings.calendarRemindHoursSecondary ?? 1));
    setWorkHours({
      ...DEFAULT_WORKING_HOURS,
      ...(settings.workingHours ?? {}),
    });
    setShowScheduleEditor((v) => !v);
  }

  async function saveScheduleSettings() {
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      defaultDurations: {
        thay_loi: Math.max(10, Number(durState.thay_loi) || 45),
        sua_chua: Math.max(10, Number(durState.sua_chua) || 60),
        lap_dat: Math.max(10, Number(durState.lap_dat) || 90),
        tu_van: Math.max(10, Number(durState.tu_van) || 30),
        bao_hanh: Math.max(10, Number(durState.bao_hanh) || 45),
      },
      travelMinutesDefault: Math.max(0, Number(travelDefault) || 30),
      travelMinutesSameBuilding: Math.max(0, Number(travelSameBldg) || 5),
      calendarRemindHoursPrimary: Math.max(1, Number(remindPrimary) || 6),
      calendarRemindHoursSecondary: Math.max(0, Number(remindSecondary) || 0),
      calendarOpenMethod: 'K3',
      workingHours: workHours,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    setShowScheduleEditor(false);
    onNotify('Đã lưu cài đặt Lịch hẹn & Nhắc hẹn!');
  }

  function buildSampleCalendarEvent(): CalendarEventData {
    const start = new Date(Date.now() + 2 * 60 * 60 * 1000);
    start.setMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 45 * 60 * 1000);
    const yyyy = start.getFullYear();
    const mm = String(start.getMonth() + 1).padStart(2, '0');
    const dd = String(start.getDate()).padStart(2, '0');
    return {
      title: 'Hẹn Thay lõi lọc – A2.23.08 Chị Trúc (Thử)',
      location: 'A2.23.08, Rivana',
      description: 'Mã căn: A2.23.08 (Rivana)\nSĐT: 0983700089\nGói: Thay 3 lõi thô máy thường\nGiá: 300.000đ\nSự kiện thử từ app Quản Lý Máy Lọc Nước.',
      dateISO: `${yyyy}-${mm}-${dd}`,
      startMinutes: start.getHours() * 60 + start.getMinutes(),
      durationMinutes: 45,
      startDate: start,
      endDate: end,
      remindHoursPrimary: settings.calendarRemindHoursPrimary ?? 6,
      remindHoursSecondary: settings.calendarRemindHoursSecondary ?? 1,
    };
  }

  function handleRunCalendarTest(method: CalendarOpenMethod) {
    const ev = buildSampleCalendarEvent();
    const res = launchAddToCalendar(ev, {
      method,
      isTest: true,
    });
    onNotify(
      res.usedMethod === 'K2'
        ? `Đã tải file .ics (VALARM -PT${ev.remindHoursPrimary}H${ev.remindHoursSecondary > 0 ? ` & -PT${ev.remindHoursSecondary}H` : ''})`
        : `Đang thử cách ${method}...`
    );
  }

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
    const isSharedChange =
      patch.zaloSearchTemplate !== undefined || patch.zaloUnitFormat !== undefined;
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      ...patch,
      ...(isSharedChange
        ? {
            sharedSettingsUpdatedAt: new Date().toISOString(),
            sharedSettingsDeviceId: getLocalDeviceId(),
          }
        : {}),
    });
    if (isSharedChange) {
      notifyLocalDataMutated('settings');
    }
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
  const [longOverdueMonths, setLongOverdueMonths] = useState(
    String(settings.longOverdueMonths ?? 12)
  );
  const [inquiryFollowUp1Days, setInquiryFollowUp1Days] = useState(
    String(settings.inquiryFollowUp1Days ?? 7)
  );
  const [inquiryFollowUp2Days, setInquiryFollowUp2Days] = useState(
    String(settings.inquiryFollowUp2Days ?? 7)
  );
  const [inquiryAutoCloseDays, setInquiryAutoCloseDays] = useState(
    String(settings.inquiryAutoCloseDays ?? 7)
  );
  const [commMode, setCommMode] = useState<'fixed' | 'percent'>(settings.commissionMode);
  const [commFixed, setCommFixed] = useState(String(settings.commissionFixedDefault));
  const [commPercent, setCommPercent] = useState(String(settings.commissionPercentDefault));
  const [defaultMinStock, setDefaultMinStock] = useState(String(settings.defaultMinStock ?? 2));
  const [auditRemindDay, setAuditRemindDay] = useState(String(settings.auditRemindDay ?? 1));
  const [tdsRoAlwaysPass, setTdsRoAlwaysPass] = useState(
    String(settings.tdsRoAlwaysPassThreshold ?? 20)
  );
  const [tdsMaxThreshold, setTdsMaxThreshold] = useState(String(settings.tdsMaxThreshold ?? 50));
  const [tdsJumpThreshold, setTdsJumpThreshold] = useState(String(settings.tdsJumpThreshold ?? 20));
  const [tdsMinRejection, setTdsMinRejection] = useState(
    String(settings.tdsMinRejectionPercent ?? 90)
  );
  const [tdsFunctionalMin, setTdsFunctionalMin] = useState(
    String(settings.tdsFunctionalMinThreshold ?? 10)
  );
  const [tdsFunctionalThreshold, setTdsFunctionalThreshold] = useState(
    String(settings.tdsFunctionalChangeThreshold ?? 40)
  );
  const [defThoMatId, setDefThoMatId] = useState(
    settings.defaultCoreMaterials?.loiThoMaterialId ?? '__auto__'
  );
  const [defThoQty, setDefThoQty] = useState(
    settings.defaultCoreMaterials?.loiThoQty
      ? String(settings.defaultCoreMaterials.loiThoQty)
      : ''
  );
  const [defRoMatId, setDefRoMatId] = useState(
    settings.defaultCoreMaterials?.loiRoMaterialId ?? '__auto__'
  );
  const [defRoQty, setDefRoQty] = useState(
    settings.defaultCoreMaterials?.loiRoQty
      ? String(settings.defaultCoreMaterials.loiRoQty)
      : ''
  );
  const [showPrivateTagsDefault, setShowPrivateTagsDefault] = useState(
    Boolean(settings.showPrivateTagsDefault)
  );
  const [dailyBatchLimit, setDailyBatchLimit] = useState(
    String(settings.dailyBatchMessageLimit ?? 20)
  );
  const [bankBin, setBankBin] = useState(settings.bankAccount?.bankBin ?? '970436');
  const [bankAccountNumber, setBankAccountNumber] = useState(settings.bankAccount?.accountNumber ?? '');
  const [bankAccountName, setBankAccountName] = useState(settings.bankAccount?.accountName ?? '');

  useEffect(() => {
    if (!focusSection) return;
    if (focusSection.section === 'default_cores') {
      const cfg = settings.defaultCoreMaterials;
      setDefThoMatId(cfg?.loiThoMaterialId === undefined ? '__auto__' : cfg.loiThoMaterialId);
      setDefThoQty(cfg?.loiThoQty ? String(cfg.loiThoQty) : '');
      setDefRoMatId(cfg?.loiRoMaterialId === undefined ? '__auto__' : cfg.loiRoMaterialId);
      setDefRoQty(cfg?.loiRoQty ? String(cfg.loiRoQty) : '');
      setShowDefaultCoreEditor(true);
      setTimeout(() => {
        document.getElementById('settings-default-cores')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    } else if (focusSection.section === 'bank') {
      setBankBin(settings.bankAccount?.bankBin ?? VIETNAM_BANKS[0].bin);
      setBankAccountNumber(settings.bankAccount?.accountNumber ?? '');
      setBankAccountName(settings.bankAccount?.accountName ?? '');
      setShowBankEditor(true);
      setTimeout(() => {
        document.getElementById('settings-bank-vietqr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [focusSection?.nonce]);

  function openBankEditor() {
    setBankBin(settings.bankAccount?.bankBin ?? '970436');
    setBankAccountNumber(settings.bankAccount?.accountNumber ?? '');
    setBankAccountName(settings.bankAccount?.accountName ?? '');
    setShowBankEditor((v) => !v);
  }

  async function saveBankAccount() {
    const acc = bankAccountNumber.replace(/\s+/g, '').trim();
    const bankObj = findBankByBin(bankBin) ?? VIETNAM_BANKS[0];
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      bankAccount: acc
        ? {
            bankBin: bankObj.bin,
            bankCode: bankObj.code,
            bankName: bankObj.name,
            accountNumber: acc,
            accountName: bankAccountName.trim().toUpperCase(),
          }
        : undefined,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    setShowBankEditor(false);
    onNotify(acc ? `Đã lưu tài khoản nhận tiền ${bankObj.name}!` : 'Đã xóa tài khoản nhận tiền.');
  }

  function openDefaultCoreEditor() {
    const cfg = settings.defaultCoreMaterials;
    setDefThoMatId(cfg?.loiThoMaterialId === undefined ? '__auto__' : cfg.loiThoMaterialId);
    setDefThoQty(cfg?.loiThoQty ? String(cfg.loiThoQty) : '');
    setDefRoMatId(cfg?.loiRoMaterialId === undefined ? '__auto__' : cfg.loiRoMaterialId);
    setDefRoQty(cfg?.loiRoQty ? String(cfg.loiRoQty) : '');
    setShowDefaultCoreEditor((v) => !v);
  }

  async function saveDefaultCoreMaterials() {
    const parsedThoQty = Number(defThoQty);
    const parsedRoQty = Number(defRoQty);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      defaultCoreMaterials: {
        loiThoMaterialId: defThoMatId === '__auto__' ? undefined : defThoMatId,
        loiThoQty:
          defThoQty.trim() !== '' && Number.isFinite(parsedThoQty) && parsedThoQty > 0
            ? Math.round(parsedThoQty)
            : undefined,
        loiRoMaterialId: defRoMatId === '__auto__' ? undefined : defRoMatId,
        loiRoQty:
          defRoQty.trim() !== '' && Number.isFinite(parsedRoQty) && parsedRoQty > 0
            ? Math.round(parsedRoQty)
            : undefined,
      },
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    setShowDefaultCoreEditor(false);
    onNotify('Đã lưu Vật tư mặc định khi thay lõi (đồng bộ 2 máy)!');
  }

  function openRules() {
    setThoMonths(String(settings.coreMonths.loi_tho));
    setCnMonths(String(settings.coreMonths.cum_chuc_nang));
    setRoMonths(String(settings.coreMonths.loi_ro));
    setFollowUpDays(String(settings.reminderFollowUpDays));
    setStopDays(String(settings.reminderStopDays));
    setLongOverdueMonths(String(settings.longOverdueMonths ?? 12));
    setInquiryFollowUp1Days(String(settings.inquiryFollowUp1Days ?? 7));
    setInquiryFollowUp2Days(String(settings.inquiryFollowUp2Days ?? 7));
    setInquiryAutoCloseDays(String(settings.inquiryAutoCloseDays ?? 7));
    setCommMode(settings.commissionMode);
    setCommFixed(String(settings.commissionFixedDefault));
    setCommPercent(String(settings.commissionPercentDefault));
    setDefaultMinStock(String(settings.defaultMinStock ?? 2));
    setAuditRemindDay(String(settings.auditRemindDay ?? 1));
    setTdsRoAlwaysPass(String(settings.tdsRoAlwaysPassThreshold ?? 20));
    setTdsMaxThreshold(String(settings.tdsMaxThreshold ?? 50));
    setTdsJumpThreshold(String(settings.tdsJumpThreshold ?? 20));
    setTdsMinRejection(String(settings.tdsMinRejectionPercent ?? 90));
    setTdsFunctionalMin(String(settings.tdsFunctionalMinThreshold ?? 10));
    setTdsFunctionalThreshold(String(settings.tdsFunctionalChangeThreshold ?? 40));
    setShowPrivateTagsDefault(Boolean(settings.showPrivateTagsDefault));
    setDailyBatchLimit(String(settings.dailyBatchMessageLimit ?? 20));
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
      longOverdueMonths: Math.max(0, Math.round(Number(longOverdueMonths) || 12)),
      inquiryFollowUp1Days: Math.max(1, Math.min(90, Math.round(Number(inquiryFollowUp1Days) || 7))),
      inquiryFollowUp2Days: Math.max(1, Math.min(90, Math.round(Number(inquiryFollowUp2Days) || 7))),
      inquiryAutoCloseDays: Math.max(1, Math.min(90, Math.round(Number(inquiryAutoCloseDays) || 7))),
      commissionMode: commMode,
      commissionFixedDefault: Math.max(0, Number(commFixed) || 45000),
      commissionPercentDefault: Math.max(0, Math.min(100, Number(commPercent) || 15)),
      defaultMinStock: Math.max(0, Math.round(Number(defaultMinStock) || 0)),
      auditRemindDay: Math.max(1, Math.min(28, Math.round(Number(auditRemindDay) || 1))),
      tdsRoAlwaysPassThreshold: Math.max(0, Math.round(Number(tdsRoAlwaysPass) || 20)),
      tdsMaxThreshold: Math.max(10, Math.round(Number(tdsMaxThreshold) || 50)),
      tdsJumpThreshold: Math.max(5, Math.round(Number(tdsJumpThreshold) || 20)),
      tdsMinRejectionPercent: Math.max(50, Math.min(99, Math.round(Number(tdsMinRejection) || 90))),
      tdsFunctionalMinThreshold: Math.max(0, Math.round(Number(tdsFunctionalMin) || 10)),
      tdsFunctionalChangeThreshold: Math.max(
        10,
        Math.round(Number(tdsFunctionalThreshold) || 40)
      ),
      showPrivateTagsDefault,
      dailyBatchMessageLimit: Math.max(1, Math.min(200, Math.round(Number(dailyBatchLimit) || 20))),
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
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
      const res = await performBackupNow({ includePhotos: false });
      if (res.mode !== 'cancelled' && res.mode !== 'redirected') {
        setLastBackupBanner(res);
      }
      onNotify(res.message);
    } catch {
      onNotify('Không thể tạo bản sao lưu. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleBackupWithPhotos() {
    setBusy(true);
    try {
      const res = await performBackupNow({ includePhotos: true });
      if (res.mode !== 'cancelled' && res.mode !== 'redirected') {
        setLastBackupBanner(res);
      }
      onNotify(res.message);
    } catch {
      onNotify('Không thể tạo bản sao lưu kèm ảnh. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportExcel(alsoUploadToDrive: boolean) {
    setBusy(true);
    try {
      const res = await exportFullDataToExcel({ alsoUploadToDrive });
      onNotify(res.message);
    } catch {
      onNotify('Không thể xuất file Excel. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunGoogleTest(mode: 'popup' | 'redirect' | 'silent' | 'drive_ping') {
    if (googleTestBusy) return;
    const clientId = (settings.googleClientId || DEFAULT_GOOGLE_CLIENT_ID).trim();

    if (mode === 'redirect') {
      startGoogleRedirectLogin(clientId, 'select_account');
      return;
    }

    setGoogleTestBusy(true);
    setGoogleTestOutput(null);
    try {
      if (mode === 'popup') {
        const session = await requestGoogleTokenPopup(clientId, { prompt: 'select_account' });
        const user = await fetchDriveUserInfo(session.accessToken);
        setGoogleTestOutput({
          ok: true,
          summary: `Popup GIS thành công! Tài khoản: ${user.emailAddress || '(không rõ)'}`,
          rawDetail: JSON.stringify(
            {
              mode: 'GIS Popup',
              email: user.emailAddress,
              expiresAt: new Date(session.expiresAt).toLocaleString('vi-VN'),
              origin: window.location.origin,
              standalone: isStandalonePwaMode(),
            },
            null,
            2
          ),
        });
      } else if (mode === 'silent') {
        const session = await trySilentTokenRefresh(clientId);
        if (session) {
          setGoogleTestOutput({
            ok: true,
            summary: 'Xin lại token im lặng thành công!',
            rawDetail: JSON.stringify(
              {
                mode: 'Silent Refresh (prompt="")',
                expiresAt: new Date(session.expiresAt).toLocaleString('vi-VN'),
              },
              null,
              2
            ),
          });
        } else {
          setGoogleTestOutput({
            ok: false,
            summary: 'Không xin được token im lặng (cần bấm Đăng nhập lại bằng tay).',
            rawDetail: 'silent_refresh_returned_null (Chrome/Google yêu cầu thao tác người dùng)',
          });
        }
      } else {
        const session = loadStoredGoogleSession();
        if (!session || !hasValidAccessToken(session)) {
          setGoogleTestOutput({
            ok: false,
            summary: 'Chưa có token hợp lệ — hãy bấm "1. Thử Popup GIS" trước.',
            rawDetail: 'no_valid_access_token_in_localStorage',
          });
        } else {
          const [user, files] = await Promise.all([
            fetchDriveUserInfo(session.accessToken),
            listAppDataFiles(session.accessToken),
          ]);
          setGoogleTestOutput({
            ok: true,
            summary: `Drive API OK! Email: ${user.emailAddress || '—'} • Có ${files.length} file trong appDataFolder.`,
            rawDetail: JSON.stringify(
              {
                email: user.emailAddress,
                filesCount: files.length,
                files: files.map((f) => ({
                  name: f.name,
                  size: f.size,
                  modifiedTime: f.modifiedTime,
                })),
              },
              null,
              2
            ),
          });
        }
      }
    } catch (err) {
      const info =
        err && typeof err === 'object' && 'rawMessage' in err
          ? (err as ReturnType<typeof formatGoogleAuthErrorVN>)
          : formatGoogleAuthErrorVN('test_error', err instanceof Error ? err.message : String(err));
      setGoogleTestOutput({
        ok: false,
        summary: `${info.friendlyMessage} — ${info.fixHint}`,
        rawDetail: JSON.stringify(
          {
            code: info.code,
            rawMessage: info.rawMessage,
            origin: window.location.origin,
            redirectUri: getCurrentRedirectUri(),
            standalone: isStandalonePwaMode(),
            clientId,
          },
          null,
          2
        ),
      });
    } finally {
      setGoogleTestBusy(false);
    }
  }

  async function handleQuickSyncFromHub() {
    if (!syncState.enabled) {
      onOpenSyncBackup?.();
      return;
    }
    if (quickSyncBusy || syncState.status === 'syncing') return;
    setQuickSyncBusy(true);
    try {
      const { runSyncNow } = await import('../utils/syncEngine');
      const res = await runSyncNow({ reason: 'manual' });
      onNotify(
        res.ok
          ? res.pushed === 0 && res.pulled === 0
            ? 'Dữ liệu 2 máy đã khớp mới nhất!'
            : `Đồng bộ xong: gửi ${res.pushed}, nhận ${res.pulled} bản ghi.`
          : res.message || 'Chưa đồng bộ được — bấm vào thẻ để kiểm tra.'
      );
    } finally {
      setQuickSyncBusy(false);
    }
  }

  const latestBackupIso = settings.lastDriveBackupAt || settings.lastBackupAt;
  const syncTimeText = syncState.enabled
    ? `Đồng bộ ${formatTimeHHMM(syncState.lastSyncedAt)}`
    : 'Chưa bật đồng bộ';
  const backupTimeText = `Sao lưu ${formatTimeHHMM(latestBackupIso)}`;

  // =========================================================================
  // CHẾ ĐỘ 1: TAB THÊM (HUB — 1 thẻ trạng thái + 4 nhóm rõ ràng + 1 dòng phiên bản cuối)
  // =========================================================================
  if (mode === 'hub') {
    const syncHasError =
      syncState.enabled &&
      (syncState.status === 'error' ||
        syncState.status === 'needs_reauth' ||
        syncState.status === 'needs_app_update');
    return (
      <div className="space-y-4 pb-6">
        {/* Thẻ trạng thái trên cùng: Đồng bộ HH:MM · Sao lưu HH:MM + nút [Đồng bộ] */}
        <section
          className={`flex items-center justify-between gap-2.5 rounded-3xl border bg-white p-3.5 shadow-xs ${
            syncHasError
              ? 'border-rose-300'
              : !storageStatus.persisted
                ? 'border-amber-300'
                : 'border-slate-200'
          }`}
        >
          <button
            type="button"
            onClick={() => onOpenSyncBackup?.()}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <span
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                syncHasError
                  ? 'bg-rose-100 text-rose-700'
                  : storageStatus.persisted
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-700'
              }`}
            >
              <Cloud className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-extrabold text-slate-900">
                {syncTimeText} · {backupTimeText}
              </div>
              <div className="truncate text-xs text-slate-500">
                {syncHasError
                  ? 'Có lỗi đồng bộ — chạm để kiểm tra'
                  : storageStatus.persisted
                    ? 'Dữ liệu đã bảo vệ · Chạm để xem chi tiết'
                    : 'Chưa bật bảo vệ dữ liệu · Chạm để cấu hình'}
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={quickSyncBusy || syncState.status === 'syncing'}
            onClick={() => void handleQuickSyncFromHub()}
            className="flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-3.5 text-sm font-extrabold text-white shadow-xs active:bg-sky-700 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-4 w-4 shrink-0 ${
                quickSyncBusy || syncState.status === 'syncing' ? 'animate-spin' : ''
              }`}
            />
            Đồng bộ
          </button>
        </section>

        {/* NHÓM 1: CÔNG VIỆC */}
        <section className="space-y-1.5">
          <h2 className="px-1 text-xs font-extrabold uppercase tracking-wider text-slate-500">
            Công việc
          </h2>
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-xs">
            <button
              type="button"
              onClick={onOpenReceivables}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                    unpaidJobsCount > 0
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  <Wallet className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">Chưa thu tiền</span>
                    {unpaidJobsCount > 0 ? (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        {unpaidJobsCount}
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                        Thu đủ
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {receivablesSummaryMini.totalUnpaidAmount > 0
                      ? `Còn nợ ${formatMoney(receivablesSummaryMini.totalUnpaidAmount)} · QR thu tiền`
                      : 'Không có công nợ'}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            {onOpenInquiries && (
              <button
                type="button"
                onClick={onOpenInquiries}
                className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                    <MessageCircle className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-bold text-slate-900">Khách hỏi giá</span>
                      {inquirySummary.dueTodayCount > 0 ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                          {inquirySummary.dueTodayCount} đến hạn
                        </span>
                      ) : inquirySummary.activeCount > 0 ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                          {inquirySummary.activeCount} đang theo
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-slate-500">
                      Sổ khách hỏi giá · lịch nhắc 7/7/7 &amp; chốt sang việc
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
              </button>
            )}

            <button
              type="button"
              onClick={onOpenReview}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                    urgentReviewCount > 0
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  <ClipboardCheck className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">
                      Dữ liệu cần kiểm tra
                    </span>
                    {urgentReviewCount > 0 ? (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        {urgentReviewCount}
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                        Sạch lỗi
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {urgentReviewCount > 0
                      ? `${urgentReviewCount} mục cần sửa ngay`
                      : 'Không có lỗi cần sửa ngay'}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenBackfill}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700">
                  <History className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">Nhập bù việc cũ</span>
                    {pendingBackfillCount > 0 && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        {pendingBackfillCount} chờ duyệt
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Nạp ảnh máy (EXIF), ảnh Zalo, sao kê ngân hàng
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>
          </div>
        </section>

        {/* NHÓM 2: KHO VÀ DANH MỤC */}
        <section className="space-y-1.5">
          <h2 className="px-1 text-xs font-extrabold uppercase tracking-wider text-slate-500">
            Kho và danh mục
          </h2>
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-xs">
            <button
              type="button"
              onClick={onOpenInventory}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                    inventorySummaryMini.negativeCount > 0
                      ? 'bg-rose-100 text-rose-700'
                      : inventorySummaryMini.lowOrOutCount > 0
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-sky-100 text-sky-700'
                  }`}
                >
                  <Boxes className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">Kho vật tư</span>
                    {inventorySummaryMini.lowOrOutCount > 0 && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-extrabold text-white ${
                          inventorySummaryMini.negativeCount > 0 ? 'bg-rose-600' : 'bg-amber-500'
                        }`}
                      >
                        {inventorySummaryMini.lowOrOutCount} sắp hết
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Tồn {inventorySummaryMini.totalStockQty} · Giá trị{' '}
                    {formatMoney(inventorySummaryMini.totalStockValue)}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => onOpenCatalog('materials')}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
                  <Wrench className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">Bảng giá vật tư</div>
                  <div className="truncate text-xs text-slate-500">
                    Đang có {materialCount} vật tư (giá nhập &amp; tham khảo)
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => onOpenCatalog('packages')}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                  <Package className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">Gói giá mẫu</div>
                  <div className="truncate text-xs text-slate-500">
                    Đang có {packageCount} gói dịch vụ
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenMachineCatalog}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                  <Store className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">
                      Máy bán và tư vấn
                    </span>
                    {machineProductSummaryMini.active > 0 && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-800">
                        {machineProductSummaryMini.active} mẫu
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Danh mục máy bán, tư vấn 3 gợi ý &amp; gửi báo giá
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>
          </div>
        </section>

        {/* NHÓM 3: KHÁCH VÀ TIẾP THỊ */}
        <section className="space-y-1.5">
          <h2 className="px-1 text-xs font-extrabold uppercase tracking-wider text-slate-500">
            Khách và tiếp thị
          </h2>
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-xs">
            <button
              type="button"
              onClick={onOpenReferrers}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                  <Coins className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">
                      Người giới thiệu và hoa hồng
                    </span>
                    {referrerSummaryMini.unpaid > 0 && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                        Nợ {formatMoney(referrerSummaryMini.unpaid)}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {referrerSummaryMini.count > 0
                      ? `${referrerSummaryMini.count} người giới thiệu`
                      : 'Danh bạ & thanh toán hoa hồng'}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenSocialGroups}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                  <Megaphone className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">Nhóm đăng bài</span>
                    {socialGroupsCount > 0 && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        {socialGroupsCount} nhóm
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Nhóm Zalo/Facebook, kho ảnh &amp; lịch đăng bài
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenTemplates}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                  <MessageSquareText className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">Tin nhắn mẫu</div>
                  <div className="truncate text-xs text-slate-500">
                    Đang có {templateCount} mẫu tin
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenNotebook}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-violet-100 text-violet-700">
                  <BookOpen className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">Sổ tay</div>
                  <div className="truncate text-xs text-slate-500">
                    Đang có {notebookCount} ghi chú
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>
          </div>
        </section>

        {/* NHÓM 4: HỆ THỐNG */}
        <section className="space-y-1.5">
          <h2 className="px-1 text-xs font-extrabold uppercase tracking-wider text-slate-500">
            Hệ thống
          </h2>
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 shadow-xs">
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                    settings.apiKey
                      ? 'bg-violet-100 text-violet-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <Sparkles className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">Trợ lý AI</span>
                    {settings.apiKey ? (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-extrabold text-violet-800">
                        {getCurrentMonthAiUsage().total} lượt/tháng
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                        Chưa cài khóa
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Khóa Gemini, model AI &amp; Hồ sơ chủ app
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => onOpenAppSettings?.()}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-700">
                  <Settings className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">Cài đặt</div>
                  <div className="truncate text-xs text-slate-500">
                    Quy tắc &amp; Chu kỳ · Lịch nhắc 7/7/7 · VietQR · Zalo
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => onOpenSyncBackup?.()}
              className="flex min-h-[60px] w-full items-center justify-between px-4 py-3 text-left active:bg-slate-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                  <CloudUpload className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">
                    Đồng bộ và sao lưu
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    Google Drive · Bảo vệ dữ liệu · Xuất Excel
                  </div>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
            </button>
          </div>
        </section>

        {/* Dòng phiên bản CHỈ 1 LẦN DUY NHẤT ở cuối tab Thêm */}
        <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2 text-center">
          <div className="text-xs font-bold text-slate-700">{APP_VERSION_LABEL}</div>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              disabled={pwaUpdate.checking}
              onClick={handleCheckPwaUpdate}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-300 bg-slate-50 px-4 text-xs font-extrabold text-slate-700 active:bg-slate-100 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pwaUpdate.checking ? 'animate-spin' : ''}`} />
              {pwaUpdate.checking ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
            </button>
            {pwaUpdate.needRefresh && (
              <button
                type="button"
                onClick={() => void applyPwaUpdate()}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-4 text-xs font-extrabold text-white active:bg-emerald-700"
              >
                Cập nhật ngay
              </button>
            )}
          </div>
        </section>
      </div>
    );
  }

  // =========================================================================
  // CHẾ ĐỘ 2: TRANG CON "ĐỒNG BỘ VÀ SAO LƯU"
  // =========================================================================
  if (mode === 'sync_backup') {
    return (
      <div className="space-y-4 pb-6">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            Quay lại Thêm
          </button>
        )}

        {/* Đồng bộ 2 máy qua Google Drive */}
        <GoogleSyncSection
          googleClientId={settings.googleClientId}
          onNotify={onNotify}
        />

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

        <div className="mt-3 rounded-2xl bg-slate-50 p-3 text-xs text-slate-700 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Thư mục sao lưu Drive:</span>
            <strong className="truncate text-slate-900">
              {settings.driveBackupFolderName || DRIVE_BACKUP_FOLDER_NAME}
            </strong>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Sao lưu Drive gần nhất:</span>
            <strong className="text-slate-900">
              {settings.lastDriveBackupAt
                ? formatDateTimeVN(settings.lastDriveBackupAt)
                : 'Chưa lên Drive'}
            </strong>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Số bản đang giữ trên Drive:</span>
            <strong className="text-slate-900">
              {typeof settings.driveBackupCount === 'number'
                ? `${settings.driveBackupCount} bản (30 gần nhất + cuối tháng)`
                : 'Tự giữ 30 gần nhất + cuối tháng'}
            </strong>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-1.5">
            <span className="text-slate-500">Sao lưu gần nhất (tổng):</span>
            <strong className="text-slate-900">{formatDateTimeVN(settings.lastBackupAt)}</strong>
          </div>
          {typeof storageStatus.usageMB === 'number' && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Dung lượng đang dùng:</span>
              <strong className="text-slate-900">{storageStatus.usageMB} MB</strong>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Ảnh hiện trạng đã lưu:</span>
            <strong className="text-slate-900">
              {photoStats.count} ảnh ({formatBytesVN(photoStats.totalBytes)})
            </strong>
          </div>
        </div>

        {/* Kết quả sau khi bấm Sao lưu ngay */}
        {lastBackupBanner && (
          <div
            className={`mt-3 rounded-2xl border p-3 text-xs space-y-2 ${
              lastBackupBanner.ok && lastBackupBanner.mode === 'drive'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                : lastBackupBanner.ok && lastBackupBanner.mode === 'local'
                  ? 'border-amber-200 bg-amber-50 text-amber-950'
                  : 'border-rose-200 bg-rose-50 text-rose-950'
            }`}
          >
            <div className="font-extrabold">
              {lastBackupBanner.mode === 'drive' && lastBackupBanner.ok
                ? `Đã lưu lên Drive lúc ${formatDateTimeVN(lastBackupBanner.uploadedAt)}`
                : lastBackupBanner.message}
            </div>
            {lastBackupBanner.mode === 'drive' && lastBackupBanner.folderUrl && (
              <a
                href={lastBackupBanner.folderUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white active:bg-emerald-700"
              >
                <FolderOpen className="h-4 w-4" />
                Mở thư mục trên Drive
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleBackupNow}
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-bold text-white shadow-xs active:bg-sky-700 disabled:opacity-60"
          >
            <CloudUpload className="h-4 w-4" />
            {busy ? 'Đang sao lưu...' : 'Sao lưu ngay'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowRestoreModal(true)}
            className="flex h-12 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <Upload className="h-4 w-4" />
            Khôi phục
          </button>
        </div>

        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleBackupWithPhotos}
            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2.5 text-xs font-extrabold text-sky-800 active:bg-sky-100 disabled:opacity-60"
          >
            <ImageIcon className="h-4 w-4 shrink-0" />
            Sao lưu kèm ảnh ({photoStats.count})
          </button>
          {settings.driveBackupFolderId && (
            <a
              href={buildDriveFolderUrl(settings.driveBackupFolderId)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-11 shrink-0 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
            >
              <FolderOpen className="h-4 w-4" />
              Mở thư mục Drive
            </a>
          )}
        </div>

        {/* Nút Xuất Excel (.xlsx) toàn bộ dữ liệu + tùy chọn tải lên Drive */}
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExportExcel(false)}
            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-900 active:bg-emerald-100 disabled:opacity-60"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-700" />
            Xuất Excel (.xlsx)
          </button>
          {settings.syncEnabled && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportExcel(true)}
              className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
            >
              <CloudUpload className="h-4 w-4 shrink-0" />
              Xuất & lên Drive
            </button>
          )}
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

        {/* Modal Khôi phục 2 tab: Từ Google Drive / Từ file trên máy */}
        {showRestoreModal && (
          <RestoreBackupModal
            syncEnabled={Boolean(settings.syncEnabled)}
            folderId={settings.driveBackupFolderId}
            folderName={settings.driveBackupFolderName}
            onClose={() => setShowRestoreModal(false)}
            onNotify={onNotify}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // CHẾ ĐỘ 3: TRANG CON "CÀI ĐẶT" (gom TẤT CẢ mục cài đặt rải rác vào 1 trang)
  // =========================================================================
  return (
    <div className="space-y-4 pb-6">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại Thêm
        </button>
      )}

      {/* Quy tắc & Chu kỳ (gồm Lịch nhắc Sổ khách hỏi giá 7/7/7) */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <button
          type="button"
          onClick={openRules}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-violet-50 text-violet-700">
              <SlidersHorizontal className="h-5 w-5" />
            </span>
            <div>
              <div className="text-sm font-bold text-slate-900">Quy tắc &amp; Chu kỳ</div>
              <div className="text-xs text-slate-500">
                Thô {settings.coreMonths.loi_tho}th · CN {settings.coreMonths.cum_chuc_nang}th · RO{' '}
                {settings.coreMonths.loi_ro}th · Hỏi giá {settings.inquiryFollowUp1Days ?? 7}/
                {settings.inquiryFollowUp2Days ?? 7}/{settings.inquiryAutoCloseDays ?? 7} ngày
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${showRulesEditor ? 'rotate-180' : ''}`}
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

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                  Tồn tối thiểu mặc định
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={defaultMinStock}
                  onChange={(e) => setDefaultMinStock(e.target.value)}
                  placeholder="2"
                  className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Mức nhắc sắp hết chung (chỉnh riêng từng món trong Kho).
                </p>
              </div>
              <div>
                <div className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                  Ngày nhắc kiểm kho
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={28}
                  value={auditRemindDay}
                  onChange={(e) => setAuditRemindDay(e.target.value)}
                  placeholder="1"
                  className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Mặc định ngày 1 hàng tháng (1–28), đồng bộ 2 máy.
                </p>
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                Khách quá hạn lâu năm (tháng)
              </div>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={longOverdueMonths}
                onChange={(e) => setLongOverdueMonths(e.target.value)}
                placeholder="12"
                className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Quá hạn lâu hơn số tháng này (mặc định 12 tháng) sẽ gom vào nhóm "Lâu không liên lạc", không tính vào số Đến hạn / Quá hạn.
              </p>
            </div>

            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Lịch nhắc Sổ khách hỏi giá (ngày — mặc định 7 / 7 / 7)
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Nhắc 1 sau</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={90}
                    value={inquiryFollowUp1Days}
                    onChange={(e) => setInquiryFollowUp1Days(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Nhắc 2 sau</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={90}
                    value={inquiryFollowUp2Days}
                    onChange={(e) => setInquiryFollowUp2Days(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Tự đóng sau</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={90}
                    value={inquiryAutoCloseDays}
                    onChange={(e) => setInquiryAutoCloseDays(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Sau nhắc 2 thêm số ngày "Tự đóng sau" không phản hồi → tự chuyển sang Không tiềm năng (không xóa, đồng bộ 2 máy).
              </p>
            </div>

            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Ngưỡng cảnh báo TDS (Nước sau lõi RO & Lõi chức năng)
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Sau RO luôn đạt ≤ (ppm)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsRoAlwaysPass}
                    onChange={(e) => setTdsRoAlwaysPass(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Sau RO vượt (ppm)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsMaxThreshold}
                    onChange={(e) => setTdsMaxThreshold(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Sau RO tăng so nền (+ppm)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsJumpThreshold}
                    onChange={(e) => setTdsJumpThreshold(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Loại bỏ RO tối thiểu (%)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsMinRejection}
                    onChange={(e) => setTdsMinRejection(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Lõi chức năng thấp &lt; (ppm)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsFunctionalMin}
                    onChange={(e) => setTdsFunctionalMin(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-600">Lõi chức năng lệch (±ppm)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={tdsFunctionalThreshold}
                    onChange={(e) => setTdsFunctionalThreshold(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 px-2 text-center font-bold"
                  />
                </div>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Nước sau lõi RO ≤ {tdsRoAlwaysPass || 20} ppm luôn ĐẠT (không cảnh báo màng RO dù tỷ lệ loại bỏ thấp). Nước sau cụm lõi chức năng &lt; {tdsFunctionalMin || 10} ppm cảnh báo lõi chức năng (khoáng) có thể đã hết; lệch quá ±{tdsFunctionalThreshold || 40} ppm hiện ghi chú nhẹ.
              </p>
            </div>

            <div className="space-y-2.5 border-t border-slate-100 pt-3">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Riêng tư & Gửi hàng loạt an toàn
              </div>
              <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-700">
                <div>
                  <div>Hiện sẵn nhãn khách riêng tư</div>
                  <div className="text-[10px] font-normal text-slate-500">
                    Mặc định TẮT (ẩn Khách so giá, Chậm TT... khỏi danh sách căn)
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={showPrivateTagsDefault}
                  onChange={(e) => setShowPrivateTagsDefault(e.target.checked)}
                  className="h-5 w-5 accent-sky-600"
                />
              </label>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Giới hạn số tin gửi hàng loạt / ngày (đếm chung cả 2 máy)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={200}
                  value={dailyBatchLimit}
                  onChange={(e) => setDailyBatchLimit(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3.5 font-bold"
                />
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

      {/* Cài đặt Vật tư mặc định khi thay lõi (Chặng 6B.2 mục 5 — đồng bộ 2 máy) */}
      {(() => {
        const resolvedTho = resolveDefaultMaterialForCoreGroup({
          coreGroup: 'loi_tho',
          materials: allMaterials,
          settings,
        });
        const resolvedRo = resolveDefaultMaterialForCoreGroup({
          coreGroup: 'loi_ro',
          materials: allMaterials,
          settings,
        });
        const autoInspection = inspectAutoDefaultCoreMaterials(allMaterials);
        const thoCandidates = allMaterials.filter((m) => m.group === 'loi_tho');
        const roCandidates = allMaterials.filter((m) => m.group === 'loi_ro');
        const draftThoMat =
          defThoMatId === '__auto__'
            ? autoInspection.loiTho.material
            : allMaterials.find((m) => m.id === defThoMatId);
        const draftRoMat =
          defRoMatId === '__auto__'
            ? autoInspection.loiRo.material
            : allMaterials.find((m) => m.id === defRoMatId);

        return (
          <section
            id="settings-default-cores"
            className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <button
              type="button"
              onClick={openDefaultCoreEditor}
              className="flex w-full items-center justify-between text-left"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-cyan-50 text-cyan-700">
                  <Wrench className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="font-bold text-slate-900">Vật tư mặc định khi thay lõi</div>
                  <div className="text-xs text-slate-500 truncate">
                    3 lõi thô:{' '}
                    {resolvedTho
                      ? `${resolvedTho.material.name} (SL ${resolvedTho.quantity})`
                      : 'Chưa đặt'}{' '}
                    • RO:{' '}
                    {resolvedRo
                      ? `${resolvedRo.material.name} (SL ${resolvedRo.quantity})`
                      : 'Chưa đặt'}
                  </div>
                </div>
              </div>
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                  showDefaultCoreEditor ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showDefaultCoreEditor && (
              <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
                <p className="text-[11px] text-slate-500">
                  Chỉ tự điền sẵn cho việc MỚI, Đồ cần mang hôm nay, Chẩn đoán sự cố & Dự báo nhập hàng. Bạn vẫn đổi tay được trong từng việc và không ảnh hưởng các việc cũ đã lưu.
                </p>

                {/* Thay 3 lõi thô */}
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="text-xs font-extrabold text-slate-800">
                    1. Thay 3 lõi thô
                  </div>
                  <select
                    value={defThoMatId}
                    onChange={(e) => setDefThoMatId(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900"
                  >
                    <option value="__auto__">
                      Tự động theo danh mục (
                      {autoInspection.loiTho.material
                        ? autoInspection.loiTho.material.name
                        : 'Chưa khớp duy nhất'}
                      )
                    </option>
                    <option value="">Không điền sẵn</option>
                    {thoCandidates.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.unit})
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-semibold text-slate-600 shrink-0">
                      Số lượng (để trống = tự theo đơn vị):
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={defThoQty}
                      onChange={(e) => setDefThoQty(e.target.value)}
                      placeholder={
                        draftThoMat
                          ? String(computeDefaultCoreQuantity('loi_tho', draftThoMat).quantity)
                          : '1'
                      }
                      className="h-9 w-20 rounded-xl border border-slate-300 bg-white px-2 text-center text-sm font-bold"
                    />
                  </div>
                  {draftThoMat && (() => {
                    const qInfo = computeDefaultCoreQuantity('loi_tho', draftThoMat);
                    return (
                      <div className="text-[11px] text-slate-500">
                        Đơn vị danh mục: <strong>{qInfo.unit}</strong> → mặc định{' '}
                        <strong>
                          {defThoQty.trim() !== '' ? defThoQty : qInfo.quantity} {qInfo.unit}
                        </strong>{' '}
                        ({qInfo.reason})
                      </div>
                    );
                  })()}
                </div>

                {/* Thay lõi RO */}
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="text-xs font-extrabold text-slate-800">
                    2. Thay lõi RO
                  </div>
                  <select
                    value={defRoMatId}
                    onChange={(e) => setDefRoMatId(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900"
                  >
                    <option value="__auto__">
                      Tự động theo danh mục (
                      {autoInspection.loiRo.material
                        ? autoInspection.loiRo.material.name
                        : 'Chưa khớp duy nhất'}
                      )
                    </option>
                    <option value="">Không điền sẵn</option>
                    {roCandidates.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.unit})
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-semibold text-slate-600 shrink-0">
                      Số lượng (để trống = tự theo đơn vị):
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={defRoQty}
                      onChange={(e) => setDefRoQty(e.target.value)}
                      placeholder={
                        draftRoMat
                          ? String(computeDefaultCoreQuantity('loi_ro', draftRoMat).quantity)
                          : '1'
                      }
                      className="h-9 w-20 rounded-xl border border-slate-300 bg-white px-2 text-center text-sm font-bold"
                    />
                  </div>
                  {draftRoMat && (() => {
                    const qInfo = computeDefaultCoreQuantity('loi_ro', draftRoMat);
                    return (
                      <div className="text-[11px] text-slate-500">
                        Đơn vị danh mục: <strong>{qInfo.unit}</strong> → mặc định{' '}
                        <strong>
                          {defRoQty.trim() !== '' ? defRoQty : qInfo.quantity} {qInfo.unit}
                        </strong>{' '}
                        ({qInfo.reason})
                      </div>
                    );
                  })()}
                </div>

                <button
                  type="button"
                  onClick={saveDefaultCoreMaterials}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 text-base font-bold text-white active:bg-cyan-700"
                >
                  <CheckCircle2 className="h-5 w-5" />
                  Lưu vật tư mặc định
                </button>
              </div>
            )}
          </section>
        );
      })()}

      {/* Cài đặt Tài khoản ngân hàng nhận tiền VietQR (Chặng 6B) */}
      <section
        id="settings-bank-vietqr"
        className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <button
          type="button"
          onClick={openBankEditor}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
              <QrCode className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Tài khoản nhận tiền (VietQR)</div>
              <div className="text-xs text-slate-500">
                {isBankAccountConfigured(settings.bankAccount)
                  ? `${settings.bankAccount!.bankName} • ${settings.bankAccount!.accountNumber} • ${settings.bankAccount!.accountName}`
                  : 'Chưa cài đặt — nhập để tạo QR chuyển khoản offline'}
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showBankEditor ? 'rotate-180' : ''}`}
          />
        </button>

        {showBankEditor && (
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Ngân hàng</label>
              <select
                value={bankBin}
                onChange={(e) => setBankBin(e.target.value)}
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900"
              >
                {VIETNAM_BANKS.map((b) => (
                  <option key={b.bin} value={b.bin}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Số tài khoản</label>
              <input
                type="text"
                inputMode="numeric"
                value={bankAccountNumber}
                onChange={(e) => setBankAccountNumber(e.target.value)}
                placeholder="Nhập số tài khoản nhận tiền"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">
                Tên chủ tài khoản (không dấu)
              </label>
              <input
                type="text"
                value={bankAccountName}
                onChange={(e) => setBankAccountName(e.target.value)}
                placeholder="VD: NGUYEN VAN A"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold uppercase"
              />
            </div>
            <button
              type="button"
              onClick={saveBankAccount}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-extrabold text-white active:bg-sky-700"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu tài khoản VietQR
            </button>
          </div>
        )}
      </section>

      {/* Cài đặt Lịch hẹn, Giờ làm việc & Nhắc hẹn */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <button
          type="button"
          onClick={openScheduleEditor}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
              <CalendarClock className="h-5 w-5" />
            </span>
            <div>
              <div className="font-bold text-slate-900">Lịch hẹn, Giờ làm việc & Nhắc hẹn</div>
              <div className="text-xs text-slate-500">
                Di chuyển {settings.travelMinutesDefault ?? 30}p / cùng tòa {settings.travelMinutesSameBuilding ?? 5}p • Nhắc {settings.calendarRemindHoursPrimary ?? 6}h trước
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showScheduleEditor ? 'rotate-180' : ''}`}
          />
        </button>

        {showScheduleEditor && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            {/* Thời lượng mặc định theo loại việc */}
            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Thời lượng mặc định theo loại việc (phút)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(['thay_loi', 'sua_chua', 'lap_dat', 'tu_van', 'bao_hanh'] as ServiceType[]).map(
                  (st) => (
                    <div key={st}>
                      <label className="mb-1 block text-xs text-slate-600">
                        {SERVICE_LABELS[st]}
                      </label>
                      <input
                        type="number"
                        inputMode="numeric"
                        value={durState[st]}
                        onChange={(e) => setDurState((prev) => ({ ...prev, [st]: e.target.value }))}
                        className="h-10 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                      />
                    </div>
                  )
                )}
              </div>
            </div>

            {/* Thời gian di chuyển */}
            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Thời gian di chuyển giữa 2 lịch (phút)
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Mặc định (khác tòa)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={travelDefault}
                    onChange={(e) => setTravelDefault(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Cùng tòa / cùng địa chỉ</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={travelSameBldg}
                    onChange={(e) => setTravelSameBldg(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
              </div>
            </div>

            {/* Giờ làm việc theo từng ngày trong tuần */}
            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                Giờ làm việc theo ngày trong tuần
              </div>
              <div className="space-y-1.5">
                {ALL_DAYS_ORDER.map((day) => {
                  const cfg = workHours[day] ?? DEFAULT_WORKING_HOURS[day];
                  return (
                    <div
                      key={day}
                      className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5"
                    >
                      <label className="flex w-20 shrink-0 items-center gap-1.5 text-xs font-bold text-slate-700">
                        <input
                          type="checkbox"
                          checked={cfg.enabled}
                          onChange={(e) =>
                            setWorkHours((prev) => ({
                              ...prev,
                              [day]: { ...cfg, enabled: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 rounded accent-sky-600"
                        />
                        {DAY_OF_WEEK_LABELS[day]}
                      </label>
                      <input
                        type="time"
                        disabled={!cfg.enabled}
                        value={cfg.start}
                        onChange={(e) =>
                          setWorkHours((prev) => ({
                            ...prev,
                            [day]: { ...cfg, start: e.target.value },
                          }))
                        }
                        className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold disabled:opacity-40"
                      />
                      <span className="text-xs text-slate-400">–</span>
                      <input
                        type="time"
                        disabled={!cfg.enabled}
                        value={cfg.end}
                        onChange={(e) =>
                          setWorkHours((prev) => ({
                            ...prev,
                            [day]: { ...cfg, end: e.target.value },
                          }))
                        }
                        className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold disabled:opacity-40"
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Nhắc hẹn & Cách mở lịch */}
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Nhắc trước lịch hẹn (giờ) & Cách thêm lịch
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Mốc nhắc 1 (giờ)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={remindPrimary}
                    onChange={(e) => setRemindPrimary(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Mốc nhắc 2 (0 = tắt)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={remindSecondary}
                    onChange={(e) => setRemindSecondary(e.target.value)}
                    className="h-10 w-full rounded-xl border border-slate-300 px-3 text-center font-bold"
                  />
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-[11px] text-emerald-950">
                <strong>Thêm vào lịch điện thoại:</strong> Mặc định dùng <strong>K3 (Google Calendar)</strong> mở ngay (S20 FE: K3 ✓, K1 ✗, K2 ✗).
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                <strong>Để tự nhắc trước 6 tiếng:</strong> trên máy tính vào <strong>calendar.google.com &gt; ⚙ Cài đặt &gt; chọn lịch của bạn &gt; Thông báo sự kiện &gt; Thêm 6 giờ</strong>.
              </div>
            </div>

            <button
              type="button"
              onClick={saveScheduleSettings}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white active:bg-sky-700"
            >
              <CheckCircle2 className="h-5 w-5" />
              Lưu cài đặt lịch hẹn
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
                Nhập từ Excel (chỉ dùng 1 lần) • Thử Zalo • Thử Lịch • Thử Google
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
        </button>

        {showAdvanced && (
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            {/* Nhập từ Excel (chuyển vào Nâng cao — chỉ dùng 1 lần) */}
            <button
              type="button"
              onClick={onOpenExcelImport}
              className="flex w-full items-center justify-between rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-3 text-left active:bg-amber-100"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
                  <FileSpreadsheet className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-extrabold text-amber-950">
                    Nhập từ Excel (chỉ dùng 1 lần)
                  </div>
                  <div className="truncate text-[11px] text-amber-800">
                    {jobCount > 0
                      ? `Máy đã có ${jobCount} việc — chỉ dùng khi khởi tạo ban đầu`
                      : 'Nạp file Excel công việc lần đầu (.xlsx)'}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-amber-700" />
            </button>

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

            {/* TRANG THỬ THÊM VÀO LỊCH (K1, K2, K3) */}
            <button
              type="button"
              onClick={() => setShowCalendarTester((v) => !v)}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-left text-sm font-bold text-slate-800"
            >
              <span>Thử thêm vào lịch (K1–K3)</span>
              <ChevronDown
                className={`h-4 w-4 text-slate-500 transition-transform ${showCalendarTester ? 'rotate-180' : ''}`}
              />
            </button>

            {showCalendarTester && (
              <div className="space-y-2.5 pt-1">
                <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-xs font-semibold text-amber-950">
                  S20 FE: K3 ✓, K1 ✗, K2 ✗ (chỉ tải file) — App mặc định mở ngay bằng <strong>K3</strong>.
                </div>

                <button
                  type="button"
                  onClick={() => handleRunCalendarTest('K3')}
                  className="w-full rounded-2xl border border-emerald-300 bg-emerald-50 p-3 text-left active:bg-emerald-100"
                >
                  <div className="text-sm font-extrabold text-emerald-900">
                    K3. Link Google Calendar (Mặc định — S20 FE ✓)
                  </div>
                  <div className="mt-0.5 break-all text-[11px] text-emerald-800/90">
                    {buildGoogleCalendarUrl(buildSampleCalendarEvent()).slice(0, 145)}...
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleRunCalendarTest('K1')}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                >
                  <div className="text-sm font-extrabold text-slate-900">
                    K1. Android Intent INSERT — S20 FE ✗
                  </div>
                  <div className="mt-0.5 break-all text-[11px] text-slate-500">
                    {buildAndroidCalendarIntentUrl(buildSampleCalendarEvent()).slice(0, 140)}...
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleRunCalendarTest('K2')}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-sky-50"
                >
                  <div className="text-sm font-extrabold text-slate-900">
                    K2. Tải file .ics có VALARM (-PT{settings.calendarRemindHoursPrimary ?? 6}H
                    {(settings.calendarRemindHoursSecondary ?? 1) > 0
                      ? ` & -PT${settings.calendarRemindHoursSecondary ?? 1}H`
                      : ''}
                    ) — S20 FE ✗ (chỉ tải file)
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Google Calendar Android không mở trực tiếp file .ics tải về.
                  </div>
                </button>
              </div>
            )}

            {/* TRANG THỬ ĐĂNG NHẬP GOOGLE (Chẩn đoán lỗi gốc trên Android / PWA standalone) */}
            <button
              type="button"
              onClick={() => setShowGoogleTester((v) => !v)}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-left text-sm font-bold text-slate-800"
            >
              <span>Thử đăng nhập Google (Chẩn đoán)</span>
              <ChevronDown
                className={`h-4 w-4 text-slate-500 transition-transform ${showGoogleTester ? 'rotate-180' : ''}`}
              />
            </button>

            {showGoogleTester && (
              <div className="space-y-2.5 pt-1 text-xs">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-1 font-mono text-[10px] text-slate-700 break-all">
                  <div>
                    <strong>Origin:</strong> {typeof window !== 'undefined' ? window.location.origin : ''}
                  </div>
                  <div>
                    <strong>Redirect URI:</strong> {getCurrentRedirectUri()}
                  </div>
                  <div>
                    <strong>PWA Standalone:</strong> {isStandalonePwaMode() ? 'Có (Màn hình chính)' : 'Không (Tab trình duyệt)'}
                  </div>
                  <div>
                    <strong>Token hiện tại:</strong> {hasValidAccessToken() ? 'Còn hạn ✓' : 'Chưa có / Hết hạn'}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    disabled={googleTestBusy}
                    onClick={() => void handleRunGoogleTest('popup')}
                    className="w-full rounded-2xl border border-sky-200 bg-sky-50 p-3 text-left active:bg-sky-100 disabled:opacity-60"
                  >
                    <div className="text-sm font-extrabold text-sky-900">
                      1. Thử Popup GIS (Token Client — mặc định)
                    </div>
                    <div className="mt-0.5 text-[11px] text-sky-800">
                      Mở cửa sổ chọn tài khoản Google với scope drive.appdata
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={googleTestBusy}
                    onClick={() => void handleRunGoogleTest('redirect')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-slate-100 disabled:opacity-60"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      2. Thử Redirect dự phòng (chuyển trang OAuth2)
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Dùng nếu PWA màn hình chính chặn popup (quay lại đúng URL hiện tại)
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={googleTestBusy}
                    onClick={() => void handleRunGoogleTest('silent')}
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-left active:bg-slate-100 disabled:opacity-60"
                  >
                    <div className="text-sm font-extrabold text-slate-900">
                      3. Thử xin lại token im lặng (prompt=&quot;&quot;)
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Kiểm tra trình duyệt có tự gia hạn token mà không hiện popup không
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={googleTestBusy}
                    onClick={() => void handleRunGoogleTest('drive_ping')}
                    className="w-full rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-left active:bg-emerald-100 disabled:opacity-60"
                  >
                    <div className="text-sm font-extrabold text-emerald-900">
                      4. Thử gọi Google Drive API (about + appDataFolder)
                    </div>
                    <div className="mt-0.5 text-[11px] text-emerald-800">
                      Liệt kê các file device-*.json / photo-*.jpg hiện có trên Drive
                    </div>
                  </button>
                </div>

                {googleTestOutput && (
                  <div
                    className={`rounded-2xl border p-3 space-y-2 ${
                      googleTestOutput.ok
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                        : 'border-rose-300 bg-rose-50 text-rose-950'
                    }`}
                  >
                    <div className="font-extrabold">
                      {googleTestOutput.ok ? '✓ Kết quả thành công' : '✗ Có lỗi — gửi ảnh/mã bên dưới'}
                    </div>
                    <div className="text-xs leading-relaxed">{googleTestOutput.summary}</div>
                    <pre className="max-h-48 overflow-auto rounded-xl bg-white/90 p-2.5 font-mono text-[10px] text-slate-800 whitespace-pre-wrap break-all border border-slate-200">
                      {googleTestOutput.rawDetail}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* NHẬT KÝ AI & MỨC DÙNG THÁNG NÀY (50 lần gọi gần nhất — Chặng 6A) */}
            <button
              type="button"
              onClick={() => {
                setShowAiLogs((v) => !v);
                setAiLogsRefresh((n) => n + 1);
              }}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-left text-sm font-bold text-slate-800"
            >
              <span>Nhật ký AI & Mức dùng tháng này ({getCurrentMonthAiUsage().total} lượt)</span>
              <ChevronDown
                className={`h-4 w-4 text-slate-500 transition-transform ${showAiLogs ? 'rotate-180' : ''}`}
              />
            </button>

            {showAiLogs && (() => {
              void aiLogsRefresh;
              const logs = loadAiLogs();
              const usage = getCurrentMonthAiUsage();
              return (
                <div className="space-y-2.5 pt-1 text-xs">
                  <div className="flex items-center justify-between rounded-2xl border border-violet-200 bg-violet-50/70 p-3">
                    <div>
                      <div className="font-extrabold text-violet-950">
                        Tháng này: {usage.total} lần gọi ({usage.success} OK • {usage.errors} lỗi)
                      </div>
                      <div className="text-[11px] text-violet-800">
                        Lưu tối đa 50 lần gọi gần nhất trên máy này
                      </div>
                    </div>
                    {logs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          clearAiLogs();
                          setAiLogsRefresh((n) => n + 1);
                          onNotify('Đã xóa nhật ký AI.');
                        }}
                        className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-slate-600 border border-slate-200"
                      >
                        Xóa log
                      </button>
                    )}
                  </div>

                  {logs.length === 0 ? (
                    <div className="rounded-xl bg-slate-50 p-3 text-center text-slate-500">
                      Chưa có lượt gọi AI nào.
                    </div>
                  ) : (
                    <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                      {logs.map((entry) => (
                        <div
                          key={entry.id}
                          className={`rounded-xl border p-2.5 ${
                            entry.ok
                              ? 'border-emerald-200 bg-emerald-50/40'
                              : 'border-rose-200 bg-rose-50/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-extrabold text-slate-900">
                              {entry.feature === 'test_key'
                                ? 'Kiểm tra khóa & Tải model'
                                : AI_FEATURE_LABELS[entry.feature] || entry.feature}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                                entry.ok
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {entry.ok ? `OK ${(entry.durationMs / 1000).toFixed(1)}s` : entry.errorCode || 'Lỗi'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-700">{entry.summary}</div>
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            {formatDateTimeVN(entry.timestamp)} • {entry.model}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </section>
    </div>
  );
}
