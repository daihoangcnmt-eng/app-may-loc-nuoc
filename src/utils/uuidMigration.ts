import type {
  AiLearningExample,
  AiPeriodicRun,
  Apartment,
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
  SocialPromotion,
  StockAudit,
  StockMovement,
  TroubleshootingLog,
} from '../types/models.ts';
import { DEFAULT_MATERIALS, DEFAULT_PACKAGES, DEFAULT_TEMPLATES } from '../data/defaultCatalog.ts';
import { isUUID, newUUID } from './uuid.ts';

const CANONICAL_MATERIAL_IDS = new Set(DEFAULT_MATERIALS.map((m) => m.id));
const CANONICAL_PACKAGE_IDS = new Set(DEFAULT_PACKAGES.map((p) => p.id));
const CANONICAL_TEMPLATE_IDS = new Set(DEFAULT_TEMPLATES.map((t) => t.id));

export interface SyncTablesDataset {
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  jobPhotos: JobPhoto[];
  materials: Material[];
  packages: ServicePackage[];
  referrers: Referrer[];
  templates: MessageTemplate[];
  notebook: NotebookEntry[];
  inventory: InventoryItem[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
  purchaseReceipts?: PurchaseReceipt[];
  materialAliases?: MaterialAlias[];
  machineProducts?: MachineProduct[];
  aiLearningExamples?: AiLearningExample[];
  aiPeriodicRuns?: AiPeriodicRun[];
  troubleshootingLogs?: TroubleshootingLog[];
  bankReceiptFingerprints?: BankReceiptFingerprint[];
  dailyBatchSendCounts?: DailyBatchSendCount[];
  reminderCycles: ReminderCycle[];
  mergeCandidates: MergeCandidate[];
  socialGroups?: SocialGroup[];
  socialPromotions?: SocialPromotion[];
  socialAssets?: SocialAsset[];
  socialHolidays?: SocialHoliday[];
  socialPostHistory?: SocialPostHistory[];
  inquiries?: Inquiry[];
}

export interface UuidMigrationResult {
  migrated: boolean;
  remappedCount: number;
  dataset: SyncTablesDataset;
  danglingReferences: string[];
}

export function needsUuidMigration(dataset: SyncTablesDataset): boolean {
  if (dataset.apartments.some((a) => !isUUID(a.id))) return true;
  if (dataset.machines.some((m) => !isUUID(m.id))) return true;
  if (dataset.contacts.some((c) => !isUUID(c.id))) return true;
  if (dataset.jobs.some((j) => !isUUID(j.id))) return true;
  if (dataset.jobPhotos.some((p) => !isUUID(p.id))) return true;
  if (dataset.referrers.some((r) => !isUUID(r.id))) return true;
  if (dataset.notebook.some((n) => !isUUID(n.id))) return true;
  if (dataset.inventory.some((i) => !isUUID(i.id))) return true;
  if (dataset.stockMovements.some((s) => !isUUID(s.id))) return true;
  if (dataset.mergeCandidates.some((m) => !isUUID(m.id))) return true;
  if (dataset.materials.some((m) => !CANONICAL_MATERIAL_IDS.has(m.id) && !isUUID(m.id))) return true;
  if (dataset.packages.some((p) => !CANONICAL_PACKAGE_IDS.has(p.id) && !isUUID(p.id))) return true;
  if (dataset.templates.some((t) => !CANONICAL_TEMPLATE_IDS.has(t.id) && !isUUID(t.id))) return true;
  // Kiểm tra các bản ghi thiếu updatedAt / deviceId
  const allRows = [
    ...dataset.apartments,
    ...dataset.machines,
    ...dataset.contacts,
    ...dataset.jobs,
    ...dataset.jobPhotos,
    ...dataset.materials,
    ...dataset.packages,
    ...dataset.referrers,
    ...dataset.templates,
    ...dataset.notebook,
    ...dataset.inventory,
    ...dataset.stockMovements,
    ...dataset.reminderCycles,
    ...dataset.mergeCandidates,
  ];
  return allRows.some((r) => !r.updatedAt);
}

/**
 * Hàm thuần chuyển toàn bộ ID cũ (apt_excel_*, job_*, ct_*, ...) sang UUID v4
 * và cập nhật đầy đủ mọi khóa ngoại liên kết.
 * Giữ nguyên ID chuẩn mặc định của 32 vật tư, 6 gói, 6 tin nhắn mẫu để 2 máy không nhân đôi danh mục.
 */
export function migrateDatasetToUUIDs(
  input: SyncTablesDataset,
  options: { deviceId: string; nowISO?: string; idGenerator?: () => string }
): UuidMigrationResult {
  const nowISO = options.nowISO ?? new Date().toISOString();
  const genId = options.idGenerator ?? newUUID;
  const deviceId = options.deviceId;

  let remappedCount = 0;

  const mapOrKeep = (id: string, canonicalSet?: Set<string>): string => {
    if (canonicalSet?.has(id)) return id;
    if (isUUID(id)) return id;
    remappedCount++;
    return genId();
  };

  const aptMap = new Map<string, string>();
  const macMap = new Map<string, string>();
  const ctMap = new Map<string, string>();
  const jobMap = new Map<string, string>();
  const photoMap = new Map<string, string>();
  const matMap = new Map<string, string>();
  const pkgMap = new Map<string, string>();
  const refMap = new Map<string, string>();
  const tplMap = new Map<string, string>();
  const noteMap = new Map<string, string>();
  const invMap = new Map<string, string>();
  const smMap = new Map<string, string>();
  const mcMap = new Map<string, string>();

  for (const r of input.apartments) aptMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.machines) macMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.contacts) ctMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.jobs) jobMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.jobPhotos) photoMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.materials) matMap.set(r.id, mapOrKeep(r.id, CANONICAL_MATERIAL_IDS));
  for (const r of input.packages) pkgMap.set(r.id, mapOrKeep(r.id, CANONICAL_PACKAGE_IDS));
  for (const r of input.referrers) refMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.templates) tplMap.set(r.id, mapOrKeep(r.id, CANONICAL_TEMPLATE_IDS));
  for (const r of input.notebook) noteMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.inventory) invMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.stockMovements) smMap.set(r.id, mapOrKeep(r.id));
  for (const r of input.mergeCandidates) mcMap.set(r.id, mapOrKeep(r.id));

  const resolve = (map: Map<string, string>, oldId?: string): string | undefined => {
    if (!oldId) return undefined;
    return map.get(oldId) ?? oldId;
  };

  const stamp = <T extends { updatedAt?: string; deviceId?: string }>(
    row: T,
    wasRemapped: boolean
  ): T & { updatedAt: string; deviceId: string } => ({
    ...row,
    updatedAt: wasRemapped ? nowISO : row.updatedAt || nowISO,
    deviceId: wasRemapped ? deviceId : row.deviceId || deviceId,
  });

  const referrers: Referrer[] = input.referrers.map((r) => {
    const newId = refMap.get(r.id)!;
    return stamp({ ...r, id: newId }, newId !== r.id);
  });

  const materials: Material[] = input.materials.map((m) => {
    const newId = matMap.get(m.id)!;
    return stamp({ ...m, id: newId }, newId !== m.id);
  });

  const packages: ServicePackage[] = input.packages.map((p) => {
    const newId = pkgMap.get(p.id)!;
    const defaultMaterialIds = (p.defaultMaterialIds ?? []).map((mid) => resolve(matMap, mid) ?? mid);
    const changed =
      newId !== p.id ||
      defaultMaterialIds.some((mid, idx) => mid !== (p.defaultMaterialIds ?? [])[idx]);
    return stamp({ ...p, id: newId, defaultMaterialIds }, changed);
  });

  const templates: MessageTemplate[] = input.templates.map((t) => {
    const newId = tplMap.get(t.id)!;
    return stamp({ ...t, id: newId }, newId !== t.id);
  });

  const contacts: Contact[] = input.contacts.map((c) => {
    const newId = ctMap.get(c.id)!;
    const referrerId = resolve(refMap, c.referrerId);
    const changed = newId !== c.id || referrerId !== c.referrerId;
    return stamp({ ...c, id: newId, referrerId }, changed);
  });

  const apartments: Apartment[] = input.apartments.map((a) => {
    const newId = aptMap.get(a.id)!;
    const ownerContactId = resolve(ctMap, a.ownerContactId);
    const currentTenantContactId = resolve(ctMap, a.currentTenantContactId);
    const defaultReferrerId = resolve(refMap, a.defaultReferrerId);
    const occupancyHistory = (a.occupancyHistory ?? []).map((h) => ({
      ...h,
      contactId: resolve(ctMap, h.contactId) ?? h.contactId,
    }));
    const changed =
      newId !== a.id ||
      ownerContactId !== a.ownerContactId ||
      currentTenantContactId !== a.currentTenantContactId ||
      defaultReferrerId !== a.defaultReferrerId;
    return stamp(
      {
        ...a,
        id: newId,
        ownerContactId,
        currentTenantContactId,
        defaultReferrerId,
        occupancyHistory,
      },
      changed
    );
  });

  const machines: Machine[] = input.machines.map((m) => {
    const newId = macMap.get(m.id)!;
    const apartmentId = resolve(aptMap, m.apartmentId) ?? m.apartmentId;
    const changed = newId !== m.id || apartmentId !== m.apartmentId;
    return stamp({ ...m, id: newId, apartmentId }, changed);
  });

  const jobs: Job[] = input.jobs.map((j) => {
    const newId = jobMap.get(j.id)!;
    const apartmentId = resolve(aptMap, j.apartmentId) ?? j.apartmentId;
    const machineId = resolve(macMap, j.machineId);
    const contactId = resolve(ctMap, j.contactId) ?? j.contactId;
    const referrerId = resolve(refMap, j.referrerId);
    const packageId = resolve(pkgMap, j.packageId);
    const items = (j.items ?? []).map((it) => ({
      ...it,
      materialId: resolve(matMap, it.materialId),
    }));
    const changed =
      newId !== j.id ||
      apartmentId !== j.apartmentId ||
      machineId !== j.machineId ||
      contactId !== j.contactId ||
      referrerId !== j.referrerId ||
      packageId !== j.packageId;
    return stamp(
      {
        ...j,
        id: newId,
        apartmentId,
        machineId,
        contactId,
        referrerId,
        packageId,
        items,
      },
      changed
    );
  });

  const jobPhotos: JobPhoto[] = input.jobPhotos.map((p) => {
    const newId = photoMap.get(p.id)!;
    const jobId = resolve(jobMap, p.jobId);
    const machineId = resolve(macMap, p.machineId);
    const apartmentId = resolve(aptMap, p.apartmentId) ?? p.apartmentId;
    const changed =
      newId !== p.id ||
      jobId !== p.jobId ||
      machineId !== p.machineId ||
      apartmentId !== p.apartmentId;
    return stamp({ ...p, id: newId, jobId, machineId, apartmentId }, changed);
  });

  const notebook: NotebookEntry[] = input.notebook.map((n) => {
    const newId = noteMap.get(n.id)!;
    return stamp({ ...n, id: newId }, newId !== n.id);
  });

  const inventory: InventoryItem[] = input.inventory.map((i) => {
    const newId = invMap.get(i.id)!;
    const materialId = resolve(matMap, i.materialId);
    const changed = newId !== i.id || materialId !== i.materialId;
    return stamp({ ...i, id: newId, materialId }, changed);
  });

  const stockMovements: StockMovement[] = input.stockMovements.map((s) => {
    const newId = smMap.get(s.id)!;
    const materialId = resolve(matMap, s.materialId) ?? s.materialId;
    const jobId = resolve(jobMap, s.jobId);
    const changed = newId !== s.id || materialId !== s.materialId || jobId !== s.jobId;
    return stamp({ ...s, id: newId, materialId, jobId }, changed);
  });

  const reminderCycles: ReminderCycle[] = input.reminderCycles.map((rc) => {
    const machineId = resolve(macMap, rc.machineId) ?? rc.machineId;
    const apartmentId = resolve(aptMap, rc.apartmentId) ?? rc.apartmentId;
    const newId = `${machineId}__${rc.coreGroup}`;
    const changed = newId !== rc.id || machineId !== rc.machineId || apartmentId !== rc.apartmentId;
    return stamp({ ...rc, id: newId, machineId, apartmentId }, changed);
  });

  const mergeCandidates: MergeCandidate[] = input.mergeCandidates.map((mc) => {
    const newId = mcMap.get(mc.id)!;
    const apartmentIds = (mc.apartmentIds ?? []).map((aid) => resolve(aptMap, aid) ?? aid);
    const changed =
      newId !== mc.id || apartmentIds.some((aid, idx) => aid !== (mc.apartmentIds ?? [])[idx]);
    return stamp({ ...mc, id: newId, apartmentIds }, changed);
  });

  const dataset: SyncTablesDataset = {
    apartments,
    machines,
    contacts,
    jobs,
    jobPhotos,
    materials,
    packages,
    referrers,
    templates,
    notebook,
    inventory,
    stockMovements,
    stockAudits: (input.stockAudits ?? []).map((a) => stamp({ ...a }, false)),
    purchaseReceipts: (input.purchaseReceipts ?? []).map((r) => stamp({ ...r }, false)),
    materialAliases: (input.materialAliases ?? []).map((a) => stamp({ ...a }, false)),
    machineProducts: (input.machineProducts ?? []).map((p) => stamp({ ...p }, false)),
    aiLearningExamples: (input.aiLearningExamples ?? []).map((e) => stamp({ ...e }, false)),
    aiPeriodicRuns: (input.aiPeriodicRuns ?? []).map((r) => stamp({ ...r }, false)),
    troubleshootingLogs: (input.troubleshootingLogs ?? []).map((t) => stamp({ ...t }, false)),
    bankReceiptFingerprints: (input.bankReceiptFingerprints ?? []).map((b) => stamp({ ...b }, false)),
    dailyBatchSendCounts: (input.dailyBatchSendCounts ?? []).map((d) => stamp({ ...d }, false)),
    reminderCycles,
    mergeCandidates,
    socialGroups: (input.socialGroups ?? []).map((g) => stamp({ ...g }, false)),
    socialPromotions: (input.socialPromotions ?? []).map((p) => stamp({ ...p }, false)),
    socialAssets: (input.socialAssets ?? []).map((a) => stamp({ ...a }, false)),
    socialHolidays: (input.socialHolidays ?? []).map((h) => stamp({ ...h }, false)),
    socialPostHistory: (input.socialPostHistory ?? []).map((h) => stamp({ ...h }, false)),
    inquiries: (input.inquiries ?? []).map((inq) => stamp({ ...inq }, false)),
  };

  // Kiểm tra toàn vẹn khóa ngoại sau chuyển ID
  const danglingReferences = verifyDatasetForeignKeys(dataset);

  return {
    migrated: remappedCount > 0 || needsUuidMigration(input),
    remappedCount,
    dataset,
    danglingReferences,
  };
}

