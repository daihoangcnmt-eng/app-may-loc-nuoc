import type {
  Apartment,
  AppSettings,
  ApproxDate,
  Contact,
  ContactRole,
  DatePrecision,
  Job,
  Machine,
  ReminderCycle,
} from '../types/models.ts';
import {
  ALL_CORE_GROUPS,
  diffDaysISO,
  evaluateMachineCoreDue,
  formatOverdueLabel,
  isLongOverdueItem,
  makeReminderCycleId,
  type CoreDueEvaluation,
  type DueBucket,
} from './dueEngine.ts';
import { normalizeUnitCode } from './unitCode.ts';
import { formatDateVN, SERVICE_LABELS } from './format.ts';
import { getEffectivePaymentStatus, PAYMENT_STATUS_LABELS } from './paymentEngine.ts';
import { slugText } from './reviewEngine.ts';
import { normalizePhoneVN } from './zalo.ts';

export interface ApartmentContactBundle {
  ownerContact?: Contact;
  tenantContact?: Contact;
  primaryContact?: Contact;
  effectiveRole: ContactRole;
  allRelatedContacts: Contact[];
}

export interface ApartmentCoreSummary {
  worstBucket: DueBucket;
  isDue: boolean;
  isLongOverdue?: boolean;
  label: string;
  mostUrgentEval?: CoreDueEvaluation;
  evaluationsByMachine: Map<string, CoreDueEvaluation[]>;
  missingMilestoneCount: number;
}

