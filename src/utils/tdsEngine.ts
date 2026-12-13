import type {
  Apartment,
  AppSettings,
  Contact,
  Job,
  Machine,
  TdsFieldKey,
} from '../types/models.ts';

export const DEFAULT_TDS_RO_ALWAYS_PASS_THRESHOLD = 20;
export const DEFAULT_TDS_MAX_THRESHOLD = 50;
export const DEFAULT_TDS_JUMP_THRESHOLD = 20;
export const DEFAULT_TDS_MIN_REJECTION_PERCENT = 90;
export const DEFAULT_TDS_FUNCTIONAL_MIN_THRESHOLD = 10;
export const DEFAULT_TDS_FUNCTIONAL_CHANGE_THRESHOLD = 40;

export const FUNCTIONAL_LOW_WARNING_LABEL =
  'Lõi chức năng (khoáng) có thể đã hết – nên kiểm tra/thay';
export const FUNCTIONAL_LOW_CUSTOMER_LABEL = 'Lõi bổ sung khoáng cần thay';

/** Thứ tự cố định 3 ô đo TDS trên toàn bộ app (Chặng 6B.2) */
export const TDS_FIELD_ORDER: readonly TdsFieldKey[] = [
  'tdsFeed',
  'tdsAfterRo',
  'tdsAfterFunctional',
] as const;

export const TDS_FIELD_LABELS: Record<TdsFieldKey, string> = {
  tdsFeed: 'Nước cấp',
  tdsAfterRo: 'Nước sau lõi RO',
  tdsAfterFunctional: 'Nước sau cụm lõi chức năng',
};

export const TDS_LEGACY_UNCERTAIN_NOTE = 'Dữ liệu cũ, không chắc điểm đo';

export interface ResolvedJobTds {
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  tdsLegacyUncertainPoint: boolean;
}

export interface TdsReadingPoint {
  jobId: string;
  date: string; // YYYY-MM-DD
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  tdsLegacyUncertainPoint: boolean;
  /** Tỷ lệ loại bỏ (%) = (1 - SauRO / NướcCấp) * 100 khi có cả Nước cấp > 0 và Nước sau lõi RO */
  rejectionRatePercent?: number;
}

export interface TdsFieldSeriesPoint {
  jobId: string;
  date: string;
  value: number;
  isLegacyUncertain: boolean;
}

export interface MachineTdsHealth {
  machineId: string;
  readings: TdsReadingPoint[];
  /** 3 nhóm dữ liệu biểu đồ theo đúng thứ tự: Nước cấp -> Nước sau lõi RO -> Nước sau cụm lõi chức năng */
  seriesByField: Record<TdsFieldKey, TdsFieldSeriesPoint[]>;
  latestRo?: TdsReadingPoint;
  previousRo?: TdsReadingPoint;
  baselineRo?: number;
  deltaRo?: number;
  latestFunctional?: TdsReadingPoint;
  baselineFunctional?: number;
  deltaFunctional?: number;
  /** Quy tắc (a): có Nước cấp & Sau RO -> tỷ lệ loại bỏ < ngưỡng (mặc định 90%) */
  lowRejection: boolean;
  /** Quy tắc (b): Sau RO > ngưỡng tuyệt đối (50 ppm); KHÔNG áp dụng nếu có cờ dữ liệu cũ không chắc điểm đo */
  exceedsThreshold: boolean;
  /** Quy tắc (c): Sau RO tăng > +20 ppm so với mốc TB 2 lần gần nhất của ô Sau RO */
  rapidIncrease: boolean;
  /** Chỉ dựa vào ô Nước sau lõi RO — KHÔNG BAO GIỜ bị kích hoạt bởi ô Nước sau cụm lõi chức năng */
  needsRoCheck: boolean;
  warningLabel?: string;
  warningDetail?: string;
  consultationSuggestion?: string;
  /** Cảnh báo lõi chức năng (khoáng) quá thấp (< 10 ppm) */
  functionalTooLow: boolean;
  /** Ghi chú/cảnh báo cho ô Nước sau cụm lõi chức năng (KHÔNG cảnh báo màng RO) */
  functionalAbnormal: boolean;
  functionalNote?: string;
  /** Lời dễ hiểu cho khách hàng (Phiếu dịch vụ, Cho khách xem, Ảnh hồ sơ máy) */
  functionalCustomerNote?: string;
  functionalNoteDetail?: string;
}

