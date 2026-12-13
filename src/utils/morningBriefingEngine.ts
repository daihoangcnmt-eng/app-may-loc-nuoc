import type {
  AiPeriodicRun,
  Apartment,
  AppSettings,
  Contact,
  InventoryItem,
  Job,
  Machine,
  Material,
  Referrer,
  ReminderCycle,
  ServicePackage,
  StockAudit,
  StockMovement,
} from '../types/models.ts';
import { shouldRunPeriodicAiTask } from '../ai/aiLogs.ts';
import { addDaysISO, computeTodayDashboard } from './dueEngine.ts';
import {
  computeInventorySnapshot,
  evaluateMonthlyAuditReminder,
  type MonthlyAuditReminderStatus,
} from './inventoryEngine.ts';
import { computeDailyPackingList } from './packingEngine.ts';
import { computeReceivablesSummary } from './paymentEngine.ts';
import { summarizeReferrers } from './statsEngine.ts';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from './tdsEngine.ts';

export const MORNING_BRIEFING_FEATURE = 'morning_briefing';

export interface MorningBriefingData {
  todayISO: string;
  yesterdayISO: string;
  scheduledTodayCount: number;
  packingItemsCount: number;
  packingShortageCount: number;
  needCallbackCount: number;
  dueCoreMachinesCount: number;
  overdueMachinesCount: number;
  unpaidCount: number;
  unpaidAmount: number;
  roCheckCount: number;
  /** Số máy có Nước sau cụm lõi chức năng quá thấp (< ngưỡng khoáng) */
  functionalLowCount: number;
  lowStockCount: number;
  yesterdayJobsCount: number;
  yesterdayRevenue: number;
  yesterdayProfit: number;
  unpaidCommissionAmount: number;
  unpaidCommissionReferrersCount: number;
  /** Chặng 6C.3: Nhắc kiểm kho đầu tháng / chưa có mốc kiểm kho */
  auditReminder: MonthlyAuditReminderStatus;
  /** Bản ghi định kỳ của ngày hôm nay nếu máy này hoặc máy kia đã gọi AI rồi */
  existingAiRun?: AiPeriodicRun;
}

export function getMorningBriefingRunId(todayISO: string): string {
  return `${MORNING_BRIEFING_FEATURE}__${todayISO}`;
}

/**
 * Tổng hợp Bản tin buổi sáng 100% OFFLINE ngay trên máy từ toàn bộ engine hiện có.
 * Không gọi mạng; AI chỉ dùng (tối đa 1 lần/ngày cho cả 2 máy) để thêm 1–2 câu "Ưu tiên hôm nay".
 */
