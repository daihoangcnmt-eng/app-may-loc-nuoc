import type {
  Apartment,
  AppSettings,
  Contact,
  CustomerTag,
  Job,
  LegacyCustomerTag,
  Machine,
  Referrer,
} from '../types/models.ts';
import { diffDaysISO } from './dueEngine.ts';
import { getJobRemainingDebt, isZeroAmountJob } from './paymentEngine.ts';
import { evaluateMachineTdsHealth } from './tdsEngine.ts';
import { normalizePhoneVN } from './zalo.ts';

/**
 * Thứ tự ưu tiên hiển thị chuẩn trên toàn bộ app (cao -> thấp, Chặng 7A.2):
 * 1. Chậm thanh toán (riêng tư, tự động)
 * 2. Cảnh báo TDS (công khai, tự động)
 * 3. Tiềm năng mua máy (riêng tư, thủ công)
 * 4. Chủ nhiều căn (công khai, tự động)
 * 5. Khách mới (công khai, tự động)
 * 6. Khách so giá (riêng tư, thủ công)
 */
export const ALL_CUSTOMER_TAGS: CustomerTag[] = [
  'cham_thanh_toan',
  'canh_bao_tds',
  'tiem_nang_mua_may',
  'chu_nhieu_can',
  'khach_moi',
  'khach_so_gia',
];

/** 4 nhãn tự động 100%: tự tính từ dữ liệu, tự mất khi hết điều kiện, không bấm đè tay */
export const AUTO_CUSTOMER_TAGS: CustomerTag[] = [
  'cham_thanh_toan',
  'canh_bao_tds',
  'chu_nhieu_can',
  'khach_moi',
];

/** 2 nhãn thủ công riêng tư: chủ app chủ động bật/tắt */
export const MANUAL_CUSTOMER_TAGS: CustomerTag[] = [
  'tiem_nang_mua_may',
  'khach_so_gia',
];

export const PUBLIC_CUSTOMER_TAGS: CustomerTag[] = [
  'canh_bao_tds',
  'chu_nhieu_can',
  'khach_moi',
];

export const PRIVATE_CUSTOMER_TAGS: CustomerTag[] = [
  'cham_thanh_toan',
  'tiem_nang_mua_may',
  'khach_so_gia',
];

const AUTO_TAG_SET = new Set<string>(AUTO_CUSTOMER_TAGS);
const MANUAL_TAG_SET = new Set<string>(MANUAL_CUSTOMER_TAGS);
const PRIVATE_TAG_SET = new Set<CustomerTag>(PRIVATE_CUSTOMER_TAGS);

export const CUSTOMER_TAG_LABELS: Record<CustomerTag, string> = {
  cham_thanh_toan: 'Chậm thanh toán',
  canh_bao_tds: 'Cảnh báo TDS',
  tiem_nang_mua_may: 'Tiềm năng mua máy',
  chu_nhieu_can: 'Chủ nhiều căn',
  khach_moi: 'Khách mới',
  khach_so_gia: 'Khách so giá',
};

export const CUSTOMER_TAG_COLORS: Record<CustomerTag, string> = {
  cham_thanh_toan: 'bg-rose-100 text-rose-800 border-rose-200',
  canh_bao_tds: 'bg-cyan-100 text-cyan-900 border-cyan-200',
  tiem_nang_mua_may: 'bg-orange-100 text-orange-900 border-orange-200',
  chu_nhieu_can: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  khach_moi: 'bg-sky-100 text-sky-800 border-sky-200',
  khach_so_gia: 'bg-amber-100 text-amber-900 border-amber-200',
};

/** Danh sách nhãn riêng tư cũ vẫn phải quét sạch khỏi prompt AI / tin gửi khách */
const LEGACY_PRIVATE_LABELS_AND_KEYS: Array<{ key: string; label: string }> = [
  { key: 'khach_thue_hay_doi', label: 'Khách thuê hay đổi' },
];