export interface MachineTdsAlertItem {
  machine: Machine;
  apartment?: Apartment;
  contact?: Contact;
  health: MachineTdsHealth;
}

export type TdsThresholdSettings = Pick<
  AppSettings,
  | 'tdsRoAlwaysPassThreshold'
  | 'tdsMaxThreshold'
  | 'tdsJumpThreshold'
  | 'tdsMinRejectionPercent'
  | 'tdsFunctionalMinThreshold'
  | 'tdsFunctionalChangeThreshold'
>;

function parseValidPpm(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return undefined;
  return Math.round(val);
}

/**
 * Chuyển đổi dữ liệu TDS cũ (6B / 6B.1: tdsIn + tdsOut + tdsPoint) sang 3 ô đo chuẩn 6B.2:
 *  1) Nước đầu vào (tdsIn) -> Nước cấp (tdsFeed)
 *  2) Nước sau lọc (tdsOut) + tdsPoint === 'sau_mang_ro' -> Nước sau lõi RO (tdsAfterRo)
 *  3) Nước sau lọc (tdsOut) + tdsPoint === 'voi_cuoi' -> Nước sau cụm lõi chức năng (tdsAfterFunctional)
 *  4) Nước sau lọc (tdsOut) + tdsPoint === 'khong_ro' / trống -> Nước sau lõi RO (tdsAfterRo) + cờ tdsLegacyUncertainPoint = true
 * Không làm thay đổi việc đã có sẵn 3 ô chuẩn.
 */
export function migrateJobLegacyTdsFields<T extends Partial<Job>>(
  job: T
): { job: T; migrated: boolean } {
  const hasNewAny =
    parseValidPpm(job.tdsFeed) !== undefined ||
    parseValidPpm(job.tdsAfterRo) !== undefined ||
    parseValidPpm(job.tdsAfterFunctional) !== undefined;

  const legacyIn = parseValidPpm(job.tdsIn);
  const legacyOut = parseValidPpm(job.tdsOut);
  const hasLegacyAny = legacyIn !== undefined || legacyOut !== undefined;

  if (hasNewAny || !hasLegacyAny) {
    // Nếu còn sót tdsPoint cũ mà đã có dữ liệu mới -> dọn bỏ tdsPoint nhưng không đổi số
    if (job.tdsPoint !== undefined && hasNewAny) {
      const cleaned = { ...job };
      delete cleaned.tdsPoint;
      return { job: cleaned, migrated: true };
    }
    return { job, migrated: false };
  }

  let tdsFeed: number | undefined = legacyIn;
  let tdsAfterRo: number | undefined;
  let tdsAfterFunctional: number | undefined;
  let tdsLegacyUncertainPoint: boolean | undefined;

  if (legacyOut !== undefined) {
    if (job.tdsPoint === 'sau_mang_ro') {
      tdsAfterRo = legacyOut;
      tdsLegacyUncertainPoint = false;
    } else if (job.tdsPoint === 'voi_cuoi') {
      tdsAfterFunctional = legacyOut;
      tdsLegacyUncertainPoint = false;
    } else {
      // 'khong_ro' hoặc chưa từng có tdsPoint
      tdsAfterRo = legacyOut;
      tdsLegacyUncertainPoint = true;
    }
  }

  const next: T = {
    ...job,
    ...(tdsFeed !== undefined ? { tdsFeed } : {}),
    ...(tdsAfterRo !== undefined ? { tdsAfterRo } : {}),
    ...(tdsAfterFunctional !== undefined ? { tdsAfterFunctional } : {}),
    ...(tdsLegacyUncertainPoint !== undefined ? { tdsLegacyUncertainPoint } : {}),
  };
  delete next.tdsIn;
  delete next.tdsOut;
  delete next.tdsPoint;

  return { job: next, migrated: true };
}

/**
 * Đọc chuẩn hóa 3 ô đo TDS của 1 công việc (tự quy đổi tại chỗ nếu là dữ liệu cũ chưa migrate).
 * Mọi màn hình & engine đều đọc qua hàm này — NGUỒN DUY NHẤT!
 */
