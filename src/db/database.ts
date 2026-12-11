import Dexie, { type EntityTable } from 'dexie';
import type {
  Apartment,
  AppSettings,
  Contact,
  InventoryItem,
  Job,
  JobPhoto,
  Machine,
  Material,
  MergeCandidate,
  MessageTemplate,
  NotebookEntry,
  Referrer,
  ReminderCycle,
  ServicePackage,
  StockMovement,
} from '../types/models';
import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../data/defaultCatalog';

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
  reminderCycles!: EntityTable<ReminderCycle, 'id'>;
  mergeCandidates!: EntityTable<MergeCandidate, 'id'>;
  settings!: EntityTable<AppSettings, 'id'>;

  constructor() {
    super('MayLocNuocOfflineDB');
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
  }
}

export const db = new WaterPurifierDB();

let initPromise: Promise<void> | null = null;

/** Khởi tạo dữ liệu mặc định (Bảng giá, Gói mẫu, Tin nhắn mẫu, Cài đặt) lần đầu mở app */
export function ensureInitialized(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const existingSettings = await db.settings.get('main');
    if (!existingSettings) {
      await db.settings.put(DEFAULT_SETTINGS);
    }

    const materialCount = await db.materials.count();
    if (materialCount === 0) {
      await db.materials.bulkPut(DEFAULT_MATERIALS);
    }

    const pkgCount = await db.packages.count();
    if (pkgCount === 0) {
      await db.packages.bulkPut(DEFAULT_PACKAGES);
    }

    const tplCount = await db.templates.count();
    if (tplCount === 0) {
      await db.templates.bulkPut(DEFAULT_TEMPLATES);
    } else {
      // Bổ sung các mẫu tin mới (ví dụ "Xác nhận lịch hẹn" ở Chặng 4D) mà không ghi đè mẫu người dùng đã sửa
      for (const tpl of DEFAULT_TEMPLATES) {
        const exists = await db.templates.where('key').equals(tpl.key).first();
        if (!exists) {
          await db.templates.put(tpl);
        }
      }
    }
  })();
  return initPromise;
}

export async function getDataCounts() {
  const [apartments, machines, contacts, jobs, materials, packages, referrers, stockMovements] =
    await Promise.all([
      db.apartments.count(),
      db.machines.count(),
      db.contacts.count(),
      db.jobs.count(),
      db.materials.count(),
      db.packages.count(),
      db.referrers.count(),
      db.stockMovements.count(),
    ]);
  return { apartments, machines, contacts, jobs, materials, packages, referrers, stockMovements };
}
