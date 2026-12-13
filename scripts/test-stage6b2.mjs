/**
 * Bộ kiểm thử tự động Chặng 6B.2: TDS 3 điểm đo & Vật tư mặc định thay lõi
 * Chạy bằng: node scripts/test-stage6b2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import {
  evaluateMachineTdsHealth,
  evaluateSingleTdsPreview,
  getMachinesNeedingRoCheck,
  migrateJobLegacyTdsFields,
  TDS_FIELD_LABELS,
  TDS_FIELD_ORDER,
} from '../src/utils/tdsEngine.ts';
import {
  buildDefaultJobItemForCoreGroup,
  computeDefaultCoreQuantity,
  findUniqueMaterialByFuzzyQuery,
  formatDefaultCoreMaterialsForPrompt,
  inspectAutoDefaultCoreMaterials,
  resolveDefaultMaterialForCoreGroup,
} from '../src/utils/defaultCoreMaterials.ts';
import {
  checkRemoteSchemaCompatibility,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';
import { buildServiceReceiptModel } from '../src/utils/serviceReceiptRenderer.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
import { evaluateApartmentTags } from '../src/utils/customerTagEngine.ts';
import { computeDailyPackingList } from '../src/utils/packingEngine.ts';
import {
  computeInventorySnapshot,
  computeJobStockDeltaMovements,
} from '../src/utils/inventoryEngine.ts';
import { buildReceiptCommentPrompt } from '../src/ai/prompts.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { computeReceivablesSummary } from '../src/utils/paymentEngine.ts';

let passed = 0;
let failed = 0;

function check(label, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function emptyDataset() {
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
  };
}

// =========================================================================
// 1. MIGRATION DỮ LIỆU TDS CŨ (6B / 6B.1 -> 3 Ô ĐỘC LẬP) ĐỦ 4 TRƯỜNG HỢP
// =========================================================================
console.log('\n=== 1. Migration dữ liệu TDS 6B.1 -> 3 ô (đủ 4 trường hợp) ===');
{
  const baseJob = {
    id: 'j-mig-base',
    apartmentId: 'apt-1',
    machineId: 'mac-1',
    contactId: 'ct-1',
    status: 'da_xong',
    executionDate: '2026-10-01',
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: ['loi_tho'],
    collectedAmount: 300_000,
    totalCost: 100_000,
    commissionAmount: 0,
    profit: 200_000,
  };

  // TH1: Nước đầu vào -> Nước cấp (tdsFeed)
  const m1 = migrateJobLegacyTdsFields({ ...baseJob, id: 'm1', tdsIn: 145 });
  check(
    'TH1: tdsIn (Nước đầu vào) -> tdsFeed (Nước cấp) và xóa trường cũ',
    m1.migrated === true &&
      m1.job.tdsFeed === 145 &&
      m1.job.tdsAfterRo === undefined &&
      m1.job.tdsAfterFunctional === undefined &&
      m1.job.tdsIn === undefined &&
      m1.job.tdsOut === undefined &&
      m1.job.tdsPoint === undefined
  );

  // TH2: Nước sau lọc + Sau màng RO -> Nước sau lõi RO (không gắn cờ dữ liệu cũ)
  const m2 = migrateJobLegacyTdsFields({
    ...baseJob,
    id: 'm2',
    tdsIn: 180,
    tdsOut: 16,
    tdsPoint: 'sau_mang_ro',
  });
  check(
    'TH2: tdsOut + sau_mang_ro -> tdsAfterRo (tdsLegacyUncertainPoint = falsy)',
    m2.migrated === true &&
      m2.job.tdsFeed === 180 &&
      m2.job.tdsAfterRo === 16 &&
      m2.job.tdsAfterFunctional === undefined &&
      !m2.job.tdsLegacyUncertainPoint
  );

  // TH3: Nước sau lọc + Vòi cuối -> Nước sau cụm lõi chức năng
  const m3 = migrateJobLegacyTdsFields({
    ...baseJob,
    id: 'm3',
    tdsIn: 150,
    tdsOut: 74,
    tdsPoint: 'voi_cuoi',
  });
  check(
    'TH3: tdsOut + voi_cuoi -> tdsAfterFunctional (KHÔNG điền tdsAfterRo)',
    m3.migrated === true &&
      m3.job.tdsFeed === 150 &&
      m3.job.tdsAfterRo === undefined &&
      m3.job.tdsAfterFunctional === 74 &&
      !m3.job.tdsLegacyUncertainPoint
  );

  // TH4: Nước sau lọc + Không rõ (hoặc thiếu tdsPoint) -> tdsAfterRo + cờ tdsLegacyUncertainPoint = true
  const m4a = migrateJobLegacyTdsFields({
    ...baseJob,
    id: 'm4a',
    tdsIn: 160,
    tdsOut: 68,
    tdsPoint: 'khong_ro',
  });
  const m4b = migrateJobLegacyTdsFields({
    ...baseJob,
    id: 'm4b',
    tdsOut: 72,
  });
  check(
    'TH4: tdsOut + khong_ro / thiếu tdsPoint -> tdsAfterRo kèm cờ tdsLegacyUncertainPoint = true',
    m4a.migrated === true &&
      m4a.job.tdsFeed === 160 &&
      m4a.job.tdsAfterRo === 68 &&
      m4a.job.tdsLegacyUncertainPoint === true &&
      m4b.migrated === true &&
      m4b.job.tdsAfterRo === 72 &&
      m4b.job.tdsLegacyUncertainPoint === true
  );
}

// =========================================================================
// 2. MERGE VỚI MÁY CHƯA MIGRATE & CHẶN MÁY SCHEMA 2 ĐẨY DỮ LIỆU
// =========================================================================
console.log('\n=== 2. Merge với máy chưa migrate & máy schema 2 bị chặn đẩy ===');
{
  check(
    `CURRENT_SYNC_SCHEMA_VERSION khớp chính xác fixture chuẩn (${SCHEMA_FIXTURE.syncSchemaVersion})`,
    CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
    `actual=${CURRENT_SYNC_SCHEMA_VERSION}, expected=${SCHEMA_FIXTURE.syncSchemaVersion}`
  );

  // Máy đang ở bản 6B.1 (schemaVersion = 2) gặp file trên Drive của máy 6B.2 (schemaVersion = 3) -> CHẶN ĐẨY!
  const remoteV3 = {
    schemaVersion: 3,
    deviceId: 'dev-6b2',
    deviceName: 'Máy 6B.2',
    exportedAt: '2026-12-12T10:00:00Z',
    tables: emptyDataset(),
  };
  const compatForOldApp = checkRemoteSchemaCompatibility([remoteV3], 2);
  check(
    'Máy schema 2 (6B.1) gặp file schema 3 (6B.2) -> BỊ CHẶN đẩy và yêu cầu cập nhật',
    compatForOldApp.compatible === false &&
      compatForOldApp.maxRemoteSchemaVersion === 3 &&
      compatForOldApp.message?.includes('Máy này cần cập nhật trước khi đồng bộ')
  );

  // Máy 6B.2 (schema 3) merge snapshot từ máy cũ chưa migrate (schema 2) -> tự migrate TDS 3 ô!
  const unmigratedRemoteJobVoiCuoi = {
    id: 'job-remote-voi',
    apartmentId: 'apt-1',
    machineId: 'mac-1',
    contactId: 'ct-1',
    status: 'da_xong',
    executionDate: '2026-12-10',
    tdsIn: 140,
    tdsOut: 78,
    tdsPoint: 'voi_cuoi',
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: ['loi_tho'],
    collectedAmount: 300_000,
    totalCost: 100_000,
    commissionAmount: 0,
    profit: 200_000,
    updatedAt: '2026-12-10T09:00:00Z',
    deviceId: 'dev-old',
    deleted: false,
  };
  const unmigratedRemoteJobUnknown = {
    ...unmigratedRemoteJobVoiCuoi,
    id: 'job-remote-unk',
    tdsOut: 66,
    tdsPoint: 'khong_ro',
  };
  const remoteV2Snap = {
    schemaVersion: 2,
    deviceId: 'dev-old',
    deviceName: 'Máy 6B.1',
    exportedAt: '2026-12-10T09:05:00Z',
    tables: {
      ...emptyDataset(),
      jobs: [unmigratedRemoteJobVoiCuoi, unmigratedRemoteJobUnknown],
    },
  };
  const merged = mergeAllRemoteSnapshots({
    localDataset: emptyDataset(),
    localSettings: DEFAULT_SETTINGS,
    localDeviceName: 'Máy 6B.2',
    remoteSnapshots: [remoteV2Snap],
  });
  const mergedVoi = merged.mergedDataset.jobs.find((j) => j.id === 'job-remote-voi');
  const mergedUnk = merged.mergedDataset.jobs.find((j) => j.id === 'job-remote-unk');
  check(
    'Merge từ máy chưa migrate tự chuyển sang 3 ô chuẩn (voi_cuoi -> tdsAfterFunctional, khong_ro -> tdsAfterRo + cờ cũ)',
    mergedVoi?.tdsFeed === 140 &&
      mergedVoi?.tdsAfterFunctional === 78 &&
      mergedVoi?.tdsAfterRo === undefined &&
      mergedVoi?.tdsPoint === undefined &&
      mergedUnk?.tdsAfterRo === 66 &&
      mergedUnk?.tdsLegacyUncertainPoint === true &&
      mergedUnk?.tdsOut === undefined
  );
}

// =========================================================================
// 3. QUY TẮC CẢNH BÁO RO (CHỈ DỰA VÀO SAU RO), LÕI KHOÁNG & CỜ DỮ LIỆU CŨ
// =========================================================================
console.log('\n=== 3. 3 quy tắc RO chỉ dựa vào Sau RO, lõi khoáng không báo giả, cờ cũ bỏ ngưỡng 50 ===');
{
  const apt = {
    id: 'apt-k',
    project: 'Rivana',
    unitCode: 'A1.12.03',
    normalizedUnitCode: 'A1.12.03',
    detailAddress: '',
    ownerContactId: 'ct-k',
  };
  const ct = { id: 'ct-k', name: 'Anh Bình', phone: '0901234567', role: 'chu_nha', source: 'zalo_tu_nhan' };

  // Quy tắc (a): Tỷ lệ loại bỏ < 90% (Nước cấp 200, Sau RO 25 -> 87.5% < 90%, dù 25 <= 50)
  const ruleA = evaluateMachineTdsHealth({
    machineId: 'mac-a',
    jobs: [
      {
        id: 'ja-1',
        machineId: 'mac-a',
        apartmentId: 'apt-k',
        status: 'da_xong',
        executionDate: '2026-12-12',
        tdsFeed: 200,
        tdsAfterRo: 25,
        createdAt: '2026-12-12T00:00:00Z',
      },
    ],
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Quy tắc (a): Nước cấp 200 & Sau RO 25 -> loại bỏ 87.5% (< 90%) -> CẢNH BÁO RO',
    ruleA.needsRoCheck === true && ruleA.lowRejection === true && ruleA.exceedsThreshold === false
  );

  // Quy tắc (b): Sau RO > 50 ppm (dữ liệu mới, không có cờ cũ) -> CẢNH BÁO RO
  const ruleB = evaluateMachineTdsHealth({
    machineId: 'mac-b',
    jobs: [
      {
        id: 'jb-1',
        machineId: 'mac-b',
        apartmentId: 'apt-k',
        status: 'da_xong',
        executionDate: '2026-12-12',
        tdsAfterRo: 58,
        createdAt: '2026-12-12T00:00:00Z',
      },
    ],
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Quy tắc (b): Sau RO 58 ppm (> 50 ppm) -> CẢNH BÁO RO',
    ruleB.needsRoCheck === true && ruleB.exceedsThreshold === true
  );

  // Dữ liệu có cờ cũ (tdsLegacyUncertainPoint = true) ở 75 ppm -> KHÔNG dùng ngưỡng tuyệt đối 50 ppm!
  const legacyFlagged = evaluateMachineTdsHealth({
    machineId: 'mac-leg',
    jobs: [
      {
        id: 'jleg-1',
        machineId: 'mac-leg',
        apartmentId: 'apt-k',
        status: 'da_xong',
        executionDate: '2026-06-01',
        tdsAfterRo: 75,
        tdsLegacyUncertainPoint: true,
        createdAt: '2026-06-01T00:00:00Z',
      },
    ],
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Dữ liệu cờ cũ (tdsLegacyUncertainPoint=true) ở 75 ppm -> KHÔNG áp dụng ngưỡng tuyệt đối 50 ppm',
    legacyFlagged.needsRoCheck === false && legacyFlagged.exceedsThreshold === false
  );

  // Quy tắc (c): Sau RO tăng > +20 ppm so với mốc TB 2 lần gần nhất của ô Sau RO (12 & 16 -> nền 14 -> mới 38 = +24)
  const ruleC = evaluateMachineTdsHealth({
    machineId: 'mac-c',
    jobs: [
      { id: 'jc-1', machineId: 'mac-c', apartmentId: 'apt-k', status: 'da_xong', executionDate: '2026-06-01', tdsAfterRo: 12, createdAt: '2026-06-01T00:00:00Z' },
      { id: 'jc-2', machineId: 'mac-c', apartmentId: 'apt-k', status: 'da_xong', executionDate: '2026-09-01', tdsAfterRo: 16, createdAt: '2026-09-01T00:00:00Z' },
      { id: 'jc-3', machineId: 'mac-c', apartmentId: 'apt-k', status: 'da_xong', executionDate: '2026-12-12', tdsAfterRo: 38, createdAt: '2026-12-12T00:00:00Z' },
    ],
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Quy tắc (c): Sau RO tăng +24 ppm so với mốc nền 14 ppm (<= 50 ppm) -> CẢNH BÁO RO',
    ruleC.needsRoCheck === true &&
      ruleC.rapidIncrease === true &&
      ruleC.baselineRo === 14 &&
      ruleC.exceedsThreshold === false
  );

  // Máy lõi khoáng (Nước sau cụm lõi chức năng cao: 65 -> 72 -> 130 ppm, lệch +61.5 > ±40 ppm)
  // KHÔNG BAO GIỜ bị cảnh báo màng RO ở MỌI nơi (Today, Briefing, Care List, Customer Tag, Service Receipt, AI prompt)!
  const macMineral = { id: 'mac-mineral', apartmentId: 'apt-k', brand: 'Karofi', model: 'KAQ-U95 PRO' };
  const mineralJobs = [
    { id: 'jm-1', apartmentId: 'apt-k', machineId: 'mac-mineral', contactId: 'ct-k', status: 'da_xong', executionDate: '2026-06-01', tdsFeed: 150, tdsAfterRo: 12, tdsAfterFunctional: 65, collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-06-01T00:00:00Z' },
    { id: 'jm-2', apartmentId: 'apt-k', machineId: 'mac-mineral', contactId: 'ct-k', status: 'da_xong', executionDate: '2026-09-01', tdsFeed: 155, tdsAfterRo: 14, tdsAfterFunctional: 72, collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-09-01T00:00:00Z' },
    { id: 'jm-3', apartmentId: 'apt-k', machineId: 'mac-mineral', contactId: 'ct-k', status: 'da_xong', executionDate: '2026-12-12', tdsFeed: 152, tdsAfterRo: 15, tdsAfterFunctional: 130, collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-12-12T00:00:00Z' },
  ];

  const healthMin = evaluateMachineTdsHealth({ machineId: 'mac-mineral', jobs: mineralJobs, settings: DEFAULT_SETTINGS });
  const todayRo = getMachinesNeedingRoCheck({ machines: [macMineral], apartments: [apt], contacts: [ct], jobs: mineralJobs, settings: DEFAULT_SETTINGS });
  const briefingMin = computeMorningBriefing({
    todayISO: '2026-12-12',
    apartments: [apt],
    machines: [macMineral],
    contacts: [ct],
    jobs: mineralJobs,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    aiPeriodicRuns: [],
    settings: DEFAULT_SETTINGS,
  });
  const careRo = buildCareList({
    todayISO: '2026-12-12',
    apartments: [apt],
    machines: [macMineral],
    contacts: [ct],
    jobs: mineralJobs,
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  }).filter((c) => c.category === 'kiem_tra_mang_ro');
  const tagsMin = evaluateApartmentTags({
    apartment: apt,
    allApartments: [apt],
    machines: [macMineral],
    contacts: [ct],
    jobs: mineralJobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const receiptMin = buildServiceReceiptModel({
    job: mineralJobs[2],
    apartment: apt,
    machine: macMineral,
    ownerContact: ct,
    allJobs: mineralJobs,
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });
  const aiPromptMin = buildReceiptCommentPrompt({
    machineLabel: 'Karofi KAQ-U95 PRO',
    replacedSummary: 'Karofi thường Duo 1-2-3',
    tdsNeedsRoCheck: receiptMin.tdsNeedsRoCheck,
    tdsFunctionalAbnormal: receiptMin.tdsFunctionalAbnormal,
    tdsAssessmentText: receiptMin.tdsAssessmentSummary,
    domainContext: '',
  });

  check(
    'Máy lõi khoáng (Sau chức năng 130 ppm, lệch +61.5 > ±40) KHÔNG cảnh báo RO ở cả 6 nơi & chỉ ghi chú nhẹ lõi chức năng',
    healthMin.needsRoCheck === false &&
      healthMin.functionalAbnormal === true &&
      healthMin.functionalNote === 'Lõi chức năng thay đổi bất thường' &&
      todayRo.length === 0 &&
      briefingMin.roCheckCount === 0 &&
      careRo.length === 0 &&
      !tagsMin.effectiveTags.includes('may_can_thay_mang') &&
      receiptMin.tdsNeedsRoCheck === false &&
      receiptMin.tdsFunctionalAbnormal === true &&
      aiPromptMin.includes('Nước cấp: 152 ppm') &&
      aiPromptMin.includes('Nước sau lõi RO: 15 ppm') &&
      aiPromptMin.includes('Nước sau cụm lõi chức năng: 130 ppm') &&
      aiPromptMin.includes('Màng RO bình thường, riêng Nước sau cụm lõi chức năng thay đổi nhiều')
  );
}

// =========================================================================
// 4. THỨ TỰ 3 Ô TDS CHUẨN Ở PHIẾU DỊCH VỤ & XUẤT EXCEL
// =========================================================================
console.log('\n=== 4. Thứ tự 3 ô TDS đúng ở Phiếu dịch vụ & Xuất Excel ===');
{
  check(
    'Hằng số TDS_FIELD_ORDER & nhãn đúng thứ tự 1→2→3',
    TDS_FIELD_ORDER[0] === 'tdsFeed' &&
      TDS_FIELD_ORDER[1] === 'tdsAfterRo' &&
      TDS_FIELD_ORDER[2] === 'tdsAfterFunctional' &&
      TDS_FIELD_LABELS.tdsFeed === 'Nước cấp' &&
      TDS_FIELD_LABELS.tdsAfterRo === 'Nước sau lõi RO' &&
      TDS_FIELD_LABELS.tdsAfterFunctional === 'Nước sau cụm lõi chức năng'
  );

  const apt = { id: 'apt-ord', project: 'Rivana', unitCode: 'B2.05.01', normalizedUnitCode: 'B2.05.01', detailAddress: '' };
  const mac = { id: 'mac-ord', apartmentId: 'apt-ord', brand: 'Karofi', model: 'KAQ-U95 PRO' };
  const jobFull3 = {
    id: 'j-ord-1',
    apartmentId: 'apt-ord',
    machineId: 'mac-ord',
    contactId: 'ct-ord',
    status: 'da_xong',
    executionDate: '2026-12-12',
    tdsFeed: 165,
    tdsAfterRo: 14,
    tdsAfterFunctional: 48,
    collectedAmount: 300_000,
    totalCost: 100_000,
    commissionAmount: 0,
    profit: 200_000,
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: ['loi_tho'],
  };
  const receiptFull3 = buildServiceReceiptModel({
    job: jobFull3,
    apartment: apt,
    machine: mac,
    allJobs: [jobFull3],
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });
  check(
    'Phiếu dịch vụ in đủ 3 dòng TDS theo đúng thứ tự: Nước cấp -> Nước sau lõi RO -> Nước sau cụm lõi chức năng',
    receiptFull3.tdsLines.length === 3 &&
      receiptFull3.tdsLines[0].key === 'tdsFeed' &&
      receiptFull3.tdsLines[0].label === 'Nước cấp' &&
      receiptFull3.tdsLines[0].value === 165 &&
      receiptFull3.tdsLines[1].key === 'tdsAfterRo' &&
      receiptFull3.tdsLines[1].label === 'Nước sau lõi RO' &&
      receiptFull3.tdsLines[1].value === 14 &&
      receiptFull3.tdsLines[2].key === 'tdsAfterFunctional' &&
      receiptFull3.tdsLines[2].label === 'Nước sau cụm lõi chức năng' &&
      receiptFull3.tdsLines[2].value === 48
  );

  // Ô nào trống thì bỏ dòng đó
  const jobPartial2 = { ...jobFull3, id: 'j-ord-2', tdsAfterRo: undefined };
  const receiptPartial = buildServiceReceiptModel({
    job: jobPartial2,
    apartment: apt,
    machine: mac,
    allJobs: [jobPartial2],
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });
  check(
    'Phiếu dịch vụ bỏ qua ô TDS trống (chỉ in Nước cấp & Nước sau cụm lõi chức năng theo đúng thứ tự)',
    receiptPartial.tdsLines.length === 2 &&
      receiptPartial.tdsLines[0].key === 'tdsFeed' &&
      receiptPartial.tdsLines[1].key === 'tdsAfterFunctional'
  );

  // Xuất Excel: 3 cột TDS theo đúng thứ tự, KHÔNG còn cột "Điểm đo TDS" cũ!
  const wb = buildFullExportWorkbook({
    apartments: [apt],
    contacts: [],
    machines: [mac],
    jobs: [jobFull3],
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    troubleshootingLogs: [
      {
        id: 'log-ord',
        date: '2026-12-12',
        symptoms: ['Nước yếu'],
        actualCause: 'Tắc màng RO',
        tdsFeed: 165,
        tdsAfterRo: 14,
        tdsAfterFunctional: 48,
        createdAt: '2026-12-12T00:00:00Z',
      },
    ],
  });
  const jobHeaders = XLSX.utils.sheet_to_json(wb.Sheets['Công việc'], { header: 1 })[0] || [];
  const idxFeed = jobHeaders.indexOf('TDS Nước cấp (ppm)');
  const idxRo = jobHeaders.indexOf('TDS Nước sau lõi RO (ppm)');
  const idxFunc = jobHeaders.indexOf('TDS Nước sau cụm lõi chức năng (ppm)');
  const jobRow = XLSX.utils.sheet_to_json(wb.Sheets['Công việc'])[0];
  const logHeaders = XLSX.utils.sheet_to_json(wb.Sheets['Sổ tay sự cố'], { header: 1 })[0] || [];
  const lFeed = logHeaders.indexOf('TDS Nước cấp (ppm)');
  const lRo = logHeaders.indexOf('TDS Nước sau lõi RO (ppm)');
  const lFunc = logHeaders.indexOf('TDS Nước sau cụm lõi chức năng (ppm)');

  check(
    'Xuất Excel sheet Công việc & Sổ tay sự cố có 3 cột TDS đúng thứ tự liền kề và bỏ hẳn "Điểm đo TDS"',
    idxFeed >= 0 &&
      idxRo === idxFeed + 1 &&
      idxFunc === idxRo + 1 &&
      !jobHeaders.includes('Điểm đo TDS') &&
      jobRow['TDS Nước cấp (ppm)'] === 165 &&
      jobRow['TDS Nước sau lõi RO (ppm)'] === 14 &&
      jobRow['TDS Nước sau cụm lõi chức năng (ppm)'] === 48 &&
      lFeed >= 0 &&
      lRo === lFeed + 1 &&
      lFunc === lRo + 1
  );
}

// =========================================================================
// 5. VẬT TƯ MẶC ĐỊNH KHI THAY LÕI (KHỚP GẦN ĐÚNG, SL THEO ĐƠN VỊ, ĐỔI TAY, TRỪ KHO, ĐỒ MANG)
// =========================================================================
console.log('\n=== 5. Vật tư mặc định khi thay lõi (khớp gần đúng, SL, đổi tay, trừ kho, Đồ cần mang) ===');
{
  const autoInspect = inspectAutoDefaultCoreMaterials(DEFAULT_MATERIALS);
  const resolvedThoAuto = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_tho',
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  const resolvedRoAuto = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_ro',
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Khớp duy nhất "Lõi Karofi Duo" -> mat_tho_karofi_duo (bộ, SL=1) & "RO Mỹ Filmtec" -> mat_ro_filmtec (cái, SL=1)',
    autoInspect.loiTho.status === 'matched' &&
      autoInspect.loiTho.material?.id === 'mat_tho_karofi_duo' &&
      resolvedThoAuto?.quantity === 1 &&
      autoInspect.loiRo.status === 'matched' &&
      autoInspect.loiRo.material?.id === 'mat_ro_filmtec' &&
      resolvedRoAuto?.quantity === 1,
    `tho=${autoInspect.loiTho.material?.id}(${resolvedThoAuto?.quantity}), ro=${autoInspect.loiRo.material?.id}(${resolvedRoAuto?.quantity})`
  );

  // Kiểm tra bắt sai chính tả nhẹ & không dấu: "loi karofi dou" và "RO My Filmtech"
  const typoTho = findUniqueMaterialByFuzzyQuery({
    query: 'loi karofi dou',
    materials: DEFAULT_MATERIALS,
    preferredGroup: 'loi_tho',
  });
  const typoRo = findUniqueMaterialByFuzzyQuery({
    query: 'RO My Filmtech',
    materials: DEFAULT_MATERIALS,
    preferredGroup: 'loi_ro',
  });
  check(
    'Khớp gần đúng chấp nhận bỏ dấu và sai chính tả nhẹ ("dou"->"duo", "Filmtech"->"Filmtec")',
    typoTho.status === 'matched' &&
      typoTho.material?.id === 'mat_tho_karofi_duo' &&
      typoRo.status === 'matched' &&
      typoRo.material?.id === 'mat_ro_filmtec'
  );

  // Kiểm tra quy tắc số lượng theo đơn vị: "bộ" = 1; "cái"/"lõi" cho 3 lõi thô = 3
  const qBo = computeDefaultCoreQuantity('loi_tho', { name: 'Karofi Duo', group: 'loi_tho', unit: 'bộ' });
  const qCai = computeDefaultCoreQuantity('loi_tho', { name: 'Lõi thô lẻ', group: 'loi_tho', unit: 'cái' });
  const qLoi = computeDefaultCoreQuantity('loi_tho', { name: 'Lõi PP lẻ', group: 'loi_tho', unit: 'lõi' });
  check(
    'Số lượng theo đơn vị danh mục: bộ -> 1; cái/lõi (3 lõi thô) -> 3',
    qBo.quantity === 1 && qCai.quantity === 3 && qLoi.quantity === 3
  );

  // Tìm thấy >1 kết quả hoặc 0 kết quả -> KHÔNG tự tạo mới, trả null (tạm để trống)
  const ambiguousMats = [
    ...DEFAULT_MATERIALS,
    {
      id: 'mat_tho_karofi_duo_2',
      name: 'Lõi Karofi Duo cao cấp',
      group: 'loi_tho',
      importPrice: 120_000,
      refPrice: 350_000,
      unit: 'bộ',
      active: true,
    },
  ];
  const ambResolved = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_tho',
    materials: ambiguousMats,
    settings: DEFAULT_SETTINGS,
  });
  const missingResolved = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_ro',
    materials: DEFAULT_MATERIALS.filter((m) => m.id !== 'mat_ro_filmtec'),
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Trùng nhiều kết quả hoặc không tìm thấy -> tạm để trống (null), KHÔNG tự tạo vật tư mới',
    ambResolved === null && missingResolved === null
  );

  // Tạo JobItem mặc định -> đổi tay sang vật tư khác -> trừ kho đúng theo vật tư đã lưu!
  const defaultThoItem = buildDefaultJobItemForCoreGroup({
    coreGroup: 'loi_tho',
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  const defaultRoItem = buildDefaultJobItemForCoreGroup({
    coreGroup: 'loi_ro',
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  check(
    'buildDefaultJobItemForCoreGroup điền đúng Karofi Duo (SL 1) & RO Mỹ Filmtec (SL 1)',
    defaultThoItem?.materialId === 'mat_tho_karofi_duo' &&
      defaultThoItem?.quantity === 1 &&
      defaultRoItem?.materialId === 'mat_ro_filmtec' &&
      defaultRoItem?.quantity === 1
  );

  // Đổi tay trong Cài đặt sang lõi lẻ (đơn vị "cái") -> đồng bộ 2 máy qua sharedSettings!
  const singleCoarseMat = {
    id: 'mat_tho_le_test',
    name: 'Lõi thô PP lẻ',
    group: 'loi_tho',
    importPrice: 25_000,
    refPrice: 80_000,
    unit: 'cái',
    active: true,
  };
  const customSettings = {
    ...DEFAULT_SETTINGS,
    defaultCoreMaterials: { loiThoMaterialId: 'mat_tho_le_test' },
  };
  const customBuilt = buildDefaultJobItemForCoreGroup({
    coreGroup: 'loi_tho',
    materials: [...DEFAULT_MATERIALS, singleCoarseMat],
    settings: customSettings,
  });
  // Người dùng có thể đổi tay số lượng / vật tư ngay trên form rồi lưu -> trừ kho chính xác món cuối cùng
  const savedJobWithDefault = {
    id: 'j-def-stock',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'da_xong',
    executionDate: '2026-12-12',
    serviceTypes: ['thay_loi'],
    coreGroupsReplaced: ['loi_tho', 'loi_ro'],
    items: [defaultThoItem, defaultRoItem],
    collectedAmount: 850_000,
    totalCost: defaultThoItem.importPrice + defaultRoItem.importPrice,
    commissionAmount: 0,
    profit: 850_000 - (defaultThoItem.importPrice + defaultRoItem.importPrice),
  };
  const stockDelta = computeJobStockDeltaMovements({
    job: savedJobWithDefault,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: new Map(),
    deviceId: 'dev-A',
    nowISO: '2026-12-12T10:00:00Z',
    todayISO: '2026-12-12',
  });
  const stockMovs = stockDelta.movementsToAdd;
  check(
    'Đổi cấu hình vật tư mặc định (đơn vị "cái" -> SL=3) hoạt động & trừ kho đúng món đã lưu',
    customBuilt?.materialId === 'mat_tho_le_test' &&
      customBuilt?.quantity === 3 &&
      stockMovs.length === 2 &&
      stockMovs.some(
        (m) => m.materialId === 'mat_tho_karofi_duo' && m.type === 'xuat' && m.quantity === 1
      ) &&
      stockMovs.some(
        (m) => m.materialId === 'mat_ro_filmtec' && m.type === 'xuat' && m.quantity === 1
      )
  );

  // Đồ cần mang hôm nay dùng đúng vật tư mặc định khi lịch hẹn chưa chọn gói/items
  const aptPack = { id: 'apt-p', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01', detailAddress: '' };
  const macPack = {
    id: 'mac-p',
    apartmentId: 'apt-p',
    brand: 'Karofi',
    model: 'KAQ-U95 PRO',
    purchaseDate: { isoDate: '2023-01-01', precision: 'exact', label: '01/01/2023' },
  };
  const jobScheduledNoItems = {
    id: 'j-pack-def',
    apartmentId: 'apt-p',
    machineId: 'mac-p',
    contactId: 'ct-p',
    status: 'hen',
    scheduledDate: '2026-12-12',
    scheduledTime: '09:00',
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: ['loi_tho', 'loi_ro'],
    collectedAmount: 0,
    totalCost: 0,
    commissionAmount: 0,
    profit: 0,
  };
  const packing = computeDailyPackingList({
    dateISO: '2026-12-12',
    jobs: [jobScheduledNoItems],
    apartments: [aptPack],
    machines: [macPack],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
  });
  const snapForecast = computeInventorySnapshot({
    materials: DEFAULT_MATERIALS,
    stockMovements: [],
    jobs: [jobScheduledNoItems],
    packages: DEFAULT_PACKAGES,
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const promptText = formatDefaultCoreMaterialsForPrompt({
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });

  check(
    'Đồ cần mang hôm nay, Dự báo kho & Prompt AI đều lấy chung Karofi Duo + RO Mỹ Filmtec từ 1 nguồn',
    packing.items.some((i) => i.materialId === 'mat_tho_karofi_duo' && i.neededQty === 1) &&
      packing.items.some((i) => i.materialId === 'mat_ro_filmtec' && i.neededQty === 1) &&
      snapForecast.items.find((i) => i.material.id === 'mat_tho_karofi_duo')?.scheduledDemand === 1 &&
      snapForecast.items.find((i) => i.material.id === 'mat_ro_filmtec')?.scheduledDemand === 1 &&
      promptText.includes('Karofi thường Duo 1-2-3') &&
      promptText.includes('RO Mỹ Filmtec')
  );
}

// =========================================================================
// 6. VIỆC CŨ & DỮ LIỆU EXCEL KHÔNG BỊ ĐỔI (LỆCH 0Đ)
// =========================================================================
console.log('\n=== 6. Việc cũ không bị đổi vật tư & Bảo toàn dữ liệu Excel cũ (lệch 0đ) ===');
{
  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const buf = fs.readFileSync(xlsxPath);
    const wb = XLSX.read(buf, { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
    const doneJobs = parsed.jobs.filter((j) => !j.deleted && j.status === 'da_xong');
    const revenue = doneJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0);
    const cost = doneJobs.reduce((s, j) => s + (j.totalCost || 0), 0);
    const commission = doneJobs.reduce((s, j) => s + (j.commissionAmount || 0), 0);
    const profit = revenue - cost - commission;
    const unpaid = computeReceivablesSummary({
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
    });

    // Chạy migrate TDS trên toàn bộ việc cũ không làm thay đổi items / tiền / lợi nhuận của bất kỳ việc nào!
    const migratedOld = doneJobs.map((j) => migrateJobLegacyTdsFields(j).job);
    const itemsUnchanged = migratedOld.every(
      (j, idx) => JSON.stringify(j.items) === JSON.stringify(doneJobs[idx].items)
    );

    check(
      'Bảo toàn 100% Excel cũ (92 việc, DT 56.810.000đ, Vốn 29.289.000đ, HH 180.000đ, Lãi 27.341.000đ, Nợ 0đ) & giữ nguyên vật tư việc cũ',
      doneJobs.length === 92 &&
        revenue === 56_810_000 &&
        cost === 29_289_000 &&
        commission === 180_000 &&
        profit === 27_341_000 &&
        unpaid.totalUnpaidAmount === 0 &&
        itemsUnchanged === true
    );
  } else {
    console.log('  [SKIP] Không tìm thấy file Excel mẫu tại thư mục gốc.');
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6B.2: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