export function resolveJobTdsValues(
  job: Pick<
    Job,
    'tdsFeed' | 'tdsAfterRo' | 'tdsAfterFunctional' | 'tdsLegacyUncertainPoint' | 'tdsIn' | 'tdsOut' | 'tdsPoint'
  >
): ResolvedJobTds {
  const { job: normalized } = migrateJobLegacyTdsFields(job);
  return {
    tdsFeed: parseValidPpm(normalized.tdsFeed),
    tdsAfterRo: parseValidPpm(normalized.tdsAfterRo),
    tdsAfterFunctional: parseValidPpm(normalized.tdsAfterFunctional),
    tdsLegacyUncertainPoint: Boolean(normalized.tdsLegacyUncertainPoint),
  };
}

/**
 * NGUỒN TÍNH DUY NHẤT cho sức khỏe TDS 3 điểm đo của 1 máy (Chặng 6B.2):
 * 1) Cảnh báo "Nên kiểm tra màng RO" CHỈ dựa vào ô `Nước sau lõi RO` (tdsAfterRo):
 *    a) Có cả Nước cấp & Sau RO: tỷ lệ loại bỏ (1 - SauRO/NướcCấp) < 90% -> cảnh báo
 *    b) Sau RO > 50 ppm -> cảnh báo (KHÔNG áp dụng cho bản ghi có cờ `tdsLegacyUncertainPoint`)
 *    c) Sau RO tăng > +20 ppm so với mốc nền (TB 2 lần đo gần nhất trước đó của ô Sau RO) -> cảnh báo
 * 2) Ô `Nước sau cụm lõi chức năng` (tdsAfterFunctional):
 *    - KHÔNG dùng để cảnh báo màng RO.
 *    - Chỉ hiện ghi chú nhẹ "Lõi chức năng thay đổi bất thường" khi lệch > ±40 ppm so với mốc nền cùng ô của máy.
 */
