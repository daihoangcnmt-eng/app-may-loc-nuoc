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
import * as tagEngine from '../src/utils/customerTagEngine.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import {
  buildCustomerViewModel,
  buildCustomerViewPlainText,
} from '../src/utils/visualHistoryEngine.ts';
import {
  buildCareMessagePrompt,
  buildMessageRewritePrompt,
  buildReceiptCommentPrompt,
} from '../src/ai/prompts.ts';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

const EXCEL_PATH = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
const wbExcel = XLSX.read(fs.readFileSync(EXCEL_PATH), { type: 'buffer' });
const realData = parseExcelWorkbook(wbExcel, DEFAULT_MATERIALS);

console.log('\n=== CHẶNG 7A.2 – MỤC 1: Rút gọn bộ 6 nhãn & quy tắc tự động / thủ công ===');
{
  const expectedOrder = [
    'cham_thanh_toan',
    'canh_bao_tds',
    'tiem_nang_mua_may',
    'chu_nhieu_can',
    'khach_moi',
    'khach_so_gia',
  ];
  check(
    'Bộ nhãn chuẩn rút gọn đúng 6 nhãn theo thứ tự ưu tiên (bỏ Khách quen, Khách thuê hay đổi, Hay giới thiệu; gộp Cảnh báo TDS)',
    JSON.stringify(tagEngine.ALL_CUSTOMER_TAGS) === JSON.stringify(expectedOrder) &&
      tagEngine.CUSTOMER_TAG_LABELS.canh_bao_tds === 'Cảnh báo TDS',
    `ALL_CUSTOMER_TAGS=${JSON.stringify(tagEngine.ALL_CUSTOMER_TAGS)}`
  );

  check(
    'Tách rõ 4 nhãn tự động (AUTO_CUSTOMER_TAGS) và 2 nhãn thủ công riêng tư (MANUAL_CUSTOMER_TAGS)',
    JSON.stringify(tagEngine.AUTO_CUSTOMER_TAGS) ===
      JSON.stringify(['cham_thanh_toan', 'canh_bao_tds', 'chu_nhieu_can', 'khach_moi']) &&
      JSON.stringify(tagEngine.MANUAL_CUSTOMER_TAGS) ===
        JSON.stringify(['tiem_nang_mua_may', 'khach_so_gia']),
    `AUTO=${JSON.stringify(tagEngine.AUTO_CUSTOMER_TAGS)}, MANUAL=${JSON.stringify(tagEngine.MANUAL_CUSTOMER_TAGS)}`
  );

  // --- 1. Khách mới: đúng 1 việc không Hủy <= 30 ngày; > 30 ngày mất; có việc thứ 2 mất; việc Hủy không tính ---
  const baseApt = {
    id: 'apt-new',
    project: 'Rivana',
    unitCode: 'A1.05.01',
    normalizedUnitCode: 'A1.05.01',
    detailAddress: '',
    occupancyHistory: [],
    createdAt: '2026-11-15T00:00:00Z',
    updatedAt: '2026-11-15T00:00:00Z',
  };
  const jobFirst = {
    id: 'j-first',
    apartmentId: 'apt-new',
    contactId: 'ct-1',
    status: 'da_xong',
    executionDate: '2026-11-15',
    collectedAmount: 300_000,
    paymentStatus: 'da_thu_tien_mat',
    payments: [{ id: 'p1', amount: 300_000, method: 'tien_mat', date: '2026-11-15' }],
    totalCost: 90_000,
    profit: 210_000,
    commissionAmount: 0,
    serviceTypes: ['thay_loi'],
    items: [],
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-11-15T00:00:00Z',
    updatedAt: '2026-11-15T00:00:00Z',
  };

  const evDay30 = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobFirst],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15', // Đúng 30 ngày
  });
  const evDay31 = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobFirst],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-16', // Ngày thứ 31 -> tự mất
  });
  const cancelledSecondJob = {
    ...jobFirst,
    id: 'j-cancelled',
    status: 'huy',
    executionDate: '2026-11-25',
  };
  const evWithCancelledSecond = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobFirst, cancelledSecondJob],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-01',
  });
  const activeSecondJob = {
    ...jobFirst,
    id: 'j-second',
    status: 'hen',
    scheduledDate: '2026-11-28',
    executionDate: undefined,
  };
  const evWithActiveSecond = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobFirst, activeSecondJob],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-01',
  });

  check(
    'Khách mới: có khi đúng 1 việc không Hủy <= 30 ngày; tự mất ở ngày 31 hoặc khi có việc thứ 2; việc Hủy không tính',
    evDay30.effectiveTags.includes('khach_moi') &&
      !evDay31.effectiveTags.includes('khach_moi') &&
      evWithCancelledSecond.effectiveTags.includes('khach_moi') &&
      !evWithActiveSecond.effectiveTags.includes('khach_moi'),
    `d30=${evDay30.effectiveTags}, d31=${evDay31.effectiveTags}, cancel2=${evWithCancelledSecond.effectiveTags}, active2=${evWithActiveSecond.effectiveTags}`
  );

  // Số liệu trên dữ liệu Excel thật 122 căn tại mốc 2026-12-15
  const realTagCounts = Object.fromEntries(
    (tagEngine.ALL_CUSTOMER_TAGS || []).map((t) => [t, 0])
  );
  for (const apt of realData.apartments) {
    const ev = tagEngine.evaluateApartmentTags({
      apartment: apt,
      allApartments: realData.apartments,
      machines: realData.machines,
      contacts: realData.contacts,
      jobs: realData.jobs,
      referrers: realData.referrers,
      settings: DEFAULT_SETTINGS,
      todayISO: '2026-12-15',
    });
    for (const t of ev.effectiveTags) {
      realTagCounts[t] = (realTagCounts[t] || 0) + 1;
    }
  }
  console.log('  [INFO] Số căn theo nhãn trên Excel thật (2026-12-15):', realTagCounts);
  check(
    'Dữ liệu Excel thật 122 căn (mốc 2026-12-15): Khách mới giảm từ 83 xuống đúng 1 căn',
    realTagCounts.khach_moi === 1,
    `khach_moi=${realTagCounts.khach_moi}`
  );

  // --- 2. Cảnh báo TDS: 4 ca bắt buộc (dùng lại kết quả tdsEngine) ---
  const macTds = {
    id: 'mac-tds',
    apartmentId: 'apt-new',
    brand: 'Karofi',
    model: 'U95',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const jobBadRo = {
    ...jobFirst,
    id: 'j-bad-ro',
    machineId: 'mac-tds',
    executionDate: '2026-10-10',
    tdsFeed: 180,
    tdsAfterRo: 68, // > 50 ppm & loại bỏ < 90% -> tdsEngine báo needsRoCheck
    coreGroupsReplaced: ['loi_tho'],
  };
  const jobBadFunc = {
    ...jobFirst,
    id: 'j-bad-func',
    machineId: 'mac-tds',
    executionDate: '2026-10-10',
    tdsFeed: 150,
    tdsAfterRo: 8,
    tdsAfterFunctional: 3, // < 10 ppm -> tdsEngine báo functionalTooLow
    coreGroupsReplaced: ['loi_tho'],
  };
  // Ca 2a: đo lỗi -> có nhãn (cả RO lẫn lõi khoáng đều gộp vào canh_bao_tds)
  const evTdsBadRo = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadRo],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const evTdsBadFunc = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadFunc],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });

  // Ca 2b: có lần đo mới đạt chuẩn -> tự mất
  const jobGoodLater = {
    ...jobFirst,
    id: 'j-good-ro',
    machineId: 'mac-tds',
    executionDate: '2026-10-20',
    tdsFeed: 180,
    tdsAfterRo: 10,
    tdsAfterFunctional: 28,
    coreGroupsReplaced: ['loi_ro', 'cum_chuc_nang'],
  };
  const evTdsGoodLater = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadRo, jobGoodLater],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });

  // Ca 2c: thay đúng nhóm lõi SAU ngày đo lỗi (không nhập số đo TDS mới) -> tự mất; thay khác nhóm lõi -> vẫn còn
  const jobReplacedRoAfterNoTds = {
    ...jobFirst,
    id: 'j-rep-ro-after',
    machineId: 'mac-tds',
    executionDate: '2026-10-15',
    coreGroupsReplaced: ['loi_ro'],
  };
  const jobReplacedThoOnlyAfter = {
    ...jobFirst,
    id: 'j-rep-tho-after',
    machineId: 'mac-tds',
    executionDate: '2026-10-15',
    coreGroupsReplaced: ['loi_tho'],
  };
  const jobReplacedFuncAfterNoTds = {
    ...jobFirst,
    id: 'j-rep-func-after',
    machineId: 'mac-tds',
    executionDate: '2026-10-15',
    coreGroupsReplaced: ['cum_chuc_nang'],
  };
  const evTdsReplacedRoAfter = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadRo, jobReplacedRoAfterNoTds],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const evTdsReplacedWrongGroup = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadRo, jobReplacedThoOnlyAfter],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const evTdsReplacedFuncAfter = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobBadFunc, jobReplacedFuncAfterNoTds],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });

  // Ca 2d: thay lõi TRƯỚC ngày đo lỗi -> vẫn còn nhãn Cảnh báo TDS
  const jobReplacedRoBefore = {
    ...jobFirst,
    id: 'j-rep-ro-before',
    machineId: 'mac-tds',
    executionDate: '2026-10-01',
    coreGroupsReplaced: ['loi_ro'],
  };
  const evTdsReplacedBefore = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [macTds],
    contacts: [],
    jobs: [jobReplacedRoBefore, jobBadRo],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });

  check(
    'Cảnh báo TDS (1/4): đo lỗi (RO hoặc lõi khoáng) -> có nhãn canh_bao_tds',
    evTdsBadRo.effectiveTags.includes('canh_bao_tds') &&
      evTdsBadFunc.effectiveTags.includes('canh_bao_tds'),
    `ro=${evTdsBadRo.effectiveTags}, func=${evTdsBadFunc.effectiveTags}`
  );
  check(
    'Cảnh báo TDS (2/4): có lần đo mới đạt chuẩn -> tự mất nhãn canh_bao_tds',
    !evTdsGoodLater.effectiveTags.includes('canh_bao_tds'),
    `goodLater=${evTdsGoodLater.effectiveTags}`
  );
  check(
    'Cảnh báo TDS (3/4): thay ĐÚNG nhóm lõi sau ngày đo lỗi -> tự mất nhãn (thay lõi khác nhóm vẫn giữ cảnh báo)',
    !evTdsReplacedRoAfter.effectiveTags.includes('canh_bao_tds') &&
      !evTdsReplacedFuncAfter.effectiveTags.includes('canh_bao_tds') &&
      evTdsReplacedWrongGroup.effectiveTags.includes('canh_bao_tds'),
    `repRo=${evTdsReplacedRoAfter.effectiveTags}, repFunc=${evTdsReplacedFuncAfter.effectiveTags}, repWrong=${evTdsReplacedWrongGroup.effectiveTags}`
  );
  check(
    'Cảnh báo TDS (4/4): thay lõi TRƯỚC ngày đo lỗi -> vẫn còn nhãn canh_bao_tds',
    evTdsReplacedBefore.effectiveTags.includes('canh_bao_tds'),
    `repBefore=${evTdsReplacedBefore.effectiveTags}`
  );

  // --- 3. Chủ nhiều căn ---
  const ownerCt = { id: 'ct-multi', name: 'Anh Hùng', phone: '0909111222', role: 'chu_nha' };
  const aptOwner1 = { ...baseApt, id: 'apt-o1', ownerContactId: 'ct-multi' };
  const aptOwner2 = { ...baseApt, id: 'apt-o2', unitCode: 'A1.05.02', normalizedUnitCode: 'A1.05.02', ownerContactId: 'ct-multi' };
  const evMulti2 = tagEngine.evaluateApartmentTags({
    apartment: aptOwner1,
    allApartments: [aptOwner1, aptOwner2],
    machines: [],
    contacts: [ownerCt],
    jobs: [],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const evMulti1 = tagEngine.evaluateApartmentTags({
    apartment: aptOwner1,
    allApartments: [aptOwner1],
    machines: [],
    contacts: [ownerCt],
    jobs: [],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  check(
    'Chủ nhiều căn: có khi đứng tên >= 2 căn, tự mất khi chỉ còn 1 căn',
    evMulti2.effectiveTags.includes('chu_nhieu_can') &&
      !evMulti1.effectiveTags.includes('chu_nhieu_can')
  );

  // --- 4. Chậm thanh toán: chỉ khi ĐANG còn nợ >= 3 ngày; trả xong (dù từng trễ > 7 ngày) phải tự mất ---
  const jobUnpaid4d = {
    ...jobFirst,
    id: 'j-unpaid',
    executionDate: '2026-12-10',
    paymentStatus: 'chua_thu',
    payments: [],
  };
  const jobPaidLate15d = {
    ...jobFirst,
    id: 'j-paid-late',
    executionDate: '2026-11-01',
    paymentStatus: 'da_chuyen_khoan',
    payments: [{ id: 'p-late', amount: 300_000, method: 'chuyen_khoan', date: '2026-11-20' }],
  };
  const evUnpaid = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobUnpaid4d],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const evPaidLate = tagEngine.evaluateApartmentTags({
    apartment: baseApt,
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobPaidLate15d],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  check(
    'Chậm thanh toán: có khi đang còn nợ >= 3 ngày; tự mất ngay khi đã trả hết nợ (dù lịch sử trả sau > 7 ngày)',
    evUnpaid.effectiveTags.includes('cham_thanh_toan') &&
      !evPaidLate.effectiveTags.includes('cham_thanh_toan'),
    `unpaid=${evUnpaid.effectiveTags}, paidLate=${evPaidLate.effectiveTags}`
  );

  // --- 5. Nhãn tự động không bấm đè được + dữ liệu cũ an toàn + Tiềm năng mua máy tự gỡ khi Lắp đặt Đã xong ---
  const legacyDirtyApt = {
    ...baseApt,
    notes: 'Khách chê đắt so giá chỗ khác rẻ, hỏi mua máy mới thay máy cũ quá',
    manualTags: ['khach_quen', 'khach_moi', 'may_can_thay_mang', 'khach_so_gia', 'tiem_nang_mua_may'],
    removedAutoTags: ['cham_thanh_toan', 'canh_bao_tds', 'khach_moi', 'loi_khoang_het'],
    aiTags: ['tiem_nang_mua_may', 'khach_so_gia'],
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const evLegacy = tagEngine.evaluateApartmentTags({
    apartment: legacyDirtyApt,
    allApartments: [legacyDirtyApt],
    machines: [],
    contacts: [],
    jobs: [jobUnpaid4d], // 1 việc <= 30 ngày + đang nợ >= 3 ngày
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  check(
    'Dữ liệu cũ có mã nhãn cũ không lỗi, không mất trường thô; removedAutoTags cũ không khóa nhãn tự động; manualTags chỉ giữ 2 nhãn thủ công',
    Array.isArray(legacyDirtyApt.manualTags) &&
      legacyDirtyApt.manualTags.length === 5 &&
      evLegacy.effectiveTags.includes('cham_thanh_toan') &&
      evLegacy.effectiveTags.includes('khach_moi') &&
      evLegacy.effectiveTags.includes('khach_so_gia') &&
      evLegacy.effectiveTags.includes('tiem_nang_mua_may') &&
      !evLegacy.effectiveTags.includes('khach_quen') &&
      !evLegacy.effectiveTags.includes('may_can_thay_mang'),
    `evLegacy=${JSON.stringify(evLegacy.effectiveTags)}`
  );

  // Bấm toggle vào nhãn tự động -> không được phép ghi vào manualTags / removedAutoTags
  const tryToggleAuto = tagEngine.toggleManualApartmentTag({
    apartment: baseApt,
    tag: 'khach_moi',
    currentlyActive: true,
  });
  const tryToggleManual = tagEngine.toggleManualApartmentTag({
    apartment: baseApt,
    tag: 'khach_so_gia',
    currentlyActive: false,
  });
  check(
    'toggleManualApartmentTag không cho bấm đè nhãn tự động, chỉ bật/tắt 2 nhãn thủ công',
    !tryToggleAuto.manualTags.includes('khach_moi') &&
      !tryToggleAuto.removedAutoTags.includes('khach_moi') &&
      tryToggleManual.manualTags.includes('khach_so_gia'),
    `autoToggle=${JSON.stringify(tryToggleAuto)}, manualToggle=${JSON.stringify(tryToggleManual)}`
  );

  // Tiềm năng mua máy: aiTags cũ & ghi chú từ khóa không tự bật; khi có việc Lắp đặt máy mới Đã xong -> tự gỡ
  const aptAiOnly = {
    ...baseApt,
    notes: 'Khách hỏi mua máy mới, chê đắt so giá',
    manualTags: [],
    aiTags: ['tiem_nang_mua_may', 'khach_so_gia'],
  };
  const evAiOnly = tagEngine.evaluateApartmentTags({
    apartment: aptAiOnly,
    allApartments: [aptAiOnly],
    machines: [{ ...macTds, purchaseDate: { isoDate: '2018-01-01', precision: 'exact' } }],
    contacts: [],
    jobs: [],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  const jobInstallDone = {
    ...jobFirst,
    id: 'j-install-done',
    serviceTypes: ['lap_dat'],
    status: 'da_xong',
    executionDate: '2026-12-12',
    updatedAt: '2026-12-12T10:00:00Z',
  };
  const evAfterInstallDone = tagEngine.evaluateApartmentTags({
    apartment: { ...baseApt, manualTags: ['tiem_nang_mua_may', 'khach_so_gia'], updatedAt: '2026-12-01T00:00:00Z' },
    allApartments: [baseApt],
    machines: [],
    contacts: [],
    jobs: [jobInstallDone],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-15',
  });
  check(
    'Tiềm năng mua máy & Khách so giá không tự bật từ aiTags cũ/từ khóa/máy >=5 năm; Tiềm năng mua máy tự gỡ khi có việc Lắp đặt Đã xong',
    evAiOnly.effectiveTags.length === 0 &&
      !evAfterInstallDone.effectiveTags.includes('tiem_nang_mua_may') &&
      evAfterInstallDone.effectiveTags.includes('khach_so_gia'),
    `aiOnly=${evAiOnly.effectiveTags}, afterInstall=${evAfterInstallDone.effectiveTags}`
  );

  // --- 6. Riêng tư (prompt AI + Cho khách xem) & Xuất Excel ---
  const dirtyText =
    'Nhãn: Chậm thanh toán, Tiềm năng mua máy, Khách so giá, Khách thuê hay đổi, cham_thanh_toan, tiem_nang_mua_may, khach_so_gia, khach_thue_hay_doi';
  const p1 = buildMessageRewritePrompt({
    originalMessage: 'Chào anh/chị',
    style: 'lich_su',
    customerContext: dirtyText,
    domainContext: dirtyText,
  });
  const p2 = buildCareMessagePrompt({
    careContext: dirtyText,
    defaultDraft: 'Chào anh/chị',
    roleLabel: 'Chủ nhà',
    domainContext: dirtyText,
  });
  const p3 = buildReceiptCommentPrompt({
    machineLabel: 'Karofi',
    replacedSummary: 'Lõi 1-2-3',
    notes: dirtyText,
    domainContext: dirtyText,
  });
  const allPrompts = `${p1}\n${p2}\n${p3}`.toLowerCase();
  const forbiddenTokens = [
    'chậm thanh toán',
    'cham_thanh_toan',
    'tiềm năng mua máy',
    'tiem_nang_mua_may',
    'khách so giá',
    'khach_so_gia',
    'khách thuê hay đổi',
    'khach_thue_hay_doi',
  ];
  const custModel = buildCustomerViewModel({
    apartment: legacyDirtyApt,
    machines: [macTds],
    jobs: [jobUnpaid4d],
    photos: [],
    settings: DEFAULT_SETTINGS,
    today: '2026-12-15',
  });
  const custPlain = buildCustomerViewPlainText(custModel).toLowerCase();
  check(
    'Nhãn riêng tư (cả mới lẫn cũ) bị lọc sạch 100% khỏi prompt AI gửi khách và chế độ Cho khách xem',
    forbiddenTokens.every((tok) => !allPrompts.includes(tok) && !custPlain.includes(tok))
  );

  const exportWb = buildFullExportWorkbook({
    apartments: [aptOwner1, aptOwner2],
    contacts: [ownerCt],
    machines: [{ ...macTds, apartmentId: aptOwner1.id }],
    jobs: [{ ...jobBadRo, apartmentId: aptOwner1.id }],
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    todayISO: '2026-10-15',
  });
  const aptRows = XLSX.utils.sheet_to_json(exportWb.Sheets['Căn hộ'], { header: 1 });
  const tagColIdx = aptRows[0].indexOf('Nhãn');
  const exportedTagsCell = String(aptRows[1]?.[tagColIdx] || '');
  check(
    'Xuất Excel sheet Căn hộ cột Nhãn hiển thị đúng nhãn mới (Cảnh báo TDS, Chủ nhiều căn, Khách mới)',
    tagColIdx >= 0 &&
      exportedTagsCell.includes('Cảnh báo TDS') &&
      exportedTagsCell.includes('Chủ nhiều căn') &&
      exportedTagsCell.includes('Khách mới'),
    `exported="${exportedTagsCell}"`
  );
}

console.log('\n=== CHẶNG 7A.2 – MỤC 2: Chi tiết căn tách nhãn tự động (chỉ đọc) / thủ công & Lắp đặt xong tự gỡ ===');
{
  const detailSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ApartmentDetailView.tsx'),
    'utf8'
  );
  const jobFormSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'),
    'utf8'
  );

  check(
    'ApartmentDetailView chỉ render nút bấm toggleManualApartmentTag cho MANUAL_CUSTOMER_TAGS, nhãn tự động chỉ đọc và bỏ câu "(sẽ không tự gắn lại)"',
    detailSrc.includes('MANUAL_CUSTOMER_TAGS.map((tag) => renderManualTagBtn(tag))') &&
      !detailSrc.includes('PUBLIC_CUSTOMER_TAGS.map((tag) => renderTagBtn(tag))') &&
      !detailSrc.includes('PRIVATE_CUSTOMER_TAGS.map((tag) => renderTagBtn(tag))') &&
      !detailSrc.includes('(sẽ không tự gắn lại)'),
    'ApartmentDetailView vẫn đang cho bấm toggle trên toàn bộ PUBLIC/PRIVATE tags'
  );

  const cleanedManual = tagEngine.clearPotentialBuyTagOnCompletedInstall([
    'khach_quen',
    'tiem_nang_mua_may',
    'khach_so_gia',
  ]);
  const jobPersistSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/jobPersistence.ts'),
    'utf8'
  );
  check(
    'QuickJobForm (qua saveQuickJobAtomically) tự gỡ nhãn "tiem_nang_mua_may" trên căn khi lưu việc Lắp đặt Đã xong (giữ nguyên dữ liệu thô khác)',
    Array.isArray(cleanedManual) &&
      !cleanedManual.includes('tiem_nang_mua_may') &&
      cleanedManual.includes('khach_so_gia') &&
      cleanedManual.includes('khach_quen') &&
      jobFormSrc.includes('saveQuickJobAtomically') &&
      jobPersistSrc.includes('clearPotentialBuyTagOnCompletedInstall'),
    'QuickJobForm / jobPersistence chưa gọi clearPotentialBuyTagOnCompletedInstall khi hoàn thành việc Lắp đặt'
  );
}

console.log('\n=== CHẶNG 7A.2 – MỤC 3: Thẻ căn tối đa 2 nhãn theo ưu tiên, KHÔNG chip +N, lọc đủ nhãn & bỏ nút AI gắn nhãn ===');
{
  const allShuffled = [
    'khach_so_gia',
    'khach_moi',
    'chu_nhieu_can',
    'tiem_nang_mua_may',
    'canh_bao_tds',
    'cham_thanh_toan',
  ];
  const cardDefault = tagEngine.selectCardDisplayTags(allShuffled, false);
  const cardWithPrivate = tagEngine.selectCardDisplayTags(allShuffled, true);
  const cardMidPriority = tagEngine.selectCardDisplayTags(
    ['khach_so_gia', 'khach_moi', 'tiem_nang_mua_may'],
    true
  );

  check(
    'selectCardDisplayTags chọn tối đa 2 nhãn đúng thứ tự ưu tiên (mặc định ẩn riêng tư & khi bật riêng tư)',
    JSON.stringify(cardDefault) === JSON.stringify(['canh_bao_tds', 'chu_nhieu_can']) &&
      JSON.stringify(cardWithPrivate) === JSON.stringify(['cham_thanh_toan', 'canh_bao_tds']) &&
      JSON.stringify(cardMidPriority) === JSON.stringify(['tiem_nang_mua_may', 'khach_moi']),
    `default=${JSON.stringify(cardDefault)}, priv=${JSON.stringify(cardWithPrivate)}, mid=${JSON.stringify(cardMidPriority)}`
  );

  const aptsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ApartmentsView.tsx'),
    'utf8'
  );
  const aiSettingsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/AiSettingsView.tsx'),
    'utf8'
  );

  check(
    'ApartmentsView dùng selectCardDisplayTags (tối đa 2 nhãn, KHÔNG chip +N), vẫn lọc theo đầy đủ row.tags và đã bỏ nút "AI gắn nhãn"',
    aptsSrc.includes('selectCardDisplayTags(') &&
      !aptsSrc.includes('visibleTags.slice(0, 4)') &&
      !aptsSrc.includes('AI gắn nhãn') &&
      !aptsSrc.includes('runCustomerTagBatchAI') &&
      aptsSrc.includes('!row.tags.includes(tagFilter)') &&
      !aiSettingsSrc.includes("'customer_tagger'"),
    'ApartmentsView hoặc AiSettingsView vẫn còn slice(0, 4) / AI gắn nhãn / customer_tagger'
  );
}

console.log(`\nKẾT QUẢ TEST 7A.2: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
