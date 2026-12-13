import type {
  Apartment,
  AppSettings,
  Contact,
  CustomerTag,
  Job,
  Machine,
  Referrer,
} from '../types/models.ts';
import { diffDaysISO, evaluateMachineCoreDue } from './dueEngine.ts';
import {
  getJobRemainingDebt,
  getLatestPaymentDate,
  isZeroAmountJob,
} from './paymentEngine.ts';
import { evaluateMachineTdsHealth } from './tdsEngine.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { normalizePhoneVN } from './zalo.ts';

export const PUBLIC_CUSTOMER_TAGS: CustomerTag[] = [
  'khach_quen',
  'khach_moi',
  'chu_nhieu_can',
  'hay_gioi_thieu',
  'may_can_thay_mang',
  'loi_khoang_het',
];

export const PRIVATE_CUSTOMER_TAGS: CustomerTag[] = [
  'khach_so_gia',
  'cham_thanh_toan',
  'khach_thue_hay_doi',
  'tiem_nang_mua_may',
];

const PRIVATE_TAG_SET = new Set<CustomerTag>(PRIVATE_CUSTOMER_TAGS);

export function isPrivateCustomerTag(tag: CustomerTag): boolean {
  return PRIVATE_TAG_SET.has(tag);
}

/** Lọc nhãn hiển thị theo cài đặt riêng tư (mặc định ẩn nhãn riêng tư dưới tên căn) */
export function filterVisibleApartmentTags(
  tags: CustomerTag[],
  showPrivate: boolean
): CustomerTag[] {
  if (showPrivate) return tags;
  return tags.filter((t) => !PRIVATE_TAG_SET.has(t));
}

/**
 * Loại bỏ tuyệt đối mọi nhãn riêng tư (cả nhãn tiếng Việt lẫn mã key) khỏi văn bản ngữ cảnh
 * trước khi đưa vào prompt AI soạn tin gửi khách, phiếu dịch vụ hoặc đối soát!
 */
export function stripPrivateCustomerTagsFromText(text: string): string {
  if (!text) return '';
  let out = text;
  for (const tag of PRIVATE_CUSTOMER_TAGS) {
    const label = CUSTOMER_TAG_LABELS[tag];
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedKey = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escapedLabel, 'gi'), '');
    out = out.replace(new RegExp(`\\b${escapedKey}\\b`, 'gi'), '');
  }
  return out.replace(/\s{2,}/g, ' ').replace(/,\s*,/g, ',').trim();
}

export const ALL_CUSTOMER_TAGS: CustomerTag[] = [
  'khach_quen',
  'khach_moi',
  'khach_so_gia',
  'chu_nhieu_can',
  'khach_thue_hay_doi',
  'hay_gioi_thieu',
  'cham_thanh_toan',
  'tiem_nang_mua_may',
  'may_can_thay_mang',
  'loi_khoang_het',
];

export const CUSTOMER_TAG_LABELS: Record<CustomerTag, string> = {
  khach_quen: 'Khách quen',
  khach_moi: 'Khách mới',
  khach_so_gia: 'Khách so giá',
  chu_nhieu_can: 'Chủ nhiều căn',
  khach_thue_hay_doi: 'Khách thuê hay đổi',
  hay_gioi_thieu: 'Hay giới thiệu',
  cham_thanh_toan: 'Chậm thanh toán',
  tiem_nang_mua_may: 'Tiềm năng mua máy',
  may_can_thay_mang: 'Máy cần thay màng',
  loi_khoang_het: 'Lõi chức năng hết khoáng',
};

export const CUSTOMER_TAG_COLORS: Record<CustomerTag, string> = {
  khach_quen: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  khach_moi: 'bg-sky-100 text-sky-800 border-sky-200',
  khach_so_gia: 'bg-amber-100 text-amber-900 border-amber-200',
  chu_nhieu_can: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  khach_thue_hay_doi: 'bg-purple-100 text-purple-800 border-purple-200',
  hay_gioi_thieu: 'bg-teal-100 text-teal-800 border-teal-200',
  cham_thanh_toan: 'bg-rose-100 text-rose-800 border-rose-200',
  tiem_nang_mua_may: 'bg-orange-100 text-orange-900 border-orange-200',
  may_can_thay_mang: 'bg-cyan-100 text-cyan-900 border-cyan-200',
  loi_khoang_het: 'bg-amber-100 text-amber-900 border-amber-300',
};

export interface ApartmentTagEvaluation {
  autoTags: CustomerTag[];
  aiTags: CustomerTag[];
  manualTags: CustomerTag[];
  removedAutoTags: CustomerTag[];
  effectiveTags: CustomerTag[];
}

const PRICE_COMPARE_KEYWORDS = [
  'so gia',
  'che dat',
  'mac qua',
  'dat qua',
  'cho khac re',
  'ben kia re',
  'tra gia',
  'mac ca',
  'bot gia',
];

