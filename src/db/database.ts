import Dexie, { type EntityTable } from 'dexie';
import type {
  AiLearningExample,
  AiPeriodicRun,
  Apartment,
  AppSettings,
  BackfillDraft,
  BankReceiptFingerprint,
  Contact,
  DailyBatchSendCount,
  Inquiry,
  InventoryItem,
  Job,
  JobPhoto,
  Machine,
  MachineProduct,
  Material,
  MaterialAlias,
  MergeCandidate,
  MessageTemplate,
  NotebookEntry,
  PurchaseReceipt,
  Referrer,
  ReminderCycle,
  ServicePackage,
  SocialAsset,
  SocialGroup,
  SocialHoliday,
  SocialPostHistory,
  SocialPostProposal,
  SocialPromotion,
  StockAudit,
  StockAuditDraft,
  StockMovement,
  TroubleshootingLog,
} from '../types/models';
import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_SOCIAL_HOLIDAYS,
  DEFAULT_TEMPLATES,
} from '../data/defaultCatalog';
import { getLocalDeviceId } from '../utils/uuid';

export const DEFAULT_SEED_TIMESTAMP = '2020-01-01T00:00:00.000Z';

/**
 * Cờ chống vòng lặp đồng bộ:
 * Khi đang áp dụng dữ liệu nhận từ Drive (hoặc đang khởi tạo seed mặc định),
 * Dexie hooks KHÔNG ghi đè updatedAt/deviceId và KHÔNG kích hoạt pendingPush.
 */
let applyingRemoteDepth = 0;
let localMutationListener: ((tableName: string) => void) | null = null;

export function isApplyingRemoteSync(): boolean {
  return applyingRemoteDepth > 0;
}

export async function runWithRemoteSyncContext<T>(fn: () => Promise<T>): Promise<T> {
  applyingRemoteDepth++;
  try {
    return await fn();
  } finally {
    applyingRemoteDepth = Math.max(0, applyingRemoteDepth - 1);
  }
}

export function setLocalMutationListener(listener: ((tableName: string) => void) | null): void {
  localMutationListener = listener;
}

export function notifyLocalDataMutated(tableName = 'settings'): void {
  if (applyingRemoteDepth > 0) return;
  localMutationListener?.(tableName);
}

export const SYNCED_TABLE_NAMES = [
  'apartments',
  'machines',
  'contacts',
  'jobs',
  'jobPhotos',
  'materials',
  'packages',
  'referrers',
  'templates',
  'notebook',
  'inventory',
  'stockMovements',
  'stockAudits',
  'purchaseReceipts',
  'materialAliases',
  'machineProducts',
  'aiLearningExamples',
  'aiPeriodicRuns',
  'troubleshootingLogs',
  'bankReceiptFingerprints',
  'dailyBatchSendCounts',
  'reminderCycles',
  'mergeCandidates',
  'socialGroups',
  'socialPromotions',
  'socialAssets',
  'socialHolidays',
  'socialPostHistory',
  'inquiries',
] as const;

export type SyncedTableName = (typeof SYNCED_TABLE_NAMES)[number];

/** Các bảng nháp cục bộ (KHÔNG đồng bộ, nhưng thuộc dữ liệu làm việc — cần xóa khi "Xóa hết rồi nhập lại Excel") */
export const LOCAL_ONLY_TABLE_NAMES = [
  'backfillDrafts',
  'stockAuditDrafts',
  'socialProposals',
] as const;

export type LocalOnlyTableName = (typeof LOCAL_ONLY_TABLE_NAMES)[number];

/**
 * Danh sách DUY NHẤT mọi bảng DỮ LIỆU (29 bảng đồng bộ + 3 bảng nháp cục bộ).
 * KHÔNG chứa bảng `settings` (cấu hình: khóa AI, VietQR, deviceId, tài khoản đồng bộ).
 */
export const ALL_DATA_TABLE_NAMES = [
  ...SYNCED_TABLE_NAMES,
  ...LOCAL_ONLY_TABLE_NAMES,
] as const;

export type DataTableName = (typeof ALL_DATA_TABLE_NAMES)[number];

