import type {
  Apartment,
  AppSettings,
  Contact,
  CoreGroup,
  Job,
  JobPhoto,
  Machine,
  PaymentStatus,
  ReminderCycle,
  ServiceType,
  TroubleshootingLog,
} from '../types/models.ts';
import {
  ALL_CORE_GROUPS,
  diffDaysISO,
  evaluateMachineCoreDue,
  makeReminderCycleId,
  type BaseDateSource,
  type CoreDueEvaluation,
  type DueBucket,
} from './dueEngine.ts';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  MACHINE_TYPE_LABELS,
  SERVICE_LABELS,
} from './format.ts';
import {
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
  PAYMENT_STATUS_LABELS,
} from './paymentEngine.ts';
import { getJobStatsDate } from './statsEngine.ts';
import {
  evaluateMachineTdsHealth,
  resolveJobTdsValues,
  TDS_FIELD_LABELS,
  TDS_FIELD_ORDER,
  type MachineTdsHealth,
  type ReceiptTdsLine,
} from './tdsEngine.ts';
import { formatApproxDateVN } from './apartmentLogic.ts';
import { formatMachineDisplayName } from '../data/machinePresets.ts';
import { normalizeInspectionFindings } from './inspectionFindingsHelper.ts';

// =========================================================================
// 1. BẢNG MÀU & BIỂU TƯỢNG LOẠI VIỆC (dùng thống nhất Dòng thời gian & Lịch)
// =========================================================================

export interface ServiceVisualMeta {
  type: ServiceType;
  label: string;
  shortLabel: string;
  dotColorHex: string;
  dotBgClass: string;
  badgeClass: string;
  ringClass: string;
  iconKey: 'droplets' | 'wrench' | 'package_plus' | 'shield_check' | 'message_square';
}

export const SERVICE_TYPE_ORDER: readonly ServiceType[] = [
  'thay_loi',
  'sua_chua',
  'lap_dat',
  'bao_hanh',
  'tu_van',
] as const;

export const SERVICE_VISUAL_META: Record<ServiceType, ServiceVisualMeta> = {
  thay_loi: {
    type: 'thay_loi',
    label: SERVICE_LABELS.thay_loi,
    shortLabel: 'Thay lõi',
    dotColorHex: '#0284c7',
    dotBgClass: 'bg-sky-500',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
    ringClass: 'border-sky-300',
    iconKey: 'droplets',
  },
  sua_chua: {
    type: 'sua_chua',
    label: SERVICE_LABELS.sua_chua,
    shortLabel: 'Sửa chữa',
    dotColorHex: '#ea580c',
    dotBgClass: 'bg-orange-500',
    badgeClass: 'bg-orange-100 text-orange-800 border-orange-200',
    ringClass: 'border-orange-300',
    iconKey: 'wrench',
  },
  lap_dat: {
    type: 'lap_dat',
    label: 'Lắp mới',
    shortLabel: 'Lắp mới',
    dotColorHex: '#7c3aed',
    dotBgClass: 'bg-violet-500',
    badgeClass: 'bg-violet-100 text-violet-800 border-violet-200',
    ringClass: 'border-violet-300',
    iconKey: 'package_plus',
  },
  bao_hanh: {
    type: 'bao_hanh',
    label: SERVICE_LABELS.bao_hanh,
    shortLabel: 'Bảo hành',
    dotColorHex: '#0d9488',
    dotBgClass: 'bg-teal-500',
    badgeClass: 'bg-teal-100 text-teal-800 border-teal-200',
    ringClass: 'border-teal-300',
    iconKey: 'shield_check',
  },
  tu_van: {
    type: 'tu_van',
    label: 'Tư vấn / Bảo dưỡng',
    shortLabel: 'Tư vấn',
    dotColorHex: '#64748b',
    dotBgClass: 'bg-slate-500',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    ringClass: 'border-slate-300',
    iconKey: 'message_square',
  },
};

const PRIMARY_SERVICE_PRIORITY: ServiceType[] = [
  'lap_dat',
  'sua_chua',
  'bao_hanh',
  'thay_loi',
  'tu_van',
];

export function getPrimaryServiceType(serviceTypes?: ServiceType[]): ServiceType {
  if (!serviceTypes || serviceTypes.length === 0) return 'thay_loi';
  for (const t of PRIMARY_SERVICE_PRIORITY) {
    if (serviceTypes.includes(t)) return t;
  }
  return serviceTypes[0];
}

export function getJobTimelineDate(
  job: Pick<Job, 'executionDate' | 'scheduledDate' | 'contactDate' | 'createdAt'>
): string {
  const candidates = [job.executionDate, job.scheduledDate, job.contactDate, job.createdAt];
  for (const c of candidates) {
    if (c && /^\d{4}-\d{2}-\d{2}/.test(c)) {
      return c.slice(0, 10);
    }
  }
  return '';
}

export function buildJobTdsLines(job: Job): ReceiptTdsLine[] {
  const vals = resolveJobTdsValues(job);
  const lines: ReceiptTdsLine[] = [];
  for (const key of TDS_FIELD_ORDER) {
    const val = vals[key];
    if (val === undefined) continue;
    lines.push({
      key,
      label: TDS_FIELD_LABELS[key],
      value: val,
      isLegacyUncertain: key === 'tdsAfterRo' && vals.tdsLegacyUncertainPoint,
    });
  }
  return lines;
}

export function formatJobMaterialsSummary(job: Pick<Job, 'items' | 'coreGroupsReplaced'>): string {
  if (job.items && job.items.length > 0) {
    return job.items
      .map((it) => `${it.name}${it.quantity > 1 ? ` x${it.quantity}` : ''}`)
      .join(', ');
  }
  if (job.coreGroupsReplaced && job.coreGroupsReplaced.length > 0) {
    return job.coreGroupsReplaced.map((cg) => CORE_GROUP_LABELS[cg] || cg).join(', ');
  }
  return '';
}

