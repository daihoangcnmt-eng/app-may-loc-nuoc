import type {
  Apartment,
  ContactRole,
  CoreGroup,
  Job,
  JobItem,
  JobStatus,
  PaymentEntry,
  ServicePackage,
  ServiceType,
} from '../types/models.ts';
import {
  createDefaultNewJobPaymentStatus,
  derivePaymentFieldsFromHistory,
} from './paymentEngine.ts';
import { cleanResolvedReviewFlags } from './reviewEngine.ts';
import { normalizeInspectionFindings } from './inspectionFindingsHelper.ts';

export const PRIMARY_JOB_STATUSES: JobStatus[] = ['hen', 'da_xong'];

/** Mọi trạng thái không thuộc 2 chế độ chính [Hẹn lịch] / [Làm xong] — vẫn đặt được qua nút "···" */
export const SECONDARY_JOB_STATUSES: JobStatus[] = [
  'huy',
  'moi_lien_he',
  'da_bao_gia',
  'doi_phan_hoi',
  'khong_phan_hoi',
];

export const ALL_JOB_STATUSES: JobStatus[] = [
  'moi_lien_he',
  'da_bao_gia',
  'hen',
  'da_xong',
  'doi_phan_hoi',
  'khong_phan_hoi',
  'huy',
];

function isInstallPackage(pkg: ServicePackage): boolean {
  const nameLower = (pkg.name || '').toLowerCase();
  return pkg.id === 'pkg_cong_lap_dat' || nameLower.includes('lắp đặt') || nameLower.includes('lap dat');
}

/**
 * Lọc gói mẫu theo loại dịch vụ đang chọn và sắp xếp gợi ý theo Chủ nhà / Khách thuê.
 * - `lap_dat` khớp gói lắp đặt (`pkg_cong_lap_dat` hoặc tên chứa "lắp đặt").
 * - `thay_loi` khớp các gói thay lõi (không phải gói công lắp đặt).
 */
export function filterPackagesForServices(params: {
  packages: ServicePackage[];
  serviceTypes: ServiceType[];
  effectiveRole: ContactRole;
}): ServicePackage[] {
  const { packages, serviceTypes, effectiveRole } = params;
  const activePkgs = packages.filter((p) => !p.deleted && p.active);
  const wantInstall = serviceTypes.includes('lap_dat');
  const wantCore = serviceTypes.includes('thay_loi');

  const matched = activePkgs.filter((pkg) => {
    const installPkg = isInstallPackage(pkg);
    if (installPkg) return wantInstall;
    return wantCore;
  });

  return [...matched].sort((a, b) => {
    const score = (p: ServicePackage) => {
      if (effectiveRole === 'chu_nha') {
        if (p.isFullSet) return 0;
        if (p.targetRole === 'chu_nha') return 1;
        return 2;
      }
      if (effectiveRole === 'khach_thue') {
        if (!p.isFullSet && p.targetRole === 'khach_thue') return 0;
        if (!p.isFullSet) return 1;
        return 2;
      }
      return p.isFullSet ? 1 : 0;
    };
    return score(a) - score(b);
  });
}

/**
 * Khi ô tìm căn hộ trống: trả tối đa `limit` (mặc định 3) căn hộ làm việc gần đây nhất.
 */
export function selectRecentApartmentsForPicker(params: {
  apartments: Apartment[];
  jobs: Job[];
  limit?: number;
}): Apartment[] {
  const { apartments, jobs, limit = 3 } = params;
  const latestByApt = new Map<string, string>();

  for (const j of jobs) {
    if (j.deleted) continue;
    const key = (j.executionDate || j.scheduledDate || j.contactDate || j.updatedAt || '').slice(
      0,
      19
    );
    const prev = latestByApt.get(j.apartmentId) ?? '';
    if (key > prev) latestByApt.set(j.apartmentId, key);
  }

  return [...apartments]
    .filter((a) => !a.deleted)
    .sort((a, b) => {
      const ka = latestByApt.get(a.id) || (a.updatedAt || '').slice(0, 19);
      const kb = latestByApt.get(b.id) || (b.updatedAt || '').slice(0, 19);
      if (ka !== kb) return kb.localeCompare(ka);
      return (a.normalizedUnitCode || a.unitCode || '').localeCompare(
        b.normalizedUnitCode || b.unitCode || ''
      );
    })
    .slice(0, Math.max(1, limit));
}

export interface BuildQuickJobRecordParams {
  existingJob?: Job;
  jobId: string;
  contactDate: string;
  scheduledDate: string;
  scheduledTime: string;
  effectiveDurationMinutes: number;
  executionDate: string;
  apartmentId: string;
  machineId: string;
  contactId: string;
  serviceTypes: ServiceType[];
  items: JobItem[];
  selectedPackageId: string;
  soldMachineProductId: string;
  sourceGroupId: string;
  sourceGroupName: string;
  soldMachineCreatedId?: string;
  costTouched: boolean;
  totalCost: number;
  itemsRefSum: number;
  collectedNum: number;
  paymentEntries: PaymentEntry[];
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  tdsLegacyUncertainPoint: boolean;
  symptoms: string[];
  actualCause: string;
  inspectionFindings?: string[];
  suggestedMaterialIds: string[];
  warrantyText: string;
  referrerId: string;
  effectiveCommission: number;
  profit: number;
  status: JobStatus;
  coreGroups: CoreGroup[];
  notes: string;
  nowISO: string;
}

