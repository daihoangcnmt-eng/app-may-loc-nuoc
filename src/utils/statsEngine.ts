import type {
  Apartment,
  AppSettings,
  Contact,
  ContactRole,
  CustomerSource,
  Job,
  Referrer,
  ServicePackage,
} from '../types/models.ts';
import { getJobPaidAmount, getJobRemainingDebt } from './paymentEngine.ts';

export type CommissionSettingsSlice = Pick<
  AppSettings,
  'commissionMode' | 'commissionFixedDefault' | 'commissionPercentDefault'
>;

/**
 * Tính mức hoa hồng cho 1 việc theo đúng quy tắc mục 3.3 PROJECT_CONTEXT:
 * - Người giới thiệu có mức riêng (cố định hoặc % giá thu) -> dùng mức riêng.
 * - Để mặc định ('default' hoặc chưa nhập giá trị) -> dùng cấu hình mặc định trong Cài đặt (45.000đ hoặc 15% giá thu).
 */
export function computeCommissionAmount(params: {
  referrer?: Pick<Referrer, 'customCommissionType' | 'customCommissionValue'>;
  collectedAmount: number;
  settings: CommissionSettingsSlice;
}): number {
  const { referrer, collectedAmount, settings } = params;
  if (!referrer) return 0;
  const safeCollected = Math.max(0, Number(collectedAmount) || 0);

  if (
    referrer.customCommissionType === 'fixed' &&
    typeof referrer.customCommissionValue === 'number' &&
    Number.isFinite(referrer.customCommissionValue)
  ) {
    return Math.max(0, Math.round(referrer.customCommissionValue));
  }

  if (
    referrer.customCommissionType === 'percent' &&
    typeof referrer.customCommissionValue === 'number' &&
    Number.isFinite(referrer.customCommissionValue)
  ) {
    return Math.max(0, Math.round((safeCollected * referrer.customCommissionValue) / 100));
  }

  if (settings.commissionMode === 'percent') {
    const pct = Number(settings.commissionPercentDefault) || 0;
    return Math.max(0, Math.round((safeCollected * pct) / 100));
  }

  return Math.max(0, Math.round(Number(settings.commissionFixedDefault) || 0));
}

export interface ReferrerSummary {
  referrer: Referrer;
  /** Tất cả việc gắn với người giới thiệu này (mới nhất lên trên) */
  jobs: Job[];
  /** Các việc Đã xong của người giới thiệu này */
  doneJobs: Job[];
  /** Các việc Đã xong còn nợ hoa hồng (commissionAmount > 0, chưa trả) */
  unpaidJobs: Job[];
  /** Tổng số khách hàng / căn hộ khác nhau do người này giới thiệu */
  customerCount: number;
  /** Tổng doanh thu mang lại (tính từ việc Đã xong) */
  revenueBrought: number;
  /** Tổng hoa hồng (đã trả + còn nợ) */
  totalCommission: number;
  paidCommission: number;
  unpaidCommission: number;
}

export interface ReferrersOverview {
  summaries: ReferrerSummary[];
  totalReferrers: number;
  totalRevenueBrought: number;
  totalCommission: number;
  totalPaid: number;
  totalUnpaid: number;
}

/** Ngày dùng để sắp xếp / gom thống kê: ưu tiên Ngày thi công, trống lấy Ngày liên hệ */
export function getJobStatsDate(job: Pick<Job, 'executionDate' | 'contactDate' | 'createdAt'>): string {
  if (job.executionDate && /^\d{4}-\d{2}-\d{2}/.test(job.executionDate)) {
    return job.executionDate.slice(0, 10);
  }
  if (job.contactDate && /^\d{4}-\d{2}-\d{2}/.test(job.contactDate)) {
    return job.contactDate.slice(0, 10);
  }
  if (job.createdAt && /^\d{4}-\d{2}-\d{2}/.test(job.createdAt)) {
    return job.createdAt.slice(0, 10);
  }
  return '';
}