// =========================================================================
// 2. SƠ ĐỒ TUỔI LÕI (lấy ĐÚNG chu kỳ & hạn từ dueEngine, KHÔNG tính lại)
// =========================================================================

export type CoreAgeColor = 'green' | 'yellow' | 'red' | 'gray';

export interface CoreReplacementDot {
  dateISO: string;
  dateLabel: string;
  source: Exclude<BaseDateSource, 'none'>;
  jobId?: string;
  /** Vị trí phần trăm 0..100 trên trục lịch sử thay lõi */
  positionPercent: number;
}

export interface CoreAgeBar {
  coreGroup: CoreGroup;
  label: string;
  cycleMonths: number;
  evaluation: CoreDueEvaluation;
  baseDate?: string;
  baseDateLabel: string;
  dueDate?: string;
  dueDateLabel: string;
  daysUntilDue?: number;
  overdueDays: number;
  bucket: DueBucket;
  statusColor: CoreAgeColor;
  /** Nhãn rõ ràng: "Còn X ngày" / "Quá X ngày" / "Đến hạn hôm nay" / "Thiếu mốc" */
  statusText: string;
  /** Tiến độ 0..100 (quá hạn kẹp ở 100) */
  progressPercent: number;
  /** Các chấm lịch sử đã thay (tăng dần theo thời gian) */
  historyDots: CoreReplacementDot[];
}

export interface MachineCoreAgeDiagram {
  machine: Machine;
  bars: CoreAgeBar[];
}

export function resolveCoreCycleMonths(
  machine: Machine,
  coreGroup: CoreGroup,
  settings: AppSettings
): number {
  return (
    machine.coreMonths?.[coreGroup] ??
    settings.coreMonths[coreGroup] ??
    (coreGroup === 'loi_tho' ? 9 : coreGroup === 'cum_chuc_nang' ? 18 : 24)
  );
}

export function buildMachineCoreAgeDiagram(params: {
  machine: Machine;
  machineJobs: Job[];
  cycleById?: Map<string, ReminderCycle>;
  settings: AppSettings;
  today: string;
}): MachineCoreAgeDiagram {
  const { machine, machineJobs, cycleById, settings, today } = params;
  const activeMachineJobs = machineJobs.filter((j) => !j.deleted && j.machineId === machine.id);

  const bars: CoreAgeBar[] = ALL_CORE_GROUPS.map((coreGroup) => {
    const cycle = cycleById?.get(makeReminderCycleId(machine.id, coreGroup));
    const evaluation = evaluateMachineCoreDue({
      machine,
      coreGroup,
      machineJobs: activeMachineJobs,
      settings,
      today,
      cycle,
    });
    const cycleMonths = resolveCoreCycleMonths(machine, coreGroup, settings);

    // Gom toàn bộ các mốc đã thay của nhóm lõi này (tăng dần theo ngày)
    const rawDots: Array<{ dateISO: string; dateLabel: string; source: Exclude<BaseDateSource, 'none'>; jobId?: string }> = [];
    const seenJobDates = new Set<string>();

    for (const j of activeMachineJobs) {
      if (j.status !== 'da_xong') continue;
      if (!j.coreGroupsReplaced?.includes(coreGroup)) continue;
      const d = j.executionDate || j.contactDate;
      if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) continue;
      const iso = d.slice(0, 10);
      if (seenJobDates.has(`${iso}__${j.id}`)) continue;
      seenJobDates.add(`${iso}__${j.id}`);
      rawDots.push({
        dateISO: iso,
        dateLabel: formatDateVN(iso),
        source: 'job',
        jobId: j.id,
      });
    }

    const ext = machine.externalLastReplaced?.[coreGroup];
    if (ext?.isoDate) {
      const iso = ext.isoDate.slice(0, 10);
      if (!rawDots.some((d) => d.dateISO === iso)) {
        rawDots.push({
          dateISO: iso,
          dateLabel: formatApproxDateVN(ext),
          source: 'external',
        });
      }
    }

    if (machine.purchaseDate?.isoDate && rawDots.length === 0) {
      rawDots.push({
        dateISO: machine.purchaseDate.isoDate.slice(0, 10),
        dateLabel: formatApproxDateVN(machine.purchaseDate),
        source: 'purchase',
      });
    } else if (machine.purchaseDate?.isoDate) {
      const pIso = machine.purchaseDate.isoDate.slice(0, 10);
      const earliestDot = rawDots.reduce((min, d) => (d.dateISO < min ? d.dateISO : min), '9999-12-31');
      if (pIso < earliestDot) {
        rawDots.push({
          dateISO: pIso,
          dateLabel: formatApproxDateVN(machine.purchaseDate),
          source: 'purchase',
        });
      }
    }

    rawDots.sort((a, b) => a.dateISO.localeCompare(b.dateISO));

    // Tính vị trí % trên trục thời gian từ mốc đầu đến max(today, dueDate)
    const historyDots: CoreReplacementDot[] = [];
    if (rawDots.length > 0) {
      const startISO = rawDots[0].dateISO;
      const endISO =
        evaluation.dueDate && evaluation.dueDate > today ? evaluation.dueDate : today;
      const span = Math.max(1, diffDaysISO(startISO, endISO));
      for (let i = 0; i < rawDots.length; i++) {
        const dot = rawDots[i];
        let pos: number;
        if (rawDots.length === 1) {
          pos = Math.max(6, Math.min(92, Math.round((diffDaysISO(startISO, dot.dateISO) / span) * 100)));
          if (dot.dateISO === startISO) pos = 8;
        } else {
          pos = Math.max(
            4,
            Math.min(94, Math.round((diffDaysISO(startISO, dot.dateISO) / span) * 100))
          );
        }
        historyDots.push({
          ...dot,
          positionPercent: pos,
        });
      }
    }

    // Xác định màu, phần trăm tiến độ và nhãn còn/quá X ngày từ ĐÚNG dueEngine
    let statusColor: CoreAgeColor = 'gray';
    let statusText = 'Thiếu mốc';
    let progressPercent = 0;

    if (evaluation.bucket !== 'thieu_moc' && evaluation.baseDate && evaluation.dueDate) {
      const totalCycleDays = Math.max(1, diffDaysISO(evaluation.baseDate, evaluation.dueDate));
      const elapsedDays = diffDaysISO(evaluation.baseDate, today);
      progressPercent = Math.max(0, Math.min(100, Math.round((elapsedDays / totalCycleDays) * 100)));

      if (evaluation.bucket === 'qua_han') {
        statusColor = 'red';
        progressPercent = 100;
        statusText =
          evaluation.overdueDays > 0
            ? `Quá ${evaluation.overdueDays} ngày`
            : 'Đến hạn hôm nay';
      } else if (
        evaluation.bucket === 'trong_7_ngay' ||
        evaluation.bucket === 'trong_30_ngay'
      ) {
        statusColor = 'yellow';
        statusText = `Còn ${evaluation.daysUntilDue ?? 0} ngày`;
      } else {
        statusColor = 'green';
        statusText = `Còn ${evaluation.daysUntilDue ?? 0} ngày`;
      }
    }

    let baseDateLabel = 'Chưa có';
    if (evaluation.baseSource === 'job' && evaluation.baseDate) {
      baseDateLabel = formatDateVN(evaluation.baseDate);
    } else if (evaluation.baseSource === 'external') {
      baseDateLabel = formatApproxDateVN(machine.externalLastReplaced?.[coreGroup]);
    } else if (evaluation.baseSource === 'purchase') {
      baseDateLabel = formatApproxDateVN(machine.purchaseDate);
    }

    return {
      coreGroup,
      label: CORE_GROUP_LABELS[coreGroup],
      cycleMonths,
      evaluation,
      baseDate: evaluation.baseDate,
      baseDateLabel,
      dueDate: evaluation.dueDate,
      dueDateLabel: evaluation.dueDate ? formatDateVN(evaluation.dueDate) : '—',
      daysUntilDue: evaluation.daysUntilDue,
      overdueDays: evaluation.overdueDays,
      bucket: evaluation.bucket,
      statusColor,
      statusText,
      progressPercent,
      historyDots,
    };
  });

  return { machine, bars };
}

