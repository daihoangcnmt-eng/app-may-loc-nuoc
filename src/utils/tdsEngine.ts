import type { Apartment, AppSettings, Contact, Job, Machine } from '../types/models.ts';

export const DEFAULT_TDS_MAX_THRESHOLD = 50;
export const DEFAULT_TDS_JUMP_THRESHOLD = 20;

export interface TdsReadingPoint {
  jobId: string;
  date: string; // YYYY-MM-DD
  tdsIn?: number;
  tdsOut?: number;
}

export interface MachineTdsHealth {
  machineId: string;
  readings: TdsReadingPoint[];
  latest?: TdsReadingPoint;
  previous?: TdsReadingPoint;
  /** Mức chênh TDS nước ra so với lần đo trước (dương = tăng) */
  deltaOut?: number;
  exceedsThreshold: boolean;
  rapidIncrease: boolean;
  needsRoCheck: boolean;
  warningLabel?: string;
  warningDetail?: string;
  consultationSuggestion?: string;
}

export interface MachineTdsAlertItem {
  machine: Machine;
  apartment?: Apartment;
  contact?: Contact;
  health: MachineTdsHealth;
}

/**
 * Đánh giá lịch sử chỉ số TDS & sức khỏe màng RO cho 1 máy lọc nước (hàm thuần).
 * - Cảnh báo khi TDS nước ra vượt ngưỡng cài đặt (mặc định 50 ppm)
 *   HOẶC tăng nhanh so với lần đo trước (>= 20 ppm và TDS ra >= 30 ppm).
 */
export function evaluateMachineTdsHealth(params: {
  machineId: string;
  jobs: Job[];
  settings?: Pick<AppSettings, 'tdsMaxThreshold' | 'tdsJumpThreshold'>;
}): MachineTdsHealth {
  const maxThreshold =
    typeof params.settings?.tdsMaxThreshold === 'number' && params.settings.tdsMaxThreshold > 0
      ? params.settings.tdsMaxThreshold
      : DEFAULT_TDS_MAX_THRESHOLD;
  const jumpThreshold =
    typeof params.settings?.tdsJumpThreshold === 'number' && params.settings.tdsJumpThreshold > 0
      ? params.settings.tdsJumpThreshold
      : DEFAULT_TDS_JUMP_THRESHOLD;

  const readings: TdsReadingPoint[] = params.jobs
    .filter(
      (j) =>
        !j.deleted &&
        j.status !== 'huy' &&
        j.machineId === params.machineId &&
        (typeof j.tdsIn === 'number' || typeof j.tdsOut === 'number')
    )
    .map((j) => ({
      jobId: j.id,
      date: j.executionDate || j.scheduledDate || j.contactDate || j.createdAt.slice(0, 10),
      tdsIn: typeof j.tdsIn === 'number' ? j.tdsIn : undefined,
      tdsOut: typeof j.tdsOut === 'number' ? j.tdsOut : undefined,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const outReadings = readings.filter((r) => typeof r.tdsOut === 'number');
  const latest = outReadings.length > 0 ? outReadings[outReadings.length - 1] : readings[readings.length - 1];
  const previous = outReadings.length >= 2 ? outReadings[outReadings.length - 2] : undefined;

  const deltaOut =
    latest && previous && typeof latest.tdsOut === 'number' && typeof previous.tdsOut === 'number'
      ? latest.tdsOut - previous.tdsOut
      : undefined;

  const exceedsThreshold =
    typeof latest?.tdsOut === 'number' && latest.tdsOut > maxThreshold;
  const rapidIncrease =
    typeof deltaOut === 'number' &&
    deltaOut >= jumpThreshold &&
    typeof latest?.tdsOut === 'number' &&
    latest.tdsOut >= 30;

  const needsRoCheck = exceedsThreshold || rapidIncrease;

  let warningDetail: string | undefined;
  if (exceedsThreshold && rapidIncrease && latest?.tdsOut !== undefined && deltaOut !== undefined) {
    warningDetail = `TDS nước ra ${latest.tdsOut} ppm (vượt ngưỡng ${maxThreshold} ppm và tăng +${deltaOut} ppm so với lần trước).`;
  } else if (exceedsThreshold && latest?.tdsOut !== undefined) {
    warningDetail = `TDS nước ra ${latest.tdsOut} ppm vượt ngưỡng chuẩn ${maxThreshold} ppm.`;
  } else if (rapidIncrease && latest?.tdsOut !== undefined && deltaOut !== undefined) {
    warningDetail = `TDS nước ra tăng nhanh +${deltaOut} ppm (lên ${latest.tdsOut} ppm so với lần trước ${previous?.tdsOut} ppm).`;
  }

  return {
    machineId: params.machineId,
    readings,
    latest,
    previous,
    deltaOut,
    exceedsThreshold,
    rapidIncrease,
    needsRoCheck,
    warningLabel: needsRoCheck ? 'Nên kiểm tra màng RO' : undefined,
    warningDetail,
    consultationSuggestion: needsRoCheck
      ? 'Gợi ý: Kiểm tra màng RO (xả rửa hoặc thay màng RO mới) và kiểm tra cốc màng / van 1 chiều.'
      : undefined,
  };
}

/** Danh sách các máy đang có cảnh báo TDS cần chăm sóc / kiểm tra màng RO */
export function getMachinesNeedingRoCheck(params: {
  machines: Machine[];
  apartments: Apartment[];
  contacts: Contact[];
  jobs: Job[];
  settings?: Pick<AppSettings, 'tdsMaxThreshold' | 'tdsJumpThreshold'>;
}): MachineTdsAlertItem[] {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));

  const alerts: MachineTdsAlertItem[] = [];
  for (const m of params.machines) {
    if (m.deleted) continue;
    const health = evaluateMachineTdsHealth({
      machineId: m.id,
      jobs: params.jobs,
      settings: params.settings,
    });
    if (!health.needsRoCheck) continue;

    const apt = aptMap.get(m.apartmentId);
    const contactId = apt?.ownerContactId || apt?.currentTenantContactId;
    alerts.push({
      machine: m,
      apartment: apt,
      contact: contactId ? ctMap.get(contactId) : undefined,
      health,
    });
  }

  alerts.sort((a, b) => (b.health.latest?.tdsOut ?? 0) - (a.health.latest?.tdsOut ?? 0));
  return alerts;
}
