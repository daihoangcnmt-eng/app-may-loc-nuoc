import type {
  Apartment,
  Contact,
  Job,
  Material,
  Referrer,
  ServicePackage,
  SocialGroup,
  SocialPostHistory,
  StockMovement,
} from '../types/models.ts';
import { formatMoney, SOURCE_LABELS } from './format.ts';
import { computeReceivablesSummary } from './paymentEngine.ts';
import { computeSocialGroupPerformance } from './socialPostEngine.ts';
import {
  computePeriodStats,
  getJobStatsDate,
  isMachineSaleJob,
  summarizeReferrers,
} from './statsEngine.ts';

export type AllowedStatsMetric =
  | 'profit_revenue_summary'
  | 'top_materials_used'
  | 'top_customers'
  | 'best_customer_source'
  | 'best_social_group'
  | 'unpaid_receivables'
  | 'machine_sales_count'
  | 'commission_owed'
  | 'unsupported';

export type StatsQueryPeriodType =
  | 'this_month'
  | 'last_month'
  | 'specific_month'
  | 'this_quarter'
  | 'this_year'
  | 'specific_year'
  | 'all_time';

export interface StructuredStatsQuery {
  metric: AllowedStatsMetric;
  periodType: StatsQueryPeriodType;
  /** Dạng YYYY-MM (khi specific_month) hoặc YYYY (khi specific_year) */
  periodValue?: string;
  /** Lý do nếu metric === 'unsupported' */
  unsupportedReason?: string;
}

export interface StatsQueryExecutionResult {
  supported: boolean;
  periodLabel: string;
  headline: string;
  primaryValueText: string;
  details: string[];
  jobs: Job[];
  suggestedQuestions: string[];
}

export const SAMPLE_STATS_QUESTIONS: string[] = [
  'Tháng này lãi bao nhiêu?',
  'Lõi nào dùng nhiều nhất quý này?',
  'Khách nào làm nhiều nhất năm nay?',
  'Nguồn khách nào hiệu quả nhất?',
  'Còn bao nhiêu tiền chưa thu?',
  'Tháng 11 bán mấy máy?',
];

function resolvePeriodRange(
  periodType: StatsQueryPeriodType,
  periodValue: string | undefined,
  todayISO: string
): { label: string; startISO: string; endISO: string; statsMode?: 'month' | 'year'; statsKey?: string } {
  const year = Number(todayISO.slice(0, 4)) || 2026;
  const month = Number(todayISO.slice(5, 7)) || 12;

  if (periodType === 'this_month') {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    return {
      label: `Tháng ${month}/${year}`,
      startISO: `${key}-01`,
      endISO: `${key}-31`,
      statsMode: 'month',
      statsKey: key,
    };
  }

  if (periodType === 'last_month') {
    const d = new Date(Date.UTC(year, month - 2, 1));
    const py = d.getUTCFullYear();
    const pm = d.getUTCMonth() + 1;
    const key = `${py}-${String(pm).padStart(2, '0')}`;
    return {
      label: `Tháng ${pm}/${py}`,
      startISO: `${key}-01`,
      endISO: `${key}-31`,
      statsMode: 'month',
      statsKey: key,
    };
  }

  if (periodType === 'specific_month' && periodValue && /^\d{4}-\d{2}$/.test(periodValue)) {
    const [sy, sm] = periodValue.split('-');
    return {
      label: `Tháng ${Number(sm)}/${sy}`,
      startISO: `${periodValue}-01`,
      endISO: `${periodValue}-31`,
      statsMode: 'month',
      statsKey: periodValue,
    };
  }

  if (periodType === 'this_quarter') {
    const q = Math.floor((month - 1) / 3) + 1;
    const startM = (q - 1) * 3 + 1;
    const endM = q * 3;
    return {
      label: `Quý ${q}/${year}`,
      startISO: `${year}-${String(startM).padStart(2, '0')}-01`,
      endISO: `${year}-${String(endM).padStart(2, '0')}-31`,
    };
  }

  if (periodType === 'this_year') {
    return {
      label: `Năm ${year}`,
      startISO: `${year}-01-01`,
      endISO: `${year}-12-31`,
      statsMode: 'year',
      statsKey: String(year),
    };
  }

  if (periodType === 'specific_year' && periodValue && /^\d{4}$/.test(periodValue)) {
    return {
      label: `Năm ${periodValue}`,
      startISO: `${periodValue}-01-01`,
      endISO: `${periodValue}-12-31`,
      statsMode: 'year',
      statsKey: periodValue,
    };
  }

  return {
    label: 'Toàn bộ lịch sử',
    startISO: '1900-01-01',
    endISO: '2999-12-31',
  };
}