// =========================================================================
// 3. DÒNG THỜI GIAN THI CÔNG (Chi tiết căn hộ)
// =========================================================================

export interface TimelineJobEntry {
  kind: 'job';
  id: string;
  sortDate: string;
  sortTie: string;
  dateLabel: string;
  job: Job;
  machineName?: string;
  primaryServiceType: ServiceType;
  serviceTypes: ServiceType[];
  itemsSummary: string;
  tdsLines: ReceiptTdsLine[];
  beforeAfterPhotos: JobPhoto[];
  totalAmount: number;
  paymentStatus: PaymentStatus;
  paymentStatusLabel: string;
  paidAmount: number;
  remainingDebt: number;
  actualCause?: string;
}

export interface TimelineContactMilestoneEntry {
  kind: 'contact_milestone';
  id: string;
  sortDate: string;
  sortTie: string;
  dateLabel: string;
  milestoneType: 'remind_1' | 'remind_2' | 'remind_stopped' | 'thank_you';
  label: string;
  detail?: string;
}

export type ApartmentTimelineEntry = TimelineJobEntry | TimelineContactMilestoneEntry;

export function buildApartmentTimeline(params: {
  apartmentId: string;
  jobs: Job[];
  photos: JobPhoto[];
  reminderCycles: ReminderCycle[];
  machines: Machine[];
  troubleshootingLogs?: TroubleshootingLog[];
  filterServiceType?: 'all' | ServiceType;
  includeContactMilestones?: boolean;
}): {
  entries: ApartmentTimelineEntry[];
  totalJobsCount: number;
  filteredJobsCount: number;
  contactMilestoneCount: number;
  countsByServiceType: Record<ServiceType, number>;
} {
  const {
    apartmentId,
    jobs,
    photos,
    reminderCycles,
    machines,
    troubleshootingLogs = [],
    filterServiceType = 'all',
    includeContactMilestones = true,
  } = params;

  const machineMap = new Map(machines.filter((m) => !m.deleted).map((m) => [m.id, m]));
  const aptJobs = jobs.filter((j) => !j.deleted && j.apartmentId === apartmentId);
  const aptPhotos = photos.filter((p) => !p.deleted && p.apartmentId === apartmentId);

  const photosByJobId = new Map<string, JobPhoto[]>();
  for (const p of aptPhotos) {
    if (!p.jobId) continue;
    if (p.category !== 'truoc' && p.category !== 'sau') continue;
    const arr = photosByJobId.get(p.jobId) ?? [];
    arr.push(p);
    photosByJobId.set(p.jobId, arr);
  }
  for (const [, arr] of photosByJobId) {
    arr.sort((a, b) => {
      if (a.category !== b.category) return a.category === 'truoc' ? -1 : 1;
      return (a.takenAt || '').localeCompare(b.takenAt || '');
    });
  }

  const causeByJobId = new Map<string, string>();
  for (const log of troubleshootingLogs) {
    if (log.deleted || !log.jobId || !log.actualCause?.trim()) continue;
    if (!causeByJobId.has(log.jobId)) {
      causeByJobId.set(log.jobId, log.actualCause.trim());
    }
  }

  const countsByServiceType: Record<ServiceType, number> = {
    thay_loi: 0,
    sua_chua: 0,
    lap_dat: 0,
    bao_hanh: 0,
    tu_van: 0,
  };
  for (const j of aptJobs) {
    const types = j.serviceTypes && j.serviceTypes.length > 0 ? j.serviceTypes : (['thay_loi'] as ServiceType[]);
    for (const t of new Set(types)) {
      if (t in countsByServiceType) countsByServiceType[t]++;
    }
  }

  const jobEntries: TimelineJobEntry[] = [];
  for (const job of aptJobs) {
    const types =
      job.serviceTypes && job.serviceTypes.length > 0
        ? job.serviceTypes
        : (['thay_loi'] as ServiceType[]);
    if (filterServiceType !== 'all' && !types.includes(filterServiceType)) {
      continue;
    }

    const sortDate = getJobTimelineDate(job);
    const machine = job.machineId ? machineMap.get(job.machineId) : undefined;
    const paymentStatus = getEffectivePaymentStatus(job);
    const isRepair = types.includes('sua_chua');
    const actualCause =
      job.actualCause?.trim() || (isRepair ? causeByJobId.get(job.id) : undefined);

    jobEntries.push({
      kind: 'job',
      id: `job__${job.id}`,
      sortDate,
      sortTie: job.createdAt || job.updatedAt || job.id,
      dateLabel: formatDateVN(sortDate),
      job,
      machineName: machine ? formatMachineDisplayName(machine) : undefined,
      primaryServiceType: getPrimaryServiceType(types),
      serviceTypes: types,
      itemsSummary: formatJobMaterialsSummary(job),
      tdsLines: buildJobTdsLines(job),
      beforeAfterPhotos: photosByJobId.get(job.id) ?? [],
      totalAmount: Math.max(0, Math.round(Number(job.collectedAmount) || 0)),
      paymentStatus,
      paymentStatusLabel: PAYMENT_STATUS_LABELS[paymentStatus],
      paidAmount: getJobPaidAmount(job),
      remainingDebt: getJobRemainingDebt(job),
      actualCause,
    });
  }

  // Mốc liên hệ (từ reminderCycles & job.thankYouSentAt)
  const contactMilestones: TimelineContactMilestoneEntry[] = [];
  for (const rc of reminderCycles) {
    if (rc.deleted || rc.apartmentId !== apartmentId) continue;
    const coreLabel = CORE_GROUP_LABELS[rc.coreGroup] || rc.coreGroup;

    if (rc.firstRemindedAt && /^\d{4}-\d{2}-\d{2}/.test(rc.firstRemindedAt)) {
      const d1 = rc.firstRemindedAt.slice(0, 10);
      contactMilestones.push({
        kind: 'contact_milestone',
        id: `rem1__${rc.id}__${d1}`,
        sortDate: d1,
        sortTie: rc.firstRemindedAt,
        dateLabel: formatDateVN(d1),
        milestoneType: 'remind_1',
        label: `Đã nhắc lần 1 (${coreLabel})`,
        detail: rc.forDueDate ? `Đợt hạn ${formatDateVN(rc.forDueDate)}` : undefined,
      });
    }

    if (
      rc.remindCount >= 2 &&
      rc.lastRemindedAt &&
      /^\d{4}-\d{2}-\d{2}/.test(rc.lastRemindedAt) &&
      rc.lastRemindedAt !== rc.firstRemindedAt
    ) {
      const d2 = rc.lastRemindedAt.slice(0, 10);
      contactMilestones.push({
        kind: 'contact_milestone',
        id: `rem2__${rc.id}__${d2}`,
        sortDate: d2,
        sortTie: rc.lastRemindedAt,
        dateLabel: formatDateVN(d2),
        milestoneType: 'remind_2',
        label: `Đã nhắc lần 2 (${coreLabel})`,
        detail: rc.forDueDate ? `Đợt hạn ${formatDateVN(rc.forDueDate)}` : undefined,
      });
    }

    if (
      rc.stoppedAt &&
      /^\d{4}-\d{2}-\d{2}/.test(rc.stoppedAt) &&
      (rc.stoppedReason === 'khong_nhu_cau' || rc.stoppedReason === 'khong_phan_hoi')
    ) {
      const ds = rc.stoppedAt.slice(0, 10);
      contactMilestones.push({
        kind: 'contact_milestone',
        id: `stop__${rc.id}__${ds}`,
        sortDate: ds,
        sortTie: rc.stoppedAt,
        dateLabel: formatDateVN(ds),
        milestoneType: 'remind_stopped',
        label:
          rc.stoppedReason === 'khong_nhu_cau'
            ? `Khách báo chưa có nhu cầu (${coreLabel})`
            : `Đã dừng nhắc (${coreLabel})`,
      });
    }
  }

  for (const job of aptJobs) {
    if (job.thankYouSentAt && /^\d{4}-\d{2}-\d{2}/.test(job.thankYouSentAt)) {
      const dt = job.thankYouSentAt.slice(0, 10);
      contactMilestones.push({
        kind: 'contact_milestone',
        id: `ty__${job.id}__${dt}`,
        sortDate: dt,
        sortTie: job.thankYouSentAt,
        dateLabel: formatDateVN(dt),
        milestoneType: 'thank_you',
        label: 'Đã gửi tin cảm ơn sau thi công',
        detail: job.executionDate ? `Sau việc ngày ${formatDateVN(job.executionDate)}` : undefined,
      });
    }
  }

  const combined: ApartmentTimelineEntry[] = includeContactMilestones
    ? [...jobEntries, ...contactMilestones]
    : [...jobEntries];

  combined.sort((a, b) => {
    const cmpDate = (b.sortDate || '').localeCompare(a.sortDate || '');
    if (cmpDate !== 0) return cmpDate;
    // Cùng ngày: ưu tiên hiện việc thi công lên trên mốc liên hệ để dễ đọc
    if (a.kind !== b.kind) return a.kind === 'job' ? -1 : 1;
    return (b.sortTie || '').localeCompare(a.sortTie || '');
  });

  return {
    entries: combined,
    totalJobsCount: aptJobs.length,
    filteredJobsCount: jobEntries.length,
    contactMilestoneCount: contactMilestones.length,
    countsByServiceType,
  };
}

