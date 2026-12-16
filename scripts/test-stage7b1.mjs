/**
 * Bộ kiểm thử Chặng 7B.1 – Đồng bộ an toàn (A1, A2, A3)
 * Sử dụng fake-indexeddb + Node ESM hook để chạy REAL Dexie + REAL runSyncNow + REAL syncMerge + REAL paymentEngine.
 * Chạy: node scripts/test-stage7b1.mjs
 */
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Polyfill tối thiểu cho môi trường trình duyệt khi chạy Dexie + syncEngine trong Node
const lsMap = new Map();
const localStorageShim = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => {
    lsMap.set(k, String(v));
  },
  removeItem: (k) => {
    lsMap.delete(k);
  },
  clear: () => lsMap.clear(),
};
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = localStorageShim;
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    localStorage: localStorageShim,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: 'http://localhost/' },
  };
}
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
  });
} else {
  try {
    Object.defineProperty(globalThis.navigator, 'onLine', {
      value: true,
      configurable: true,
    });
  } catch {
    // ignore if non-configurable
  }
}

// Resolver cho import không ghi đuôi .ts/.tsx (như trong src/utils/syncEngine.ts & src/db/database.ts)
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        const candidate = path.resolve(parentDir, specifier + ext);
        if (fs.existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { DEFAULT_SETTINGS } = await import('../src/data/defaultCatalog.ts');
const {
  buildDeviceSnapshot,
  checkRemoteSchemaCompatibility,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
  mergeTableLWW,
} = await import('../src/utils/syncMerge.ts');
const paymentEngine = await import('../src/utils/paymentEngine.ts');
const { SCHEMA_FIXTURE } = await import('./fixtures/schemaFixture.mjs');

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function emptyTables() {
  return {
    apartments: [],
    machines: [],
    contacts: [],
    jobs: [],
    jobPhotos: [],
    materials: [],
    packages: [],
    referrers: [],
    templates: [],
    notebook: [],
    inventory: [],
    stockMovements: [],
    stockAudits: [],
    purchaseReceipts: [],
    materialAliases: [],
    machineProducts: [],
    aiLearningExamples: [],
    aiPeriodicRuns: [],
    troubleshootingLogs: [],
    bankReceiptFingerprints: [],
    dailyBatchSendCounts: [],
    reminderCycles: [],
    mergeCandidates: [],
    socialGroups: [],
    socialPromotions: [],
    socialAssets: [],
    socialHolidays: [],
    socialPostHistory: [],
    inquiries: [],
  };
}

// =========================================================================
// A1 – XÓA TRẮNG 1 Ô KHÔNG BỊ HỒI SINH KHI ĐỒNG BỘ + NÂNG SYNC SCHEMA v8
// =========================================================================
console.log('\n=== A1: Xóa trắng trường lan sang máy 2, không hồi sinh; máy cũ vẫn giữ trường mới; chặn bản v7 ===');
{
  check(
    'CURRENT_SYNC_SCHEMA_VERSION đã nâng lên 8 và khớp SCHEMA_FIXTURE (Dexie giữ v16)',
    CURRENT_SYNC_SCHEMA_VERSION === 8 &&
      SCHEMA_FIXTURE.syncSchemaVersion === 8 &&
      SCHEMA_FIXTURE.dexieVersion === 16,
    `actual=${CURRENT_SYNC_SCHEMA_VERSION}, fixtureSync=${SCHEMA_FIXTURE.syncSchemaVersion}, dexie=${SCHEMA_FIXTURE.dexieVersion}`
  );

  // Máy bản 7 gặp snapshot v8 trên Drive -> BỊ CHẶN & báo "cần cập nhật"
  const v8Snap = {
    schemaVersion: 8,
    deviceId: 'dev-A',
    deviceName: 'S20 FE (mới)',
    exportedAt: '2026-12-16T10:00:00Z',
    tables: emptyTables(),
  };
  const compatOnV7 = checkRemoteSchemaCompatibility([v8Snap], 7);
  check(
    'Máy còn bản v7 gặp Drive v8 -> bị chặn đẩy và báo rõ "cần cập nhật"',
    compatOnV7.compatible === false &&
      compatOnV7.message?.includes('cần cập nhật') &&
      compatOnV7.blockingDevices.length === 1,
    `compat=${JSON.stringify(compatOnV7)}`
  );

  // 2 máy cùng bản v8: Máy A xóa trắng referrerId, notes, packageId trên Job & xóa phone trên Inquiry
  const baseJob = {
    id: 'job-a1',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    serviceTypes: ['thay_loi'],
    items: [],
    packageId: 'pkg_3_loi_tho',
    totalCost: 90000,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    referrerId: 'ref-uyen',
    commissionAmount: 45000,
    profit: 165000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    notes: 'Ghi chú cũ cần xóa',
    createdAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
    deviceId: 'dev-B',
  };
  // Sau JSON.stringify/parse (đúng như file trên Drive), các trường undefined bị bỏ hẳn khỏi object
  const jobEditedOnA = JSON.parse(
    JSON.stringify({
      ...baseJob,
      referrerId: undefined,
      commissionAmount: 0,
      packageId: undefined,
      notes: undefined,
      updatedAt: '2026-12-16T09:00:00Z',
      deviceId: 'dev-A',
    })
  );

  const baseInquiry = {
    id: 'inq-a1',
    customerName: 'Chị Lan',
    phone: '0909123456',
    phoneNormalized: '0909123456',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-10',
    nextFollowUpDate: '2026-12-17',
    notes: 'Hỏi giá máy',
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
    deviceId: 'dev-B',
  };
  const inquiryEditedOnA = JSON.parse(
    JSON.stringify({
      ...baseInquiry,
      phone: undefined,
      phoneNormalized: undefined,
      notes: undefined,
      updatedAt: '2026-12-16T09:05:00Z',
      deviceId: 'dev-A',
    })
  );

  // Chiều 1: Máy B nhận snapshot v8 từ Máy A
  const bReceivesA = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables(), jobs: [baseJob], inquiries: [baseInquiry] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-B' },
    localDeviceName: 'Máy B',
    remoteSnapshots: [
      {
        schemaVersion: CURRENT_SYNC_SCHEMA_VERSION,
        deviceId: 'dev-A',
        deviceName: 'Máy A',
        exportedAt: '2026-12-16T09:10:00Z',
        tables: { ...emptyTables(), jobs: [jobEditedOnA], inquiries: [inquiryEditedOnA] },
      },
    ],
  });
  const mergedJobB = bReceivesA.mergedDataset.jobs[0];
  const mergedInqB = bReceivesA.mergedDataset.inquiries[0];

  // Chiều 2: Máy A nhận lại snapshot v8 cũ từ Máy B (thứ tự ngược lại)
  const aReceivesB = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables(), jobs: [jobEditedOnA], inquiries: [inquiryEditedOnA] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    localDeviceName: 'Máy A',
    remoteSnapshots: [
      {
        schemaVersion: CURRENT_SYNC_SCHEMA_VERSION,
        deviceId: 'dev-B',
        deviceName: 'Máy B',
        exportedAt: '2026-12-10T08:05:00Z',
        tables: { ...emptyTables(), jobs: [baseJob], inquiries: [baseInquiry] },
      },
    ],
  });
  const mergedJobA = aReceivesB.mergedDataset.jobs[0];
  const mergedInqA = aReceivesB.mergedDataset.inquiries[0];

  check(
    'A1 (chiều B nhận A): xóa referrerId, packageId, notes trên Job & phone, notes trên Inquiry lan sạch sang Máy B',
    mergedJobB.referrerId === undefined &&
      mergedJobB.packageId === undefined &&
      mergedJobB.notes === undefined &&
      mergedInqB.phone === undefined &&
      mergedInqB.notes === undefined,
    `jobB=${JSON.stringify({ r: mergedJobB.referrerId, p: mergedJobB.packageId, n: mergedJobB.notes })}, inqB=${JSON.stringify({ ph: mergedInqB.phone, n: mergedInqB.notes })}`
  );
  check(
    'A1 (chiều A nhận B cũ): không hồi sinh referrerId/packageId/notes/phone ở Máy A',
    mergedJobA.referrerId === undefined &&
      mergedJobA.packageId === undefined &&
      mergedJobA.notes === undefined &&
      mergedInqA.phone === undefined &&
      mergedInqA.notes === undefined,
    `jobA=${JSON.stringify({ r: mergedJobA.referrerId, p: mergedJobA.packageId, n: mergedJobA.notes })}`
  );

  // Bảo vệ chiều tương thích: bản ghi từ máy schema cũ hơn (v7) thắng LWW KHÔNG làm rơi trường mới của máy mới (v8)
  const jobNewV8 = {
    ...baseJob,
    id: 'job-compat',
    inspectionFindings: ['Hỏng van áp cao'],
    futureFieldV8: 'giữ-lại',
    updatedAt: '2026-12-16T08:00:00Z',
    deviceId: 'dev-A',
  };
  const jobOldV7 = {
    ...baseJob,
    id: 'job-compat',
    notes: 'Máy cũ v7 sửa ghi chú',
    updatedAt: '2026-12-16T09:00:00Z',
    deviceId: 'dev-Old',
  };
  const compatMerge = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables(), jobs: [jobNewV8] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    localDeviceName: 'Máy mới v8',
    remoteSnapshots: [
      {
        schemaVersion: 7, // máy bản cũ
        deviceId: 'dev-Old',
        deviceName: 'Máy cũ v7',
        exportedAt: '2026-12-16T09:05:00Z',
        tables: { ...emptyTables(), jobs: [jobOldV7] },
      },
    ],
  });
  const compatJob = compatMerge.mergedDataset.jobs[0];
  check(
    'A1 (tương thích máy cũ): bản ghi từ máy v7 sửa mới hơn vẫn KHÔNG làm rơi trường mới (inspectionFindings, futureFieldV8) của máy v8',
    compatJob.notes === 'Máy cũ v7 sửa ghi chú' &&
      compatJob.inspectionFindings?.[0] === 'Hỏng van áp cao' &&
      compatJob.futureFieldV8 === 'giữ-lại',
    JSON.stringify(compatJob)
  );

  // Bản ghi chưa từng có trường -> không sinh trường ma
  const cleanJob = {
    id: 'job-clean',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'da_xong',
    coreGroupsReplaced: [],
    createdAt: '2026-12-16T08:00:00Z',
    updatedAt: '2026-12-16T08:00:00Z',
    deviceId: 'dev-A',
  };
  const noGhost = mergeTableLWW({
    tableName: 'jobs',
    localRows: [cleanJob],
    remoteRows: [{ ...cleanJob, updatedAt: '2026-12-16T08:05:00Z', deviceId: 'dev-B' }],
    remoteDeviceName: 'B',
    localDeviceName: 'A',
    localSchemaVersion: 8,
    remoteSchemaVersion: 8,
  });
  check(
    'A1: bản ghi chưa từng có referrerId/notes sau gộp không sinh trường ma',
    !Object.prototype.hasOwnProperty.call(noGhost.mergedRows[0], 'referrerId') &&
      !Object.prototype.hasOwnProperty.call(noGhost.mergedRows[0], 'notes'),
    JSON.stringify(Object.keys(noGhost.mergedRows[0]))
  );
}

