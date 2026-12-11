import type {
  Apartment,
  Contact,
  Job,
  Machine,
  MergeCandidate,
  ReviewFlag,
} from '../types/models.ts';
import { isMachineMissingBrandOrType } from '../data/machinePresets.ts';

export type UrgentReviewCategory = 'nghi_trung_can' | ReviewFlag;

export interface ReviewCategoryMeta {
  key: UrgentReviewCategory;
  title: string;
  shortDesc: string;
  severity: 'high' | 'medium';
}

export const URGENT_REVIEW_CATEGORIES: ReviewCategoryMeta[] = [
  {
    key: 'nghi_trung_can',
    title: 'Nghi trùng mã căn',
    shortDesc: 'Cùng dự án & cùng mã căn sau chuẩn hóa — cần so sánh rồi gộp hoặc xác nhận không trùng',
    severity: 'high',
  },
  {
    key: 'ngay_bat_thuong',
    title: 'Ngày sai / lệch năm',
    shortDesc: 'Ngày thi công trước ngày liên hệ hoặc năm bất thường',
    severity: 'high',
  },
  {
    key: 'chua_xong_co_tien',
    title: 'Chưa "Đã xong" mà có tiền',
    shortDesc: 'Việc chưa hoàn thành nhưng có ghi tiền thu hoặc tiền vốn',
    severity: 'high',
  },
  {
    key: 'true_thieu_hoa_hong',
    title: 'Có người giới thiệu nhưng thiếu hoa hồng',
    shortDesc: 'Cột đánh dấu có người giới thiệu (TRUE) nhưng hoa hồng đang là 0đ',
    severity: 'high',
  },
  {
    key: 'thieu_gia_nhap',
    title: 'Vật tư thiếu giá nhập',
    shortDesc: 'Có vật tư chưa ghi giá nhập (...) nên vốn/lãi có thể chưa chuẩn',
    severity: 'medium',
  },
  {
    key: 'bao_gia_dang_chu',
    title: 'Báo giá ghi dạng chữ',
    shortDesc: 'Ô báo giá chứa chữ thay vì số tiền',
    severity: 'medium',
  },
  {
    key: 'thieu_stt',
    title: 'Thiếu số thứ tự (STT)',
    shortDesc: 'Dòng công việc chưa có STT',
    severity: 'medium',
  },
  {
    key: 'xong_thieu_loi',
    title: 'Đã xong nhưng thiếu loại lõi',
    shortDesc: 'Việc thay lõi đã hoàn thành nhưng chưa ghi rõ nhóm lõi/vật tư',
    severity: 'medium',
  },
  {
    key: 'nghi_nguoi_gioi_thieu',
    title: 'Nhắc tên người giới thiệu',
    shortDesc: 'Tên khách hoặc ghi chú có nhắc "giới thiệu" nhưng chưa gắn người giới thiệu',
    severity: 'medium',
  },
];

export interface ActiveMergeGroup {
  id: string;
  normalizedKey: string;
  project: string;
  apartments: Apartment[];
  sourceCandidate?: MergeCandidate;
}

export interface ReviewSummary {
  mergeGroups: ActiveMergeGroup[];
  flaggedJobsByCategory: Record<ReviewFlag, Job[]>;
  urgentTotalCount: number;
  gradualCounts: {
    canChuaRoVaiTro: number;
    khachThieuSdt: number;
    mayThieuMocRoCn: number;
    mayThieuHangLoai: number;
    total: number;
  };
}

function stripDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