export function evaluateMachineTdsHealth(params: {
  machineId: string;
  jobs: Job[];
  settings?: TdsThresholdSettings;
}): MachineTdsHealth {
  const roAlwaysPassThreshold =
    typeof params.settings?.tdsRoAlwaysPassThreshold === 'number' &&
    params.settings.tdsRoAlwaysPassThreshold >= 0
      ? params.settings.tdsRoAlwaysPassThreshold
      : DEFAULT_TDS_RO_ALWAYS_PASS_THRESHOLD;
  const maxThreshold =
    typeof params.settings?.tdsMaxThreshold === 'number' && params.settings.tdsMaxThreshold > 0
      ? params.settings.tdsMaxThreshold
      : DEFAULT_TDS_MAX_THRESHOLD;
  const jumpThreshold =
    typeof params.settings?.tdsJumpThreshold === 'number' && params.settings.tdsJumpThreshold > 0
      ? params.settings.tdsJumpThreshold
      : DEFAULT_TDS_JUMP_THRESHOLD;
  const minRejectionPercent =
    typeof params.settings?.tdsMinRejectionPercent === 'number' &&
    params.settings.tdsMinRejectionPercent > 0 &&
    params.settings.tdsMinRejectionPercent < 100
      ? params.settings.tdsMinRejectionPercent
      : DEFAULT_TDS_MIN_REJECTION_PERCENT;
  const functionalMinThreshold =
    typeof params.settings?.tdsFunctionalMinThreshold === 'number' &&
    params.settings.tdsFunctionalMinThreshold >= 0
      ? params.settings.tdsFunctionalMinThreshold
      : DEFAULT_TDS_FUNCTIONAL_MIN_THRESHOLD;
  const functionalThreshold =
    typeof params.settings?.tdsFunctionalChangeThreshold === 'number' &&
    params.settings.tdsFunctionalChangeThreshold > 0
      ? params.settings.tdsFunctionalChangeThreshold
      : DEFAULT_TDS_FUNCTIONAL_CHANGE_THRESHOLD;

  const readings: TdsReadingPoint[] = [];

  for (const j of params.jobs) {
    if (j.deleted || j.status === 'huy' || j.machineId !== params.machineId) continue;
    const vals = resolveJobTdsValues(j);
    if (
      vals.tdsFeed === undefined &&
      vals.tdsAfterRo === undefined &&
      vals.tdsAfterFunctional === undefined
    ) {
      continue;
    }

    const rejectionRatePercent =
      vals.tdsFeed !== undefined && vals.tdsFeed > 0 && vals.tdsAfterRo !== undefined
        ? Math.round((1 - vals.tdsAfterRo / vals.tdsFeed) * 1000) / 10
        : undefined;

    readings.push({
      jobId: j.id,
      date:
        j.executionDate ||
        j.scheduledDate ||
        j.contactDate ||
        (j.createdAt || '').slice(0, 10),
      tdsFeed: vals.tdsFeed,
      tdsAfterRo: vals.tdsAfterRo,
      tdsAfterFunctional: vals.tdsAfterFunctional,
      tdsLegacyUncertainPoint: vals.tdsLegacyUncertainPoint,
      rejectionRatePercent,
    });
  }

  readings.sort((a, b) => a.date.localeCompare(b.date) || a.jobId.localeCompare(b.jobId));

  // Tách 3 chuỗi biểu đồ theo đúng thứ tự chuẩn
  const seriesByField: Record<TdsFieldKey, TdsFieldSeriesPoint[]> = {
    tdsFeed: readings
      .filter((r) => typeof r.tdsFeed === 'number')
      .map((r) => ({
        jobId: r.jobId,
        date: r.date,
        value: r.tdsFeed!,
        isLegacyUncertain: false,
      })),
    tdsAfterRo: readings
      .filter((r) => typeof r.tdsAfterRo === 'number')
      .map((r) => ({
        jobId: r.jobId,
        date: r.date,
        value: r.tdsAfterRo!,
        isLegacyUncertain: r.tdsLegacyUncertainPoint,
      })),
    tdsAfterFunctional: readings
      .filter((r) => typeof r.tdsAfterFunctional === 'number')
      .map((r) => ({
        jobId: r.jobId,
        date: r.date,
        value: r.tdsAfterFunctional!,
        isLegacyUncertain: false,
      })),
  };

  // --- ĐÁNH GIÁ MÀNG RO (CHỈ DỰA VÀO Ô NƯỚC SAU LÕI RO) ---
  const roReadings = readings.filter((r) => typeof r.tdsAfterRo === 'number');
  const latestRo = roReadings.length > 0 ? roReadings[roReadings.length - 1] : undefined;
  const previousRo = roReadings.length >= 2 ? roReadings[roReadings.length - 2] : undefined;
  const priorRoTwo = roReadings.slice(0, -1).slice(-2);
  const baselineRo =
    priorRoTwo.length > 0
      ? Math.round(
          (priorRoTwo.reduce((s, r) => s + (r.tdsAfterRo ?? 0), 0) / priorRoTwo.length) * 10
        ) / 10
      : undefined;
  const deltaRo =
    latestRo && typeof latestRo.tdsAfterRo === 'number' && baselineRo !== undefined
      ? Math.round((latestRo.tdsAfterRo - baselineRo) * 10) / 10
      : undefined;

  // Chặng 6D.1: Nước sau lõi RO rất thấp (<= roAlwaysPassThreshold, mặc định 20 ppm) -> LUÔN ĐẠT, KHÔNG cảnh báo màng RO!
  const roAlwaysPass =
    latestRo !== undefined &&
    typeof latestRo.tdsAfterRo === 'number' &&
    latestRo.tdsAfterRo <= roAlwaysPassThreshold;

  // (a) Tỷ lệ loại bỏ = 1 - SauRO / NướcCấp < ngưỡng (mặc định 90%) — CHỈ áp dụng khi Sau RO > roAlwaysPassThreshold!
  const lowRejection =
    !roAlwaysPass &&
    typeof latestRo?.rejectionRatePercent === 'number' &&
    latestRo.rejectionRatePercent < minRejectionPercent;

  // (b) Ngưỡng tuyệt đối (mặc định 50 ppm) — KHÔNG áp dụng nếu Sau RO <= roAlwaysPassThreshold hoặc cờ dữ liệu cũ!
  const exceedsThreshold =
    !roAlwaysPass &&
    latestRo !== undefined &&
    !latestRo.tdsLegacyUncertainPoint &&
    typeof latestRo.tdsAfterRo === 'number' &&
    latestRo.tdsAfterRo > maxThreshold;

  // (c) Tăng hơn mốc của chính máy đó (TB 2 lần gần nhất của ô Sau RO) quá ngưỡng (+20 ppm) — KHÔNG áp dụng nếu Sau RO <= roAlwaysPassThreshold!
  const rapidIncrease = !roAlwaysPass && typeof deltaRo === 'number' && deltaRo > jumpThreshold;

  const needsRoCheck = lowRejection || exceedsThreshold || rapidIncrease;

  const roReasons: string[] = [];
  if (lowRejection && latestRo?.rejectionRatePercent !== undefined) {
    roReasons.push(
      `tỷ lệ loại bỏ sau RO chỉ đạt ${latestRo.rejectionRatePercent.toFixed(1)}% (dưới chuẩn ${minRejectionPercent}%, Nước cấp ${latestRo.tdsFeed} → Sau RO ${latestRo.tdsAfterRo} ppm)`
    );
  }
  if (exceedsThreshold && latestRo?.tdsAfterRo !== undefined) {
    roReasons.push(`Nước sau lõi RO ${latestRo.tdsAfterRo} ppm vượt ngưỡng ${maxThreshold} ppm`);
  }
  if (rapidIncrease && latestRo?.tdsAfterRo !== undefined && baselineRo !== undefined && deltaRo !== undefined) {
    roReasons.push(
      `Nước sau lõi RO tăng +${deltaRo} ppm (lên ${latestRo.tdsAfterRo} ppm so với mốc nền ${baselineRo} ppm của máy)`
    );
  }

  // --- ĐÁNH GIÁ NHẸ Ô NƯỚC SAU CỤM LÕI CHỨC NĂNG (KHÔNG CẢNH BÁO MÀNG RO) ---
  const funcReadings = readings.filter((r) => typeof r.tdsAfterFunctional === 'number');
  const latestFunctional =
    funcReadings.length > 0 ? funcReadings[funcReadings.length - 1] : undefined;
  const priorFuncTwo = funcReadings.slice(0, -1).slice(-2);
  const baselineFunctional =
    priorFuncTwo.length > 0
      ? Math.round(
          (priorFuncTwo.reduce((s, r) => s + (r.tdsAfterFunctional ?? 0), 0) /
            priorFuncTwo.length) *
            10
        ) / 10
      : undefined;
  const deltaFunctional =
    latestFunctional &&
    typeof latestFunctional.tdsAfterFunctional === 'number' &&
    baselineFunctional !== undefined
      ? Math.round((latestFunctional.tdsAfterFunctional - baselineFunctional) * 10) / 10
      : undefined;

  // Chặng 6D.1: Nước sau cụm lõi chức năng QUÁ THẤP (< functionalMinThreshold, mặc định 10 ppm) -> cảnh báo lõi khoáng có thể đã hết
  const functionalTooLow =
    latestFunctional !== undefined &&
    typeof latestFunctional.tdsAfterFunctional === 'number' &&
    latestFunctional.tdsAfterFunctional < functionalMinThreshold;
  const functionalDeltaAbnormal =
    typeof deltaFunctional === 'number' && Math.abs(deltaFunctional) > functionalThreshold;
  const functionalAbnormal = functionalTooLow || functionalDeltaAbnormal;
  const functionalNote = functionalTooLow
    ? FUNCTIONAL_LOW_WARNING_LABEL
    : functionalDeltaAbnormal
      ? 'Lõi chức năng thay đổi bất thường'
      : undefined;
  const functionalCustomerNote = functionalTooLow
    ? FUNCTIONAL_LOW_CUSTOMER_LABEL
    : functionalDeltaAbnormal
      ? 'Lõi chức năng thay đổi bất thường'
      : undefined;
  const functionalNoteDetail =
    functionalTooLow && latestFunctional?.tdsAfterFunctional !== undefined
      ? `Nước sau cụm lõi chức năng chỉ đạt ${latestFunctional.tdsAfterFunctional} ppm (dưới ngưỡng ${functionalMinThreshold} ppm) — lõi chức năng (khoáng) có thể đã hết, nên kiểm tra/thay.`
      : functionalDeltaAbnormal &&
          latestFunctional?.tdsAfterFunctional !== undefined &&
          baselineFunctional !== undefined &&
          deltaFunctional !== undefined
        ? `Nước sau cụm lõi chức năng ${latestFunctional.tdsAfterFunctional} ppm (lệch ${
            deltaFunctional > 0 ? '+' : ''
          }${deltaFunctional} ppm so với mốc ${baselineFunctional} ppm, ngưỡng ±${functionalThreshold} ppm).`
        : undefined;

  return {
    machineId: params.machineId,
    readings,
    seriesByField,
    latestRo,
    previousRo,
    baselineRo,
    deltaRo,
    latestFunctional,
    baselineFunctional,
    deltaFunctional,
    lowRejection,
    exceedsThreshold,
    rapidIncrease,
    needsRoCheck,
    warningLabel: needsRoCheck ? 'Nên kiểm tra màng RO' : undefined,
    warningDetail: roReasons.length > 0 ? roReasons.join('; ') + '.' : undefined,
    consultationSuggestion: needsRoCheck
      ? 'Gợi ý: Kiểm tra màng RO (xả rửa hoặc thay màng RO mới) và kiểm tra cốc màng / van 1 chiều.'
      : undefined,
    functionalTooLow,
    functionalAbnormal,
    functionalNote,
    functionalCustomerNote,
    functionalNoteDetail,
  };
}

