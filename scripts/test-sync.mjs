import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { isUUID, newUUID } from '../src/utils/uuid.ts';
import {
  findRecordsMissingSyncMeta,
  migrateDatasetToUUIDs,
  needsUuidMigration,
  verifyDatasetForeignKeys,
} from '../src/utils/uuidMigration.ts';
import {
  analyzeInitialMerge,
  buildDeviceSnapshot,
  evaluateClockSkew,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';

const SYNC_TABLE_KEYS = [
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
  'reminderCycles',
  'mergeCandidates',
];

function emptyDataset(withDefaults = true) {
  const seedTs = '2020-01-01T00:00:00.000Z';
  return {
    apartments: [],
    machines: [],
    contacts: [],
    jobs: [],
    jobPhotos: [],
    materials: withDefaults
      ? DEFAULT_MATERIALS.map((m) => ({ ...m, updatedAt: seedTs, deviceId: 'seed' }))
      : [],
    packages: withDefaults
      ? DEFAULT_PACKAGES.map((p) => ({ ...p, updatedAt: seedTs, deviceId: 'seed' }))
      : [],
    referrers: [],
    templates: withDefaults
      ? DEFAULT_TEMPLATES.map((t) => ({ ...t, updatedAt: seedTs, deviceId: 'seed' }))
      : [],
    notebook: [],
    inventory: [],
    stockMovements: [],
    reminderCycles: [],
    mergeCandidates: [],
  };
}

/**
 * Mô phỏng Google Drive appDataFolder (device-<id>.json + photo-<id>.jpg)
 */
class MockDriveAppDataStore {
  constructor() {
    this.deviceFiles = new Map(); // filename -> JSON string
    this.photoFiles = new Map(); // photo-<id>.jpg -> Uint8Array
    this.uploadDeviceCalls = 0;
  }

  uploadDeviceSnapshot(deviceId, snapshot) {
    this.uploadDeviceCalls++;
    const name = `device-${deviceId}.json`;
    // Serialize giống thật (JSON roundtrip đảm bảo không có Blob hay non-serializable field)
    this.deviceFiles.set(name, JSON.stringify(snapshot));
  }

  readOtherDeviceSnapshots(myDeviceId) {
    const myName = `device-${myDeviceId}.json`;
    const list = [];
    for (const [name, raw] of this.deviceFiles.entries()) {
      if (name !== myName) {
        list.push(JSON.parse(raw));
      }
    }
    return list;
  }

  hasDeviceFile(deviceId) {
    return this.deviceFiles.has(`device-${deviceId}.json`);
  }

  uploadPhoto(photoId, bytes) {
    this.photoFiles.set(`photo-${photoId}.jpg`, new Uint8Array(bytes));
  }

  downloadPhoto(photoId) {
    const b = this.photoFiles.get(`photo-${photoId}.jpg`);
    return b ? new Uint8Array(b) : null;
  }

  deletePhoto(photoId) {
    this.photoFiles.delete(`photo-${photoId}.jpg`);
  }
}

/**
 * Mô phỏng 1 thiết bị Android độc lập (có DB riêng, hook chống vòng lặp giống Dexie v6, offline queue)
 */
class SimulatedDevice {
  constructor(deviceId, deviceName, drive) {
    this.deviceId = deviceId;
    this.deviceName = deviceName;
    this.drive = drive;
    this.online = true;
    this.pendingPush = false;
    this.applyingRemote = false;
    this.lastSyncedAt = undefined;
    this.syncInitialCompleted = false;
    this.settings = {
      ...DEFAULT_SETTINGS,
      deviceId,
      deviceName,
      apiKey: `SECRET-GEMINI-KEY-${deviceId}`,
      zaloOpenMethodWithPhone: 'C',
      zaloOpenMethodNoPhone: 'E',
      calendarOpenMethod: 'K3',
      calendarHintDismissed: true,
      googleClientId: '1056124721079-cvr28otgk0euq5mq3ago2d7ut8n43878.apps.googleusercontent.com',
      syncEnabled: true,
    };
    this.db = emptyDataset(true);
    this.logs = [];
  }

  /** Ghi bản ghi cục bộ (mô phỏng Dexie hook: tự gắn updatedAt + deviceId và bật pendingPush) */
  putLocal(table, record, nowISO) {
    const stamped = {
      ...record,
      updatedAt: nowISO,
      deviceId: this.deviceId,
    };
    const arr = this.db[table];
    const idx = arr.findIndex((r) => r.id === stamped.id);
    if (idx >= 0) arr[idx] = stamped;
    else arr.push(stamped);

    if (!this.applyingRemote) {
      this.pendingPush = true;
    }
    return stamped;
  }

  /** Xóa mềm cục bộ (tombstone) */
  softDeleteLocal(table, id, nowISO) {
    const arr = this.db[table];
    const existing = arr.find((r) => r.id === id);
    if (!existing) return;
    this.putLocal(table, { ...existing, deleted: true }, nowISO);
  }

  /** Áp dụng dữ liệu nhận từ Drive trong ngữ cảnh chống vòng lặp (KHÔNG đổi updatedAt/deviceId, KHÔNG pendingPush!) */
  applyRemoteWrites(writesByTable, mergedSettings, settingsChanged) {
    this.applyingRemote = true;
    try {
      for (const table of SYNC_TABLE_KEYS) {
        const rows = writesByTable[table];
        if (!rows || rows.length === 0) continue;
        const arr = this.db[table];
        for (const row of rows) {
          const idx = arr.findIndex((r) => r.id === row.id);
          if (idx >= 0) arr[idx] = structuredClone(row);
          else arr.push(structuredClone(row));
        }
      }
      if (settingsChanged && mergedSettings) {
        this.settings = structuredClone(mergedSettings);
      }
    } finally {
      this.applyingRemote = false;
    }
  }

  /** Tải lười 1 ảnh từ Drive khi người dùng mở xem (KHÔNG đổi updatedAt, KHÔNG gây pendingPush) */
  lazyLoadPhoto(photoId) {
    const photo = this.db.jobPhotos.find((p) => p.id === photoId);
    if (!photo) return null;
    if (photo.blob) return photo.blob;
    const bytes = this.drive.downloadPhoto(photoId);
    if (!bytes) return null;
    this.applyingRemote = true;
    try {
      photo.blob = bytes;
      photo.driveUploaded = true;
    } finally {
      this.applyingRemote = false;
    }
    return bytes;
  }

  syncNow(syncISO, { forcePush = false } = {}) {
    if (!this.online) {
      return { ok: false, offline: true, pushed: 0, pulled: 0, conflicts: [] };
    }

    const remoteSnapshots = this.drive.readOtherDeviceSnapshots(this.deviceId);

    // Kiểm tra lần đầu ghép đôi
    if (!this.syncInitialCompleted && remoteSnapshots.length > 0) {
      const analysis = analyzeInitialMerge(this.db, remoteSnapshots);
      if (analysis.needsConfirmation) {
        return {
          ok: false,
          needsConfirmation: true,
          analysis,
          pushed: 0,
          pulled: 0,
          conflicts: [],
        };
      }
    }

    const mergeRes = mergeAllRemoteSnapshots({
      localDataset: this.db,
      localSettings: this.settings,
      localDeviceName: this.deviceName,
      remoteSnapshots,
      lastSyncedAt: this.lastSyncedAt,
    });

    if (mergeRes.totalPulled > 0 || mergeRes.settingsChanged) {
      this.applyRemoteWrites(
        mergeRes.writesByTable,
        mergeRes.mergedSettings,
        mergeRes.settingsChanged
      );
    }

    // Đẩy ảnh mới / xóa ảnh bị xóa mềm
    let photosUploaded = 0;
    for (const photo of this.db.jobPhotos) {
      if (photo.deleted) {
        this.drive.deletePhoto(photo.id);
        continue;
      }
      if (photo.blob && !photo.driveUploaded) {
        this.drive.uploadPhoto(photo.id, photo.blob);
        this.applyingRemote = true;
        try {
          photo.driveUploaded = true;
        } finally {
          this.applyingRemote = false;
        }
        photosUploaded++;
      }
    }

    const hasMyFile = this.drive.hasDeviceFile(this.deviceId);
    const shouldPush = forcePush || this.pendingPush || !hasMyFile || photosUploaded > 0;
    let pushed = 0;

    if (shouldPush) {
      const snap = buildDeviceSnapshot({
        deviceId: this.deviceId,
        deviceName: this.deviceName,
        dataset: this.db,
        settings: this.settings,
        appVersion: 'Chặng 4E',
        exportedAt: syncISO,
      });
      this.drive.uploadDeviceSnapshot(this.deviceId, snap);
      pushed = SYNC_TABLE_KEYS.reduce((s, k) => s + this.db[k].length, 0);
    }

    this.pendingPush = false;
    this.syncInitialCompleted = true;
    this.lastSyncedAt = syncISO;
    this.logs.push({ pushed, pulled: mergeRes.totalPulled, conflicts: mergeRes.conflicts });
    return {
      ok: true,
      pushed,
      pulled: mergeRes.totalPulled,
      photosUploaded,
      conflicts: mergeRes.conflicts,
    };
  }
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

// =========================================================================
// PHẦN 1: CHUYỂN ID SANG UUID & ĐỐI CHIẾU FILE EXCEL THẬT
// =========================================================================
const excelPath = path.resolve('QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
assert.ok(fs.existsSync(excelPath), 'Không tìm thấy file Excel thật để kiểm thử chuyển ID');
const wb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', cellFormula: true, cellDates: false });
const parsedRun1 = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
const parsedRun2 = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

test('1. Nhập Excel mới sinh UUID hợp lệ, 0 trùng ID giữa 2 máy nhập độc lập, 0 thiếu updatedAt', () => {
  const ds1 = {
    ...emptyDataset(true),
    apartments: parsedRun1.apartments,
    machines: parsedRun1.machines,
    contacts: parsedRun1.contacts,
    jobs: parsedRun1.jobs,
    materials: [...emptyDataset(true).materials, ...parsedRun1.newMaterials],
    referrers: parsedRun1.referrers,
    notebook: parsedRun1.notebook,
    inventory: parsedRun1.inventory,
    stockMovements: parsedRun1.stockMovements,
    mergeCandidates: parsedRun1.mergeCandidates,
  };

  assert.equal(needsUuidMigration(ds1), false, 'Dữ liệu mới nhập phải đã là UUID + đủ updatedAt');
  assert.deepEqual(verifyDatasetForeignKeys(ds1), [], 'Không được có khóa ngoại gãy sau nhập Excel');
  assert.deepEqual(findRecordsMissingSyncMeta(ds1), [], 'Không được có bản ghi thiếu updatedAt');

  // Kiểm tra số liệu tài chính Excel chuẩn
  const doneJobs = ds1.jobs.filter((j) => j.status === 'da_xong' && !j.deleted);
  const doneRev = doneJobs.reduce((s, j) => s + j.collectedAmount, 0);
  const doneProfit = doneJobs.reduce((s, j) => s + j.profit, 0);
  assert.equal(doneJobs.length, 92);
  assert.equal(doneRev, 56_810_000);
  assert.equal(doneProfit, 27_341_000);

  // 2 máy nhập Excel độc lập không trùng bất kỳ UUID căn hộ/việc/khách nào
  const ids1 = new Set([
    ...parsedRun1.apartments.map((x) => x.id),
    ...parsedRun1.jobs.map((x) => x.id),
    ...parsedRun1.contacts.map((x) => x.id),
    ...parsedRun1.machines.map((x) => x.id),
  ]);
  const ids2 = [
    ...parsedRun2.apartments.map((x) => x.id),
    ...parsedRun2.jobs.map((x) => x.id),
    ...parsedRun2.contacts.map((x) => x.id),
    ...parsedRun2.machines.map((x) => x.id),
  ];
  const overlaps = ids2.filter((id) => ids1.has(id));
  assert.equal(overlaps.length, 0, '2 lần nhập Excel phải sinh bộ UUID hoàn toàn khác nhau');
});

test('2. Chuyển ID tự tăng/cũ (apt_*, job_*, mac_*, ct_*, photo_*, rc) sang UUID giữ nguyên 100% số liệu & FK', () => {
  // Tạo bộ dữ liệu giả lập DB v5 cũ dùng ID chuỗi tự tăng cũ và thiếu updatedAt
  const oldAptMap = new Map();
  const oldMacMap = new Map();
  const oldCtMap = new Map();
  const oldRefMap = new Map();
  const oldMatMap = new Map();

  const legacyContacts = parsedRun1.contacts.map((c, i) => {
    const oldId = `ct_excel_${i + 1}`;
    oldCtMap.set(c.id, oldId);
    return { ...c, id: oldId, updatedAt: undefined, deviceId: undefined };
  });
  const legacyReferrers = parsedRun1.referrers.map((r, i) => {
    const oldId = `ref_excel_${i + 1}`;
    oldRefMap.set(r.id, oldId);
    return { ...r, id: oldId, updatedAt: undefined, deviceId: undefined };
  });
  for (const c of legacyContacts) {
    if (c.referrerId) c.referrerId = oldRefMap.get(c.referrerId) ?? c.referrerId;
  }

  const legacyApartments = parsedRun1.apartments.map((a, i) => {
    const oldId = `apt_excel_${i + 1}`;
    oldAptMap.set(a.id, oldId);
    return {
      ...a,
      id: oldId,
      ownerContactId: a.ownerContactId ? oldCtMap.get(a.ownerContactId) : undefined,
      currentTenantContactId: a.currentTenantContactId ? oldCtMap.get(a.currentTenantContactId) : undefined,
      defaultReferrerId: a.defaultReferrerId ? oldRefMap.get(a.defaultReferrerId) : undefined,
      occupancyHistory: a.occupancyHistory.map((h) => ({
        ...h,
        contactId: oldCtMap.get(h.contactId) ?? h.contactId,
      })),
      updatedAt: undefined,
      deviceId: undefined,
    };
  });

  const legacyMachines = parsedRun1.machines.map((m, i) => {
    const oldId = `mac_excel_${i + 1}`;
    oldMacMap.set(m.id, oldId);
    return {
      ...m,
      id: oldId,
      apartmentId: oldAptMap.get(m.apartmentId) ?? m.apartmentId,
      updatedAt: undefined,
      deviceId: undefined,
    };
  });

  const legacyNewMats = parsedRun1.newMaterials.map((m, i) => {
    const oldId = `mat_custom_${i + 1}`;
    oldMatMap.set(m.id, oldId);
    return { ...m, id: oldId, updatedAt: undefined, deviceId: undefined };
  });

  const legacyJobs = parsedRun1.jobs.map((j, i) => ({
    ...j,
    id: `job_excel_${i + 1}`,
    apartmentId: oldAptMap.get(j.apartmentId) ?? j.apartmentId,
    machineId: j.machineId ? oldMacMap.get(j.machineId) ?? j.machineId : undefined,
    contactId: oldCtMap.get(j.contactId) ?? j.contactId,
    referrerId: j.referrerId ? oldRefMap.get(j.referrerId) ?? j.referrerId : undefined,
    items: j.items.map((it) => ({
      ...it,
      materialId: it.materialId ? oldMatMap.get(it.materialId) ?? it.materialId : undefined,
    })),
    updatedAt: undefined,
    deviceId: undefined,
  }));

  const sampleJob = legacyJobs[0];
  const sampleMac = legacyMachines[0];
  const legacyPhotos = [
    {
      id: 'photo_1700000001',
      jobId: sampleJob.id,
      machineId: sampleJob.machineId,
      apartmentId: sampleJob.apartmentId,
      category: 'sau_khi_lam',
      capturedAt: '2026-06-01T10:00:00.000Z',
      sizeBytes: 12345,
    },
  ];
  const legacyCycles = [
    {
      id: `${sampleMac.id}__loi_tho`,
      machineId: sampleMac.id,
      apartmentId: sampleMac.apartmentId,
      coreGroup: 'loi_tho',
      dueDate: '2026-10-01',
      status: 'chua_nhac',
    },
  ];
  const legacyMergeCandidates = parsedRun1.mergeCandidates.map((mc, i) => ({
    ...mc,
    id: `mc_excel_${i + 1}`,
    apartmentIds: mc.apartmentIds.map((id) => oldAptMap.get(id) ?? id),
    updatedAt: undefined,
  }));

  const legacyDataset = {
    apartments: legacyApartments,
    machines: legacyMachines,
    contacts: legacyContacts,
    jobs: legacyJobs,
    jobPhotos: legacyPhotos,
    materials: [...DEFAULT_MATERIALS.map((m) => ({ ...m })), ...legacyNewMats],
    packages: DEFAULT_PACKAGES.map((p) => ({ ...p })),
    referrers: legacyReferrers,
    templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
    notebook: parsedRun1.notebook.map((n, i) => ({ ...n, id: `note_${i + 1}`, updatedAt: undefined })),
    inventory: parsedRun1.inventory.map((inv, i) => ({
      ...inv,
      id: `inv_${i + 1}`,
      materialId: inv.materialId ? oldMatMap.get(inv.materialId) ?? inv.materialId : undefined,
      updatedAt: undefined,
    })),
    stockMovements: parsedRun1.stockMovements.map((sm, i) => ({
      ...sm,
      id: `sm_${i + 1}`,
      materialId: oldMatMap.get(sm.materialId) ?? sm.materialId,
      updatedAt: undefined,
    })),
    reminderCycles: legacyCycles,
    mergeCandidates: legacyMergeCandidates,
  };

  assert.equal(needsUuidMigration(legacyDataset), true);
  const res = migrateDatasetToUUIDs(legacyDataset, {
    deviceId: 'dev-migration-test',
    nowISO: '2026-12-12T05:00:00.000Z',
  });

  assert.equal(res.migrated, true);
  assert.deepEqual(res.danglingReferences, [], 'Không được gãy bất kỳ khóa ngoại nào sau chuyển ID');
  assert.equal(needsUuidMigration(res.dataset), false, 'Sau chuyển ID không được còn bản ghi cần chuyển');
  assert.deepEqual(findRecordsMissingSyncMeta(res.dataset), [], 'Mọi bản ghi sau chuyển ID phải có updatedAt');

  // Đối chiếu số lượng bản ghi từng bảng 100% không đổi
  for (const key of SYNC_TABLE_KEYS) {
    assert.equal(
      res.dataset[key].length,
      legacyDataset[key].length,
      `Số bản ghi bảng ${key} thay đổi sau chuyển ID`
    );
  }

  // Kiểm tra tất cả ID nghiệp vụ là UUID, còn danh mục mặc định giữ ID chuẩn
  assert.ok(res.dataset.apartments.every((a) => isUUID(a.id)));
  assert.ok(res.dataset.machines.every((m) => isUUID(m.id)));
  assert.ok(res.dataset.contacts.every((c) => isUUID(c.id)));
  assert.ok(res.dataset.jobs.every((j) => isUUID(j.id)));
  assert.ok(res.dataset.jobPhotos.every((p) => isUUID(p.id)));
  assert.ok(res.dataset.materials.some((m) => m.id === DEFAULT_MATERIALS[0].id));
  assert.ok(res.dataset.packages.some((p) => p.id === DEFAULT_PACKAGES[0].id));
  assert.ok(res.dataset.templates.some((t) => t.id === DEFAULT_TEMPLATES[0].id));

  // ReminderCycle remap đúng `${newMachineId}__loi_tho`
  const migratedCycle = res.dataset.reminderCycles[0];
  assert.equal(migratedCycle.id, `${migratedCycle.machineId}__loi_tho`);
  assert.ok(isUUID(migratedCycle.machineId));
  assert.ok(isUUID(migratedCycle.apartmentId));

  // Đối chiếu tổng tiền sau chuyển ID: 92 việc xong, 56.810.000đ doanh thu, 27.341.000đ lợi nhuận
  const doneAfter = res.dataset.jobs.filter((j) => j.status === 'da_xong');
  assert.equal(doneAfter.length, 92);
  assert.equal(
    doneAfter.reduce((s, j) => s + j.collectedAmount, 0),
    56_810_000
  );
  assert.equal(
    doneAfter.reduce((s, j) => s + j.profit, 0),
    27_341_000
  );
});

// =========================================================================
// PHẦN 2: MÔ PHỎNG ĐỒNG BỘ 2 ĐIỆN THOẠI (A, B, C, D) QUA GOOGLE DRIVE
// =========================================================================
const drive = new MockDriveAppDataStore();
const devA = new SimulatedDevice(newUUID(), 'Máy anh (S20 FE)', drive);
const devB = new SimulatedDevice(newUUID(), 'Máy vợ (Android)', drive);

const sharedAptId = newUUID();
const sharedMacId = newUUID();
const sharedCtId = newUUID();
const sharedJobId = newUUID();

test('3. Thêm căn + việc ở Máy A → đồng bộ → Máy B thấy đúng bản ghi đó', () => {
  const t1 = '2026-12-12T08:00:00.000Z';
  devA.putLocal(
    'contacts',
    { id: sharedCtId, name: 'Khách Test A', phone: '0901234567', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: t1 },
    t1
  );
  devA.putLocal(
    'apartments',
    {
      id: sharedAptId,
      project: 'Rivana',
      unitCode: 'A1.05.02',
      normalizedUnitCode: 'A1.05.02',
      detailAddress: 'A1.05.02 Rivana',
      ownerContactId: sharedCtId,
      occupancyHistory: [{ contactId: sharedCtId, role: 'chu_nha', fromDate: '2026-12-12', isCurrent: true }],
      createdAt: t1,
    },
    t1
  );
  devA.putLocal(
    'machines',
    { id: sharedMacId, apartmentId: sharedAptId, brand: 'Karofi', model: 'KAQ-U95 PRO', createdAt: t1 },
    t1
  );
  devA.putLocal(
    'jobs',
    {
      id: sharedJobId,
      contactDate: '2026-12-12',
      scheduledDate: '2026-12-13',
      scheduledTime: '09:00',
      durationMinutes: 45,
      apartmentId: sharedAptId,
      machineId: sharedMacId,
      contactId: sharedCtId,
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 90000,
      totalRefPrice: 300000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 210000,
      status: 'hen',
      coreGroupsReplaced: ['loi_tho'],
      notes: 'Ghi chú ban đầu từ Máy A',
      createdAt: t1,
    },
    t1
  );

  const resA = devA.syncNow('2026-12-12T08:00:05.000Z');
  assert.equal(resA.ok, true);
  assert.ok(resA.pushed > 0);
  assert.equal(devA.pendingPush, false);

  // Máy B đang trống → tải toàn bộ từ Drive không cần hỏi xác nhận
  const resB = devB.syncNow('2026-12-12T08:01:00.000Z');
  assert.equal(resB.ok, true);
  assert.equal(resB.pulled, 4); // contact + apt + machine + job
  assert.equal(devB.db.jobs.find((j) => j.id === sharedJobId)?.notes, 'Ghi chú ban đầu từ Máy A');
});

test('4. CHỐNG VÒNG LẶP ĐỒNG BỘ: A sửa → B nhận giữ nguyên updatedAt/deviceId, B không đẩy ngược, lặp 3 lần 0 thay đổi', () => {
  // Đảm bảo cả 2 máy đã có file trên Drive
  devB.syncNow('2026-12-12T08:01:05.000Z');

  // Máy A sửa ghi chú việc
  const editTimeA = '2026-12-12T08:10:00.000Z';
  const jobOnA = devA.db.jobs.find((j) => j.id === sharedJobId);
  devA.putLocal('jobs', { ...jobOnA, notes: 'Sửa lần 2 từ Máy A' }, editTimeA);

  const pushA = devA.syncNow('2026-12-12T08:10:05.000Z');
  assert.equal(pushA.ok, true);
  assert.ok(pushA.pushed > 0);

  const uploadsBeforeB = drive.uploadDeviceCalls;

  // Máy B kéo về: KHÔNG được đổi updatedAt/deviceId, KHÔNG được đặt pendingPush, KHÔNG đẩy ngược lên Drive!
  const pullB = devB.syncNow('2026-12-12T08:11:00.000Z');
  assert.equal(pullB.ok, true);
  assert.equal(pullB.pulled, 1);
  assert.equal(pullB.pushed, 0, 'Máy B chỉ nhận từ A, KHÔNG được đẩy ngược lại!');
  assert.equal(devB.pendingPush, false, 'Áp dụng dữ liệu từ xa KHÔNG được bật pendingPush');
  assert.equal(drive.uploadDeviceCalls, uploadsBeforeB, 'Không gọi upload Drive thừa');

  const jobOnB = devB.db.jobs.find((j) => j.id === sharedJobId);
  assert.equal(jobOnB.notes, 'Sửa lần 2 từ Máy A');
  assert.equal(jobOnB.updatedAt, editTimeA, 'B phải giữ nguyên updatedAt gốc của A');
  assert.equal(jobOnB.deviceId, devA.deviceId, 'B phải giữ nguyên deviceId gốc của A');

  // Lặp đồng bộ 3 vòng liên tiếp giữa A và B → 0 gửi, 0 nhận
  for (let round = 1; round <= 3; round++) {
    const rA = devA.syncNow(`2026-12-12T08:12:0${round}.000Z`);
    const rB = devB.syncNow(`2026-12-12T08:13:0${round}.000Z`);
    assert.equal(rA.pushed, 0, `Vòng ${round}: A không được đẩy thừa`);
    assert.equal(rA.pulled, 0, `Vòng ${round}: A không được nhận thừa`);
    assert.equal(rB.pushed, 0, `Vòng ${round}: B không được đẩy thừa`);
    assert.equal(rB.pulled, 0, `Vòng ${round}: B không được nhận thừa`);
  }
});

test('5. Sửa cùng 1 bản ghi ở cả A và B → bản UTC mới hơn thắng, ghi nhật ký xung đột, 2 máy hội tụ', () => {
  // Cả 2 cùng sửa sharedJobId trước khi đồng bộ
  const jobA = devA.db.jobs.find((j) => j.id === sharedJobId);
  const jobB = devB.db.jobs.find((j) => j.id === sharedJobId);

  devA.putLocal('jobs', { ...jobA, notes: 'Sửa ở A lúc 09:00', collectedAmount: 320000 }, '2026-12-12T09:00:00.000Z');
  devB.putLocal('jobs', { ...jobB, notes: 'Sửa ở B lúc 09:05 (MỚI HƠN)', collectedAmount: 350000 }, '2026-12-12T09:05:00.000Z');

  // A đồng bộ trước, rồi B đồng bộ, rồi A đồng bộ lại
  devA.syncNow('2026-12-12T09:06:00.000Z');
  const resB = devB.syncNow('2026-12-12T09:06:30.000Z');
  assert.equal(resB.conflicts.length, 1, 'Phải ghi nhận xung đột khi 2 máy cùng sửa 1 bản ghi');
  assert.equal(devB.db.jobs.find((j) => j.id === sharedJobId).notes, 'Sửa ở B lúc 09:05 (MỚI HƠN)');

  const resA2 = devA.syncNow('2026-12-12T09:07:00.000Z');
  assert.equal(resA2.pulled, 1);
  assert.equal(devA.db.jobs.find((j) => j.id === sharedJobId).notes, 'Sửa ở B lúc 09:05 (MỚI HƠN)');
  assert.equal(devA.db.jobs.find((j) => j.id === sharedJobId).collectedAmount, 350000);
});

test('6. Xóa ở Máy A (tombstone) → đồng bộ → Máy B cũng ẩn/xóa theo', () => {
  const delTime = '2026-12-12T10:00:00.000Z';
  devA.softDeleteLocal('jobs', sharedJobId, delTime);

  devA.syncNow('2026-12-12T10:00:05.000Z');
  const resB = devB.syncNow('2026-12-12T10:01:00.000Z');

  assert.equal(resB.pulled, 1);
  const jobOnB = devB.db.jobs.find((j) => j.id === sharedJobId);
  assert.equal(jobOnB.deleted, true);
  assert.equal(devB.db.jobs.filter((j) => !j.deleted).length, 0);
});

test('7. Offline xếp hàng ở Máy A → có mạng tự đẩy → Máy B nhận được', () => {
  devA.online = false;
  const offlineJobId = newUUID();
  const tOff = '2026-12-12T11:00:00.000Z';
  devA.putLocal(
    'jobs',
    {
      id: offlineJobId,
      contactDate: '2026-12-12',
      apartmentId: sharedAptId,
      machineId: sharedMacId,
      contactId: sharedCtId,
      serviceTypes: ['sua_chua'],
      items: [],
      totalCost: 50000,
      totalRefPrice: 200000,
      collectedAmount: 200000,
      commissionAmount: 0,
      profit: 150000,
      status: 'da_xong',
      executionDate: '2026-12-12',
      coreGroupsReplaced: [],
      notes: 'Tạo lúc mất mạng',
      createdAt: tOff,
    },
    tOff
  );

  const attemptOffline = devA.syncNow('2026-12-12T11:00:10.000Z');
  assert.equal(attemptOffline.ok, false);
  assert.equal(attemptOffline.offline, true);
  assert.equal(devA.pendingPush, true, 'Vẫn giữ hàng chờ pendingPush khi mất mạng');

  // Có mạng lại
  devA.online = true;
  const pushOnline = devA.syncNow('2026-12-12T11:05:00.000Z');
  assert.equal(pushOnline.ok, true);
  assert.equal(devA.pendingPush, false);

  const pullB = devB.syncNow('2026-12-12T11:05:30.000Z');
  assert.equal(pullB.pulled, 1);
  assert.equal(devB.db.jobs.find((j) => j.id === offlineJobId)?.notes, 'Tạo lúc mất mạng');
});

test('8. Máy mới hoàn toàn (Máy C) đăng nhập → tải toàn bộ từ Drive không cần hỏi xác nhận', () => {
  const devC = new SimulatedDevice(newUUID(), 'Máy mới C', drive);
  const resC = devC.syncNow('2026-12-12T12:00:00.000Z');
  assert.equal(resC.ok, true);
  assert.equal(devC.db.apartments.filter((a) => !a.deleted).length, 1);
  assert.equal(devC.db.jobs.filter((j) => !j.deleted).length, 1);
  assert.equal(devC.db.jobs.filter((j) => j.deleted).length, 1);
});

test('9. Tránh nhân đôi: 2 máy cùng nhập Excel riêng → phát hiện cảnh báo đỏ và đề xuất dùng dữ liệu Drive', () => {
  const driveExcel = new MockDriveAppDataStore();
  const phone1 = new SimulatedDevice(newUUID(), 'Điện thoại 1', driveExcel);
  const phone2 = new SimulatedDevice(newUUID(), 'Điện thoại 2', driveExcel);

  // Điện thoại 1 nhập Excel và đồng bộ lên Drive
  phone1.db.apartments = structuredClone(parsedRun1.apartments);
  phone1.db.machines = structuredClone(parsedRun1.machines);
  phone1.db.contacts = structuredClone(parsedRun1.contacts);
  phone1.db.jobs = structuredClone(parsedRun1.jobs);
  phone1.pendingPush = true;
  phone1.syncNow('2026-12-12T13:00:00.000Z');

  // Điện thoại 2 tự nhập Excel riêng (khác UUID nhưng trùng hàng loạt mã căn chuẩn hóa!)
  phone2.db.apartments = structuredClone(parsedRun2.apartments);
  phone2.db.machines = structuredClone(parsedRun2.machines);
  phone2.db.contacts = structuredClone(parsedRun2.contacts);
  phone2.db.jobs = structuredClone(parsedRun2.jobs);

  const resPhone2 = phone2.syncNow('2026-12-12T13:05:00.000Z');
  assert.equal(resPhone2.ok, false);
  assert.equal(resPhone2.needsConfirmation, true);
  assert.equal(
    resPhone2.analysis.suspectedDuplicateExcelImport,
    true,
    'Phải bật cảnh báo đỏ nghi 2 máy cùng nhập Excel riêng'
  );
  assert.ok(
    resPhone2.analysis.overlappingUnitCount >= 50,
    `Số mã căn trùng phải lớn (thực tế: ${resPhone2.analysis.overlappingUnitCount})`
  );
});

test('10. KHÔNG đồng bộ apiKey và cấu hình riêng thiết bị vào device-<id>.json', () => {
  const rawJson = drive.deviceFiles.get(`device-${devA.deviceId}.json`);
  assert.ok(rawJson, 'Phải có file device-<id>.json trên Drive');
  assert.equal(rawJson.includes('SECRET-GEMINI-KEY'), false, 'Tuyệt đối không đẩy apiKey lên Drive');
  assert.equal(rawJson.includes('zaloOpenMethodWithPhone'), false, 'Không đẩy cách mở Zalo riêng máy');
  assert.equal(rawJson.includes('calendarOpenMethod'), false, 'Không đẩy cách mở lịch riêng máy');
  assert.equal(rawJson.includes('calendarHintDismissed'), false, 'Không đẩy gợi ý đã tắt');
  assert.equal(rawJson.includes('googleClientId'), false, 'Không đẩy googleClientId');
});

test('11. Cảnh báo lệch giờ điện thoại so với giờ máy chủ Google (> 2 phút)', () => {
  const serverMs = Date.parse('2026-12-12T14:00:00.000Z');
  const serverDateHeader = new Date(serverMs).toUTCString();

  // Lệch 90 giây -> OK
  const okEval = evaluateClockSkew(serverDateHeader, serverMs + 90_000);
  assert.equal(okEval.hasSkew, false);

  // Lệch 3 phút -> Cảnh báo đúng câu tiếng Việt
  const badEval = evaluateClockSkew(serverDateHeader, serverMs + 3 * 60_000);
  assert.equal(badEval.hasSkew, true);
  assert.equal(badEval.warningMessage, 'Giờ điện thoại không chính xác – bật Ngày giờ tự động');
});

test('12. Ảnh hiện trạng: đẩy file photo-<id>.jpg riêng, metadata không kèm Blob, máy kia tải lười khi mở xem', () => {
  const photoId = newUUID();
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const tPhoto = '2026-12-12T15:00:00.000Z';

  devA.putLocal(
    'jobPhotos',
    {
      id: photoId,
      jobId: sharedJobId,
      machineId: sharedMacId,
      apartmentId: sharedAptId,
      category: 'sau_khi_lam',
      blob: fakeJpeg,
      capturedAt: tPhoto,
      sizeBytes: fakeJpeg.length,
    },
    tPhoto
  );

  const pushA = devA.syncNow('2026-12-12T15:00:05.000Z');
  assert.equal(pushA.photosUploaded, 1);

  // File snapshot JSON không chứa blob
  const rawA = JSON.parse(drive.deviceFiles.get(`device-${devA.deviceId}.json`));
  const snapPhoto = rawA.tables.jobPhotos.find((p) => p.id === photoId);
  assert.ok(snapPhoto);
  assert.equal('blob' in snapPhoto, false, 'Snapshot JSON không được chứa Blob ảnh');

  // Máy B đồng bộ: chỉ nhận metadata (chưa tải Blob)
  devB.syncNow('2026-12-12T15:01:00.000Z');
  const photoOnB = devB.db.jobPhotos.find((p) => p.id === photoId);
  assert.ok(photoOnB);
  assert.equal(photoOnB.blob, undefined, 'Chưa mở xem thì chưa tải Blob');

  // Người dùng mở xem ảnh trên B -> tải lười, KHÔNG bật pendingPush, giữ nguyên updatedAt
  const loadedBytes = devB.lazyLoadPhoto(photoId);
  assert.deepEqual(Array.from(loadedBytes), Array.from(fakeJpeg));
  assert.equal(devB.pendingPush, false);
  assert.equal(photoOnB.updatedAt, tPhoto);
});

test('13. Quét toàn bộ bản ghi trên cả 2 máy: 0 bản ghi thiếu updatedAt sau mọi thao tác', () => {
  assert.deepEqual(findRecordsMissingSyncMeta(devA.db), []);
  assert.deepEqual(findRecordsMissingSyncMeta(devB.db), []);
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Đồng bộ 2 máy (Chặng 4E) đã ĐẠT 100%!`);