export class WaterPurifierDB extends Dexie {
  apartments!: EntityTable<Apartment, 'id'>;
  machines!: EntityTable<Machine, 'id'>;
  contacts!: EntityTable<Contact, 'id'>;
  jobs!: EntityTable<Job, 'id'>;
  jobPhotos!: EntityTable<JobPhoto, 'id'>;
  materials!: EntityTable<Material, 'id'>;
  packages!: EntityTable<ServicePackage, 'id'>;
  referrers!: EntityTable<Referrer, 'id'>;
  templates!: EntityTable<MessageTemplate, 'id'>;
  notebook!: EntityTable<NotebookEntry, 'id'>;
  inventory!: EntityTable<InventoryItem, 'id'>;
  stockMovements!: EntityTable<StockMovement, 'id'>;
  stockAudits!: EntityTable<StockAudit, 'id'>;
  purchaseReceipts!: EntityTable<PurchaseReceipt, 'id'>;
  materialAliases!: EntityTable<MaterialAlias, 'id'>;
  machineProducts!: EntityTable<MachineProduct, 'id'>;
  aiLearningExamples!: EntityTable<AiLearningExample, 'id'>;
  aiPeriodicRuns!: EntityTable<AiPeriodicRun, 'id'>;
  troubleshootingLogs!: EntityTable<TroubleshootingLog, 'id'>;
  bankReceiptFingerprints!: EntityTable<BankReceiptFingerprint, 'id'>;
  dailyBatchSendCounts!: EntityTable<DailyBatchSendCount, 'id'>;
  reminderCycles!: EntityTable<ReminderCycle, 'id'>;
  mergeCandidates!: EntityTable<MergeCandidate, 'id'>;
  socialGroups!: EntityTable<SocialGroup, 'id'>;
  socialPromotions!: EntityTable<SocialPromotion, 'id'>;
  socialAssets!: EntityTable<SocialAsset, 'id'>;
  socialHolidays!: EntityTable<SocialHoliday, 'id'>;
  socialPostHistory!: EntityTable<SocialPostHistory, 'id'>;
  inquiries!: EntityTable<Inquiry, 'id'>;
  /** Hàng chờ Nhập bù việc cũ — CHỈ lưu cục bộ trên máy đang nhập, KHÔNG đồng bộ (Chặng 6C.2) */
  backfillDrafts!: EntityTable<BackfillDraft, 'id'>;
  /** Nháp phiên kiểm kho đang đếm dở — CHỈ lưu cục bộ trên máy đang đếm, KHÔNG đồng bộ (Chặng 6C.3) */
  stockAuditDrafts!: EntityTable<StockAuditDraft, 'id'>;
  /** Đề xuất đăng bài nhóm chờ duyệt (kèm Blob ảnh đã vẽ sẵn) — CHỈ lưu cục bộ, KHÔNG đồng bộ (Chặng 6D) */
  socialProposals!: EntityTable<SocialPostProposal, 'id'>;
  settings!: EntityTable<AppSettings, 'id'>;