/**
 * Đánh giá bản nháp 3 ô TDS đang nhập trên form việc (`QuickJobForm`)
 * bằng CHÍNH quy tắc của `tdsEngine` — không sao chép logic!
 */
export function evaluateSingleTdsPreview(params: {
  machineId?: string;
  draftTdsFeed?: number;
  draftTdsAfterRo?: number;
  draftTdsAfterFunctional?: number;
  draftLegacyUncertainPoint?: boolean;
  draftDateISO?: string;
  excludeJobId?: string;
  jobs: Job[];
  settings?: TdsThresholdSettings;
}): MachineTdsHealth {
  const virtualMachineId = params.machineId || '__draft_machine__';
  const priorJobs = params.machineId
    ? params.jobs.filter((j) => j.id !== params.excludeJobId)
    : [];

  const syntheticJob: Job = {
    id: '__draft_tds__',
    apartmentId: '',
    machineId: virtualMachineId,
    contactId: '',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 0,
    commissionAmount: 0,
    profit: 0,
    status: 'da_xong',
    executionDate: params.draftDateISO || '9999-12-31',
    coreGroupsReplaced: [],
    tdsFeed: params.draftTdsFeed,
    tdsAfterRo: params.draftTdsAfterRo,
    tdsAfterFunctional: params.draftTdsAfterFunctional,
    tdsLegacyUncertainPoint: params.draftLegacyUncertainPoint,
    createdAt: '9999-12-31T23:59:59.000Z',
    updatedAt: '9999-12-31T23:59:59.000Z',
  };

  return evaluateMachineTdsHealth({
    machineId: virtualMachineId,
    jobs: [...priorJobs, syntheticJob],
    settings: params.settings,
  });
}