export function getJobMonthKey(job: Pick<Job, 'executionDate' | 'contactDate' | 'createdAt'>): string {
  const d = getJobStatsDate(job);
  return d.length >= 7 ? d.slice(0, 7) : '';
}

export function getJobYear(job: Pick<Job, 'executionDate' | 'contactDate' | 'createdAt'>): number | null {
  const d = getJobStatsDate(job);
  if (d.length < 4) return null;
  const y = Number(d.slice(0, 4));
  return Number.isFinite(y) ? y : null;
}

/**
 * Tổng hợp danh bạ Người giới thiệu & Hoa hồng.
 * Đảm bảo khớp 100% số liệu đã nhập từ Excel (vd: 4 việc Uyên = 180.000đ đã trả, lệch 0đ).
 */
export function summarizeReferrers(params: {
  referrers: Referrer[];
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
}): ReferrersOverview {
  const activeRefs = params.referrers.filter((r) => !r.deleted);
  const activeJobs = params.jobs.filter((j) => !j.deleted);
  const activeApts = params.apartments.filter((a) => !a.deleted);
  const activeContacts = params.contacts.filter((c) => !c.deleted);

  const jobsByRef = new Map<string, Job[]>();
  for (const job of activeJobs) {
    if (!job.referrerId) continue;
    const list = jobsByRef.get(job.referrerId) ?? [];
    list.push(job);
    jobsByRef.set(job.referrerId, list);
  }

  const summaries: ReferrerSummary[] = activeRefs.map((ref) => {
    const relatedJobs = [...(jobsByRef.get(ref.id) ?? [])].sort((a, b) =>
      getJobStatsDate(b).localeCompare(getJobStatsDate(a))
    );
    const doneJobs = relatedJobs.filter((j) => j.status === 'da_xong');

    // Đếm tổng khách khác nhau (theo apartmentId ưu tiên, fallback contactId)
    const customerKeys = new Set<string>();
    for (const j of relatedJobs) {
      if (j.apartmentId) customerKeys.add(`apt:${j.apartmentId}`);
      else if (j.contactId) customerKeys.add(`ct:${j.contactId}`);
    }
    for (const a of activeApts) {
      if (a.defaultReferrerId === ref.id) customerKeys.add(`apt:${a.id}`);
    }
    for (const c of activeContacts) {
      if (c.referrerId === ref.id) {
        const hasApt = activeApts.some(
          (a) =>
            a.ownerContactId === c.id ||
            a.currentTenantContactId === c.id ||
            a.occupancyHistory?.some((h) => h.contactId === c.id)
        );
        if (!hasApt) customerKeys.add(`ct:${c.id}`);
      }
    }

    const revenueBrought = doneJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0);

    let paidCommission = 0;
    let unpaidCommission = 0;
    const unpaidJobs: Job[] = [];

    for (const j of relatedJobs) {
      // Chặng 7B.3 (B1): Hoa hồng CHỈ tính khi việc Đã xong (da_xong)
      if (j.status !== 'da_xong') continue;
      const comm = j.commissionAmount || 0;
      if (comm <= 0) continue;
      if (j.commissionStatus === 'da_tra') {
        paidCommission += comm;
      } else {
        unpaidCommission += comm;
        unpaidJobs.push(j);
      }
    }

    return {
      referrer: ref,
      jobs: relatedJobs,
      doneJobs,
      unpaidJobs,
      customerCount: customerKeys.size,
      revenueBrought,
      totalCommission: paidCommission + unpaidCommission,
      paidCommission,
      unpaidCommission,
    };
  });

  summaries.sort((a, b) => {
    if (b.unpaidCommission !== a.unpaidCommission) return b.unpaidCommission - a.unpaidCommission;
    if (b.totalCommission !== a.totalCommission) return b.totalCommission - a.totalCommission;
    if (b.customerCount !== a.customerCount) return b.customerCount - a.customerCount;
    return a.referrer.name.localeCompare(b.referrer.name, 'vi');
  });

  return {
    summaries,
    totalReferrers: summaries.length,
    totalRevenueBrought: summaries.reduce((s, r) => s + r.revenueBrought, 0),
    totalCommission: summaries.reduce((s, r) => s + r.totalCommission, 0),
    totalPaid: summaries.reduce((s, r) => s + r.paidCommission, 0),
    totalUnpaid: summaries.reduce((s, r) => s + r.unpaidCommission, 0),
  };
}

