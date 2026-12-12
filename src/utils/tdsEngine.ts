import type { Apartment, AppSettings, Contact, Job, Machine, TdsPoint } from '../types/models.ts';

export const DEFAULT_TDS_MAX_THRESHOLD = 50;
export const DEFAULT_TDS_JUMP_THRESHOLD = 20;
export const DEFAULT_TDS_MIN_REJECTION_PERCENT = 90;

export const TDS_POINT_LABELS: Record<TdsPoint, string> = {
  sau_mang_ro: 'Sau màng RO',
  voi_cuoi: 'Vòi cuối (có lõi khoáng/hydrogen)',
  khong_ro: 'Không rõ',
};

export const TDS_POINT_SHORT_LABELS: Record<TdsPoint, string> = {
  sau_mang_ro: 'Sau màng RO',
  voi_cuoi: 'Vòi cuối',
  khong_ro: 'Không rõ',
};

export interface TdsReadingPoint {
  jobId: string;
  date: string; // YYYY-MM-DD
  tdsPoint: TdsPoint;
  tdsIn?: number;
  tdsOut?: number;
  /** Tỷ lệ loại bỏ (%) = (1 - ra/vào) * 100 khi có cả tdsIn > 0 và tdsOut */
  rejectionRatePercent?: number;
}

export interface PointTdsEvaluation {
  tdsPoint: TdsPoint;
  readings: TdsReadingPoint[];
  latest?: TdsReadingPoint;
  previous?: TdsReadingPoint;
  /** Mốc nền của chính máy ở cùng điểm đo (trung bình tối đa 2 lần đo gần nhất trước đó) */
  baselineOut?: number;
  /** Chênh lệch latest.tdsOut - baselineOut */
  deltaFromBaseline?: number;
  /** Quy tắc (a): điểm đo Sau màng RO + có TDS vào -> tỷ lệ loại bỏ < ngưỡng (mặc định 90%) */
  lowRejection: boolean;
  /** Quy tắc (b): CHỈ điểm đo Sau màng RO dùng ngưỡng tuyệt đối (mặc định 50 ppm) */
  exceedsThreshold: boolean;
  /** Quy tắc (c): Mọi điểm đo tăng hơn ngưỡng (+20 ppm) so với mốc nền cùng điểm đo */
  rapidIncrease: boolean;
  needsRoCheck: boolean;
  warningDetail?: string;
}