export interface ReceiptTdsLine {
  key: TdsFieldKey;
  label: string;
  value: number;
  isLegacyUncertain: boolean;
}

/**
 * Tạo dữ liệu 3 dòng TDS theo đúng thứ tự chuẩn (bỏ qua ô trống) + đánh giá từ `tdsEngine`
 * để dùng thống nhất cho Phiếu dịch vụ và prompt AI nhận xét phiếu.
 */
export function formatTdsAssessmentForReceipt(params: {
  job: Pick<
    Job,
    | 'id'
    | 'machineId'
    | 'tdsFeed'
    | 'tdsAfterRo'
    | 'tdsAfterFunctional'
    | 'tdsLegacyUncertainPoint'
    | 'tdsIn'
    | 'tdsOut'
    | 'tdsPoint'
  >;
  allJobs: Job[];
  settings?: TdsThresholdSettings;
}): {
  lines: ReceiptTdsLine[];
  needsRoCheck: boolean;
  warningDetail?: string;
  functionalTooLow: boolean;
  functionalAbnormal: boolean;
  functionalNote?: string;
  functionalCustomerNote?: string;
  summaryLine?: string;
} {
  const vals = resolveJobTdsValues(params.job);
  const lines: ReceiptTdsLine[] = [];
  if (vals.tdsFeed !== undefined) {
    lines.push({
      key: 'tdsFeed',
      label: TDS_FIELD_LABELS.tdsFeed,
      value: vals.tdsFeed,
      isLegacyUncertain: false,
    });
  }
  if (vals.tdsAfterRo !== undefined) {
    lines.push({
      key: 'tdsAfterRo',
      label: TDS_FIELD_LABELS.tdsAfterRo,
      value: vals.tdsAfterRo,
      isLegacyUncertain: vals.tdsLegacyUncertainPoint,
    });
  }
  if (vals.tdsAfterFunctional !== undefined) {
    lines.push({
      key: 'tdsAfterFunctional',
      label: TDS_FIELD_LABELS.tdsAfterFunctional,
      value: vals.tdsAfterFunctional,
      isLegacyUncertain: false,
    });
  }

  if (lines.length === 0) {
    return { lines: [], needsRoCheck: false, functionalTooLow: false, functionalAbnormal: false };
  }

  const jobsWithCurrent = params.allJobs.some((j) => j.id === params.job.id)
    ? params.allJobs
    : [
        ...params.allJobs,
        {
          id: params.job.id,
          apartmentId: '',
          machineId: params.job.machineId,
          contactId: '',
          serviceTypes: ['thay_loi'],
          items: [],
          totalCost: 0,
          totalRefPrice: 0,
          collectedAmount: 0,
          commissionAmount: 0,
          profit: 0,
          status: 'da_xong',
          coreGroupsReplaced: [],
          tdsFeed: vals.tdsFeed,
          tdsAfterRo: vals.tdsAfterRo,
          tdsAfterFunctional: vals.tdsAfterFunctional,
          tdsLegacyUncertainPoint: vals.tdsLegacyUncertainPoint,
          createdAt: '9999-12-31T23:59:59.000Z',
          updatedAt: '9999-12-31T23:59:59.000Z',
        } as Job,
      ];

  const health = params.job.machineId
    ? evaluateMachineTdsHealth({
        machineId: params.job.machineId,
        jobs: jobsWithCurrent,
        settings: params.settings,
      })
    : evaluateSingleTdsPreview({
        draftTdsFeed: vals.tdsFeed,
        draftTdsAfterRo: vals.tdsAfterRo,
        draftTdsAfterFunctional: vals.tdsAfterFunctional,
        draftLegacyUncertainPoint: vals.tdsLegacyUncertainPoint,
        jobs: [],
        settings: params.settings,
      });

  const valueSummary = lines
    .map((l) => `${l.label}: ${l.value} ppm${l.isLegacyUncertain ? ' (dữ liệu cũ)' : ''}`)
    .join(' | ');
  const statusText = health.needsRoCheck
    ? 'Nên kiểm tra màng RO'
    : health.functionalTooLow
      ? FUNCTIONAL_LOW_CUSTOMER_LABEL
      : health.functionalAbnormal
        ? 'Màng RO ổn định • Lõi chức năng thay đổi bất thường'
        : 'Ổn định';

  return {
    lines,
    needsRoCheck: health.needsRoCheck,
    warningDetail: health.warningDetail,
    functionalTooLow: health.functionalTooLow,
    functionalAbnormal: health.functionalAbnormal,
    functionalNote: health.functionalNote,
    functionalCustomerNote: health.functionalCustomerNote,
    summaryLine: `${valueSummary} — ${statusText}`,
  };
}