// =========================================================================
// 4. CHẾ ĐỘ "CHO KHÁCH XEM" & DỮ LIỆU HỒ SƠ MÁY (TUYỆT ĐỐI KHÔNG RÒ RỈ NỘI BỘ)
// =========================================================================

export interface CustomerViewTimelineItem {
  jobId: string;
  dateISO: string;
  dateLabel: string;
  primaryServiceType: ServiceType;
  serviceLabels: string[];
  machineLabel?: string;
  itemsSummary: string;
  /** Kết quả kiểm tra đã xác nhận tại máy gửi khách (Chặng 6F — chỉ có khi >= 1 dòng) */
  inspectionFindings?: string[];
  tdsLines: ReceiptTdsLine[];
  beforeAfterPhotos: JobPhoto[];
}

export interface CustomerViewMachineBlock {
  machineId: string;
  displayName: string;
  brand: string;
  model: string;
  machineTypeLabel?: string;
  coreCount?: number;
  purchaseDateLabel: string;
  coreDiagram: CoreAgeBar[];
  tdsHealth: MachineTdsHealth;
}

export interface CustomerViewModel {
  apartmentLabel: string;
  projectLabel: string;
  generatedDateISO: string;
  generatedDateLabel: string;
  /** Thông tin Hồ sơ của tôi (chủ app) — KHÔNG chứa SĐT chủ nhà hay khách thuê */
  shopName: string;
  shopPhone: string;
  shopArea: string;
  shopBio: string;
  machines: CustomerViewMachineBlock[];
  timeline: CustomerViewTimelineItem[];
  /** Ảnh Trước/Sau gần nhất để đưa vào ảnh Hồ sơ máy */
  featuredBeforeAfterPhotos: JobPhoto[];
}