export interface PaidCommissionNotDoneItem {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  referrer?: Referrer;
  commissionAmount: number;
}

/**
 * Quét CHỈ ĐỌC các việc đã đánh dấu "Đã trả" hoa hồng nhưng trạng thái việc chưa phải Đã xong (Chặng 7B.3 – B1).
 * Không tự sửa dữ liệu; chỉ liệt kê để chủ app mở việc kiểm tra.
 */
export function findJobsWithPaidCommissionNotDone(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  referrers: Referrer[];
}): PaidCommissionNotDoneItem[] {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const refMap = new Map(params.referrers.filter((r) => !r.deleted).map((r) => [r.id, r]));

  const items: PaidCommissionNotDoneItem[] = [];
  for (const job of params.jobs) {
    if (job.deleted) continue;
    if (job.status === 'da_xong') continue;
    const comm = Math.max(0, Math.round(Number(job.commissionAmount) || 0));
    if (comm <= 0 || job.commissionStatus !== 'da_tra') continue;
    items.push({
      job,
      apartment: aptMap.get(job.apartmentId),
      contact: ctMap.get(job.contactId),
      referrer: job.referrerId ? refMap.get(job.referrerId) : undefined,
      commissionAmount: comm,
    });
  }
  items.sort((a, b) => getJobStatsDate(b.job).localeCompare(getJobStatsDate(a.job)));
  return items;
}

// =========================================================================
// THỐNG KÊ THÁNG & CẢ NĂM (Mục 3.5 PROJECT_CONTEXT)
// =========================================================================

export function resolveJobEffectiveRole(
  job: Job,
  aptById: Map<string, Apartment>,
  contactById: Map<string, Contact>
): ContactRole {
  const apt = aptById.get(job.apartmentId);
  const ct = contactById.get(job.contactId);
  if (apt?.ownerContactId && apt.ownerContactId === job.contactId) return 'chu_nha';
  if (apt?.currentTenantContactId && apt.currentTenantContactId === job.contactId) {
    return 'khach_thue';
  }
  if (ct?.role && ct.role !== 'chua_ro') return ct.role;
  if (apt?.currentTenantContactId) return 'khach_thue';
  if (apt?.ownerContactId) return 'chu_nha';
  return 'chua_ro';
}

export function resolveJobCustomerSource(
  job: Job,
  contactById: Map<string, Contact>
): CustomerSource {
  const ct = contactById.get(job.contactId);
  if (ct?.source) return ct.source;
  if (job.referrerId) return 'nguoi_gioi_thieu';
  return 'khac';
}

/** Việc được xem là "Thay toàn bộ lõi" nếu dùng gói isFullSet hoặc thay đủ 3 nhóm lõi (thô + chức năng + RO) */
export function isFullSetJob(job: Job, pkgById: Map<string, ServicePackage>): boolean {
  if (job.packageId && pkgById.get(job.packageId)?.isFullSet) return true;
  const cores = new Set(job.coreGroupsReplaced ?? []);
  return cores.has('loi_tho') && cores.has('cum_chuc_nang') && cores.has('loi_ro');
}

export interface RoleStatsRow {
  role: ContactRole;
  jobCount: number;
  fullSetCount: number;
  fullSetRate: number; // 0..100
  totalRevenue: number;
  totalProfit: number;
  avgProfit: number;
  jobs: Job[];
  fullSetJobs: Job[];
}

