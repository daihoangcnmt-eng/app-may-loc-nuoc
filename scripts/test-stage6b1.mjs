/**
 * KIỂM THỬ CHẶNG 6B.1: Vá lỗi & Gia cố sau 6B + 6C (KHÔNG gọi API thật).
 * Bao phủ đầy đủ 10 mục + đối chiếu 5 màn chưa thu + 0 báo giả lõi khoáng + bảo vệ đồng bộ khác phiên bản.
 * Chạy: node --experimental-strip-types scripts/test-stage6b1.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import {
  buildDefaultTransferNote,
  buildVietQRPayload,
  sanitizeVietQRDescription,
  verifyVietQRCRC,
} from '../src/utils/vietqr.ts';
import {
  addPaymentEntryToJob,
  canCreatePaymentQr,
  computeImageSha256Hex,
  computeReceivablesSummary,
  createDefaultNewJobPaymentStatus,
  deletePaymentEntryInJob,
  findDuplicateBankReceipt,
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
  matchBankTransferToUnpaidJobs,
  migrateLegacyPartialPaymentJob,
  suggestMultiJobAllocationForOverpay,
  updatePaymentEntryInJob,
} from '../src/utils/paymentEngine.ts';
import {
  evaluateMachineTdsHealth,
  evaluateSingleTdsPreview,
  getMachinesNeedingRoCheck,
} from '../src/utils/tdsEngine.ts';
import {
  buildDeviceSnapshot,
  checkRemoteSchemaCompatibility,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';
import {
  CUSTOMER_TAG_LABELS,
  evaluateApartmentTags,
  filterVisibleApartmentTags,
  PRIVATE_CUSTOMER_TAGS,
} from '../src/utils/customerTagEngine.ts';
import {
  buildUpdatedDeviceBatchCountRow,
  computeDailyBatchSendStatus,
} from '../src/utils/batchLimitEngine.ts';
import { buildReferrerCommissionStatement } from '../src/utils/commissionStatement.ts';
import {
  buildServiceReceiptModel,
  computeTargetResizeDimensions,
  RECEIPT_STORAGE_MAX_BYTES,
  RECEIPT_STORAGE_MAX_LONG_EDGE,
} from '../src/utils/serviceReceiptRenderer.ts';
import {
  buildCareMessagePrompt,
  buildMessageRewritePrompt,
  buildReceiptCommentPrompt,
} from '../src/ai/prompts.ts';
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
import { computePeriodStats } from '../src/utils/statsEngine.ts';
import { executeStructuredStatsQuery } from '../src/utils/statsQueryEngine.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';

let passed = 0;
let failed = 0;

function check(label, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ' — ' + detail : ''}`);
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
// 1. NỘI DUNG CHUYỂN KHOẢN VIETQR (A-Z, 0-9, SPACE, <= 25 KÝ TỰ, 12/11, CRC)
// =========================================================================
console.log('\n=== 1. Nội dung chuyển khoản VietQR chuẩn mới (không "/", <= 25 ký tự, PoI 12/11) ===');
{
  const noteNew = buildDefaultTransferNote({
    unitCode: 'A1203',
    project: 'Vinhomes',
    dateISO: '2026-12-12',
  });
  check('Mẫu mới "<MÃ CĂN> <DDMM>" -> "A1203 1212" không dùng "/"', noteNew === 'A1203 1212', noteNew);

  const sanitizedLong = sanitizeVietQRDescription('Căn hộ A12.03/Đường Nguyễn Trãi - Thay lõi 12/12/2026');
  check(
    'Bỏ dấu, chỉ A-Z 0-9 khoảng trắng, tối đa 25 ký tự',
    /^[A-Z0-9 ]+$/.test(sanitizedLong) && sanitizedLong.length <= 25 && !sanitizedLong.includes('/'),
    sanitizedLong
  );

  const dynamicQr = buildVietQRPayload({
    bankBin: '970436',
    accountNumber: '0123456789',
    amount: 450000,
    description: noteNew,
  });
  check(
    'Có số tiền -> Point of Initiation = "12" (010212) và CRC hợp lệ',
    dynamicQr.startsWith('000201010212') && verifyVietQRCRC(dynamicQr) === true
  );

  const staticQr = buildVietQRPayload({
    bankBin: '970436',
    accountNumber: '0123456789',
    amount: 0,
    description: noteNew,
  });
  check(
    'Không có số tiền -> Point of Initiation = "11" (010211), không có tag 54 sau tag 53 và CRC hợp lệ',
    staticQr.startsWith('000201010211') && staticQr.includes('53037045802VN') && verifyVietQRCRC(staticQr) === true
  );

  // AI khớp biên lai nhận CẢ mẫu mới ("A1203 1212") lẫn mẫu cũ có "/" ("A2.23.08 12/12")
  const unpaidItems = computeReceivablesSummary({
    apartments: [
      { id: 'apt-a', project: 'Vinhomes', unitCode: 'A1203', normalizedUnitCode: 'A1203', detailAddress: '' },
      { id: 'apt-b', project: 'Rivana', unitCode: 'A2.23.08', normalizedUnitCode: 'A2.23.08', detailAddress: '' },
    ],
    contacts: [
      { id: 'ct-a', name: 'Anh Hùng', role: 'chu_nha', source: 'zalo_tu_nhan' },
      { id: 'ct-b', name: 'Chị Trúc', role: 'chu_nha', source: 'zalo_tu_nhan' },
    ],
    jobs: [
      { id: 'job-a', apartmentId: 'apt-a', contactId: 'ct-a', status: 'da_xong', paymentStatus: 'chua_thu', executionDate: '2026-12-12', collectedAmount: 450_000, totalCost: 150_000, commissionAmount: 0, profit: 300_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [] },
      { id: 'job-b', apartmentId: 'apt-b', contactId: 'ct-b', status: 'da_xong', paymentStatus: 'chua_thu', executionDate: '2026-12-12', collectedAmount: 300_000, totalCost: 90_000, commissionAmount: 0, profit: 210_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [] },
    ],
  }).items;

  const mNew = matchBankTransferToUnpaidJobs({
    amount: 450_000,
    content: 'A1203 1212',
    transferDateISO: '2026-12-12',
    unpaidItems,
  });
  const mOld = matchBankTransferToUnpaidJobs({
    amount: 300_000,
    content: 'A2.23.08 12/12',
    transferDateISO: '2026-12-12',
    unpaidItems,
  });
  check(
    'Khớp biên lai nhận được CẢ mẫu mới "A1203 1212" lẫn mẫu cũ "A2.23.08 12/12"',
    mNew[0]?.item.job.id === 'job-a' && mNew[0]?.isHighConfidence &&
      mOld[0]?.item.job.id === 'job-b' && mOld[0]?.isHighConfidence
  );
}

// =========================================================================
// 2. THU MỘT PHẦN NHIỀU LẦN, ĐỒNG BỘ 2 MÁY & KHỚP SỐ LIỆU 5 MÀN HÌNH
// =========================================================================
console.log('\n=== 2. Thu một phần nhiều lần, gộp payments 2 máy theo id & khớp 5 màn ===');
{
  // Migration dữ liệu "Thu một phần" cũ -> 1 PaymentEntry
  const legacyPartialJob = {
    id: 'job-legacy-partial',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'da_xong',
    paymentStatus: 'thu_mot_phan',
    paidAmount: 400_000,
    paidDate: '2026-12-01',
    paymentNote: 'Khách CK đợt 1',
    executionDate: '2026-12-01',
    collectedAmount: 1_000_000,
    totalCost: 400_000,
    commissionAmount: 0,
    profit: 600_000,
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const mig = migrateLegacyPartialPaymentJob(legacyPartialJob, { deviceId: 'dev-A', nowISO: '2026-12-02T00:00:00Z' });
  check(
    'Migration "Thu một phần" cũ tạo 1 lần thu 400k, tự suy method CK & còn nợ 600k',
    mig.migrated === true &&
      mig.job.payments?.length === 1 &&
      mig.job.payments[0].amount === 400_000 &&
      mig.job.payments[0].method === 'chuyen_khoan' &&
      getJobPaidAmount(mig.job) === 400_000 &&
      getJobRemainingDebt(mig.job) === 600_000
  );

  // Sửa / xóa từng lần thu -> trạng thái tự suy lại
  const pId1 = mig.job.payments[0].id;
  const afterEdit = updatePaymentEntryInJob({
    job: mig.job,
    entryId: pId1,
    patch: { amount: 500_000 },
    deviceId: 'dev-A',
    nowISO: '2026-12-03T00:00:00Z',
  });
  check('Sửa lần thu lên 500k -> paid=500k, debt=500k, status=thu_mot_phan', getJobPaidAmount(afterEdit) === 500_000 && getJobRemainingDebt(afterEdit) === 500_000);

  const afterDel = deletePaymentEntryInJob({
    job: afterEdit,
    entryId: pId1,
    deviceId: 'dev-A',
    nowISO: '2026-12-04T00:00:00Z',
  });
  check('Xóa mềm lần thu duy nhất -> tự quay về chua_thu, nợ 1.000.000đ', getEffectivePaymentStatus(afterDel) === 'chua_thu' && getJobRemainingDebt(afterDel) === 1_000_000);

  // 2 MÁY CÙNG THÊM LẦN THU OFFLINE TRÊN CÙNG 1 VIỆC -> GỘP THEO ID KHÔNG MẤT LẦN NÀO!
  const baseJob = {
    id: 'job-shared-pay',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    payments: [],
    paidAmount: 0,
    executionDate: '2026-12-05',
    collectedAmount: 900_000,
    totalCost: 300_000,
    commissionAmount: 0,
    profit: 600_000,
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: [],
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
    deviceId: 'dev-A',
  };
  const phoneAJob = addPaymentEntryToJob({
    job: baseJob,
    amount: 250_000,
    date: '2026-12-05',
    method: 'tien_mat',
    source: 'manual',
    note: 'Thu đợt 1 trên máy anh',
    deviceId: 'dev-A',
    nowISO: '2026-12-05T08:00:00.000Z',
    idGenerator: () => 'pay-entry-A',
  }).job;

  const phoneBJob = addPaymentEntryToJob({
    job: baseJob,
    amount: 350_000,
    date: '2026-12-05',
    method: 'chuyen_khoan',
    source: 'ai_receipt',
    note: 'Thu đợt 2 trên máy vợ',
    deviceId: 'dev-B',
    nowISO: '2026-12-05T09:00:00.000Z',
    idGenerator: () => 'pay-entry-B',
  }).job;

  const snapA = buildDeviceSnapshot({
    deviceId: 'dev-A',
    deviceName: 'Máy anh',
    dataset: { ...emptyDataset(), jobs: [phoneAJob] },
    settings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    exportedAt: '2026-12-05T08:05:00.000Z',
  });
  const snapB = buildDeviceSnapshot({
    deviceId: 'dev-B',
    deviceName: 'Máy vợ',
    dataset: { ...emptyDataset(), jobs: [phoneBJob] },
    settings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-B' },
    exportedAt: '2026-12-05T09:05:00.000Z',
  });

  // Máy A nhận Máy B, và Máy B nhận Máy A -> CẢ 2 PHẢI CÓ ĐỦ CẢ 2 LẦN THU (250k + 350k = 600k, nợ 300k)!
  const mergedOnA = mergeAllRemoteSnapshots({
    localDataset: { ...emptyDataset(), jobs: [phoneAJob] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    localDeviceName: 'Máy anh',
    remoteSnapshots: [snapB],
  });
  const mergedOnB = mergeAllRemoteSnapshots({
    localDataset: { ...emptyDataset(), jobs: [phoneBJob] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-B' },
    localDeviceName: 'Máy vợ',
    remoteSnapshots: [snapA],
  });
  const jobAfterA = mergedOnA.mergedDataset.jobs[0];
  const jobAfterB = mergedOnB.mergedDataset.jobs[0];

  check(
    '2 máy cùng thêm lần thu -> Máy A giữ cả 2 lần (600k đã thu, 300k còn nợ)',
    jobAfterA.payments?.length === 2 &&
      getJobPaidAmount(jobAfterA) === 600_000 &&
      getJobRemainingDebt(jobAfterA) === 300_000 &&
      getEffectivePaymentStatus(jobAfterA) === 'thu_mot_phan'
  );
  check(
    'Máy B cũng hội tụ đúng 2 lần thu (600k đã thu, 300k còn nợ)',
    jobAfterB.payments?.length === 2 &&
      getJobPaidAmount(jobAfterB) === 600_000 &&
      getJobRemainingDebt(jobAfterB) === 300_000
  );

  // Đồng bộ lặp lại 3 lần liên tiếp -> 0 thay đổi (chống vòng lặp!)
  const snapA2 = buildDeviceSnapshot({
    deviceId: 'dev-A',
    deviceName: 'Máy anh',
    dataset: mergedOnA.mergedDataset,
    settings: mergedOnA.mergedSettings,
    exportedAt: '2026-12-05T09:10:00.000Z',
  });
  let loopTotalPulled = 0;
  let curDs = mergedOnB.mergedDataset;
  for (let i = 0; i < 3; i++) {
    const r = mergeAllRemoteSnapshots({
      localDataset: curDs,
      localSettings: mergedOnB.mergedSettings,
      localDeviceName: 'Máy vợ',
      remoteSnapshots: [snapA2],
    });
    loopTotalPulled += r.totalPulled;
    curDs = r.mergedDataset;
  }
  check('Đồng bộ lặp 3 lần sau khi gộp payments -> sinh 0 thay đổi (chống vòng lặp)', loopTotalPulled === 0, `pulled=${loopTotalPulled}`);

  // ĐỐI CHIẾU 5 MÀN HÌNH CHƯA THU PHẢI KHỚP 100% NHAU (cùng dùng paymentEngine!)
  const apt1 = { id: 'apt-1', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01', detailAddress: '', ownerContactId: 'ct-1' };
  const ct1 = { id: 'ct-1', name: 'Anh Bình', phone: '0909123456', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const jobUnpaidFull = {
    id: 'job-unpaid-2',
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    payments: [],
    paidAmount: 0,
    executionDate: '2026-12-08',
    collectedAmount: 450_000,
    totalCost: 150_000,
    commissionAmount: 0,
    profit: 300_000,
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: [],
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  };
  // Tổng chưa thu phải = 300.000 (jobAfterA) + 450.000 (jobUnpaidFull) = 750.000đ; đã thu = 600.000đ
  const fiveScreenJobs = [jobAfterA, jobUnpaidFull];

  const screen1Briefing = computeMorningBriefing({
    todayISO: '2026-12-12',
    apartments: [apt1],
    machines: [],
    contacts: [ct1],
    jobs: fiveScreenJobs,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    aiPeriodicRuns: [],
    settings: DEFAULT_SETTINGS,
  });
  const screen2Care = buildCareList({
    todayISO: '2026-12-12',
    apartments: [apt1],
    machines: [],
    contacts: [ct1],
    jobs: fiveScreenJobs,
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  }).filter((c) => c.category === 'chua_thanh_toan');
  const screen3Tags = evaluateApartmentTags({
    apartment: apt1,
    allApartments: [apt1],
    machines: [],
    contacts: [ct1],
    jobs: fiveScreenJobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const screen4VoiceQA = executeStructuredStatsQuery({
    query: { metric: 'unpaid_receivables', periodType: 'all_time' },
    jobs: fiveScreenJobs,
    apartments: [apt1],
    contacts: [ct1],
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    stockMovements: [],
    referrers: [],
    todayISO: '2026-12-12',
  });
  const screen5Stats = computePeriodStats({
    mode: 'month',
    periodKey: '2026-12',
    jobs: fiveScreenJobs,
    apartments: [apt1],
    contacts: [ct1],
    packages: DEFAULT_PACKAGES,
  });

  const expectedUnpaid = 750_000;
  const expectedPaid = 600_000;
  check(
    '5 màn hình khớp 100% số tiền chưa thu (750.000đ) & đã thu (600.000đ)',
    screen1Briefing.unpaidAmount === expectedUnpaid &&
      screen1Briefing.unpaidCount === 2 &&
      screen2Care.length === 2 &&
      screen3Tags.effectiveTags.includes('cham_thanh_toan') &&
      screen4VoiceQA.primaryValueText.includes('750.000') &&
      screen4VoiceQA.jobs.length === 2 &&
      screen5Stats.unpaidRevenue === expectedUnpaid &&
      screen5Stats.paidRevenue === expectedPaid,
    `briefing=${screen1Briefing.unpaidAmount}, care=${screen2Care.length}, qa=${screen4VoiceQA.primaryValueText}, stats=${screen5Stats.unpaidRevenue}/${screen5Stats.paidRevenue}`
  );
}

// =========================================================================
// 3. CHỐNG KHỚP TRÙNG BIÊN LAI AI & THIẾU / THỪA TIỀN
// =========================================================================
console.log('\n=== 3. Chống khớp trùng biên lai AI (mã GD / hash ảnh / giờ CK) & thiếu/thừa ===');
{
  const fakeImgBytes = new TextEncoder().encode('fake-bank-transfer-screenshot-bytes-001');
  const imgHash = await computeImageSha256Hex(fakeImgBytes);
  const usedFp = {
    id: 'fp-1',
    referenceCode: 'FT26346001234',
    imageHash: imgHash,
    amount: 450_000,
    transferDateISO: '2026-12-12',
    transferTimeHHmm: '14:25',
    jobIds: ['job-1'],
    jobSummary: 'A1203 – Anh Hùng (12/12/2026)',
    createdAt: '2026-12-12T07:30:00Z',
    updatedAt: '2026-12-12T07:30:00Z',
    deviceId: 'dev-A',
    deleted: false,
  };

  const dupByRef = findDuplicateBankReceipt({
    referenceCode: 'ft26346001234',
    amount: 450_000,
    existingFingerprints: [usedFp],
  });
  const dupByHash = findDuplicateBankReceipt({
    imageHash: imgHash,
    amount: 450_000,
    existingFingerprints: [usedFp],
  });
  const dupByTime = findDuplicateBankReceipt({
    amount: 450_000,
    transferDateISO: '2026-12-12',
    transferTimeHHmm: '14:25',
    existingFingerprints: [usedFp],
  });
  const freshReceipt = findDuplicateBankReceipt({
    referenceCode: 'FT999999',
    imageHash: '0123456789abcdef0123456789abcdef',
    amount: 450_000,
    transferDateISO: '2026-12-12',
    transferTimeHHmm: '16:10',
    existingFingerprints: [usedFp],
  });

  check(
    'Phát hiện trùng theo mã GD, hash ảnh & số tiền+giờ CK kèm cảnh báo "Biên lai này đã ghi cho việc …"',
    dupByRef.isDuplicate &&
      dupByRef.warningMessage?.includes('Biên lai này đã ghi cho việc A1203') &&
      dupByHash.isDuplicate &&
      dupByTime.isDuplicate &&
      !freshReceipt.isDuplicate
  );

  // Thiếu tiền -> partial; Thừa tiền -> overpay + gợi ý trả nhiều việc cùng căn
  const aptMulti = { id: 'apt-m', project: 'Rivana', unitCode: 'B1.02.03', normalizedUnitCode: 'B1.02.03', detailAddress: '' };
  const ctMulti = { id: 'ct-m', name: 'Chị Hoa', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const multiUnpaid = computeReceivablesSummary({
    apartments: [aptMulti],
    contacts: [ctMulti],
    jobs: [
      { id: 'jm-1', apartmentId: 'apt-m', contactId: 'ct-m', status: 'da_xong', paymentStatus: 'chua_thu', executionDate: '2026-12-01', collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [] },
      { id: 'jm-2', apartmentId: 'apt-m', contactId: 'ct-m', status: 'da_xong', paymentStatus: 'chua_thu', executionDate: '2026-12-10', collectedAmount: 450_000, totalCost: 150_000, commissionAmount: 0, profit: 300_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [] },
    ],
  }).items;

  const partialMatch = matchBankTransferToUnpaidJobs({
    amount: 200_000,
    content: 'B1 02 03 1012',
    transferDateISO: '2026-12-10',
    unpaidItems: multiUnpaid,
  });
  const overpayMatch = matchBankTransferToUnpaidJobs({
    amount: 750_000,
    content: 'B1 02 03',
    transferDateISO: '2026-12-12',
    unpaidItems: multiUnpaid,
  });
  const alloc = suggestMultiJobAllocationForOverpay({
    amount: 750_000,
    apartmentId: 'apt-m',
    unpaidItems: multiUnpaid,
  });
  check(
    'CK nhỏ hơn nợ -> partial; CK lớn hơn nợ -> overpay & gợi ý gộp 2 việc cùng căn (300k + 450k = 750k)',
    partialMatch[0]?.amountRelation === 'partial' &&
      overpayMatch[0]?.amountRelation === 'overpay' &&
      alloc.sameApartmentItems.length === 2 &&
      alloc.matchesExactSum === true
  );
}

// =========================================================================
// 4. TDS THEO TỪNG MÁY & ĐIỂM ĐO: MÁY LÕI KHOÁNG KHÔNG BỊ BÁO GIẢ Ở MỌI NƠI
// =========================================================================
console.log('\n=== 4. TDS theo điểm đo — máy có lõi khoáng KHÔNG báo giả ở 5 nơi ===');
{
  const aptMin = { id: 'apt-min', project: 'Rivana', unitCode: 'A3.09.09', normalizedUnitCode: 'A3.09.09', detailAddress: '', ownerContactId: 'ct-min' };
  const ctMin = { id: 'ct-min', name: 'Chị Loan', phone: '0909888777', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const macMineral = { id: 'mac-min', apartmentId: 'apt-min', brand: 'Karofi', model: 'KAQ-U95 PRO', defaultTdsPoint: 'voi_cuoi' };
  const mineralJobs = [
    { id: 'jmin-1', apartmentId: 'apt-min', machineId: 'mac-min', contactId: 'ct-min', status: 'da_xong', executionDate: '2026-06-01', tdsIn: 140, tdsOut: 65, tdsPoint: 'voi_cuoi', collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-06-01T00:00:00Z' },
    { id: 'jmin-2', apartmentId: 'apt-min', machineId: 'mac-min', contactId: 'ct-min', status: 'da_xong', executionDate: '2026-09-01', tdsIn: 145, tdsOut: 69, tdsPoint: 'voi_cuoi', collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-09-01T00:00:00Z' },
    { id: 'jmin-3', apartmentId: 'apt-min', machineId: 'mac-min', contactId: 'ct-min', status: 'da_xong', executionDate: '2026-12-12', tdsIn: 150, tdsOut: 72, tdsPoint: 'voi_cuoi', collectedAmount: 300_000, totalCost: 100_000, commissionAmount: 0, profit: 200_000, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: ['loi_tho'], createdAt: '2026-12-12T00:00:00Z' },
  ];

  // Kiểm tra TẤT CẢ 5 nơi dùng TDS: Today, Morning Briefing, Care List, Customer Tags, Service Receipt!
  const todayRo = getMachinesNeedingRoCheck({ machines: [macMineral], apartments: [aptMin], contacts: [ctMin], jobs: mineralJobs, settings: DEFAULT_SETTINGS });
  const briefingMin = computeMorningBriefing({
    todayISO: '2026-12-12',
    apartments: [aptMin],
    machines: [macMineral],
    contacts: [ctMin],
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
  const careMin = buildCareList({
    todayISO: '2026-12-12',
    apartments: [aptMin],
    machines: [macMineral],
    contacts: [ctMin],
    jobs: mineralJobs,
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  }).filter((c) => c.category === 'kiem_tra_mang_ro');
  const tagsMin = evaluateApartmentTags({
    apartment: aptMin,
    allApartments: [aptMin],
    machines: [macMineral],
    contacts: [ctMin],
    jobs: mineralJobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const receiptMin = buildServiceReceiptModel({
    job: mineralJobs[2],
    apartment: aptMin,
    machine: macMineral,
    ownerContact: ctMin,
    allJobs: mineralJobs,
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });

  check(
    'Máy có lõi khoáng (Vòi cuối 65→69→72 ppm) KHÔNG bị báo giả ở Hôm nay, Bản tin sáng, Chăm sóc, Nhãn & Phiếu dịch vụ',
    todayRo.length === 0 &&
      briefingMin.roCheckCount === 0 &&
      careMin.length === 0 &&
      !tagsMin.effectiveTags.includes('canh_bao_tds') &&
      receiptMin.tdsNeedsRoCheck === false
  );

  // Dữ liệu cũ không có tdsPoint -> chuyển sang Nước sau lõi RO kèm cờ tdsLegacyUncertainPoint và KHÔNG dùng ngưỡng tuyệt đối 50 ppm (6B.2)
  const legacyNoPointHealth = evaluateMachineTdsHealth({
    machineId: 'mac-old',
    jobs: [{ id: 'jold-1', machineId: 'mac-old', apartmentId: 'a', status: 'da_xong', executionDate: '2026-01-01', tdsOut: 78, createdAt: '2026-01-01T00:00:00Z' }],
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Dữ liệu cũ không có điểm đo -> gắn cờ dữ liệu cũ (tdsLegacyUncertainPoint) & KHÔNG cảnh báo theo ngưỡng tuyệt đối 50 ppm',
    legacyNoPointHealth.latestRo?.tdsAfterRo === 78 &&
      legacyNoPointHealth.latestRo?.tdsLegacyUncertainPoint === true &&
      legacyNoPointHealth.needsRoCheck === false
  );

  // Nước sau cụm lõi chức năng (lõi khoáng) lệch quá ±40 ppm so với mốc nền máy (70.5 -> 120) -> CHỈ ghi chú nhẹ lõi chức năng, KHÔNG cảnh báo màng RO (6B.2)
  const mineralJump = evaluateSingleTdsPreview({
    machineId: 'mac-min',
    draftTdsAfterFunctional: 120,
    draftDateISO: '2026-12-20',
    jobs: mineralJobs,
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Nước sau cụm lõi chức năng lệch > ±40 ppm so với mốc nền máy (70.5 -> 120) -> CHỈ ghi chú nhẹ lõi chức năng, KHÔNG cảnh báo màng RO',
    mineralJump.needsRoCheck === false &&
      mineralJump.functionalAbnormal === true &&
      mineralJump.functionalNote === 'Lõi chức năng thay đổi bất thường'
  );

  // Sau màng RO: TDS vào 200, TDS ra 25 (<= 50 ppm) nhưng tỷ lệ loại bỏ = 87.5% < 90% -> CẢNH BÁO!
  const lowRejectHealth = evaluateMachineTdsHealth({
    machineId: 'mac-ro',
    jobs: [{ id: 'jro-1', machineId: 'mac-ro', apartmentId: 'a', status: 'da_xong', executionDate: '2026-12-12', tdsIn: 200, tdsOut: 25, tdsPoint: 'sau_mang_ro', createdAt: '2026-12-12T00:00:00Z' }],
    settings: { tdsMaxThreshold: 50, tdsJumpThreshold: 20, tdsMinRejectionPercent: 90 },
  });
  check(
    'Sau màng RO: tỷ lệ loại bỏ 87.5% (< 90%) dù TDS ra 25 <= 50 -> vẫn cảnh báo lowRejection',
    lowRejectHealth.needsRoCheck === true && lowRejectHealth.lowRejection === true && lowRejectHealth.exceedsThreshold === false
  );
}

// =========================================================================
// 5. BẢO VỆ ĐỒNG BỘ KHÁC PHIÊN BẢN & MERGE KHÔNG XÓA TRƯỜNG VẮNG MẶT
// =========================================================================
console.log('\n=== 5. Bảo vệ đồng bộ khác phiên bản & merge không xóa trường vắng mặt ===');
{
  const futureSnap = {
    schemaVersion: CURRENT_SYNC_SCHEMA_VERSION + 1,
    deviceId: 'dev-new',
    deviceName: 'Máy mới',
    exportedAt: '2026-12-12T10:00:00Z',
    tables: emptyDataset(),
  };
  const compat = checkRemoteSchemaCompatibility([futureSnap], CURRENT_SYNC_SCHEMA_VERSION);
  check(
    'Máy schema cũ gặp file Drive schema cao hơn -> CHẶN đẩy & báo "Máy này cần cập nhật trước khi đồng bộ"',
    compat.compatible === false &&
      compat.message?.includes('Máy này cần cập nhật trước khi đồng bộ') &&
      compat.blockingDevices.length === 1
  );

  // Merge không phá hủy trường vắng mặt (undefined !== '')
  const recWithFutureField = {
    id: 'apt-x',
    project: 'Rivana',
    unitCode: 'A1.01.01',
    normalizedUnitCode: 'A1.01.01',
    detailAddress: '',
    notes: 'Ghi chú cũ',
    futureFeatureField: 'giá-trị-của-bản-mới',
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-12T08:00:00Z',
    deviceId: 'dev-A',
  };
  const recEditedOnOlderApp = {
    id: 'apt-x',
    project: 'Rivana',
    unitCode: 'A1.01.01',
    normalizedUnitCode: 'A1.01.01',
    detailAddress: '',
    notes: '', // Cố tình xóa trống notes (rỗng != vắng mặt!)
    // Không có key futureFeatureField!
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-12T09:00:00Z', // Mới hơn -> thắng LWW
    deviceId: 'dev-B',
  };

  const mergedNoLoss = mergeAllRemoteSnapshots({
    localDataset: { ...emptyDataset(), apartments: [recWithFutureField] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    localDeviceName: 'Máy A',
    remoteSnapshots: [
      {
        schemaVersion: CURRENT_SYNC_SCHEMA_VERSION - 1, // máy bản cũ hơn chưa có futureFeatureField
        deviceId: 'dev-B',
        deviceName: 'Máy B',
        exportedAt: '2026-12-12T09:05:00Z',
        tables: { ...emptyDataset(), apartments: [recEditedOnOlderApp] },
      },
    ],
  });
  const mergedApt = mergedNoLoss.mergedDataset.apartments[0];
  check(
    'Merge không xóa trường vắng mặt (giữ futureFeatureField), nhưng tôn trọng giá trị rỗng tường minh (notes="")',
    mergedApt.futureFeatureField === 'giá-trị-của-bản-mới' && mergedApt.notes === ''
  );
}

// =========================================================================
// 6. NHÃN KHÁCH NHẠY CẢM (ẨN MẶC ĐỊNH & KHÔNG BAO GIỜ LỌT VÀO PROMPT SOẠN TIN)
// =========================================================================
console.log('\n=== 6. Nhãn riêng tư ẩn mặc định & tuyệt đối không lọt vào prompt AI gửi khách ===');
{
  const mixedTags = ['khach_moi', 'khach_so_gia', 'cham_thanh_toan', 'canh_bao_tds', 'tiem_nang_mua_may'];
  const hiddenByDefault = filterVisibleApartmentTags(mixedTags, false);
  check(
    'Mặc định ẩn toàn bộ nhãn riêng tư, chỉ giữ nhãn công khai',
    hiddenByDefault.length === 2 &&
      hiddenByDefault.includes('khach_moi') &&
      hiddenByDefault.includes('canh_bao_tds') &&
      !PRIVATE_CUSTOMER_TAGS.some((pt) => hiddenByDefault.includes(pt))
  );

  const dirtyContext =
    'Căn A1.01.01, nhãn: Khách quen, Khách so giá, Chậm thanh toán, Khách thuê hay đổi, Tiềm năng mua máy, khach_so_gia, cham_thanh_toan';
  const promptRewrite = buildMessageRewritePrompt({
    originalMessage: 'Chào anh/chị, đến kỳ thay 3 lõi thô 300.000đ ạ.',
    style: 'lich_su',
    customerContext: dirtyContext,
    domainContext: dirtyContext,
  });
  const promptCare = buildCareMessagePrompt({
    careContext: dirtyContext,
    defaultDraft: 'Chào anh/chị, máy lọc nước đến hạn thay lõi ạ.',
    roleLabel: 'Chủ nhà',
    domainContext: dirtyContext,
  });
  const promptReceipt = buildReceiptCommentPrompt({
    machineLabel: 'Karofi U95',
    replacedSummary: '3 lõi thô',
    notes: dirtyContext,
    domainContext: dirtyContext,
  });

  const allCustomerPrompts = [promptRewrite, promptCare, promptReceipt].join('\n');
  const leakedPrivateLabel = PRIVATE_CUSTOMER_TAGS.find(
    (tag) =>
      allCustomerPrompts.toLowerCase().includes(CUSTOMER_TAG_LABELS[tag].toLowerCase()) ||
      allCustomerPrompts.toLowerCase().includes(tag)
  );
  check(
    'Prompt AI soạn tin nhắn, chăm sóc & nhận xét phiếu TUYỆT ĐỐI không chứa bất kỳ nhãn riêng tư nào',
    leakedPrivateLabel === undefined,
    leakedPrivateLabel ? `Bị lọt nhãn: ${leakedPrivateLabel}` : ''
  );
}

// =========================================================================
// 7. GIỚI HẠN GỬI HÀNG LOẠT AN TOÀN (ĐẾM CHUNG CẢ 2 MÁY QUA ĐỒNG BỘ)
// =========================================================================
console.log('\n=== 7. Giới hạn tin gửi hàng loạt/ngày đếm chung cả 2 máy ===');
{
  const dateVN = '2026-12-12';
  const rowA = buildUpdatedDeviceBatchCountRow({
    dateISO: dateVN,
    deviceId: 'dev-A',
    delta: 12,
    nowISO: '2026-12-12T03:00:00Z',
  });
  const rowB = buildUpdatedDeviceBatchCountRow({
    dateISO: dateVN,
    deviceId: 'dev-B',
    delta: 8,
    nowISO: '2026-12-12T04:00:00Z',
  });

  const syncedCounts = mergeAllRemoteSnapshots({
    localDataset: { ...emptyDataset(), dailyBatchSendCounts: [rowA] },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A' },
    localDeviceName: 'Máy A',
    remoteSnapshots: [
      {
        schemaVersion: CURRENT_SYNC_SCHEMA_VERSION,
        deviceId: 'dev-B',
        deviceName: 'Máy B',
        exportedAt: '2026-12-12T04:05:00Z',
        tables: { ...emptyDataset(), dailyBatchSendCounts: [rowB] },
      },
    ],
  }).mergedDataset.dailyBatchSendCounts;

  const status = computeDailyBatchSendStatus({
    counts: syncedCounts ?? [],
    dateISO: dateVN,
    limit: 20,
  });
  check(
    'Máy A gửi 12 + Máy B gửi 8 -> đồng bộ đếm chung đúng 20/20 & kích hoạt dừng gửi hàng loạt',
    status.usedToday === 20 && status.remainingToday === 0 && status.isLimitReached === true
  );
}

// =========================================================================
// 8. ĐỐI SOÁT HOA HỒNG: MẶC ĐỊNH KHÔNG LỘ TIỀN THU KHÁCH
// =========================================================================
console.log('\n=== 8. Đối soát hoa hồng mặc định ẩn tiền thu từng việc ===');
{
  const ref = { id: 'r1', name: 'Chị Uyên', customCommissionType: 'fixed', customCommissionValue: 45_000 };
  const apts = [{ id: 'a1', project: 'Rivana', unitCode: 'A1.05.02', normalizedUnitCode: 'A1.05.02', detailAddress: '' }];
  const cts = [{ id: 'c1', name: 'Nguyễn Văn Hùng', role: 'chu_nha', source: 'nguoi_gioi_thieu' }];
  const jobs = [
    {
      id: 'j1',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'da_xong',
      executionDate: '2026-12-10',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      collectedAmount: 1_850_000,
      totalCost: 900_000,
      referrerId: 'r1',
      commissionAmount: 45_000,
      commissionStatus: 'chua_tra',
      profit: 905_000,
    },
  ];

  const stDefault = buildReferrerCommissionStatement({
    referrer: ref,
    jobs,
    apartments: apts,
    contacts: cts,
    monthKey: '2026-12',
  });
  check(
    'Mặc định tin đối soát hiện mã căn, ngày, loại việc, HH 45.000đ nhưng KHÔNG lộ tiền khách trả (1.850.000đ)',
    stDefault.messageText.includes('A1.05.02') &&
      stDefault.messageText.includes('10/12/2026') &&
      stDefault.messageText.includes('Thay lõi') &&
      stDefault.messageText.includes('45.000đ') &&
      !stDefault.messageText.includes('1.850.000đ')
  );

  const stWithRev = buildReferrerCommissionStatement({
    referrer: ref,
    jobs,
    apartments: apts,
    contacts: cts,
    monthKey: '2026-12',
    includeCollectedAmount: true,
  });
  check('Khi bật công tắc "Hiện tiền thu từng việc" -> hiển thị đầy đủ 1.850.000đ', stWithRev.messageText.includes('1.850.000đ'));
}

// =========================================================================
// 9. NÉN ẢNH PHIẾU DỊCH VỤ (CẠNH DÀI <= 1600PX, MỤC TIÊU <= 300KB)
// =========================================================================
console.log('\n=== 9. Nén ảnh phiếu dịch vụ (cạnh dài <= 1600px, mục tiêu <= 300KB) ===');
{
  const dim = computeTargetResizeDimensions(1200, 2400, RECEIPT_STORAGE_MAX_LONG_EDGE);
  check(
    'Thu gọn kích thước giữ tỷ lệ về cạnh dài tối đa 1600px (1200x2400 -> 800x1600) & trần 300KB',
    dim.width === 800 && dim.height === 1600 && RECEIPT_STORAGE_MAX_BYTES === 300 * 1024
  );
}

// =========================================================================
// 10. MẶC ĐỊNH THANH TOÁN & VIỆC 0Đ + BẢO TOÀN EXCEL LỆCH 0Đ
// =========================================================================
console.log('\n=== 10. Mặc định thanh toán việc mới (>0đ = Chưa thu, 0đ = không nợ/không QR) & Excel 0đ ===');
{
  check('Việc mới có tổng > 0 mặc định "chua_thu"', createDefaultNewJobPaymentStatus(300_000) === 'chua_thu');

  const apt0 = { id: 'apt-0', project: 'Rivana', unitCode: 'B2.01.01', normalizedUnitCode: 'B2.01.01', detailAddress: '', ownerContactId: 'ct-0' };
  const ct0 = { id: 'ct-0', name: 'Anh Khánh', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const freeWarrantyJob = {
    id: 'job-0d',
    apartmentId: 'apt-0',
    contactId: 'ct-0',
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    executionDate: '2026-11-01', // Quá 30 ngày!
    collectedAmount: 0,
    totalCost: 0,
    commissionAmount: 0,
    profit: 0,
    serviceTypes: ['bao_hanh'],
    items: [],
    coreGroupsReplaced: [],
    createdAt: '2026-11-01T00:00:00Z',
  };

  const rec0 = computeReceivablesSummary({ jobs: [freeWarrantyJob], apartments: [apt0], contacts: [ct0] });
  const tags0 = evaluateApartmentTags({
    apartment: apt0,
    allApartments: [apt0],
    machines: [],
    contacts: [ct0],
    jobs: [freeWarrantyJob],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const receipt0 = buildServiceReceiptModel({
    job: freeWarrantyJob,
    apartment: apt0,
    ownerContact: ct0,
    allJobs: [freeWarrantyJob],
    settings: {
      ...DEFAULT_SETTINGS,
      bankAccount: { bankBin: '970436', bankCode: 'VCB', bankName: 'Vietcombank', accountNumber: '0123456789', accountName: 'HOANG' },
    },
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });

  check(
    'Việc 0đ: nợ=0, không vào Chưa thu, không tạo QR, không gắn nhãn Chậm thanh toán',
    getJobRemainingDebt(freeWarrantyJob) === 0 &&
      rec0.totalJobs === 0 &&
      canCreatePaymentQr(freeWarrantyJob) === false &&
      receipt0.vietQrPayload === undefined &&
      !tags0.effectiveTags.includes('cham_thanh_toan')
  );

  // Kiểm tra bảo toàn dữ liệu Excel gốc (lệch 0đ)
  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const wb = XLSX.read(fs.readFileSync(xlsxPath), { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
    const done = parsed.jobs.filter((j) => !j.deleted && j.status === 'da_xong');
    const rev = done.reduce((s, j) => s + (j.collectedAmount || 0), 0);
    const cost = done.reduce((s, j) => s + (j.totalCost || 0), 0);
    const comm = done.reduce((s, j) => s + (j.commissionAmount || 0), 0);
    const profit = rev - cost - comm;
    const recLegacy = computeReceivablesSummary({ jobs: parsed.jobs, apartments: parsed.apartments, contacts: parsed.contacts });
    check(
      'Bảo toàn 100% Excel cũ: 92 việc, DT 56.810.000đ, Vốn 29.289.000đ, HH 180.000đ, Lãi 27.341.000đ, Nợ 0đ',
      done.length === 92 &&
        rev === 56_810_000 &&
        cost === 29_289_000 &&
        comm === 180_000 &&
        profit === 27_341_000 &&
        recLegacy.totalUnpaidAmount === 0
    );
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6B.1: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