/**
 * Xây dựng dữ liệu sạch 100% cho Chế độ "Cho khách xem" & ảnh "Hồ sơ máy".
 * TỰ ẨN TUYỆT ĐỐI:
 * - giá tiền, trạng thái thanh toán, giá vốn, hoa hồng, lợi nhuận
 * - nhãn riêng tư (và toàn bộ nhãn nội bộ)
 * - ghi chú nội bộ (apartment.notes, machine.notes, job.notes, contact.notes)
 * - Sổ tay sự cố / actualCause / symptoms nội bộ
 * - mốc liên hệ (reminderCycles, thankYouSentAt)
 * - SĐT của chủ nhà, khách thuê, người thuê cũ, người giới thiệu
 */
export function buildCustomerViewModel(params: {
  apartment: Apartment;
  machines: Machine[];
  jobs: Job[];
  photos: JobPhoto[];
  settings: AppSettings;
  today: string;
}): CustomerViewModel {
  const { apartment, machines, jobs, photos, settings, today } = params;
  const bp = settings.businessProfile;

  const apartmentLabel =
    apartment.normalizedUnitCode ||
    apartment.unitCode ||
    apartment.detailAddress ||
    apartment.project;
  const projectLabel = apartment.project || '';

  const aptMachines = machines.filter((m) => !m.deleted && m.apartmentId === apartment.id);
  const aptDoneJobs = jobs
    .filter((j) => !j.deleted && j.apartmentId === apartment.id && j.status === 'da_xong')
    .sort((a, b) => getJobTimelineDate(b).localeCompare(getJobTimelineDate(a)));

  const aptPhotos = photos.filter(
    (p) => !p.deleted && p.apartmentId === apartment.id && (p.category === 'truoc' || p.category === 'sau')
  );
  const photosByJobId = new Map<string, JobPhoto[]>();
  for (const p of aptPhotos) {
    if (!p.jobId) continue;
    const arr = photosByJobId.get(p.jobId) ?? [];
    arr.push(p);
    photosByJobId.set(p.jobId, arr);
  }
  for (const [, arr] of photosByJobId) {
    arr.sort((a, b) => (a.category === 'truoc' ? -1 : b.category === 'truoc' ? 1 : 0));
  }

  const machineMap = new Map(aptMachines.map((m) => [m.id, m]));

  const machineBlocks: CustomerViewMachineBlock[] = aptMachines.map((m) => {
    const mJobs = aptDoneJobs.filter((j) => j.machineId === m.id);
    const diagram = buildMachineCoreAgeDiagram({
      machine: m,
      machineJobs: mJobs,
      settings,
      today,
    });
    const tdsHealth = evaluateMachineTdsHealth({
      machineId: m.id,
      jobs: mJobs,
      settings,
    });
    return {
      machineId: m.id,
      displayName: formatMachineDisplayName(m),
      brand: m.brand || '',
      model: m.model || '',
      machineTypeLabel: m.machineType ? MACHINE_TYPE_LABELS[m.machineType] : undefined,
      coreCount: m.coreCount,
      purchaseDateLabel: m.purchaseDate
        ? formatApproxDateVN(m.purchaseDate)
        : m.purchaseNote || 'Chưa cập nhật',
      coreDiagram: diagram.bars,
      tdsHealth,
    };
  });

  const timeline: CustomerViewTimelineItem[] = aptDoneJobs.map((job) => {
    const dateISO = getJobTimelineDate(job);
    const types =
      job.serviceTypes && job.serviceTypes.length > 0
        ? job.serviceTypes
        : (['thay_loi'] as ServiceType[]);
    const m = job.machineId ? machineMap.get(job.machineId) : undefined;
    const findings = normalizeInspectionFindings(job.inspectionFindings);
    return {
      jobId: job.id,
      dateISO,
      dateLabel: formatDateVN(dateISO),
      primaryServiceType: getPrimaryServiceType(types),
      serviceLabels: types.map((t) => SERVICE_VISUAL_META[t]?.label || SERVICE_LABELS[t] || t),
      machineLabel: m ? formatMachineDisplayName(m) : undefined,
      itemsSummary: formatJobMaterialsSummary(job),
      ...(findings.length > 0 ? { inspectionFindings: findings } : {}),
      tdsLines: buildJobTdsLines(job),
      beforeAfterPhotos: photosByJobId.get(job.id) ?? [],
    };
  });

  // Chọn tối đa 1 ảnh Trước + 1 ảnh Sau mới nhất cho ảnh Hồ sơ máy
  const sortedPhotos = [...aptPhotos].sort((a, b) =>
    (b.takenAt || '').localeCompare(a.takenAt || '')
  );
  const latestBefore = sortedPhotos.find((p) => p.category === 'truoc');
  const latestAfter = sortedPhotos.find((p) => p.category === 'sau');
  const featuredBeforeAfterPhotos: JobPhoto[] = [];
  if (latestBefore) featuredBeforeAfterPhotos.push(latestBefore);
  if (latestAfter) featuredBeforeAfterPhotos.push(latestAfter);

  return {
    apartmentLabel,
    projectLabel,
    generatedDateISO: today,
    generatedDateLabel: formatDateVN(today),
    shopName: bp?.displayName?.trim() || 'Dịch vụ Máy Lọc Nước',
    shopPhone: bp?.phone?.trim() || '',
    shopArea: bp?.serviceArea?.trim() || '',
    shopBio: bp?.shortBio?.trim() || '',
    machines: machineBlocks,
    timeline,
    featuredBeforeAfterPhotos,
  };
}