export function computeMorningBriefing(params: {
  todayISO: string;
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  materials: Material[];
  packages: ServicePackage[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
  inventory: InventoryItem[];
  referrers: Referrer[];
  reminderCycles: ReminderCycle[];
  aiPeriodicRuns?: AiPeriodicRun[];
  settings: AppSettings;
}): MorningBriefingData {
  const { todayISO } = params;
  const yesterdayISO = addDaysISO(todayISO, -1);

  const dashboard = computeTodayDashboard({
    apartments: params.apartments,
    machines: params.machines,
    contacts: params.contacts,
    jobs: params.jobs,
    reminderCycles: params.reminderCycles,
    settings: params.settings,
    today: todayISO,
  });

  const packing = computeDailyPackingList({
    dateISO: todayISO,
    jobs: params.jobs,
    apartments: params.apartments,
    machines: params.machines,
    materials: params.materials,
    packages: params.packages,
    stockMovements: params.stockMovements,
    stockAudits: params.stockAudits,
    inventory: params.inventory,
    reminderCycles: params.reminderCycles,
    settings: params.settings,
  });

  const receivables = computeReceivablesSummary({
    jobs: params.jobs,
    apartments: params.apartments,
    contacts: params.contacts,
  });

  const roAlerts = getMachinesNeedingRoCheck({
    machines: params.machines,
    apartments: params.apartments,
    contacts: params.contacts,
    jobs: params.jobs,
    settings: params.settings,
  });

  const functionalLowAlerts = getMachinesNeedingFunctionalCheck({
    machines: params.machines,
    apartments: params.apartments,
    contacts: params.contacts,
    jobs: params.jobs,
    settings: params.settings,
  });

  const invSnap = computeInventorySnapshot({
    materials: params.materials,
    stockMovements: params.stockMovements,
    stockAudits: params.stockAudits,
    inventory: params.inventory,
    jobs: params.jobs,
    packages: params.packages,
    settings: params.settings,
    todayISO,
  });

  const auditReminder = evaluateMonthlyAuditReminder({
    stockAudits: params.stockAudits,
    settings: params.settings,
    todayISO,
  });

  const refOverview = summarizeReferrers({
    referrers: params.referrers,
    jobs: params.jobs,
    apartments: params.apartments,
    contacts: params.contacts,
  });

  // Khách cần gọi / nhắn lại (đợi phản hồi, đã báo giá, mới liên hệ chưa xong)
  const needCallbackCount = params.jobs.filter(
    (j) =>
      !j.deleted &&
      (j.status === 'doi_phan_hoi' || j.status === 'da_bao_gia' || j.status === 'moi_lien_he')
  ).length;

  // Hôm qua thu / lãi
  const yesterdayDoneJobs = params.jobs.filter(
    (j) =>
      !j.deleted &&
      j.status === 'da_xong' &&
      (j.executionDate || j.contactDate || '').slice(0, 10) === yesterdayISO
  );
  const yesterdayRevenue = yesterdayDoneJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0);
  const yesterdayProfit = yesterdayDoneJobs.reduce((s, j) => s + (j.profit || 0), 0);

  const runId = getMorningBriefingRunId(todayISO);
  const existingAiRun = (params.aiPeriodicRuns ?? []).find(
    (r) =>
      !r.deleted &&
      (r.id === runId ||
        (r.feature === MORNING_BRIEFING_FEATURE && r.periodKey === todayISO))
  );

  return {
    todayISO,
    yesterdayISO,
    scheduledTodayCount: dashboard.scheduledToday.length,
    packingItemsCount: packing.items.length,
    packingShortageCount: packing.shortageItems.length,
    needCallbackCount,
    dueCoreMachinesCount:
      dashboard.summary.overdueMachineCount + dashboard.summary.due7MachineCount,
    overdueMachinesCount: dashboard.summary.overdueMachineCount,
    unpaidCount: receivables.totalJobs,
    unpaidAmount: receivables.totalUnpaidAmount,
    roCheckCount: roAlerts.length,
    functionalLowCount: functionalLowAlerts.length,
    lowStockCount: invSnap.lowOrOutItems.length,
    yesterdayJobsCount: yesterdayDoneJobs.length,
    yesterdayRevenue,
    yesterdayProfit,
    unpaidCommissionAmount: refOverview.totalUnpaid,
    unpaidCommissionReferrersCount: refOverview.summaries.filter((s) => s.unpaidCommission > 0)
      .length,
    auditReminder,
    existingAiRun,
  };
}

/** Kiểm tra có được phép gọi AI tạo câu "Ưu tiên hôm nay" (tối đa 1 lần/ngày cho cả 2 máy, sau khi sync xong) */
export function canRunMorningBriefingAI(params: {
  todayISO: string;
  syncEnabled: boolean;
  syncCompletedAfterOpen: boolean;
  existingRuns: AiPeriodicRun[];
}): { allowed: boolean; reason: string; runId: string } {
  return shouldRunPeriodicAiTask({
    feature: MORNING_BRIEFING_FEATURE,
    periodKey: params.todayISO,
    syncEnabled: params.syncEnabled,
    syncCompletedAfterOpen: params.syncCompletedAfterOpen,
    existingRuns: params.existingRuns,
  });
}