/**
 * Dựng bản ghi Job đúng 100% cấu trúc dữ liệu chuẩn (giữ nguyên mọi trường giữa bản cũ & 7C-2).
 */
export function buildQuickJobRecord(p: BuildQuickJobRecordParams): Job {
  const derivedPayment = derivePaymentFieldsFromHistory(
    p.collectedNum,
    p.paymentEntries,
    createDefaultNewJobPaymentStatus(p.collectedNum)
  );
  const normalizedFindings = normalizeInspectionFindings(p.inspectionFindings);
  const hadExistingFindings =
    Array.isArray(p.existingJob?.inspectionFindings) &&
    p.existingJob.inspectionFindings.length > 0;

  const raw: Job = {
    ...(p.existingJob ?? {}),
    id: p.jobId,
    contactDate: p.contactDate,
    scheduledDate: p.status === 'hen' ? p.scheduledDate : p.existingJob?.scheduledDate,
    scheduledTime:
      p.status === 'hen' ? p.scheduledTime || undefined : p.existingJob?.scheduledTime,
    durationMinutes:
      p.status === 'hen' ? p.effectiveDurationMinutes : p.existingJob?.durationMinutes,
    executionDate: p.status === 'da_xong' ? p.executionDate : p.existingJob?.executionDate,
    apartmentId: p.apartmentId,
    machineId: p.machineId,
    contactId: p.contactId,
    serviceTypes: p.serviceTypes,
    items: p.items,
    packageId: p.selectedPackageId || undefined,
    soldMachineProductId: p.soldMachineProductId || undefined,
    sourceGroupId: p.sourceGroupId || p.existingJob?.sourceGroupId,
    sourceGroupName: p.sourceGroupName || p.existingJob?.sourceGroupName,
    soldMachineCreatedId: p.soldMachineCreatedId,
    quotedPrice: p.status === 'da_bao_gia' ? p.collectedNum : p.existingJob?.quotedPrice,
    useCostOverride: p.costTouched,
    totalCost: p.totalCost,
    totalRefPrice: p.itemsRefSum,
    collectedAmount: p.collectedNum,
    payments: derivedPayment.payments,
    paymentStatus: derivedPayment.paymentStatus,
    paidAmount: derivedPayment.paidAmount,
    paidDate: derivedPayment.paidDate,
    tdsFeed: p.tdsFeed,
    tdsAfterRo: p.tdsAfterRo,
    tdsAfterFunctional: p.tdsAfterFunctional,
    tdsLegacyUncertainPoint:
      p.tdsAfterRo !== undefined && p.tdsLegacyUncertainPoint ? true : undefined,
    tdsIn: undefined,
    tdsOut: undefined,
    tdsPoint: undefined,
    symptoms: p.symptoms.length > 0 ? p.symptoms : undefined,
    actualCause: p.actualCause.trim() || undefined,
    inspectionFindings:
      normalizedFindings.length > 0
        ? normalizedFindings
        : hadExistingFindings
          ? []
          : undefined,
    suggestedMaterialIds: p.suggestedMaterialIds.length > 0 ? p.suggestedMaterialIds : undefined,
    warrantyText: p.warrantyText.trim() || undefined,
    referrerId: p.referrerId || undefined,
    commissionAmount: p.effectiveCommission,
    commissionStatus:
      p.effectiveCommission > 0
        ? p.existingJob?.commissionStatus ?? 'chua_tra'
        : undefined,
    profit: p.profit,
    status: p.status,
    coreGroupsReplaced: p.coreGroups,
    notes: p.notes.trim() || undefined,
    createdAt: p.existingJob?.createdAt ?? p.nowISO,
    updatedAt: p.nowISO,
  };

  raw.reviewFlags = cleanResolvedReviewFlags(raw);
  return raw;
}

export interface QuickJobDraftCheckInput {
  isEditing: boolean;
  aptMode: 'existing' | 'new';
  selectedAptId: string;
  newUnitCode: string;
  newCustomerName: string;
  newPhone: string;
  newDetailAddr: string;
  itemsCount: number;
  collectedInput: string;
  notes: string;
  actualCause: string;
  inspectionFindingsCount: number;
  tdsFeedInput: string;
  tdsAfterRoInput: string;
  tdsAfterFunctionalInput: string;
  hasModifiedExisting: boolean;
}

/**
 * Kiểm tra Form việc có dữ liệu nhập dở chưa lưu hay không (Chặng 7B.2 – A7).
 * Dùng để chặn bấm "Cập nhật ngay" làm tải lại trang gây mất nháp đang nhập.
 */
export function hasUnsavedQuickJobDraft(input: QuickJobDraftCheckInput): boolean {
  if (input.isEditing) {
    return Boolean(input.hasModifiedExisting);
  }
  if (input.itemsCount > 0 || input.inspectionFindingsCount > 0) {
    return true;
  }
  const fields = [
    input.selectedAptId,
    input.newUnitCode,
    input.newCustomerName,
    input.newPhone,
    input.newDetailAddr,
    input.collectedInput,
    input.notes,
    input.actualCause,
    input.tdsFeedInput,
    input.tdsAfterRoInput,
    input.tdsAfterFunctionalInput,
  ];
  return fields.some((v) => typeof v === 'string' && v.trim().length > 0);
}