/**
 * Trích xuất toàn bộ chuỗi văn bản hiển thị trong Chế độ Cho khách xem & ảnh Hồ sơ máy
 * (dùng cả để tạo tóm tắt chia sẻ Zalo và kiểm thử chống rò rỉ dữ liệu nhạy cảm!).
 */
export function buildCustomerViewPlainText(model: CustomerViewModel): string {
  const lines: string[] = [];
  lines.push(`HỒ SƠ MÁY LỌC NƯỚC — ${model.shopName}`);
  lines.push(`Căn hộ: ${model.apartmentLabel}${model.projectLabel ? ` (${model.projectLabel})` : ''}`);
  lines.push(`Ngày cập nhật: ${model.generatedDateLabel}`);

  for (const m of model.machines) {
    lines.push(`Thiết bị: ${m.displayName}${m.coreCount ? ` (${m.coreCount} lõi)` : ''}`);
    lines.push(`Ngày mua/lắp: ${m.purchaseDateLabel}`);
    for (const bar of m.coreDiagram) {
      lines.push(
        `- ${bar.label} (chu kỳ ${bar.cycleMonths} tháng): ${bar.statusText} • Hạn tiếp theo: ${bar.dueDateLabel}`
      );
    }
    if (m.tdsHealth.readings.length > 0) {
      const latest = m.tdsHealth.readings[m.tdsHealth.readings.length - 1];
      const parts: string[] = [];
      if (latest.tdsFeed !== undefined) parts.push(`${TDS_FIELD_LABELS.tdsFeed}: ${latest.tdsFeed} ppm`);
      if (latest.tdsAfterRo !== undefined) parts.push(`${TDS_FIELD_LABELS.tdsAfterRo}: ${latest.tdsAfterRo} ppm`);
      if (latest.tdsAfterFunctional !== undefined) {
        parts.push(`${TDS_FIELD_LABELS.tdsAfterFunctional}: ${latest.tdsAfterFunctional} ppm`);
      }
      if (parts.length > 0) {
        lines.push(`Chỉ số TDS gần nhất (${formatDateVN(latest.date)}): ${parts.join(' | ')}`);
      }
      if (m.tdsHealth.needsRoCheck && m.tdsHealth.warningLabel) {
        lines.push(`Lưu ý TDS: ${m.tdsHealth.warningLabel}`);
      }
      if (m.tdsHealth.functionalAbnormal) {
        const customerFuncNote =
          m.tdsHealth.functionalCustomerNote || m.tdsHealth.functionalNote;
        if (customerFuncNote) {
          lines.push(`Lưu ý TDS: ${customerFuncNote}`);
        }
      }
    }
  }

  if (model.timeline.length > 0) {
    lines.push('Lịch sử bảo trì:');
    for (const item of model.timeline) {
      const tdsText =
        item.tdsLines.length > 0
          ? ` | TDS: ${item.tdsLines.map((l) => `${l.label} ${l.value} ppm`).join(', ')}`
          : '';
      lines.push(
        `• ${item.dateLabel} — ${item.serviceLabels.join(', ')}${item.itemsSummary ? `: ${item.itemsSummary}` : ''}${tdsText}`
      );
      if (item.inspectionFindings && item.inspectionFindings.length > 0) {
        lines.push('  Kết quả kiểm tra:');
        for (const finding of item.inspectionFindings) {
          lines.push(`    • ${finding}`);
        }
      }
    }
  }

  if (model.shopPhone) {
    lines.push(`Liên hệ hỗ trợ: ${model.shopName} — ${model.shopPhone}`);
  }
  return lines.join('\n');
}

// =========================================================================
// 5. LỊCH THI CÔNG TỔNG (lịch tháng, chấm màu theo loại việc, lọc tòa/loại)
// =========================================================================

