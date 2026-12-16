import type {
  Apartment,
  AppSettings,
  Contact,
  CustomerSource,
  Inquiry,
  InquiryInterestType,
  InquiryRejectReason,
  InquirySourceKind,
  InquiryStatus,
  Job,
  MachineProduct,
  Referrer,
  ServicePackage,
  ServiceType,
} from '../types/models.ts';
import { formatMoney } from './format.ts';
import { cleanMessageText } from './textClean.ts';
import { normalizeUnitCode } from './unitCode.ts';
import { newUUID } from './uuid.ts';
import { normalizePhoneVN } from './zalo.ts';

export const DEFAULT_INQUIRY_FOLLOW_UP_1_DAYS = 7;
export const DEFAULT_INQUIRY_FOLLOW_UP_2_DAYS = 7;
export const DEFAULT_INQUIRY_AUTO_CLOSE_DAYS = 7;
export const LEGACY_INQUIRY_ACTIVE_WINDOW_DAYS = 30;

export const INQUIRY_INTEREST_LABELS: Record<InquiryInterestType, string> = {
  may_moi: 'Máy mới',
  thay_loi: 'Thay lõi',
  sua_chua: 'Sửa chữa',
  goi_dich_vu: 'Gói dịch vụ',
  khac: 'Khác',
};

export const INQUIRY_STATUS_LABELS: Record<InquiryStatus, string> = {
  moi_hoi: 'Mới hỏi',
  da_nhac_1: 'Đã nhắc 1',
  da_nhac_2: 'Đã nhắc 2',
  khong_tiem_nang: 'Không tiềm năng',
  da_chot: 'Đã chốt',
  tu_choi: 'Từ chối',
};

export const INQUIRY_REJECT_REASON_LABELS: Record<InquiryRejectReason, string> = {
  gia_cao: 'Giá cao',
  mua_cho_khac: 'Mua chỗ khác',
  chua_can: 'Chưa cần',
  khac: 'Khác',
};

export const INQUIRY_SOURCE_LABELS: Record<InquirySourceKind, string> = {
  nhom_dang_bai: 'Nhóm đăng bài',
  nguoi_gioi_thieu: 'Người giới thiệu',
  khach_cu_gioi_thieu: 'Khách cũ giới thiệu',
  khac: 'Khác',
};

export const ACTIVE_INQUIRY_STATUSES: InquiryStatus[] = ['moi_hoi', 'da_nhac_1', 'da_nhac_2'];

export interface InquiryCadenceConfig {
  followUp1Days: number;
  followUp2Days: number;
  autoCloseDays: number;
}

export function resolveInquiryCadence(
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >
): InquiryCadenceConfig {
  const clamp = (val: unknown, fallback: number) => {
    const n = Math.round(Number(val));
    return Number.isFinite(n) && n >= 1 && n <= 90 ? n : fallback;
  };
  return {
    followUp1Days: clamp(settings?.inquiryFollowUp1Days, DEFAULT_INQUIRY_FOLLOW_UP_1_DAYS),
    followUp2Days: clamp(settings?.inquiryFollowUp2Days, DEFAULT_INQUIRY_FOLLOW_UP_2_DAYS),
    autoCloseDays: clamp(settings?.inquiryAutoCloseDays, DEFAULT_INQUIRY_AUTO_CLOSE_DAYS),
  };
}