// =========================================================================
// A2 – MÃ LẦN THU CỐ ĐỊNH + MỤC KIỂM TRA TRÙNG LẦN THU (CHỈ ĐỌC)
// =========================================================================
console.log('\n=== A2: Hai máy cùng chuyển đổi việc cũ -> còn đúng 1 lần thu; mục Cần kiểm tra phát hiện đúng ca trùng ===');
{
  const legacyFullJob = {
    id: 'job-excel-500k',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 90000,
    totalRefPrice: 500000,
    collectedAmount: 500000,
    commissionAmount: 0,
    profit: 410000,
    status: 'da_xong',
    executionDate: '2026-12-10',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
  };
  // 2 máy cùng mở sửa việc cũ -> materializeJobPayments
  const payA = paymentEngine.materializeJobPayments(legacyFullJob, {
    deviceId: 'dev-A',
    nowISO: '2026-12-16T08:00:00Z',
  });
  const payB = paymentEngine.materializeJobPayments(legacyFullJob, {
    deviceId: 'dev-B',
    nowISO: '2026-12-16T08:01:00Z',
  });
  const mergedFull = mergeTableLWW({
    tableName: 'jobs',
    localRows: [{ ...legacyFullJob, payments: payA, updatedAt: '2026-12-16T08:00:00Z', deviceId: 'dev-A' }],
    remoteRows: [{ ...legacyFullJob, payments: payB, updatedAt: '2026-12-16T08:01:00Z', deviceId: 'dev-B' }],
    remoteDeviceName: 'B',
    localDeviceName: 'A',
  }).mergedRows[0];

  const raisedPrice = { ...mergedFull, collectedAmount: 900000 };
  check(
    'A2 (materializeJobPayments): 2 máy cùng chuyển đổi việc cũ rồi gộp -> còn đúng 1 lần thu (legacy-pay-<jobId>), tăng giá lên 900k nợ đúng 400k',
    mergedFull.payments?.length === 1 &&
      mergedFull.payments[0].id === `legacy-pay-${legacyFullJob.id}` &&
      paymentEngine.getJobRawPaidTotal(mergedFull) === 500000 &&
      paymentEngine.getJobRemainingDebt(raisedPrice) === 400000,
    `count=${mergedFull.payments?.length}, id=${mergedFull.payments?.[0]?.id}, debt900k=${paymentEngine.getJobRemainingDebt(raisedPrice)}`
  );

  // 2 máy cùng chạy migrateLegacyPartialPaymentJob cho việc thu một phần cũ
  const legacyPartialJob = {
    ...legacyFullJob,
    id: 'job-partial-200k',
    paymentStatus: 'thu_mot_phan',
    paidAmount: 200000,
    paidDate: '2026-12-10',
  };
  const migA = paymentEngine.migrateLegacyPartialPaymentJob(legacyPartialJob, {
    deviceId: 'dev-A',
    nowISO: '2026-12-16T08:00:00Z',
  });
  const migB = paymentEngine.migrateLegacyPartialPaymentJob(legacyPartialJob, {
    deviceId: 'dev-B',
    nowISO: '2026-12-16T08:00:30Z',
  });
  const mergedPartial = mergeTableLWW({
    tableName: 'jobs',
    localRows: [migA.job],
    remoteRows: [migB.job],
    remoteDeviceName: 'B',
    localDeviceName: 'A',
  }).mergedRows[0];
  check(
    'A2 (migrateLegacyPartialPaymentJob): 2 máy cùng chuyển đổi việc thu 1 phần 200k/500k -> còn đúng 1 lần thu, nợ đúng 300k',
    mergedPartial.payments?.length === 1 &&
      paymentEngine.getJobPaidAmount(mergedPartial) === 200000 &&
      paymentEngine.getJobRemainingDebt(mergedPartial) === 300000,
    `count=${mergedPartial.payments?.length}, paid=${paymentEngine.getJobPaidAmount(mergedPartial)}, debt=${paymentEngine.getJobRemainingDebt(mergedPartial)}`
  );

  // Mục kiểm tra "Nghi trùng lần thu tiền" (CHỈ ĐỌC)
  const dupJob = {
    ...legacyFullJob,
    id: 'job-dup-pay',
    payments: [
      { id: 'p1', amount: 250000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: false },
      { id: 'p2', amount: 250000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: false },
    ],
  };
  const validDifferentDate = {
    ...legacyFullJob,
    id: 'job-valid-diff-date',
    payments: [
      { id: 'p3', amount: 250000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: false },
      { id: 'p4', amount: 250000, date: '2026-12-12', method: 'chuyen_khoan', source: 'manual', deleted: false },
    ],
  };
  const validDifferentAmount = {
    ...legacyFullJob,
    id: 'job-valid-diff-amt',
    payments: [
      { id: 'p5', amount: 200000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: false },
      { id: 'p6', amount: 300000, date: '2026-12-10', method: 'chuyen_khoan', source: 'manual', deleted: false },
    ],
  };
  const validOneDeleted = {
    ...legacyFullJob,
    id: 'job-valid-deleted',
    payments: [
      { id: 'p7', amount: 250000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: false },
      { id: 'p8', amount: 250000, date: '2026-12-10', method: 'tien_mat', source: 'manual', deleted: true },
    ],
  };
  const hasDetector = typeof paymentEngine.findJobsWithDuplicatePayments === 'function';
  const dupResults = hasDetector
    ? paymentEngine.findJobsWithDuplicatePayments({
        jobs: [dupJob, validDifferentDate, validDifferentAmount, validOneDeleted],
        apartments: [{ id: 'apt-1', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01' }],
        contacts: [{ id: 'ct-1', name: 'Anh Hùng' }],
      })
    : [];
  check(
    'A2 (Cần kiểm tra): phát hiện đúng 1 việc trùng (cùng ngày + cùng số tiền) và KHÔNG báo sai 3 việc hợp lệ',
    hasDetector &&
      dupResults.length === 1 &&
      dupResults[0].job.id === 'job-dup-pay' &&
      dupResults[0].activePaymentCount === 2 &&
      dupResults[0].rawPaidTotal === 500000,
    `hasDetector=${hasDetector}, count=${dupResults.length}, ids=${dupResults.map((x) => x.job.id).join(',')}`
  );
}

// =========================================================================
// A3 – GHI VIỆC TRONG LÚC ĐANG ĐỒNG BỘ (REAL Dexie + fake-indexeddb + REAL runSyncNow)
// =========================================================================
console.log('\n=== A3: Ghi 1 việc giữa chu kỳ runSyncNow (fake-indexeddb thật) -> không xóa cờ sớm & chu kỳ kế đẩy lên Drive ===');
{
  const { db, ensureInitialized } = await import('../src/db/database.ts');
  const syncEngineMod = await import('../src/utils/syncEngine.ts');

  await ensureInitialized();
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    id: 'main',
    deviceId: 'dev-test-a3',
    deviceName: 'S20 FE Test',
    syncEnabled: true,
    syncEmail: 'test@example.com',
    syncInitialCompleted: true,
    uuidMigratedAt: '2026-12-01T00:00:00Z',
    stage5BackedUpAt: '2026-12-01T00:00:00Z',
    stage5bBackedUpAt: '2026-12-01T00:00:00Z',
    stage6aBackedUpAt: '2026-12-01T00:00:00Z',
    stage6bBackedUpAt: '2026-12-01T00:00:00Z',
    stage6b1BackedUpAt: '2026-12-01T00:00:00Z',
    stage6b2BackedUpAt: '2026-12-01T00:00:00Z',
    stage6c2BackedUpAt: '2026-12-01T00:00:00Z',
    stage6c3BackedUpAt: '2026-12-01T00:00:00Z',
    stage6dBackedUpAt: '2026-12-01T00:00:00Z',
    stage6e1BackedUpAt: '2026-12-01T00:00:00Z',
  });

  const hasOverrides = typeof syncEngineMod.setSyncRuntimeOverridesForTest === 'function';
  if (!hasOverrides) {
    check(
      'A3: syncEngine hỗ trợ tiêm lớp Drive giả để test runSyncNow thật trên fake-indexeddb',
      false,
      'Chưa có setSyncRuntimeOverridesForTest trong syncEngine.ts'
    );
  } else {
    const uploadedSnapshots = [];
    let releaseFirstUpload;
    let firstUploadStarted;
    const firstUploadStartedPromise = new Promise((r) => {
      firstUploadStarted = r;
    });
    const firstUploadGate = new Promise((r) => {
      releaseFirstUpload = r;
    });

    syncEngineMod.setSyncRuntimeOverridesForTest({
      ensureValidAccessToken: async () => 'fake-access-token',
      fetchDriveUserInfo: async () => ({ emailAddress: 'test@example.com' }),
      listAppDataFiles: async () =>
        uploadedSnapshots.length > 0
          ? [{ id: 'file-self', name: 'device-dev-test-a3.json', modifiedTime: new Date().toISOString() }]
          : [],
      downloadDeviceSnapshotFromDrive: async () => null,
      uploadDeviceSnapshotToDrive: async ({ snapshot }) => {
        const hasInitial = (snapshot.tables?.jobs ?? []).some(
          (j) => j.id === '11111111-1111-4111-8111-111111111111'
        );
        if (hasInitial && uploadedSnapshots.length === 0) {
          firstUploadStarted();
          await firstUploadGate;
        }
        uploadedSnapshots.push(JSON.parse(JSON.stringify(snapshot)));
        return { id: 'file-self', name: 'device-dev-test-a3.json', modifiedTime: new Date().toISOString() };
      },
      uploadPhotoBlobToDrive: async ({ photoId }) => ({ id: `ph-${photoId}`, name: `photo-${photoId}.jpg` }),
      deleteDriveFile: async () => {},
      skipAutoDailyBackup: true,
    });

    await syncEngineMod.initSyncEngine();
    // Chờ startup sync (nếu đang chạy) xong hẳn rồi mới bắt đầu kịch bản A3
    await new Promise((r) => setTimeout(r, 40));
    uploadedSnapshots.length = 0;

    const initialJobId = '11111111-1111-4111-8111-111111111111';
    const midSyncJobId = '22222222-2222-4222-8222-222222222222';
    const aptId = '33333333-3333-4333-8333-333333333333';
    const ctId = '44444444-4444-4444-8444-444444444444';

    // Thêm 1 việc ban đầu để có dữ liệu đẩy lần 1
    await db.jobs.put({
      id: initialJobId,
      apartmentId: aptId,
      contactId: ctId,
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 0,
      totalRefPrice: 300000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 300000,
      status: 'da_xong',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-12-16T08:00:00Z',
      updatedAt: '2026-12-16T08:00:00Z',
    });

    const firstSyncPromise = syncEngineMod.runSyncNow({ reason: 'manual', forcePush: true });
    await firstUploadStartedPromise;

    // GIỮA LÚC CHU KỲ 1 ĐANG UPLOAD LÊN DRIVE: người dùng lưu thêm 1 việc mới vào Dexie thật!
    await db.jobs.put({
      id: midSyncJobId,
      apartmentId: aptId,
      contactId: ctId,
      serviceTypes: ['sua_chua'],
      items: [],
      totalCost: 0,
      totalRefPrice: 200000,
      collectedAmount: 200000,
      commissionAmount: 0,
      profit: 200000,
      status: 'da_xong',
      coreGroupsReplaced: [],
      createdAt: '2026-12-16T08:01:00Z',
      updatedAt: '2026-12-16T08:01:00Z',
    });

    // Mô phỏng debounce gọi runSyncNow lúc đang sync
    await syncEngineMod.runSyncNow({ reason: 'auto_debounce' });

    // Mở chốt cho upload lần 1 kết thúc
    releaseFirstUpload();
    await firstSyncPromise;

    // Chờ chu kỳ chạy lại tự động hoàn tất (tối đa 500ms)
    for (let i = 0; i < 25; i++) {
      if (uploadedSnapshots.length >= 2 && !syncEngineMod.getSyncEngineState().pendingPush) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    const snap1JobIds = (uploadedSnapshots[0]?.tables?.jobs ?? []).map((j) => j.id);
    const snap2JobIds = (uploadedSnapshots[1]?.tables?.jobs ?? []).map((j) => j.id);
    const finalState = syncEngineMod.getSyncEngineState();

    check(
      'A3: ghi việc mới giữa lúc upload lần 1 -> không rơi việc, tự chạy chu kỳ kế đẩy việc mới lên Drive và sau đó mới xóa cờ pendingPush',
      uploadedSnapshots.length === 2 &&
        snap1JobIds.includes(initialJobId) &&
        !snap1JobIds.includes(midSyncJobId) &&
        snap2JobIds.includes(midSyncJobId) &&
        finalState.pendingPush === false,
      `uploads=${uploadedSnapshots.length}, snap1=${JSON.stringify(snap1JobIds)}, snap2=${JSON.stringify(snap2JobIds)}, pendingPush=${finalState.pendingPush}`
    );

    // Chạy thêm 1 lần KHÔNG có ghi mới -> cờ pendingPush được xóa sạch và không lặp
    const countBeforeIdle = uploadedSnapshots.length;
    await syncEngineMod.runSyncNow({ reason: 'manual' });
    await new Promise((r) => setTimeout(r, 50));
    check(
      'A3: khi không có ghi mới trong chu kỳ -> pendingPush = false và không đẩy thừa / không lặp vô hạn',
      uploadedSnapshots.length === countBeforeIdle &&
        syncEngineMod.getSyncEngineState().pendingPush === false,
      `uploads=${uploadedSnapshots.length}, pendingPush=${syncEngineMod.getSyncEngineState().pendingPush}`
    );

    syncEngineMod.setSyncRuntimeOverridesForTest(null);
  }
}

console.log(`\nKẾT QUẢ KIỂM THỬ CHẶNG 7B.1: ${passed} ĐẠT / ${failed} LỖI`);
if (failed > 0) process.exit(1);
