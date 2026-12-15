import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  Backpack,
  BellOff,
  BellRing,
  BookOpen,
  Boxes,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  CloudUpload,
  Copy,
  Droplets,
  ExternalLink,
  FolderOpen,
  HeartHandshake,
  Home,
  LogIn,
  MapPin,
  MessageCircle,
  Phone,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Apartment, Contact, Inquiry, Job } from '../types/models';
import {
  buildConvertInquiryToJobPrefill,
  composeInquiryReminderMessage,
  INQUIRY_INTEREST_LABELS,
  INQUIRY_STATUS_LABELS,
  type EvaluatedInquiry,
} from '../utils/inquiryEngine';
import {
  markInquiryRemindedInDb,
  markInquiryRepliedInDb,
} from '../utils/inquiryActions';
import type { InquiryQuickSeed } from './InquiryQuickFormModal';
import {
  computeTodayDashboard,
  formatOverdueLabel,
  groupDueItemsByApartment,
  type EnrichedDueItem,
} from '../utils/dueEngine';
import {
  CORE_GROUP_LABELS,
  formatDateTimeVN,
  formatDateVN,
  formatMoney,
  ROLE_LABELS,
  SERVICE_LABELS,
  STATUS_LABELS,
  todayISO,
} from '../utils/format';
import {
  buildGoogleMapsUrl,
  composeAppointmentConfirmMessage,
  composeMessageForDueItem,
  copyToClipboard,
} from '../utils/messaging';
import {
  findUpcomingAppointmentsWithinHours,
  formatCountdownVN,
  getApartmentShortLabel,
} from '../utils/scheduler';
import { normalizePhoneVN } from '../utils/zalo';
import type { BackupNowResult } from '../utils/driveBackup';
import { isBackupReminderDue } from '../utils/driveBackupLogic';
import { buildPurchaseListText, computeInventorySnapshot } from '../utils/inventoryEngine';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from '../utils/tdsEngine';
import { getRecentlyCompletedJobs } from '../utils/apartmentLogic';
import { computeMorningBriefing } from '../utils/morningBriefingEngine';
import { MorningBriefingCard } from './MorningBriefingCard';

const MessageSheet = lazy(() =>
  import('./MessageSheet').then((m) => ({ default: m.MessageSheet }))
);
const BatchReminderModal = lazy(() =>
  import('./BatchReminderModal').then((m) => ({ default: m.BatchReminderModal }))
);
const TodaySocialProposalCard = lazy(() =>
  import('./TodaySocialProposalCard').then((m) => ({ default: m.TodaySocialProposalCard }))
);

export interface QuickJobPrefill {
  jobId?: string;
  editJobId?: string;
  convertInquiryId?: string;
  apartmentId?: string;
  machineId?: string;
  contactId?: string;
  coreGroup?: 'loi_tho' | 'cum_chuc_nang' | 'loi_ro';
  coreGroups?: Array<'loi_tho' | 'cum_chuc_nang' | 'loi_ro'>;
  status?: Job['status'];
  serviceTypes?: Job['serviceTypes'];
  soldMachineProductId?: string;
  packageId?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  collectedAmount?: number;
  notes?: string;
  symptoms?: string[];
  suggestedMaterialIds?: string[];
  newProject?: string;
  newUnitCode?: string;
  newCustomerName?: string;
  newZaloName?: string;
  newPhone?: string;
  newSource?: Contact['source'];
  newSourceGroupId?: string;
  newSourceGroupName?: string;
  newReferrerId?: string;
}

interface TodayViewProps {
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenApartment?: (apartmentId: string) => void;
  onOpenSchedule: () => void;
  onOpenExcelImport: () => void;
  onOpenInventory: (tab?: 'stock' | 'audit') => void;
  onOpenAiHub: (tab?: 'voice' | 'bill' | 'chat' | 'label') => void;
  onOpenPackingList: () => void;
  onOpenTroubleshooter: (seed?: { apartmentId?: string; machineId?: string; description?: string }) => void;
  onOpenCareList: () => void;
  onOpenInquiries?: () => void;
  onQuickAddInquiry?: (seed?: InquiryQuickSeed) => void;
  onOpenKnowledgeQa: () => void;
  onOpenReceivables: () => void;
  onOpenReferrers: () => void;
  onOpenSocialGroups?: () => void;
  onOpenStats: () => void;
  onNotify: (msg: string) => void;
}

type DueTab = 'qua_han' | 'trong_7_ngay' | 'trong_30_ngay';