/** Danh sách các máy có Nước sau cụm lõi chức năng quá thấp (< ngưỡng khoáng) cần kiểm tra/thay lõi chức năng */
export function getMachinesNeedingFunctionalCheck(params: {
  machines: Machine[];
  apartments: Apartment[];
  contacts: Contact[];
  jobs: Job[];
  settings?: TdsThresholdSettings;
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
    if (!health.functionalTooLow) continue;

    const apt = aptMap.get(m.apartmentId);
    const contactId = apt?.ownerContactId || apt?.currentTenantContactId;
    alerts.push({
      machine: m,
      apartment: apt,
      contact: contactId ? ctMap.get(contactId) : undefined,
      health,
    });
  }

  alerts.sort(
    (a, b) =>
      (a.health.latestFunctional?.tdsAfterFunctional ?? 0) -
      (b.health.latestFunctional?.tdsAfterFunctional ?? 0)
  );
  return alerts;
}

/** Danh sách các máy đang có cảnh báo "Nên kiểm tra màng RO" (NGUỒN TÍNH DUY NHẤT — chỉ dựa vào Nước sau lõi RO) */
export function getMachinesNeedingRoCheck(params: {
  machines: Machine[];
  apartments: Apartment[];
  contacts: Contact[];
  jobs: Job[];
  settings?: TdsThresholdSettings;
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

  alerts.sort((a, b) => (b.health.latestRo?.tdsAfterRo ?? 0) - (a.health.latestRo?.tdsAfterRo ?? 0));
  return alerts;
}
