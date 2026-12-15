import type { Apartment, Contact } from '../types/models.ts';
import {
  formatOverdueLabel,
  groupDueItemsByApartment,
  type EnrichedDueItem,
  type TodayDashboardData,
} from './dueEngine.ts';
import { CORE_GROUP_LABELS, formatDateVN, formatMoney } from './format.ts';
import {
  INQUIRY_INTEREST_LABELS,
  type EvaluatedInquiry,
} from './inquiryEngine.ts';
import type { MorningBriefingData } from './morningBriefingEngine.ts';
import type { MachineTdsAlertItem } from './tdsEngine.ts';

export type QueueSeverity = 'danger' | 'warning' | 'info';

export interface ApartmentWorkQueueItem {
  kind: 'apartment';
  id: string;
  apartmentId: string;
  apartment: Apartment;
  contact?: Contact;
  title: string;
  reasonLine: string;
  severity: QueueSeverity;
  priorityRank: number;
  sortKey: number;
  /** Nhóm lõi cần nhắc đã gộp theo căn (nếu căn có đến hạn/quá hạn lõi hoặc LH chủ nhà) */
  primaryDueItem?: EnrichedDueItem;
  isNeedOwner: boolean;
  tdsRoAlert?: MachineTdsAlertItem;
  tdsFunctionalAlert?: MachineTdsAlertItem;
}

export interface InquiryWorkQueueItem {
  kind: 'inquiry';
  id: string;
  evaluatedInquiry: EvaluatedInquiry;
  title: string;
  reasonLine: string;
  severity: QueueSeverity;
  priorityRank: number;
  sortKey: number;
}

export type TodayWorkQueueItem = ApartmentWorkQueueItem | InquiryWorkQueueItem;

export interface TodayWorkQueueResult {
  allItems: TodayWorkQueueItem[];
  visibleItems: TodayWorkQueueItem[];
  totalCount: number;
  remainingCount: number;
  apartmentCount: number;
  inquiryCount: number;
}

export interface TodaySummaryTile {
  key: 'due' | 'unpaid' | 'inventory' | 'machine_alert' | 'inquiries' | 'social';
  label: string;
  count: number;
  subLabel: string;
  tone: 'danger' | 'warning' | 'success' | 'action' | 'neutral';
}

function getApartmentDisplayCode(apt?: Apartment): string {
  if (!apt) return 'Căn hộ';
  return apt.normalizedUnitCode || apt.unitCode || apt.detailAddress || apt.project || 'Căn hộ';
}

/**
 * Xây dựng 6 ô tóm tắt lưới cho màn Hôm nay từ CÙNG dữ liệu MorningBriefingData & Social.
 * Không tự tính lại số liệu — đảm bảo khớp 100% với Bản tin sáng / Chăm sóc / Sổ khách hỏi giá.
 */
export function buildTodaySummaryTiles(params: {
  briefing: MorningBriefingData;
  socialPendingGroupsCount: number;
  socialEnabledGroupsCount: number;
}): TodaySummaryTile[] {
  const { briefing, socialPendingGroupsCount, socialEnabledGroupsCount } = params;
  const machineAlertCount = briefing.roCheckCount + briefing.functionalLowCount;

  return [
    {
      key: 'due',
      label: 'Đến hạn',
      count: briefing.dueCoreMachinesCount,
      subLabel:
        briefing.overdueMachinesCount > 0
          ? `${briefing.overdueMachinesCount} quá hạn`
          : briefing.dueCoreMachinesCount > 0
            ? 'Trong 7 ngày'
            : 'Ổn định',
      tone:
        briefing.overdueMachinesCount > 0
          ? 'danger'
          : briefing.dueCoreMachinesCount > 0
            ? 'warning'
            : 'success',
    },
    {
      key: 'unpaid',
      label: 'Chưa thu',
      count: briefing.unpaidCount,
      subLabel:
        briefing.unpaidAmount > 0 ? formatMoney(briefing.unpaidAmount) : 'Thu đủ',
      tone: briefing.unpaidCount > 0 ? 'danger' : 'success',
    },
    {
      key: 'inventory',
      label: 'Kho thiếu',
      count: briefing.lowStockCount,
      subLabel: briefing.auditReminder.show
        ? briefing.lowStockCount > 0
          ? 'Thiếu · Kiểm kho'
          : 'Cần kiểm kho'
        : briefing.lowStockCount > 0
          ? 'Sắp hết hàng'
          : 'Đủ hàng',
      tone:
        briefing.lowStockCount > 0 || briefing.auditReminder.show
          ? 'warning'
          : 'success',
    },
    {
      key: 'machine_alert',
      label: 'Cảnh báo máy',
      count: machineAlertCount,
      subLabel:
        briefing.roCheckCount > 0 && briefing.functionalLowCount > 0
          ? `${briefing.roCheckCount} RO · ${briefing.functionalLowCount} khoáng`
          : briefing.roCheckCount > 0
            ? `${briefing.roCheckCount} màng RO`
            : briefing.functionalLowCount > 0
              ? `${briefing.functionalLowCount} lõi khoáng`
              : 'Ổn định',
      tone:
        briefing.roCheckCount > 0
          ? 'danger'
          : briefing.functionalLowCount > 0
            ? 'warning'
            : 'success',
    },
    {
      key: 'inquiries',
      label: 'Khách hỏi giá',
      count: briefing.needCallbackCount,
      subLabel:
        briefing.needCallbackCount > 0 ? 'Đến hạn nhắc' : 'Không đến hạn',
      tone: briefing.needCallbackCount > 0 ? 'warning' : 'success',
    },
    {
      key: 'social',
      label: 'Đăng bài',
      count: socialPendingGroupsCount,
      subLabel:
        socialPendingGroupsCount > 0
          ? 'Nhóm chờ đăng'
          : socialEnabledGroupsCount > 0
            ? `${socialEnabledGroupsCount} nhóm`
            : 'Chưa có nhóm',
      tone: socialPendingGroupsCount > 0 ? 'action' : 'neutral',
    },
  ];
}

