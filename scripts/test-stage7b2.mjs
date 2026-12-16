/**
 * Bộ kiểm thử Chặng 7B.2 – Sao lưu, Khôi phục, Nhập Excel, Cập nhật app (A4, A5, A7, A8, A9)
 * 100% kiểm hành vi thật với fake-indexeddb + Dexie thật (KHÔNG tìm chuỗi trong mã nguồn).
 * Chạy: node scripts/test-stage7b2.mjs
 */
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Dexie from 'dexie';
import XLSX from 'xlsx';

// Polyfill tối thiểu cho môi trường trình duyệt khi chạy Dexie/backup/sync trong Node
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
let downloadedFiles = [];
globalThis.URL.createObjectURL = () => 'blob:fake-url';
globalThis.URL.revokeObjectURL = () => {};
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: () => ({
    href: '',
    download: '',
    click() {
      downloadedFiles.push(this.download);
    },
  }),
  body: {
    appendChild() {},
    removeChild() {},
  },
};
try {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
  });
} catch {
  // ignore
}

// Resolver cho import không ghi đuôi .ts/.tsx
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

const dbMod = await import('../src/db/database.ts');
const { db, ensureInitialized, SYNCED_TABLE_NAMES } = dbMod;
const { DEFAULT_MATERIALS, DEFAULT_SETTINGS } = await import('../src/data/defaultCatalog.ts');
const uuidRunnerMod = await import('../src/utils/uuidMigrationRunner.ts');
const backupMod = await import('../src/utils/backup.ts');
const importMod = await import('../src/utils/importPersistence.ts');
const quickFormHelperMod = await import('../src/utils/quickJobFormHelper.ts');
const invActionsMod = await import('../src/utils/inventoryActions.ts');
const { computeInventorySnapshot } = await import('../src/utils/inventoryEngine.ts');
const { parseExcelWorkbook } = await import('../src/utils/excelImporter.ts');
const { CURRENT_SYNC_SCHEMA_VERSION } = await import('../src/utils/syncMerge.ts');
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

await ensureInitialized();

// Xác nhận ràng buộc chung: KHÔNG đổi Dexie (v16), KHÔNG đổi sync (v8)
console.log('\n=== RÀNG BUỘC CHUNG: GIỮ DEXIE v16 & SYNC v8 ===');
check(
  'Dexie giữ nguyên v16 và CURRENT_SYNC_SCHEMA_VERSION giữ nguyên v8',
  db.verno === 16 &&
    SCHEMA_FIXTURE.dexieVersion === 16 &&
    CURRENT_SYNC_SCHEMA_VERSION === 8 &&
    SCHEMA_FIXTURE.syncSchemaVersion === 8,
  `verno=${db.verno}, sync=${CURRENT_SYNC_SCHEMA_VERSION}`
);