const BUY_MACHINE_KEYWORDS = [
  'hoi mua may',
  'muon doi may',
  'doi may moi',
  'tu van may',
  'mua may moi',
  'lap may moi',
  'may cu qua',
];

/**
 * Tính nhãn phân loại tự động cho 1 căn hộ dựa trên lịch sử (100% offline, không cần AI),
 * sau đó gộp với `aiTags` (từ AI lô) và `manualTags` / `removedAutoTags` (NHÃN SỬA TAY KHÔNG BAO GIỜ BỊ GHI ĐÈ!).
 */
export function evaluateApartmentTags(params: {
  apartment: Apartment;
  allApartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  referrers: Referrer[];
  settings: AppSettings;
  todayISO: string;
}): ApartmentTagEvaluation {
  const { apartment, allApartments, machines, contacts, jobs, referrers, settings, todayISO } =
    params;

  const activeApts = allApartments.filter((a) => !a.deleted);
  const contactById = new Map(contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const aptMachines = machines.filter((m) => !m.deleted && m.apartmentId === apartment.id);
  const aptJobs = jobs.filter((j) => !j.deleted && j.apartmentId === apartment.id && j.status !== 'huy');
  const doneJobs = aptJobs.filter((j) => j.status === 'da_xong');

  const autoSet = new Set<CustomerTag>();

  // 1. Khách quen (>= 2 việc Đã xong) vs Khách mới (<= 1 việc Đã xong)
  if (doneJobs.length >= 2) {
    autoSet.add('khach_quen');
  } else if (doneJobs.length <= 1) {
    const latestDate = aptJobs
      .map((j) => j.executionDate || j.scheduledDate || j.contactDate || '')
      .filter(Boolean)
      .sort()
      .pop();
    if (doneJobs.length === 1 || (latestDate && diffDaysISO(latestDate, todayISO) <= 60)) {
      autoSet.add('khach_moi');
    }
  }

  // 2. Chủ nhiều căn (cùng ownerContactId hoặc cùng SĐT chủ nhà ở >= 2 căn)
  const ownerCt = apartment.ownerContactId ? contactById.get(apartment.ownerContactId) : undefined;
  const ownerPhone = normalizePhoneVN(ownerCt?.phone);
  if (apartment.ownerContactId || ownerPhone.length >= 9) {
    const ownedCount = activeApts.filter((a) => {
      if (apartment.ownerContactId && a.ownerContactId === apartment.ownerContactId) return true;
      if (ownerPhone.length >= 9 && a.ownerContactId) {
        const otherCt = contactById.get(a.ownerContactId);
        return normalizePhoneVN(otherCt?.phone) === ownerPhone;
      }
      return false;
    }).length;
    if (ownedCount >= 2) {
      autoSet.add('chu_nhieu_can');
    }
  }

  // 3. Khách thuê hay đổi (>= 2 lượt người thuê khác nhau trong lịch sử cư trú)
  const tenantIds = new Set(
    (apartment.occupancyHistory ?? [])
      .filter((h) => h.role === 'khach_thue')
      .map((h) => h.contactId)
  );
  if (apartment.currentTenantContactId) tenantIds.add(apartment.currentTenantContactId);
  if (tenantIds.size >= 2) {
    autoSet.add('khach_thue_hay_doi');
  }

  // 4. Hay giới thiệu (chủ/khách căn này trùng SĐT hoặc tên với người giới thiệu đã mang >= 1 khách)
  const activeReferrers = referrers.filter((r) => !r.deleted);
  const aptContactIds = [apartment.ownerContactId, apartment.currentTenantContactId].filter(
    Boolean
  ) as string[];
  const aptPhones = new Set(
    aptContactIds
      .map((cid) => normalizePhoneVN(contactById.get(cid)?.phone))
      .filter((p) => p.length >= 9)
  );
  const aptNames = new Set(
    aptContactIds
      .map((cid) => stripVietnameseAccents(contactById.get(cid)?.name || '').trim())
      .filter((n) => n.length >= 2)
  );

  const matchedRef = activeReferrers.find((r) => {
    const rp = normalizePhoneVN(r.phone);
    if (rp.length >= 9 && aptPhones.has(rp)) return true;
    const rn = stripVietnameseAccents(r.name || '').trim();
    return rn.length >= 2 && aptNames.has(rn);
  });
  if (matchedRef) {
    const referredJobsCount = jobs.filter(
      (j) => !j.deleted && j.status !== 'huy' && j.referrerId === matchedRef.id
    ).length;
    if (referredJobsCount >= 1) {
      autoSet.add('hay_gioi_thieu');
    }
  }

  // 5. Chậm thanh toán (dùng duy nhất paymentEngine; việc 0đ & việc Nhập bù 6C.2 KHÔNG BAO GIỜ bị gắn Chậm thanh toán)
  const hasSlowPayment = aptJobs.some((j) => {
    if (isZeroAmountJob(j) || j.isBackfill) return false;
    const rem = getJobRemainingDebt(j);
    const baseDate = j.executionDate || j.scheduledDate || j.contactDate || '';
    if (rem > 0 && baseDate && diffDaysISO(baseDate, todayISO) >= 3) return true;
    const latestPaidDate = getLatestPaymentDate(j);
    if (latestPaidDate && baseDate && diffDaysISO(baseDate, latestPaidDate) > 7) return true;
    return false;
  });
  if (hasSlowPayment) {
    autoSet.add('cham_thanh_toan');
  }

  // 6. Máy cần thay màng (TDS RO cảnh báo HOẶC lõi RO quá hạn) & Lõi chức năng hết khoáng (TDS chức năng < 10 ppm)
  let needsMembrane = false;
  let needsMineralCore = false;
  let oldMachine = false;
  for (const m of aptMachines) {
    const mJobs = aptJobs.filter((j) => j.machineId === m.id);
    const tds = evaluateMachineTdsHealth({ machineId: m.id, jobs: mJobs, settings });
    if (tds.needsRoCheck) needsMembrane = true;
    if (tds.functionalTooLow) needsMineralCore = true;
    const roEval = evaluateMachineCoreDue({
      machine: m,
      coreGroup: 'loi_ro',
      machineJobs: mJobs,
      settings,
      today: todayISO,
    });
    if (roEval.bucket === 'qua_han') needsMembrane = true;
    if (m.purchaseDate?.isoDate && diffDaysISO(m.purchaseDate.isoDate, todayISO) >= 5 * 365) {
      oldMachine = true;
    }
  }
  if (needsMembrane) {
    autoSet.add('may_can_thay_mang');
  }
  if (needsMineralCore) {
    autoSet.add('loi_khoang_het');
  }

  // 7. Quy tắc nhẹ từ ghi chú (khách so giá / tiềm năng mua máy — bổ trợ cùng AI lô)
  const textBlob = stripVietnameseAccents(
    [
      apartment.notes || '',
      ...aptContactIds.map((cid) => contactById.get(cid)?.notes || ''),
      ...aptJobs.map((j) => j.notes || ''),
    ].join(' ')
  );
  if (PRICE_COMPARE_KEYWORDS.some((kw) => textBlob.includes(kw))) {
    autoSet.add('khach_so_gia');
  }
  const hasConsultJob = aptJobs.some((j) => j.serviceTypes.includes('tu_van') && j.status !== 'da_xong');
  if (hasConsultJob || oldMachine || BUY_MACHINE_KEYWORDS.some((kw) => textBlob.includes(kw))) {
    autoSet.add('tiem_nang_mua_may');
  }

  const autoTags = Array.from(autoSet);
  const aiTags = (apartment.aiTags ?? []).filter((t) => ALL_CUSTOMER_TAGS.includes(t));
  const manualTags = (apartment.manualTags ?? []).filter((t) => ALL_CUSTOMER_TAGS.includes(t));
  const removedAutoTags = (apartment.removedAutoTags ?? []).filter((t) =>
    ALL_CUSTOMER_TAGS.includes(t)
  );
  const removedSet = new Set(removedAutoTags);

  // Gộp cuối cùng: (auto + ai) bỏ qua các nhãn đã bị sửa tay gỡ, rồi hợp với manualTags (ưu tiên tuyệt đối!)
  const finalSet = new Set<CustomerTag>();
  for (const t of autoTags) {
    if (!removedSet.has(t)) finalSet.add(t);
  }
  for (const t of aiTags) {
    if (!removedSet.has(t)) finalSet.add(t);
  }
  for (const t of manualTags) {
    finalSet.add(t);
  }

  // Giữ thứ tự chuẩn theo ALL_CUSTOMER_TAGS
  const effectiveTags = ALL_CUSTOMER_TAGS.filter((t) => finalSet.has(t));

  return {
    autoTags,
    aiTags,
    manualTags,
    removedAutoTags,
    effectiveTags,
  };
}

/**
 * Helper cập nhật nhãn sửa tay của chủ app (toggles 1 tag mà không bao giờ bị quy tắc/AI ghi đè):
 * - Nếu đang bật -> gỡ khỏi `manualTags` và thêm vào `removedAutoTags` (nếu nằm trong auto/ai)
 * - Nếu đang tắt -> thêm vào `manualTags` và gỡ khỏi `removedAutoTags`
 */
export function toggleManualApartmentTag(params: {
  apartment: Apartment;
  tag: CustomerTag;
  currentlyActive: boolean;
}): { manualTags: CustomerTag[]; removedAutoTags: CustomerTag[] } {
  const manualSet = new Set<CustomerTag>(params.apartment.manualTags ?? []);
  const removedSet = new Set<CustomerTag>(params.apartment.removedAutoTags ?? []);

  if (params.currentlyActive) {
    manualSet.delete(params.tag);
    removedSet.add(params.tag);
  } else {
    manualSet.add(params.tag);
    removedSet.delete(params.tag);
  }

  return {
    manualTags: Array.from(manualSet),
    removedAutoTags: Array.from(removedSet),
  };
}