export function isAutoCustomerTag(tag: string): boolean {
  return AUTO_TAG_SET.has(tag);
}

export function isManualCustomerTag(tag: unknown): tag is 'tiem_nang_mua_may' | 'khach_so_gia' {
  return typeof tag === 'string' && MANUAL_TAG_SET.has(tag);
}

export function isPrivateCustomerTag(tag: CustomerTag): boolean {
  return PRIVATE_TAG_SET.has(tag);
}

/** Lọc nhãn hiển thị theo cài đặt riêng tư (mặc định ẩn nhãn riêng tư dưới tên căn) */
export function filterVisibleApartmentTags(
  tags: CustomerTag[],
  showPrivate: boolean
): CustomerTag[] {
  const valid = tags.filter((t): t is CustomerTag => ALL_CUSTOMER_TAGS.includes(t));
  if (showPrivate) return valid;
  return valid.filter((t) => !PRIVATE_TAG_SET.has(t));
}

/**
 * Chọn tối đa 2 nhãn hiển thị trên thẻ Căn hộ theo đúng thứ tự ưu tiên chuẩn (KHÔNG thêm chip "+N").
 */
export function selectCardDisplayTags(
  tags: CustomerTag[],
  showPrivate: boolean,
  maxTags = 2
): CustomerTag[] {
  const visibleSet = new Set(filterVisibleApartmentTags(tags, showPrivate));
  const ordered = ALL_CUSTOMER_TAGS.filter((t) => visibleSet.has(t));
  return ordered.slice(0, Math.max(0, maxTags));
}

/**
 * Loại bỏ tuyệt đối mọi nhãn riêng tư (cả nhãn mới lẫn nhãn riêng tư cũ trước 7A.2, cả tiếng Việt lẫn mã key)
 * khỏi văn bản ngữ cảnh trước khi đưa vào prompt AI soạn tin gửi khách, phiếu dịch vụ hoặc đối soát!
 */
export function stripPrivateCustomerTagsFromText(text: string): string {
  if (!text) return '';
  let out = text;
  const pairs: Array<{ key: string; label: string }> = [
    ...PRIVATE_CUSTOMER_TAGS.map((tag) => ({ key: tag, label: CUSTOMER_TAG_LABELS[tag] })),
    ...LEGACY_PRIVATE_LABELS_AND_KEYS,
  ];
  for (const { key, label } of pairs) {
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escapedLabel, 'gi'), '');
    out = out.replace(new RegExp(`\\b${escapedKey}\\b`, 'gi'), '');
  }
  return out.replace(/\s{2,}/g, ' ').replace(/,\s*,/g, ',').trim();
}

export interface ApartmentTagEvaluation {
  autoTags: CustomerTag[];
  aiTags: CustomerTag[];
  manualTags: CustomerTag[];
  removedAutoTags: CustomerTag[];
  effectiveTags: CustomerTag[];
}

function resolveJobEffectiveDate(job: Pick<Job, 'executionDate' | 'scheduledDate' | 'contactDate' | 'createdAt'>): string {
  return (
    job.executionDate ||
    job.scheduledDate ||
    job.contactDate ||
    (job.createdAt || '').slice(0, 10)
  ).slice(0, 10);
}

/**
 * Gỡ nhãn thủ công `tiem_nang_mua_may` khi căn vừa hoàn thành việc Lắp đặt máy mới (`da_xong`),
 * giữ nguyên các phần tử dữ liệu thô khác trong mảng `manualTags`.
 */
export function clearPotentialBuyTagOnCompletedInstall(
  manualTags?: LegacyCustomerTag[]
): LegacyCustomerTag[] | undefined {
  if (!Array.isArray(manualTags)) return manualTags;
  if (!manualTags.includes('tiem_nang_mua_may')) return manualTags;
  return manualTags.filter((t) => t !== 'tiem_nang_mua_may');
}