export type CalendarStatusScope = 'da_xong' | 'da_xong_va_hen';

export interface CalendarJobItem {
  job: Job;
  dateISO: string;
  apartment?: Apartment;
  contact?: Contact;
  buildingKey: string;
  buildingLabel: string;
  primaryServiceType: ServiceType;
  serviceTypes: ServiceType[];
  itemsSummary: string;
  paymentStatus: PaymentStatus;
  paymentStatusLabel: string;
}

export interface CalendarDayCell {
  dateISO: string;
  dayOfMonth: number;
  inCurrentMonth: boolean;
  jobs: CalendarJobItem[];
  /** Danh sách loại việc duy nhất trong ngày (để vẽ chấm màu) */
  serviceTypes: ServiceType[];
}

export interface BuildingFilterOption {
  key: string;
  label: string;
  count: number;
}

export interface WorkCalendarMonthData {
  monthKey: string; // YYYY-MM
  year: number;
  month: number; // 1..12
  /** Lưới đủ tuần từ Thứ 2 đến Chủ Nhật (35 hoặc 42 ô) */
  gridCells: CalendarDayCell[];
  /** Bản đồ ngày -> danh sách việc trong tháng đã lọc */
  jobsByDate: Map<string, CalendarJobItem[]>;
  /** Toàn bộ việc thuộc tháng này (sau khi áp bộ lọc tòa & loại việc) */
  monthJobs: CalendarJobItem[];
  /** Tổng số việc trong tháng (đã lọc theo tòa, trước khi lọc loại nếu cần xem tổng quát) */
  totalJobsInMonth: number;
  /** Đếm số việc theo từng loại việc (mỗi job có thể thuộc >=1 loại) */
  countsByServiceType: Record<ServiceType, number>;
  /** Đếm theo loại việc chính (tổng cộng luôn bằng đúng totalJobsInMonth) */
  primaryCountsByServiceType: Record<ServiceType, number>;
  /** Danh sách tòa/khu có việc để chọn lọc */
  buildingOptions: BuildingFilterOption[];
}

/** Trích nhãn Tòa / Khu vực từ căn hộ (vd: "Rivana – Tòa A2", hoặc tên dự án "Marina Tower") */
export function extractApartmentBuilding(apartment?: Apartment): { key: string; label: string } {
  if (!apartment) {
    return { key: 'khac', label: 'Chưa rõ khu' };
  }
  const project = (apartment.project || '').trim() || 'Nhà riêng / Khác';
  const unit = (apartment.normalizedUnitCode || apartment.unitCode || '').trim().toUpperCase();
  const blockMatch = unit.match(/^([A-Z]{1,2}\d?)[.\-\s]\d/);
  if (blockMatch) {
    const block = blockMatch[1];
    const label = `${project} – Tòa ${block}`;
    return { key: `${project.toLowerCase()}__${block}`, label };
  }
  return { key: project.toLowerCase(), label: project };
}

export function getCalendarJobDate(job: Job): string {
  if (job.status === 'hen') {
    const s = job.scheduledDate || job.executionDate || job.contactDate || job.createdAt || '';
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
  }
  return getJobStatsDate(job);
}