/**
 * Gộp:
 *  - Cần nhắc thay lõi (quá hạn / 7 ngày / 30 ngày; KHÔNG gồm "Lâu không liên lạc")
 *  - Cần liên hệ chủ nhà
 *  - Khách hỏi giá đến hạn (từ nguồn duy nhất dashboard.dueInquiries)
 *  - Cảnh báo TDS (màng RO & lõi khoáng)
 * thành 1 hàng đợi ưu tiên:
 *  - Căn hộ: đúng 1 thẻ / căn
 *  - Khách hỏi giá: đúng 1 thẻ / khách
 *  - Trả về tối đa `limit` (mặc định 10) trong visibleItems + tổng toàn bộ trong allItems.
 */
export function buildTodayWorkQueue(params: {
  dashboard: TodayDashboardData;
  roAlerts: MachineTdsAlertItem[];
  functionalLowAlerts: MachineTdsAlertItem[];
  limit?: number;
}): TodayWorkQueueResult {
  const { dashboard, roAlerts, functionalLowAlerts, limit = 10 } = params;

  // 1. Gom tất cả dueItem theo apartmentId (giữ nguyên toàn bộ mergedCoreItems để các nút Đã nhắc / Hoãn / Không cần chạy đủ)
  const rawDuePool: EnrichedDueItem[] = [
    ...dashboard.overdueItems,
    ...dashboard.needOwnerContactItems,
    ...dashboard.due7Items,
    ...dashboard.due30Items,
  ];
  const needOwnerAptIds = new Set(dashboard.needOwnerContactItems.map((i) => i.apartmentId));
  const groupedDueByApt = groupDueItemsByApartment(rawDuePool);

  interface AptAcc {
    apartmentId: string;
    apartment: Apartment;
    contact?: Contact;
    primaryDueItem?: EnrichedDueItem;
    isNeedOwner: boolean;
    tdsRoAlert?: MachineTdsAlertItem;
    tdsFunctionalAlert?: MachineTdsAlertItem;
  }

  const aptAccMap = new Map<string, AptAcc>();

  for (const item of groupedDueByApt) {
    aptAccMap.set(item.apartmentId, {
      apartmentId: item.apartmentId,
      apartment: item.apartment,
      contact: item.contact,
      primaryDueItem: item,
      isNeedOwner: needOwnerAptIds.has(item.apartmentId),
    });
  }

  for (const ro of roAlerts) {
    const aptId = ro.machine.apartmentId;
    if (!aptId || !ro.apartment) continue;
    const existing = aptAccMap.get(aptId);
    if (existing) {
      if (!existing.tdsRoAlert) existing.tdsRoAlert = ro;
      if (!existing.contact && ro.contact) existing.contact = ro.contact;
    } else {
      aptAccMap.set(aptId, {
        apartmentId: aptId,
        apartment: ro.apartment,
        contact: ro.contact,
        isNeedOwner: false,
        tdsRoAlert: ro,
      });
    }
  }

  for (const fn of functionalLowAlerts) {
    const aptId = fn.machine.apartmentId;
    if (!aptId || !fn.apartment) continue;
    const existing = aptAccMap.get(aptId);
    if (existing) {
      if (!existing.tdsFunctionalAlert) existing.tdsFunctionalAlert = fn;
      if (!existing.contact && fn.contact) existing.contact = fn.contact;
    } else {
      aptAccMap.set(aptId, {
        apartmentId: aptId,
        apartment: fn.apartment,
        contact: fn.contact,
        isNeedOwner: false,
        tdsFunctionalAlert: fn,
      });
    }
  }

  const aptQueueItems: ApartmentWorkQueueItem[] = [];
  for (const acc of aptAccMap.values()) {
    const code = getApartmentDisplayCode(acc.apartment);
    const name = acc.contact?.name?.trim() || 'Chưa rõ tên';
    const title = `${code} · ${name}`;

    const reasons: string[] = [];
    const due = acc.primaryDueItem;
    if (acc.isNeedOwner) {
      reasons.push('LH Chủ nhà');
    }
    if (due) {
      const coreText = due.mergedReasonLabel || CORE_GROUP_LABELS[due.coreGroup];
      const overdueText = formatOverdueLabel(due);
      const secondPrefix = due.stage === 'can_nhac_2' ? 'Nhắc lần 2 · ' : '';
      reasons.push(`${secondPrefix}${coreText} (${overdueText})`);
    }
    if (acc.tdsRoAlert) {
      const ppm = acc.tdsRoAlert.health.latestRo?.tdsAfterRo;
      reasons.push(
        ppm !== undefined ? `Cảnh báo TDS RO (${ppm} ppm)` : 'Cảnh báo TDS màng RO'
      );
    }
    if (acc.tdsFunctionalAlert) {
      const ppm = acc.tdsFunctionalAlert.health.latestFunctional?.tdsAfterFunctional;
      reasons.push(
        ppm !== undefined ? `Lõi khoáng thấp (${ppm} ppm)` : 'Lõi khoáng có thể hết'
      );
    }

    const isOverdue = due?.bucket === 'qua_han';
    const isDue7 = due?.bucket === 'trong_7_ngay';
    const hasTdsAlert = Boolean(acc.tdsRoAlert || acc.tdsFunctionalAlert);

    // Thứ tự ưu tiên Mục 0b (Chặng 7C-2):
    // 1. Khách hỏi giá đến hạn
    // 2. Cảnh báo TDS (RO ưu tiên trước lõi khoáng)
    // 3. Liên hệ chủ nhà
    // 4. Quá hạn lõi (lâu nhất trước — daysUntilDue nhỏ nhất lên đầu)
    // 5. Đến hạn trong 7 ngày
    // 6. Đến hạn trong 30 ngày
    let priorityRank = 6;
    if (hasTdsAlert) priorityRank = 2;
    else if (acc.isNeedOwner) priorityRank = 3;
    else if (isOverdue) priorityRank = 4;
    else if (isDue7) priorityRank = 5;
    else priorityRank = 6;

    const severity: QueueSeverity =
      isOverdue || Boolean(acc.tdsRoAlert)
        ? 'danger'
        : isDue7 || acc.isNeedOwner || Boolean(acc.tdsFunctionalAlert)
          ? 'warning'
          : 'info';

    // Trong cùng hạng: quá hạn lâu nhất trước (daysUntilDue âm nhất trước); riêng TDS thì RO trước lõi khoáng
    const sortKey = hasTdsAlert
      ? (acc.tdsRoAlert ? -100_000 : -50_000) + (due ? (due.daysUntilDue ?? -due.overdueDays) : 0)
      : due
        ? (due.daysUntilDue ?? -due.overdueDays)
        : 0;

    aptQueueItems.push({
      kind: 'apartment',
      id: `apt:${acc.apartmentId}`,
      apartmentId: acc.apartmentId,
      apartment: acc.apartment,
      contact: acc.contact,
      title,
      reasonLine: reasons.join(' · ') || 'Cần kiểm tra',
      severity,
      priorityRank,
      sortKey,
      primaryDueItem: due,
      isNeedOwner: acc.isNeedOwner,
      tdsRoAlert: acc.tdsRoAlert,
      tdsFunctionalAlert: acc.tdsFunctionalAlert,
    });
  }

  // 2. Khách hỏi giá đến hạn (1 thẻ / khách, đọc từ nguồn duy nhất dashboard.dueInquiries)
  const inquiryQueueItems: InquiryWorkQueueItem[] = dashboard.dueInquiries.map((ev) => {
    const inq = ev.inquiry;
    const step = ev.nextRemindStep ?? 1;
    const interest = inq.interestLabel?.trim() || INQUIRY_INTEREST_LABELS[inq.interestType];
    const title = `${inq.customerName} · ${interest}`;
    const pricePart = inq.quotedPrice ? ` · ${formatMoney(inq.quotedPrice)}` : '';
    const overdueDays = ev.overdueDays > 0 ? ev.overdueDays : 0;
    const duePart =
      overdueDays > 0
        ? `quá hạn ${overdueDays} ngày`
        : `liên hệ ${formatDateVN(inq.lastContactDate)}`;
    const reasonLine = `Hỏi giá · Nhắc ${step}/2${pricePart} · ${duePart}`;

    return {
      kind: 'inquiry',
      id: `inq:${inq.id}`,
      evaluatedInquiry: ev,
      title,
      reasonLine,
      severity: overdueDays >= 3 ? 'danger' : 'warning',
      priorityRank: 1,
      sortKey: -ev.overdueDays,
    };
  });

  const allItems: TodayWorkQueueItem[] = [...aptQueueItems, ...inquiryQueueItems].sort(
    (a, b) => {
      if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
      if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
      return a.title.localeCompare(b.title, 'vi');
    }
  );

  const safeLimit = Math.max(1, limit);
  const visibleItems = allItems.slice(0, safeLimit);

  return {
    allItems,
    visibleItems,
    totalCount: allItems.length,
    remainingCount: Math.max(0, allItems.length - visibleItems.length),
    apartmentCount: aptQueueItems.length,
    inquiryCount: inquiryQueueItems.length,
  };
}