  constructor(dbName = 'MayLocNuocOfflineDB') {
    super(dbName);
    this.version(1).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus',
      materials: 'id, name, group, active',
      packages: 'id, name, targetRole, isFullSet, active',
      referrers: 'id, name, phone',
      templates: 'id, key',
      notebook: 'id, updatedAt',
      inventory: 'id, name',
      mergeCandidates: 'id, normalizedKey, resolved',
      settings: 'id',
    });

    // Version 2: giữ nguyên toàn bộ dữ liệu cũ, mở rộng inventory & thêm stockMovements
    this.version(2).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus',
      materials: 'id, name, group, active',
      packages: 'id, name, targetRole, isFullSet, active',
      referrers: 'id, name, phone',
      templates: 'id, key',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId',
      stockMovements: 'id, materialId, type, date, jobId, receiptId',
      mergeCandidates: 'id, normalizedKey, resolved',
      settings: 'id',
    });

    // Version 3: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng reminderCycles lưu trạng thái đợt nhắc
    this.version(3).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus',
      materials: 'id, name, group, active',
      packages: 'id, name, targetRole, isFullSet, active',
      referrers: 'id, name, phone',
      templates: 'id, key',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId',
      stockMovements: 'id, materialId, type, date, jobId, receiptId',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved',
      settings: 'id',
    });

    // Version 4: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng jobPhotos lưu ảnh hiện trạng (Blob nén)
    this.version(4).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt',
      materials: 'id, name, group, active',
      packages: 'id, name, targetRole, isFullSet, active',
      referrers: 'id, name, phone',
      templates: 'id, key',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId',
      stockMovements: 'id, materialId, type, date, jobId, receiptId',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved',
      settings: 'id',
    });

    // Version 5: giữ nguyên toàn bộ dữ liệu cũ, bổ sung trường machineType (Loại máy) & coreCount (số lõi) trên machines
    this.version(5).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt',
      materials: 'id, name, group, active',
      packages: 'id, name, targetRole, isFullSet, active',
      referrers: 'id, name, phone',
      templates: 'id, key',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId',
      stockMovements: 'id, materialId, type, date, jobId, receiptId',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved',
      settings: 'id',
    });

    // Version 6: giữ nguyên toàn bộ dữ liệu cũ, thêm chỉ mục updatedAt cho toàn bộ bảng đồng bộ 2 máy (Chặng 4E)
    this.version(6).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 7: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng purchaseReceipts (phiếu nhập kho) & materialAliases (Chặng 5)
    this.version(7).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 8: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng machineProducts (Danh mục máy bán — Chặng 5b)
    this.version(8).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 9: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng aiLearningExamples & aiPeriodicRuns (Chặng 6A)
    this.version(9).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 10: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng troubleshootingLogs (Sổ tay sự cố - Chặng 6B)
    this.version(10).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 11: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng bankReceiptFingerprints (chống trùng biên lai AI)
    // & dailyBatchSendCounts (giới hạn gửi hàng loạt chung 2 máy) — Chặng 6B.1
    this.version(11).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 12: giữ nguyên toàn bộ dữ liệu cũ, bổ sung chuẩn hóa 3 ô TDS (tdsFeed / tdsAfterRo / tdsAfterFunctional)
    // & cấu hình vật tư mặc định khi thay lõi — Chặng 6B.2
    this.version(12).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      settings: 'id',
    });

    // Version 13: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng cục bộ backfillDrafts (KHÔNG đồng bộ)
    // và hỗ trợ cờ isBackfill trên việc nhập bù (Chặng 6C.2)
    this.version(13).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      backfillDrafts: 'id, dateISO, status, updatedAt',
      settings: 'id',
    });

    // Version 14: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng stockAudits (đồng bộ 2 máy),
    // chỉ mục auditId trên stockMovements và bảng cục bộ stockAuditDrafts (KHÔNG đồng bộ) — Chặng 6C.3
    this.version(14).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, auditId, updatedAt',
      stockAudits: 'id, monthKey, auditDate, completedAt, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      backfillDrafts: 'id, dateISO, status, updatedAt',
      stockAuditDrafts: 'id, sessionId, updatedAt',
      settings: 'id',
    });

    // Version 15: giữ nguyên toàn bộ dữ liệu cũ, thêm 5 bảng đồng bộ 6D (socialGroups, socialPromotions,
    // socialAssets, socialHolidays, socialPostHistory) & bảng cục bộ socialProposals (KHÔNG đồng bộ) — Chặng 6D
    this.version(15).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, auditId, updatedAt',
      stockAudits: 'id, monthKey, auditDate, completedAt, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      socialGroups: 'id, platform, enabled, lastPostedAt, updatedAt',
      socialPromotions: 'id, active, startDate, endDate, updatedAt',
      socialAssets: 'id, targetKind, targetId, sourceJobPhotoId, updatedAt',
      socialHolidays: 'id, kind, enabled, updatedAt',
      socialPostHistory: 'id, proposalId, groupId, postedDate, postedAt, updatedAt',
      backfillDrafts: 'id, dateISO, status, updatedAt',
      stockAuditDrafts: 'id, sessionId, updatedAt',
      socialProposals: 'id, periodKey, status, updatedAt',
      settings: 'id',
    });

    // Version 16: giữ nguyên toàn bộ dữ liệu cũ, thêm bảng đồng bộ `inquiries` (Sổ khách hỏi giá — Chặng 6E-1)
    this.version(16).stores({
      apartments: 'id, project, normalizedUnitCode, ownerContactId, currentTenantContactId, updatedAt',
      machines: 'id, apartmentId, brand, machineType, updatedAt',
      contacts: 'id, name, phone, zaloName, role, source, referrerId, updatedAt',
      jobs: 'id, apartmentId, machineId, contactId, status, paymentStatus, contactDate, executionDate, scheduledDate, referrerId, commissionStatus, updatedAt',
      jobPhotos: 'id, jobId, machineId, apartmentId, category, takenAt, updatedAt',
      materials: 'id, name, group, active, updatedAt',
      packages: 'id, name, targetRole, isFullSet, active, updatedAt',
      referrers: 'id, name, phone, updatedAt',
      templates: 'id, key, updatedAt',
      notebook: 'id, updatedAt',
      inventory: 'id, name, materialId, updatedAt',
      stockMovements: 'id, materialId, type, date, jobId, receiptId, auditId, updatedAt',
      stockAudits: 'id, monthKey, auditDate, completedAt, updatedAt',
      purchaseReceipts: 'id, date, supplier, updatedAt',
      materialAliases: 'id, aliasKey, materialId, updatedAt',
      machineProducts: 'id, brand, model, machineType, status, updatedAt',
      aiLearningExamples: 'id, feature, createdAt, updatedAt',
      aiPeriodicRuns: 'id, feature, periodKey, updatedAt',
      troubleshootingLogs: 'id, jobId, machineId, apartmentId, date, updatedAt',
      bankReceiptFingerprints: 'id, referenceCode, imageHash, amount, updatedAt',
      dailyBatchSendCounts: 'id, dateISO, deviceId, updatedAt',
      reminderCycles: 'id, machineId, apartmentId, coreGroup, forDueDate, updatedAt',
      mergeCandidates: 'id, normalizedKey, resolved, updatedAt',
      socialGroups: 'id, platform, enabled, lastPostedAt, updatedAt',
      socialPromotions: 'id, active, startDate, endDate, updatedAt',
      socialAssets: 'id, targetKind, targetId, sourceJobPhotoId, updatedAt',
      socialHolidays: 'id, kind, enabled, updatedAt',
      socialPostHistory: 'id, proposalId, groupId, postedDate, postedAt, updatedAt',
      inquiries: 'id, status, phoneNormalized, nextFollowUpDate, sourceJobId, convertedJobId, updatedAt',
      backfillDrafts: 'id, dateISO, status, updatedAt',
      stockAuditDrafts: 'id, sessionId, updatedAt',
      socialProposals: 'id, periodKey, status, updatedAt',
      settings: 'id',
    });

    // Gắn hook tự động ghi updatedAt (UTC) & deviceId cho MỌI đường ghi cục bộ,
    // nhưng bỏ qua hoàn toàn khi đang áp dụng dữ liệu từ Drive (chống vòng lặp đồng bộ!).
    for (const tableName of SYNCED_TABLE_NAMES) {
      const table = this.table(tableName);

      table.hook('creating', (_primKey, obj: Record<string, unknown>) => {
        if (applyingRemoteDepth > 0) return;
        const now = new Date().toISOString();
        obj.updatedAt = now;
        obj.deviceId = getLocalDeviceId();
        localMutationListener?.(tableName);
      });

      table.hook('updating', (modifications) => {
        if (applyingRemoteDepth > 0) return;
        const now = new Date().toISOString();
        localMutationListener?.(tableName);
        return {
          ...modifications,
          updatedAt: now,
          deviceId: getLocalDeviceId(),
        };
      });
    }
  }
}