export interface SourceStatsRow {
  source: CustomerSource;
  jobCount: number;
  sharePercent: number; // 0..100
  totalRevenue: number;
  totalProfit: number;
  jobs: Job[];
}

export interface MonthSeriesPoint {
  month: number; // 1..12
  monthKey: string; // YYYY-MM
  label: string; // T1..T12
  revenue: number;
  cost: number;
  commission: number;
  profit: number;
  jobCount: number;
  jobs: Job[];
}

export interface SegmentStatsSlice {
  jobCount: number;
  revenue: number;
  cost: number;
  commission: number;
  profit: number;
  jobs: Job[];
}

export interface PeriodStatsResult {
  mode: 'month' | 'year';
  periodKey: string; // YYYY-MM hoặc YYYY
  jobCount: number;
  revenue: number;
  /** Tiền thực tế đã thu trong kỳ (Chặng 6B) */
  paidRevenue: number;
  /** Tiền còn chưa thu / công nợ trong kỳ (Chặng 6B) */
  unpaidRevenue: number;
  /** Danh sách các việc Đã xong trong kỳ còn chưa thu đủ tiền */
  unpaidJobs: Job[];
  cost: number;
  commission: number;
  profit: number;
  /** Toàn bộ việc Đã xong trong kỳ (mới nhất lên trên) */
  jobs: Job[];
  /** Các việc Đã xong có phát sinh hoa hồng */
  commissionJobs: Job[];
  /** Việc của khách mới (lần đầu hoàn thành dịch vụ) */
  newCustomerJobs: Job[];
  /** Việc của khách quay lại (đã từng có ít nhất 1 việc Đã xong trước đó) */
  returningCustomerJobs: Job[];
  byRole: RoleStatsRow[];
  bySource: SourceStatsRow[];
  /** Tách riêng doanh thu / vốn / hoa hồng / lãi Bán máy mới (Chặng 5b) */
  machineSales: SegmentStatsSlice;
  /** Phần dịch vụ thay lõi / sửa chữa / bảo trì còn lại */
  serviceOnly: SegmentStatsSlice;
}

/** Xác định 1 công việc có phải việc Bán máy mới hay không */
export function isMachineSaleJob(job: Pick<Job, 'soldMachineProductId' | 'items'>): boolean {
  if (job.soldMachineProductId) return true;
  return (job.items ?? []).some((it) => it.group === 'may');
}

/**
 * Xác định tập ID các việc "Khách mới" vs "Khách quay lại" trên toàn bộ lịch sử việc Đã xong.
 * - Mỗi căn hộ (ưu tiên apartmentId, fallback contactId) có việc Đã xong ĐẦU TIÊN theo thời gian -> Khách mới.
 * - Các việc Đã xong sau đó của cùng căn hộ (hoặc cùng khách hàng) -> Khách quay lại.
 */
export function classifyNewVsReturningDoneJobs(allJobs: Job[]): {
  newJobIds: Set<string>;
  returningJobIds: Set<string>;
} {
  const doneJobs = allJobs
    .filter((j) => !j.deleted && j.status === 'da_xong')
    .sort((a, b) => {
      const da = getJobStatsDate(a);
      const db = getJobStatsDate(b);
      if (da !== db) return da.localeCompare(db);
      const sttA = a.stt ?? Number.MAX_SAFE_INTEGER;
      const sttB = b.stt ?? Number.MAX_SAFE_INTEGER;
      if (sttA !== sttB) return sttA - sttB;
      const ca = a.createdAt || '';
      const cb = b.createdAt || '';
      if (ca !== cb) return ca.localeCompare(cb);
      return a.id.localeCompare(b.id);
    });

  const seenCustomerKeys = new Set<string>();
  const newJobIds = new Set<string>();
  const returningJobIds = new Set<string>();

  for (const job of doneJobs) {
    const aptKey = job.apartmentId ? `apt:${job.apartmentId}` : '';
    const ctKey = job.contactId ? `ct:${job.contactId}` : '';
    const isReturning =
      (aptKey !== '' && seenCustomerKeys.has(aptKey)) ||
      (ctKey !== '' && seenCustomerKeys.has(ctKey));

    if (isReturning) {
      returningJobIds.add(job.id);
    } else {
      newJobIds.add(job.id);
    }

    if (aptKey) seenCustomerKeys.add(aptKey);
    if (ctKey) seenCustomerKeys.add(ctKey);
  }

  return { newJobIds, returningJobIds };
}