/**
 * Thực thi truy vấn số liệu có cấu trúc (AI KHÔNG tự tính tiền — App TỰ TÍNH 100% từ statsEngine / paymentEngine / stockMovements!).
 */
export function executeStructuredStatsQuery(params: {
  query: StructuredStatsQuery;
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  packages: ServicePackage[];
  materials: Material[];
  stockMovements: StockMovement[];
  referrers: Referrer[];
  socialGroups?: SocialGroup[];
  socialPostHistory?: SocialPostHistory[];
  todayISO: string;
}): StatsQueryExecutionResult {
  const { query, todayISO } = params;

  if (query.metric === 'unsupported') {
    return {
      supported: false,
      periodLabel: '',
      headline: 'Câu hỏi nằm ngoài danh sách số liệu hỗ trợ',
      primaryValueText: 'Chưa hỗ trợ',
      details: [
        query.unsupportedReason ||
          'Mình chỉ tra cứu được các số liệu kinh doanh trong app (lãi/doanh thu, lõi dùng nhiều, khách làm nhiều, nguồn khách, công nợ chưa thu, số máy bán, hoa hồng).',
      ],
      jobs: [],
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  const period = resolvePeriodRange(query.periodType, query.periodValue, todayISO);
  const activeJobs = params.jobs.filter((j) => !j.deleted);
  const aptById = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctById = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const matById = new Map(params.materials.filter((m) => !m.deleted).map((m) => [m.id, m]));

  const inPeriodDoneJobs = activeJobs.filter((j) => {
    if (j.status !== 'da_xong') return false;
    const d = getJobStatsDate(j);
    return Boolean(d && d >= period.startISO && d <= period.endISO);
  });

  // 1. Doanh thu / Lãi / Vốn / Hoa hồng (dùng trực tiếp computePeriodStats khi là tháng/năm!)
  if (query.metric === 'profit_revenue_summary') {
    let revenue = 0;
    let cost = 0;
    let commission = 0;
    let profit = 0;
    let jobsList = inPeriodDoneJobs;

    if (period.statsMode && period.statsKey) {
      const st = computePeriodStats({
        mode: period.statsMode,
        periodKey: period.statsKey,
        jobs: params.jobs,
        apartments: params.apartments,
        contacts: params.contacts,
        packages: params.packages,
      });
      revenue = st.revenue;
      cost = st.cost;
      commission = st.commission;
      profit = st.profit;
      jobsList = st.jobs;
    } else {
      for (const j of inPeriodDoneJobs) {
        revenue += j.collectedAmount || 0;
        cost += j.totalCost || 0;
        commission += j.commissionAmount || 0;
        profit += j.profit || 0;
      }
    }

    return {
      supported: true,
      periodLabel: period.label,
      headline: `Kết quả kinh doanh ${period.label}`,
      primaryValueText: `Lãi ${formatMoney(profit)}`,
      details: [
        `Doanh thu: ${formatMoney(revenue)} (${jobsList.length} việc Đã xong)`,
        `Vốn vật tư: ${formatMoney(cost)} • Hoa hồng: ${formatMoney(commission)}`,
      ],
      jobs: jobsList,
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 2. Lõi / vật tư dùng nhiều nhất trong kỳ (kết hợp job.items của việc Đã xong & stockMovements xuất)
  if (query.metric === 'top_materials_used') {
    const qtyByMat = new Map<string, { name: string; qty: number; jobs: Set<string> }>();

    for (const j of inPeriodDoneJobs) {
      for (const it of j.items ?? []) {
        const key = it.materialId || it.name;
        const name = (it.materialId ? matById.get(it.materialId)?.name : undefined) || it.name;
        const cur = qtyByMat.get(key) ?? { name, qty: 0, jobs: new Set<string>() };
        cur.qty += Math.max(1, it.quantity || 1);
        cur.jobs.add(j.id);
        qtyByMat.set(key, cur);
      }
    }

    // Nếu việc chưa ghi items nhưng có stockMovements xuất kho trong kỳ -> bổ sung
    if (qtyByMat.size === 0) {
      for (const sm of params.stockMovements) {
        if (sm.deleted || sm.type !== 'xuat') continue;
        if (sm.date < period.startISO || sm.date > period.endISO) continue;
        const name = matById.get(sm.materialId)?.name || sm.materialId;
        const cur = qtyByMat.get(sm.materialId) ?? { name, qty: 0, jobs: new Set<string>() };
        cur.qty += Math.abs(sm.quantity || 0);
        if (sm.jobId) cur.jobs.add(sm.jobId);
        qtyByMat.set(sm.materialId, cur);
      }
    }

    const sorted = Array.from(qtyByMat.values()).sort((a, b) => b.qty - a.qty);
    const top = sorted[0];
    return {
      supported: true,
      periodLabel: period.label,
      headline: `Vật tư / Lõi dùng nhiều nhất (${period.label})`,
      primaryValueText: top ? `${top.name} (${top.qty})` : 'Chưa có dữ liệu',
      details:
        sorted.length > 0
          ? sorted.slice(0, 5).map((r, i) => `${i + 1}. ${r.name}: ${r.qty} (${r.jobs.size} việc)`)
          : [`Chưa có vật tư nào được xuất trong ${period.label}.`],
      jobs: top ? inPeriodDoneJobs.filter((j) => top.jobs.has(j.id)) : [],
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 3. Khách hàng / căn hộ làm nhiều nhất
  if (query.metric === 'top_customers') {
    const byApt = new Map<string, { label: string; count: number; revenue: number; jobs: Job[] }>();
    for (const j of inPeriodDoneJobs) {
      const key = j.apartmentId || j.contactId;
      const apt = aptById.get(j.apartmentId);
      const ct = ctById.get(j.contactId);
      const label = [apt?.normalizedUnitCode || apt?.unitCode, ct?.name].filter(Boolean).join(' — ') || 'Khách';
      const cur = byApt.get(key) ?? { label, count: 0, revenue: 0, jobs: [] };
      cur.count += 1;
      cur.revenue += j.collectedAmount || 0;
      cur.jobs.push(j);
      byApt.set(key, cur);
    }
    const sorted = Array.from(byApt.values()).sort(
      (a, b) => b.count - a.count || b.revenue - a.revenue
    );
    const top = sorted[0];
    return {
      supported: true,
      periodLabel: period.label,
      headline: `Khách làm nhiều nhất (${period.label})`,
      primaryValueText: top ? `${top.label} (${top.count} việc)` : 'Chưa có dữ liệu',
      details:
        sorted.length > 0
          ? sorted
              .slice(0, 5)
              .map((r, i) => `${i + 1}. ${r.label}: ${r.count} việc • ${formatMoney(r.revenue)}`)
          : [`Chưa có việc Đã xong nào trong ${period.label}.`],
      jobs: top ? top.jobs : [],
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 4. Nguồn khách hiệu quả nhất
  if (query.metric === 'best_customer_source') {
    const bySource = new Map<string, { label: string; count: number; revenue: number; profit: number; jobs: Job[] }>();
    for (const j of inPeriodDoneJobs) {
      const ct = ctById.get(j.contactId);
      const src = ct?.source || (j.referrerId ? 'nguoi_gioi_thieu' : 'khac');
      const label = SOURCE_LABELS[src] || src;
      const cur = bySource.get(src) ?? { label, count: 0, revenue: 0, profit: 0, jobs: [] };
      cur.count += 1;
      cur.revenue += j.collectedAmount || 0;
      cur.profit += j.profit || 0;
      cur.jobs.push(j);
      bySource.set(src, cur);
    }
    const sorted = Array.from(bySource.values()).sort(
      (a, b) => b.profit - a.profit || b.count - a.count
    );
    const top = sorted[0];
    return {
      supported: true,
      periodLabel: period.label,
      headline: `Nguồn khách hiệu quả nhất (${period.label})`,
      primaryValueText: top ? `${top.label} (${top.count} việc)` : 'Chưa có dữ liệu',
      details:
        sorted.length > 0
          ? sorted
              .slice(0, 5)
              .map(
                (r, i) =>
                  `${i + 1}. ${r.label}: ${r.count} việc • Thu ${formatMoney(r.revenue)} • Lãi ${formatMoney(r.profit)}`
              )
          : [`Chưa có dữ liệu nguồn khách trong ${period.label}.`],
      jobs: top ? top.jobs : [],
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 4b. Nhóm đăng bài ra khách nhiều nhất (Chặng 6D)
  if (query.metric === 'best_social_group') {
    const perf = computeSocialGroupPerformance({
      groups: params.socialGroups ?? [],
      contacts: params.contacts,
      jobs: inPeriodDoneJobs,
      history: params.socialPostHistory ?? [],
    });
    const top = perf[0];
    const topGroupJobs = top
      ? inPeriodDoneJobs.filter(
          (j) =>
            j.sourceGroupId === top.groupId ||
            ctById.get(j.contactId)?.sourceGroupId === top.groupId
        )
      : [];
    return {
      supported: true,
      periodLabel: period.label,
      headline: `Nhóm đăng bài ra khách nhiều nhất (${period.label})`,
      primaryValueText: top
        ? `${top.groupName} (${top.customerCount} khách)`
        : 'Chưa có khách gắn từ nhóm',
      details:
        perf.length > 0
          ? perf
              .slice(0, 5)
              .map(
                (r, i) =>
                  `${i + 1}. ${r.groupName}: ${r.customerCount} khách • ${r.postCount} bài đăng • Thu ${formatMoney(r.revenue)}`
              )
          : ['Chưa có khách nào được gắn nguồn từ nhóm đăng bài trong kỳ này.'],
      jobs: topGroupJobs,
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 5. Tiền chưa thu (công nợ khách)
  if (query.metric === 'unpaid_receivables') {
    const rec = computeReceivablesSummary({
      jobs: params.jobs,
      apartments: params.apartments,
      contacts: params.contacts,
    });
    return {
      supported: true,
      periodLabel: 'Hiện tại',
      headline: 'Tổng tiền khách chưa thanh toán',
      primaryValueText: formatMoney(rec.totalUnpaidAmount),
      details:
        rec.items.length > 0
          ? [
              `Có ${rec.totalJobs} việc đang chờ thu.`,
              ...rec.items
                .slice(0, 5)
                .map(
                  (it) =>
                    `• ${it.apartment?.normalizedUnitCode || it.apartment?.unitCode || 'Căn'} (${it.contact?.name || 'Khách'}): còn ${formatMoney(it.remainingAmount)}`
                ),
            ]
          : ['Tuyệt vời! Hiện không có công việc nào chưa thu tiền.'],
      jobs: rec.items.map((i) => i.job),
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 6. Số máy bán được trong kỳ
  if (query.metric === 'machine_sales_count') {
    const saleJobs = inPeriodDoneJobs.filter((j) => isMachineSaleJob(j));
    const rev = saleJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0);
    const prof = saleJobs.reduce((s, j) => s + (j.profit || 0), 0);
    return {
      supported: true,
      periodLabel: period.label,
      headline: `Kết quả bán máy (${period.label})`,
      primaryValueText: `${saleJobs.length} máy`,
      details: [
        `Doanh thu bán máy: ${formatMoney(rev)}`,
        `Lợi nhuận bán máy: ${formatMoney(prof)}`,
      ],
      jobs: saleJobs,
      suggestedQuestions: SAMPLE_STATS_QUESTIONS,
    };
  }

  // 7. Hoa hồng còn nợ
  const refOverview = summarizeReferrers({
    referrers: params.referrers,
    jobs: params.jobs,
    apartments: params.apartments,
    contacts: params.contacts,
  });
  const unpaidRefJobs = refOverview.summaries.flatMap((s) => s.unpaidJobs);
  return {
    supported: true,
    periodLabel: 'Hiện tại',
    headline: 'Hoa hồng người giới thiệu còn nợ',
    primaryValueText: formatMoney(refOverview.totalUnpaid),
    details: [
      `Tổng hoa hồng đã phát sinh: ${formatMoney(refOverview.totalCommission)} (Đã trả: ${formatMoney(refOverview.totalPaid)})`,
      ...refOverview.summaries
        .filter((s) => s.unpaidCommission > 0)
        .map((s) => `• ${s.referrer.name}: còn nợ ${formatMoney(s.unpaidCommission)} (${s.unpaidJobs.length} việc)`),
    ],
    jobs: unpaidRefJobs,
    suggestedQuestions: SAMPLE_STATS_QUESTIONS,
  };
}