/** Kiểm tra không có khóa ngoại mồ côi sau khi chuyển ID sang UUID */
export function verifyDatasetForeignKeys(ds: SyncTablesDataset): string[] {
  const errors: string[] = [];
  const aptIds = new Set(ds.apartments.map((a) => a.id));
  const macIds = new Set(ds.machines.map((m) => m.id));
  const ctIds = new Set(ds.contacts.map((c) => c.id));
  const jobIds = new Set(ds.jobs.map((j) => j.id));
  const refIds = new Set(ds.referrers.map((r) => r.id));
  const matIds = new Set(ds.materials.map((m) => m.id));

  for (const a of ds.apartments) {
    if (a.ownerContactId && !ctIds.has(a.ownerContactId)) {
      errors.push(`Apartment ${a.id}: missing ownerContactId ${a.ownerContactId}`);
    }
    if (a.currentTenantContactId && !ctIds.has(a.currentTenantContactId)) {
      errors.push(`Apartment ${a.id}: missing currentTenantContactId ${a.currentTenantContactId}`);
    }
    if (a.defaultReferrerId && !refIds.has(a.defaultReferrerId)) {
      errors.push(`Apartment ${a.id}: missing defaultReferrerId ${a.defaultReferrerId}`);
    }
    for (const h of a.occupancyHistory ?? []) {
      if (h.contactId && !ctIds.has(h.contactId)) {
        errors.push(`Apartment ${a.id}: missing occupancyHistory.contactId ${h.contactId}`);
      }
    }
  }
  for (const m of ds.machines) {
    if (!aptIds.has(m.apartmentId)) {
      errors.push(`Machine ${m.id}: missing apartmentId ${m.apartmentId}`);
    }
  }
  for (const c of ds.contacts) {
    if (c.referrerId && !refIds.has(c.referrerId)) {
      errors.push(`Contact ${c.id}: missing referrerId ${c.referrerId}`);
    }
  }
  for (const j of ds.jobs) {
    if (!aptIds.has(j.apartmentId)) errors.push(`Job ${j.id}: missing apartmentId ${j.apartmentId}`);
    if (j.machineId && !macIds.has(j.machineId)) errors.push(`Job ${j.id}: missing machineId ${j.machineId}`);
    if (!ctIds.has(j.contactId)) errors.push(`Job ${j.id}: missing contactId ${j.contactId}`);
    if (j.referrerId && !refIds.has(j.referrerId)) errors.push(`Job ${j.id}: missing referrerId ${j.referrerId}`);
  }
  for (const p of ds.jobPhotos) {
    if (!aptIds.has(p.apartmentId)) errors.push(`JobPhoto ${p.id}: missing apartmentId ${p.apartmentId}`);
    if (p.jobId && !jobIds.has(p.jobId)) errors.push(`JobPhoto ${p.id}: missing jobId ${p.jobId}`);
    if (p.machineId && !macIds.has(p.machineId)) errors.push(`JobPhoto ${p.id}: missing machineId ${p.machineId}`);
  }
  for (const i of ds.inventory) {
    if (i.materialId && !matIds.has(i.materialId)) {
      errors.push(`Inventory ${i.id}: missing materialId ${i.materialId}`);
    }
  }
  for (const s of ds.stockMovements) {
    if (!matIds.has(s.materialId)) errors.push(`StockMovement ${s.id}: missing materialId ${s.materialId}`);
    if (s.jobId && !jobIds.has(s.jobId)) errors.push(`StockMovement ${s.id}: missing jobId ${s.jobId}`);
  }
  for (const rc of ds.reminderCycles) {
    if (!macIds.has(rc.machineId)) errors.push(`ReminderCycle ${rc.id}: missing machineId ${rc.machineId}`);
    if (!aptIds.has(rc.apartmentId)) errors.push(`ReminderCycle ${rc.id}: missing apartmentId ${rc.apartmentId}`);
  }
  for (const mc of ds.mergeCandidates) {
    for (const aid of mc.apartmentIds ?? []) {
      if (!aptIds.has(aid)) errors.push(`MergeCandidate ${mc.id}: missing apartmentId ${aid}`);
    }
  }
  return errors;
}

