/**
 * Kiểm thử Chặng 6F – Chẩn đoán sự cố → Tích chọn nguyên nhân → Phiếu dịch vụ gửi khách
 * Chạy bằng: node scripts/test-stage6f.mjs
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
import { validateAndFilterTroubleshooterJSON } from '../src/ai/schemas.ts';
import {
  buildInspectionFindingsFromSelection,
  buildTroubleshooterToJobPrefill,
  createInitialCauseSelections,
  findSingleScheduledJobForApartment,
  mergeInspectionFindings,
  normalizeInspectionFindings,
} from '../src/utils/inspectionFindingsHelper.ts';
import { buildQuickJobRecord } from '../src/utils/quickJobFormHelper.ts';
import {
  buildServiceReceiptModel,
  buildServiceReceiptSummaryText,
} from '../src/utils/serviceReceiptRenderer.ts';
import {
  buildCustomerViewModel,
  buildCustomerViewPlainText,
} from '../src/utils/visualHistoryEngine.ts';
import {
  buildDeviceSnapshot,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeTableLWW,
} from '../src/utils/syncMerge.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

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

const settings = {
  ...DEFAULT_SETTINGS,
  businessProfile: {
    displayName: 'Hoàng Lọc Nước',
    phone: '0988777666',
    zaloPhone: '0988777666',
    serviceArea: 'Rivana & Thuận An',
    shortBio: 'Thợ máy lọc nước tận tâm',
    defaultTone: 'than_thien',
  },
  bankAccount: {
    bankBin: '970436',
    bankCode: 'VCB',
    bankName: 'Vietcombank',
    accountNumber: '0123456789',
    accountName: 'NGUYEN HOANG',
  },
};

const apt = {
  id: 'apt-6f-1',
  project: 'Rivana',
  unitCode: 'A2.18.06',
  normalizedUnitCode: 'A2.18.06',
  detailAddress: 'A2.18.06 Rivana',
  ownerContactId: 'ct-6f-1',
  occupancyHistory: [{ contactId: 'ct-6f-1', role: 'chu_nha', isCurrent: true }],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const contact = {
  id: 'ct-6f-1',
  name: 'Anh Minh',
  phone: '0909555666',
  role: 'chu_nha',
  source: 'zalo_tu_nhan',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const machine = {
  id: 'mac-6f-1',
  apartmentId: apt.id,
  brand: 'Karofi',
  model: 'KAQ-U95',
  machineType: 'ro_de_gam',
  coreCount: 10,
  purchaseDate: { isoDate: '2024-05-01', precision: 'exact' },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const stockMap = new Map(DEFAULT_MATERIALS.map((m) => [m.id, 7]));
const rawAiTrouble = {
  summary: 'Máy chạy liên tục không ngắt, nước tinh khiết yếu',
  causes: [
    {
      title: 'Hỏng van áp cao không ngắt bơm',
      likelihood: 'cao',
      checkSteps: 'Dùng đồng hồ đo thông mạch 2 chân van áp cao khi khóa bình áp',
    },
    {
      title: 'Tắc lõi thô 1-2-3 làm thiếu áp đầu vào',
      likelihood: 'trung_binh',
      checkSteps: 'Tháo cốc lọc số 1 kiểm tra cặn bẩn và đo áp trước bơm',
    },
    {
      title: 'Hỏng van 1 chiều màng RO',
      likelihood: 'thap',
      checkSteps: 'Tháo dây nước tinh khiết sau vỏ màng kiểm tra nước chảy ngược',
    },
  ],
  recommendedMaterials: [
    {
      materialId: DEFAULT_MATERIALS[0].id,
      materialName: DEFAULT_MATERIALS[0].name,
      reason: 'Thay nếu lõi số 1 quá bẩn',
    },
  ],
};
const parsedTrouble = validateAndFilterTroubleshooterJSON(rawAiTrouble, {
  materials: DEFAULT_MATERIALS,
  stockByMaterialId: stockMap,
});

console.log('\n=== 1. CHỌN NGUYÊN NHÂN TỪ CHẨN ĐOÁN: MẶC ĐỊNH KHÔNG TÍCH, SỬA CÂU, CHỐNG RÒ RỈ ===');
{
  const initSel = createInitialCauseSelections(parsedTrouble.causes);
  const defaultSelected = buildInspectionFindingsFromSelection({
    causes: parsedTrouble.causes,
    selections: initSel,
    customFindings: [],
  });
  check(
    'Mặc định KHÔNG tích nguyên nhân nào sau khi AI trả kết quả',
    Object.values(initSel).every((s) => s.checked === false) && defaultSelected.length === 0,
    `defaultSelected=${JSON.stringify(defaultSelected)}`
  );

  // Thợ tích nguyên nhân #1 (sửa câu gọn gửi khách), KHÔNG tích #2, tích #3 (giữ mặc định) + gõ 1 nguyên nhân khác
  const editedSel = {
    ...initSel,
    0: { checked: true, receiptText: 'Van áp cao kẹt tiếp điểm, máy không tự ngắt' },
    2: { checked: true, receiptText: initSel[2].receiptText },
  };
  const findings = buildInspectionFindingsFromSelection({
    causes: parsedTrouble.causes,
    selections: editedSel,
    customFindings: ['- Rò nhẹ khớp nối cút góc sau bình áp'],
  });
  check(
    'Chỉ nguyên nhân đã tích + nguyên nhân gõ tay đi vào danh sách, đúng câu đã sửa, bỏ dấu đầu dòng thừa',
    findings.length === 3 &&
      findings[0] === 'Van áp cao kẹt tiếp điểm, máy không tự ngắt' &&
      findings[1] === 'Hỏng van 1 chiều màng RO' &&
      findings[2] === 'Rò nhẹ khớp nối cút góc sau bình áp' &&
      !findings.some((f) => f.includes('Tắc lõi thô')),
    `findings=${JSON.stringify(findings)}`
  );

  const joined = findings.join('\n').toLowerCase();
  check(
    'Không rò rỉ mức khả năng, cách kiểm tra kỹ thuật, cảnh báo AI, tồn kho hay giá vốn vào danh sách kết quả kiểm tra',
    !joined.includes('khả năng cao') &&
      !joined.includes('trung bình') &&
      !joined.includes('ít gặp') &&
      !joined.includes('đồng hồ đo thông mạch') &&
      !joined.includes('gợi ý tham khảo từ ai') &&
      !joined.includes('kho:') &&
      !joined.includes('tồn kho'),
    `joined="${joined}"`
  );
}

console.log('\n=== 2. PHIẾU DỊCH VỤ & TIN ZALO & CHO KHÁCH XEM (CÓ DỮ LIỆU vs 0 DÒNG vs VIỆC CŨ) ===');
{
  const SENTINEL_IMPORT = 123457;
  const baseJob = {
    id: 'job-6f-base',
    apartmentId: apt.id,
    machineId: machine.id,
    contactId: contact.id,
    contactDate: '2026-12-16',
    executionDate: '2026-12-16',
    serviceTypes: ['sua_chua'],
    items: [
      {
        materialId: 'mat_van_ap_cao',
        name: 'Van áp cao',
        group: 'phu_kien',
        quantity: 1,
        importPrice: SENTINEL_IMPORT,
        refPrice: 150000,
      },
    ],
    totalCost: SENTINEL_IMPORT,
    totalRefPrice: 150000,
    collectedAmount: 250000,
    commissionAmount: 0,
    profit: 250000 - SENTINEL_IMPORT,
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    coreGroupsReplaced: [],
    symptoms: ['Máy chạy liên tục không ngắt'],
    actualCause: 'Ghi chú nội bộ Sổ tay sự cố: test đồng hồ van áp cao, vốn 123457đ',
    notes: 'Ghi chú nội bộ: khách khó tính, giá nhập 123.457đ',
    createdAt: '2026-12-16T08:00:00Z',
    updatedAt: '2026-12-16T08:00:00Z',
  };

  // 2A. Việc cũ không có trường inspectionFindings & việc có mảng rỗng [] -> Phiếu & Cho khách xem GIỐNG HỆT nhau và KHÔNG có mục Kết quả kiểm tra
  const legacyModel = buildServiceReceiptModel({
    job: baseJob,
    apartment: apt,
    machine,
    ownerContact: contact,
    allJobs: [baseJob],
    settings,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-16',
  });
  const legacyText = buildServiceReceiptSummaryText(legacyModel);

  const emptyFindingsJob = { ...baseJob, inspectionFindings: [] };
  const emptyModel = buildServiceReceiptModel({
    job: emptyFindingsJob,
    apartment: apt,
    machine,
    ownerContact: contact,
    allJobs: [emptyFindingsJob],
    settings,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-16',
  });
  const emptyText = buildServiceReceiptSummaryText(emptyModel);

  check(
    '0 nguyên nhân hoặc việc cũ không có trường -> Phiếu dịch vụ & tin Zalo GIỐNG HỆT cũ (không hiện mục Kết quả kiểm tra rỗng)',
    legacyModel.inspectionFindings === undefined &&
      emptyModel.inspectionFindings === undefined &&
      legacyText === emptyText &&
      !legacyText.includes('Kết quả kiểm tra'),
    `legacyHas=${legacyText.includes('Kết quả kiểm tra')}`
  );

  // 2B. Việc có 2 nguyên nhân đã tích -> Phiếu dịch vụ & tin Zalo & Cho khách xem hiện đúng, không rò rỉ dữ liệu kỹ thuật/nội bộ
  const withFindingsJob = {
    ...baseJob,
    id: 'job-6f-with-findings',
    inspectionFindings: [
      'Van áp cao kẹt tiếp điểm, máy không tự ngắt',
      'Rò nhẹ khớp nối cút góc sau bình áp',
    ],
  };
  const receiptWithFindings = buildServiceReceiptModel({
    job: withFindingsJob,
    apartment: apt,
    machine,
    ownerContact: contact,
    allJobs: [withFindingsJob],
    settings,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-16',
  });
  const receiptTextWithFindings = buildServiceReceiptSummaryText(receiptWithFindings);

  check(
    'Phiếu dịch vụ & tin Zalo hiện đủ mục "Kết quả kiểm tra" với đúng 2 dòng đã tích',
    receiptWithFindings.inspectionFindings?.length === 2 &&
      receiptTextWithFindings.includes('- Kết quả kiểm tra:') &&
      receiptTextWithFindings.includes('• Van áp cao kẹt tiếp điểm, máy không tự ngắt') &&
      receiptTextWithFindings.includes('• Rò nhẹ khớp nối cút góc sau bình áp'),
    receiptTextWithFindings
  );

  const receiptAll = JSON.stringify(receiptWithFindings) + '\n' + receiptTextWithFindings;
  check(
    'Phiếu dịch vụ KHÔNG rò rỉ mức khả năng, cách kiểm tra, cảnh báo AI, tồn kho, ghi chú nội bộ, actualCause hay giá vốn 123457',
    !receiptAll.includes('123457') &&
      !receiptAll.includes('123.457') &&
      !receiptAll.includes('khách khó tính') &&
      !receiptAll.includes('Sổ tay sự cố') &&
      !receiptAll.includes('Khả năng cao') &&
      !receiptAll.includes('gợi ý tham khảo từ AI'),
    'Phát hiện rò rỉ dữ liệu trên phiếu dịch vụ'
  );

  // 2C. Chế độ "Cho khách xem" (visualHistoryEngine)
  const cvLegacy = buildCustomerViewModel({
    apartment: apt,
    machines: [machine],
    jobs: [baseJob],
    photos: [],
    settings,
    today: '2026-12-16',
  });
  const cvLegacyText = buildCustomerViewPlainText(cvLegacy);

  const cvWith = buildCustomerViewModel({
    apartment: apt,
    machines: [machine],
    jobs: [withFindingsJob],
    photos: [],
    settings,
    today: '2026-12-16',
  });
  const cvWithText = buildCustomerViewPlainText(cvWith);

  check(
    'Cho khách xem: có mục "Kết quả kiểm tra" khi việc có dữ liệu, không có khi việc cũ/rỗng, và không lộ actualCause/notes/vốn',
    !cvLegacyText.includes('Kết quả kiểm tra') &&
      cvWith.timeline[0]?.inspectionFindings?.length === 2 &&
      cvWithText.includes('Kết quả kiểm tra:') &&
      cvWithText.includes('Van áp cao kẹt tiếp điểm, máy không tự ngắt') &&
      !cvWithText.includes('123457') &&
      !cvWithText.includes('Sổ tay sự cố') &&
      !cvWithText.includes('khách khó tính'),
    cvWithText
  );

  console.log('\n--- MẪU PHIẾU DỊCH VỤ (TEXT ZALO) CÓ 2 NGUYÊN NHÂN ĐÃ TÍCH ---');
  console.log(receiptTextWithFindings);
  console.log('--- HẾT MẪU ---');
}

console.log('\n=== 3. GẮN VÀO VIỆC HẸN LỊCH CÓ SẴN vs TẠO VIỆC MỚI & CHUYỂN CHẾ ĐỘ KHÔNG MẤT ===');
{
  const henJob1 = {
    id: 'job-hen-1',
    apartmentId: apt.id,
    machineId: machine.id,
    contactId: contact.id,
    contactDate: '2026-12-15',
    scheduledDate: '2026-12-17',
    scheduledTime: '14:00',
    durationMinutes: 45,
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'hen',
    coreGroupsReplaced: ['loi_tho'],
    inspectionFindings: ['Lõi số 1 nghẹt cặn'],
    createdAt: '2026-12-15T08:00:00Z',
    updatedAt: '2026-12-15T08:00:00Z',
  };
  const doneJob = { ...henJob1, id: 'job-done-1', status: 'da_xong' };
  const henJob2 = { ...henJob1, id: 'job-hen-2', scheduledDate: '2026-12-19' };

  check(
    'findSingleScheduledJobForApartment chỉ trả về việc khi căn có ĐÚNG 1 việc Hẹn lịch chưa xong',
    findSingleScheduledJobForApartment([henJob1, doneJob], apt.id)?.id === 'job-hen-1' &&
      findSingleScheduledJobForApartment([doneJob], apt.id) === null &&
      findSingleScheduledJobForApartment([henJob1, henJob2], apt.id) === null &&
      findSingleScheduledJobForApartment([henJob1], undefined) === null,
    'Logic kiểm tra đúng 1 lịch hẹn sai'
  );

  // Gắn vào lịch hẹn có sẵn: giữ jobId, gộp dịch vụ sua_chua, gộp kết quả kiểm tra không mất dòng cũ
  const attachPrefill = buildTroubleshooterToJobPrefill({
    apartmentId: apt.id,
    machineId: machine.id,
    selectedSymptoms: ['Máy chạy liên tục không ngắt'],
    description: 'Kiểm tra thêm van áp cao',
    chosenMaterialIds: ['mat_van_ap_cao'],
    inspectionFindings: ['Van áp cao kẹt tiếp điểm'],
    attachToJob: henJob1,
  });
  check(
    'Gắn vào lịch hẹn có sẵn giữ đúng jobId, gộp dịch vụ sua_chua và gộp đủ 2 dòng Kết quả kiểm tra',
    attachPrefill.jobId === 'job-hen-1' &&
      attachPrefill.serviceTypes.includes('thay_loi') &&
      attachPrefill.serviceTypes.includes('sua_chua') &&
      attachPrefill.inspectionFindings.length === 2 &&
      attachPrefill.inspectionFindings.includes('Lõi số 1 nghẹt cặn') &&
      attachPrefill.inspectionFindings.includes('Van áp cao kẹt tiếp điểm'),
    JSON.stringify(attachPrefill)
  );

  // Tạo việc mới khi không gắn
  const createPrefill = buildTroubleshooterToJobPrefill({
    apartmentId: apt.id,
    machineId: machine.id,
    selectedSymptoms: ['Nước yếu / chảy nhỏ giọt'],
    description: '',
    chosenMaterialIds: ['mat_van_ap_cao'],
    inspectionFindings: ['Tắc lõi thô 1-2-3'],
    attachToJob: null,
  });
  check(
    'Tạo việc mới điền sẵn căn, máy, dịch vụ sua_chua, trạng thái hen và Kết quả kiểm tra',
    createPrefill.jobId === undefined &&
      createPrefill.apartmentId === apt.id &&
      createPrefill.machineId === machine.id &&
      createPrefill.serviceTypes.length === 1 &&
      createPrefill.serviceTypes[0] === 'sua_chua' &&
      createPrefill.inspectionFindings[0] === 'Tắc lõi thô 1-2-3',
    JSON.stringify(createPrefill)
  );

  // buildQuickJobRecord giữ nguyên inspectionFindings khi chuyển Hẹn lịch <-> Làm xong
  const commonParams = {
    existingJob: henJob1,
    jobId: henJob1.id,
    contactDate: '2026-12-15',
    scheduledDate: '2026-12-17',
    scheduledTime: '14:00',
    effectiveDurationMinutes: 60,
    executionDate: '2026-12-17',
    apartmentId: apt.id,
    machineId: machine.id,
    contactId: contact.id,
    serviceTypes: ['thay_loi', 'sua_chua'],
    items: [],
    selectedPackageId: '',
    soldMachineProductId: '',
    sourceGroupId: '',
    sourceGroupName: '',
    costTouched: false,
    totalCost: 0,
    itemsRefSum: 0,
    collectedNum: 300000,
    paymentEntries: [],
    tdsLegacyUncertainPoint: false,
    symptoms: ['Máy chạy liên tục không ngắt'],
    actualCause: '',
    inspectionFindings: attachPrefill.inspectionFindings,
    suggestedMaterialIds: ['mat_van_ap_cao'],
    warrantyText: '',
    referrerId: '',
    effectiveCommission: 0,
    profit: 300000,
    coreGroups: ['loi_tho'],
    notes: '',
    nowISO: '2026-12-17T09:00:00Z',
  };
  const savedHen = buildQuickJobRecord({ ...commonParams, status: 'hen' });
  const savedDone = buildQuickJobRecord({ ...commonParams, status: 'da_xong' });
  const clearedFindings = buildQuickJobRecord({ ...commonParams, status: 'da_xong', inspectionFindings: [] });
  const neverHadFindings = buildQuickJobRecord({
    ...commonParams,
    existingJob: undefined,
    jobId: 'job-brand-new',
    status: 'da_xong',
    inspectionFindings: [],
  });

  check(
    'buildQuickJobRecord lưu đúng inspectionFindings ở cả Hẹn lịch & Làm xong; xóa hết lưu [] (chống hồi sinh sync); việc chưa từng có giữ undefined',
    savedHen.inspectionFindings?.length === 2 &&
      savedDone.inspectionFindings?.length === 2 &&
      Array.isArray(clearedFindings.inspectionFindings) &&
      clearedFindings.inspectionFindings.length === 0 &&
      neverHadFindings.inspectionFindings === undefined,
    `hen=${JSON.stringify(savedHen.inspectionFindings)}, done=${JSON.stringify(savedDone.inspectionFindings)}, cleared=${JSON.stringify(clearedFindings.inspectionFindings)}, brandNew=${JSON.stringify(neverHadFindings.inspectionFindings)}`
  );
}

console.log('\n=== 4. ĐỒNG BỘ 2 MÁY, SAO LƯU JSON & XUẤT EXCEL KHÔNG MẤT TRƯỜNG ===');
{
  const jobFromNewDevice = {
    id: 'job-sync-6f',
    apartmentId: apt.id,
    machineId: machine.id,
    contactId: contact.id,
    contactDate: '2026-12-16',
    executionDate: '2026-12-16',
    serviceTypes: ['sua_chua'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 200000,
    commissionAmount: 0,
    profit: 200000,
    status: 'da_xong',
    coreGroupsReplaced: [],
    inspectionFindings: ['Hỏng van áp cao', 'Rò khớp nối bình áp'],
    createdAt: '2026-12-16T08:00:00Z',
    updatedAt: '2026-12-16T09:00:00Z',
    deviceId: 'dev-new-6f',
  };

  // Giả lập máy cũ (chưa lên 6F) sửa ghi chú sau đó mà không có key inspectionFindings -> mergeTableLWW PHẢI giữ lại inspectionFindings!
  const jobFromOldDevice = {
    id: 'job-sync-6f',
    apartmentId: apt.id,
    machineId: machine.id,
    contactId: contact.id,
    contactDate: '2026-12-16',
    executionDate: '2026-12-16',
    serviceTypes: ['sua_chua'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 200000,
    commissionAmount: 0,
    profit: 200000,
    status: 'da_xong',
    coreGroupsReplaced: [],
    notes: 'Sửa ghi chú từ máy bản cũ',
    createdAt: '2026-12-16T08:00:00Z',
    updatedAt: '2026-12-16T10:00:00Z',
    deviceId: 'dev-old-7c2',
  };

  const mergedRes = mergeTableLWW({
    tableName: 'jobs',
    localRows: [jobFromNewDevice],
    remoteRows: [jobFromOldDevice],
    remoteDeviceName: 'Máy 2 (cũ)',
    localDeviceName: 'Máy 1 (6F)',
    lastSyncedAt: '2026-12-16T08:30:00Z',
    localSchemaVersion: CURRENT_SYNC_SCHEMA_VERSION,
    remoteSchemaVersion: CURRENT_SYNC_SCHEMA_VERSION - 1,
  });
  const mergedJob = mergedRes.mergedRows.find((j) => j.id === 'job-sync-6f');
  check(
    'Đồng bộ 2 máy: máy bản cũ cập nhật việc (vắng key inspectionFindings) KHÔNG làm mất Kết quả kiểm tra từ máy 6F',
    mergedJob?.notes === 'Sửa ghi chú từ máy bản cũ' &&
      mergedJob?.inspectionFindings?.length === 2 &&
      mergedJob.inspectionFindings[0] === 'Hỏng van áp cao',
    JSON.stringify(mergedJob)
  );

  // Đồng bộ snapshot máy 1 -> máy 2 mới tinh
  const snap = buildDeviceSnapshot({
    deviceId: 'dev-new-6f',
    deviceName: 'Máy 1',
    dataset: {
      apartments: [apt],
      machines: [machine],
      contacts: [contact],
      jobs: [jobFromNewDevice],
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
    },
    settings,
  });
  const roundTripSnap = JSON.parse(JSON.stringify(snap));
  check(
    'Snapshot đồng bộ & Sao lưu JSON (serialize/deserialize) giữ nguyên 100% mảng inspectionFindings & giữ sync v7',
    roundTripSnap.schemaVersion === SCHEMA_FIXTURE.syncSchemaVersion &&
      CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion &&
      roundTripSnap.tables.jobs[0].inspectionFindings?.length === 2,
    `schemaVersion=${roundTripSnap.schemaVersion}`
  );

  // Xuất Excel có cột "Kết quả kiểm tra" ở sheet Công việc và giữ đủ 15 sheet theo SCHEMA_FIXTURE
  const exportWb = buildFullExportWorkbook({
    apartments: [apt],
    contacts: [contact],
    machines: [machine],
    jobs: [jobFromNewDevice],
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    settings,
  });
  const exportedRows = XLSX.utils.sheet_to_json(exportWb.Sheets['Công việc']);
  check(
    'Xuất Excel: giữ đúng 15 sheet chuẩn & sheet Công việc có cột "Kết quả kiểm tra" đúng dữ liệu',
    JSON.stringify(exportWb.SheetNames) === JSON.stringify(SCHEMA_FIXTURE.excelFullSheets) &&
      exportedRows[0]?.['Kết quả kiểm tra'] === 'Hỏng van áp cao; Rò khớp nối bình áp',
    `col=${exportedRows[0]?.['Kết quả kiểm tra']}`
  );
}

console.log('\n=== 5. KIỂM TRA DỮ LIỆU EXCEL THẬT & RÀ GIAO DIỆN 6F (412x915 + PC) ===');
{
  const excelPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  const wbReal = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer' });
  const realData = parseExcelWorkbook(wbReal, DEFAULT_MATERIALS);
  const sampleDoneJob = realData.jobs.find((j) => j.status === 'da_xong');
  const sampleApt = realData.apartments.find((a) => a.id === sampleDoneJob?.apartmentId);
  const sampleMac = realData.machines.find((m) => m.id === sampleDoneJob?.machineId);
  const sampleCt = realData.contacts.find((c) => c.id === sampleDoneJob?.contactId);
  const realReceipt = buildServiceReceiptModel({
    job: sampleDoneJob,
    apartment: sampleApt,
    machine: sampleMac,
    fallbackContact: sampleCt,
    allJobs: realData.jobs,
    settings,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-16',
  });
  const realReceiptText = buildServiceReceiptSummaryText(realReceipt);
  check(
    `Việc cũ trên Excel thật (${realData.jobs.length} việc) in phiếu dịch vụ y như trước, không sinh mục rỗng`,
    Boolean(sampleDoneJob) &&
      realReceipt.inspectionFindings === undefined &&
      !realReceiptText.includes('Kết quả kiểm tra'),
    `jobId=${sampleDoneJob?.id}`
  );

  const troubleSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TroubleshooterModal.tsx'),
    'utf8'
  );
  const formSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'),
    'utf8'
  );
  const receiptModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ServiceReceiptModal.tsx'),
    'utf8'
  );
  const receiptRendererSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/serviceReceiptRenderer.ts'),
    'utf8'
  );

  check(
    'TroubleshooterModal có ô tích >= 44px, câu in sửa được, "+ Nguyên nhân khác", thanh đáy chỉ hiện khi N > 0, hỏi "Gắn vào việc này?" & khung max-w-2xl cho PC',
    troubleSrc.includes('role="checkbox"') &&
      troubleSrc.includes('h-11 w-11') &&
      troubleSrc.includes('Câu in trên phiếu gửi khách') &&
      troubleSrc.includes('+ Nguyên nhân khác') &&
      troubleSrc.includes('selectedFindings.length > 0') &&
      troubleSrc.includes('Đưa vào phiếu dịch vụ') &&
      troubleSrc.includes('Gắn vào việc này?') &&
      troubleSrc.includes('max-w-2xl'),
    'Thiếu thành phần bắt buộc trong TroubleshooterModal.tsx'
  );
  check(
    'QuickJobForm có khối Kết quả kiểm tra (xem/sửa/xóa/thêm), giữ nguyên 7A.1 (ẩn vốn/lãi), 7C-2 (Hẹn lịch/Làm xong/···) và 6E-1 (convertInquiryId)',
    formSrc.includes('Kết quả kiểm tra') &&
      formSrc.includes('Thêm dòng') &&
      formSrc.includes('showCostProfit') &&
      formSrc.includes('Hẹn lịch') &&
      formSrc.includes('Làm xong') &&
      formSrc.includes('convertInquiryId'),
    'Thiếu thành phần bắt buộc trong QuickJobForm.tsx'
  );
  check(
    'ServiceReceiptModal & serviceReceiptRenderer vẽ khối KẾT QUẢ KIỂM TRA khi có dữ liệu và hỗ trợ màn rộng (max-w-2xl)',
    receiptRendererSrc.includes("drawCard(\n      'KẾT QUẢ KIỂM TRA'") &&
      receiptModalSrc.includes('max-w-2xl'),
    'Thiếu render KẾT QUẢ KIỂM TRA hoặc responsive max-w-2xl'
  );
}

console.log(`\nKẾT QUẢ KIỂM THỬ CHẶNG 6F: ${passed} ĐẠT / ${failed} LỖI`);
if (failed > 0) process.exit(1);
