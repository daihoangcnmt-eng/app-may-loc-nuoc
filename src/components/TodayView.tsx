import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Backpack,
  BellOff,
  BellRing,
  BookOpen,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  CloudUpload,
  Copy,
  LogIn,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Phone,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Apartment,
  Contact,
  Inquiry,
  InquiryRejectReason,
  Job,
} from '../types/models';
import {
  buildConvertInquiryToJobPrefill,
  composeInquiryReminderMessage,
  INQUIRY_REJECT_REASON_LABELS,
  type EvaluatedInquiry,
} from '../utils/inquiryEngine';
import {
  markInquiryRemindedInDb,
  markInquiryRepliedInDb,
  rejectInquiryInDb,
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
  formatDateVN,
  formatMoney,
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
import { isBackupReminderDue } from '../utils/driveBackupLogic';
import { getJobDepositAmount } from '../utils/paymentEngine';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from '../utils/tdsEngine';
import { getRecentlyCompletedJobs } from '../utils/apartmentLogic';
import { computeMorningBriefing } from '../utils/morningBriefingEngine';
import {
  buildTodayWorkQueue,
  type ApartmentWorkQueueItem,
  type InquiryWorkQueueItem,
} from '../utils/todayQueueEngine';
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
  candidateDuplicateApartmentId?: string;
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
  inspectionFindings?: string[];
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

type ActionSheetState =
  | { type: 'apartment'; item: ApartmentWorkQueueItem }
  | { type: 'inquiry'; item: InquiryWorkQueueItem }
  | { type: 'job'; job: Job };

const REJECTION_REASONS: InquiryRejectReason[] = [
  'gia_cao',
  'mua_cho_khac',
  'chua_can',
  'khac',
];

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
  onNotify,
}: TodayViewProps) {
  const apartments =
    useLiveQuery(() => db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const jobs =
    useLiveQuery(() => db.jobs.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const inquiries =
    useLiveQuery(() => db.inquiries.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ??
    [];
  const reminderCycles =
    useLiveQuery(() => db.reminderCycles.toArray().then((l) => l.filter((x) => !x.deleted)), []) ??
    [];
  const templates =
    useLiveQuery(() => db.templates.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.toArray().then((l) => l.filter((x) => !x.deleted)), []) ??
    [];
  const stockAudits =
    useLiveQuery(() => db.stockAudits.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const inventory =
    useLiveQuery(() => db.inventory.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const referrers =
    useLiveQuery(() => db.referrers.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const aiPeriodicRuns =
    useLiveQuery(() => db.aiPeriodicRuns.toArray().then((l) => l.filter((x) => !x.deleted)), []) ??
    [];
  const pendingProposals =
    useLiveQuery(() => db.socialProposals.where('status').equals('pending').toArray(), []) ?? [];
  const enabledSocialGroupsCount =
    useLiveQuery(() => db.socialGroups.filter((g) => !g.deleted && g.enabled).count(), []) ?? 0;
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

  const [showOtherScheduled, setShowOtherScheduled] = useState(false);
  const [showLongOverdue, setShowLongOverdue] = useState(false);
  const [showAllRecentDone, setShowAllRecentDone] = useState(false);
  const [showStoppedModal, setShowStoppedModal] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  const [actionSheet, setActionSheet] = useState<ActionSheetState | null>(null);
  const [sheetSnoozeOpen, setSheetSnoozeOpen] = useState(false);
  const [sheetRejectOpen, setSheetRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState<InquiryRejectReason>('gia_cao');
  const [rejectNote, setRejectNote] = useState('');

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

  const groupedLongOverdueItems = useMemo(
    () => groupDueItemsByApartment(dashboard.longOverdueItems),
    [dashboard.longOverdueItems]
  );

  const batchQueue = useMemo(
    () => [
      ...dashboard.overdueItems,
      ...dashboard.due7Items,
      ...dashboard.needOwnerContactItems,
    ],
    [dashboard.overdueItems, dashboard.due7Items, dashboard.needOwnerContactItems]
  );

  const isEmptyDB = apartments.length === 0 && jobs.length === 0;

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

  const workQueue = useMemo(
    () =>
      buildTodayWorkQueue({
        dashboard,
        roAlerts: tdsAlerts,
        functionalLowAlerts,
        limit: 10,
      }),
    [dashboard, tdsAlerts, functionalLowAlerts]
  );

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
    [
      today,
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
    ]
  );

  const socialPendingGroupsCount = useMemo(() => {
    if (pendingProposals.length === 0) return 0;
    const latest = [...pendingProposals].sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || '')
    )[0];
    return latest.items.filter((i) => i.status === 'pending').length;
  }, [pendingProposals]);

  const backupDue =
    !isEmptyDB &&
    isBackupReminderDue({
      lastBackupAt: settings.lastBackupAt,
      lastDriveBackupAt: settings.lastDriveBackupAt,
      backupRemindDays: settings.backupRemindDays,
    });

  function closeActionSheet() {
    setActionSheet(null);
    setSheetSnoozeOpen(false);
    setSheetRejectOpen(false);
    setRejectNote('');
  }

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
      onNotify(res.message);
    } finally {
      setBackupBusy(false);
    }
  }

  function buildApartmentFallbackMessage(item: ApartmentWorkQueueItem): string {
    const name = item.contact?.name || '';
    const aptCode =
      item.apartment.normalizedUnitCode || item.apartment.unitCode || item.apartment.project || '';
    if (item.tdsRoAlert) {
      return `Chào anh/chị ${name}, chỉ số TDS nước sau lõi RO máy lọc nước căn ${aptCode} đang cao (${item.tdsRoAlert.health.latestRo?.tdsAfterRo ?? '?'} ppm), em xin phép ghé kiểm tra màng RO giúp mình nhé ạ.`;
    }
    if (item.tdsFunctionalAlert) {
      return `Chào anh/chị ${name}, nước sau cụm lõi khoáng máy lọc nước căn ${aptCode} đang thấp (${item.tdsFunctionalAlert.health.latestFunctional?.tdsAfterFunctional ?? '?'} ppm), mình nên kiểm tra/thay lõi chức năng để bổ sung khoáng ạ.`;
    }
    return `Chào anh/chị ${name}, em bên dịch vụ máy lọc nước nhắn hỏi thăm máy lọc nước căn ${aptCode} ạ.`;
  }

  function handleOpenMessageForAptItem(item: ApartmentWorkQueueItem) {
    if (item.primaryDueItem) {
      setMessageTarget({ dueItem: item.primaryDueItem });
      return;
    }
    setMessageTarget({
      contact: item.contact,
      apartment: item.apartment,
      subtitle: item.title,
      initialMessage: buildApartmentFallbackMessage(item),
    });
  }

  async function handleQuickCopyAptItem(item: ApartmentWorkQueueItem) {
    let text = buildApartmentFallbackMessage(item);
    if (item.primaryDueItem) {
      text = composeMessageForDueItem({
        item: item.primaryDueItem,
        templates,
        packages,
        materials,
      }).message;
    }
    const ok = await copyToClipboard(text);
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
    closeActionSheet();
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
    closeActionSheet();
    onNotify('Đã chuyển vào danh sách "Đã dừng nhắc".');
  }

  async function handleReopen(cycleId: string) {
    const { reopenStoppedReminder } = await import('../utils/reminderActions');
    await reopenStoppedReminder(cycleId);
    onNotify('Đã mở lại nhắc cho đợt này.');
  }

  function handleOpenInquiryMessage(ev: EvaluatedInquiry) {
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
    setMessageTarget({
      inquiry: inq,
      contact: syntheticContact,
      subtitle: `Khách hỏi giá · Nhắc ${step}/2`,
      initialMessage: msg,
    });
  }

  function handleConvertInquiry(inq: Inquiry) {
    const conv = buildConvertInquiryToJobPrefill({
      inquiry: inq,
      apartments,
      contacts,
      machineProducts,
      packages,
    });
    if (conv.duplicateUnitWarning) onNotify(conv.duplicateUnitWarning);
    closeActionSheet();
    onOpenQuickJob(conv.prefill);
  }

  function openJobForAptQueueItem(item: ApartmentWorkQueueItem) {
    if (item.primaryDueItem) {
      onOpenQuickJob({
        apartmentId: item.primaryDueItem.apartmentId,
        machineId: item.primaryDueItem.machineId,
        contactId: item.primaryDueItem.contact?.id,
        coreGroup: item.primaryDueItem.coreGroup,
        status: 'hen',
      });
      return;
    }
    if (item.tdsRoAlert) {
      onOpenQuickJob({
        apartmentId: item.tdsRoAlert.machine.apartmentId,
        machineId: item.tdsRoAlert.machine.id,
        contactId: item.tdsRoAlert.contact?.id,
        serviceTypes: ['thay_loi', 'sua_chua'],
        coreGroups: ['loi_ro'],
        status: 'hen',
        notes: `Kiểm tra màng RO (${item.tdsRoAlert.health.warningDetail || ''})`,
      });
      return;
    }
    if (item.tdsFunctionalAlert) {
      onOpenQuickJob({
        apartmentId: item.tdsFunctionalAlert.machine.apartmentId,
        machineId: item.tdsFunctionalAlert.machine.id,
        contactId: item.tdsFunctionalAlert.contact?.id,
        serviceTypes: ['thay_loi'],
        coreGroups: ['cum_chuc_nang'],
        status: 'hen',
        notes: `Kiểm tra/thay cụm lõi chức năng (TDS ${item.tdsFunctionalAlert.health.latestFunctional?.tdsAfterFunctional ?? '?'} ppm)`,
      });
      return;
    }
    onOpenQuickJob({ apartmentId: item.apartmentId, contactId: item.contact?.id, status: 'hen' });
  }

  function renderScheduleCard(job: Job, badgeText: string, badgeClass: string) {
    const apt = aptMap.get(job.apartmentId);
    const contact = contactMap.get(job.contactId);
    const aptLabel =
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || apt?.project || 'Chưa rõ căn';
    const serviceText =
      job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi lọc';
    const depositAmount = getJobDepositAmount(job);

    return (
      <div
        key={job.id}
        className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2.5"
      >
        <button
          type="button"
          onClick={() => onOpenQuickJob({ jobId: job.id })}
          className="w-full text-left"
        >
          <div className="flex items-center gap-1.5">
            <span className={`shrink-0 whitespace-nowrap rounded-lg px-2 py-0.5 text-xs font-extrabold ${badgeClass}`}>
              {badgeText}
            </span>
            <span className="truncate text-sm font-extrabold text-slate-900">
              {aptLabel} · {contact?.name || 'Khách hàng'}
            </span>
          </div>
          <p className="mt-1 truncate text-sm text-slate-600">
            {job.scheduledTime ? `${job.scheduledTime} · ` : ''}
            {serviceText}
            {job.collectedAmount > 0
              ? ` · ${formatMoney(job.collectedAmount)}`
              : job.quotedPrice
                ? ` · Báo giá ${formatMoney(job.quotedPrice)}`
                : ''}
            {depositAmount > 0 ? ` · Đã cọc ${formatMoney(depositAmount)}` : ''}
          </p>
        </button>

        {/* Tối đa 2 nút chính + nút ··· */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setMessageTarget({
                contact,
                apartment: apt,
                subtitle: `${aptLabel} · ${STATUS_LABELS[job.status]}`,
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
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-sm font-bold text-white active:bg-sky-700"
          >
            <MessageCircle className="h-4 w-4 shrink-0" />
            Nhắn
          </button>
          <button
            type="button"
            onClick={() => onOpenQuickJob({ jobId: job.id })}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-3 text-sm font-bold text-white active:bg-emerald-700"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            Cập nhật
          </button>
          <button
            type="button"
            onClick={() => setActionSheet({ type: 'job', job })}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
            aria-label="Thao tác khác"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        </div>
      </div>
    );
  }

  function renderApartmentQueueCard(item: ApartmentWorkQueueItem) {
    const phone = normalizePhoneVN(item.contact?.phone);
    const dotClass =
      item.severity === 'danger'
        ? 'bg-rose-500'
        : item.severity === 'warning'
          ? 'bg-amber-500'
          : 'bg-sky-500';
    const borderClass =
      item.severity === 'danger'
        ? 'border-rose-200'
        : item.severity === 'warning'
          ? 'border-amber-200'
          : 'border-slate-200';

    return (
      <div
        key={item.id}
        className={`rounded-2xl border bg-white p-3.5 shadow-xs space-y-2.5 ${borderClass}`}
      >
        <button
          type="button"
          onClick={() => onOpenApartment?.(item.apartmentId)}
          className="w-full text-left"
        >
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`} />
            <span className="truncate text-sm font-extrabold text-slate-900">{item.title}</span>
          </div>
          <p className="mt-1 truncate text-sm text-slate-600">{item.reasonLine}</p>
        </button>

        {/* 2 nút chính [Nhắn] [Gọi] + [···] */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleOpenMessageForAptItem(item)}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-sm font-bold text-white active:bg-sky-700"
          >
            <MessageCircle className="h-4 w-4 shrink-0" />
            Nhắn
          </button>

          {phone ? (
            <a
              href={`tel:${phone}`}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-sm font-bold text-emerald-800 active:bg-emerald-100"
            >
              <Phone className="h-4 w-4 shrink-0" />
              Gọi
            </a>
          ) : (
            <button
              type="button"
              onClick={() => onNotify('Khách này chưa lưu SĐT — dùng nút Nhắn (Zalo) nhé!')}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-400"
            >
              <Phone className="h-4 w-4 shrink-0" />
              Gọi
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setSheetSnoozeOpen(false);
              setActionSheet({ type: 'apartment', item });
            }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
            aria-label="Thao tác khác"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        </div>
      </div>
    );
  }

  function renderInquiryQueueCard(item: InquiryWorkQueueItem) {
    const inq = item.evaluatedInquiry.inquiry;
    const phone = normalizePhoneVN(inq.phone);

    return (
      <div
        key={item.id}
        className="rounded-2xl border border-amber-200 bg-white p-3.5 shadow-xs space-y-2.5"
      >
        <button
          type="button"
          onClick={() => onOpenInquiries?.()}
          className="w-full text-left"
        >
          <div className="flex items-center gap-2">
            <span className="shrink-0 whitespace-nowrap rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-extrabold text-amber-900">
              Hỏi giá
            </span>
            <span className="truncate text-sm font-extrabold text-slate-900">{item.title}</span>
          </div>
          <p className="mt-1 truncate text-sm text-slate-600">{item.reasonLine}</p>
        </button>

        {/* 2 nút chính [Nhắn] [Gọi] + [···] */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleOpenInquiryMessage(item.evaluatedInquiry)}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-sm font-bold text-white active:bg-sky-700"
          >
            <MessageCircle className="h-4 w-4 shrink-0" />
            Nhắn
          </button>

          {phone ? (
            <a
              href={`tel:${phone}`}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-sm font-bold text-emerald-800 active:bg-emerald-100"
            >
              <Phone className="h-4 w-4 shrink-0" />
              Gọi
            </a>
          ) : (
            <button
              type="button"
              onClick={() => onNotify('Khách hỏi giá này chưa có SĐT — dùng nút Nhắn (Zalo) nhé!')}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-400"
            >
              <Phone className="h-4 w-4 shrink-0" />
              Gọi
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setSheetRejectOpen(false);
              setActionSheet({ type: 'inquiry', item });
            }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
            aria-label="Thao tác khác"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        </div>
      </div>
    );
  }

  const aiQuickAvail =
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? { available: false, reason: 'Đang mất mạng — AI cần Internet' }
      : { available: true, reason: '' };

  const totalScheduledCount =
    dashboard.scheduledToday.length +
    dashboard.scheduledTomorrow.length +
    dashboard.scheduledOther.length;

  return (
    <div className="space-y-4 pb-6">
      {/* THẺ ĐỎ KHẨN: SẮP ĐẾN HẸN (còn ≤ 6 tiếng tới giờ hẹn) */}
      {upcomingSoon.length > 0 && (
        <section className="rounded-3xl border-2 border-rose-500 bg-rose-600 p-3.5 text-white shadow-md space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BellRing className="h-5 w-5 shrink-0 animate-pulse" />
              <h2 className="text-base font-extrabold">Sắp đến hẹn ({upcomingSoon.length})</h2>
            </div>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="min-h-11 whitespace-nowrap rounded-xl bg-white/20 px-3 text-xs font-extrabold text-white active:bg-white/30"
            >
              Xem lịch
            </button>
          </div>

          <div className="space-y-2">
            {upcomingSoon.map((up) => {
              const apt = aptMap.get(up.job.apartmentId);
              const contact = contactMap.get(up.job.contactId);
              const unitLabel = getApartmentShortLabel(apt);
              const phone = normalizePhoneVN(contact?.phone);
              const serviceText =
                up.job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi lọc';

              return (
                <div
                  key={up.job.id}
                  className="rounded-2xl bg-white p-3 text-slate-900 shadow-xs space-y-2"
                >
                  <button
                    type="button"
                    onClick={() => onOpenQuickJob({ jobId: up.job.id })}
                    className="w-full text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-xs font-extrabold text-rose-800">
                        {up.scheduledTime} · {formatCountdownVN(up.minutesUntilStart)}
                      </span>
                      <span className="text-xs font-bold text-slate-500">
                        {formatDateVN(up.scheduledDate)}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-sm font-extrabold text-slate-900">
                      {unitLabel} · {contact?.name || 'Khách hàng'}
                    </div>
                    <div className="truncate text-sm text-slate-600">{serviceText}</div>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setMessageTarget({
                          contact,
                          apartment: apt,
                          subtitle: `Xác nhận hẹn ${up.scheduledTime} · ${unitLabel}`,
                          initialMessage: composeAppointmentConfirmMessage({
                            contact,
                            apartment: apt,
                            scheduledDate: up.scheduledDate,
                            scheduledTime: up.scheduledTime,
                            templates,
                          }),
                        })
                      }
                      className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-rose-600 px-3 text-sm font-extrabold text-white active:bg-rose-700"
                    >
                      <MessageCircle className="h-4 w-4 shrink-0" />
                      Xác nhận
                    </button>
                    {phone ? (
                      <a
                        href={`tel:${phone}`}
                        className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-sm font-extrabold text-emerald-800"
                      >
                        <Phone className="h-4 w-4 shrink-0" />
                        Gọi
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenQuickJob({ jobId: up.job.id })}
                        className="flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-xl bg-slate-100 px-3 text-sm font-bold text-slate-700"
                      >
                        Mở việc
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActionSheet({ type: 'job', job: up.job })}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700"
                      aria-label="Thao tác khác"
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Nút 1 chạm "Khách đã trả lời?" khi quay lại app từ Zalo (Sổ khách hỏi giá 6E-1) */}
      {returnedFromZaloInquiry && (
        <section className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-3.5 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="text-sm font-extrabold text-emerald-950">
              Vừa nhắn Zalo cho {returnedFromZaloInquiry.customerName} — Khách đã trả lời chưa?
            </div>
            <button
              type="button"
              onClick={() => setReturnedFromZaloInquiry(null)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-slate-500"
              aria-label="Đóng"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                const target = returnedFromZaloInquiry;
                setReturnedFromZaloInquiry(null);
                await markInquiryRepliedInDb(target.id);
                onNotify(`Đã đặt lại lịch nhắc cho ${target.customerName} từ hôm nay!`);
              }}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-3 text-sm font-extrabold text-white active:bg-emerald-700"
            >
              <Check className="h-4 w-4 shrink-0" />
              Khách đã trả lời
            </button>
            <button
              type="button"
              onClick={() => setReturnedFromZaloInquiry(null)}
              className="flex min-h-11 items-center justify-center whitespace-nowrap rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
            >
              Chưa
            </button>
          </div>
        </section>
      )}

      {/* Khi mở trên máy mới chưa có dữ liệu */}
      {isEmptyDB && (
        <section className="rounded-3xl border-2 border-sky-300 bg-gradient-to-br from-sky-50 to-white p-4 shadow-sm space-y-3">
          <div className="flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-600 text-white">
              <LogIn className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Máy mới? Lấy dữ liệu từ Google
              </h2>
              <p className="mt-0.5 text-sm leading-relaxed text-slate-600">
                Đăng nhập Google để tải toàn bộ sổ khách về máy, hoặc nhập từ file Excel ban đầu.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={googleSigningIn}
            onClick={() => void handleEmptyGoogleSignIn(false)}
            className="flex h-12 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
          >
            <LogIn className="h-5 w-5" />
            {googleSigningIn ? 'Đang kết nối Google...' : 'Đăng nhập Google để đồng bộ'}
          </button>

          <button
            type="button"
            onClick={onOpenExcelImport}
            className="flex min-h-11 w-full items-center justify-center whitespace-nowrap rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            Nhập dữ liệu từ Excel (chỉ dùng 1 lần)
          </button>
        </section>
      )}

      {/* Nhắc sao lưu định kỳ gọn 1 dòng khi quá hạn sao lưu */}
      {backupDue && (
        <section className="flex items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 shadow-xs">
          <div className="flex min-w-0 items-center gap-2 text-sm font-bold text-amber-950">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
            <span className="truncate">Đã lâu chưa sao lưu dữ liệu</span>
          </div>
          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void handleTodayBackupNow()}
            className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-amber-600 px-3 text-xs font-extrabold text-white active:bg-amber-700 disabled:opacity-60"
          >
            <CloudUpload className="h-3.5 w-3.5" />
            {backupBusy ? 'Đang lưu...' : 'Sao lưu'}
          </button>
        </section>
      )}

      {/* (1) HÀNG CÔNG CỤ NHANH 4 BIỂU TƯỢNG */}
      {!isEmptyDB && (
        <section className="grid grid-cols-4 gap-2" aria-label="Công cụ nhanh">
          <button
            type="button"
            onClick={onOpenPackingList}
            className="flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-2xl border border-emerald-200 bg-emerald-50 px-1 py-2 text-emerald-900 shadow-xs active:bg-emerald-100"
          >
            <Backpack className="h-5 w-5 shrink-0 text-emerald-600" />
            <span className="whitespace-nowrap text-[11px] font-extrabold">Đồ cần mang</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTroubleshooter()}
            title="Chẩn đoán sự cố"
            className="flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-2xl border border-amber-200 bg-amber-50 px-1 py-2 text-amber-900 shadow-xs active:bg-amber-100"
          >
            <Wrench className="h-5 w-5 shrink-0 text-amber-600" />
            <span className="whitespace-nowrap text-[11px] font-extrabold">Chẩn đoán</span>
          </button>

          <button
            type="button"
            onClick={onOpenKnowledgeQa}
            className="flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-2xl border border-sky-200 bg-sky-50 px-1 py-2 text-sky-900 shadow-xs active:bg-sky-100"
          >
            <BookOpen className="h-5 w-5 shrink-0 text-sky-600" />
            <span className="whitespace-nowrap text-[11px] font-extrabold">Hỏi Sổ tay</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!aiQuickAvail.available) {
                onNotify(
                  'Đang mất mạng — AI cần Internet (các mục khác vẫn dùng offline bình thường).'
                );
                return;
              }
              onOpenAiHub('voice');
            }}
            title="Nói / Chụp / Dán (AI)"
            className={`flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-2xl border px-1 py-2 shadow-xs ${
              aiQuickAvail.available
                ? 'border-violet-200 bg-violet-50 text-violet-900 active:bg-violet-100'
                : 'border-slate-200 bg-slate-100 text-slate-500'
            }`}
          >
            <Sparkles
              className={`h-5 w-5 shrink-0 ${
                aiQuickAvail.available ? 'text-violet-600' : 'text-slate-400'
              }`}
            />
            <span className="whitespace-nowrap text-[11px] font-extrabold">Nói·Chụp·Dán</span>
          </button>
        </section>
      )}

      {/* (2) LỊCH HÔM NAY & NGÀY MAI LÊN ĐẦU */}
      {!isEmptyDB && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <CalendarClock className="h-5 w-5 shrink-0 text-sky-600" />
              Lịch hôm nay &amp; ngày mai
            </h2>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-100 px-3 text-xs font-extrabold text-sky-800 active:bg-sky-200"
            >
              <CalendarDays className="h-4 w-4 shrink-0" />
              Lịch ({totalScheduledCount})
            </button>
          </div>

          {dashboard.scheduledToday.length === 0 && dashboard.scheduledTomorrow.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white px-3.5 py-3 text-sm text-slate-600">
              Hôm nay ({formatDateVN(today)}) &amp; ngày mai chưa có lịch hẹn — bấm{' '}
              <strong className="text-sky-700">Tạo việc</strong> để đặt lịch.
            </div>
          ) : (
            <div className="space-y-2">
              {dashboard.scheduledToday.map((j) =>
                renderScheduleCard(j, 'Hôm nay', 'bg-emerald-600 text-white')
              )}
              {dashboard.scheduledTomorrow.map((j) =>
                renderScheduleCard(j, 'Ngày mai', 'bg-sky-600 text-white')
              )}
            </div>
          )}

          {dashboard.scheduledOther.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowOtherScheduled((v) => !v)}
                className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                <span>Lịch hẹn khác ({dashboard.scheduledOther.length})</span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-400 transition-transform ${
                    showOtherScheduled ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {showOtherScheduled && (
                <div className="mt-2 space-y-2">
                  {dashboard.scheduledOther.map((j) =>
                    renderScheduleCard(j, 'Đang hẹn', 'bg-amber-100 text-amber-900')
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* (3) TÓM TẮT LƯỚI 6 Ô BẤM ĐƯỢC + 1 DÒNG AI "ƯU TIÊN HÔM NAY" */}
      {!isEmptyDB && (
        <MorningBriefingCard
          briefing={morningBriefing}
          settings={settings}
          socialPendingGroupsCount={socialPendingGroupsCount}
          socialEnabledGroupsCount={enabledSocialGroupsCount}
          onOpenCareList={onOpenCareList}
          onOpenInquiries={onOpenInquiries}
          onOpenReceivables={onOpenReceivables}
          onOpenReferrers={onOpenReferrers}
          onOpenInventory={() => onOpenInventory('stock')}
          onOpenInventoryAudit={() => onOpenInventory('audit')}
          onOpenSocialGroups={onOpenSocialGroups}
          onScrollToDue={() => {
            document
              .getElementById('today-work-queue')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          onNotify={onNotify}
        />
      )}

      {/* (4) VIỆC CẦN LÀM HÔM NAY (1 hàng đợi ưu tiên duy nhất, tối đa 10 mục + Xem tất cả) */}
      {!isEmptyDB && (
        <section id="today-work-queue" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate text-base font-extrabold text-slate-900">
              Việc cần làm hôm nay ({workQueue.totalCount})
            </h2>
            {onQuickAddInquiry && (
              <button
                type="button"
                onClick={() => onQuickAddInquiry()}
                className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-extrabold text-amber-900 active:bg-amber-100"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />+ Khách hỏi giá
              </button>
            )}
          </div>

          {batchQueue.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBatchModal(true)}
              className="flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl border border-sky-200 bg-sky-50 px-3 text-sm font-extrabold text-sky-800 active:bg-sky-100"
            >
              <Play className="h-4 w-4 shrink-0 fill-sky-700" />
              Nhắc hàng loạt ({batchQueue.length} lượt)
            </button>
          )}

          {workQueue.visibleItems.length === 0 ? (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 px-4 py-4 text-center text-sm font-semibold text-emerald-800">
              Hôm nay không còn việc nhắc lõi, hỏi giá hay cảnh báo TDS nào!
            </div>
          ) : (
            <div className="space-y-2.5">
              {workQueue.visibleItems.map((entry) =>
                entry.kind === 'apartment'
                  ? renderApartmentQueueCard(entry)
                  : renderInquiryQueueCard(entry)
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onOpenCareList}
            className="flex min-h-11 w-full items-center justify-center whitespace-nowrap rounded-2xl border border-slate-300 bg-white px-4 text-sm font-extrabold text-slate-800 shadow-xs active:bg-slate-50"
          >
            {workQueue.remainingCount > 0
              ? `Xem tất cả (${workQueue.totalCount} mục · còn ${workQueue.remainingCount})`
              : 'Xem tất cả (Trung tâm chăm sóc)'}
          </button>
        </section>
      )}

      {/* (5) VỪA LÀM XONG (3 mục + Xem hết) */}
      {!isEmptyDB && recentlyCompleted.length > 0 && (
        <section className="rounded-3xl border border-emerald-200 bg-white p-3.5 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
              Vừa làm xong ({recentlyCompleted.length})
            </h2>
            {recentlyCompleted.length > 3 && (
              <button
                type="button"
                onClick={() => setShowAllRecentDone((v) => !v)}
                className="min-h-11 whitespace-nowrap rounded-xl bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
              >
                {showAllRecentDone ? 'Thu gọn' : `Xem hết (${recentlyCompleted.length})`}
              </button>
            )}
          </div>

          <div className="space-y-2">
            {(showAllRecentDone ? recentlyCompleted : recentlyCompleted.slice(0, 3)).map((item) => {
              const isUnpaid =
                item.paymentStatus === 'chua_thu' || item.paymentStatus === 'thu_mot_phan';
              return (
                <div
                  key={item.job.id}
                  className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-2.5"
                >
                  <button
                    type="button"
                    onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded-md bg-slate-200/80 px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
                        {item.isToday ? item.timeLabel : item.dateLabel}
                      </span>
                      <span className="truncate text-sm font-extrabold text-slate-900">
                        {item.unitLabel}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-slate-600">
                      <span className="truncate">{item.serviceLabel}</span>
                      <span>·</span>
                      <span className="shrink-0 font-extrabold text-slate-900">
                        {formatMoney(item.collectedAmount)}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
                          isUnpaid
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {item.paymentStatusLabel}
                      </span>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                      className="min-h-11 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 active:bg-slate-100"
                    >
                      Mở việc
                    </button>
                    {onOpenApartment && item.job.apartmentId && (
                      <button
                        type="button"
                        onClick={() => onOpenApartment(item.job.apartmentId)}
                        className="min-h-11 whitespace-nowrap rounded-xl bg-sky-600 px-2.5 text-xs font-extrabold text-white active:bg-sky-700"
                      >
                        Mở căn
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* (6) ĐỀ XUẤT ĐĂNG BÀI (1 thẻ nhỏ) */}
      {!isEmptyDB && onOpenSocialGroups && (
        <Suspense fallback={null}>
          <TodaySocialProposalCard
            onOpenSocialGroups={onOpenSocialGroups}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* (7) NHÓM "LÂU KHÔNG LIÊN LẠC" (ở cuối, thu gọn mặc định) + Đã dừng nhắc */}
      {!isEmptyDB && (
        <section className="space-y-2">
          {groupedLongOverdueItems.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowLongOverdue((v) => !v)}
                className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-100/80 px-3.5 text-sm font-bold text-slate-700 active:bg-slate-200/70"
              >
                <span>Lâu không liên lạc ({groupedLongOverdueItems.length} căn)</span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-500 transition-transform ${
                    showLongOverdue ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {showLongOverdue && (
                <div className="mt-2 space-y-2">
                  {groupedLongOverdueItems.map((due) => {
                    const code =
                      due.apartment.normalizedUnitCode ||
                      due.apartment.unitCode ||
                      due.apartment.detailAddress ||
                      due.apartment.project ||
                      'Căn hộ';
                    const name = due.contact?.name || 'Chưa rõ tên';
                    const syntheticAptItem: ApartmentWorkQueueItem = {
                      kind: 'apartment',
                      id: `long:${due.apartmentId}`,
                      apartmentId: due.apartmentId,
                      apartment: due.apartment,
                      contact: due.contact,
                      title: `${code} · ${name}`,
                      reasonLine: `${due.mergedReasonLabel || CORE_GROUP_LABELS[due.coreGroup]} (${formatOverdueLabel(due)})`,
                      severity: 'warning',
                      priorityRank: 9,
                      sortKey: due.daysUntilDue ?? -due.overdueDays,
                      primaryDueItem: due,
                      isNeedOwner: false,
                    };
                    return renderApartmentQueueCard(syntheticAptItem);
                  })}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowStoppedModal(true)}
            className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-600 shadow-xs active:bg-slate-50"
          >
            <span className="flex items-center gap-2">
              <BellOff className="h-4 w-4 text-slate-400" />
              Đã dừng nhắc
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-extrabold text-slate-600">
              {dashboard.stoppedItems.length}
            </span>
          </button>
        </section>
      )}

      {/* BOTTOM SHEET "···" cho Căn hộ / Khách hỏi giá / Lịch hẹn */}
      {actionSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3"
          onClick={closeActionSheet}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="min-w-0">
                <h3 className="truncate text-base font-extrabold text-slate-900">
                  {actionSheet.type === 'apartment'
                    ? actionSheet.item.title
                    : actionSheet.type === 'inquiry'
                      ? actionSheet.item.title
                      : `${getApartmentShortLabel(aptMap.get(actionSheet.job.apartmentId))} · ${contactMap.get(actionSheet.job.contactId)?.name || 'Khách hàng'}`}
                </h3>
                <p className="truncate text-xs text-slate-500">
                  {actionSheet.type === 'apartment'
                    ? actionSheet.item.reasonLine
                    : actionSheet.type === 'inquiry'
                      ? actionSheet.item.reasonLine
                      : STATUS_LABELS[actionSheet.job.status]}
                </p>
              </div>
              <button
                type="button"
                onClick={closeActionSheet}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {actionSheet.type === 'apartment' && (() => {
              const item = actionSheet.item;
              const mapsUrl = buildGoogleMapsUrl(item.apartment);
              return (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await handleQuickCopyAptItem(item);
                      closeActionSheet();
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-800 active:bg-slate-50"
                  >
                    <Copy className="h-4 w-4 text-sky-600" />
                    Chép tin nhắn
                  </button>

                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={closeActionSheet}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-800 active:bg-slate-50"
                  >
                    <MapPin className="h-4 w-4 text-rose-500" />
                    Mở Bản đồ
                  </a>

                  {item.primaryDueItem && (
                    <button
                      type="button"
                      onClick={async () => {
                        await handleMarkReminded(item.primaryDueItem!);
                        closeActionSheet();
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-sm font-bold text-emerald-900 active:bg-emerald-100"
                    >
                      <Check className="h-4 w-4 text-emerald-600" />
                      Đã nhắc
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      closeActionSheet();
                      openJobForAptQueueItem(item);
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-3.5 text-sm font-bold text-sky-900 active:bg-sky-100"
                  >
                    <CalendarPlus className="h-4 w-4 text-sky-600" />
                    Đã hẹn (Tạo lịch làm)
                  </button>

                  {item.primaryDueItem && (
                    <>
                      <button
                        type="button"
                        onClick={() => setSheetSnoozeOpen((v) => !v)}
                        className="flex min-h-11 w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-800 active:bg-slate-50"
                      >
                        <span className="flex items-center gap-3">
                          <Clock className="h-4 w-4 text-amber-600" />
                          Hoãn nhắc
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 text-slate-400 transition-transform ${
                            sheetSnoozeOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {sheetSnoozeOpen && (
                        <div className="grid grid-cols-2 gap-2 pl-2">
                          <button
                            type="button"
                            onClick={() => void handleSnooze(item.primaryDueItem!, 7)}
                            className="min-h-11 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold text-slate-800 active:bg-sky-50"
                          >
                            Hoãn 7 ngày
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSnooze(item.primaryDueItem!, 30)}
                            className="min-h-11 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold text-slate-800 active:bg-sky-50"
                          >
                            Hoãn 30 ngày
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleNoNeed(item.primaryDueItem!)}
                        className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm font-bold text-slate-600 active:bg-slate-100"
                      >
                        <BellOff className="h-4 w-4 text-slate-500" />
                        Không cần (Dừng nhắc đợt này)
                      </button>
                    </>
                  )}

                  {onOpenApartment && (
                    <button
                      type="button"
                      onClick={() => {
                        closeActionSheet();
                        onOpenApartment(item.apartmentId);
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700 active:bg-slate-50"
                    >
                      <Building2 className="h-4 w-4 text-slate-500" />
                      Mở chi tiết căn
                    </button>
                  )}
                </div>
              );
            })()}

            {actionSheet.type === 'inquiry' && (() => {
              const inq = actionSheet.item.evaluatedInquiry.inquiry;
              return (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await markInquiryRepliedInDb(inq.id);
                      closeActionSheet();
                      onNotify(`Đã đặt lại lịch nhắc cho ${inq.customerName} từ hôm nay!`);
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-sm font-extrabold text-emerald-900 active:bg-emerald-100"
                  >
                    <Check className="h-4 w-4 text-emerald-600" />
                    Khách đã trả lời
                  </button>

                  <button
                    type="button"
                    onClick={() => handleConvertInquiry(inq)}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl bg-emerald-600 px-3.5 text-sm font-extrabold text-white active:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Chốt (Tạo căn &amp; việc)
                  </button>

                  <button
                    type="button"
                    onClick={() => setSheetRejectOpen((v) => !v)}
                    className="flex min-h-11 w-full items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3.5 text-sm font-bold text-rose-800 active:bg-rose-100"
                  >
                    <span className="flex items-center gap-3">
                      <XCircle className="h-4 w-4 text-rose-600" />
                      Từ chối
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 text-rose-500 transition-transform ${
                        sheetRejectOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {sheetRejectOpen && (
                    <div className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50/50 p-3">
                      <div className="grid grid-cols-2 gap-1.5">
                        {REJECTION_REASONS.map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => setRejectReason(r)}
                            className={`min-h-11 rounded-xl border px-2 text-xs font-bold ${
                              rejectReason === r
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
                          >
                            {INQUIRY_REJECT_REASON_LABELS[r]}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                        placeholder="Ghi chú thêm (không bắt buộc)..."
                        className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await rejectInquiryInDb({
                            inquiryId: inq.id,
                            reason: rejectReason,
                            rejectNote: rejectNote.trim() || undefined,
                          });
                          closeActionSheet();
                          onNotify(`Đã chuyển ${inq.customerName} sang Từ chối.`);
                        }}
                        className="flex min-h-11 w-full items-center justify-center rounded-xl bg-rose-600 text-sm font-extrabold text-white active:bg-rose-700"
                      >
                        Xác nhận Từ chối
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            {actionSheet.type === 'job' && (() => {
              const job = actionSheet.job;
              const apt = aptMap.get(job.apartmentId);
              const contact = contactMap.get(job.contactId);
              const phone = normalizePhoneVN(contact?.phone);
              const mapsUrl = apt ? buildGoogleMapsUrl(apt) : undefined;
              return (
                <div className="space-y-2">
                  {phone && (
                    <a
                      href={`tel:${phone}`}
                      onClick={closeActionSheet}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-sm font-bold text-emerald-900"
                    >
                      <Phone className="h-4 w-4 text-emerald-600" />
                      Gọi {phone}
                    </a>
                  )}
                  {mapsUrl && (
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={closeActionSheet}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-800"
                    >
                      <MapPin className="h-4 w-4 text-rose-500" />
                      Mở Bản đồ
                    </a>
                  )}
                  {job.status === 'hen' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await handleAddToCalendar(job);
                        closeActionSheet();
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-3.5 text-sm font-bold text-sky-900"
                    >
                      <CalendarPlus className="h-4 w-4 text-sky-600" />
                      Thêm vào Lịch điện thoại
                    </button>
                  )}
                  {onOpenApartment && job.apartmentId && (
                    <button
                      type="button"
                      onClick={() => {
                        closeActionSheet();
                        onOpenApartment(job.apartmentId);
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700"
                    >
                      <Building2 className="h-4 w-4 text-slate-500" />
                      Mở chi tiết căn
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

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
                        <div className="text-sm font-bold text-slate-900">
                          {aptLabel} · {item.contact?.name || 'Khách'}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-600">
                          {CORE_GROUP_LABELS[item.coreGroup]} · {reasonText}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleReopen(item.cycleId)}
                        className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-sky-200 bg-white px-3 text-xs font-bold text-sky-700 active:bg-sky-50"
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
                    const res = await markInquiryRemindedInDb(targetInq.id, { recordBatch: false });
                    setWaitingReturnInquiry(res.updated ?? targetInq);
                    onNotify(
                      `Đã ghi nhận nhắc lần ${res.updated?.remindCount ?? targetInq.remindCount}/2 (hôm nay ${res.batchSentToday}/${res.batchLimit} tin).`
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
    </div>
  );
}
