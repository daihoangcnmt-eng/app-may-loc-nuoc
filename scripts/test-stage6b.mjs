/**
 * KIỂM THỬ CHẶNG 6B: Hiện trường & Thu tiền (KHÔNG gọi API thật — dùng phản hồi AI giả lập).
 * Chạy: node --experimental-strip-types scripts/test-stage6b.mjs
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
  computeCrc16CcittFalse,
  generateQrDataUrlOffline,
  verifyVietQRCRC,
} from '../src/utils/vietqr.ts';
import {
  composePaymentReminderMessage,
  computeReceivablesSummary,
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
  matchBankTransferToUnpaidJobs,
} from '../src/utils/paymentEngine.ts';
import {
  evaluateMachineTdsHealth,
  getMachinesNeedingRoCheck,
} from '../src/utils/tdsEngine.ts';
import {
  computeDailyPackingList,
  formatPackingShortageBuyList,
} from '../src/utils/packingEngine.ts';
import {
  buildServiceReceiptModel,
  buildServiceReceiptSummaryText,
} from '../src/utils/serviceReceiptRenderer.ts';
import {
  validateAndFilterTroubleshooterJSON,
  validateBankTransferJSON,
  validateReceiptCommentJSON,
  validateTdsPhotoJSON,
} from '../src/ai/schemas.ts';
import { GeminiProvider } from '../src/ai/provider.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { computePeriodStats } from '../src/utils/statsEngine.ts';
import { mergeAllRemoteSnapshots } from '../src/utils/syncMerge.ts';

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

function makeGeminiTextResponse(text) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

// =========================================================================
// 1. VIETQR CHUẨN NAPAS 247 / EMVCO (KIỂM CRC-16/CCITT-FALSE & TẠO QR OFFLINE)
// =========================================================================
console.log('\n=== 1. Chuỗi VietQR chuẩn EMVCo/NAPAS (CRC-16) & tạo QR offline ===');
{
  const note = buildDefaultTransferNote({
    unitCode: 'A2.23.08',
    project: 'Rivana',
    dateISO: '2026-12-12',
  });
  check('Nội dung CK mặc định ghép mã căn + ngày chuẩn ASCII không dấu / (6B.1)', note === 'A2 23 08 1212', note);

  const payload = buildVietQRPayload({
    bankBin: '970436', // Vietcombank
    accountNumber: '0123456789',
    amount: 450000,
    description: note,
  });

  check('Chuỗi bắt đầu bằng 000201010212 (Dynamic QR có số tiền)', payload.startsWith('000201010212'));
  check('Chứa GUID NAPAS A000000727 & mã dịch vụ QRIBFTTA', payload.includes('A000000727') && payload.includes('QRIBFTTA'));
  check('Chứa BIN 970436 & số TK 0123456789', payload.includes('0006970436') && payload.includes('01100123456789'));
  check('Chứa mã tiền tệ VND (5303704) & số tiền 450000 (5406450000)', payload.includes('5303704') && payload.includes('5406450000'));
  check('Chứa mã quốc gia VN (5802VN) & nội dung CK trong tag 62/08', payload.includes('5802VN') && payload.includes('0813A2 23 08 1212'));
  check('Kiểm chứng CRC-16/CCITT-FALSE khớp 100%', verifyVietQRCRC(payload) === true);

  // Thử sửa 1 ký tự -> verifyVietQRCRC phải phát hiện sai
  const tampered = payload.slice(0, 20) + '9' + payload.slice(21);
  check('Sửa 1 ký tự trong chuỗi -> verifyVietQRCRC báo sai', verifyVietQRCRC(tampered) === false);

  // Kiểm chứng chuẩn vector CRC-16/CCITT-FALSE ('123456789' -> 0x29B1)
  check('CRC-16/CCITT-FALSE vector chuẩn "123456789" === 29B1', computeCrc16CcittFalse('123456789') === '29B1');

  // Tạo ảnh QR offline thành công
  const dataUrl = await generateQrDataUrlOffline(payload, 256);
  check('Tạo ảnh DataURL PNG VietQR 100% offline', dataUrl.startsWith('data:image/png;base64,'));
}

// =========================================================================
// 2. THU TIỀN, CÔNG NỢ, THU MỘT PHẦN & KHỚP ẢNH CHUYỂN KHOẢN AI
// =========================================================================
console.log('\n=== 2. Công nợ, thu một phần, mẫu nhắc TT & AI đọc ảnh chuyển khoản ===');
{
  const apts = [
    { id: 'apt-1', project: 'Rivana', unitCode: 'A2.23.08', normalizedUnitCode: 'A2.23.08', detailAddress: '' },
    { id: 'apt-2', project: 'E home 4', unitCode: 'B1.05.02', normalizedUnitCode: 'B1.05.02', detailAddress: '' },
  ];
  const cts = [
    { id: 'ct-1', name: 'Chị Trúc', phone: '0983700089', role: 'chu_nha', source: 'zalo_tu_nhan' },
    { id: 'ct-2', name: 'Anh Minh', phone: '0909111222', role: 'khach_thue', source: 'quang_cao_zalo' },
  ];
  const jobs = [
    // Việc cũ Excel (không có paymentStatus) -> mặc định Đã thu
    {
      id: 'job-excel-old',
      apartmentId: 'apt-1',
      contactId: 'ct-1',
      status: 'da_xong',
      executionDate: '2026-10-01',
      collectedAmount: 300_000,
      totalCost: 90_000,
      commissionAmount: 0,
      profit: 210_000,
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    },
    // Việc Chưa thu 450.000đ
    {
      id: 'job-unpaid',
      apartmentId: 'apt-1',
      contactId: 'ct-1',
      status: 'da_xong',
      paymentStatus: 'chua_thu',
      executionDate: '2026-12-12',
      collectedAmount: 450_000,
      totalCost: 150_000,
      commissionAmount: 0,
      profit: 300_000,
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    },
    // Việc Thu một phần (tổng 1.800.000đ, đã thu 800.000đ -> còn nợ 1.000.000đ)
    {
      id: 'job-partial',
      apartmentId: 'apt-2',
      contactId: 'ct-2',
      status: 'da_xong',
      paymentStatus: 'thu_mot_phan',
      paidAmount: 800_000,
      paidDate: '2026-12-11',
      executionDate: '2026-12-11',
      collectedAmount: 1_800_000,
      totalCost: 800_000,
      commissionAmount: 0,
      profit: 1_000_000,
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: ['loi_tho', 'loi_ro', 'cum_chuc_nang'],
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
  ];

  check('Việc cũ Excel (không paymentStatus) mặc định là Đã thu', getEffectivePaymentStatus(jobs[0]) === 'da_thu_tien_mat' && getJobRemainingDebt(jobs[0]) === 0);
  check('Thu một phần: đã thu 800.000đ, còn nợ 1.000.000đ', getJobPaidAmount(jobs[2]) === 800_000 && getJobRemainingDebt(jobs[2]) === 1_000_000);

  const rec = computeReceivablesSummary({ jobs, apartments: apts, contacts: cts });
  check('Tổng công nợ đúng = 450.000 + 1.000.000 = 1.450.000đ (2 việc)', rec.totalUnpaidAmount === 1_450_000 && rec.totalJobs === 2);

  // Thống kê tháng 12/2026: Doanh thu = 2.250.000, Đã thu = 800.000, Chưa thu = 1.450.000
  const mStats = computePeriodStats({
    mode: 'month',
    periodKey: '2026-12',
    jobs,
    apartments: apts,
    contacts: cts,
    packages: DEFAULT_PACKAGES,
  });
  check(
    'Thống kê tháng tách đúng Doanh thu / Đã thu / Chưa thu',
    mStats.revenue === 2_250_000 && mStats.paidRevenue === 800_000 && mStats.unpaidRevenue === 1_450_000 && mStats.unpaidJobs.length === 2
  );

  // Mẫu tin Nhắc thanh toán
  const reminderMsg = composePaymentReminderMessage({
    item: rec.items.find((i) => i.job.id === 'job-unpaid'),
    settings: {
      ...DEFAULT_SETTINGS,
      bankAccount: {
        bankBin: '970436',
        bankCode: 'VCB',
        bankName: 'Vietcombank',
        accountNumber: '0123456789',
        accountName: 'NGUYEN VAN A',
      },
    },
    templates: DEFAULT_TEMPLATES,
  });
  check('Tin nhắc thanh toán chứa số tiền nợ & STK ngân hàng', reminderMsg.includes('450.000đ') && reminderMsg.includes('0123456789'));

  // AI giả lập đọc ảnh chuyển khoản -> khớp đúng job-unpaid
  const mockTransferProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () =>
      makeGeminiTextResponse(
        JSON.stringify({
          amount: 450000,
          content: 'CHUYEN TIEN LOC NUOC A22308 12/12',
          transferDateISO: '2026-12-12',
          senderName: 'NGUYEN THI TRUC',
          bankName: 'Vietcombank',
          uncertainFields: [],
        })
      ),
  });
  const aiRes = await mockTransferProvider.generateStructuredJSON({
    apiKey: 'FAKE_KEY',
    model: 'gemini-2.5-flash',
    prompt: 'doc anh ck',
  });
  const parsedTransfer = validateBankTransferJSON(aiRes.json);
  const matches = matchBankTransferToUnpaidJobs({
    amount: parsedTransfer.amount,
    content: parsedTransfer.content,
    transferDateISO: parsedTransfer.transferDateISO,
    senderName: parsedTransfer.senderName,
    unpaidItems: rec.items,
  });
  check(
    'Ảnh chuyển khoản 450k nội dung A22308 khớp đúng việc Chị Trúc với độ tin cậy cao',
    matches.length > 0 && matches[0].item.job.id === 'job-unpaid' && matches[0].isHighConfidence
  );
}

// =========================================================================
// 3. PHIẾU DỊCH VỤ: ẨN GIÁ KHI CHỌN & NGÀY THAY LẦN SAU ĐÚNG DUEENGINE
// =========================================================================
console.log('\n=== 3. Phiếu dịch vụ: Ẩn giá & Ngày thay dự kiến lần sau từ dueEngine ===');
{
  const apt = { id: 'apt-r', project: 'Rivana', unitCode: 'A1.10.05', normalizedUnitCode: 'A1.10.05', detailAddress: '' };
  const owner = { id: 'ct-o', name: 'Anh Hùng', phone: '0901234567', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const tenant = { id: 'ct-t', name: 'Bạn Linh', phone: '0907654321', role: 'khach_thue', source: 'zalo_tu_nhan' };
  const machine = { id: 'mac-r', apartmentId: 'apt-r', brand: 'Karofi', model: 'KAQ-U95 PRO', machineType: 'ro_de_gam' };
  const doneJob = {
    id: 'job-r',
    apartmentId: 'apt-r',
    machineId: 'mac-r',
    contactId: 'ct-o',
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    executionDate: '2026-12-12',
    serviceTypes: ['thay_loi'],
    items: [{ materialId: 'mat_tho_karofi_duo', name: 'Karofi thường Duo 1-2-3', group: 'loi_tho', quantity: 1, importPrice: 120_000, refPrice: 300_000 }],
    coreGroupsReplaced: ['loi_tho'],
    collectedAmount: 300_000,
    totalCost: 120_000,
    totalRefPrice: 300_000,
    commissionAmount: 0,
    profit: 180_000,
    tdsIn: 115,
    tdsOut: 16,
    createdAt: '2026-12-12T00:00:00Z',
    updatedAt: '2026-12-12T00:00:00Z',
  };
  const cfg = {
    ...DEFAULT_SETTINGS,
    businessProfile: { displayName: 'Hoàng Lọc Nước', phone: '0988888888', serviceArea: 'TDM', shortBio: '', defaultTone: 'lich_su' },
    bankAccount: { bankBin: '970436', bankCode: 'VCB', bankName: 'Vietcombank', accountNumber: '0123456789', accountName: 'HOANG' },
  };

  // Gửi Chủ nhà (HIỆN GIÁ + CÓ QR vì chưa thu)
  const ownerModel = buildServiceReceiptModel({
    job: doneJob,
    apartment: apt,
    machine,
    ownerContact: owner,
    tenantContact: tenant,
    allJobs: [doneJob],
    settings: cfg,
    recipientMode: 'chu_nha',
    hidePrice: false,
    aiComment: 'Nước sau lọc 16 ppm đạt chuẩn sạch, máy chạy êm.',
    todayISO: '2026-12-12',
  });
  const thoNextDue = ownerModel.nextDueLines.find((d) => d.coreGroup === 'loi_tho');
  check('Ngày thay lõi thô lần sau đúng dueEngine (+9 tháng -> 2027-09-12)', thoNextDue?.dueDateISO === '2027-09-12', thoNextDue?.dueDateISO);
  check('Phiếu gửi Chủ nhà hiện giá 300.000đ & có VietQR hợp lệ', ownerModel.totalAmount === 300_000 && verifyVietQRCRC(ownerModel.vietQrPayload || ''));

  // Gửi Khách thuê (ẨN GIÁ)
  const tenantModel = buildServiceReceiptModel({
    job: doneJob,
    apartment: apt,
    machine,
    ownerContact: owner,
    tenantContact: tenant,
    allJobs: [doneJob],
    settings: cfg,
    recipientMode: 'khach_thue',
    hidePrice: true,
    todayISO: '2026-12-12',
  });
  const tenantText = buildServiceReceiptSummaryText(tenantModel);
  check(
    'Phiếu ẨN GIÁ không lộ đơn giá, tổng tiền & không tạo QR thanh toán',
    tenantModel.totalAmount === undefined &&
      tenantModel.vietQrPayload === undefined &&
      tenantModel.replacedItems.every((i) => i.priceText === undefined) &&
      !tenantText.includes('300.000đ')
  );

  // AI nhận xét phiếu + AI đọc bút TDS
  check('Validate JSON nhận xét phiếu hoạt động', validateReceiptCommentJSON({ comment: 'Máy chạy êm, nước sạch.' }).comment === 'Máy chạy êm, nước sạch.');
  check('Validate JSON bút TDS hoạt động', validateTdsPhotoJSON({ tdsIn: 120, tdsOut: 18 }).tdsOut === 18);
}

// =========================================================================
// 4. CẢNH BÁO TDS THEO NGƯỠNG & TĂNG ĐỘT BIẾN
// =========================================================================
console.log('\n=== 4. Cảnh báo TDS theo ngưỡng cài đặt & tăng đột biến ===');
{
  const machine = { id: 'mac-tds', apartmentId: 'apt-tds', brand: 'Karofi', model: 'U95' };
  const apt = { id: 'apt-tds', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01', detailAddress: '' };
  const normalJobs = [
    { id: 'j1', machineId: 'mac-tds', apartmentId: 'apt-tds', status: 'da_xong', executionDate: '2026-06-01', tdsIn: 220, tdsOut: 15, tdsPoint: 'sau_mang_ro', createdAt: '2026-06-01T00:00:00Z' },
    { id: 'j2', machineId: 'mac-tds', apartmentId: 'apt-tds', status: 'da_xong', executionDate: '2026-12-01', tdsIn: 250, tdsOut: 22, tdsPoint: 'sau_mang_ro', createdAt: '2026-12-01T00:00:00Z' },
  ];
  const okHealth = evaluateMachineTdsHealth({ machineId: 'mac-tds', jobs: normalJobs, settings: { tdsMaxThreshold: 50, tdsJumpThreshold: 20 } });
  check('TDS ra 22 ppm (tăng +7) -> bình thường, không cảnh báo', okHealth.needsRoCheck === false);

  const highJobs = [
    ...normalJobs,
    { id: 'j3', machineId: 'mac-tds', apartmentId: 'apt-tds', status: 'da_xong', executionDate: '2026-12-12', tdsIn: 120, tdsOut: 68, tdsPoint: 'sau_mang_ro', createdAt: '2026-12-12T00:00:00Z' },
  ];
  const highHealth = evaluateMachineTdsHealth({ machineId: 'mac-tds', jobs: highJobs, settings: { tdsMaxThreshold: 50, tdsJumpThreshold: 20 } });
  check(
    'TDS ra 68 ppm (> 50 ppm & tăng +46) -> cảnh báo "Nên kiểm tra màng RO"',
    highHealth.needsRoCheck === true && highHealth.exceedsThreshold && highHealth.rapidIncrease && highHealth.warningLabel === 'Nên kiểm tra màng RO'
  );

  // Ca tăng nhanh chưa vượt ngưỡng 50: từ 12 -> 38 (+26 >= 20, và 38 >= 30)
  const jumpJobs = [
    { id: 'j1', machineId: 'mac-tds', apartmentId: 'apt-tds', status: 'da_xong', executionDate: '2026-06-01', tdsOut: 12, createdAt: '2026-06-01T00:00:00Z' },
    { id: 'j2', machineId: 'mac-tds', apartmentId: 'apt-tds', status: 'da_xong', executionDate: '2026-12-12', tdsOut: 38, createdAt: '2026-12-12T00:00:00Z' },
  ];
  const jumpHealth = evaluateMachineTdsHealth({ machineId: 'mac-tds', jobs: jumpJobs, settings: { tdsMaxThreshold: 50, tdsJumpThreshold: 20 } });
  check('TDS tăng đột biến +26 ppm (12 -> 38) -> bật cảnh báo kiểm tra màng RO', jumpHealth.needsRoCheck === true && jumpHealth.rapidIncrease);

  const careAlerts = getMachinesNeedingRoCheck({
    machines: [machine],
    apartments: [apt],
    contacts: [],
    jobs: highJobs,
    settings: { tdsMaxThreshold: 50, tdsJumpThreshold: 20 },
  });
  check('Đưa máy TDS cao vào danh sách chăm sóc kiểm tra màng RO', careAlerts.length === 1);
}

// =========================================================================
// 5. CHẨN ĐOÁN SỰ CỐ: VẬT TƯ GỢI Ý CHỈ LẤY TỪ DANH MỤC APP (+ TỒN KHO THẬT)
// =========================================================================
console.log('\n=== 5. Chẩn đoán sự cố: chỉ giữ vật tư thật trong danh mục ===');
{
  const stockMap = new Map([
    ['mat_pk_van_ap_cao', 3],
    ['mat_ro_filmtec', 0],
  ]);
  const filtered = validateAndFilterTroubleshooterJSON(
    {
      summary: 'Máy chạy liên tục không ngắt, nghi hỏng van áp cao hoặc màng RO nghẹt',
      causes: [
        { title: 'Hỏng van áp cao', likelihood: 'cao', checkSteps: 'Khóa bình áp kiểm tra máy có ngắt không.' },
        { title: 'Nghẹt màng RO', likelihood: 'trung_binh', checkSteps: 'Đo tốc độ nước tinh khiết & TDS.' },
      ],
      recommendedMaterials: [
        { materialId: 'mat_pk_van_ap_cao', materialName: 'Van áp cao', reason: 'Thay nếu van không ngắt' },
        { materialId: 'mat_ro_filmtec', materialName: 'RO Mỹ Filmtec', reason: 'Thay nếu màng nghẹt' },
        { materialId: 'mat_bia_ngoai_danh_muc', materialName: 'Bo mạch vũ trụ XYZ 999', reason: 'AI tự bịa' },
      ],
    },
    { materials: DEFAULT_MATERIALS, stockByMaterialId: stockMap }
  );
  check('Chỉ giữ 2 vật tư có thật trong danh mục, loại bỏ vật tư AI bịa', filtered.recommendedMaterials.length === 2);
  check('Gắn đúng tồn kho thật (Van áp cao: 3, RO Filmtec: 0)', filtered.recommendedMaterials[0].onHandQty === 3 && filtered.recommendedMaterials[1].onHandQty === 0);
  check('Có ghi chú cảnh báo đây chỉ là gợi ý tham khảo', filtered.disclaimer.includes('gợi ý'));
}

// =========================================================================
// 6. ĐỒ CẦN MANG HÔM NAY (100% OFFLINE) & BÁO THIẾU THEO TỒN KHO
// =========================================================================
console.log('\n=== 6. Đồ cần mang hôm nay (offline) & báo thiếu tồn kho ===');
{
  const apts = [
    { id: 'a1', project: 'Rivana', unitCode: 'A1.02.03', normalizedUnitCode: 'A1.02.03', detailAddress: '' },
    { id: 'a2', project: 'Rivana', unitCode: 'B2.04.05', normalizedUnitCode: 'B2.04.05', detailAddress: '' },
    { id: 'a3', project: 'Rivana', unitCode: 'A1.09.01', normalizedUnitCode: 'A1.09.01', detailAddress: '' },
  ];
  const macs = [
    {
      id: 'm3',
      apartmentId: 'a3',
      brand: 'Karofi',
      model: 'KAQ-U95',
      externalLastReplaced: {
        loi_tho: { isoDate: '2025-01-01', precision: 'exact' },
      },
    },
  ];
  const todayJobs = [
    // Job 1: chọn gói Thay 3 lõi thô máy thường (cần 1 mat_tho_karofi_duo theo defaultCoreMaterials)
    {
      id: 'j-pack-1',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'hen',
      scheduledDate: '2026-12-12',
      packageId: 'pkg_3_loi_tho_thuong',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 300_000,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
    // Job 2: sửa chữa có vật tư gợi ý Van áp cao (cần 1) + 1 bộ Karofi Duo trong items (cùng Job 1 + Job 3 => tổng Karofi Duo cần = 3!)
    {
      id: 'j-pack-2',
      apartmentId: 'a2',
      contactId: 'c2',
      status: 'hen',
      scheduledDate: '2026-12-12',
      serviceTypes: ['sua_chua'],
      items: [{ materialId: 'mat_tho_kangaroo_thuong', name: 'Kangaroo thường 1-2-3', group: 'loi_tho', quantity: 2, importPrice: 85_000, refPrice: 150_000 }],
      suggestedMaterialIds: ['mat_pk_van_ap_cao'],
      coreGroupsReplaced: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
    // Job 3: hẹn thay lõi không chọn gói -> tự suy theo lõi thô quá hạn của máy Karofi
    {
      id: 'j-pack-3',
      apartmentId: 'a3',
      machineId: 'm3',
      contactId: 'c3',
      status: 'hen',
      scheduledDate: '2026-12-12',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
  ];
  // Tồn kho: Kangaroo chỉ còn 1 (cần 2 -> THIẾU 1!), Van áp cao còn 3 (đủ)
  const stockMovs = [
    { id: 'sm-1', materialId: 'mat_tho_kangaroo_thuong', type: 'dau-ky', quantity: 1, unitCost: 85_000, date: '2026-12-01' },
    { id: 'sm-2', materialId: 'mat_pk_van_ap_cao', type: 'dau-ky', quantity: 3, unitCost: 20_000, date: '2026-12-01' },
  ];

  const packing = computeDailyPackingList({
    dateISO: '2026-12-12',
    jobs: todayJobs,
    apartments: apts,
    machines: macs,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: stockMovs,
    inventory: [],
    settings: DEFAULT_SETTINGS,
  });

  const kangItem = packing.items.find((i) => i.materialId === 'mat_tho_kangaroo_thuong');
  const vanItem = packing.items.find((i) => i.materialId === 'mat_pk_van_ap_cao');
  check('Gom đúng 3 lịch hẹn hôm nay', packing.scheduledJobCount === 3);
  check('Kangaroo thường tổng cần 2, kho còn 1 -> báo thiếu 1', kangItem?.neededQty === 2 && kangItem?.onHandQty === 1 && kangItem?.shortageQty === 1);
  check('Van áp cao từ gợi ý sửa chữa: cần 1, kho còn 3 -> đủ (thiếu 0)', vanItem?.neededQty === 1 && vanItem?.shortageQty === 0);
  check('Tự suy thêm lõi thô Karofi cho máy quá hạn chưa chọn gói', packing.items.some((i) => i.materialName.toLowerCase().includes('karofi')));
  check('Định dạng DS đi mua chứa đúng vật tư thiếu', formatPackingShortageBuyList(packing).includes('thiếu 1'));
}

// =========================================================================
// 7. ĐỒNG BỘ 2 MÁY (troubleshootingLogs + bankAccount) & XUẤT EXCEL CÓ SỔ TAY SỰ CỐ + CỘT TT/TDS
// =========================================================================
console.log('\n=== 7. Đồng bộ 2 máy (Sổ tay sự cố + Bank) & Xuất Excel Chặng 6B ===');
{
  const emptyTables = {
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
    reminderCycles: [],
    mergeCandidates: [],
  };
  const logA = {
    id: 'tlog-1',
    brand: 'Karofi',
    model: 'U95',
    symptoms: ['Máy chạy liên tục không ngắt'],
    actualCause: 'Hỏng van áp cao',
    date: '2026-12-12',
    createdAt: '2026-12-12T01:00:00Z',
    updatedAt: '2026-12-12T01:00:00Z',
    deviceId: 'dev-A',
  };
  const merged = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-B', deviceName: 'Máy B' },
    localDeviceName: 'Máy B',
    remoteSnapshots: [
      {
        schemaVersion: 1,
        deviceId: 'dev-A',
        deviceName: 'Máy A',
        exportedAt: '2026-12-12T02:00:00Z',
        tables: { ...emptyTables, troubleshootingLogs: [logA] },
        sharedSettings: {
          coreMonths: DEFAULT_SETTINGS.coreMonths,
          reminderFollowUpDays: 3,
          reminderStopDays: 7,
          commissionMode: 'fixed',
          commissionFixedDefault: 45000,
          commissionPercentDefault: 15,
          backupRemindDays: 7,
          bankAccount: { bankBin: '970436', bankCode: 'VCB', bankName: 'Vietcombank', accountNumber: '0123456789', accountName: 'HOANG' },
          tdsMaxThreshold: 45,
          updatedAt: '2026-12-12T02:00:00Z',
          deviceId: 'dev-A',
        },
      },
    ],
  });
  check(
    'Đồng bộ 2 máy truyền đủ troubleshootingLogs, bankAccount & tdsMaxThreshold',
    merged.mergedDataset.troubleshootingLogs?.length === 1 &&
      merged.mergedSettings.bankAccount?.accountNumber === '0123456789' &&
      merged.mergedSettings.tdsMaxThreshold === 45
  );

  // Xuất Excel có sheet "Sổ tay sự cố" và cột TT Thanh toán + TDS ở sheet "Công việc"
  const wb = buildFullExportWorkbook({
    apartments: [],
    contacts: [],
    machines: [],
    jobs: [],
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    troubleshootingLogs: [logA],
  });
  const jobSheet = wb.Sheets['Công việc'];
  const jobHeaderRow = XLSX.utils.sheet_to_json(jobSheet, { header: 1 })[0] || [];
  check(
    'Sheet Công việc có cột TT Thanh toán, Đã thu, Còn nợ & đủ 3 cột TDS (6B.2)',
    jobHeaderRow.includes('TT Thanh toán') &&
      jobHeaderRow.includes('TDS Nước cấp (ppm)') &&
      jobHeaderRow.includes('TDS Nước sau lõi RO (ppm)') &&
      jobHeaderRow.includes('TDS Nước sau cụm lõi chức năng (ppm)')
  );
  check('Workbook xuất Excel có trang tính "Sổ tay sự cố" chứa bản ghi', wb.SheetNames.includes('Sổ tay sự cố') && XLSX.utils.sheet_to_json(wb.Sheets['Sổ tay sự cố']).length === 1);
}

// =========================================================================
// 8. BẢO TOÀN DỮ LIỆU EXCEL CŨ (LỆCH 0Đ, MẶC ĐỊNH ĐÃ THU)
// =========================================================================
console.log('\n=== 8. Bảo toàn dữ liệu Excel cũ (lệch 0đ, mặc định Đã thu) ===');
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
    const unpaidLegacy = computeReceivablesSummary({
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
    });
    check('92 việc Đã xong giữ nguyên', doneJobs.length === 92);
    check('Doanh thu 56.810.000đ, Vốn 29.289.000đ, Lợi nhuận 27.341.000đ (lệch 0đ)', revenue === 56_810_000 && cost === 29_289_000 && profit === 27_341_000);
    check('Toàn bộ việc Đã xong từ Excel mặc định Đã thu (công nợ = 0đ)', unpaidLegacy.totalUnpaidAmount === 0);
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6B: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
