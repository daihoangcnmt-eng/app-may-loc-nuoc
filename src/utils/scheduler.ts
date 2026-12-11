import type {
  Apartment,
  AppSettings,
  Contact,
  DayOfWeekKey,
  DayWorkingHours,
  Job,
  ServiceType,
} from '../types/models.ts';
import { addDaysISO } from './dueEngine.ts';
import { slugText } from './reviewEngine.ts';

export const FALLBACK_SERVICE_DURATIONS: Record<ServiceType, number> = {
  thay_loi: 45,
  sua_chua: 60,
  lap_dat: 90,
  tu_van: 30,
  bao_hanh: 45,
};

export const FALLBACK_WORKING_HOURS: Record<DayOfWeekKey, DayWorkingHours> = {
  mon: { enabled: true, start: '08:00', end: '20:00' },
  tue: { enabled: true, start: '08:00', end: '20:00' },
  wed: { enabled: true, start: '08:00', end: '20:00' },
  thu: { enabled: true, start: '08:00', end: '20:00' },
  fri: { enabled: true, start: '08:00', end: '20:00' },
  sat: { enabled: true, start: '08:00', end: '20:00' },
  sun: { enabled: true, start: '08:00', end: '20:00' },
};

export const QUICK_TIME_GROUPS = [
  { label: 'Sáng', times: ['08:00', '09:00', '10:00'] },
  { label: 'Chiều', times: ['14:00', '15:00', '16:00'] },
  { label: 'Tối', times: ['18:00', '19:00'] },
] as const;

export interface ScheduleConflict {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  unitLabel: string;
  contactName: string;
  startMinutes: number;
  endMinutes: number;
  timeRange: string;
  travelMinutes: number;
  sameBuilding: boolean;
  isDirectOverlap: boolean;
}

export interface TimeSlotSuggestion {
  date: string; // ISO YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  isSameDay: boolean;
  isRouteGrouped: boolean;
  groupedWithUnit?: string;
  groupedWithJobId?: string;
  reason?: string;
}

export interface UpcomingAppointment {
  job: Job;
  scheduledDate: string;
  scheduledTime: string;
  minutesUntilStart: number;
}