export function TodayView({
  onOpenQuickJob,
  onOpenApartment,
  onOpenSchedule,
  onOpenExcelImport,
  onOpenInventory,
  onOpenAiHub,
  onOpenPackingList,
  onOpenTroubleshooter,
  onOpenCareList,
  onOpenInquiries,
  onQuickAddInquiry,
  onOpenKnowledgeQa,
  onOpenReceivables,
  onOpenReferrers,
  onOpenSocialGroups,
  onOpenStats,
  onNotify,
}: TodayViewProps) {
  const apartments = useLiveQuery(() => db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machines = useLiveQuery(() => db.machines.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const inquiries = useLiveQuery(() => db.inquiries.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const reminderCycles = useLiveQuery(() => db.reminderCycles.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const templates = useLiveQuery(() => db.templates.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const packages = useLiveQuery(() => db.packages.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const materials = useLiveQuery(() => db.materials.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const stockMovements = useLiveQuery(() => db.stockMovements.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const stockAudits = useLiveQuery(() => db.stockAudits.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const inventory = useLiveQuery(() => db.inventory.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const referrers = useLiveQuery(() => db.referrers.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const aiPeriodicRuns = useLiveQuery(() => db.aiPeriodicRuns.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const today = todayISO();

  const dashboard = useMemo(
    () =>
      computeTodayDashboard({
        apartments,
        machines,
        contacts,
        jobs,
        inquiries,
        reminderCycles,
        settings,
        today,
      }),
    [apartments, machines, contacts, jobs, inquiries, reminderCycles, settings, today]
  );

  const aptMap = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactMap = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const pkgMap = useMemo(() => new Map(packages.map((p) => [p.id, p])), [packages]);

  const upcomingSoon = useMemo(
    () =>
      findUpcomingAppointmentsWithinHours({
        jobs,
        now: new Date(),
        withinHours: settings.calendarRemindHoursPrimary ?? 6,
      }),
    [jobs, settings.calendarRemindHoursPrimary]
  );

  async function handleAddToCalendar(job: Job) {
    const { buildCalendarEventFromJob, launchAddToCalendar } = await import('../utils/calendar');
    const apt = aptMap.get(job.apartmentId);
    const contact = contactMap.get(job.contactId);
    const pkgName = job.packageId ? pkgMap.get(job.packageId)?.name : undefined;
    const ev = buildCalendarEventFromJob({
      job,
      apartment: apt,
      contact,
      packageName: pkgName,
      settings,
    });
    launchAddToCalendar(ev);
    onNotify('Đang mở Google Calendar để lưu lịch hẹn...');
  }

  const [dueTab, setDueTab] = useState<DueTab>('qua_han');
  const [visibleLimit, setVisibleLimit] = useState(20);
  const [snoozeTargetId, setSnoozeTargetId] = useState<string | null>(null);
  const [showOtherScheduled, setShowOtherScheduled] = useState(false);
  const [showLongOverdue, setShowLongOverdue] = useState(false);
  const [showStoppedModal, setShowStoppedModal] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [todayBackupResult, setTodayBackupResult] = useState<BackupNowResult | null>(null);

  const [messageTarget, setMessageTarget] = useState<{
    dueItem?: EnrichedDueItem;
    inquiry?: Inquiry;
    contact?: Contact;
    apartment?: Apartment;
    subtitle?: string;
    initialMessage?: string;
  } | null>(null);
  const [waitingReturnInquiry, setWaitingReturnInquiry] = useState<Inquiry | null>(null);
  const [returnedFromZaloInquiry, setReturnedFromZaloInquiry] = useState<Inquiry | null>(null);

  useEffect(() => {
    if (!waitingReturnInquiry) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setReturnedFromZaloInquiry(waitingReturnInquiry);
        setWaitingReturnInquiry(null);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [waitingReturnInquiry]);

  const groupedOverdueItems = useMemo(
    () => groupDueItemsByApartment(dashboard.overdueItems),
    [dashboard.overdueItems]
  );
  const groupedDue7Items = useMemo(
    () => groupDueItemsByApartment(dashboard.due7Items),
    [dashboard.due7Items]
  );
  const groupedDue30Items = useMemo(
    () => groupDueItemsByApartment(dashboard.due30Items),
    [dashboard.due30Items]
  );
  const groupedLongOverdueItems = useMemo(
    () => groupDueItemsByApartment(dashboard.longOverdueItems),
    [dashboard.longOverdueItems]
  );
  const groupedNeedOwnerItems = useMemo(
    () => groupDueItemsByApartment(dashboard.needOwnerContactItems),
    [dashboard.needOwnerContactItems]
  );

  const currentDueList =
    dueTab === 'qua_han'
      ? groupedOverdueItems
      : dueTab === 'trong_7_ngay'
        ? groupedDue7Items
        : groupedDue30Items;

  const batchQueue = useMemo(
    () => [
      ...dashboard.overdueItems,
      ...dashboard.due7Items,
      ...dashboard.needOwnerContactItems,
    ],
    [dashboard.overdueItems, dashboard.due7Items, dashboard.needOwnerContactItems]
  );

  const isEmptyDB = apartments.length === 0 && jobs.length === 0;
  const invSnapshot = useMemo(
    () =>
      computeInventorySnapshot({
        materials,
        stockMovements,
        stockAudits,
        inventory,
        jobs,
        packages,
        settings,
        todayISO: today,
      }),
    [materials, stockMovements, stockAudits, inventory, jobs, packages, settings, today]
  );
  const tdsAlerts = useMemo(
    () =>
      getMachinesNeedingRoCheck({
        machines,
        apartments,
        contacts,
        jobs,
        settings,
      }),
    [machines, apartments, contacts, jobs, settings]
  );
  const functionalLowAlerts = useMemo(
    () =>
      getMachinesNeedingFunctionalCheck({
        machines,
        apartments,
        contacts,
        jobs,
        settings,
      }),
    [machines, apartments, contacts, jobs, settings]
  );

  const [showAllRecentDone, setShowAllRecentDone] = useState(false);

  const recentlyCompleted = useMemo(
    () =>
      getRecentlyCompletedJobs({
        jobs,
        apartments,
        contacts,
        todayISO: today,
        daysWindow: 7,
      }),
    [jobs, apartments, contacts, today]
  );

  const morningBriefing = useMemo(
    () =>
      computeMorningBriefing({
        todayISO: today,
        apartments,
        machines,
        contacts,
        jobs,
        inquiries,
        materials,
        packages,
        stockMovements,
        stockAudits,
        inventory,
        referrers,
        reminderCycles,
        aiPeriodicRuns,
        settings,
      }),
    [today, apartments, machines, contacts, jobs, materials, packages, stockMovements, stockAudits, inventory, referrers, reminderCycles, aiPeriodicRuns, settings]
  );
  const showMonthlyAuditReminder = !isEmptyDB && morningBriefing.auditReminder.show;

  async function handleSnoozeAuditReminder() {
    const { snoozeMonthlyAuditReminderOneDay } = await import('../utils/inventoryActions');
    const until = await snoozeMonthlyAuditReminderOneDay(today);
    onNotify(`Đã hoãn nhắc kiểm kho đến ngày ${formatDateVN(until)}.`);
  }
  const backupDue =
    !isEmptyDB &&
    isBackupReminderDue({
      lastBackupAt: settings.lastBackupAt,
      lastDriveBackupAt: settings.lastDriveBackupAt,
      backupRemindDays: settings.backupRemindDays,
    });

  async function handleEmptyGoogleSignIn(forceRedirect = false) {
    if (googleSigningIn) return;
    setGoogleSigningIn(true);
    try {
      const { signInAndEnableSync } = await import('../utils/syncEngine');
      const res = await signInAndEnableSync({ forceRedirect });
      if (res.redirected) {
        onNotify('Đang chuyển sang trang đăng nhập Google...');
      } else if (res.ok) {
        onNotify('Đã đăng nhập Google và đang tải dữ liệu về máy!');
      } else if (res.error) {
        onNotify(res.error.friendlyMessage);
      }
    } finally {
      setGoogleSigningIn(false);
    }
  }

  async function handleTodayBackupNow() {
    if (backupBusy) return;
    setBackupBusy(true);
    try {
      const { performBackupNow } = await import('../utils/driveBackup');
      const res = await performBackupNow({ includePhotos: false });
      if (res.mode !== 'cancelled' && res.mode !== 'redirected') {
        setTodayBackupResult(res);
      }
      onNotify(res.message);
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleQuickCopy(item: EnrichedDueItem) {
    const { message } = composeMessageForDueItem({
      item,
      templates,
      packages,
      materials,
    });
    const ok = await copyToClipboard(message);
    onNotify(ok ? 'Đã chép tin nhắn mẫu!' : 'Không thể sao chép tin nhắn.');
  }

  async function handleMarkReminded(item: EnrichedDueItem) {
    const { markReminderSent } = await import('../utils/reminderActions');
    const targets = item.mergedCoreItems ?? [item];
    let maxCount = 0;
    for (const t of targets) {
      const c = await markReminderSent(t, today);
      if (c > maxCount) maxCount = c;
    }
    onNotify(
      maxCount >= 2
        ? 'Đã ghi "Đã nhắc lần 2" — nếu 7 ngày không phản hồi sẽ tự dừng.'
        : `Đã ghi "Đã nhắc lần 1" — ẩn ${settings.reminderFollowUpDays} ngày.`
    );
  }

  async function handleSnooze(item: EnrichedDueItem, days: number) {
    const { snoozeReminder } = await import('../utils/reminderActions');
    const targets = item.mergedCoreItems ?? [item];
    let until = today;
    for (const t of targets) {
      until = await snoozeReminder(t, days, today);
    }
    setSnoozeTargetId(null);
    onNotify(`Đã hoãn nhắc đến ${formatDateVN(until)}.`);
  }

  async function handleNoNeed(item: EnrichedDueItem) {
    const coreLabel = item.mergedReasonLabel || CORE_GROUP_LABELS[item.coreGroup];
    const ok = window.confirm(
      `Dừng nhắc đợt này cho ${item.apartment.normalizedUnitCode || item.apartment.detailAddress || item.contact?.name || 'máy này'} (${coreLabel})?`
    );
    if (!ok) return;
    const { stopReminderNoNeed } = await import('../utils/reminderActions');
    const targets = item.mergedCoreItems ?? [item];
    for (const t of targets) {
      await stopReminderNoNeed(t, today);
    }
    onNotify('Đã chuyển vào danh sách "Đã dừng nhắc".');
  }

  async function handleReopen(cycleId: string) {
    const { reopenStoppedReminder } = await import('../utils/reminderActions');
    await reopenStoppedReminder(cycleId);
    onNotify('Đã mở lại nhắc cho đợt này.');
  }

  function renderDueCard(item: EnrichedDueItem, accent: 'default' | 'owner' = 'default') {
    const aptLabel =
      item.apartment.normalizedUnitCode ||
      item.apartment.unitCode ||
      item.apartment.detailAddress ||
      item.apartment.project;
    const mapsUrl = buildGoogleMapsUrl(item.apartment);
    const isSecondRemind = item.stage === 'can_nhac_2';
    const showSnoozeMenu = snoozeTargetId === item.cycleId;

    return (
      <div
        key={item.cycleId}
        className={`rounded-3xl border bg-white p-4 shadow-xs space-y-3 ${
          accent === 'owner'
            ? 'border-violet-200 ring-1 ring-violet-100'
            : isSecondRemind
              ? 'border-rose-300 ring-1 ring-rose-100'
              : 'border-slate-200'
        }`}
      >
        {/* Dòng 1: Mã căn, Dự án, Vai trò, Nhãn Nhắc lần 2 */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-lg bg-sky-100 px-2.5 py-0.5 text-sm font-extrabold text-sky-900">
                {aptLabel}
              </span>
              {item.apartment.project && aptLabel !== item.apartment.project && (
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                  {item.apartment.project}
                </span>
              )}
              <span
                className={`rounded-lg px-2 py-0.5 text-xs font-bold ${
                  item.effectiveRole === 'chu_nha'
                    ? 'bg-emerald-100 text-emerald-800'
                    : item.effectiveRole === 'khach_thue'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-slate-100 text-slate-500'
                }`}
              >
                {ROLE_LABELS[item.effectiveRole]}
              </span>
              {isSecondRemind && (
                <span className="rounded-lg bg-rose-600 px-2 py-0.5 text-xs font-extrabold text-white">
                  Nhắc lần 2
                </span>
              )}
            </div>

            <div className="mt-1.5 flex items-center gap-2">
              <span className="truncate text-base font-bold text-slate-900">
                {item.contact?.name || 'Khách chưa rõ tên'}
              </span>
              {accent === 'owner' && !item.ownerContact && (
                <span className="shrink-0 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-800">
                  Chưa lưu riêng SĐT chủ
                </span>
              )}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {item.machine.brand}
              {item.machine.model ? ` ${item.machine.model}` : ''}
              {item.contact?.phone
                ? ` • ${item.contact.phone}`
                : item.contact?.zaloName
                  ? ` • Zalo: ${item.contact.zaloName}`
                  : ''}
            </div>
          </div>
        </div>

        {/* Dòng 2: Nhóm lõi & Quá hạn / Còn N ngày */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2 text-xs font-bold ${
            item.bucket === 'qua_han'
              ? 'bg-rose-50 text-rose-800'
              : item.bucket === 'trong_7_ngay'
                ? 'bg-amber-50 text-amber-900'
                : 'bg-sky-50 text-sky-900'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <span>{item.mergedReasonLabel || CORE_GROUP_LABELS[item.coreGroup]}</span>
            {item.isEstimated && (
              <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold">
                ước tính
              </span>
            )}
          </div>
          <span>{formatOverdueLabel(item)}</span>
        </div>

        {/* Dòng 3: Nút một chạm (Nhắn 2 chạm / Chép tin / Gọi / Bản đồ) */}
        <div className="grid grid-cols-4 gap-1.5">
          <button
            type="button"
            onClick={() => setMessageTarget({ dueItem: item })}
            className="flex h-11 flex-col items-center justify-center rounded-xl bg-sky-600 text-[11px] font-bold text-white active:bg-sky-700"
          >
            <MessageCircle className="h-4 w-4" />
            <span>Nhắn</span>
          </button>

          <button
            type="button"
            onClick={() => handleQuickCopy(item)}
            className="flex h-11 flex-col items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-[11px] font-bold text-sky-800 active:bg-sky-100"
          >
            <Copy className="h-4 w-4" />
            <span>Chép tin</span>
          </button>

          {item.contact?.phone ? (
            <a
              href={`tel:${item.contact.phone}`}
              className="flex h-11 flex-col items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-[11px] font-bold text-emerald-800 active:bg-emerald-100"
            >
              <Phone className="h-4 w-4" />
              <span>Gọi</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => onNotify('Khách này chưa lưu SĐT — dùng nút Nhắn (Zalo) nhé!')}
              className="flex h-11 flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-400"
            >
              <Phone className="h-4 w-4" />
              <span>Chưa SĐT</span>
            </button>
          )}

          <a
            href={mapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-11 flex-col items-center justify-center rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-700 active:bg-slate-50"
          >
            <MapPin className="h-4 w-4 text-rose-500" />
            <span>Bản đồ</span>
          </a>
        </div>

        {/* Dòng 4: Hành động quy trình nhắc */}
        <div className="grid grid-cols-4 gap-1.5 border-t border-slate-100 pt-2.5">
          <button
            type="button"
            onClick={() => handleMarkReminded(item)}
            className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-50 px-1.5 text-[11px] font-bold text-emerald-800 border border-emerald-200 active:bg-emerald-100"
          >
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>Đã nhắc</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onOpenQuickJob({
                apartmentId: item.apartmentId,
                machineId: item.machineId,
                contactId: item.contact?.id,
                coreGroup: item.coreGroup,
                status: 'hen',
              })
            }
            className="flex min-h-11 items-center justify-center rounded-xl bg-sky-50 px-1.5 text-[11px] font-bold text-sky-800 border border-sky-200 active:bg-sky-100"
          >
            Đã hẹn
          </button>

          <button
            type="button"
            onClick={() => setSnoozeTargetId(showSnoozeMenu ? null : item.cycleId)}
            className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-slate-50 px-1.5 text-[11px] font-bold text-slate-700 border border-slate-200 active:bg-slate-100"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>Hoãn</span>
          </button>

          <button
            type="button"
            onClick={() => handleNoNeed(item)}
            className="flex min-h-11 items-center justify-center rounded-xl bg-slate-50 px-1 text-[11px] font-semibold text-slate-500 border border-slate-200 active:bg-slate-100"
          >
            Không cần
          </button>
        </div>

        {/* Tùy chọn Hoãn 1 tuần / 1 tháng */}
        {showSnoozeMenu && (
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-50 p-2 border border-slate-200">
            <button
              type="button"
              onClick={() => handleSnooze(item, 7)}
              className="min-h-11 rounded-xl bg-white text-xs font-bold text-slate-800 border border-slate-200 active:bg-sky-50"
            >
              Hoãn 1 tuần (7 ngày)
            </button>
            <button
              type="button"
              onClick={() => handleSnooze(item, 30)}
              className="min-h-11 rounded-xl bg-white text-xs font-bold text-slate-800 border border-slate-200 active:bg-sky-50"
            >
              Hoãn 1 tháng (30 ngày)
            </button>
          </div>
        )}
      </div>
    );
  }

  function renderJobCard(job: Job, badgeText: string, badgeColor: string) {
    const apt = aptMap.get(job.apartmentId);
    const contact = contactMap.get(job.contactId);
    const aptLabel =
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || apt?.project || 'Chưa rõ căn';
    const mapsUrl = apt ? buildGoogleMapsUrl(apt) : undefined;

    return (
      <div
        key={job.id}
        className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onOpenQuickJob({ jobId: job.id })}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded-lg px-2 py-0.5 text-xs font-extrabold ${badgeColor}`}>
                {badgeText}
              </span>
              <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900">
                {aptLabel}
              </span>
              {apt?.project && aptLabel !== apt.project && (
                <span className="text-xs text-slate-500">{apt.project}</span>
              )}
            </div>
            <div className="mt-1.5 text-base font-bold text-slate-900">
              {contact?.name || 'Khách hàng'}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {job.scheduledDate
                ? `Hẹn: ${job.scheduledTime ? `${job.scheduledTime} • ` : ''}${formatDateVN(job.scheduledDate)}`
                : `Liên hệ: ${formatDateVN(job.contactDate)}`}
              {job.collectedAmount > 0 ? ` • ${formatMoney(job.collectedAmount)}` : job.quotedPrice ? ` • Báo giá ${formatMoney(job.quotedPrice)}` : ''}
            </div>
            {job.notes && (
              <p className="mt-1 line-clamp-2 text-xs text-slate-600">{job.notes}</p>
            )}
          </button>
          {job.status === 'hen' && (
            <button
              type="button"
              onClick={() => handleAddToCalendar(job)}
              className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-bold text-sky-800 active:bg-sky-100"
              title="Thêm vào lịch điện thoại"
            >
              <CalendarPlus className="h-3.5 w-3.5" />
              Lịch
            </button>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          <button
            type="button"
            onClick={() =>
              setMessageTarget({
                contact,
                apartment: apt,
                subtitle: `${aptLabel} • ${STATUS_LABELS[job.status]}`,
                initialMessage:
                  job.status === 'hen'
                    ? composeAppointmentConfirmMessage({
                        contact,
                        apartment: apt,
                        scheduledDate: job.scheduledDate,
                        scheduledTime: job.scheduledTime,
                        templates,
                      })
                    : `Chào anh/chị ${contact?.name || ''}, em bên dịch vụ máy lọc nước nhắn hỏi thăm căn ${aptLabel} ạ.`,
              })
            }
            className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-sky-600 text-xs font-bold text-white"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Nhắn
          </button>

          {contact?.phone ? (
            <a
              href={`tel:${contact.phone}`}
              className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800"
            >
              <Phone className="h-3.5 w-3.5" />
              Gọi
            </a>
          ) : (
            <button
              type="button"
              onClick={() => onOpenQuickJob({ jobId: job.id })}
              className="flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500"
            >
              Sửa
            </button>
          )}

          {mapsUrl ? (
            <a
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700"
            >
              <MapPin className="h-3.5 w-3.5 text-rose-500" />
              Bản đồ
            </a>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={() => onOpenQuickJob({ jobId: job.id })}
            className="flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
          >
            Cập nhật
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-6">
      {/* THẺ ĐỎ ĐẦU MÀN HÔM NAY: SẮP ĐẾN HẸN (còn ≤ 6 tiếng tới giờ hẹn) */}
      {upcomingSoon.length > 0 && (
        <section className="rounded-3xl border-2 border-rose-500 bg-rose-600 p-4 text-white shadow-lg space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BellRing className="h-5 w-5 animate-pulse" />
              <h2 className="text-base font-black">Sắp đến hẹn ({upcomingSoon.length})</h2>
            </div>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="min-h-11 rounded-xl bg-white/20 px-3 py-2 text-xs font-extrabold text-white active:bg-white/30"
            >
              Xem Lịch
            </button>
          </div>

          <div className="space-y-2.5">
            {upcomingSoon.map((up) => {
              const apt = aptMap.get(up.job.apartmentId);
              const contact = contactMap.get(up.job.contactId);
              const unitLabel = getApartmentShortLabel(apt);
              const phone = normalizePhoneVN(contact?.phone);
              const mapsUrl = apt ? buildGoogleMapsUrl(apt) : undefined;
              const serviceText =
                up.job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi lọc';

              return (
                <div
                  key={up.job.id}
                  className="rounded-2xl bg-white p-3 text-slate-900 shadow-xs space-y-2.5"
                >
                  <button
                    type="button"
                    onClick={() => onOpenQuickJob({ jobId: up.job.id })}
                    className="w-full text-left"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-xs font-black text-rose-800">
                        {up.scheduledTime} • {formatCountdownVN(up.minutesUntilStart)}
                      </span>
                      <span className="text-xs font-bold text-slate-500">
                        {formatDateVN(up.scheduledDate)}
                      </span>
                    </div>
                    <div className="mt-1 text-base font-extrabold text-slate-900">
                      {unitLabel} • {contact?.name || 'Khách hàng'}
                    </div>
                    <div className="text-xs text-slate-600">
                      {apt?.project} • {serviceText}
                      {up.job.collectedAmount > 0 ? ` • ${formatMoney(up.job.collectedAmount)}` : ''}
                    </div>
                  </button>

                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setMessageTarget({
                          contact,
                          apartment: apt,
                          subtitle: `Xác nhận hẹn ${up.scheduledTime} • ${unitLabel}`,
                          initialMessage: composeAppointmentConfirmMessage({
                            contact,
                            apartment: apt,
                            scheduledDate: up.scheduledDate,
                            scheduledTime: up.scheduledTime,
                            templates,
                          }),
                        })
                      }
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-rose-600 text-xs font-extrabold text-white active:bg-rose-700"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Xác nhận
                    </button>

                    {mapsUrl ? (
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700"
                      >
                        <MapPin className="h-3.5 w-3.5 text-rose-500" />
                        Bản đồ
                      </a>
                    ) : (
                      <span />
                    )}

                    {phone ? (
                      <a
                        href={`tel:${phone}`}
                        className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-extrabold text-emerald-800"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Gọi
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAddToCalendar(up.job)}
                        className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-sky-200 bg-sky-50 text-xs font-bold text-sky-800"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" />
                        Lịch
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Bản tin buổi sáng đầu màn Hôm nay (Chặng 6C — gập/mở được, số liệu 100% offline) */}
      {!isEmptyDB && (
        <MorningBriefingCard
          briefing={morningBriefing}
          settings={settings}
          onOpenSchedule={onOpenSchedule}
          onOpenPackingList={onOpenPackingList}
          onOpenCareList={onOpenCareList}
          onOpenInquiries={onOpenInquiries}
          onOpenReceivables={onOpenReceivables}
          onOpenInventory={() => onOpenInventory('stock')}
          onOpenInventoryAudit={() => onOpenInventory('audit')}
          onSnoozeAuditReminder={() => void handleSnoozeAuditReminder()}
          onOpenReferrers={onOpenReferrers}
          onOpenStats={onOpenStats}
          onScrollToDue={() => {
            document.getElementById('today-due-section')?.scrollIntoView({ behavior: 'smooth' });
          }}
          onNotify={onNotify}
        />
      )}

      {/* Nút nhập nhanh + Khách hỏi giá ≤ 15 giây & mở Sổ khách hỏi giá (Chặng 6E-1) */}
      {(onQuickAddInquiry || onOpenInquiries) && (
        <div className="grid grid-cols-2 gap-2">
          {onQuickAddInquiry && (
            <button
              type="button"
              onClick={() => onQuickAddInquiry()}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-amber-500 px-3 text-xs font-extrabold text-white shadow-xs active:bg-amber-600"
            >
              <Plus className="h-4 w-4" />
              + Khách hỏi giá
            </button>
          )}
          {onOpenInquiries && (
            <button
              type="button"
              onClick={onOpenInquiries}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-amber-200 bg-amber-50 px-3 text-xs font-extrabold text-amber-900 active:bg-amber-100"
            >
              <MessageCircle className="h-4 w-4 text-amber-700" />
              Sổ hỏi giá ({dashboard.dueInquiries.length} đến hạn)
            </button>
          )}
        </div>
      )}

      {/* Thanh hỏi nhanh khi quay lại app từ Zalo sau khi nhắn khách hỏi giá */}
      {returnedFromZaloInquiry && (
        <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-3 shadow-sm space-y-2">
          <div className="text-xs font-extrabold text-emerald-950">
            Vừa nhắn Zalo cho <strong>{returnedFromZaloInquiry.customerName}</strong> — khách đã trả lời chưa?
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={async () => {
                await markInquiryRepliedInDb(returnedFromZaloInquiry.id);
                onNotify(`Đã đặt lại lịch nhắc cho ${returnedFromZaloInquiry.customerName} từ hôm nay!`);
                setReturnedFromZaloInquiry(null);
              }}
              className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
            >
              <CheckCircle2 className="h-4 w-4" />
              Khách đã trả lời
            </button>
            <button
              type="button"
              onClick={() => setReturnedFromZaloInquiry(null)}
              className="flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700"
            >
              Chưa trả lời
            </button>
          </div>
        </div>
      )}

      {/* Thẻ "📣 Đề xuất đăng bài hôm nay" ngay dưới Bản tin buổi sáng (Chặng 6D) */}
      {!isEmptyDB && onOpenSocialGroups && (
        <Suspense fallback={null}>
          <TodaySocialProposalCard
            onOpenSocialGroups={onOpenSocialGroups}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* Nếu chưa có dữ liệu khách nào -> ưu tiên Đăng nhập Google để tải dữ liệu từ Drive */}
      {isEmptyDB && (
        <div className="space-y-2.5">
          <div className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-5 text-white shadow-md space-y-3.5">
            <h2 className="text-lg font-extrabold">Đăng nhập Google để tải dữ liệu</h2>
            <p className="text-sm text-sky-100 leading-relaxed">
              Nếu bạn đã dùng app trên điện thoại khác, hãy đăng nhập cùng tài khoản Google để tự động tải toàn bộ danh sách khách, căn hộ và lịch thay lõi về máy này.
            </p>
            <button
              type="button"
              disabled={googleSigningIn}
              onClick={() => void handleEmptyGoogleSignIn(false)}
              className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-white text-sm font-extrabold text-sky-700 shadow-sm active:bg-sky-50 disabled:opacity-60"
            >
              <LogIn className="h-5 w-5" />
              {googleSigningIn ? 'Đang mở Google...' : 'Đăng nhập Google để tải dữ liệu'}
            </button>
            <button
              type="button"
              disabled={googleSigningIn}
              onClick={() => void handleEmptyGoogleSignIn(true)}
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-white/15 text-xs font-bold text-white active:bg-white/25"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Hoặc đăng nhập bằng chuyển trang (nếu bị chặn popup)
            </button>
          </div>

          <div className="text-center">
            <button
              type="button"
              onClick={onOpenExcelImport}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-500 underline decoration-slate-300 underline-offset-2 active:text-sky-700"
            >
              Chưa có dữ liệu ở đâu? → Nhập từ Excel
            </button>
          </div>
        </div>
      )}

      {/* Thẻ nhắc Sao lưu định kỳ trên màn Hôm nay */}
      {(backupDue || todayBackupResult) && (
        <section
          className={`rounded-3xl border p-4 shadow-xs space-y-2.5 ${
            todayBackupResult?.ok && todayBackupResult.mode === 'drive'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : 'border-amber-200 bg-amber-50 text-amber-950'
          }`}
        >
          {todayBackupResult?.ok && todayBackupResult.mode === 'drive' ? (
            <>
              <div className="text-sm font-extrabold text-emerald-900">
                Đã lưu lên Drive lúc {formatDateTimeVN(todayBackupResult.uploadedAt)}
              </div>
              {todayBackupResult.folderUrl && (
                <a
                  href={todayBackupResult.folderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white active:bg-emerald-700"
                >
                  <FolderOpen className="h-4 w-4" />
                  Mở thư mục trên Drive
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </>
          ) : (
            <>
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-extrabold text-amber-950">
                    Nên sao lưu dữ liệu lên Google Drive
                  </div>
                  <p className="mt-0.5 text-xs text-amber-900 leading-relaxed">
                    {todayBackupResult?.mode === 'local'
                      ? todayBackupResult.message
                      : `Sao lưu gần nhất: ${formatDateTimeVN(settings.lastDriveBackupAt || settings.lastBackupAt)}. Bấm 1 chạm để lưu bản an toàn lên thư mục Google Drive của bạn.`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleTodayBackupNow()}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-amber-600 text-xs font-extrabold text-white shadow-xs active:bg-amber-700 disabled:opacity-60"
              >
                <CloudUpload className="h-4 w-4" />
                {backupBusy ? 'Đang sao lưu...' : 'Sao lưu ngay'}
              </button>
            </>
          )}
        </section>
      )}

      {/* Thẻ cảnh báo Kho vật tư sắp hết / hết hàng / tồn âm */}
      {!isEmptyDB && invSnapshot.lowOrOutItems.length > 0 && (
        <section className="rounded-3xl border border-amber-300 bg-amber-50 p-4 shadow-xs space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
                <Boxes className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-amber-950">
                  Kho sắp hết / hết hàng ({invSnapshot.lowOrOutItems.length} loại)
                </h2>
                <p className="text-[11px] text-amber-900">
                  {invSnapshot.negativeItems.length > 0
                    ? `Có ${invSnapshot.negativeItems.length} loại tồn âm • Cần nhập bổ sung`
                    : 'Nên nhập thêm để không thiếu lõi khi đi làm'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-1 rounded-2xl bg-white/80 p-2.5 text-xs">
            {invSnapshot.lowOrOutItems.slice(0, 4).map((it) => (
              <div key={it.material.id} className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-slate-800">{it.material.name}</span>
                <span
                  className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-extrabold ${
                    it.stockQty <= 0
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {it.stockQty < 0
                    ? `Âm ${it.stockQty}`
                    : it.stockQty === 0
                      ? 'Hết hàng'
                      : `Còn ${it.stockQty} ${it.unit}`}
                </span>
              </div>
            ))}
            {invSnapshot.lowOrOutItems.length > 4 && (
              <div className="pt-0.5 text-[11px] font-bold text-amber-800">
                + {invSnapshot.lowOrOutItems.length - 4} vật tư khác...
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onOpenInventory('stock')}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-amber-600 text-xs font-extrabold text-white active:bg-amber-700"
            >
              <Boxes className="h-4 w-4" />
              Mở Kho vật tư
            </button>
            <button
              type="button"
              onClick={async () => {
                const ok = await copyToClipboard(buildPurchaseListText(invSnapshot.lowOrOutItems));
                onNotify(
                  ok
                    ? 'Đã chép Danh sách đi mua — dán gửi Zalo nhà cung cấp nhé!'
                    : 'Không thể sao chép.'
                );
              }}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-white text-xs font-extrabold text-amber-900 active:bg-amber-100"
            >
              <Copy className="h-3.5 w-3.5" />
              Chép DS đi mua
            </button>
          </div>
        </section>
      )}

      {/* Nhắc kiểm kho đầu tháng / Chưa có mốc kiểm kho (Chặng 6C.3) */}
      {showMonthlyAuditReminder && (
        <section
          className={`rounded-3xl border p-4 shadow-xs space-y-2.5 ${
            morningBriefing.auditReminder.kind === 'no_baseline'
              ? 'border-amber-300 bg-amber-50'
              : 'border-violet-200 bg-violet-50'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <ClipboardCheck
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                morningBriefing.auditReminder.kind === 'no_baseline'
                  ? 'text-amber-600'
                  : 'text-violet-600'
              }`}
            />
            <div>
              <div
                className={`text-sm font-extrabold ${
                  morningBriefing.auditReminder.kind === 'no_baseline'
                    ? 'text-amber-950'
                    : 'text-violet-950'
                }`}
              >
                {morningBriefing.auditReminder.title}
              </div>
              <p
                className={`mt-0.5 text-xs ${
                  morningBriefing.auditReminder.kind === 'no_baseline'
                    ? 'text-amber-900'
                    : 'text-violet-900'
                }`}
              >
                {morningBriefing.auditReminder.subtitle}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onOpenInventory('audit')}
              className="h-10 rounded-xl bg-violet-600 text-xs font-extrabold text-white active:bg-violet-700"
            >
              Kiểm kho ngay
            </button>
            <button
              type="button"
              onClick={() => void handleSnoozeAuditReminder()}
              className="h-10 rounded-xl border border-violet-200 bg-white text-xs font-bold text-violet-800 active:bg-violet-100"
            >
              Hoãn 1 ngày
            </button>
          </div>
        </section>
      )}

      {/* Thanh công cụ Hiện trường & Chăm sóc (Chặng 6B + 6C) */}
      {!isEmptyDB && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onOpenPackingList}
            className="flex items-center justify-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-extrabold text-emerald-800 shadow-xs active:bg-emerald-100"
          >
            <Backpack className="h-4 w-4 shrink-0 text-emerald-600" />
            Đồ cần mang hôm nay
          </button>
          <button
            type="button"
            onClick={() => onOpenTroubleshooter()}
            className="flex items-center justify-center gap-1.5 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-extrabold text-amber-900 shadow-xs active:bg-amber-100"
          >
            <Wrench className="h-4 w-4 shrink-0 text-amber-600" />
            Chẩn đoán sự cố
          </button>
          <button
            type="button"
            onClick={onOpenCareList}
            className="flex items-center justify-center gap-1.5 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-extrabold text-rose-800 shadow-xs active:bg-rose-100"
          >
            <HeartHandshake className="h-4 w-4 shrink-0 text-rose-600" />
            Nhắc chăm sóc lại
          </button>
          <button
            type="button"
            onClick={onOpenKnowledgeQa}
            className="flex items-center justify-center gap-1.5 rounded-2xl border border-sky-200 bg-sky-50 px-3 py-2.5 text-xs font-extrabold text-sky-900 shadow-xs active:bg-sky-100"
          >
            <BookOpen className="h-4 w-4 shrink-0 text-sky-600" />
            Hỏi Sổ tay (AI)
          </button>
        </div>
      )}

      {/* Cảnh báo TDS nước ra vượt ngưỡng / tăng nhanh — Nên kiểm tra màng RO (Chặng 6B) */}
      {!isEmptyDB && tdsAlerts.length > 0 && (
        <section className="rounded-3xl border border-cyan-300 bg-cyan-50 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-600 text-white">
              <Droplets className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-cyan-950">
                Nên kiểm tra màng RO ({tdsAlerts.length} máy)
              </h2>
              <p className="text-[11px] text-cyan-900">
                Nước sau lõi RO (&gt; {settings.tdsRoAlwaysPassThreshold ?? 20} ppm) vượt ngưỡng {settings.tdsMaxThreshold ?? 50} ppm, tỷ lệ loại bỏ dưới {settings.tdsMinRejectionPercent ?? 90}% hoặc tăng nhanh
              </p>
            </div>
          </div>
          <div className="space-y-1.5">
            {tdsAlerts.slice(0, 4).map((al) => (
              <div
                key={al.machine.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-cyan-200 bg-white px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-extrabold text-slate-900">
                    {al.apartment?.normalizedUnitCode || al.apartment?.unitCode || 'Căn hộ'} •{' '}
                    {[al.machine.brand, al.machine.model].filter(Boolean).join(' ') || 'Máy RO'}
                  </p>
                  <p className="text-[11px] text-cyan-800">{al.health.warningDetail}</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenQuickJob({
                      apartmentId: al.machine.apartmentId,
                      machineId: al.machine.id,
                      contactId: al.contact?.id,
                      serviceTypes: ['thay_loi', 'sua_chua'],
                      coreGroups: ['loi_ro'],
                      notes: `Kiểm tra màng RO (${al.health.warningDetail || ''})`,
                    })
                  }
                  className="min-h-11 shrink-0 rounded-xl bg-cyan-600 px-3 py-2 text-xs font-extrabold text-white active:bg-cyan-700"
                >
                  Tạo việc
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Cảnh báo Nước sau cụm lõi chức năng quá thấp (< 10 ppm) — Lõi chức năng (khoáng) có thể đã hết (Chặng 6D.1) */}
      {!isEmptyDB && functionalLowAlerts.length > 0 && (
        <section className="rounded-3xl border border-amber-300 bg-amber-50 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
              <Droplets className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-amber-950">
                Lõi chức năng (khoáng) có thể đã hết ({functionalLowAlerts.length} máy)
              </h2>
              <p className="text-[11px] text-amber-900">
                Nước sau cụm lõi chức năng dưới {settings.tdsFunctionalMinThreshold ?? 10} ppm — nên kiểm tra/thay
              </p>
            </div>
          </div>
          <div className="space-y-1.5">
            {functionalLowAlerts.slice(0, 4).map((al) => (
              <div
                key={al.machine.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-extrabold text-slate-900">
                    {al.apartment?.normalizedUnitCode || al.apartment?.unitCode || 'Căn hộ'} •{' '}
                    {[al.machine.brand, al.machine.model].filter(Boolean).join(' ') || 'Máy RO'}
                  </p>
                  <p className="text-[11px] text-amber-800">{al.health.functionalNoteDetail}</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenQuickJob({
                      apartmentId: al.machine.apartmentId,
                      machineId: al.machine.id,
                      contactId: al.contact?.id,
                      serviceTypes: ['thay_loi'],
                      coreGroups: ['cum_chuc_nang'],
                      notes: `Kiểm tra/thay cụm lõi chức năng (TDS sau chức năng ${al.health.latestFunctional?.tdsAfterFunctional ?? '?'} ppm)`,
                    })
                  }
                  className="min-h-11 shrink-0 rounded-xl bg-amber-500 px-3 py-2 text-xs font-extrabold text-white active:bg-amber-600"
                >
                  Tạo việc
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Mục "Vừa làm xong" (hôm nay + 7 ngày gần nhất, mới nhất ở trên — Chặng 6D.1) */}
      {!isEmptyDB && recentlyCompleted.length > 0 && (
        <section className="rounded-3xl border border-emerald-200 bg-white p-4 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Vừa làm xong ({recentlyCompleted.length})
                </h2>
                <p className="text-[11px] text-slate-500">Hôm nay &amp; 7 ngày gần nhất</p>
              </div>
            </div>
            {recentlyCompleted.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllRecentDone((v) => !v)}
                className="min-h-11 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-extrabold text-emerald-700"
              >
                {showAllRecentDone ? 'Thu gọn' : `Xem hết (${recentlyCompleted.length})`}
              </button>
            )}
          </div>

          <div className="space-y-2">
            {(showAllRecentDone ? recentlyCompleted : recentlyCompleted.slice(0, 4)).map((item) => {
              const isUnpaid =
                item.paymentStatus === 'chua_thu' || item.paymentStatus === 'thu_mot_phan';
              return (
                <div
                  key={item.job.id}
                  className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-2.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {item.isToday ? item.timeLabel : `${item.dateLabel} ${item.timeLabel}`}
                        </span>
                        <span className="truncate text-sm font-extrabold text-slate-900">
                          {item.unitLabel}
                        </span>
                        {item.projectLabel && (
                          <span className="truncate text-[11px] text-slate-500">
                            • {item.projectLabel}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                        <span className="font-semibold">{item.serviceLabel}</span>
                        <span>•</span>
                        <span className="font-extrabold text-slate-900">
                          {formatMoney(item.collectedAmount)}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            isUnpaid
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {item.paymentStatusLabel}
                        </span>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                        className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 active:bg-slate-100"
                      >
                        Mở việc
                      </button>
                      {onOpenApartment && item.job.apartmentId && (
                        <button
                          type="button"
                          onClick={() => onOpenApartment(item.job.apartmentId)}
                          className="min-h-11 rounded-xl bg-sky-600 px-3 py-2 text-xs font-extrabold text-white active:bg-sky-700"
                        >
                          Mở căn
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Tóm tắt nhanh & Nút Nhắc hàng loạt */}
      {!isEmptyDB && (
        <section id="today-due-section" className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-4 text-white shadow-md space-y-3">
          <div className="grid grid-cols-4 gap-1.5 text-center">
            <div className="rounded-2xl bg-white/15 px-1 py-2">
              <div className="text-xl font-extrabold">{dashboard.summary.overdueMachineCount}</div>
              <div className="text-[10px] font-semibold text-sky-100">Quá hạn</div>
            </div>
            <div className="rounded-2xl bg-white/15 px-1 py-2">
              <div className="text-xl font-extrabold">{dashboard.summary.due7MachineCount}</div>
              <div className="text-[10px] font-semibold text-sky-100">7 ngày</div>
            </div>
            <div className="rounded-2xl bg-white/15 px-1 py-2">
              <div className="text-xl font-extrabold">{dashboard.summary.due30MachineCount}</div>
              <div className="text-[10px] font-semibold text-sky-100">30 ngày</div>
            </div>
            <div className="rounded-2xl bg-white/15 px-1 py-2">
              <div className="text-xl font-extrabold">{dashboard.summary.needOwnerMachineCount}</div>
              <div className="text-[10px] font-semibold text-sky-100">LH Chủ nhà</div>
            </div>
          </div>

          {batchQueue.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBatchModal(true)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white text-sm font-extrabold text-sky-700 shadow-sm active:bg-sky-50"
            >
              <Play className="h-4 w-4 fill-sky-700" />
              Nhắc hàng loạt ({batchQueue.length} lượt cần nhắc)
            </button>
          )}
        </section>
      )}

      {/* PHẦN 1: LỊCH THI CÔNG HÔM NAY & NGÀY MAI */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
            <CalendarClock className="h-5 w-5 text-sky-600" />
            1. Lịch thi công hôm nay & ngày mai
          </h2>
          <button
            type="button"
            onClick={onOpenSchedule}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-sky-100 px-3 text-xs font-extrabold text-sky-800 active:bg-sky-200"
          >
            <CalendarDays className="h-4 w-4" />
            Lịch ({dashboard.scheduledToday.length + dashboard.scheduledTomorrow.length + dashboard.scheduledOther.length})
          </button>
        </div>

        {dashboard.scheduledToday.length === 0 && dashboard.scheduledTomorrow.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500">
            Không có lịch hẹn nào cho hôm nay ({formatDateVN(today)}) và ngày mai.
          </div>
        ) : (
          <div className="space-y-2.5">
            {dashboard.scheduledToday.map((j) =>
              renderJobCard(j, 'Hôm nay', 'bg-emerald-600 text-white')
            )}
            {dashboard.scheduledTomorrow.map((j) =>
              renderJobCard(j, 'Ngày mai', 'bg-sky-600 text-white')
            )}
          </div>
        )}

        {dashboard.scheduledOther.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setShowOtherScheduled((v) => !v)}
              className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700"
            >
              <span>Lịch hẹn khác / chưa ghi ngày ({dashboard.scheduledOther.length})</span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${showOtherScheduled ? 'rotate-180' : ''}`}
              />
            </button>
            {showOtherScheduled && (
              <div className="mt-2 space-y-2">
                {dashboard.scheduledOther.map((j) =>
                  renderJobCard(j, 'Đang hẹn', 'bg-amber-100 text-amber-900')
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* PHẦN 2: CẦN NHẮC THAY LÕI (QUÁ HẠN / 7 NGÀY / 30 NGÀY) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
            <AlertCircle className="h-5 w-5 text-rose-600" />
            2. Cần nhắc thay lõi
          </h2>
          <span className="text-xs font-semibold text-slate-500">
            {currentDueList.length} căn
          </span>
        </div>

        {/* 3 tab Quá hạn / 7 ngày / 30 ngày */}
        <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-200/70 p-1">
          {(
            [
              { key: 'qua_han', label: `Quá hạn (${groupedOverdueItems.length})` },
              { key: 'trong_7_ngay', label: `7 ngày (${groupedDue7Items.length})` },
              { key: 'trong_30_ngay', label: `30 ngày (${groupedDue30Items.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setDueTab(t.key);
                setVisibleLimit(20);
              }}
              className={`min-h-[42px] rounded-xl px-1 text-xs font-extrabold transition-all ${
                dueTab === t.key
                  ? t.key === 'qua_han'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {currentDueList.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-4 text-center text-sm text-slate-500">
            Không có máy nào trong mục này.
          </div>
        ) : (
          <div className="space-y-2.5">
            {currentDueList.slice(0, visibleLimit).map((item) => renderDueCard(item, 'default'))}
            {currentDueList.length > visibleLimit && (
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 30)}
                className="flex h-12 w-full items-center justify-center rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Xem thêm ({currentDueList.length - visibleLimit} mục còn lại)
              </button>
            )}
          </div>
        )}

        {/* Nhóm "Lâu không liên lạc" (> 12 tháng, thu gọn mặc định ở cuối danh sách nhắc, không tính vào số Đến hạn/Quá hạn) */}
        {groupedLongOverdueItems.length > 0 && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowLongOverdue((v) => !v)}
              className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-100/80 px-3.5 py-2.5 text-xs font-bold text-slate-700 active:bg-slate-200/70"
            >
              <span>Lâu không liên lạc ({groupedLongOverdueItems.length} căn)</span>
              <ChevronDown
                className={`h-4 w-4 text-slate-500 transition-transform ${showLongOverdue ? 'rotate-180' : ''}`}
              />
            </button>
            {showLongOverdue && (
              <div className="mt-2.5 space-y-2.5">
                {groupedLongOverdueItems.map((item) => renderDueCard(item, 'default'))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* PHẦN 3: CẦN LIÊN HỆ CHỦ NHÀ (CĂN KHÁCH THUÊ ĐẾN HẠN RO / CỤM CHỨC NĂNG) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
            <Home className="h-5 w-5 text-violet-600" />
            3. Cần liên hệ chủ nhà
          </h2>
          <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-extrabold text-violet-800">
            {groupedNeedOwnerItems.length}
          </span>
        </div>
        <p className="text-xs text-slate-500">
          Căn đang có khách thuê nhưng lõi RO hoặc Cụm chức năng 5-10 đã đến hạn / quá hạn.
        </p>

        {groupedNeedOwnerItems.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500">
            Hiện chưa có căn khách thuê nào đến hạn RO / Cụm chức năng.
          </div>
        ) : (
          <div className="space-y-2.5">
            {groupedNeedOwnerItems.map((item) => renderDueCard(item, 'owner'))}
          </div>
        )}
      </section>

      {/* PHẦN 4: ĐANG ĐỢI PHẢN HỒI (Chặng 6E-1: đọc khách hỏi giá đến hạn từ 1 nguồn duy nhất `dashboard.dueInquiries`) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
            <UserCheck className="h-5 w-5 text-amber-600" />
            4. Đang đợi phản hồi
          </h2>
          <div className="flex items-center gap-2">
            {onOpenInquiries && (
              <button
                type="button"
                onClick={onOpenInquiries}
                className="text-xs font-bold text-sky-700 underline"
              >
                Mở Sổ hỏi giá
              </button>
            )}
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-900">
              {dashboard.dueInquiries.length + dashboard.waitingReminderItems.length}
            </span>
          </div>
        </div>

        {dashboard.dueInquiries.length === 0 &&
        dashboard.waitingReminderItems.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500">
            Chưa có khách hỏi giá đến hạn nhắc hay đợt nhắc lõi đang chờ phản hồi.
          </div>
        ) : (
          <div className="space-y-2.5">
            {dashboard.dueInquiries.map((ev: EvaluatedInquiry) => {
              const inq = ev.inquiry;
              const step = ev.nextRemindStep ?? 1;
              const syntheticContact: Contact = {
                id: inq.sourceContactId || '',
                name: inq.customerName,
                phone: inq.phone,
                zaloName: inq.zaloName,
                source: inq.customerSource || 'khac',
                role: 'chua_ro',
                createdAt: inq.createdAt,
                updatedAt: inq.updatedAt,
              };
              const msg = composeInquiryReminderMessage({
                inquiry: inq,
                machineProducts,
                packages,
                step,
                businessName: settings.businessProfile?.displayName,
              });
              return (
                <div
                  key={inq.id}
                  className="rounded-3xl border border-amber-200 bg-white p-4 shadow-xs space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-extrabold text-amber-900">
                          Hỏi giá • Nhắc {step}/2
                        </span>
                        <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                          {INQUIRY_INTEREST_LABELS[inq.interestType]}
                        </span>
                      </div>
                      <div className="mt-1 text-base font-extrabold text-slate-900">
                        {inq.customerName}
                        {inq.phone ? (
                          <span className="ml-1.5 text-xs font-bold text-emerald-700">
                            • {inq.phone}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600">
                        {inq.interestLabel || INQUIRY_INTEREST_LABELS[inq.interestType]}
                        {inq.quotedPrice ? ` • Báo giá ${formatMoney(inq.quotedPrice)}` : ''}
                        {' • '}
                        {INQUIRY_STATUS_LABELS[inq.status]} ({formatDateVN(inq.lastContactDate)})
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setMessageTarget({
                          inquiry: inq,
                          contact: syntheticContact,
                          subtitle: `Khách hỏi giá • Nhắc ${step}/2`,
                          initialMessage: msg,
                        })
                      }
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-sky-600 px-2 text-xs font-extrabold text-white active:bg-sky-700"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Nhắn nhắc
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await markInquiryRepliedInDb(inq.id);
                        onNotify(`Đã đặt lại lịch nhắc cho ${inq.customerName} từ hôm nay!`);
                      }}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Đã trả lời
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const conv = buildConvertInquiryToJobPrefill({
                          inquiry: inq,
                          apartments,
                          contacts,
                          machineProducts,
                          packages,
                        });
                        if (conv.duplicateUnitWarning) onNotify(conv.duplicateUnitWarning);
                        onOpenQuickJob(conv.prefill);
                      }}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 text-xs font-extrabold text-white active:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Chốt
                    </button>
                  </div>
                </div>
              );
            })}

            {dashboard.waitingReminderItems.map((item) => {
              const aptLabel =
                item.apartment.normalizedUnitCode ||
                item.apartment.unitCode ||
                item.apartment.detailAddress ||
                item.apartment.project;
              return (
                <div
                  key={item.cycleId}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                        Đã nhắc lần {item.remindCount}
                      </span>
                      <span className="text-sm font-bold text-slate-900">{aptLabel}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-600">
                      {item.contact?.name} • {CORE_GROUP_LABELS[item.coreGroup]} • Nhắc ngày{' '}
                      {formatDateVN(item.lastRemindedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenQuickJob({
                        apartmentId: item.apartmentId,
                        machineId: item.machineId,
                        contactId: item.contact?.id,
                        coreGroup: item.coreGroup,
                        status: 'hen',
                      })
                    }
                    className="h-10 shrink-0 rounded-xl bg-sky-50 px-3 text-xs font-bold text-sky-800 border border-sky-200"
                  >
                    Tạo hẹn
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* PHẦN 5: NÚT XEM "ĐÃ DỪNG NHẮC" */}
      <section>
        <button
          type="button"
          onClick={() => setShowStoppedModal(true)}
          className="flex h-13 w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 shadow-xs active:bg-slate-50"
        >
          <span className="flex items-center gap-2.5">
            <BellOff className="h-5 w-5 text-slate-400" />
            Xem danh sách "Đã dừng nhắc"
          </span>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-extrabold text-slate-600">
            {dashboard.stoppedItems.length}
          </span>
        </button>
      </section>

      {/* Modal danh sách Đã dừng nhắc */}
      {showStoppedModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold text-slate-900">
                  Đã dừng nhắc ({dashboard.stoppedItems.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Chỉ dừng đợt hiện tại; đợt sau hoặc nhóm lõi khác vẫn nhắc bình thường.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStoppedModal(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5">
              {dashboard.stoppedItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  Chưa có máy nào bị dừng nhắc.
                </p>
              ) : (
                dashboard.stoppedItems.map((item) => {
                  const aptLabel =
                    item.apartment.normalizedUnitCode ||
                    item.apartment.unitCode ||
                    item.apartment.detailAddress ||
                    item.apartment.project;
                  const reasonText =
                    item.stoppedReason === 'khong_nhu_cau'
                      ? `Không có nhu cầu – ngày ${formatDateVN(item.stoppedAt)}`
                      : `Không phản hồi nhắc – ngày ${formatDateVN(item.stoppedAt)}`;
                  return (
                    <div
                      key={item.cycleId}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900">
                          {aptLabel} • {item.contact?.name || 'Khách'}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-600">
                          {CORE_GROUP_LABELS[item.coreGroup]} • {reasonText}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleReopen(item.cycleId)}
                        className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl border border-sky-200 bg-white px-3 text-xs font-bold text-sky-700 active:bg-sky-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Nhắc lại
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottom sheet Nhắn 2 chạm */}
      {messageTarget && (
        <Suspense fallback={null}>
          <MessageSheet
            dueItem={messageTarget.dueItem}
            contact={messageTarget.contact}
            apartment={messageTarget.apartment}
            titleSubtitle={messageTarget.subtitle}
            initialMessage={messageTarget.initialMessage}
            templates={templates}
            packages={packages}
            materials={materials}
            onClose={() => setMessageTarget(null)}
            onMarkedReminded={messageTarget.dueItem ? handleMarkReminded : undefined}
            onMessageDispatched={
              messageTarget.inquiry
                ? async () => {
                    const targetInq = messageTarget.inquiry!;
                    const res = await markInquiryRemindedInDb(targetInq.id);
                    setWaitingReturnInquiry(res.updated ?? targetInq);
                    onNotify(
                      `Đã ghi nhận nhắc lần ${res.updated?.remindCount ?? targetInq.remindCount + 1}/2 (hôm nay ${res.batchSentToday}/${res.batchLimit} tin).`
                    );
                  }
                : undefined
            }
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* Modal Nhắc hàng loạt */}
      {showBatchModal && (
        <Suspense fallback={null}>
          <BatchReminderModal
            queue={batchQueue}
            templates={templates}
            packages={packages}
            materials={materials}
            onClose={() => setShowBatchModal(false)}
            onNotify={onNotify}
          />
        </Suspense>
      )}
      {/* Nút AI nổi "Nói / Chụp / Dán" to, dễ bấm 1 tay trên màn Hôm nay (Chặng 6A) */}
      {(() => {
        const aiAvail =
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? { available: false, reason: 'Đang mất mạng — AI cần Internet' }
            : !settings?.apiKey?.trim()
              ? { available: false, reason: 'Chưa nhập khóa API Gemini (vào Thêm → Trợ lý AI)' }
              : { available: true };
        return (
          <button
            type="button"
            onClick={() => {
              if (!aiAvail.available && typeof navigator !== 'undefined' && !navigator.onLine) {
                onNotify('Đang mất mạng — AI cần Internet (các mục khác vẫn dùng offline bình thường).');
                return;
              }
              onOpenAiHub('voice');
            }}
            className={`fixed bottom-20 right-4 z-30 flex h-13 items-center gap-2 rounded-full px-4 text-xs font-extrabold shadow-xl transition active:scale-95 ${
              aiAvail.available
                ? 'bg-gradient-to-r from-violet-600 to-sky-600 text-white'
                : 'border border-slate-300 bg-slate-200/95 text-slate-500'
            }`}
            title={aiAvail.reason || 'Mở trợ lý AI Nói / Chụp / Dán'}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            <span>{aiAvail.available ? 'Nói / Chụp / Dán' : 'AI (chưa bật)'}</span>
          </button>
        );
      })()}
    </div>
  );
}