export const db = new WaterPurifierDB();

export interface DbVersionChangeInfo {
  oldVersion: number;
  newVersion: number | null;
}

/**
 * Gắn bộ nghe sự kiện `versionchange` của IndexedDB lên 1 thực thể Dexie (Chặng 7B.2 – A7).
 * Khi tab/PWA mới mở DB ở phiên bản cao hơn (hoặc xóa DB), Dexie đóng kết nối tab cũ và chỉ
 * log console.warn rồi âm thầm mở lại với mã cũ. Helper này đóng kết nối lịch sự để không chặn
 * tab mới đồng thời kích callback để hiện thanh "Cần tải lại app" cho người dùng.
 */
export function attachVersionChangeReloadGuard(
  targetDb: Dexie,
  onNeedsReload: (info: DbVersionChangeInfo) => void
): () => void {
  const handler = (ev: IDBVersionChangeEvent) => {
    const oldV = typeof ev.oldVersion === 'number' ? ev.oldVersion : 0;
    const newV = typeof ev.newVersion === 'number' ? ev.newVersion : null;
    if (newV === null || newV > oldV) {
      onNeedsReload({ oldVersion: oldV, newVersion: newV });
    }
    targetDb.close({ disableAutoOpen: false });
    return false;
  };
  targetDb.on('versionchange', handler);
  return () => {
    targetDb.on('versionchange').unsubscribe(handler);
  };
}