export function buildWorkCalendarMonth(params: {
  monthKey: string; // YYYY-MM
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  filterBuildingKey?: string; // 'all' hoặc building.key
  filterServiceType?: 'all' | ServiceType;
  statusScope?: CalendarStatusScope;
}): WorkCalendarMonthData {
  const {
    monthKey,
    jobs,
    apartments,
    contacts,
    filterBuildingKey = 'all',
    filterServiceType = 'all',
    statusScope = 'da_xong',
  } = params;

  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr) || new Date().getFullYear();
  const month = Number(mStr) || 1;

  const aptMap = new Map(apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const contactMap = new Map(contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));

  const eligibleJobs: CalendarJobItem[] = [];
  const buildingCountMap = new Map<string, { label: string; count: number }>();

  for (const job of jobs) {
    if (job.deleted) continue;
    const isIncludedStatus =
      statusScope === 'da_xong'
        ? job.status === 'da_xong'
        : job.status === 'da_xong' || job.status === 'hen';
    if (!isIncludedStatus) continue;

    const dateISO = getCalendarJobDate(job);
    if (!dateISO) continue;

    const apt = aptMap.get(job.apartmentId);
    const contact = contactMap.get(job.contactId);
    const bldg = extractApartmentBuilding(apt);

    // Đếm danh sách tòa trên toàn bộ dữ liệu hợp lệ (để bộ lọc luôn nhất quán khi chuyển tháng)
    const prevB = buildingCountMap.get(bldg.key);
    if (prevB) prevB.count++;
    else buildingCountMap.set(bldg.key, { label: bldg.label, count: 1 });

    if (!dateISO.startsWith(monthKey)) continue;

    const types =
      job.serviceTypes && job.serviceTypes.length > 0
        ? job.serviceTypes
        : (['thay_loi'] as ServiceType[]);
    const paymentStatus = getEffectivePaymentStatus(job);

    eligibleJobs.push({
      job,
      dateISO,
      apartment: apt,
      contact,
      buildingKey: bldg.key,
      buildingLabel: bldg.label,
      primaryServiceType: getPrimaryServiceType(types),
      serviceTypes: types,
      itemsSummary: formatJobMaterialsSummary(job),
      paymentStatus,
      paymentStatusLabel: PAYMENT_STATUS_LABELS[paymentStatus],
    });
  }

  // Lọc theo tòa trước
  const buildingFiltered =
    filterBuildingKey === 'all'
      ? eligibleJobs
      : eligibleJobs.filter((item) => item.buildingKey === filterBuildingKey);

  // Tính bộ đếm theo loại việc trên tập đã lọc theo tòa (để thanh tóm tắt luôn hiện đủ loại trong tháng/tòa)
  const countsByServiceType: Record<ServiceType, number> = {
    thay_loi: 0,
    sua_chua: 0,
    lap_dat: 0,
    bao_hanh: 0,
    tu_van: 0,
  };
  const primaryCountsByServiceType: Record<ServiceType, number> = {
    thay_loi: 0,
    sua_chua: 0,
    lap_dat: 0,
    bao_hanh: 0,
    tu_van: 0,
  };
  for (const item of buildingFiltered) {
    primaryCountsByServiceType[item.primaryServiceType]++;
    for (const t of new Set(item.serviceTypes)) {
      if (t in countsByServiceType) countsByServiceType[t]++;
    }
  }

  // Lọc tiếp theo loại việc
  const monthJobs =
    filterServiceType === 'all'
      ? buildingFiltered
      : buildingFiltered.filter((item) => item.serviceTypes.includes(filterServiceType));

  const jobsByDate = new Map<string, CalendarJobItem[]>();
  for (const item of monthJobs) {
    const arr = jobsByDate.get(item.dateISO) ?? [];
    arr.push(item);
    jobsByDate.set(item.dateISO, arr);
  }
  for (const [, arr] of jobsByDate) {
    arr.sort((a, b) => {
      const ta = a.job.scheduledTime || '99:99';
      const tb = b.job.scheduledTime || '99:99';
      if (ta !== tb) return ta.localeCompare(tb);
      return (a.apartment?.normalizedUnitCode || '').localeCompare(
        b.apartment?.normalizedUnitCode || ''
      );
    });
  }

  // Tạo lưới lịch tháng từ Thứ 2 đến Chủ Nhật
  const firstDayUTC = new Date(Date.UTC(year, month - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // getUTCDay(): 0 = CN, 1 = T2 ... 6 = T7 -> chuyển sang offset T2 = 0 .. CN = 6
  const startOffset = (firstDayUTC.getUTCDay() + 6) % 7;
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const gridCells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(Date.UTC(year, month - 1, 1 - startOffset + i));
    const cy = cellDate.getUTCFullYear();
    const cm = String(cellDate.getUTCMonth() + 1).padStart(2, '0');
    const cd = String(cellDate.getUTCDate()).padStart(2, '0');
    const dateISO = `${cy}-${cm}-${cd}`;
    const inCurrentMonth = cellDate.getUTCFullYear() === year && cellDate.getUTCMonth() === month - 1;
    const dayJobs = inCurrentMonth ? jobsByDate.get(dateISO) ?? [] : [];
    const uniqueTypes: ServiceType[] = [];
    for (const t of SERVICE_TYPE_ORDER) {
      if (dayJobs.some((dj) => dj.primaryServiceType === t || dj.serviceTypes.includes(t))) {
        uniqueTypes.push(t);
      }
    }
    gridCells.push({
      dateISO,
      dayOfMonth: cellDate.getUTCDate(),
      inCurrentMonth,
      jobs: dayJobs,
      serviceTypes: uniqueTypes,
    });
  }

  const buildingOptions: BuildingFilterOption[] = Array.from(buildingCountMap.entries())
    .map(([key, info]) => ({ key, label: info.label, count: info.count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'vi'));

  return {
    monthKey,
    year,
    month,
    gridCells,
    jobsByDate,
    monthJobs,
    totalJobsInMonth: monthJobs.length,
    countsByServiceType,
    primaryCountsByServiceType,
    buildingOptions,
  };
}

/** Tổng hợp toàn bộ số việc theo các tháng từ danh sách việc (hỗ trợ kiểm thử khớp 92 việc Excel) */
export function summarizeAllCalendarMonths(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  statusScope?: CalendarStatusScope;
}): {
  monthKeys: string[];
  totalJobs: number;
  countsByServiceType: Record<ServiceType, number>;
  primaryCountsByServiceType: Record<ServiceType, number>;
  byMonth: Map<string, WorkCalendarMonthData>;
} {
  const statusScope = params.statusScope ?? 'da_xong';
  const monthKeySet = new Set<string>();
  for (const job of params.jobs) {
    if (job.deleted) continue;
    const ok =
      statusScope === 'da_xong'
        ? job.status === 'da_xong'
        : job.status === 'da_xong' || job.status === 'hen';
    if (!ok) continue;
    const d = getCalendarJobDate(job);
    if (d.length >= 7) monthKeySet.add(d.slice(0, 7));
  }

  const monthKeys = Array.from(monthKeySet).sort();
  const byMonth = new Map<string, WorkCalendarMonthData>();
  let totalJobs = 0;
  const countsByServiceType: Record<ServiceType, number> = {
    thay_loi: 0,
    sua_chua: 0,
    lap_dat: 0,
    bao_hanh: 0,
    tu_van: 0,
  };
  const primaryCountsByServiceType: Record<ServiceType, number> = {
    thay_loi: 0,
    sua_chua: 0,
    lap_dat: 0,
    bao_hanh: 0,
    tu_van: 0,
  };

  for (const mk of monthKeys) {
    const data = buildWorkCalendarMonth({
      monthKey: mk,
      jobs: params.jobs,
      apartments: params.apartments,
      contacts: params.contacts,
      statusScope,
    });
    byMonth.set(mk, data);
    totalJobs += data.totalJobsInMonth;
    for (const t of SERVICE_TYPE_ORDER) {
      countsByServiceType[t] += data.countsByServiceType[t];
      primaryCountsByServiceType[t] += data.primaryCountsByServiceType[t];
    }
  }

  return {
    monthKeys,
    totalJobs,
    countsByServiceType,
    primaryCountsByServiceType,
    byMonth,
  };
}