// =========================================================================
// A4 – SAO LƯU NÂNG CẤP KHÔNG ĐƯỢC GHI CỜ KHI THẤT BẠI / CHƯA BẤM
// =========================================================================
console.log('\n=== A4: Sao lưu nâng cấp — Drive lỗi không ghi cờ; Drive OK ghi cờ; Không Drive không tải ngầm & hiện thanh nhắc ===');
{
  // Chuẩn bị dữ liệu 1 căn + 1 việc đã có UUID nhưng chưa có cờ stage6e1BackedUpAt
  const aptId = 'a4000001-0000-4000-8000-000000000001';
  const ctId = 'a4000002-0000-4000-8000-000000000002';
  const jobId = 'a4000003-0000-4000-8000-000000000003';
  await db.apartments.put({
    id: aptId,
    project: 'Rivana',
    unitCode: 'A1.01.01',
    normalizedUnitCode: 'A1.01.01',
    detailAddress: 'A1.01.01',
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.contacts.put({
    id: ctId,
    name: 'Khách A4',
    source: 'khac',
    role: 'chu_nha',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.jobs.put({
    id: jobId,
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
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });

  const resetBackupFlags = async (syncEnabled) => {
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      id: 'main',
      deviceId: 'dev-a4',
      syncEnabled,
      uuidMigratedAt: '2026-12-01T00:00:00Z',
      stage5BackedUpAt: undefined,
      stage5bBackedUpAt: undefined,
      stage6aBackedUpAt: undefined,
      stage6bBackedUpAt: undefined,
      stage6b1BackedUpAt: undefined,
      stage6b2BackedUpAt: undefined,
      stage6c2BackedUpAt: undefined,
      stage6c3BackedUpAt: undefined,
      stage6dBackedUpAt: undefined,
      stage6e1BackedUpAt: undefined,
    });
  };

  // A4.1: Không bật Drive -> KHÔNG tải file ngầm, KHÔNG ghi cờ, báo cần nhắc người dùng bấm
  downloadedFiles = [];
  await resetBackupFlags(false);
  const resNoDrive = await uuidRunnerMod.ensureUuidMigrationOnDevice({
    autoDownloadBackup: true,
    driveBackupFn: async () => ({ ok: false, reason: 'sync_disabled' }),
  });
  const setAfterNoDrive = await db.settings.get('main');
  check(
    'A4.1: Chưa bật Drive -> KHÔNG tải file ngầm, KHÔNG ghi cờ stage6e1BackedUpAt và báo needsManualBackup = true',
    downloadedFiles.length === 0 &&
      !setAfterNoDrive?.stage6e1BackedUpAt &&
      resNoDrive.needsManualBackup === true,
    `downloads=${downloadedFiles.length}, flag=${setAfterNoDrive?.stage6e1BackedUpAt}, needsManual=${resNoDrive.needsManualBackup}`
  );

  // A4.2: Có bật Drive nhưng Drive upload báo lỗi -> KHÔNG ghi cờ, vẫn báo needsManualBackup = true
  downloadedFiles = [];
  await resetBackupFlags(true);
  const resDriveFail = await uuidRunnerMod.ensureUuidMigrationOnDevice({
    autoDownloadBackup: true,
    driveBackupFn: async () => ({ ok: false, reason: 'network_error' }),
  });
  const setAfterDriveFail = await db.settings.get('main');
  check(
    'A4.2: Drive giả báo lỗi -> KHÔNG ghi cờ stage6e1BackedUpAt và vẫn giữ thanh nhắc (needsManualBackup = true)',
    !setAfterDriveFail?.stage6e1BackedUpAt &&
      resDriveFail.backupTriggered === false &&
      resDriveFail.needsManualBackup === true,
    `flag=${setAfterDriveFail?.stage6e1BackedUpAt}, triggered=${resDriveFail.backupTriggered}, needsManual=${resDriveFail.needsManualBackup}`
  );

  // A4.3: Có bật Drive và Drive upload thành công -> GHI cờ & tắt thanh nhắc
  await resetBackupFlags(true);
  const resDriveOk = await uuidRunnerMod.ensureUuidMigrationOnDevice({
    autoDownloadBackup: true,
    driveBackupFn: async () => ({ ok: true, uploadedAt: '2026-12-16T10:00:00Z' }),
  });
  const setAfterDriveOk = await db.settings.get('main');
  check(
    'A4.3: Drive giả thành công -> GHI cờ stage6e1BackedUpAt và needsManualBackup = false',
    Boolean(setAfterDriveOk?.stage6e1BackedUpAt) &&
      resDriveOk.backupTriggered === true &&
      resDriveOk.needsManualBackup === false,
    `flag=${setAfterDriveOk?.stage6e1BackedUpAt}, triggered=${resDriveOk.backupTriggered}, needsManual=${resDriveOk.needsManualBackup}`
  );

  // A4.4: Người dùng bấm nút "Sao lưu ngay" trên thanh nhắc -> hoàn tất tải thì GHI cờ, thanh nhắc tắt
  await resetBackupFlags(false);
  const hasCompleteFn = typeof uuidRunnerMod.markUpgradeBackupCompleted === 'function';
  if (hasCompleteFn) {
    await uuidRunnerMod.markUpgradeBackupCompleted('2026-12-16T10:05:00Z');
  }
  const setAfterManual = await db.settings.get('main');
  const checkAfterManual = await uuidRunnerMod.ensureUuidMigrationOnDevice({
    autoDownloadBackup: true,
    driveBackupFn: async () => ({ ok: false }),
  });
  check(
    'A4.4: Sau khi người dùng bấm Sao lưu ngay thành công -> cờ được ghi & thanh nhắc biến mất',
    hasCompleteFn &&
      Boolean(setAfterManual?.stage6e1BackedUpAt) &&
      checkAfterManual.needsManualBackup === false,
    `hasCompleteFn=${hasCompleteFn}, flag=${setAfterManual?.stage6e1BackedUpAt}, needsManual=${checkAfterManual.needsManualBackup}`
  );
}

// =========================================================================
// A5 – LƯU VIỆC & XÓA VIỆC NẰM TRONG 1 GIAO DỊCH ATOMIC
// =========================================================================
console.log('\n=== A5: Lưu 1 việc & Xóa việc nằm trong 1 db.transaction (lỗi giữa chừng phải rollback 100%) ===');
{
  let jobPersistMod = null;
  try {
    jobPersistMod = await import('../src/utils/jobPersistence.ts');
  } catch {
    jobPersistMod = null;
  }

  const aptId = 'a5000001-0000-4000-8000-000000000001';
  const macId = 'a5000002-0000-4000-8000-000000000002';
  const ctId = 'a5000003-0000-4000-8000-000000000003';
  const inqId = 'a5000004-0000-4000-8000-000000000004';
  const matId = DEFAULT_MATERIALS[0].id;
  const cycleId = `${macId}__loi_tho`;

  await db.apartments.put({
    id: aptId,
    project: 'Rivana',
    unitCode: 'B2.12.04',
    normalizedUnitCode: 'B2.12.04',
    detailAddress: 'B2.12.04',
    ownerContactId: ctId,
    occupancyHistory: [{ contactId: ctId, role: 'chu_nha', isCurrent: true }],
    manualTags: ['tiem_nang_mua_may'],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.machines.put({
    id: macId,
    apartmentId: aptId,
    brand: 'Karofi',
    model: 'U95',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.contacts.put({
    id: ctId,
    name: 'Anh Bình A5',
    phone: '0909888777',
    source: 'zalo_tu_nhan',
    role: 'chu_nha',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.inquiries.put({
    id: inqId,
    customerName: 'Anh Bình A5',
    phone: '0909888777',
    phoneNormalized: '0909888777',
    interestType: 'thay_loi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-10',
    nextFollowUpDate: '2026-12-17',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  });
  await db.reminderCycles.put({
    id: cycleId,
    machineId: macId,
    apartmentId: aptId,
    coreGroup: 'loi_tho',
    forDueDate: '2026-12-16',
    remindCount: 1,
    firstRemindedAt: '2026-12-14',
    lastRemindedAt: '2026-12-14',
    updatedAt: '2026-12-14T00:00:00Z',
    deleted: false,
  });

  if (!jobPersistMod || typeof jobPersistMod.saveQuickJobAtomically !== 'function') {
    check(
      'A5: Có hàm saveQuickJobAtomically gói toàn bộ Lưu việc vào 1 db.transaction',
      false,
      'Chưa có src/utils/jobPersistence.ts / saveQuickJobAtomically'
    );
  } else {
    const jobFailId = 'a5000010-0000-4000-8000-000000000010';
    const baseRecordParams = {
      jobId: jobFailId,
      contactDate: '2026-12-16',
      scheduledDate: '2026-12-16',
      scheduledTime: '09:00',
      effectiveDurationMinutes: 45,
      executionDate: '2026-12-16',
      apartmentId: aptId,
      machineId: macId,
      contactId: ctId,
      serviceTypes: ['thay_loi', 'lap_dat'],
      items: [
        {
          materialId: matId,
          name: DEFAULT_MATERIALS[0].name,
          group: 'loi_tho',
          quantity: 1,
          importPrice: DEFAULT_MATERIALS[0].importPrice,
          refPrice: DEFAULT_MATERIALS[0].refPrice,
        },
      ],
      selectedPackageId: '',
      soldMachineProductId: '',
      sourceGroupId: '',
      sourceGroupName: '',
      costTouched: false,
      totalCost: DEFAULT_MATERIALS[0].importPrice,
      itemsRefSum: DEFAULT_MATERIALS[0].refPrice,
      collectedNum: 300000,
      paymentEntries: [],
      tdsLegacyUncertainPoint: false,
      symptoms: [],
      actualCause: 'Nghẹt lõi số 1',
      inspectionFindings: ['Lõi số 1 bẩn'],
      suggestedMaterialIds: [],
      warrantyText: '',
      referrerId: '',
      effectiveCommission: 0,
      profit: 300000 - DEFAULT_MATERIALS[0].importPrice,
      status: 'da_xong',
      coreGroups: ['loi_tho'],
      notes: 'Test atomic',
      nowISO: '2026-12-16T09:00:00Z',
    };

    // A5.1: Tiêm lỗi ngay bước ghi kho -> toàn bộ transaction phải ROLLBACK!
    let threwOnStockError = false;
    try {
      await jobPersistMod.saveQuickJobAtomically({
        aptMode: 'existing',
        recordParams: baseRecordParams,
        convertInquiryId: inqId,
        jobLabelForStock: 'B2.12.04',
        _injectFaultAtStepForTest: 'before_stock_write',
      });
    } catch {
      threwOnStockError = true;
    }

    const jobAfterRollback = await db.jobs.get(jobFailId);
    const inqAfterRollback = await db.inquiries.get(inqId);
    const cycleAfterRollback = await db.reminderCycles.get(cycleId);
    const aptAfterRollback = await db.apartments.get(aptId);
    const movesAfterRollback = await db.stockMovements.where('jobId').equals(jobFailId).toArray();
    const troubleAfterRollback = await db.troubleshootingLogs.where('jobId').equals(jobFailId).toArray();

    check(
      'A5.1: Tiêm lỗi ở bước ghi kho -> ROLLBACK 100%: việc KHÔNG được lưu, khách hỏi giá/nhắc/nhãn/Sổ sự cố/kho nguyên trạng',
      threwOnStockError &&
        !jobAfterRollback &&
        inqAfterRollback?.status === 'moi_hoi' &&
        cycleAfterRollback?.deleted === false &&
        aptAfterRollback?.manualTags?.includes('tiem_nang_mua_may') &&
        movesAfterRollback.length === 0 &&
        troubleAfterRollback.length === 0,
      `threw=${threwOnStockError}, job=${Boolean(jobAfterRollback)}, inq=${inqAfterRollback?.status}, cycleDel=${cycleAfterRollback?.deleted}, moves=${movesAfterRollback.length}`
    );

    // A5.2: Luồng bình thường -> lưu đủ tất cả bảng & bản ghi Job khớp từng trường với buildQuickJobRecord + kích hoạt localMutationListener
    let mutationHits = 0;
    dbMod.setLocalMutationListener(() => {
      mutationHits += 1;
    });
    const jobOkId = 'a5000011-0000-4000-8000-000000000011';
    const okParams = { ...baseRecordParams, jobId: jobOkId };
    const expectedJob = quickFormHelperMod.buildQuickJobRecord(okParams);
    const savedRes = await jobPersistMod.saveQuickJobAtomically({
      aptMode: 'existing',
      recordParams: okParams,
      convertInquiryId: inqId,
      jobLabelForStock: 'B2.12.04',
    });
    dbMod.setLocalMutationListener(null);

    const savedJobInDb = await db.jobs.get(jobOkId);
    const inqAfterOk = await db.inquiries.get(inqId);
    const cycleAfterOk = await db.reminderCycles.get(cycleId);
    const aptAfterOk = await db.apartments.get(aptId);
    const movesAfterOk = await db.stockMovements.where('jobId').equals(jobOkId).toArray();

    // So sánh các trường nghiệp vụ giữa savedJobInDb và expectedJob (bỏ qua updatedAt/deviceId/inventoryTracked do hook/kho gắn)
    const fieldsMatch =
      savedJobInDb?.apartmentId === expectedJob.apartmentId &&
      savedJobInDb?.machineId === expectedJob.machineId &&
      savedJobInDb?.collectedAmount === expectedJob.collectedAmount &&
      savedJobInDb?.totalCost === expectedJob.totalCost &&
      savedJobInDb?.profit === expectedJob.profit &&
      savedJobInDb?.status === expectedJob.status &&
      savedJobInDb?.actualCause === expectedJob.actualCause &&
      JSON.stringify(savedJobInDb?.inspectionFindings) === JSON.stringify(expectedJob.inspectionFindings) &&
      JSON.stringify(savedJobInDb?.items) === JSON.stringify(expectedJob.items);

    check(
      'A5.2: Luồng Lưu bình thường ghi đủ việc/kho/khách hỏi giá/nhắc/nhãn/Sổ sự cố trong 1 giao dịch, khớp từng trường với buildQuickJobRecord & tăng localMutation',
      Boolean(savedRes.jobRecord) &&
        fieldsMatch &&
        savedJobInDb?.inventoryTracked === true &&
        inqAfterOk?.status === 'da_chot' &&
        cycleAfterOk?.deleted === true &&
        !aptAfterOk?.manualTags?.includes('tiem_nang_mua_may') &&
        movesAfterOk.length === 1 &&
        movesAfterOk[0].type === 'xuat' &&
        mutationHits > 0,
      `fieldsMatch=${fieldsMatch}, tracked=${savedJobInDb?.inventoryTracked}, inq=${inqAfterOk?.status}, moves=${movesAfterOk.length}, mutHits=${mutationHits}`
    );

    // A5.3: Hủy/xóa việc Đã xong bằng softDeleteJobWithStockRefund -> hoàn kho đúng 1 lần (và rollback nếu lỗi)
    await invActionsMod.softDeleteJobWithStockRefund(jobOkId);
    await invActionsMod.softDeleteJobWithStockRefund(jobOkId); // gọi lặp lại không hoàn kho lần 2
    const movesAfterDelete = await db.stockMovements.where('jobId').equals(jobOkId).toArray();
    const xuatCount = movesAfterDelete.filter((m) => m.type === 'xuat').length;
    const hoanCount = movesAfterDelete.filter((m) => m.type === 'hoan').length;
    check(
      'A5.3: Xóa việc Đã xong hoàn kho đúng 1 lần (gọi lại không hoàn lần 2)',
      xuatCount === 1 && hoanCount === 1,
      `xuat=${xuatCount}, hoan=${hoanCount}`
    );
  }
}

// =========================================================================
// A7 – HÀM KIỂM TRA FORM CÓ DỮ LIỆU CHƯA LƯU & XỬ LÝ VERSIONCHANGE INDEXEDDB
// =========================================================================
console.log('\n=== A7: Kiểm tra nháp Form việc chưa lưu & xử lý versionchange IndexedDB ===');
{
  const hasDraftFn = typeof quickFormHelperMod.hasUnsavedQuickJobDraft === 'function';
  const emptyNew = hasDraftFn
    ? quickFormHelperMod.hasUnsavedQuickJobDraft({
        isEditing: false,
        aptMode: 'existing',
        selectedAptId: '',
        newUnitCode: '',
        newCustomerName: '',
        newPhone: '',
        newDetailAddr: '',
        itemsCount: 0,
        collectedInput: '',
        notes: '',
        actualCause: '',
        inspectionFindingsCount: 0,
        tdsFeedInput: '',
        tdsAfterRoInput: '',
        tdsAfterFunctionalInput: '',
        hasModifiedExisting: false,
      })
    : true;
  const typedNew = hasDraftFn
    ? quickFormHelperMod.hasUnsavedQuickJobDraft({
        isEditing: false,
        aptMode: 'existing',
        selectedAptId: 'apt-1',
        newUnitCode: '',
        newCustomerName: '',
        newPhone: '',
        newDetailAddr: '',
        itemsCount: 0,
        collectedInput: '',
        notes: '',
        actualCause: '',
        inspectionFindingsCount: 0,
        tdsFeedInput: '',
        tdsAfterRoInput: '',
        tdsAfterFunctionalInput: '',
        hasModifiedExisting: false,
      })
    : false;
  const editUntouched = hasDraftFn
    ? quickFormHelperMod.hasUnsavedQuickJobDraft({
        isEditing: true,
        aptMode: 'existing',
        selectedAptId: 'apt-1',
        newUnitCode: '',
        newCustomerName: '',
        newPhone: '',
        newDetailAddr: '',
        itemsCount: 1,
        collectedInput: '300000',
        notes: 'abc',
        actualCause: '',
        inspectionFindingsCount: 0,
        tdsFeedInput: '',
        tdsAfterRoInput: '',
        tdsAfterFunctionalInput: '',
        hasModifiedExisting: false,
      })
    : true;
  const editModified = hasDraftFn
    ? quickFormHelperMod.hasUnsavedQuickJobDraft({
        isEditing: true,
        aptMode: 'existing',
        selectedAptId: 'apt-1',
        newUnitCode: '',
        newCustomerName: '',
        newPhone: '',
        newDetailAddr: '',
        itemsCount: 1,
        collectedInput: '350000',
        notes: 'abc',
        actualCause: '',
        inspectionFindingsCount: 0,
        tdsFeedInput: '',
        tdsAfterRoInput: '',
        tdsAfterFunctionalInput: '',
        hasModifiedExisting: true,
      })
    : false;

  check(
    'A7.1: hasUnsavedQuickJobDraft đúng cho form trống (false), form mới đã nhập (true), form sửa chưa đụng (false), form sửa đã đổi (true)',
    hasDraftFn &&
      emptyNew === false &&
      typedNew === true &&
      editUntouched === false &&
      editModified === true,
    `hasFn=${hasDraftFn}, emptyNew=${emptyNew}, typedNew=${typedNew}, editUntouched=${editUntouched}, editModified=${editModified}`
  );

  // A7.2: Tái hiện hành vi versionchange thật trên fake-indexeddb (2 kết nối Dexie, tab 2 nâng v1 -> v2)
  const testDbName = 'TestVersionChange7B2_' + Date.now();
  const oldTabDb = new Dexie(testDbName);
  oldTabDb.version(1).stores({ items: 'id' });
  await oldTabDb.open();
  await oldTabDb.table('items').put({ id: 'x1' });

  let vcNotified = false;
  const hasAttachHelper = typeof dbMod.attachVersionChangeReloadGuard === 'function';
  if (hasAttachHelper) {
    dbMod.attachVersionChangeReloadGuard(oldTabDb, () => {
      vcNotified = true;
    });
  }

  // Tab 2 mở cùng DB ở version cao hơn (v2) -> bắn versionchange sang oldTabDb!
  const newTabDb = new Dexie(testDbName);
  newTabDb.version(2).stores({ items: 'id, name', extra: 'id' });
  await newTabDb.open();

  const oldDbClosedOnUpgrade = oldTabDb.isOpen() === false;
  newTabDb.close();
  await Dexie.delete(testDbName);

  check(
    'A7.2: Tái hiện versionchange thật (tab cũ bị đóng kết nối khi tab mới nâng DB) & attachVersionChangeReloadGuard bật cờ nhắc tải lại app',
    hasAttachHelper && vcNotified === true && oldDbClosedOnUpgrade === true,
    `hasAttach=${hasAttachHelper}, vcNotified=${vcNotified}, oldDbClosed=${oldDbClosedOnUpgrade}`
  );
}

// =========================================================================
// A8 – XÓA HẾT RỒI NHẬP LẠI EXCEL XÓA SẠCH MỌI BẢNG DỮ LIỆU, GIỮ CẤU HÌNH, CHẶN KHI ĐỒNG BỘ BẬT
// =========================================================================
console.log('\n=== A8: Xóa hết & nhập lại Excel — chặn khi bật đồng bộ; xóa sạch mọi bảng dữ liệu, giữ settings; nhập lần 2 không nhân đôi ===');
{
  const excelPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  const wbReal = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer' });
  const parsed1 = parseExcelWorkbook(wbReal, DEFAULT_MATERIALS);

  // A8.1: Khi syncEnabled = true -> CHẶN "Xóa hết rồi nhập lại"
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    id: 'main',
    deviceId: 'dev-a8',
    apiKey: 'AIza-FAKE-KEY-KEEP',
    syncEnabled: true,
    syncEmail: 'user@example.com',
    bankAccount: {
      bankBin: '970436',
      bankCode: 'VCB',
      bankName: 'Vietcombank',
      accountNumber: '0123456789',
      accountName: 'NGUYEN HOANG',
    },
  });
  let blockedWhenSyncOn = false;
  try {
    await importMod.commitExcelImport(parsed1, { replaceAll: true, skipBackupDownload: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    blockedWhenSyncOn = msg.includes('tắt đồng bộ') || msg.includes('khôi phục');
  }
  check(
    'A8.1: Khi đồng bộ đang BẬT -> CHẶN "Xóa hết rồi nhập lại Excel" và báo rõ hướng dẫn tắt đồng bộ / khôi phục sao lưu',
    blockedWhenSyncOn === true,
    `blocked=${blockedWhenSyncOn}`
  );

  // A8.2: Tắt đồng bộ, gieo dữ liệu vào các bảng phụ (inquiries, stockAudits, troubleshootingLogs, socialPostHistory, backfillDrafts) -> nhập lần 1 -> nhập lần 2
  await db.settings.update('main', { syncEnabled: false });
  await db.inquiries.put({
    id: 'old-inq-a8',
    customerName: 'Khách hỏi giá cũ',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-01',
    nextFollowUpDate: '2026-12-08',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  await db.stockAudits.put({
    id: 'old-audit-a8',
    monthKey: '2026-12',
    auditDate: '2026-12-15',
    startedAt: '2026-12-15T08:00:00Z',
    completedAt: '2026-12-15T09:00:00Z',
    items: [
      {
        materialId: DEFAULT_MATERIALS[0].id,
        materialName: DEFAULT_MATERIALS[0].name,
        unit: 'bộ',
        appQty: 5,
        countedQty: 999,
        finalBaselineQty: 999,
        diff: 994,
        unitCost: 90000,
        diffValue: 89460000,
        counted: true,
      },
    ],
    discrepantCount: 1,
    totalShortageQty: 0,
    totalSurplusQty: 994,
    totalShortageValue: 0,
    totalSurplusValue: 89460000,
    netDiffValue: 89460000,
    uncountedKeptAppQty: false,
    uncountedCount: 0,
    createdAt: '2026-12-15T09:00:00Z',
  });
  await db.troubleshootingLogs.put({
    id: 'old-trouble-a8',
    symptoms: ['Rò nước'],
    actualCause: 'Hỏng cút',
    date: '2026-12-01',
    createdAt: '2026-12-01T00:00:00Z',
  });
  await db.backfillDrafts.put({
    id: 'old-bf-a8',
    sources: ['photo'],
    status: 'pending',
    dateUncertain: false,
    serviceTypes: ['thay_loi'],
    coreGroupsReplaced: [],
    items: [],
    collectedAmount: 0,
    paymentStatus: 'da_thu_tien_mat',
    deductInventory: false,
    attachPhotos: false,
    photos: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });

  // Lần nhập 1 (replaceAll = true)
  await importMod.commitExcelImport(parsed1, { replaceAll: true, skipBackupDownload: true });
  const afterRun1 = {
    apts: await db.apartments.count(),
    jobs: await db.jobs.count(),
    mats: await db.materials.count(),
    inqs: await db.inquiries.count(),
    audits: await db.stockAudits.count(),
    troubles: await db.troubleshootingLogs.count(),
    backfills: await db.backfillDrafts.count(),
    settings: await db.settings.get('main'),
  };
  const snapRun1 = computeInventorySnapshot({
    materials: await db.materials.toArray(),
    stockMovements: await db.stockMovements.toArray(),
    stockAudits: await db.stockAudits.toArray(),
    inventory: await db.inventory.toArray(),
    settings: afterRun1.settings,
    todayISO: '2026-12-16',
  });

  // Lần nhập 2 (parse lại y như người dùng chọn lại file Excel lần 2)
  const parsed2 = parseExcelWorkbook(wbReal, await db.materials.toArray());
  await importMod.commitExcelImport(parsed2, { replaceAll: true, skipBackupDownload: true });
  const afterRun2 = {
    apts: await db.apartments.count(),
    jobs: await db.jobs.count(),
    mats: await db.materials.count(),
    inqs: await db.inquiries.count(),
    audits: await db.stockAudits.count(),
    troubles: await db.troubleshootingLogs.count(),
    backfills: await db.backfillDrafts.count(),
    settings: await db.settings.get('main'),
  };

  check(
    'A8.2: Sau "Xóa hết rồi nhập lại", mọi bảng dữ liệu phụ (inquiries, stockAudits, troubleshootingLogs, backfillDrafts) đều sạch, settings (API key, VietQR, deviceId) giữ nguyên',
    afterRun1.audits === 0 &&
      afterRun1.troubles === 0 &&
      afterRun1.backfills === 0 &&
      afterRun1.inqs === 0 &&
      afterRun1.settings?.apiKey === 'AIza-FAKE-KEY-KEEP' &&
      afterRun1.settings?.bankAccount?.accountNumber === '0123456789' &&
      afterRun1.settings?.deviceId === 'dev-a8' &&
      snapRun1.totalStockQty !== 999,
    `run1=${JSON.stringify({ audits: afterRun1.audits, troubles: afterRun1.troubles, bf: afterRun1.backfills, inqs: afterRun1.inqs, api: afterRun1.settings?.apiKey, stock: snapRun1.totalStockQty })}`
  );
  check(
    'A8.3: Nhập Excel lần 2 cho số căn, số việc, số vật tư BẰNG ĐÚNG lần 1 (không nhân đôi)',
    afterRun2.apts === afterRun1.apts &&
      afterRun2.jobs === afterRun1.jobs &&
      afterRun2.mats === afterRun1.mats &&
      afterRun2.apts === parsed1.apartments.length &&
      afterRun2.jobs === parsed1.jobs.length,
    `run1=(${afterRun1.apts},${afterRun1.jobs},${afterRun1.mats}) vs run2=(${afterRun2.apts},${afterRun2.jobs},${afterRun2.mats})`
  );
}

// =========================================================================
// A9 – KHÔI PHỤC FILE SAO LƯU CŨ GIỮ NGUYÊN BẢNG THIẾU, XÓA ĐÚNG BẢNG CÓ NHƯNG RỖNG
// =========================================================================
console.log('\n=== A9: Khôi phục file sao lưu cũ (thiếu inquiries/stockAudits) -> giữ nguyên bảng thiếu, không tombstone ===');
{
  // Gieo sẵn 1 inquiry, 1 stockAudit, 1 notebook trên máy đang bật đồng bộ
  await db.settings.update('main', { syncEnabled: true });
  await db.inquiries.put({
    id: 'keep-inq-a9',
    customerName: 'Khách hỏi giá đang theo dõi',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-15',
    nextFollowUpDate: '2026-12-22',
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
    deleted: false,
  });
  await db.stockAudits.put({
    id: 'keep-audit-a9',
    monthKey: '2026-12',
    auditDate: '2026-12-15',
    startedAt: '2026-12-15T08:00:00Z',
    completedAt: '2026-12-15T09:00:00Z',
    items: [],
    discrepantCount: 0,
    totalShortageQty: 0,
    totalSurplusQty: 0,
    totalShortageValue: 0,
    totalSurplusValue: 0,
    netDiffValue: 0,
    uncountedKeptAppQty: false,
    uncountedCount: 0,
    createdAt: '2026-12-15T09:00:00Z',
    deleted: false,
  });
  await db.notebook.put({
    id: 'erase-note-a9',
    title: 'Ghi chú sẽ bị xóa vì notebook=[] trong file',
    content: 'abc',
    updatedAt: '2026-12-15T00:00:00Z',
    deleted: false,
  });

  // File sao lưu kiểu cũ (version 10): CÓ apartments, jobs, notebook: [] (rỗng thật!), KHÔNG CÓ key inquiries & stockAudits
  const oldBackupJson = JSON.stringify({
    app: 'app-may-loc-nuoc',
    version: 10,
    exportedAt: '2026-10-01T08:00:00Z',
    includesPhotos: false,
    tables: {
      apartments: [
        {
          id: 'restored-apt-a9',
          project: 'Rivana',
          unitCode: 'A1.02.03',
          normalizedUnitCode: 'A1.02.03',
          detailAddress: 'A1.02.03',
          occupancyHistory: [],
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        },
      ],
      machines: [],
      contacts: [],
      jobs: [],
      materials: DEFAULT_MATERIALS,
      packages: [],
      referrers: [],
      templates: [],
      notebook: [], // Có mặt trong file nhưng rỗng -> PHẢI xóa/tombstone bản ghi cũ!
      inventory: [],
      mergeCandidates: [],
      settings: [],
    },
  });

  // Kiểm tra hàm inspectBackupJSON (xem trước danh sách bảng thiếu)
  const hasInspect = typeof backupMod.inspectBackupJSON === 'function';
  const preview = hasInspect ? backupMod.inspectBackupJSON(oldBackupJson) : null;
  check(
    'A9.1: inspectBackupJSON nhận diện đúng ngày file, số bản ghi từng bảng và danh sách bảng KHÔNG CÓ trong file (gồm inquiries, stockAudits)',
    hasInspect &&
      preview?.exportedAt === '2026-10-01T08:00:00Z' &&
      preview.missingTables.some((m) => m.key === 'inquiries') &&
      preview.missingTables.some((m) => m.key === 'stockAudits') &&
      !preview.missingTables.some((m) => m.key === 'notebook'),
    `hasInspect=${hasInspect}, missing=${preview?.missingTables?.map((m) => m.key).slice(0, 6).join(',')}`
  );

  await backupMod.restoreFromBackupJSON(oldBackupJson);
  const inqAfterRestore = await db.inquiries.get('keep-inq-a9');
  const auditAfterRestore = await db.stockAudits.get('keep-audit-a9');
  const noteAfterRestore = await db.notebook.get('erase-note-a9');
  const restoredApt = await db.apartments.get('restored-apt-a9');

  check(
    'A9.2: Khôi phục file cũ khi bật đồng bộ -> bảng THIẾU (inquiries, stockAudits) CÒN NGUYÊN (deleted=false), bảng CÓ NHƯNG RỖNG (notebook=[]) bị đánh dấu xóa đúng',
    inqAfterRestore?.deleted === false &&
      auditAfterRestore?.deleted === false &&
      noteAfterRestore?.deleted === true &&
      Boolean(restoredApt && !restoredApt.deleted),
    `inqDel=${inqAfterRestore?.deleted}, auditDel=${auditAfterRestore?.deleted}, noteDel=${noteAfterRestore?.deleted}, apt=${Boolean(restoredApt)}`
  );

  // Khôi phục file ĐỦ bảng (có inquiries: [] rỗng thật) -> bảng inquiries bị xóa đúng
  const fullBackupWithEmptyInq = JSON.stringify({
    app: 'app-may-loc-nuoc',
    version: 16,
    exportedAt: '2026-12-16T08:00:00Z',
    includesPhotos: false,
    tables: Object.fromEntries([
      ...SYNCED_TABLE_NAMES.filter((t) => t !== 'jobPhotos').map((t) => [t, []]),
      ['settings', []],
    ]),
  });
  await backupMod.restoreFromBackupJSON(fullBackupWithEmptyInq);
  const inqAfterFullEmpty = await db.inquiries.get('keep-inq-a9');
  check(
    'A9.3: Khôi phục file đủ bảng có inquiries: [] (rỗng thật) -> inquiries được đánh dấu xóa đúng',
    inqAfterFullEmpty?.deleted === true,
    `inqDel=${inqAfterFullEmpty?.deleted}`
  );
}

console.log(`\nKẾT QUẢ KIỂM THỬ CHẶNG 7B.2: ${passed} ĐẠT / ${failed} LỖI`);
if (failed > 0) process.exit(1);