let dbNeedsReloadAfterVersionChange = false;
const dbVersionChangeListeners = new Set<(info: DbVersionChangeInfo) => void>();

attachVersionChangeReloadGuard(db, (info) => {
  dbNeedsReloadAfterVersionChange = true;
  for (const listener of dbVersionChangeListeners) {
    try {
      listener(info);
    } catch {
      // ignore listener error
    }
  }
});

export function getDbNeedsReloadAfterVersionChange(): boolean {
  return dbNeedsReloadAfterVersionChange;
}

export function subscribeDbVersionChange(
  listener: (info: DbVersionChangeInfo) => void
): () => void {
  dbVersionChangeListeners.add(listener);
  return () => {
    dbVersionChangeListeners.delete(listener);
  };
}

let initPromise: Promise<void> | null = null;

/** Khởi tạo dữ liệu mặc định (Bảng giá, Gói mẫu, Tin nhắn mẫu, Cài đặt) lần đầu mở app */
export function ensureInitialized(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const localDeviceId = getLocalDeviceId();

    await runWithRemoteSyncContext(async () => {
      const existingSettings = await db.settings.get('main');
      if (!existingSettings) {
        await db.settings.put({
          ...DEFAULT_SETTINGS,
          deviceId: localDeviceId,
        });
      } else if (!existingSettings.deviceId) {
        await db.settings.update('main', { deviceId: localDeviceId });
      }

      const materialCount = await db.materials.count();
      if (materialCount === 0) {
        await db.materials.bulkPut(
          DEFAULT_MATERIALS.map((m) => ({
            ...m,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        );
      }

      const pkgCount = await db.packages.count();
      if (pkgCount === 0) {
        await db.packages.bulkPut(
          DEFAULT_PACKAGES.map((p) => ({
            ...p,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        );
      } else {
        // Chặng 6D.1: bổ sung gói "Thay lõi RO" cho máy đã có sẵn dữ liệu mà chưa có gói này
        const roPkgDef = DEFAULT_PACKAGES.find((p) => p.id === 'pkg_thay_loi_ro');
        if (roPkgDef) {
          const existingRoPkg = await db.packages.get('pkg_thay_loi_ro');
          if (!existingRoPkg) {
            await db.packages.put({
              ...roPkgDef,
              updatedAt: DEFAULT_SEED_TIMESTAMP,
              deviceId: 'default',
            });
          }
        }
      }

      const tplCount = await db.templates.count();
      if (tplCount === 0) {
        await db.templates.bulkPut(
          DEFAULT_TEMPLATES.map((t) => ({
            ...t,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        );
      } else {
        for (const tpl of DEFAULT_TEMPLATES) {
          const exists = await db.templates.where('key').equals(tpl.key).first();
          if (!exists) {
            await db.templates.put({
              ...tpl,
              updatedAt: DEFAULT_SEED_TIMESTAMP,
              deviceId: 'default',
            });
          }
        }
      }

      const holidayCount = await db.socialHolidays.count();
      if (holidayCount === 0) {
        await db.socialHolidays.bulkPut(
          DEFAULT_SOCIAL_HOLIDAYS.map((h) => ({
            ...h,
            updatedAt: DEFAULT_SEED_TIMESTAMP,
            deviceId: 'default',
          }))
        );
      }
    });
  })();
  return initPromise;
}

export async function getDataCounts() {
  const [apartments, machines, contacts, jobs, materials, packages, referrers, stockMovements] =
    await Promise.all([
      db.apartments.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.machines.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.contacts.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.jobs.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.materials.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.packages.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.referrers.toArray().then((a) => a.filter((x) => !x.deleted).length),
      db.stockMovements.toArray().then((a) => a.filter((x) => !x.deleted).length),
    ]);
  return { apartments, machines, contacts, jobs, materials, packages, referrers, stockMovements };
}