/** Số ngày chênh lệch (toISO - fromISO) theo UTC thuần, tránh import vòng với dueEngine */
function diffDaysISO(fromISO: string, toISO: string): number {
  const m1 = (fromISO || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = (toISO || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return 0;
  const d1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const d2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((d2 - d1) / 86_400_000);
}

/** Cộng số ngày vào chuỗi YYYY-MM-DD (UTC thuần, không lệch múi giờ) */
export function addDaysToISODate(isoDate: string, days: number): string {
  const clean = (isoDate || '').slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return clean;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export interface EvaluatedInquiry {
  inquiry: Inquiry;
  /** Trạng thái hiệu lực sau khi xét mốc tự chuyển Không tiềm năng (sau nhắc 2 + autoCloseDays) */
  effectiveStatus: InquiryStatus;
  /** Cần tự cập nhật sang `khong_tiem_nang` trong DB */
  shouldAutoClose: boolean;
  /** Đang trong danh sách theo dõi (moi_hoi / da_nhac_1 / da_nhac_2 chưa tự đóng) */
  isActive: boolean;
  /** Đã đến hạn nhắc hôm nay (chỉ cho moi_hoi khi tới nhắc 1, và da_nhac_1 khi tới nhắc 2) */
  isDueToday: boolean;
  /** Số lần nhắc tiếp theo nếu nhắn hôm nay (1 hoặc 2; null nếu không phải trạng thái cần nhắc) */
  nextRemindStep: 1 | 2 | null;
  /** Ngày nhắc kế tiếp hoặc ngày tự đóng (YYYY-MM-DD) */
  computedNextDate?: string;
  /** Số ngày quá hạn so với ngày nhắc (0 = đúng hôm nay, >0 = trễ N ngày, <0 = còn N ngày nữa) */
  overdueDays: number;
}

/**
 * Đánh giá trạng thái hiệu lực & lịch nhắc 7/7/7 cho 1 khách hỏi giá.
 * - Mới hỏi -> sau followUp1Days (7 ngày) kể từ ngày liên hệ cuối -> đến hạn Nhắc 1.
 * - Đã nhắc 1 -> sau followUp2Days (7 ngày) kể từ ngày nhắc 1 -> đến hạn Nhắc 2.
 * - Đã nhắc 2 -> sau autoCloseDays (7 ngày) kể từ ngày nhắc 2 không phản hồi -> tự chuyển Không tiềm năng.
 */
export function evaluateInquiryEffectiveState(
  inquiry: Inquiry,
  todayISO: string,
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >
): EvaluatedInquiry {
  const cadence = resolveInquiryCadence(settings);

  if (
    inquiry.status === 'da_chot' ||
    inquiry.status === 'tu_choi' ||
    inquiry.status === 'khong_tiem_nang'
  ) {
    return {
      inquiry,
      effectiveStatus: inquiry.status,
      shouldAutoClose: false,
      isActive: false,
      isDueToday: false,
      nextRemindStep: null,
      computedNextDate: undefined,
      overdueDays: 0,
    };
  }

  if (inquiry.status === 'moi_hoi') {
    const base = (inquiry.lastContactDate || inquiry.createdAt || todayISO).slice(0, 10);
    const nextDate = addDaysToISODate(base, cadence.followUp1Days);
    const diff = diffDaysISO(nextDate, todayISO);
    return {
      inquiry,
      effectiveStatus: 'moi_hoi',
      shouldAutoClose: false,
      isActive: true,
      isDueToday: diff >= 0,
      nextRemindStep: 1,
      computedNextDate: nextDate,
      overdueDays: diff,
    };
  }

  if (inquiry.status === 'da_nhac_1') {
    const base = (
      inquiry.lastRemindedDate ||
      inquiry.lastContactDate ||
      inquiry.createdAt ||
      todayISO
    ).slice(0, 10);
    const nextDate = addDaysToISODate(base, cadence.followUp2Days);
    const diff = diffDaysISO(nextDate, todayISO);
    return {
      inquiry,
      effectiveStatus: 'da_nhac_1',
      shouldAutoClose: false,
      isActive: true,
      isDueToday: diff >= 0,
      nextRemindStep: 2,
      computedNextDate: nextDate,
      overdueDays: diff,
    };
  }

  // status === 'da_nhac_2'
  const base = (
    inquiry.lastRemindedDate ||
    inquiry.lastContactDate ||
    inquiry.createdAt ||
    todayISO
  ).slice(0, 10);
  const autoCloseDate = addDaysToISODate(base, cadence.autoCloseDays);
  const diff = diffDaysISO(autoCloseDate, todayISO);
  if (diff >= 0) {
    return {
      inquiry,
      effectiveStatus: 'khong_tiem_nang',
      shouldAutoClose: true,
      isActive: false,
      isDueToday: false,
      nextRemindStep: null,
      computedNextDate: undefined,
      overdueDays: 0,
    };
  }

  return {
    inquiry,
    effectiveStatus: 'da_nhac_2',
    shouldAutoClose: false,
    isActive: true,
    isDueToday: false,
    nextRemindStep: null,
    computedNextDate: autoCloseDate,
    overdueDays: diff,
  };
}

export interface InquirySummary {
  allEvaluated: EvaluatedInquiry[];
  /** Toàn bộ khách đang theo dõi (moi_hoi / da_nhac_1 / da_nhac_2 chưa tự đóng) */
  allActive: EvaluatedInquiry[];
  /** NGUỒN DUY NHẤT cho "Khách hỏi giá đến hạn hôm nay" (dùng chung Bản tin sáng / Nhắc chăm sóc / Hôm nay) */
  dueToday: EvaluatedInquiry[];
  /** Khách đang theo dõi nhưng chưa tới ngày nhắc */
  waitingNextFollowUp: EvaluatedInquiry[];
  /** Khách ở trạng thái Không tiềm năng (gồm cả bản ghi vừa tới hạn tự đóng) */
  notPotential: EvaluatedInquiry[];
  /** Khách cần tự cập nhật sang khong_tiem_nang trong DB */
  pendingAutoClose: EvaluatedInquiry[];
  converted: EvaluatedInquiry[];
  rejected: EvaluatedInquiry[];
  dueTodayCount: number;
  activeCount: number;
}

/**
 * NGUỒN TÍNH DUY NHẤT cho Sổ khách hỏi giá toàn app (Chặng 6E-1 Mục 4):
 * Bản tin buổi sáng, nhóm "Hỏi giá chưa chốt" của Nhắc chăm sóc 6C và mục "Đang đợi phản hồi" ở Hôm nay
 * đều đọc trực tiếp từ hàm này để bảo đảm 0% sai lệch.
 */
export function computeInquirySummary(params: {
  inquiries: Inquiry[];
  todayISO: string;
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >;
}): InquirySummary {
  const activeRows = (params.inquiries ?? []).filter((i) => !i.deleted);
  const allEvaluated = activeRows.map((inq) =>
    evaluateInquiryEffectiveState(inq, params.todayISO, params.settings)
  );

  // Sắp xếp: đến hạn hôm nay lên đầu (quá hạn lâu nhất trước), rồi theo ngày liên hệ mới nhất
  const sortDueFirst = (a: EvaluatedInquiry, b: EvaluatedInquiry) => {
    if (a.isDueToday !== b.isDueToday) return a.isDueToday ? -1 : 1;
    if (a.isDueToday && b.isDueToday && a.overdueDays !== b.overdueDays) {
      return b.overdueDays - a.overdueDays;
    }
    return (b.inquiry.lastContactDate || b.inquiry.updatedAt || '').localeCompare(
      a.inquiry.lastContactDate || a.inquiry.updatedAt || ''
    );
  };

  allEvaluated.sort(sortDueFirst);

  const dueToday = allEvaluated.filter((e) => e.isDueToday);
  const allActive = allEvaluated.filter((e) => e.isActive);
  const waitingNextFollowUp = allActive.filter((e) => !e.isDueToday);
  const notPotential = allEvaluated.filter((e) => e.effectiveStatus === 'khong_tiem_nang');
  const pendingAutoClose = allEvaluated.filter((e) => e.shouldAutoClose);
  const converted = allEvaluated.filter((e) => e.effectiveStatus === 'da_chot');
  const rejected = allEvaluated.filter((e) => e.effectiveStatus === 'tu_choi');

  return {
    allEvaluated,
    allActive,
    dueToday,
    waitingNextFollowUp,
    notPotential,
    pendingAutoClose,
    converted,
    rejected,
    dueTodayCount: dueToday.length,
    activeCount: allActive.length,
  };
}

export function mapInquirySourceToCustomerSource(
  sourceKind: InquirySourceKind,
  fallback?: CustomerSource
): CustomerSource {
  if (fallback) return fallback;
  if (sourceKind === 'nguoi_gioi_thieu' || sourceKind === 'khach_cu_gioi_thieu') {
    return 'nguoi_gioi_thieu';
  }
  if (sourceKind === 'nhom_dang_bai') return 'zalo_tu_nhan';
  return 'khac';
}

export function mapInquiryInterestToServiceTypes(interestType: InquiryInterestType): ServiceType[] {
  if (interestType === 'may_moi') return ['lap_dat'];
  if (interestType === 'sua_chua') return ['sua_chua'];
  if (interestType === 'thay_loi' || interestType === 'goi_dich_vu') return ['thay_loi'];
  return ['tu_van'];
}

export function buildNewInquiry(params: {
  id?: string;
  customerName: string;
  zaloName?: string;
  phone?: string;
  interestType: InquiryInterestType;
  machineProductId?: string;
  packageId?: string;
  interestLabel?: string;
  quotedPrice?: number;
  quotedNote?: string;
  sourceKind: InquirySourceKind;
  customerSource?: CustomerSource;
  sourceGroupId?: string;
  sourceGroupName?: string;
  referrerId?: string;
  referrerName?: string;
  areaOrBuilding?: string;
  unitCodeHint?: string;
  notes?: string;
  lastContactDate: string;
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >;
  deviceId?: string;
  nowISO?: string;
}): Inquiry {
  const cadence = resolveInquiryCadence(params.settings);
  const nowISO = params.nowISO ?? new Date().toISOString();
  const lastContactDate = (params.lastContactDate || nowISO.slice(0, 10)).slice(0, 10);
  const phoneNorm = normalizePhoneVN(params.phone);
  const cleanName = params.customerName.trim() || params.zaloName?.trim() || 'Khách hỏi giá';

  return {
    id: params.id ?? newUUID(),
    customerName: cleanName,
    zaloName: params.zaloName?.trim() || undefined,
    phone: phoneNorm || undefined,
    phoneNormalized: phoneNorm.length >= 9 ? phoneNorm : undefined,
    interestType: params.interestType,
    machineProductId: params.machineProductId || undefined,
    packageId: params.packageId || undefined,
    interestLabel: params.interestLabel?.trim() || undefined,
    quotedPrice:
      typeof params.quotedPrice === 'number' && Number.isFinite(params.quotedPrice) && params.quotedPrice > 0
        ? Math.round(params.quotedPrice)
        : undefined,
    quotedNote: params.quotedNote?.trim() || undefined,
    sourceKind: params.sourceKind,
    customerSource: mapInquirySourceToCustomerSource(params.sourceKind, params.customerSource),
    sourceGroupId: params.sourceGroupId || undefined,
    sourceGroupName: params.sourceGroupName?.trim() || undefined,
    referrerId: params.referrerId || undefined,
    referrerName: params.referrerName?.trim() || undefined,
    areaOrBuilding: params.areaOrBuilding?.trim() || undefined,
    unitCodeHint: params.unitCodeHint?.trim() || undefined,
    notes: params.notes?.trim() || undefined,
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate,
    nextFollowUpDate: addDaysToISODate(lastContactDate, cadence.followUp1Days),
    repliedCount: 0,
    deleted: false,
    deviceId: params.deviceId,
    createdAt: nowISO,
    updatedAt: nowISO,
  };
}

/**
 * Kiểm tra xem khách hỏi giá có được phép nhắn nhắc hay không (Chặng 7B.4 – B5).
 * Khách đang ở `khong_tiem_nang` KHÔNG được nhắn trước khi bấm "Đưa lại vào danh sách".
 */
export function canSendInquiryReminder(
  inquiry: Pick<Inquiry, 'status'>
): { allowed: boolean; reason?: string } {
  if (inquiry.status === 'khong_tiem_nang') {
    return {
      allowed: false,
      reason:
        'Khách đang ở trạng thái Không tiềm năng — hãy bấm "Đưa lại vào danh sách" trước khi nhắn.',
    };
  }
  if (inquiry.status === 'da_chot' || inquiry.status === 'tu_choi') {
    return {
      allowed: false,
      reason: 'Khách hỏi giá đã đóng (Đã chốt hoặc Từ chối).',
    };
  }
  return { allowed: true };
}

/** Ghi nhận đã nhắn nhắc 1 lần: Mới hỏi -> Đã nhắc 1 (+7 ngày); Đã nhắc 1 -> Đã nhắc 2 (+7 ngày tự đóng) */
export function applyInquiryReminded(
  inquiry: Inquiry,
  todayISO: string,
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >,
  nowISO = new Date().toISOString()
): Inquiry {
  const cadence = resolveInquiryCadence(settings);
  // Chặng 7B.4 (B5): không thay đổi trạng thái khách đã đóng hoặc Không tiềm năng
  if (!canSendInquiryReminder(inquiry).allowed) {
    return inquiry;
  }

  // Chặng 7B.4 (B5): bấm Nhắn lại trong CÙNG 1 NGÀY thì KHÔNG tăng bậc nhắc (giữ nguyên Đã nhắc 1/2)
  const lastRemindedDay = (inquiry.lastRemindedDate || '').slice(0, 10);
  const todayDay = (todayISO || '').slice(0, 10);
  if (lastRemindedDay && todayDay && lastRemindedDay === todayDay) {
    return inquiry;
  }

  if (inquiry.status === 'moi_hoi' || inquiry.remindCount <= 0) {
    return {
      ...inquiry,
      status: 'da_nhac_1',
      remindCount: 1,
      lastRemindedDate: todayISO,
      nextFollowUpDate: addDaysToISODate(todayISO, cadence.followUp2Days),
      updatedAt: nowISO,
    };
  }

  return {
    ...inquiry,
    status: 'da_nhac_2',
    remindCount: 2,
    lastRemindedDate: todayISO,
    nextFollowUpDate: addDaysToISODate(todayISO, cadence.autoCloseDays),
    updatedAt: nowISO,
  };
}

/** Nút 1 chạm "Khách đã trả lời": đặt lại lịch nhắc từ hôm nay, số lần nhắc về 0 */
export function applyInquiryCustomerReplied(
  inquiry: Inquiry,
  todayISO: string,
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >,
  nowISO = new Date().toISOString()
): Inquiry {
  const cadence = resolveInquiryCadence(settings);
  return {
    ...inquiry,
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: todayISO,
    lastRemindedDate: undefined,
    nextFollowUpDate: addDaysToISODate(todayISO, cadence.followUp1Days),
    repliedCount: (inquiry.repliedCount ?? 0) + 1,
    closedAt: undefined,
    updatedAt: nowISO,
  };
}

/** Nút "Đưa lại vào danh sách" từ Không tiềm năng hoặc Từ chối (KHÔNG xóa dữ liệu lịch sử) */
export function applyInquiryReopen(
  inquiry: Inquiry,
  todayISO: string,
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >,
  nowISO = new Date().toISOString()
): Inquiry {
  const cadence = resolveInquiryCadence(settings);
  return {
    ...inquiry,
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: todayISO,
    lastRemindedDate: undefined,
    nextFollowUpDate: addDaysToISODate(todayISO, cadence.followUp1Days),
    rejectReason: undefined,
    rejectNote: undefined,
    closedAt: undefined,
    updatedAt: nowISO,
  };
}

/** Tự chuyển sang Không tiềm năng (KHÔNG xóa bản ghi) */
export function applyInquiryAutoClose(
  inquiry: Inquiry,
  todayISO: string,
  nowISO = new Date().toISOString()
): Inquiry {
  return {
    ...inquiry,
    status: 'khong_tiem_nang',
    nextFollowUpDate: undefined,
    closedAt: todayISO,
    updatedAt: nowISO,
  };
}

/** Đánh dấu Từ chối kèm lý do */
export function applyInquiryRejected(
  inquiry: Inquiry,
  reason: InquiryRejectReason,
  rejectNote: string | undefined,
  todayISO: string,
  nowISO = new Date().toISOString()
): Inquiry {
  return {
    ...inquiry,
    status: 'tu_choi',
    rejectReason: reason,
    rejectNote: rejectNote?.trim() || undefined,
    nextFollowUpDate: undefined,
    closedAt: todayISO,
    updatedAt: nowISO,
  };
}

/** Đánh dấu Đã chốt sau khi tạo/cập nhật căn & việc */
export function applyInquiryConverted(
  inquiry: Inquiry,
  converted: {
    apartmentId?: string;
    contactId?: string;
    jobId?: string;
  },
  todayISO: string,
  nowISO = new Date().toISOString()
): Inquiry {
  return {
    ...inquiry,
    status: 'da_chot',
    convertedApartmentId: converted.apartmentId ?? inquiry.convertedApartmentId,
    convertedContactId: converted.contactId ?? inquiry.convertedContactId,
    convertedJobId: converted.jobId ?? inquiry.convertedJobId,
    nextFollowUpDate: undefined,
    closedAt: todayISO,
    updatedAt: nowISO,
  };
}

export type InquiryPhoneDuplicateCheck =
  | { kind: 'none' }
  | { kind: 'existing_inquiry'; inquiry: Inquiry; message: string }
  | { kind: 'existing_customer'; contact: Contact; apartment?: Apartment; message: string };

/**
 * Chống trùng SĐT khi nhập nhanh khách hỏi giá (Chặng 6E-1 Mục 2):
 * 1) Nếu SĐT đã có trong Sổ khách hỏi giá -> trả về bản ghi cũ để mở lại.
 * 2) Nếu SĐT đã là khách thật trong sổ Căn hộ -> báo rõ "SĐT này là khách căn X".
 */
export function checkInquiryPhoneDuplicate(params: {
  phone?: string;
  inquiries: Inquiry[];
  contacts: Contact[];
  apartments: Apartment[];
  excludeInquiryId?: string;
}): InquiryPhoneDuplicateCheck {
  const norm = normalizePhoneVN(params.phone);
  if (norm.length < 9) return { kind: 'none' };

  const matchingInquiries = (params.inquiries ?? []).filter(
    (i) =>
      !i.deleted &&
      i.id !== params.excludeInquiryId &&
      normalizePhoneVN(i.phoneNormalized || i.phone) === norm
  );
  if (matchingInquiries.length > 0) {
    // Ưu tiên bản ghi đang theo dõi hơn bản đã đóng
    const preferred =
      matchingInquiries.find((i) => ACTIVE_INQUIRY_STATUSES.includes(i.status)) ??
      matchingInquiries[0];
    return {
      kind: 'existing_inquiry',
      inquiry: preferred,
      message: `SĐT ${norm} đã có trong Sổ khách hỏi giá (${preferred.customerName} — ${INQUIRY_STATUS_LABELS[preferred.status]}).`,
    };
  }

  const activeContacts = (params.contacts ?? []).filter((c) => !c.deleted);
  const matchedContact = activeContacts.find((c) => normalizePhoneVN(c.phone) === norm);
  if (matchedContact) {
    const activeApts = (params.apartments ?? []).filter((a) => !a.deleted);
    const matchedApt = activeApts.find(
      (a) =>
        a.ownerContactId === matchedContact.id ||
        a.currentTenantContactId === matchedContact.id ||
        (a.occupancyHistory ?? []).some((h) => h.contactId === matchedContact.id)
    );
    const aptLabel =
      matchedApt?.normalizedUnitCode ||
      matchedApt?.unitCode ||
      matchedApt?.detailAddress ||
      matchedApt?.project ||
      matchedContact.name;
    return {
      kind: 'existing_customer',
      contact: matchedContact,
      apartment: matchedApt,
      message: `SĐT này là khách căn ${aptLabel}${matchedContact.name ? ` (${matchedContact.name})` : ''}.`,
    };
  }

  return { kind: 'none' };
}

/**
 * Lấy giá đúng theo danh mục hiện hành trên app (máy bán / gói dịch vụ),
 * nếu không chọn từ danh mục thì dùng giá đã báo của bản ghi.
 */
export function resolveInquiryAppPrice(params: {
  inquiry: Inquiry;
  machineProducts?: MachineProduct[];
  packages?: ServicePackage[];
}): { itemLabel: string; appPrice?: number } {
  const { inquiry, machineProducts = [], packages = [] } = params;
  if (inquiry.machineProductId) {
    const prod = machineProducts.find((p) => !p.deleted && p.id === inquiry.machineProductId);
    if (prod) {
      return {
        itemLabel: `${prod.brand} ${prod.model}`.trim(),
        appPrice: prod.sellingPrice > 0 ? prod.sellingPrice : inquiry.quotedPrice,
      };
    }
  }
  if (inquiry.packageId) {
    const pkg = packages.find((p) => !p.deleted && p.id === inquiry.packageId);
    if (pkg) {
      return {
        itemLabel: pkg.name,
        appPrice: pkg.price > 0 ? pkg.price : inquiry.quotedPrice,
      };
    }
  }
  return {
    itemLabel: inquiry.interestLabel?.trim() || INQUIRY_INTEREST_LABELS[inquiry.interestType],
    appPrice: inquiry.quotedPrice,
  };
}

/**
 * Soạn tin nhắn nhắc khách hỏi giá 100% OFFLINE (Chặng 6E-1 Mục 3 — KHÔNG tự gửi):
 * - Lần 1: hỏi thăm + nhắc tên máy/gói + giá đúng giá app.
 * - Lần 2: ngắn gọn, nhẹ nhàng, không ép mua.
 */
export function composeInquiryReminderMessage(params: {
  inquiry: Inquiry;
  machineProducts?: MachineProduct[];
  packages?: ServicePackage[];
  step?: 1 | 2;
  businessName?: string;
}): string {
  const { inquiry } = params;
  const step: 1 | 2 = params.step ?? (inquiry.remindCount >= 1 ? 2 : 1);
  const { itemLabel, appPrice } = resolveInquiryAppPrice({
    inquiry,
    machineProducts: params.machineProducts,
    packages: params.packages,
  });
  const ten = inquiry.customerName.trim() || 'anh/chị';
  const greeting = /^anh|^chị|^chi|^chú|^cô|^bác|^em\b/i.test(ten) ? `Chào ${ten}` : `Chào anh/chị ${ten}`;
  const pricePart = appPrice && appPrice > 0 ? ` (giá ${formatMoney(appPrice)})` : '';
  const sign = params.businessName?.trim() ? ` — ${params.businessName.trim()}` : '';

  if (step === 1) {
    const subject =
      inquiry.interestType === 'may_moi'
        ? `mẫu máy ${itemLabel}${pricePart}`
        : `${itemLabel}${pricePart}`;
    return cleanMessageText(
      `${greeting}, hôm trước anh/chị có hỏi tham khảo ${subject}. Không biết mình đã sắp xếp được thời gian hay cần em tư vấn thêm thông tin gì không ạ? Khi nào tiện cứ nhắn em nhé${sign}!`
    );
  }

  return cleanMessageText(
    `${greeting}, em nhắn hỏi thăm nhẹ lại về ${itemLabel} hôm trước ạ. Nếu hiện tại nhà mình chưa gấp thì cũng không sao nhé, khi nào cần hỗ trợ hay kiểm tra máy lọc nước anh/chị cứ nhắn em bất cứ lúc nào ạ${sign}!`
  );
}

export interface ConvertInquiryPrefillResult {
  existingApartment?: Apartment;
  existingContact?: Contact;
  /** Ứng viên căn hộ trùng mã + cùng dự án (hoặc 1 bên thiếu dự án) để hỏi người dùng xác nhận [Dùng căn này] / [Tạo căn mới] (Chặng 7B.3 – B2) */
  unitConflictCandidate?: {
    apartment: Apartment;
    existingContact?: Contact;
  };
  duplicateUnitWarning?: string;
  prefill: {
    convertInquiryId: string;
    apartmentId?: string;
    contactId?: string;
    candidateDuplicateApartmentId?: string;
    status: 'hen';
    serviceTypes: ServiceType[];
    soldMachineProductId?: string;
    packageId?: string;
    collectedAmount?: number;
    notes?: string;
    newProject?: string;
    newUnitCode?: string;
    newCustomerName?: string;
    newZaloName?: string;
    newPhone?: string;
    newSource?: CustomerSource;
    newSourceGroupId?: string;
    newSourceGroupName?: string;
    newReferrerId?: string;
  };
}

/** Chuẩn hóa tên dự án để so khớp trùng căn; trống hoặc "Nhà riêng" coi như chưa rõ dự án */
export function normalizeProjectForMatch(raw?: string): string {
  const cleaned = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === 'nha rieng') return '';
  return cleaned;
}

/**
 * Tìm căn hộ trùng mã căn + tương thích dự án (Chặng 7B.3 – B2):
 * - Cả 2 bên đều có dự án và KHÁC nhau -> KHÔNG khớp (trả về undefined để tạo căn mới).
 * - Trùng mã căn và CÙNG dự án (hoặc 1 bên thiếu dự án) -> trả về căn ứng viên để hỏi xác nhận.
 */
export function findMatchingApartmentByUnitAndProject(params: {
  unitCode?: string;
  project?: string;
  apartments: Apartment[];
}): Apartment | undefined {
  const normUnit = params.unitCode?.trim() ? normalizeUnitCode(params.unitCode.trim()) : '';
  if (!normUnit) return undefined;
  const inProj = normalizeProjectForMatch(params.project);
  const activeApts = (params.apartments ?? []).filter((a) => !a.deleted);

  return activeApts.find((a) => {
    const unitMatch =
      (a.normalizedUnitCode && normalizeUnitCode(a.normalizedUnitCode) === normUnit) ||
      (a.unitCode && normalizeUnitCode(a.unitCode) === normUnit);
    if (!unitMatch) return false;
    const aptProj = normalizeProjectForMatch(a.project);
    if (inProj && aptProj && inProj !== aptProj) return false;
    return true;
  });
}

/**
 * Chuẩn bị dữ liệu điền sẵn khi bấm [Chốt] trên 1 khách hỏi giá:
 * - Kiểm tra trùng mã căn chuẩn hóa và trùng SĐT khách thật để tránh tạo căn/khách trùng.
 * - Giữ nguyên nguồn khách, nhóm đăng bài 6D, người giới thiệu, máy/gói và giá đã báo.
 */
export function buildConvertInquiryToJobPrefill(params: {
  inquiry: Inquiry;
  apartments: Apartment[];
  contacts: Contact[];
  machineProducts?: MachineProduct[];
  packages?: ServicePackage[];
}): ConvertInquiryPrefillResult {
  const { inquiry, apartments, contacts } = params;
  const activeApts = (apartments ?? []).filter((a) => !a.deleted);
  const activeContacts = (contacts ?? []).filter((c) => !c.deleted);
  const { appPrice } = resolveInquiryAppPrice({
    inquiry,
    machineProducts: params.machineProducts,
    packages: params.packages,
  });

  // 1. Kiểm tra trùng theo SĐT trước
  const phoneNorm = normalizePhoneVN(inquiry.phoneNormalized || inquiry.phone);
  let existingContact =
    inquiry.sourceContactId
      ? activeContacts.find((c) => c.id === inquiry.sourceContactId)
      : undefined;
  if (!existingContact && phoneNorm.length >= 9) {
    existingContact = activeContacts.find((c) => normalizePhoneVN(c.phone) === phoneNorm);
  }

  // 2. Kiểm tra trùng mã căn + dự án (Chặng 7B.3 – B2):
  //    - Khác dự án (cả 2 đều có dự án và khác nhau) -> KHÔNG khớp, tạo căn mới bình thường.
  //    - Trùng mã căn + cùng dự án (hoặc 1 bên thiếu dự án) -> trả về ứng viên để hỏi xác nhận, KHÔNG tự gắn & KHÔNG bỏ tên/SĐT người hỏi giá!
  let existingApartment =
    inquiry.sourceApartmentId
      ? activeApts.find((a) => a.id === inquiry.sourceApartmentId)
      : undefined;
  if (!existingApartment && existingContact) {
    existingApartment = activeApts.find(
      (a) =>
        a.ownerContactId === existingContact!.id ||
        a.currentTenantContactId === existingContact!.id
    );
  }

  let unitConflictCandidate: ConvertInquiryPrefillResult['unitConflictCandidate'];
  let duplicateUnitWarning: string | undefined;

  if (!existingApartment && inquiry.unitCodeHint?.trim()) {
    const matchedByUnit = findMatchingApartmentByUnitAndProject({
      unitCode: inquiry.unitCodeHint,
      project: inquiry.areaOrBuilding,
      apartments: activeApts,
    });
    if (matchedByUnit) {
      const existingCtId =
        matchedByUnit.ownerContactId || matchedByUnit.currentTenantContactId;
      const candidateCt = existingCtId
        ? activeContacts.find((c) => c.id === existingCtId)
        : undefined;
      unitConflictCandidate = {
        apartment: matchedByUnit,
        existingContact: candidateCt,
      };
      const unitLabel = matchedByUnit.normalizedUnitCode || matchedByUnit.unitCode;
      const projLabel = matchedByUnit.project ? ` (${matchedByUnit.project})` : '';
      const ctLabel = candidateCt?.name ? `, chủ/khách: ${candidateCt.name}` : '';
      duplicateUnitWarning = `Căn ${unitLabel}${projLabel} đã có${ctLabel} — hãy chọn [Dùng căn này] hoặc [Tạo căn mới].`;
    }
  }

  const finalSource = mapInquirySourceToCustomerSource(inquiry.sourceKind, inquiry.customerSource);
  const noteParts = [
    inquiry.interestLabel ? `Hỏi về: ${inquiry.interestLabel}` : '',
    inquiry.notes || '',
  ].filter(Boolean);

  return {
    existingApartment,
    existingContact,
    unitConflictCandidate,
    duplicateUnitWarning,
    prefill: {
      convertInquiryId: inquiry.id,
      apartmentId: existingApartment?.id,
      contactId: existingContact?.id,
      candidateDuplicateApartmentId: unitConflictCandidate?.apartment.id,
      status: 'hen',
      serviceTypes: mapInquiryInterestToServiceTypes(inquiry.interestType),
      soldMachineProductId: inquiry.machineProductId,
      packageId: inquiry.packageId,
      collectedAmount: appPrice ?? inquiry.quotedPrice,
      notes: noteParts.join(' • ') || undefined,
      newProject: !existingApartment ? inquiry.areaOrBuilding || undefined : undefined,
      newUnitCode: !existingApartment ? inquiry.unitCodeHint || undefined : undefined,
      newCustomerName: !existingContact ? inquiry.customerName : undefined,
      newZaloName: !existingContact ? inquiry.zaloName : undefined,
      newPhone: !existingContact ? phoneNorm || undefined : undefined,
      newSource: finalSource,
      newSourceGroupId: inquiry.sourceGroupId,
      newSourceGroupName: inquiry.sourceGroupName,
      newReferrerId: inquiry.referrerId,
    },
  };
}

export const LEGACY_INQUIRY_JOB_STATUSES = new Set<Job['status']>([
  'moi_lien_he',
  'da_bao_gia',
  'doi_phan_hoi',
  'khong_phan_hoi',
]);

/** ID ổn định theo sourceJobId để 2 máy cùng nâng cấp sinh cùng 1 ID, đồng bộ không trùng */
export function getLegacyMigratedInquiryId(sourceJobId: string): string {
  return `inq_legacy_${sourceJobId}`;
}

export interface LegacyInquiryMigrationResult {
  created: Inquiry[];
  skippedAlreadyMigrated: number;
  countsBySourceStatus: {
    moi_lien_he: number;
    da_bao_gia: number;
    doi_phan_hoi: number;
    khong_phan_hoi: number;
  };
  countsByTargetStatus: Record<InquiryStatus, number>;
}

/**
 * Chuyển dữ liệu việc hỏi giá cũ (moi_lien_he / da_bao_gia / doi_phan_hoi / khong_phan_hoi)
 * sang bảng `inquiries` (Chặng 6E-1 Mục 6):
 * - KHÔNG xóa hay sửa bất kỳ bản ghi nào trong `jobs`.
 * - Giữ liên kết `sourceJobId`, `sourceApartmentId`, `sourceContactId`.
 * - `khong_phan_hoi` HOẶC liên hệ cuối > 30 ngày (hoặc thiếu ngày) -> vào thẳng `khong_tiem_nang`
 *   để không đổ hàng chục khách cũ vào danh sách nhắc cùng ngày.
 * - Chỉ bản ghi có liên hệ cuối <= 30 ngày mới vào `moi_hoi` (lịch nhắc bình thường).
 */
export function buildLegacyJobInquiryMigration(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  referrers?: Referrer[];
  existingInquiries?: Inquiry[];
  todayISO: string;
  settings?: Pick<
    AppSettings,
    'inquiryFollowUp1Days' | 'inquiryFollowUp2Days' | 'inquiryAutoCloseDays'
  >;
  deviceId?: string;
  nowISO?: string;
}): LegacyInquiryMigrationResult {
  const cadence = resolveInquiryCadence(params.settings);
  const nowISO = params.nowISO ?? new Date().toISOString();
  const aptMap = new Map((params.apartments ?? []).map((a) => [a.id, a]));
  const contactMap = new Map((params.contacts ?? []).map((c) => [c.id, c]));
  const refMap = new Map((params.referrers ?? []).map((r) => [r.id, r]));

  const existingBySourceJob = new Set(
    (params.existingInquiries ?? [])
      .filter((i) => i.sourceJobId)
      .map((i) => i.sourceJobId!)
  );
  const existingById = new Set((params.existingInquiries ?? []).map((i) => i.id));

  const countsBySourceStatus = {
    moi_lien_he: 0,
    da_bao_gia: 0,
    doi_phan_hoi: 0,
    khong_phan_hoi: 0,
  };
  const countsByTargetStatus: Record<InquiryStatus, number> = {
    moi_hoi: 0,
    da_nhac_1: 0,
    da_nhac_2: 0,
    khong_tiem_nang: 0,
    da_chot: 0,
    tu_choi: 0,
  };

  const created: Inquiry[] = [];
  let skippedAlreadyMigrated = 0;

  for (const job of params.jobs ?? []) {
    if (job.deleted) continue;
    if (!LEGACY_INQUIRY_JOB_STATUSES.has(job.status)) continue;

    const stableId = getLegacyMigratedInquiryId(job.id);
    if (existingBySourceJob.has(job.id) || existingById.has(stableId)) {
      skippedAlreadyMigrated++;
      continue;
    }

    const apt = aptMap.get(job.apartmentId);
    const contact = contactMap.get(job.contactId);
    const ref = job.referrerId ? refMap.get(job.referrerId) : undefined;
    const phoneNorm = normalizePhoneVN(contact?.phone);

    // Xác định loại quan tâm từ serviceTypes & quotedNote
    let interestType: InquiryInterestType = 'khac';
    const noteLower = `${job.quotedNote || ''} ${job.notes || ''}`.toLowerCase();
    if (job.soldMachineProductId || job.serviceTypes.includes('tu_van') || job.serviceTypes.includes('lap_dat')) {
      interestType = 'may_moi';
    } else if (job.serviceTypes.includes('sua_chua')) {
      interestType = 'sua_chua';
    } else if (job.packageId) {
      interestType = 'goi_dich_vu';
    } else if (job.serviceTypes.includes('thay_loi')) {
      interestType = 'thay_loi';
    } else if (noteLower.includes('máy lọc') || noteLower.includes('may loc')) {
      interestType = 'may_moi';
    }

    const interestLabel =
      (job.items ?? []).map((it) => it.name).filter(Boolean).join(', ') ||
      job.quotedNote ||
      INQUIRY_INTEREST_LABELS[interestType];

    // Xác định nguồn
    let sourceKind: InquirySourceKind = 'khac';
    if (contact?.sourceGroupId) {
      sourceKind = 'nhom_dang_bai';
    } else if (job.referrerId || contact?.source === 'nguoi_gioi_thieu') {
      sourceKind = 'nguoi_gioi_thieu';
    }

    const rawDate = (job.contactDate || job.scheduledDate || job.executionDate || '').slice(0, 10);
    const ageDays = rawDate ? diffDaysISO(rawDate, params.todayISO) : 9999;

    const toNotPotential =
      job.status === 'khong_phan_hoi' || !rawDate || ageDays > LEGACY_INQUIRY_ACTIVE_WINDOW_DAYS;
    const targetStatus: InquiryStatus = toNotPotential ? 'khong_tiem_nang' : 'moi_hoi';
    const lastContactDate = rawDate || (job.createdAt || params.todayISO).slice(0, 10);

    const record: Inquiry = {
      id: stableId,
      customerName: contact?.name?.trim() || contact?.zaloName?.trim() || apt?.normalizedUnitCode || 'Khách hỏi giá',
      zaloName: contact?.zaloName?.trim() || undefined,
      phone: phoneNorm || undefined,
      phoneNormalized: phoneNorm.length >= 9 ? phoneNorm : undefined,
      interestType,
      machineProductId: job.soldMachineProductId,
      packageId: job.packageId,
      interestLabel: interestLabel?.trim() || undefined,
      quotedPrice:
        typeof job.quotedPrice === 'number' && job.quotedPrice > 0
          ? Math.round(job.quotedPrice)
          : job.collectedAmount > 0
            ? Math.round(job.collectedAmount)
            : undefined,
      quotedNote: job.quotedNote?.trim() || undefined,
      sourceKind,
      customerSource: contact?.source,
      sourceGroupId: contact?.sourceGroupId,
      sourceGroupName: contact?.sourceGroupName,
      referrerId: job.referrerId,
      referrerName: ref?.name || job.suggestedReferrerName,
      areaOrBuilding: apt?.project || undefined,
      unitCodeHint: apt?.normalizedUnitCode || apt?.unitCode || undefined,
      notes: job.notes?.trim() || undefined,
      status: targetStatus,
      remindCount: 0,
      lastContactDate,
      nextFollowUpDate:
        targetStatus === 'moi_hoi'
          ? addDaysToISODate(lastContactDate, cadence.followUp1Days)
          : undefined,
      closedAt: targetStatus === 'khong_tiem_nang' ? lastContactDate : undefined,
      sourceJobId: job.id,
      sourceApartmentId: job.apartmentId,
      sourceContactId: job.contactId,
      deleted: false,
      deviceId: params.deviceId,
      createdAt: job.createdAt || nowISO,
      updatedAt: job.updatedAt || nowISO,
    };

    created.push(record);
    if (job.status === 'moi_lien_he') countsBySourceStatus.moi_lien_he++;
    else if (job.status === 'da_bao_gia') countsBySourceStatus.da_bao_gia++;
    else if (job.status === 'doi_phan_hoi') countsBySourceStatus.doi_phan_hoi++;
    else if (job.status === 'khong_phan_hoi') countsBySourceStatus.khong_phan_hoi++;
    countsByTargetStatus[targetStatus]++;
  }

  return {
    created,
    skippedAlreadyMigrated,
    countsBySourceStatus,
    countsByTargetStatus,
  };
}