/**
 * Tính toàn bộ thống kê cho 1 tháng (`YYYY-MM`) hoặc cả 1 năm (`YYYY`).
 * CHỈ tính việc trạng thái `"da_xong"`, gom theo Ngày thi công (trống lấy Ngày liên hệ).
 */
export function computePeriodStats(params: {
  mode: 'month' | 'year';
  periodKey: string; // 'YYYY-MM' hoặc 'YYYY'
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  packages: ServicePackage[];
}): PeriodStatsResult {
  const { mode, periodKey, jobs, apartments, contacts, packages } = params;
  const activeApts = apartments.filter((a) => !a.deleted);
  const activeContacts = contacts.filter((c) => !c.deleted);
  const activePkgs = packages.filter((p) => !p.deleted);

  const aptById = new Map(activeApts.map((a) => [a.id, a]));
  const contactById = new Map(activeContacts.map((c) => [c.id, c]));
  const pkgById = new Map(activePkgs.map((p) => [p.id, p]));

  const { returningJobIds } = classifyNewVsReturningDoneJobs(jobs);

  const periodDoneJobs = jobs
    .filter((j) => {
      if (j.deleted || j.status !== 'da_xong') return false;
      const d = getJobStatsDate(j);
      if (!d) return false;
      return mode === 'month' ? d.slice(0, 7) === periodKey : d.slice(0, 4) === periodKey;
    })
    .sort((a, b) => getJobStatsDate(b).localeCompare(getJobStatsDate(a)));

  let revenue = 0;
  let paidRevenue = 0;
  let unpaidRevenue = 0;
  let cost = 0;
  let commission = 0;
  let profit = 0;

  const commissionJobs: Job[] = [];
  const unpaidJobs: Job[] = [];
  const newCustomerJobs: Job[] = [];
  const returningCustomerJobs: Job[] = [];
  const machineSaleJobs: Job[] = [];
  const serviceOnlyJobs: Job[] = [];

  const roleBuckets: Record<ContactRole, Job[]> = {
    chu_nha: [],
    khach_thue: [],
    chua_ro: [],
  };
  const sourceBuckets = new Map<CustomerSource, Job[]>();

  for (const job of periodDoneJobs) {
    revenue += job.collectedAmount || 0;
    const paid = getJobPaidAmount(job);
    const rem = getJobRemainingDebt(job);
    paidRevenue += paid;
    unpaidRevenue += rem;
    if (rem > 0) unpaidJobs.push(job);
    cost += job.totalCost || 0;
    commission += job.commissionAmount || 0;
    profit += job.profit || 0;

    if ((job.commissionAmount || 0) > 0) commissionJobs.push(job);
    if (returningJobIds.has(job.id)) returningCustomerJobs.push(job);
    else newCustomerJobs.push(job);

    if (isMachineSaleJob(job)) machineSaleJobs.push(job);
    else serviceOnlyJobs.push(job);

    const role = resolveJobEffectiveRole(job, aptById, contactById);
    roleBuckets[role].push(job);

    const src = resolveJobCustomerSource(job, contactById);
    const list = sourceBuckets.get(src) ?? [];
    list.push(job);
    sourceBuckets.set(src, list);
  }

  const byRole: RoleStatsRow[] = (['chu_nha', 'khach_thue', 'chua_ro'] as ContactRole[]).map(
    (role) => {
      const list = roleBuckets[role];
      const fullSetJobs = list.filter((j) => isFullSetJob(j, pkgById));
      const totalRevenue = list.reduce((s, j) => s + (j.collectedAmount || 0), 0);
      const totalProfit = list.reduce((s, j) => s + (j.profit || 0), 0);
      const jobCount = list.length;
      return {
        role,
        jobCount,
        fullSetCount: fullSetJobs.length,
        fullSetRate: jobCount > 0 ? Math.round((fullSetJobs.length / jobCount) * 100) : 0,
        totalRevenue,
        totalProfit,
        avgProfit: jobCount > 0 ? Math.round(totalProfit / jobCount) : 0,
        jobs: list,
        fullSetJobs,
      };
    }
  );

  const totalCount = periodDoneJobs.length;
  const bySource: SourceStatsRow[] = Array.from(sourceBuckets.entries())
    .map(([source, list]) => {
      const totalRevenue = list.reduce((s, j) => s + (j.collectedAmount || 0), 0);
      const totalProfit = list.reduce((s, j) => s + (j.profit || 0), 0);
      return {
        source,
        jobCount: list.length,
        sharePercent: totalCount > 0 ? Math.round((list.length / totalCount) * 100) : 0,
        totalRevenue,
        totalProfit,
        jobs: list,
      };
    })
    .sort((a, b) => {
      if (b.jobCount !== a.jobCount) return b.jobCount - a.jobCount;
      return b.totalRevenue - a.totalRevenue;
    });

  const summarizeSlice = (list: Job[]): SegmentStatsSlice => ({
    jobCount: list.length,
    revenue: list.reduce((s, j) => s + (j.collectedAmount || 0), 0),
    cost: list.reduce((s, j) => s + (j.totalCost || 0), 0),
    commission: list.reduce((s, j) => s + (j.commissionAmount || 0), 0),
    profit: list.reduce((s, j) => s + (j.profit || 0), 0),
    jobs: list,
  });

  return {
    mode,
    periodKey,
    jobCount: totalCount,
    revenue,
    paidRevenue,
    unpaidRevenue,
    unpaidJobs,
    cost,
    commission,
    profit,
    jobs: periodDoneJobs,
    commissionJobs,
    newCustomerJobs,
    returningCustomerJobs,
    byRole,
    bySource,
    machineSales: summarizeSlice(machineSaleJobs),
    serviceOnly: summarizeSlice(serviceOnlyJobs),
  };
}