export function parseTimeToMinutes(hhmm?: string | null): number | null {
  if (!hhmm) return null;
  const m = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function formatMinutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getDayOfWeekKey(isoDate: string): DayOfWeekKey {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return 'mon';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const day = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const map: DayOfWeekKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  return map[day];
}

export function getWorkingHoursForDate(isoDate: string, settings?: AppSettings): DayWorkingHours {
  const key = getDayOfWeekKey(isoDate);
  const custom = settings?.workingHours?.[key];
  if (custom) return custom;
  return FALLBACK_WORKING_HOURS[key];
}

export function getDefaultDurationForServices(
  serviceTypes: ServiceType[],
  settings?: AppSettings
): number {
  const durations = {
    ...FALLBACK_SERVICE_DURATIONS,
    ...(settings?.defaultDurations ?? {}),
  };
  if (!serviceTypes || serviceTypes.length === 0) return durations.thay_loi;
  // Nếu chọn nhiều loại việc cùng lúc, lấy thời lượng lớn nhất (ví dụ lắp đặt 90p > thay lõi 45p)
  let best = 0;
  for (const st of serviceTypes) {
    const d = durations[st] ?? 45;
    if (d > best) best = d;
  }
  return best || 45;
}

export function getJobDurationMinutes(job: Pick<Job, 'durationMinutes' | 'serviceTypes'>, settings?: AppSettings): number {
  if (typeof job.durationMinutes === 'number' && job.durationMinutes > 0) {
    return job.durationMinutes;
  }
  return getDefaultDurationForServices(job.serviceTypes ?? [], settings);
}

const GENERIC_PROJECT_SLUGS = new Set([
  '',
  'nha rieng',
  'nha rieng khac',
  'chua ro du an',
  'khac',
]);

/**
 * Kiểm tra 2 căn hộ có ở cùng tòa/dự án hoặc cùng địa chỉ không.
 * Dùng để tính thời gian di chuyển (5 phút thay vì 30 phút) và ưu tiên gộp tuyến.
 */
export function isSameBuildingOrAddress(
  aptA?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode'>,
  aptB?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode'>
): boolean {
  if (!aptA || !aptB) return false;
  if (aptA.id && aptB.id && aptA.id === aptB.id) return true;

  const projA = slugText(aptA.project || '');
  const projB = slugText(aptB.project || '');
  if (projA && projB && !GENERIC_PROJECT_SLUGS.has(projA) && projA === projB) {
    return true;
  }

  const addrA = slugText(aptA.detailAddress || '');
  const addrB = slugText(aptB.detailAddress || '');
  if (addrA && addrB && addrA.length >= 6 && addrA === addrB) {
    return true;
  }

  return false;
}

export function getTravelMinutesBetween(
  aptA?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode'>,
  aptB?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode'>,
  settings?: AppSettings
): number {
  const sameBuilding = isSameBuildingOrAddress(aptA, aptB);
  if (sameBuilding) {
    return settings?.travelMinutesSameBuilding ?? 5;
  }
  return settings?.travelMinutesDefault ?? 30;
}

export function getApartmentShortLabel(apt?: Pick<Apartment, 'normalizedUnitCode' | 'unitCode' | 'detailAddress' | 'project'>): string {
  if (!apt) return 'Căn hộ';
  return apt.normalizedUnitCode || apt.unitCode || apt.detailAddress || apt.project || 'Căn hộ';
}

/**
 * Kiểm tra chồng lấn giữa lịch đang đặt với các việc trạng thái "Hẹn" cùng ngày
 * (có tính thời lượng + thời gian di chuyển 5 phút nếu cùng tòa / 30 phút nếu khác tòa).
 */
export function checkScheduleConflicts(params: {
  date: string;
  startTime: string;
  durationMinutes: number;
  apartment?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode' | 'unitCode'>;
  existingJobs: Job[];
  apartmentsById: Map<string, Apartment>;
  contactsById?: Map<string, Contact>;
  settings?: AppSettings;
  excludeJobId?: string;
}): ScheduleConflict[] {
  const {
    date,
    startTime,
    durationMinutes,
    apartment,
    existingJobs,
    apartmentsById,
    contactsById,
    settings,
    excludeJobId,
  } = params;

  const startA = parseTimeToMinutes(startTime);
  if (startA === null || !date) return [];
  const durA = Math.max(5, Math.round(durationMinutes || 45));
  const endA = startA + durA;

  const conflicts: ScheduleConflict[] = [];

  for (const job of existingJobs) {
    if (job.id === excludeJobId) continue;
    if (job.status !== 'hen') continue;
    if (job.scheduledDate !== date) continue;

    const startB = parseTimeToMinutes(job.scheduledTime);
    if (startB === null) continue;

    const durB = getJobDurationMinutes(job, settings);
    const endB = startB + durB;

    const aptB = apartmentsById.get(job.apartmentId);
    const sameBuilding = isSameBuildingOrAddress(apartment, aptB);
    const travel = sameBuilding
      ? settings?.travelMinutesSameBuilding ?? 5
      : settings?.travelMinutesDefault ?? 30;

    // Chồng lấn trực tiếp HOẶC không đủ thời gian di chuyển giữa 2 việc
    const hasConflict = startA < endB + travel && startB < endA + travel;
    if (!hasConflict) continue;

    const isDirectOverlap = startA < endB && startB < endA;
    const contact = contactsById?.get(job.contactId);

    conflicts.push({
      job,
      apartment: aptB,
      contact,
      unitLabel: getApartmentShortLabel(aptB),
      contactName: contact?.name || 'Khách hàng',
      startMinutes: startB,
      endMinutes: endB,
      timeRange: `${formatMinutesToTime(startB)}–${formatMinutesToTime(endB)}`,
      travelMinutes: travel,
      sameBuilding,
      isDirectOverlap,
    });
  }

  conflicts.sort((a, b) => a.startMinutes - b.startMinutes);
  return conflicts;
}

/**
 * Gợi ý 3 giờ trống gần nhất trong giờ làm việc (cùng ngày trước, rồi ngày kế tiếp).
 * Ưu tiên "gộp tuyến": nếu cùng ngày có lịch ở cùng tòa/khu vực thì gợi ý ngay trước/sau lịch đó,
 * ghi rõ "Gộp tuyến với [mã căn]".
 */
export function suggestAvailableSlots(params: {
  date: string;
  preferredTime?: string;
  durationMinutes: number;
  apartment?: Pick<Apartment, 'id' | 'project' | 'detailAddress' | 'normalizedUnitCode' | 'unitCode'>;
  existingJobs: Job[];
  apartmentsById: Map<string, Apartment>;
  contactsById?: Map<string, Contact>;
  settings?: AppSettings;
  excludeJobId?: string;
  maxSuggestions?: number;
  minStartMinutesOnFirstDay?: number;
}): TimeSlotSuggestion[] {
  const {
    date,
    preferredTime,
    durationMinutes,
    apartment,
    existingJobs,
    apartmentsById,
    contactsById,
    settings,
    excludeJobId,
    maxSuggestions = 3,
    minStartMinutesOnFirstDay,
  } = params;

  if (!date) return [];
  const dur = Math.max(5, Math.round(durationMinutes || 45));
  const preferredMins = parseTimeToMinutes(preferredTime);
  const results: TimeSlotSuggestion[] = [];
  const seenKeys = new Set<string>();

  const isSlotValid = (checkDate: string, startMins: number, workStart: number, workEnd: number): boolean => {
    if (startMins < workStart) return false;
    if (startMins + dur > workEnd) return false;
    if (checkDate === date && minStartMinutesOnFirstDay !== undefined && startMins < minStartMinutesOnFirstDay) {
      return false;
    }
    const hhmm = formatMinutesToTime(startMins);
    const conflicts = checkScheduleConflicts({
      date: checkDate,
      startTime: hhmm,
      durationMinutes: dur,
      apartment,
      existingJobs,
      apartmentsById,
      contactsById,
      settings,
      excludeJobId,
    });
    return conflicts.length === 0;
  };

  for (let dayOffset = 0; dayOffset <= 7 && results.length < maxSuggestions; dayOffset++) {
    const checkDate = dayOffset === 0 ? date : addDaysISO(date, dayOffset);
    const wh = getWorkingHoursForDate(checkDate, settings);
    if (!wh.enabled) continue;

    const workStart = parseTimeToMinutes(wh.start) ?? 8 * 60;
    const workEnd = parseTimeToMinutes(wh.end) ?? 20 * 60;
    if (workEnd - workStart < dur) continue;

    const dayJobs = existingJobs
      .filter(
        (j) =>
          j.id !== excludeJobId &&
          j.status === 'hen' &&
          j.scheduledDate === checkDate &&
          parseTimeToMinutes(j.scheduledTime) !== null
      )
      .sort(
        (a, b) =>
          (parseTimeToMinutes(a.scheduledTime) ?? 0) - (parseTimeToMinutes(b.scheduledTime) ?? 0)
      );

    // 1. ƯU TIÊN GỘP TUYẾN: nếu cùng ngày có việc cùng tòa / cùng khu vực
    const routeCandidates: Array<{
      startMins: number;
      unitLabel: string;
      jobId: string;
      distance: number;
    }> = [];

    if (apartment) {
      const sameBuildingTravel = settings?.travelMinutesSameBuilding ?? 5;
      for (const other of dayJobs) {
        const otherApt = apartmentsById.get(other.apartmentId);
        if (!isSameBuildingOrAddress(apartment, otherApt)) continue;
        const otherStart = parseTimeToMinutes(other.scheduledTime)!;
        const otherEnd = otherStart + getJobDurationMinutes(other, settings);
        const unitLabel = getApartmentShortLabel(otherApt);

        // Ngay sau lịch cùng tòa (+5 phút)
        const afterStart = otherEnd + sameBuildingTravel;
        if (isSlotValid(checkDate, afterStart, workStart, workEnd)) {
          const dist = preferredMins !== null && dayOffset === 0 ? Math.abs(afterStart - preferredMins) : afterStart;
          routeCandidates.push({ startMins: afterStart, unitLabel, jobId: other.id, distance: dist });
        }

        // Ngay trước lịch cùng tòa (-5 phút - thời lượng)
        const beforeStart = otherStart - sameBuildingTravel - dur;
        if (isSlotValid(checkDate, beforeStart, workStart, workEnd)) {
          const dist = preferredMins !== null && dayOffset === 0 ? Math.abs(beforeStart - preferredMins) : beforeStart;
          routeCandidates.push({ startMins: beforeStart, unitLabel, jobId: other.id, distance: dist });
        }
      }
    }

    routeCandidates.sort((a, b) => a.distance - b.distance || a.startMins - b.startMins);
    for (const rc of routeCandidates) {
      if (results.length >= maxSuggestions) break;
      const startStr = formatMinutesToTime(rc.startMins);
      const key = `${checkDate}|${startStr}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push({
        date: checkDate,
        startTime: startStr,
        endTime: formatMinutesToTime(rc.startMins + dur),
        isSameDay: dayOffset === 0,
        isRouteGrouped: true,
        groupedWithUnit: rc.unitLabel,
        groupedWithJobId: rc.jobId,
        reason: `Gộp tuyến với ${rc.unitLabel}`,
      });
    }

    if (results.length >= maxSuggestions) break;

    // 2. Các khung giờ trống bình thường trong ngày (quét bước 15 phút, chọn gần giờ mong muốn nhất & giãn cách nhau hợp lý)
    const freeSlots: number[] = [];
    for (let t = workStart; t + dur <= workEnd; t += 15) {
      if (isSlotValid(checkDate, t, workStart, workEnd)) {
        freeSlots.push(t);
      }
    }

    if (freeSlots.length === 0) continue;

    // Sắp xếp theo độ gần giờ đang chọn (nếu ngày đầu có preferredTime) và ưu tiên mốc tròn 30 phút
    const ranked = [...freeSlots].sort((a, b) => {
      if (dayOffset === 0 && preferredMins !== null) {
        const da = Math.abs(a - preferredMins);
        const db = Math.abs(b - preferredMins);
        if (da !== db) return da - db;
      }
      const aRound = a % 30 === 0 ? 0 : 1;
      const bRound = b % 30 === 0 ? 0 : 1;
      if (aRound !== bRound) return aRound - bRound;
      return a - b;
    });

    for (const startMins of ranked) {
      if (results.length >= maxSuggestions) break;
      const startStr = formatMinutesToTime(startMins);
      const key = `${checkDate}|${startStr}`;
      if (seenKeys.has(key)) continue;

      // Tránh gợi ý 3 mốc quá sát nhau kiểu 09:00, 09:15, 09:30 khi còn nhiều khung giờ khác
      const tooCloseToExisting = results.some(
        (r) =>
          r.date === checkDate &&
          Math.abs((parseTimeToMinutes(r.startTime) ?? 0) - startMins) < Math.min(dur, 45)
      );
      if (tooCloseToExisting) continue;

      seenKeys.add(key);
      results.push({
        date: checkDate,
        startTime: startStr,
        endTime: formatMinutesToTime(startMins + dur),
        isSameDay: dayOffset === 0,
        isRouteGrouped: false,
      });
    }
  }

  return results;
}

/**
 * Tìm các lịch hẹn sắp diễn ra trong vòng `withinHours` tiếng tới (mặc định 6 tiếng).
 * Bao gồm cả lịch vừa qua tối đa 30 phút để chủ app không bị lỡ khi mở app muộn chút.
 */
export function findUpcomingAppointmentsWithinHours(params: {
  jobs: Job[];
  now: Date;
  withinHours?: number;
}): UpcomingAppointment[] {
  const withinHours = params.withinHours ?? 6;
  const nowMs = params.now.getTime();
  const maxAheadMs = withinHours * 60 * 60 * 1000;
  const maxPastMs = 30 * 60 * 1000;

  const list: UpcomingAppointment[] = [];

  for (const job of params.jobs) {
    if (job.status !== 'hen') continue;
    if (!job.scheduledDate || !job.scheduledTime) continue;

    const dm = job.scheduledDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const tm = job.scheduledTime.match(/^(\d{1,2}):(\d{2})$/);
    if (!dm || !tm) continue;

    const apptDate = new Date(
      Number(dm[1]),
      Number(dm[2]) - 1,
      Number(dm[3]),
      Number(tm[1]),
      Number(tm[2]),
      0,
      0
    );
    const diffMs = apptDate.getTime() - nowMs;

    if (diffMs >= -maxPastMs && diffMs <= maxAheadMs) {
      list.push({
        job,
        scheduledDate: job.scheduledDate,
        scheduledTime: job.scheduledTime,
        minutesUntilStart: Math.round(diffMs / 60000),
      });
    }
  }

  list.sort((a, b) => a.minutesUntilStart - b.minutesUntilStart);
  return list;
}

export function formatCountdownVN(minutesUntilStart: number): string {
  if (minutesUntilStart <= 0) {
    const ago = Math.abs(minutesUntilStart);
    return ago <= 2 ? 'Đang đến giờ hẹn' : `Đã đến giờ (${ago} phút trước)`;
  }
  const h = Math.floor(minutesUntilStart / 60);
  const m = minutesUntilStart % 60;
  if (h === 0) return `Còn ${m} phút`;
  if (m === 0) return `Còn ${h} tiếng`;
  return `Còn ${h} tiếng ${m} phút`;
}

/** Lấy ngày Thứ 2 đầu tuần (ISO YYYY-MM-DD) của 1 ngày bất kỳ */
export function getWeekStartMondayISO(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  return addDaysISO(isoDate, diffToMon);
}