/** Kiểm tra mọi bản ghi trong tất cả các bảng đều đã có updatedAt (UTC ISO) */
export function findRecordsMissingSyncMeta(ds: SyncTablesDataset): string[] {
  const missing: string[] = [];
  const check = (table: string, rows: Array<{ id: string; updatedAt?: string }>) => {
    for (const r of rows) {
      if (!r.updatedAt || Number.isNaN(Date.parse(r.updatedAt))) {
        missing.push(`${table}:${r.id}`);
      }
    }
  };
  check('apartments', ds.apartments);
  check('machines', ds.machines);
  check('contacts', ds.contacts);
  check('jobs', ds.jobs);
  check('jobPhotos', ds.jobPhotos);
  check('materials', ds.materials);
  check('packages', ds.packages);
  check('referrers', ds.referrers);
  check('templates', ds.templates);
  check('notebook', ds.notebook);
  check('inventory', ds.inventory);
  check('stockMovements', ds.stockMovements);
  if (ds.purchaseReceipts?.length) check('purchaseReceipts', ds.purchaseReceipts);
  if (ds.materialAliases?.length) check('materialAliases', ds.materialAliases);
  if (ds.machineProducts?.length) check('machineProducts', ds.machineProducts);
  if (ds.aiLearningExamples?.length) check('aiLearningExamples', ds.aiLearningExamples);
  if (ds.aiPeriodicRuns?.length) check('aiPeriodicRuns', ds.aiPeriodicRuns);
  if (ds.troubleshootingLogs?.length) check('troubleshootingLogs', ds.troubleshootingLogs);
  if (ds.bankReceiptFingerprints?.length) check('bankReceiptFingerprints', ds.bankReceiptFingerprints);
  if (ds.dailyBatchSendCounts?.length) check('dailyBatchSendCounts', ds.dailyBatchSendCounts);
  check('reminderCycles', ds.reminderCycles);
  check('mergeCandidates', ds.mergeCandidates);
  return missing;
}
