import type {
  Apartment,
  AppSettings,
  Contact,
  ContactRole,
  CoreGroup,
  Inquiry,
  Job,
  Machine,
  ReminderCycle,
  ReminderCycleStage,
} from '../types/models';
import { computeInquirySummary, type EvaluatedInquiry } from './inquiryEngine.ts';

export type DueBucket = 'qua_han' | 'trong_7_ngay' | 'trong_30_ngay' | 'chua_den_han' | 'thieu_moc';

export type BaseDateSource = 'job' | 'external' | 'purchase' | 'none';

export interface CoreDueEvaluation {
  cycleId: string;
  machineId: string;
  apartmentId: string;
  coreGroup: CoreGroup;
  baseDate?: string;
  baseSource: BaseDateSource;
  isEstimated: boolean;
  dueDate?: string;
  /** Âm = đã quá hạn, 0 = hôm nay, dương = còn N ngày */
  daysUntilDue?: number;
  overdueDays: number;
  bucket: DueBucket;
  stage: ReminderCycleStage;
  remindCount: number;
  firstRemindedAt?: string;
  lastRemindedAt?: string;
  snoozedUntil?: string;
  stoppedReason?: 'khong_phan_hoi' | 'khong_nhu_cau' | 'da_hen' | 'da_xong';
  stoppedAt?: string;
}

export interface EnrichedDueItem extends CoreDueEvaluation {
  apartment: Apartment;
  machine: Machine;
  /** Người cần liên hệ chính cho thẻ này (nếu là mục "Cần liên hệ chủ nhà" thì ưu tiên chủ nhà) */
  contact?: Contact;
  ownerContact?: Contact;
  tenantContact?: Contact;
  effectiveRole: ContactRole;
  isNeedOwnerContact: boolean;
  /** Khi nhiều lõi của cùng 1 căn được gộp thành 1 thẻ (Chặng 7A.1) */
  mergedCoreItems?: EnrichedDueItem[];
  mergedReasonLabel?: string;
}

export interface TodayDashboardData {
  today: string;
  tomorrow: string;
  scheduledToday: Job[];
  scheduledTomorrow: Job[];
  scheduledOther: Job[];
  overdueItems: EnrichedDueItem[];
  longOverdueItems: EnrichedDueItem[];
  due7Items: EnrichedDueItem[];
  due30Items: EnrichedDueItem[];
  needOwnerContactItems: EnrichedDueItem[];
  waitingReminderItems: EnrichedDueItem[];
  waitingFeedbackJobs: Job[];
  /** NGUỒN DUY NHẤT (Chặng 6E-1): khách hỏi giá đến hạn nhắc hôm nay từ Sổ khách hỏi giá */
  dueInquiries: EvaluatedInquiry[];
  stoppedItems: EnrichedDueItem[];
  missingMilestoneMachineIds: string[];
  summary: {
    overdueMachineCount: number;
    longOverdueMachineCount: number;
    due7MachineCount: number;
    due30MachineCount: number;
    needOwnerMachineCount: number;
    missingMilestoneMachineCount: number;
  };
}

export const ALL_CORE_GROUPS: CoreGroup[] = ['loi_tho', 'cum_chuc_nang', 'loi_ro'];

export function makeReminderCycleId(machineId: string, coreGroup: CoreGroup): string {
  return `${machineId}__${coreGroup}`;
}