/**
 * Chuỗi 12 tháng Doanh thu & Lợi nhuận cho 1 năm (dùng vẽ biểu đồ 12 tháng).
 */
export function computeYearly12MonthsSeries(jobs: Job[], year: number): MonthSeriesPoint[] {
  const yearStr = String(year);
  const buckets: Job[][] = Array.from({ length: 12 }, () => []);

  for (const job of jobs) {
    if (job.deleted || job.status !== 'da_xong') continue;
    const d = getJobStatsDate(job);
    if (!d || d.slice(0, 4) !== yearStr) continue;
    const m = Number(d.slice(5, 7));
    if (m >= 1 && m <= 12) {
      buckets[m - 1].push(job);
    }
  }

  return buckets.map((list, idx) => {
    const month = idx + 1;
    const monthKey = `${yearStr}-${String(month).padStart(2, '0')}`;
    const sorted = [...list].sort((a, b) =>
      getJobStatsDate(b).localeCompare(getJobStatsDate(a))
    );
    return {
      month,
      monthKey,
      label: `T${month}`,
      revenue: sorted.reduce((s, j) => s + (j.collectedAmount || 0), 0),
      cost: sorted.reduce((s, j) => s + (j.totalCost || 0), 0),
      commission: sorted.reduce((s, j) => s + (j.commissionAmount || 0), 0),
      profit: sorted.reduce((s, j) => s + (j.profit || 0), 0),
      jobCount: sorted.length,
      jobs: sorted,
    };
  });
}

/** Cộng / trừ tháng cho chuỗi YYYY-MM */
export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = (Number(mStr) || 1) - 1;
  const d = new Date(Date.UTC(y, m + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