/**
 * Tính nhãn khách/căn hộ (Chặng 7A.2 — 100% offline):
 * - 4 nhãn tự động (`cham_thanh_toan`, `canh_bao_tds`, `chu_nhieu_can`, `khach_moi`): tự tính từ dữ liệu,
 *   tự mất khi hết điều kiện, không bị khóa bởi `removedAutoTags` và không bị bấm đè bởi `manualTags`.
 * - 2 nhãn thủ công (`tiem_nang_mua_may`, `khach_so_gia`): chỉ đọc từ `manualTags` (ngừng hiển thị `aiTags` cũ,
 *   bỏ quét từ khóa cứng); riêng `tiem_nang_mua_may` tự gỡ khi căn có việc Lắp đặt máy mới Đã xong.
 */
export function evaluateApartmentTags(params: {
  apartment: Apartment;
  allApartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  referrers?: Referrer[];
  settings: AppSettings;
  todayISO: string;
}): ApartmentTagEvaluation {
  const { apartment, allApartments, machines, contacts, jobs, settings, todayISO } = params;

  const activeApts = allApartments.filter((a) => !a.deleted);
  const contactById = new Map(contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const aptMachines = machines.filter((m) => !m.deleted && m.apartmentId === apartment.id);
  const aptJobs = jobs.filter(
    (j) => !j.deleted && j.apartmentId === apartment.id && j.status !== 'huy'
  );

  const autoSet = new Set<CustomerTag>();

  // 1. Khách mới: có đúng 1 việc không Hủy VÀ ngày nghiệp vụ của việc đó cách hôm nay <= 30 ngày
  //    (không lấy createdAt để tránh gắn nhầm dòng Excel cũ thiếu ngày thành Khách mới lúc mới nhập file)
  if (aptJobs.length === 1) {
    const firstJob = aptJobs[0];
    const firstDate = (
      firstJob.executionDate ||
      firstJob.scheduledDate ||
      firstJob.contactDate ||
      ''
    ).slice(0, 10);
    if (firstDate && diffDaysISO(firstDate, todayISO) <= 30) {
      autoSet.add('khach_moi');
    }
  }

  // 2. Chủ nhiều căn (cùng ownerContactId hoặc cùng SĐT chủ nhà ở >= 2 căn đang hoạt động)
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

  // 3. Chậm thanh toán: chỉ khi hiện ĐANG còn nợ >= 3 ngày (việc 0đ & nhập bù không tính; trả xong tự mất)
  const hasCurrentOverdueDebt = aptJobs.some((j) => {
    if (isZeroAmountJob(j) || j.isBackfill) return false;
    const rem = getJobRemainingDebt(j);
    if (rem <= 0) return false;
    const baseDate = j.executionDate || j.scheduledDate || j.contactDate || '';
    return Boolean(baseDate && diffDaysISO(baseDate, todayISO) >= 3);
  });
  if (hasCurrentOverdueDebt) {
    autoSet.add('cham_thanh_toan');
  }

  // 4. Cảnh báo TDS: gộp cảnh báo màng RO + lõi chức năng hết khoáng, dùng lại 100% evaluateMachineTdsHealth
  //    và tự mất nếu đã có việc Đã xong thay đúng nhóm lõi SAU ngày đo lỗi.
  let hasActiveTdsWarning = false;
  for (const m of aptMachines) {
    const mJobs = aptJobs.filter((j) => j.machineId === m.id);
    const tds = evaluateMachineTdsHealth({ machineId: m.id, jobs: mJobs, settings });

    let roAlertActive = tds.needsRoCheck;
    if (roAlertActive && tds.latestRo?.date) {
      const roReadDate = tds.latestRo.date;
      const roReadJobId = tds.latestRo.jobId;
      const replacedRoAfter = mJobs.some(
        (j) =>
          j.status === 'da_xong' &&
          j.id !== roReadJobId &&
          (j.coreGroupsReplaced ?? []).includes('loi_ro') &&
          resolveJobEffectiveDate(j) > roReadDate
      );
      if (replacedRoAfter) roAlertActive = false;
    }

    let funcAlertActive = tds.functionalTooLow;
    if (funcAlertActive && tds.latestFunctional?.date) {
      const funcReadDate = tds.latestFunctional.date;
      const funcReadJobId = tds.latestFunctional.jobId;
      const replacedFuncAfter = mJobs.some(
        (j) =>
          j.status === 'da_xong' &&
          j.id !== funcReadJobId &&
          (j.coreGroupsReplaced ?? []).includes('cum_chuc_nang') &&
          resolveJobEffectiveDate(j) > funcReadDate
      );
      if (replacedFuncAfter) funcAlertActive = false;
    }

    if (roAlertActive || funcAlertActive) {
      hasActiveTdsWarning = true;
      break;
    }
  }
  if (hasActiveTdsWarning) {
    autoSet.add('canh_bao_tds');
  }

  // 5. Nhãn thủ công (chỉ nhận 2 nhãn: tiem_nang_mua_may, khach_so_gia; bỏ qua mã cũ & ngừng hiển thị aiTags)
  const rawManual = Array.isArray(apartment.manualTags)
    ? apartment.manualTags.filter(isManualCustomerTag)
    : [];
  const aptStamp = apartment.updatedAt || '';
  const hasCompletedInstallAfterTag = aptJobs.some((j) => {
    if (j.status !== 'da_xong') return false;
    if (!j.serviceTypes.includes('lap_dat') && !j.soldMachineProductId) return false;
    if (!aptStamp) return true;
    const jobStamp = j.updatedAt || resolveJobEffectiveDate(j);
    return Boolean(jobStamp && jobStamp > aptStamp);
  });

  const manualTags: CustomerTag[] = rawManual.filter(
    (t) => !(t === 'tiem_nang_mua_may' && hasCompletedInstallAfterTag)
  );
  const autoTags = ALL_CUSTOMER_TAGS.filter((t) => autoSet.has(t));

  const finalSet = new Set<CustomerTag>([...autoTags, ...manualTags]);
  const effectiveTags = ALL_CUSTOMER_TAGS.filter((t) => finalSet.has(t));

  return {
    autoTags,
    aiTags: [],
    manualTags,
    removedAutoTags: [],
    effectiveTags,
  };
}

/**
 * Bật / tắt nhãn thủ công của chủ app (CHỈ áp dụng cho 2 nhãn trong `MANUAL_CUSTOMER_TAGS`).
 * - Nhãn tự động không được bấm đè và không ghi vào `removedAutoTags`.
 * - Bảo toàn nguyên vẹn dữ liệu thô khác trong `apartment.manualTags` / `apartment.removedAutoTags` (không xóa dữ liệu cũ).
 */
export function toggleManualApartmentTag(params: {
  apartment: Apartment;
  tag: CustomerTag;
  currentlyActive: boolean;
}): { manualTags: LegacyCustomerTag[]; removedAutoTags: LegacyCustomerTag[] } {
  const existingManual = Array.isArray(params.apartment.manualTags)
    ? [...params.apartment.manualTags]
    : [];
  const existingRemoved = Array.isArray(params.apartment.removedAutoTags)
    ? [...params.apartment.removedAutoTags]
    : [];

  if (!isManualCustomerTag(params.tag)) {
    return {
      manualTags: existingManual,
      removedAutoTags: existingRemoved,
    };
  }

  const manualSet = new Set<LegacyCustomerTag>(existingManual);
  if (params.currentlyActive) {
    manualSet.delete(params.tag);
  } else {
    manualSet.add(params.tag);
  }

  return {
    manualTags: Array.from(manualSet),
    removedAutoTags: existingRemoved,
  };
}