function parseISOParts(iso: string): [number, number, number] | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function addDaysISO(isoDate: string, days: number): string {
  const parts = parseISOParts(isoDate);
  if (!parts) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function addMonthsISO(isoDate: string, months: number): string {
  const parts = parseISOParts(isoDate);
  if (!parts) return isoDate;
  const [y, m, day] = parts;
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDay);
  const yyyy = String(targetYear);
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function diffDaysISO(fromISO: string, toISO: string): number {
  const a = parseISOParts(fromISO);
  const b = parseISOParts(toISO);
  if (!a || !b) return 0;
  const t1 = Date.UTC(a[0], a[1] - 1, a[2]);
  const t2 = Date.UTC(b[0], b[1] - 1, b[2]);
  return Math.round((t2 - t1) / 86400000);
}

/**
 * Đánh giá hạn thay lõi & trạng thái đợt nhắc cho 1 máy × 1 nhóm lõi (hàm thuần)
 */
export function evaluateMachineCoreDue(params: {
  machine: Machine;
  coreGroup: CoreGroup;
  machineJobs: Job[];
  settings: AppSettings;
  today: string;
  cycle?: ReminderCycle;
}): CoreDueEvaluation {
  const { machine, coreGroup, machineJobs, settings, today, cycle } = params;
  const cycleId = makeReminderCycleId(machine.id, coreGroup);

  // 1. Tìm mốc gần nhất theo thứ tự ưu tiên:
  //    (1) Lần thay qua mình (job Đã xong) > (2) Lần thay người khác > (3) Ngày mua/lắp máy
  let latestJobDate: string | undefined;
  for (const job of machineJobs) {
    if (job.status !== 'da_xong') continue;
    if (!job.coreGroupsReplaced?.includes(coreGroup)) continue;
    const jobDate = job.executionDate || job.contactDate;
    if (!jobDate) continue;
    if (!latestJobDate || jobDate > latestJobDate) {
      latestJobDate = jobDate;
    }
  }

  let baseDate: string | undefined;
  let baseSource: BaseDateSource = 'none';
  let isEstimated = false;

  if (latestJobDate) {
    baseDate = latestJobDate;
    baseSource = 'job';
    isEstimated = false;
  } else if (machine.externalLastReplaced?.[coreGroup]?.isoDate) {
    const ext = machine.externalLastReplaced[coreGroup]!;
    baseDate = ext.isoDate;
    baseSource = 'external';
    isEstimated = true;
  } else if (machine.purchaseDate?.isoDate) {
    baseDate = machine.purchaseDate.isoDate;
    baseSource = 'purchase';
    isEstimated = true;
  }

  if (!baseDate) {
    return {
      cycleId,
      machineId: machine.id,
      apartmentId: machine.apartmentId,
      coreGroup,
      baseSource: 'none',
      isEstimated: false,
      overdueDays: 0,
      bucket: 'thieu_moc',
      stage: 'chua_nhac',
      remindCount: 0,
    };
  }

  // 2. Tính ngày đến hạn = mốc + chu kỳ (ưu tiên chu kỳ riêng của máy nếu có, không thì lấy Cài đặt)
  const months =
    machine.coreMonths?.[coreGroup] ??
    settings.coreMonths[coreGroup] ??
    (coreGroup === 'loi_tho' ? 9 : coreGroup === 'cum_chuc_nang' ? 18 : 24);
  const dueDate = addMonthsISO(baseDate, months);
  const daysUntilDue = diffDaysISO(today, dueDate);
  const overdueDays = daysUntilDue < 0 ? Math.abs(daysUntilDue) : 0;

  let bucket: DueBucket;
  if (daysUntilDue <= 0) {
    bucket = 'qua_han';
  } else if (daysUntilDue <= 7) {
    bucket = 'trong_7_ngay';
  } else if (daysUntilDue <= 30) {
    bucket = 'trong_30_ngay';
  } else {
    bucket = 'chua_den_han';
  }

  // 3. Kiểm tra nếu đã có việc mới đang Hẹn cho máy & nhóm lõi này sau mốc cũ -> đợt kết thúc
  const hasScheduledFollowUp = machineJobs.some((j) => {
    if (j.status !== 'hen') return false;
    const jDate = j.scheduledDate || j.contactDate || '';
    const coversCore =
      j.coreGroupsReplaced?.includes(coreGroup) ||
      (j.coreGroupsReplaced?.length === 0 && j.serviceTypes.includes('thay_loi'));
    return coversCore && (!jDate || jDate >= baseDate!);
  });

  if (hasScheduledFollowUp) {
    return {
      cycleId,
      machineId: machine.id,
      apartmentId: machine.apartmentId,
      coreGroup,
      baseDate,
      baseSource,
      isEstimated,
      dueDate,
      daysUntilDue,
      overdueDays,
      bucket,
      stage: 'ket_thuc',
      remindCount: cycle?.forDueDate === dueDate ? cycle.remindCount : 0,
      stoppedReason: 'da_hen',
    };
  }

  // 4. Đánh giá trạng thái đợt nhắc (chỉ áp dụng khi cycle khớp đúng forDueDate hiện tại)
  const activeCycle = cycle && cycle.forDueDate === dueDate ? cycle : undefined;
  let stage: ReminderCycleStage = 'chua_nhac';
  let stoppedReason = activeCycle?.stoppedReason;
  let stoppedAt = activeCycle?.stoppedAt;

  if (activeCycle) {
    if (activeCycle.stoppedReason === 'da_xong' || activeCycle.stoppedReason === 'da_hen') {
      stage = 'ket_thuc';
    } else if (activeCycle.stoppedReason === 'khong_nhu_cau' || activeCycle.stoppedReason === 'khong_phan_hoi') {
      stage = 'da_dung';
    } else if (activeCycle.snoozedUntil && today < activeCycle.snoozedUntil) {
      stage = 'hoan';
    } else if (activeCycle.remindCount >= 1 && activeCycle.firstRemindedAt) {
      const daysSinceFirst = diffDaysISO(activeCycle.firstRemindedAt, today);
      if (daysSinceFirst >= settings.reminderStopDays) {
        stage = 'da_dung';
        stoppedReason = 'khong_phan_hoi';
        stoppedAt = addDaysISO(activeCycle.firstRemindedAt, settings.reminderStopDays);
      } else if (activeCycle.remindCount === 1) {
        if (daysSinceFirst >= settings.reminderFollowUpDays) {
          stage = 'can_nhac_2';
        } else {
          stage = 'da_nhac_1';
        }
      } else {
        // Đã nhắc lần 2, đang chờ đủ reminderStopDays (7 ngày) để tự dừng
        stage = 'da_nhac_2';
      }
    }
  }

  return {
    cycleId,
    machineId: machine.id,
    apartmentId: machine.apartmentId,
    coreGroup,
    baseDate,
    baseSource,
    isEstimated,
    dueDate,
    daysUntilDue,
    overdueDays,
    bucket,
    stage,
    remindCount: activeCycle?.remindCount ?? 0,
    firstRemindedAt: activeCycle?.firstRemindedAt,
    lastRemindedAt: activeCycle?.lastRemindedAt,
    snoozedUntil: activeCycle?.snoozedUntil,
    stoppedReason,
    stoppedAt,
  };
}

function resolveApartmentContacts(
  apt: Apartment,
  contactsById: Map<string, Contact>,
  aptJobs: Job[]
): {
  ownerContact?: Contact;
  tenantContact?: Contact;
  primaryContact?: Contact;
  effectiveRole: ContactRole;
} {
  const ownerContact = apt.ownerContactId ? contactsById.get(apt.ownerContactId) : undefined;
  const tenantContact = apt.currentTenantContactId
    ? contactsById.get(apt.currentTenantContactId)
    : undefined;

  let fallbackContact: Contact | undefined;
  if (!ownerContact && !tenantContact) {
    // Lấy người liên hệ gần nhất từ occupancyHistory hoặc job gần nhất
    const lastHist = apt.occupancyHistory?.[apt.occupancyHistory.length - 1];
    if (lastHist) fallbackContact = contactsById.get(lastHist.contactId);
    if (!fallbackContact && aptJobs.length > 0) {
      fallbackContact = contactsById.get(aptJobs[aptJobs.length - 1].contactId);
    }
  }

  let effectiveRole: ContactRole = 'chua_ro';
  if (tenantContact) {
    effectiveRole = 'khach_thue';
  } else if (ownerContact) {
    effectiveRole = 'chu_nha';
  } else if (fallbackContact) {
    effectiveRole = fallbackContact.role;
  }

  const primaryContact = tenantContact ?? ownerContact ?? fallbackContact;
  return { ownerContact, tenantContact, primaryContact, effectiveRole };
}

/**
 * Tổng hợp toàn bộ dữ liệu cho màn hình "Hôm nay" (hàm thuần)
 */
export function computeTodayDashboard(params: {
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  inquiries?: Inquiry[];
  reminderCycles: ReminderCycle[];
  settings: AppSettings;
  today: string;
}): TodayDashboardData {
  const { apartments, machines, contacts, jobs, inquiries = [], reminderCycles, settings, today } =
    params;
  const tomorrow = addDaysISO(today, 1);

  const aptById = new Map(apartments.map((a) => [a.id, a]));
  const contactById = new Map(contacts.map((c) => [c.id, c]));
  const cycleById = new Map(reminderCycles.map((rc) => [rc.id, rc]));

  const jobsByMachine = new Map<string, Job[]>();
  const jobsByApt = new Map<string, Job[]>();
  for (const j of jobs) {
    if (j.machineId) {
      const list = jobsByMachine.get(j.machineId) ?? [];
      list.push(j);
      jobsByMachine.set(j.machineId, list);
    }
    const aList = jobsByApt.get(j.apartmentId) ?? [];
    aList.push(j);
    jobsByApt.set(j.apartmentId, aList);
  }

  // 1. Lịch thi công (việc trạng thái Hẹn) — khách hỏi giá chuyển sang Sổ khách hỏi giá (dueInquiries)
  const scheduledToday: Job[] = [];
  const scheduledTomorrow: Job[] = [];
  const scheduledOther: Job[] = [];
  const waitingFeedbackJobs: Job[] = [];

  for (const j of jobs) {
    if (j.status === 'hen') {
      const d = j.scheduledDate || j.executionDate || '';
      if (d === today) scheduledToday.push(j);
      else if (d === tomorrow) scheduledTomorrow.push(j);
      else scheduledOther.push(j);
    }
  }

  const inquirySummary = computeInquirySummary({
    inquiries,
    todayISO: today,
    settings,
  });

  scheduledOther.sort((a, b) =>
    (a.scheduledDate || a.contactDate || '9999').localeCompare(
      b.scheduledDate || b.contactDate || '9999'
    )
  );

  // 2 & 3. Đánh giá tất cả máy × 3 nhóm lõi
  const overdueItems: EnrichedDueItem[] = [];
  const longOverdueItems: EnrichedDueItem[] = [];
  const due7Items: EnrichedDueItem[] = [];
  const due30Items: EnrichedDueItem[] = [];
  const needOwnerContactItems: EnrichedDueItem[] = [];
  const waitingReminderItems: EnrichedDueItem[] = [];
  const stoppedItems: EnrichedDueItem[] = [];
  const missingMilestoneMachineSet = new Set<string>();

  for (const machine of machines) {
    const apartment = aptById.get(machine.apartmentId);
    if (!apartment) continue;

    const mJobs = jobsByMachine.get(machine.id) ?? [];
    const aJobs = jobsByApt.get(apartment.id) ?? [];
    const { ownerContact, tenantContact, primaryContact, effectiveRole } = resolveApartmentContacts(
      apartment,
      contactById,
      aJobs
    );

    for (const coreGroup of ALL_CORE_GROUPS) {
      const cycle = cycleById.get(makeReminderCycleId(machine.id, coreGroup));
      const evaluation = evaluateMachineCoreDue({
        machine,
        coreGroup,
        machineJobs: mJobs,
        settings,
        today,
        cycle,
      });

      if (evaluation.bucket === 'thieu_moc') {
        if (coreGroup === 'loi_ro' || coreGroup === 'cum_chuc_nang') {
          missingMilestoneMachineSet.add(machine.id);
        }
        continue;
      }

      if (evaluation.bucket === 'chua_den_han') continue;

      // Căn khách thuê đến hạn RO hoặc Cụm chức năng -> mục riêng "Cần liên hệ chủ nhà"
      const isNeedOwnerContact =
        effectiveRole === 'khach_thue' &&
        (coreGroup === 'loi_ro' || coreGroup === 'cum_chuc_nang');

      const enriched: EnrichedDueItem = {
        ...evaluation,
        apartment,
        machine,
        contact: isNeedOwnerContact ? ownerContact ?? primaryContact : primaryContact,
        ownerContact,
        tenantContact,
        effectiveRole,
        isNeedOwnerContact,
      };

      if (evaluation.stage === 'da_dung') {
        stoppedItems.push(enriched);
        continue;
      }

      if (evaluation.stage === 'hoan' || evaluation.stage === 'ket_thuc') {
        continue;
      }

      if (evaluation.stage === 'da_nhac_1' || evaluation.stage === 'da_nhac_2') {
        waitingReminderItems.push(enriched);
        continue;
      }

      // stage === 'chua_nhac' || stage === 'can_nhac_2' -> hiện trên màn hình Hôm nay!
      if (isLongOverdueItem(evaluation, settings)) {
        longOverdueItems.push(enriched);
      } else if (isNeedOwnerContact) {
        needOwnerContactItems.push(enriched);
      } else if (evaluation.bucket === 'qua_han') {
        overdueItems.push(enriched);
      } else if (evaluation.bucket === 'trong_7_ngay') {
        due7Items.push(enriched);
      } else if (evaluation.bucket === 'trong_30_ngay') {
        due30Items.push(enriched);
      }
    }
  }

  // Sắp xếp: ưu tiên "Nhắc lần 2" trước, sau đó đến hạn sớm nhất / quá hạn lâu nhất
  const sortDue = (a: EnrichedDueItem, b: EnrichedDueItem) => {
    const a2 = a.stage === 'can_nhac_2' ? 0 : 1;
    const b2 = b.stage === 'can_nhac_2' ? 0 : 1;
    if (a2 !== b2) return a2 - b2;
    return (a.daysUntilDue ?? 9999) - (b.daysUntilDue ?? 9999);
  };

  overdueItems.sort(sortDue);
  longOverdueItems.sort(sortDue);
  due7Items.sort(sortDue);
  due30Items.sort(sortDue);
  needOwnerContactItems.sort(sortDue);
  waitingReminderItems.sort(sortDue);
  stoppedItems.sort((a, b) => (b.stoppedAt || '').localeCompare(a.stoppedAt || ''));

  const uniqueMachines = (items: EnrichedDueItem[]) => new Set(items.map((x) => x.machineId)).size;

  return {
    today,
    tomorrow,
    scheduledToday,
    scheduledTomorrow,
    scheduledOther,
    overdueItems,
    longOverdueItems,
    due7Items,
    due30Items,
    needOwnerContactItems,
    waitingReminderItems,
    waitingFeedbackJobs,
    dueInquiries: inquirySummary.dueToday,
    stoppedItems,
    missingMilestoneMachineIds: Array.from(missingMilestoneMachineSet),
    summary: {
      overdueMachineCount: uniqueMachines(overdueItems),
      longOverdueMachineCount: uniqueMachines(longOverdueItems),
      due7MachineCount: uniqueMachines(due7Items),
      due30MachineCount: uniqueMachines(due30Items),
      needOwnerMachineCount: uniqueMachines(needOwnerContactItems),
      missingMilestoneMachineCount: missingMilestoneMachineSet.size,
    },
  };
}

export function isLongOverdueItem(
  evaluation: Pick<CoreDueEvaluation, 'bucket' | 'overdueDays'>,
  settings: Pick<AppSettings, 'longOverdueMonths'>
): boolean {
  const months = settings.longOverdueMonths ?? 12;
  if (months <= 0) return false;
  return evaluation.bucket === 'qua_han' && evaluation.overdueDays > months * 30;
}

export function formatOverdueLabel(item: Pick<CoreDueEvaluation, 'daysUntilDue' | 'overdueDays'>): string {
  const d = item.daysUntilDue ?? 0;
  if (d < 0) {
    const abs = Math.abs(d);
    if (abs >= 60) {
      const months = Math.floor(abs / 30);
      const rem = abs % 30;
      return rem > 0 ? `Quá hạn ${months} tháng ${rem} ngày` : `Quá hạn ${months} tháng`;
    }
    return `Quá hạn ${abs} ngày`;
  }
  if (d === 0) return 'Đến hạn hôm nay';
  return `Còn ${d} ngày`;
}

const CORE_GROUP_SHORT_ORDER: CoreGroup[] = ['loi_tho', 'loi_ro', 'cum_chuc_nang'];
const CORE_GROUP_SHORT_LABEL: Record<CoreGroup, string> = {
  loi_tho: 'Lõi thô',
  loi_ro: 'Lõi RO',
  cum_chuc_nang: 'Cụm 5-10',
};

/**
 * Gộp các thẻ trùng cùng 1 căn thành 1 thẻ duy nhất, liệt kê đủ các lõi (vd: "Lõi RO + Cụm 5-10 quá hạn").
 */
export function groupDueItemsByApartment(items: EnrichedDueItem[]): EnrichedDueItem[] {
  const byApt = new Map<string, EnrichedDueItem[]>();
  for (const item of items) {
    const arr = byApt.get(item.apartmentId);
    if (arr) arr.push(item);
    else byApt.set(item.apartmentId, [item]);
  }

  const grouped: EnrichedDueItem[] = [];
  for (const group of byApt.values()) {
    if (group.length === 1) {
      grouped.push(group[0]);
      continue;
    }
    const primary = group[0];
    const distinctCores = CORE_GROUP_SHORT_ORDER.filter((cg) =>
      group.some((x) => x.coreGroup === cg)
    );
    const coreNames = distinctCores.map((cg) => CORE_GROUP_SHORT_LABEL[cg]).join(' + ');
    const hasOverdue = group.some((x) => x.bucket === 'qua_han');
    const mergedReasonLabel =
      distinctCores.length > 1
        ? `${coreNames} ${hasOverdue ? 'quá hạn' : 'sắp đến hạn'}`
        : `${CORE_GROUP_SHORT_LABEL[primary.coreGroup]} (${group.length} máy) ${hasOverdue ? 'quá hạn' : 'sắp đến hạn'}`;

    grouped.push({
      ...primary,
      mergedCoreItems: group,
      mergedReasonLabel,
    });
  }
  return grouped;
}