export function slugText(str: string): string {
  return stripDiacritics(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isBadYear(iso?: string): boolean {
  if (!iso) return false;
  const y = Number(iso.slice(0, 4));
  return Number.isNaN(y) || y < 2024 || y > 2027;
}

/**
 * Đánh giá các ReviewFlag đã được sửa ổn chưa sau khi người dùng chỉnh sửa 1 Job.
 * Trả về danh sách reviewFlags còn lại (tự động gỡ cờ đã sửa xong).
 */
export function cleanResolvedReviewFlags(job: Job): ReviewFlag[] | undefined {
  if (!job.reviewFlags || job.reviewFlags.length === 0) return undefined;
  const dismissed = new Set(job.dismissedReviewFlags ?? []);

  const remaining = job.reviewFlags.filter((flag) => {
    if (dismissed.has(flag)) return false;
    switch (flag) {
      case 'thieu_stt':
        return !(typeof job.stt === 'number' && job.stt > 0);
      case 'ngay_bat_thuong':
        return Boolean(
          (job.contactDate && job.executionDate && job.executionDate < job.contactDate) ||
            isBadYear(job.contactDate) ||
            isBadYear(job.executionDate)
        );
      case 'chua_xong_co_tien':
        return job.status !== 'da_xong' && (job.totalCost !== 0 || job.collectedAmount !== 0);
      case 'true_thieu_hoa_hong':
        return (job.commissionAmount || 0) <= 0;
      case 'thieu_gia_nhap': {
        const hasMissing = job.items?.some((it) => it.missingImportPrice && it.importPrice <= 0);
        return Boolean(hasMissing);
      }
      case 'bao_gia_dang_chu':
        return Boolean(job.quotedNote && !(typeof job.quotedPrice === 'number' && job.quotedPrice > 0));
      case 'xong_thieu_loi':
        return (
          job.status === 'da_xong' &&
          (job.items?.length ?? 0) === 0 &&
          (job.coreGroupsReplaced?.length ?? 0) === 0
        );
      case 'nghi_nguoi_gioi_thieu':
        return !job.referrerId;
      default:
        return true;
    }
  });

  return remaining.length > 0 ? remaining : undefined;
}

/**
 * Tổng hợp toàn bộ dữ liệu "Cần kiểm tra" (chia 2 nhóm: Cần sửa ngay & Bổ sung dần).
 * Hàm thuần — dùng chung cho UI, badge tab Thêm và kiểm thử tự động.
 */
export function computeReviewSummary(params: {
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  mergeCandidates: MergeCandidate[];
}): ReviewSummary {
  const { apartments, machines, contacts, jobs, mergeCandidates } = params;
  const aptMap = new Map(apartments.map((a) => [a.id, a]));

  // 1. Nhóm nghi trùng mã căn:
  //    - Ưu tiên các MergeCandidate chưa resolved có >= 2 căn còn tồn tại
  //    - Đồng thời tự phát hiện các căn mới tạo có cùng (project + normalizedUnitCode)
  //      mà chưa bị đánh dấu "Không phải trùng"
  const mergeGroups: ActiveMergeGroup[] = [];
  const handledGroupKeys = new Set<string>();

  for (const mc of mergeCandidates) {
    const groupKey = `${slugText(mc.project)}|${mc.normalizedKey}`;
    const existingApts = mc.apartmentIds
      .map((id) => aptMap.get(id))
      .filter((a): a is Apartment => Boolean(a));

    if (mc.resolved) {
      // Nếu người dùng đã đánh dấu không phải trùng cho chính tập căn này thì không hỏi lại
      handledGroupKeys.add(`${groupKey}::${mc.apartmentIds.slice().sort().join(',')}`);
      continue;
    }

    if (existingApts.length >= 2) {
      handledGroupKeys.add(groupKey);
      mergeGroups.push({
        id: mc.id,
        normalizedKey: mc.normalizedKey,
        project: mc.project,
        apartments: existingApts,
        sourceCandidate: mc,
      });
    }
  }

  // Phát hiện thêm nhóm trùng sinh ra khi người dùng tự thêm căn trùng mã sau khi nhập Excel
  const liveByKey = new Map<string, Apartment[]>();
  for (const apt of apartments) {
    if (!apt.normalizedUnitCode) continue;
    const key = `${slugText(apt.project)}|${apt.normalizedUnitCode}`;
    const arr = liveByKey.get(key) ?? [];
    arr.push(apt);
    liveByKey.set(key, arr);
  }

  for (const [key, list] of liveByKey.entries()) {
    if (list.length < 2) continue;
    if (handledGroupKeys.has(key)) continue;
    const exactSig = `${key}::${list.map((a) => a.id).sort().join(',')}`;
    if (handledGroupKeys.has(exactSig)) continue;

    mergeGroups.push({
      id: `live_merge_${key.replace(/[^a-z0-9]+/gi, '_')}`,
      normalizedKey: list[0].normalizedUnitCode,
      project: list[0].project,
      apartments: list,
    });
  }

  // 2. 8 loại cờ lỗi trên Job
  const flaggedJobsByCategory: Record<ReviewFlag, Job[]> = {
    ngay_bat_thuong: [],
    chua_xong_co_tien: [],
    true_thieu_hoa_hong: [],
    thieu_gia_nhap: [],
    bao_gia_dang_chu: [],
    thieu_stt: [],
    xong_thieu_loi: [],
    nghi_nguoi_gioi_thieu: [],
  };

  for (const job of jobs) {
    const flags = job.reviewFlags ?? [];
    const dismissed = new Set(job.dismissedReviewFlags ?? []);
    for (const flag of flags) {
      if (dismissed.has(flag)) continue;
      if (flaggedJobsByCategory[flag]) {
        flaggedJobsByCategory[flag].push(job);
      }
    }
  }

  // Sắp xếp theo STT / dòng Excel / ngày gần nhất
  for (const flag of Object.keys(flaggedJobsByCategory) as ReviewFlag[]) {
    flaggedJobsByCategory[flag].sort(
      (a, b) =>
        (a.sourceRowNumber ?? 99999) - (b.sourceRowNumber ?? 99999) ||
        (b.contactDate || b.updatedAt || '').localeCompare(a.contactDate || a.updatedAt || '')
    );
  }

  const jobFlagCount = (Object.values(flaggedJobsByCategory) as Job[][]).reduce(
    (sum, arr) => sum + arr.length,
    0
  );
  const urgentTotalCount = mergeGroups.length + jobFlagCount;

  // 3. Nhóm "Bổ sung dần" (CHỈ đếm con số tổng, không liệt kê danh sách dài)
  const canChuaRoVaiTro = apartments.filter(
    (a) => !a.ownerContactId && !a.currentTenantContactId
  ).length;

  const khachThieuSdt = contacts.filter((c) => !c.phone || c.phone.replace(/\D/g, '').length < 9).length;

  const doneJobsByMachine = new Map<string, Job[]>();
  for (const j of jobs) {
    if (j.status !== 'da_xong' || !j.machineId) continue;
    const arr = doneJobsByMachine.get(j.machineId) ?? [];
    arr.push(j);
    doneJobsByMachine.set(j.machineId, arr);
  }

  let mayThieuMocRoCn = 0;
  let mayThieuHangLoai = 0;
  for (const m of machines) {
    if (isMachineMissingBrandOrType(m)) {
      mayThieuHangLoai++;
    }
    const mJobs = doneJobsByMachine.get(m.id) ?? [];
    const hasRo =
      Boolean(m.purchaseDate?.isoDate) ||
      Boolean(m.externalLastReplaced?.loi_ro?.isoDate) ||
      mJobs.some((j) => j.coreGroupsReplaced?.includes('loi_ro'));
    const hasCn =
      Boolean(m.purchaseDate?.isoDate) ||
      Boolean(m.externalLastReplaced?.cum_chuc_nang?.isoDate) ||
      mJobs.some((j) => j.coreGroupsReplaced?.includes('cum_chuc_nang'));
    if (!hasRo || !hasCn) {
      mayThieuMocRoCn++;
    }
  }

  return {
    mergeGroups,
    flaggedJobsByCategory,
    urgentTotalCount,
    gradualCounts: {
      canChuaRoVaiTro,
      khachThieuSdt,
      mayThieuMocRoCn,
      mayThieuHangLoai,
      total: canChuaRoVaiTro + khachThieuSdt + mayThieuMocRoCn + mayThieuHangLoai,
    },
  };
}