export function resolveApartmentContactBundle(
  apt: Apartment,
  contactsById: Map<string, Contact>,
  aptJobs: Job[]
): ApartmentContactBundle {
  const ownerContact = apt.ownerContactId ? contactsById.get(apt.ownerContactId) : undefined;
  const tenantContact = apt.currentTenantContactId
    ? contactsById.get(apt.currentTenantContactId)
    : undefined;

  let fallbackContact: Contact | undefined;
  if (!ownerContact && !tenantContact) {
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

  const relatedMap = new Map<string, Contact>();
  if (ownerContact) relatedMap.set(ownerContact.id, ownerContact);
  if (tenantContact) relatedMap.set(tenantContact.id, tenantContact);
  if (fallbackContact) relatedMap.set(fallbackContact.id, fallbackContact);
  for (const h of apt.occupancyHistory ?? []) {
    const c = contactsById.get(h.contactId);
    if (c) relatedMap.set(c.id, c);
  }
  for (const j of aptJobs) {
    const c = contactsById.get(j.contactId);
    if (c) relatedMap.set(c.id, c);
  }

  return {
    ownerContact,
    tenantContact,
    primaryContact,
    effectiveRole,
    allRelatedContacts: Array.from(relatedMap.values()),
  };
}

const BUCKET_PRIORITY: Record<DueBucket, number> = {
  qua_han: 0,
  trong_7_ngay: 1,
  trong_30_ngay: 2,
  chua_den_han: 3,
  thieu_moc: 4,
};

export function evaluateApartmentCores(params: {
  machines: Machine[];
  jobsByMachine: Map<string, Job[]>;
  cycleById: Map<string, ReminderCycle>;
  settings: AppSettings;
  today: string;
}): ApartmentCoreSummary {
  const { machines, jobsByMachine, cycleById, settings, today } = params;
  const evaluationsByMachine = new Map<string, CoreDueEvaluation[]>();

  let worstBucket: DueBucket = 'thieu_moc';
  let mostUrgentEval: CoreDueEvaluation | undefined;
  let missingMilestoneCount = 0;
  let hasActiveDue = false;

  for (const machine of machines) {
    const mJobs = jobsByMachine.get(machine.id) ?? [];
    const evals: CoreDueEvaluation[] = [];

    for (const coreGroup of ALL_CORE_GROUPS) {
      const cycle = cycleById.get(makeReminderCycleId(machine.id, coreGroup));
      const ev = evaluateMachineCoreDue({
        machine,
        coreGroup,
        machineJobs: mJobs,
        settings,
        today,
        cycle,
      });
      evals.push(ev);

      if (ev.bucket === 'thieu_moc') {
        missingMilestoneCount++;
      }

      if (
        ev.bucket === 'trong_7_ngay' ||
        ev.bucket === 'trong_30_ngay' ||
        (ev.bucket === 'qua_han' && !isLongOverdueItem(ev, settings))
      ) {
        hasActiveDue = true;
      }

      const curPrio = BUCKET_PRIORITY[ev.bucket];
      const worstPrio = BUCKET_PRIORITY[worstBucket];
      if (
        !mostUrgentEval ||
        curPrio < worstPrio ||
        (curPrio === worstPrio &&
          ev.daysUntilDue !== undefined &&
          (mostUrgentEval.daysUntilDue === undefined ||
            ev.daysUntilDue < mostUrgentEval.daysUntilDue))
      ) {
        worstBucket = ev.bucket;
        mostUrgentEval = ev;
      }
    }

    evaluationsByMachine.set(machine.id, evals);
  }

  let label = 'Chưa có mốc lõi';
  if (mostUrgentEval && mostUrgentEval.bucket !== 'thieu_moc') {
    if (
      mostUrgentEval.bucket === 'qua_han' ||
      mostUrgentEval.bucket === 'trong_7_ngay' ||
      mostUrgentEval.bucket === 'trong_30_ngay'
    ) {
      label = formatOverdueLabel(mostUrgentEval);
    } else if (mostUrgentEval.dueDate) {
      label = `Ổn • hạn ${mostUrgentEval.dueDate.slice(5, 7)}/${mostUrgentEval.dueDate.slice(0, 4)}`;
    } else {
      label = 'Còn hạn';
    }
  } else if (machines.length === 0) {
    label = 'Chưa có máy';
  }

  const isLongOverdue =
    !hasActiveDue &&
    worstBucket === 'qua_han' &&
    Boolean(mostUrgentEval && isLongOverdueItem(mostUrgentEval, settings));
  const isDue = hasActiveDue;

  return {
    worstBucket,
    isDue,
    isLongOverdue,
    label,
    mostUrgentEval,
    evaluationsByMachine,
    missingMilestoneCount,
  };
}

export function formatApproxDateVN(approx?: ApproxDate): string {
  if (!approx?.isoDate) return 'Chưa rõ';
  if (approx.precision === 'year') {
    return approx.label || `Năm ${approx.isoDate.slice(0, 4)}`;
  }
  if (approx.precision === 'month') {
    return `${approx.isoDate.slice(5, 7)}/${approx.isoDate.slice(0, 4)}`;
  }
  return formatDateVN(approx.isoDate);
}

export function buildApproxDate(params: {
  precision: DatePrecision;
  exactDate?: string;
  month?: number;
  year?: number;
}): ApproxDate | undefined {
  const { precision, exactDate, month, year } = params;
  if (precision === 'exact') {
    if (!exactDate) return undefined;
    return { isoDate: exactDate, precision: 'exact' };
  }
  const y = Number(year);
  if (!y || y < 2010 || y > 2035) return undefined;
  if (precision === 'year') {
    return {
      isoDate: `${y}-07-01`,
      precision: 'year',
      label: `Năm ${y}`,
    };
  }
  const m = Math.max(1, Math.min(12, Number(month) || 1));
  const mm = String(m).padStart(2, '0');
  return {
    isoDate: `${y}-${mm}-15`,
    precision: 'month',
    label: `${mm}/${y}`,
  };
}

export function matchesApartmentSearch(params: {
  apartment: Apartment;
  contacts: Contact[];
  query: string;
}): boolean {
  const q = params.query.trim();
  if (!q) return true;
  const qLower = q.toLowerCase();
  const qSlug = slugText(q);
  const qCompact = qLower.replace(/[\s.,-]+/g, '');
  const qNormUnit = normalizeUnitCode(q).toLowerCase();
  const qPhone = normalizePhoneVN(q);
  const qDigits = q.replace(/\D/g, '');

  const apt = params.apartment;
  const unitCompact = (apt.normalizedUnitCode || apt.unitCode || '')
    .toLowerCase()
    .replace(/[\s.,-]+/g, '');

  if (
    qNormUnit &&
    apt.normalizedUnitCode &&
    apt.normalizedUnitCode.toLowerCase().includes(qNormUnit)
  ) {
    return true;
  }
  if (unitCompact && qCompact && unitCompact.includes(qCompact)) {
    return true;
  }
  if (slugText(apt.project).includes(qSlug)) return true;
  if (slugText(apt.detailAddress).includes(qSlug)) return true;
  if (slugText(apt.unitCode).includes(qSlug)) return true;

  for (const c of params.contacts) {
    if (slugText(c.name).includes(qSlug)) return true;
    if (c.zaloName && slugText(c.zaloName).includes(qSlug)) return true;
    if (c.facebookName && slugText(c.facebookName).includes(qSlug)) return true;
    if (c.phone) {
      const cPhone = normalizePhoneVN(c.phone);
      const cRawDigits = c.phone.replace(/\D/g, '');
      if (
        (qPhone && cPhone.includes(qPhone)) ||
        cPhone.includes(qCompact) ||
        (qDigits.length >= 3 && (cPhone.includes(qDigits) || cRawDigits.includes(qDigits)))
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface RecentlyCompletedJobItem {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  unitLabel: string;
  projectLabel: string;
  dateISO: string;
  dateLabel: string;
  /** Giờ hoàn thành dạng HH:mm (giờ VN) */
  timeLabel: string;
  serviceLabel: string;
  collectedAmount: number;
  paymentStatus: ReturnType<typeof getEffectivePaymentStatus>;
  paymentStatusLabel: string;
  isToday: boolean;
}

function formatTimeHHmmVN(isoStr?: string, fallbackHHmm?: string): string {
  if (isoStr && /T\d{2}:\d{2}/.test(isoStr)) {
    const ms = Date.parse(isoStr);
    if (Number.isFinite(ms)) {
      const vn = new Date(ms + 7 * 60 * 60 * 1000);
      const hh = String(vn.getUTCHours()).padStart(2, '0');
      const mm = String(vn.getUTCMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    }
  }
  if (fallbackHHmm && /^\d{1,2}:\d{2}/.test(fallbackHHmm)) {
    return fallbackHHmm.slice(0, 5);
  }
  return '—';
}

/**
 * Mục "Vừa làm xong" trên màn Hôm nay (Chặng 6D.1):
 * Lấy các việc Đã xong trong hôm nay + `daysWindow` (mặc định 7) ngày gần nhất, mới nhất lên trên.
 */
export function getRecentlyCompletedJobs(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  todayISO: string;
  daysWindow?: number;
}): RecentlyCompletedJobItem[] {
  const daysWindow = Math.max(0, params.daysWindow ?? 7);
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));

  const rows: Array<{ sortKey: string; item: RecentlyCompletedJobItem }> = [];

  for (const job of params.jobs) {
    if (job.deleted || job.status !== 'da_xong') continue;
    const dateISO = (job.executionDate || job.contactDate || job.updatedAt || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) continue;
    const daysAgo = diffDaysISO(dateISO, params.todayISO);
    if (daysAgo < 0 || daysAgo > daysWindow) continue;

    const apt = aptMap.get(job.apartmentId);
    const ct = ctMap.get(job.contactId);
    const unitLabel =
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || ct?.name || 'Khách hàng';
    const projectLabel = apt?.project || '';
    const serviceLabel =
      (job.serviceTypes ?? []).map((s) => SERVICE_LABELS[s] || s).join(', ') || 'Bảo trì';
    const paymentStatus = getEffectivePaymentStatus(job);
    const paymentStatusLabel = PAYMENT_STATUS_LABELS[paymentStatus];
    const ts = job.updatedAt || job.createdAt || '';
    const timeLabel = formatTimeHHmmVN(ts, job.scheduledTime);

    rows.push({
      sortKey: `${dateISO}|${ts}|${job.id}`,
      item: {
        job,
        apartment: apt,
        contact: ct,
        unitLabel,
        projectLabel,
        dateISO,
        dateLabel: dateISO === params.todayISO ? 'Hôm nay' : formatDateVN(dateISO),
        timeLabel,
        serviceLabel,
        collectedAmount: Math.max(0, Math.round(Number(job.collectedAmount) || 0)),
        paymentStatus,
        paymentStatusLabel,
        isToday: dateISO === params.todayISO,
      },
    });
  }

  rows.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  return rows.map((r) => r.item);
}

/** Khóa sắp xếp "Làm gần đây nhất" cho Tab Căn hộ (mới làm gần nhất lớn nhất; chưa làm = '') */
export function getApartmentLastDoneSortKey(aptJobs: Job[]): string {
  let best = '';
  for (const j of aptJobs) {
    if (j.deleted || j.status !== 'da_xong') continue;
    const d = (j.executionDate || j.contactDate || j.updatedAt || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const key = `${d}|${j.updatedAt || j.createdAt || ''}`;
    if (key > best) best = key;
  }
  return best;
}

export function apartmentHasReferrer(
  apt: Apartment,
  contacts: Contact[],
  aptJobs: Job[]
): boolean {
  if (apt.defaultReferrerId) return true;
  if (contacts.some((c) => Boolean(c.referrerId))) return true;
  if (aptJobs.some((j) => Boolean(j.referrerId))) return true;
  return false;
}

/**
 * Hàm thuần tính toán kết quả gộp 2 (hoặc nhiều) căn hộ về 1 căn giữ lại.
 */
export function buildMergedApartmentPlan(params: {
  keepApt: Apartment;
  removeApts: Apartment[];
  allMachines: Machine[];
  allJobs: Job[];
  allReminderCycles: ReminderCycle[];
  preferredUnitCode?: string;
  nowISO: string;
}): {
  updatedKeepApt: Apartment;
  machinesToPut: Machine[];
  machineIdsToDelete: string[];
  jobsToPut: Job[];
  cyclesToPut: ReminderCycle[];
  cycleIdsToDelete: string[];
  apartmentIdsToDelete: string[];
} {
  const { keepApt, removeApts, allMachines, allJobs, allReminderCycles, preferredUnitCode, nowISO } =
    params;

  const removeAptIds = new Set(removeApts.map((a) => a.id));

  const mergedApt: Apartment = {
    ...keepApt,
    unitCode: preferredUnitCode?.trim() || keepApt.normalizedUnitCode || keepApt.unitCode,
    normalizedUnitCode:
      normalizeUnitCode(preferredUnitCode || '') ||
      keepApt.normalizedUnitCode ||
      removeApts.find((a) => a.normalizedUnitCode)?.normalizedUnitCode ||
      '',
    occupancyHistory: [...(keepApt.occupancyHistory ?? [])],
    updatedAt: nowISO,
  };

  const noteParts = new Set<string>();
  if (keepApt.notes?.trim()) noteParts.add(keepApt.notes.trim());

  const histSig = new Set(
    mergedApt.occupancyHistory.map((h) => `${h.contactId}|${h.role}|${h.isCurrent ? '1' : '0'}`)
  );

  for (const rem of removeApts) {
    if (!mergedApt.ownerContactId && rem.ownerContactId) {
      mergedApt.ownerContactId = rem.ownerContactId;
    }
    if (!mergedApt.currentTenantContactId && rem.currentTenantContactId) {
      mergedApt.currentTenantContactId = rem.currentTenantContactId;
    }
    if (!mergedApt.mapsLink && rem.mapsLink) {
      mergedApt.mapsLink = rem.mapsLink;
    }
    if (!mergedApt.defaultReferrerId && rem.defaultReferrerId) {
      mergedApt.defaultReferrerId = rem.defaultReferrerId;
    }
    if (!mergedApt.detailAddress && rem.detailAddress) {
      mergedApt.detailAddress = rem.detailAddress;
    }
    if (rem.notes?.trim()) {
      noteParts.add(rem.notes.trim());
    }
    for (const h of rem.occupancyHistory ?? []) {
      const sig = `${h.contactId}|${h.role}|${h.isCurrent ? '1' : '0'}`;
      if (!histSig.has(sig)) {
        histSig.add(sig);
        mergedApt.occupancyHistory.push({ ...h });
      }
    }
  }

  mergedApt.notes = noteParts.size > 0 ? Array.from(noteParts).join('\n') : undefined;

  const keepMachines = allMachines
    .filter((m) => m.apartmentId === keepApt.id)
    .map((m) => ({
      ...m,
      externalLastReplaced: m.externalLastReplaced ? { ...m.externalLastReplaced } : undefined,
    }));
  const removeMachines = allMachines.filter((m) => removeAptIds.has(m.apartmentId));

  const machineIdMap = new Map<string, string>();
  const machinesToPut: Machine[] = [...keepMachines];
  const machineIdsToDelete: string[] = [];

  const isUnknownBrand = (b?: string) => !b || slugText(b) === 'chua ro hang';

  for (const rm of removeMachines) {
    const matchTarget = machinesToPut.find((km) => {
      const sameBrand =
        !isUnknownBrand(km.brand) &&
        !isUnknownBrand(rm.brand) &&
        slugText(km.brand) === slugText(rm.brand);
      const sameModel =
        !km.model?.trim() ||
        !rm.model?.trim() ||
        slugText(km.model) === slugText(rm.model);

      if (sameBrand && sameModel) return true;
      if (
        isUnknownBrand(rm.brand) &&
        !rm.model?.trim() &&
        !rm.purchaseDate &&
        !rm.externalLastReplaced
      ) {
        return true;
      }
      if (
        isUnknownBrand(km.brand) &&
        !km.model?.trim() &&
        !km.purchaseDate &&
        !km.externalLastReplaced
      ) {
        return true;
      }
      return false;
    });

    if (matchTarget) {
      if (isUnknownBrand(matchTarget.brand) && !isUnknownBrand(rm.brand)) {
        matchTarget.brand = rm.brand;
      }
      if (!matchTarget.machineType && rm.machineType) {
        matchTarget.machineType = rm.machineType;
      }
      if (!matchTarget.coreCount && rm.coreCount) {
        matchTarget.coreCount = rm.coreCount;
      }
      if (!matchTarget.model?.trim() && rm.model?.trim()) {
        matchTarget.model = rm.model;
      }
      if (!matchTarget.purchaseDate && rm.purchaseDate) {
        matchTarget.purchaseDate = rm.purchaseDate;
      }
      if (!matchTarget.purchaseNote && rm.purchaseNote) {
        matchTarget.purchaseNote = rm.purchaseNote;
      }
      if (rm.externalLastReplaced) {
        matchTarget.externalLastReplaced = {
          ...(rm.externalLastReplaced ?? {}),
          ...(matchTarget.externalLastReplaced ?? {}),
        };
      }
      if (rm.notes?.trim() && !matchTarget.notes?.includes(rm.notes.trim())) {
        matchTarget.notes = [matchTarget.notes, rm.notes.trim()].filter(Boolean).join('\n');
      }
      matchTarget.updatedAt = nowISO;
      machineIdMap.set(rm.id, matchTarget.id);
      machineIdsToDelete.push(rm.id);
    } else {
      machinesToPut.push({
        ...rm,
        apartmentId: keepApt.id,
        updatedAt: nowISO,
      });
    }
  }

  const jobsToPut: Job[] = [];
  for (const job of allJobs) {
    const needsAptUpdate = removeAptIds.has(job.apartmentId);
    const remappedMachineId = job.machineId ? machineIdMap.get(job.machineId) : undefined;
    if (needsAptUpdate || remappedMachineId) {
      jobsToPut.push({
        ...job,
        apartmentId: keepApt.id,
        machineId: remappedMachineId ?? job.machineId,
        updatedAt: nowISO,
      });
    }
  }

  const existingCycleIds = new Set(allReminderCycles.map((c) => c.id));
  const cyclesToPut: ReminderCycle[] = [];
  const cycleIdsToDelete: string[] = [];

  for (const cycle of allReminderCycles) {
    const needsAptUpdate = removeAptIds.has(cycle.apartmentId);
    const remappedMachineId = machineIdMap.get(cycle.machineId);
    if (!needsAptUpdate && !remappedMachineId) continue;

    const targetMachineId = remappedMachineId ?? cycle.machineId;
    const newId = makeReminderCycleId(targetMachineId, cycle.coreGroup);
    if (newId !== cycle.id) {
      cycleIdsToDelete.push(cycle.id);
      if (!existingCycleIds.has(newId)) {
        cyclesToPut.push({
          ...cycle,
          id: newId,
          machineId: targetMachineId,
          apartmentId: keepApt.id,
          updatedAt: nowISO,
        });
        existingCycleIds.add(newId);
      }
    } else {
      cyclesToPut.push({
        ...cycle,
        apartmentId: keepApt.id,
        updatedAt: nowISO,
      });
    }
  }

  return {
    updatedKeepApt: mergedApt,
    machinesToPut,
    machineIdsToDelete,
    jobsToPut,
    cyclesToPut,
    cycleIdsToDelete,
    apartmentIdsToDelete: removeApts.map((a) => a.id),
  };
}