export interface MachineTdsHealth {
  machineId: string;
  readings: TdsReadingPoint[];
  /** Dữ liệu tách riêng theo từng điểm đo (dùng để vẽ biểu đồ tách theo điểm đo & đánh giá chính xác) */
  byPoint: Record<TdsPoint, PointTdsEvaluation>;
  latest?: TdsReadingPoint;
  previous?: TdsReadingPoint;
  /** Mức chênh TDS nước ra so với mốc nền cùng điểm đo (dương = tăng) */
  deltaOut?: number;
  baselineOut?: number;
  lowRejection: boolean;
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

export type TdsThresholdSettings = Pick<
  AppSettings,
  'tdsMaxThreshold' | 'tdsJumpThreshold' | 'tdsMinRejectionPercent'
>;

export function resolveJobTdsPoint(job: Pick<Job, 'tdsPoint'>): TdsPoint {
  if (job.tdsPoint === 'sau_mang_ro' || job.tdsPoint === 'voi_cuoi' || job.tdsPoint === 'khong_ro') {
    return job.tdsPoint;
  }
  return 'khong_ro';
}

function evaluatePointReadings(params: {
  tdsPoint: TdsPoint;
  readings: TdsReadingPoint[];
  maxThreshold: number;
  jumpThreshold: number;
  minRejectionPercent: number;
}): PointTdsEvaluation {
  const { tdsPoint, readings, maxThreshold, jumpThreshold, minRejectionPercent } = params;
  const outReadings = readings.filter((r) => typeof r.tdsOut === 'number');
  const latest =
    outReadings.length > 0 ? outReadings[outReadings.length - 1] : readings[readings.length - 1];
  const previous = outReadings.length >= 2 ? outReadings[outReadings.length - 2] : undefined;

  // Mốc nền = trung bình tối đa 2 lần đo gần nhất TRƯỚC lần mới nhất ở CÙNG điểm đo
  const priorOut = outReadings.slice(0, -1).slice(-2);
  const baselineOut =
    priorOut.length > 0
      ? Math.round((priorOut.reduce((s, r) => s + (r.tdsOut ?? 0), 0) / priorOut.length) * 10) / 10
      : undefined;

  const deltaFromBaseline =
    latest && typeof latest.tdsOut === 'number' && baselineOut !== undefined
      ? Math.round((latest.tdsOut - baselineOut) * 10) / 10
      : undefined;

  // Quy tắc (a): Có TDS vào & điểm đo = Sau màng RO -> tỷ lệ loại bỏ = 1 - ra/vào < ngưỡng (90%)
  const lowRejection =
    tdsPoint === 'sau_mang_ro' &&
    typeof latest?.rejectionRatePercent === 'number' &&
    latest.rejectionRatePercent < minRejectionPercent;

  // Quy tắc (b) & (d): CHỈ điểm đo Sau màng RO mới dùng ngưỡng tuyệt đối (50 ppm).
  // Vòi cuối & Không rõ TUYỆT ĐỐI KHÔNG dùng ngưỡng tuyệt đối!
  const exceedsThreshold =
    tdsPoint === 'sau_mang_ro' &&
    typeof latest?.tdsOut === 'number' &&
    latest.tdsOut > maxThreshold;

  // Quy tắc (c): MỌI điểm đo so với mốc của chính máy đó (TB 2 lần gần nhất cùng điểm đo),
  // tăng hơn ngưỡng (+20 ppm) thì cảnh báo.
  const rapidIncrease =
    typeof deltaFromBaseline === 'number' && deltaFromBaseline > jumpThreshold;

  const needsRoCheck = lowRejection || exceedsThreshold || rapidIncrease;

  const reasons: string[] = [];
  if (lowRejection && latest?.rejectionRatePercent !== undefined) {
    reasons.push(
      `tỷ lệ loại bỏ chỉ đạt ${latest.rejectionRatePercent.toFixed(1)}% (dưới chuẩn ${minRejectionPercent}%, vào ${latest.tdsIn} → ra ${latest.tdsOut} ppm)`
    );
  }
  if (exceedsThreshold && latest?.tdsOut !== undefined) {
    reasons.push(`TDS sau màng RO ${latest.tdsOut} ppm vượt ngưỡng ${maxThreshold} ppm`);
  }
  if (rapidIncrease && latest?.tdsOut !== undefined && baselineOut !== undefined && deltaFromBaseline !== undefined) {
    reasons.push(
      `TDS ${TDS_POINT_SHORT_LABELS[tdsPoint]} tăng +${deltaFromBaseline} ppm (lên ${latest.tdsOut} ppm so với mốc nền ${baselineOut} ppm của máy)`
    );
  }

  return {
    tdsPoint,
    readings,
    latest,
    previous,
    baselineOut,
    deltaFromBaseline,
    lowRejection,
    exceedsThreshold,
    rapidIncrease,
    needsRoCheck,
    warningDetail: reasons.length > 0 ? reasons.join('; ') + '.' : undefined,
  };
}

/**
 * NGUỒN TÍNH DUY NHẤT cho sức khỏe TDS & màng RO của 1 máy (Chặng 6B.1 mục 4):
 * - (a) Điểm đo Sau màng RO + có TDS vào: tỷ lệ loại bỏ (1 - ra/vào) < 90% -> cảnh báo
 * - (b) Điểm đo Sau màng RO: TDS ra > 50 ppm -> cảnh báo
 * - (c) Mọi điểm đo: tăng > +20 ppm so với mốc nền (TB 2 lần gần nhất cùng điểm đo) -> cảnh báo
 * - (d) Vòi cuối & Không rõ: KHÔNG dùng ngưỡng tuyệt đối (tránh báo giả máy có lõi khoáng/hydrogen)
 */
export function evaluateMachineTdsHealth(params: {
  machineId: string;
  jobs: Job[];
  settings?: TdsThresholdSettings;
}): MachineTdsHealth {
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

  const readings: TdsReadingPoint[] = params.jobs
    .filter(
      (j) =>
        !j.deleted &&
        j.status !== 'huy' &&
        j.machineId === params.machineId &&
        (typeof j.tdsIn === 'number' || typeof j.tdsOut === 'number')
    )
    .map((j) => {
      const tdsIn = typeof j.tdsIn === 'number' ? j.tdsIn : undefined;
      const tdsOut = typeof j.tdsOut === 'number' ? j.tdsOut : undefined;
      const rejectionRatePercent =
        typeof tdsIn === 'number' && tdsIn > 0 && typeof tdsOut === 'number'
          ? Math.round((1 - tdsOut / tdsIn) * 1000) / 10
          : undefined;
      return {
        jobId: j.id,
        date: j.executionDate || j.scheduledDate || j.contactDate || j.createdAt.slice(0, 10),
        tdsPoint: resolveJobTdsPoint(j),
        tdsIn,
        tdsOut,
        rejectionRatePercent,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.jobId.localeCompare(b.jobId));

  const byPoint: Record<TdsPoint, PointTdsEvaluation> = {
    sau_mang_ro: evaluatePointReadings({
      tdsPoint: 'sau_mang_ro',
      readings: readings.filter((r) => r.tdsPoint === 'sau_mang_ro'),
      maxThreshold,
      jumpThreshold,
      minRejectionPercent,
    }),
    voi_cuoi: evaluatePointReadings({
      tdsPoint: 'voi_cuoi',
      readings: readings.filter((r) => r.tdsPoint === 'voi_cuoi'),
      maxThreshold,
      jumpThreshold,
      minRejectionPercent,
    }),
    khong_ro: evaluatePointReadings({
      tdsPoint: 'khong_ro',
      readings: readings.filter((r) => r.tdsPoint === 'khong_ro'),
      maxThreshold,
      jumpThreshold,
      minRejectionPercent,
    }),
  };

  const outReadings = readings.filter((r) => typeof r.tdsOut === 'number');
  const latestOverall =
    outReadings.length > 0 ? outReadings[outReadings.length - 1] : readings[readings.length - 1];

  // Ưu tiên điểm đo đang có cảnh báo (sau_mang_ro trước), nếu không có cảnh báo thì lấy theo điểm đo của lần đo mới nhất
  const alertingPoints = (['sau_mang_ro', 'voi_cuoi', 'khong_ro'] as TdsPoint[])
    .map((pt) => byPoint[pt])
    .filter((ev) => ev.needsRoCheck);

  const primaryEval =
    alertingPoints[0] ?? (latestOverall ? byPoint[latestOverall.tdsPoint] : byPoint.sau_mang_ro);

  const lowRejection = alertingPoints.some((p) => p.lowRejection);
  const exceedsThreshold = alertingPoints.some((p) => p.exceedsThreshold);
  const rapidIncrease = alertingPoints.some((p) => p.rapidIncrease);
  const needsRoCheck = alertingPoints.length > 0;

  const warningDetail =
    alertingPoints.length > 0
      ? alertingPoints.map((p) => p.warningDetail).filter(Boolean).join(' ')
      : undefined;

  return {
    machineId: params.machineId,
    readings,
    byPoint,
    latest: primaryEval.latest ?? latestOverall,
    previous: primaryEval.previous,
    deltaOut: primaryEval.deltaFromBaseline,
    baselineOut: primaryEval.baselineOut,
    lowRejection,
    exceedsThreshold,
    rapidIncrease,
    needsRoCheck,
    warningLabel: needsRoCheck ? 'Nên kiểm tra màng RO' : undefined,
    warningDetail,
    consultationSuggestion: needsRoCheck
      ? 'Gợi ý: Kiểm tra màng RO (đo lại trực tiếp sau màng RO nếu vừa đo ở vòi cuối, xả rửa hoặc thay màng RO mới).'
      : undefined,
  };
}

/**
 * Đánh giá bản nháp chỉ số TDS đang nhập trên form việc (QuickJobForm)
 * bằng CHÍNH quy tắc của `tdsEngine` — tuyệt đối không tự so > 50 riêng lẻ!
 */
export function evaluateSingleTdsPreview(params: {
  machineId?: string;
  draftTdsIn?: number;
  draftTdsOut?: number;
  draftTdsPoint: TdsPoint;
  draftDateISO?: string;
  excludeJobId?: string;
  jobs: Job[];
  settings?: TdsThresholdSettings;
}): PointTdsEvaluation {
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
    tdsIn: params.draftTdsIn,
    tdsOut: params.draftTdsOut,
    tdsPoint: params.draftTdsPoint,
    createdAt: '9999-12-31T23:59:59.000Z',
    updatedAt: '9999-12-31T23:59:59.000Z',
  };

  const health = evaluateMachineTdsHealth({
    machineId: virtualMachineId,
    jobs: [...priorJobs, syntheticJob],
    settings: params.settings,
  });

  return health.byPoint[params.draftTdsPoint];
}

/** Tạo dòng tóm tắt TDS chuẩn từ tdsEngine (dùng cho Phiếu dịch vụ & prompt AI nhận xét phiếu) */
export function formatTdsAssessmentForReceipt(params: {
  job: Pick<Job, 'id' | 'machineId' | 'tdsIn' | 'tdsOut' | 'tdsPoint'>;
  allJobs: Job[];
  settings?: TdsThresholdSettings;
}): {
  tdsPoint: TdsPoint;
  tdsPointLabel: string;
  needsRoCheck: boolean;
  summaryLine?: string;
  warningDetail?: string;
} {
  const tdsPoint = resolveJobTdsPoint(params.job);
  const tdsPointLabel = TDS_POINT_LABELS[tdsPoint];

  if (typeof params.job.tdsIn !== 'number' && typeof params.job.tdsOut !== 'number') {
    return { tdsPoint, tdsPointLabel, needsRoCheck: false };
  }

  const evalRes = params.job.machineId
    ? evaluateMachineTdsHealth({
        machineId: params.job.machineId,
        jobs: params.allJobs,
        settings: params.settings,
      }).byPoint[tdsPoint]
    : evaluateSingleTdsPreview({
        draftTdsIn: params.job.tdsIn,
        draftTdsOut: params.job.tdsOut,
        draftTdsPoint: tdsPoint,
        jobs: [],
        settings: params.settings,
      });

  const parts: string[] = [];
  if (typeof params.job.tdsIn === 'number') parts.push(`Đầu vào ${params.job.tdsIn} ppm`);
  if (typeof params.job.tdsOut === 'number') parts.push(`Sau lọc ${params.job.tdsOut} ppm`);
  if (typeof evalRes.latest?.rejectionRatePercent === 'number' && tdsPoint === 'sau_mang_ro') {
    parts.push(`loại bỏ ${evalRes.latest.rejectionRatePercent.toFixed(1)}%`);
  }
  const statusText = evalRes.needsRoCheck
    ? 'Cần kiểm tra màng RO'
    : tdsPoint === 'voi_cuoi'
      ? 'Ổn định (đo tại vòi cuối có lõi khoáng/hydrogen)'
      : 'Ổn định';

  return {
    tdsPoint,
    tdsPointLabel,
    needsRoCheck: evalRes.needsRoCheck,
    summaryLine: `${parts.join(' • ')} [${tdsPointLabel}] — ${statusText}`,
    warningDetail: evalRes.warningDetail,
  };
}

/** Danh sách các máy đang có cảnh báo TDS cần chăm sóc / kiểm tra màng RO (NGUỒN TÍNH DUY NHẤT) */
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

  alerts.sort((a, b) => (b.health.latest?.tdsOut ?? 0) - (a.health.latest?.tdsOut ?? 0));
  return alerts;
}
