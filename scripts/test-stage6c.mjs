/**
 * KIỂM THỬ CHẶNG 6C: AI Chăm sóc khách & Quản lý (KHÔNG gọi API thật — dùng phản hồi AI giả lập).
 * Chạy: node --experimental-strip-types scripts/test-stage6c.mjs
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
  canRunMorningBriefingAI,
  computeMorningBriefing,
  getMorningBriefingRunId,
} from '../src/utils/morningBriefingEngine.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
import {
  evaluateApartmentTags,
  toggleManualApartmentTag,
} from '../src/utils/customerTagEngine.ts';
import { executeStructuredStatsQuery } from '../src/utils/statsQueryEngine.ts';
import { retrieveKnowledgeSnippets } from '../src/utils/knowledgeSearchEngine.ts';
import { buildReferrerCommissionStatement } from '../src/utils/commissionStatement.ts';
import {
  validateKnowledgeQaJSON,
  validateMorningPriorityJSON,
  validateReportCommentaryJSON,
  validateStatsVoiceQueryJSON,
} from '../src/ai/schemas.ts';
import { GeminiProvider } from '../src/ai/provider.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { computePeriodStats } from '../src/utils/statsEngine.ts';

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
// 1. BẢN TIN BUỔI SÁNG: ĐÚNG SỐ KHI OFFLINE & CHỈ GỌI AI 1 LẦN/NGÀY CHO CẢ 2 MÁY
// =========================================================================
console.log('\n=== 1. Bản tin buổi sáng (offline numbers + chống trùng 2 máy 1 lần/ngày) ===');
{
  const apts = [
    { id: 'a1', project: 'Rivana', unitCode: 'A1.05.02', normalizedUnitCode: 'A1.05.02', detailAddress: '' },
  ];
  const macs = [
    {
      id: 'm1',
      apartmentId: 'a1',
      brand: 'Karofi',
      model: 'U95',
      externalLastReplaced: { loi_tho: { isoDate: '2025-01-01', precision: 'exact' } },
    },
  ];
  const cts = [{ id: 'c1', name: 'Chị Lan', phone: '0909111222', role: 'chu_nha', source: 'zalo_tu_nhan' }];
  const refs = [{ id: 'r1', name: 'Uyên', customCommissionType: 'fixed', customCommissionValue: 45000 }];
  const jobs = [
    // Hẹn hôm nay (2026-12-12)
    {
      id: 'j-today',
      apartmentId: 'a1',
      machineId: 'm1',
      contactId: 'c1',
      status: 'hen',
      scheduledDate: '2026-12-12',
      scheduledTime: '09:00',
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
    // Hôm qua (2026-12-11) làm xong: thu 450k, lãi 300k, Chưa thu tiền, TDS ra 65 (RO check), nợ HH 45k
    {
      id: 'j-yest',
      apartmentId: 'a1',
      machineId: 'm1',
      contactId: 'c1',
      status: 'da_xong',
      paymentStatus: 'chua_thu',
      executionDate: '2026-12-11',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      collectedAmount: 450_000,
      totalCost: 105_000,
      totalRefPrice: 450_000,
      referrerId: 'r1',
      commissionAmount: 45_000,
      commissionStatus: 'chua_tra',
      profit: 300_000,
      tdsOut: 65,
      tdsPoint: 'sau_mang_ro',
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
    // Đợi phản hồi (cần gọi/nhắn lại)
    {
      id: 'j-wait',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'da_bao_gia',
      contactDate: '2026-12-09',
      serviceTypes: ['tu_van'],
      items: [],
      coreGroupsReplaced: [],
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];

  const inquiriesForBriefing = [
    {
      id: 'inq-brief-1',
      customerName: 'Chị Hương',
      phone: '0909888777',
      interestType: 'may_moi',
      interestLabel: 'Karofi U95',
      quotedPrice: 5_200_000,
      sourceKind: 'khac',
      status: 'moi_hoi',
      remindCount: 0,
      lastContactDate: '2026-12-04', // Cách 2026-12-12 đúng 8 ngày (>= 7) -> đến hạn nhắc 1!
      nextFollowUpDate: '2026-12-11',
      createdAt: '2026-12-04T00:00:00Z',
      updatedAt: '2026-12-04T00:00:00Z',
    },
  ];

  const briefing = computeMorningBriefing({
    todayISO: '2026-12-12',
    apartments: apts,
    machines: macs,
    contacts: cts,
    jobs,
    inquiries: inquiriesForBriefing,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    referrers: refs,
    reminderCycles: [],
    aiPeriodicRuns: [],
    settings: DEFAULT_SETTINGS,
  });

  check('Bản tin sáng tính đúng 1 lịch hẹn hôm nay & 1 món đồ cần mang', briefing.scheduledTodayCount === 1 && briefing.packingItemsCount === 1);
  check('Hôm qua thu 450.000đ, lãi 300.000đ (1 việc)', briefing.yesterdayJobsCount === 1 && briefing.yesterdayRevenue === 450_000 && briefing.yesterdayProfit === 300_000);
  check('Đếm đúng tiền chưa thu (450.000đ), RO check (1), cần gọi lại (1), nợ HH (45.000đ)', briefing.unpaidAmount === 450_000 && briefing.roCheckCount === 1 && briefing.needCallbackCount === 1 && briefing.unpaidCommissionAmount === 45_000);

  // Chống chạy trùng giữa 2 máy:
  const gateBeforeSync = canRunMorningBriefingAI({
    todayISO: '2026-12-12',
    syncEnabled: true,
    syncCompletedAfterOpen: false,
    existingRuns: [],
  });
  check('Chặn gọi AI bản tin sáng khi máy chưa đồng bộ Drive xong', gateBeforeSync.allowed === false);

  const gatePhoneA = canRunMorningBriefingAI({
    todayISO: '2026-12-12',
    syncEnabled: true,
    syncCompletedAfterOpen: true,
    existingRuns: [],
  });
  check('Máy A sau khi đồng bộ xong -> được phép gọi AI (1 lần)', gatePhoneA.allowed === true);

  // Máy A lưu bản ghi -> đồng bộ sang Máy B -> Máy B bị chặn gọi lại trong cùng ngày!
  const runFromPhoneA = {
    id: getMorningBriefingRunId('2026-12-12'),
    feature: 'morning_briefing',
    periodKey: '2026-12-12',
    createdByDeviceId: 'phone-A',
    resultText: 'Ưu tiên mua 1 bộ 3 lõi thô trước 9h và thu 450k căn A1.05.02.',
    createdAt: '2026-12-12T00:10:00Z',
  };
  const gatePhoneB = canRunMorningBriefingAI({
    todayISO: '2026-12-12',
    syncEnabled: true,
    syncCompletedAfterOpen: true,
    existingRuns: [runFromPhoneA],
  });
  check('Máy B thấy bản ghi hôm nay của Máy A -> BỎ QUA, không gọi lại AI (tối đa 1 lần/ngày cả 2 máy)', gatePhoneB.allowed === false);
  check('Validate câu ưu tiên AI hoạt động', validateMorningPriorityJSON({ priorityMessage: 'Ưu tiên sáng nay.' }).priorityMessage === 'Ưu tiên sáng nay.');
}

// =========================================================================
// 2. DANH SÁCH CHĂM SÓC: QUY TẮC NHẮC TỐI ĐA 2 LẦN + TIN CẢM ƠN 1–2 NGÀY (TẮT ĐƯỢC)
// =========================================================================
console.log('\n=== 2. Danh sách chăm sóc (tối đa 2 lần, tin cảm ơn 1–2 ngày, tắt được) ===');
{
  const apts = [
    { id: 'a1', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01', detailAddress: '', ownerContactId: 'c1' },
    { id: 'a2', project: 'Rivana', unitCode: 'A2.02.02', normalizedUnitCode: 'A2.02.02', detailAddress: '', ownerContactId: 'c2' },
  ];
  const cts = [
    { id: 'c1', name: 'Anh Nam', role: 'chu_nha', source: 'zalo_tu_nhan' },
    { id: 'c2', name: 'Chị Mai', role: 'chu_nha', source: 'zalo_tu_nhan' },
  ];
  const macs = [
    // Máy 1: quá hạn lõi thô (~7 tháng), chưa nhắc lần nào -> PHẢI có trong danh sách
    { id: 'm1', apartmentId: 'a1', brand: 'Karofi', model: 'U95', externalLastReplaced: { loi_tho: { isoDate: '2025-08-01', precision: 'exact' } } },
    // Máy 2: quá hạn lõi thô (~7 tháng), nhưng ĐÃ NHẮC ĐỦ 2 LẦN -> KHÔNG được nhắc thêm!
    { id: 'm2', apartmentId: 'a2', brand: 'Kangaroo', model: 'KG116', externalLastReplaced: { loi_tho: { isoDate: '2025-08-01', precision: 'exact' } } },
  ];
  const cycles = [
    {
      id: 'm2__loi_tho',
      machineId: 'm2',
      apartmentId: 'a2',
      coreGroup: 'loi_tho',
      forDueDate: '2026-05-01',
      remindCount: 2,
      firstRemindedAt: '2026-12-01',
      lastRemindedAt: '2026-12-05',
      updatedAt: '2026-12-05T00:00:00Z',
    },
  ];
  const jobs = [
    // Việc mới xong hôm qua (diff = 1 ngày) -> phải hiện Tin cảm ơn!
    {
      id: 'j-done-1d',
      apartmentId: 'a1',
      machineId: 'm1',
      contactId: 'c1',
      status: 'da_xong',
      executionDate: '2026-12-11',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      collectedAmount: 300_000,
      totalCost: 90_000,
      totalRefPrice: 300_000,
      commissionAmount: 0,
      profit: 210_000,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
    // Việc xong 5 ngày trước -> KHÔNG hiện Tin cảm ơn (chỉ 1-2 ngày!)
    {
      id: 'j-done-5d',
      apartmentId: 'a2',
      contactId: 'c2',
      status: 'da_xong',
      executionDate: '2026-12-07',
      serviceTypes: ['thay_loi'],
      items: [],
      coreGroupsReplaced: [],
      collectedAmount: 300_000,
      totalCost: 90_000,
      totalRefPrice: 300_000,
      commissionAmount: 0,
      profit: 210_000,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    },
  ];

  const listOn = buildCareList({
    todayISO: '2026-12-12',
    apartments: apts,
    machines: macs,
    contacts: cts,
    jobs,
    reminderCycles: cycles,
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: { ...DEFAULT_SETTINGS, thankYouFollowUpEnabled: true },
  });

  const thankYous = listOn.filter((i) => i.category === 'cam_on_sau_lam');
  const overdues = listOn.filter((i) => i.category === 'qua_han_lau');
  check('Tin cảm ơn chỉ hiện đúng việc xong cách 1–2 ngày (1 mục, không hiện việc 5 ngày)', thankYous.length === 1 && thankYous[0].job?.id === 'j-done-1d');
  check('Tin cảm ơn có hỏi máy chạy ổn & nhắc chương trình giới thiệu', thankYous[0].defaultMessage.includes('giới thiệu'));
  check('Tôn trọng quy tắc nhắc tối đa 2 lần: m2 đã nhắc 2 lần KHÔNG xuất hiện lại', overdues.some((i) => i.machine?.id === 'm1') && !overdues.some((i) => i.machine?.id === 'm2'));

  // Khi TẮT thankYouFollowUpEnabled -> không còn mục tin cảm ơn nào
  const listOff = buildCareList({
    todayISO: '2026-12-12',
    apartments: apts,
    machines: macs,
    contacts: cts,
    jobs,
    reminderCycles: cycles,
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: { ...DEFAULT_SETTINGS, thankYouFollowUpEnabled: false },
  });
  check('Tắt tùy chọn Tin cảm ơn -> ẩn hoàn toàn nhóm cảm ơn sau làm', listOff.filter((i) => i.category === 'cam_on_sau_lam').length === 0);
}

// =========================================================================
// 3. PHÂN LOẠI KHÁCH (THEO QUY TẮC + KHÔNG GHI ĐÈ NHÃN SỬA TAY)
// =========================================================================
console.log('\n=== 3. Phân loại khách theo quy tắc & bảo vệ nhãn sửa tay ===');
{
  const owner = { id: 'ct-owner', name: 'Chú Hùng', phone: '0911222333', role: 'chu_nha', source: 'zalo_tu_nhan' };
  const apt1 = {
    id: 'apt-1',
    project: 'Rivana',
    unitCode: 'A1.10.01',
    normalizedUnitCode: 'A1.10.01',
    detailAddress: '',
    ownerContactId: 'ct-owner',
    currentTenantContactId: 'ct-t2',
    occupancyHistory: [
      { contactId: 'ct-t1', role: 'khach_thue', isCurrent: false },
      { contactId: 'ct-t2', role: 'khach_thue', isCurrent: true },
    ],
    notes: 'Khách hay so giá chỗ khác rẻ hơn',
    aiTags: ['tiem_nang_mua_may'],
    manualTags: ['tiem_nang_mua_may'],
    removedAutoTags: ['khach_so_gia'],
  };
  const apt2 = {
    id: 'apt-2',
    project: 'Rivana',
    unitCode: 'A1.10.02',
    normalizedUnitCode: 'A1.10.02',
    detailAddress: '',
    ownerContactId: 'ct-owner',
    occupancyHistory: [],
  };
  const mac1 = { id: 'm1', apartmentId: 'apt-1', brand: 'Karofi', model: 'U95' };
  const jobs = [
    { id: 'j1', apartmentId: 'apt-1', machineId: 'm1', contactId: 'ct-owner', status: 'da_xong', executionDate: '2026-01-01', collectedAmount: 300_000, totalCost: 90_000, profit: 210_000, commissionAmount: 0, serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'j2', apartmentId: 'apt-1', machineId: 'm1', contactId: 'ct-owner', status: 'da_xong', paymentStatus: 'chua_thu', executionDate: '2026-12-01', collectedAmount: 450_000, totalCost: 150_000, profit: 300_000, commissionAmount: 0, tdsOut: 72, tdsPoint: 'sau_mang_ro', serviceTypes: ['thay_loi'], items: [], coreGroupsReplaced: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
  ];

  const ev = evaluateApartmentTags({
    apartment: apt1,
    allApartments: [apt1, apt2],
    machines: [mac1],
    contacts: [owner],
    jobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });

  check('Tự gắn: Chủ nhiều căn (2 căn), Chậm TT (đang nợ >=3 ngày), Cảnh báo TDS (TDS 72) & không còn gắn Khách mới khi >=2 việc',
    !ev.effectiveTags.includes('khach_moi') &&
      ev.effectiveTags.includes('chu_nhieu_can') &&
      ev.effectiveTags.includes('cham_thanh_toan') &&
      ev.effectiveTags.includes('canh_bao_tds')
  );
  check('Giữ đúng nhãn thủ công "Tiềm năng mua máy" từ manualTags',
    ev.effectiveTags.includes('tiem_nang_mua_may')
  );
  check('Không tự gắn "khach_so_gia" từ ghi chú cũ khi chủ app không bật tay', !ev.effectiveTags.includes('khach_so_gia'));

  const toggled = toggleManualApartmentTag({ apartment: apt1, tag: 'tiem_nang_mua_may', currentlyActive: true });
  check('Helper toggleManualApartmentTag gỡ nhãn thủ công khỏi manualTags khi tắt', !toggled.manualTags.includes('tiem_nang_mua_may'));

  // Kiểm tra Xuất Excel có cột "Nhãn" trong sheet "Căn hộ"
  const wb = buildFullExportWorkbook({
    apartments: [apt1, apt2],
    contacts: [owner],
    machines: [mac1],
    jobs,
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    todayISO: '2026-12-12',
  });
  const aptSheetRows = XLSX.utils.sheet_to_json(wb.Sheets['Căn hộ'], { header: 1 });
  const headerIdx = aptSheetRows[0].indexOf('Nhãn');
  check('Xuất Excel sheet Căn hộ có cột "Nhãn" & chứa đúng nhãn khách', headerIdx >= 0 && String(aptSheetRows[1][headerIdx]).includes('Chủ nhiều căn') && String(aptSheetRows[1][headerIdx]).includes('Cảnh báo TDS'));
}

// =========================================================================
// 4. HỎI SỐ LIỆU BẰNG LỜI: CÂU HỎI -> TRUY VẤN -> KHỚP STATSENGINE & TỪ CHỐI NGOÀI DANH SÁCH
// =========================================================================
console.log('\n=== 4. Hỏi số liệu bằng lời (khớp statsEngine + từ chối câu ngoài danh sách) ===');
{
  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const wb = XLSX.read(fs.readFileSync(xlsxPath), { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

    // Giả lập AI dịch "năm 2026 lãi bao nhiêu" -> profit_revenue_summary / specific_year / 2026
    const mockProvider = new GeminiProvider({
      retryDelayMs: 5,
      fetchImpl: async () =>
        makeGeminiTextResponse(
          JSON.stringify({
            metric: 'profit_revenue_summary',
            periodType: 'specific_year',
            periodValue: '2026',
          })
        ),
    });
    const aiRes = await mockProvider.generateStructuredJSON({
      apiKey: 'FAKE',
      model: 'gemini-2.5-flash',
      prompt: 'năm 2026 lãi bao nhiêu',
    });
    const q = validateStatsVoiceQueryJSON(aiRes.json);
    const exec = executeStructuredStatsQuery({
      query: q,
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      packages: DEFAULT_PACKAGES,
      materials: DEFAULT_MATERIALS,
      stockMovements: parsed.stockMovements,
      referrers: parsed.referrers,
      todayISO: '2026-12-12',
    });
    const refStats = computePeriodStats({
      mode: 'year',
      periodKey: '2026',
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      packages: DEFAULT_PACKAGES,
    });
    check(
      'Truy vấn "năm 2026 lãi bao nhiêu" trả con số khớp 100% statsEngine',
      exec.supported && exec.primaryValueText.includes(refStats.profit.toLocaleString('vi-VN')) && exec.jobs.length === refStats.jobCount,
      `${exec.primaryValueText} vs ${refStats.profit}`
    );

    // Câu hỏi ngoài danh sách ("ngày mai trời có mưa không?") -> từ chối nhẹ nhàng + gợi ý câu hỏi mẫu
    const unsupportedExec = executeStructuredStatsQuery({
      query: validateStatsVoiceQueryJSON({
        metric: 'unsupported',
        periodType: 'this_month',
        unsupportedReason: 'App không có dữ liệu dự báo thời tiết.',
      }),
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      packages: DEFAULT_PACKAGES,
      materials: DEFAULT_MATERIALS,
      stockMovements: parsed.stockMovements,
      referrers: parsed.referrers,
      todayISO: '2026-12-12',
    });
    check(
      'Câu hỏi ngoài danh sách bị từ chối nhẹ nhàng & trả 6 câu hỏi mẫu',
      unsupportedExec.supported === false && unsupportedExec.suggestedQuestions.length === 6
    );
  }
}

// =========================================================================
// 5. HỎI ĐÁP SỔ TAY & KỸ THUẬT: CHỈ TRÍCH TỪ DỮ LIỆU THẬT, KHÔNG BỊA
// =========================================================================
console.log('\n=== 5. Hỏi đáp Sổ tay & Kỹ thuật (chỉ trích nguồn có thật) ===');
{
  const notebook = [
    { id: 'nb-1', title: 'Lõi số 5 KAQ-U95', content: 'Máy KAQ-U95 dùng cụm lõi chức năng Smax HP6.0 hoặc T33, giá tham khảo 950.000đ.', updatedAt: '2026-12-01T00:00:00Z' },
  ];
  const apts = [{ id: 'apt-b5', project: 'Rivana', unitCode: 'B5.08', normalizedUnitCode: 'B5.08', detailAddress: '' }];
  const jobs = [
    { id: 'j-b5', apartmentId: 'apt-b5', contactId: 'c1', status: 'da_xong', executionDate: '2026-11-20', items: [{ name: 'Karofi thường Duo 1-2-3', quantity: 1 }], collectedAmount: 300_000 },
  ];

  const sn1 = retrieveKnowledgeSnippets({
    question: 'máy KAQ-U95 lõi số 5 là lõi gì, giá bao nhiêu',
    notebook,
    troubleshootingLogs: [],
    materials: DEFAULT_MATERIALS,
    machineProducts: [],
    apartments: apts,
    machines: [],
    contacts: [],
    jobs,
  });
  check('Tìm đúng ghi chú Sổ tay cho câu hỏi KAQ-U95', sn1.some((s) => s.sourceKey === 'notebook:nb-1'));

  const sn2 = retrieveKnowledgeSnippets({
    question: 'căn B5.08 lần trước thay gì',
    notebook,
    troubleshootingLogs: [],
    materials: DEFAULT_MATERIALS,
    machineProducts: [],
    apartments: apts,
    machines: [],
    contacts: [],
    jobs,
  });
  check('Tìm đúng lịch sử căn B5.08', sn2.some((s) => s.sourceKey === 'apartment:apt-b5' && s.excerpt.includes('Karofi thường Duo 1-2-3')));

  // Câu hỏi không có dữ liệu -> 0 snippet -> không bịa
  const snEmpty = retrieveKnowledgeSnippets({
    question: 'giá xăng dầu thế giới hôm nay',
    notebook,
    troubleshootingLogs: [],
    materials: DEFAULT_MATERIALS,
    machineProducts: [],
    apartments: apts,
    machines: [],
    contacts: [],
    jobs,
  });
  check('Câu hỏi không có dữ liệu trong app -> 0 snippet (báo không có, không bịa)', snEmpty.length === 0);

  // Kiểm tra lọc nguồn bịa trong validateKnowledgeQaJSON
  const qaChecked = validateKnowledgeQaJSON(
    {
      found: true,
      answer: 'Theo sổ tay, KAQ-U95 dùng Smax HP6.0 giá 950.000đ.',
      citedSourceKeys: ['notebook:nb-1', 'notebook:nguon_bia_khong_ton_tai'],
    },
    new Set(['notebook:nb-1'])
  );
  check('Lọc bỏ nguồn trích dẫn AI tự bịa, chỉ giữ nguồn thật notebook:nb-1', qaChecked.citedSourceKeys.length === 1 && qaChecked.citedSourceKeys[0] === 'notebook:nb-1');
  check('Validate nhận xét báo cáo hoạt động', validateReportCommentaryJSON({ summary: 'Tăng 15%', highlights: ['Zalo tốt'], actionItems: ['Nhập lõi 123'] }).actionItems.length === 1);
}

// =========================================================================
// 6. ĐỐI SOÁT HOA HỒNG KHỚP CHẶNG 4B (UYÊN = 180.000Đ, 4 VIỆC, LỆCH 0Đ)
// =========================================================================
console.log('\n=== 6. Đối soát hoa hồng khớp 4B (Uyên 180.000đ) ===');
{
  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const wb = XLSX.read(fs.readFileSync(xlsxPath), { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
    const uyen = parsed.referrers.find((r) => r.name.toLowerCase().includes('uyên'));
    check('Tìm thấy người giới thiệu Uyên trong dữ liệu Excel thật', Boolean(uyen));
    if (uyen) {
      const stmt = buildReferrerCommissionStatement({
        referrer: uyen,
        jobs: parsed.jobs,
        apartments: parsed.apartments,
        contacts: parsed.contacts,
        monthKey: 'all',
      });
      check(
        'Đối soát hoa hồng Uyên khớp 100% Chặng 4B: 4 việc, tổng HH 180.000đ, đã trả 180.000đ, còn nợ 0đ',
        stmt.jobCount === 4 &&
          stmt.totalCommission === 180_000 &&
          stmt.paidCommission === 180_000 &&
          stmt.unpaidCommission === 0 &&
          stmt.messageText.includes('180.000đ'),
        `jobs=${stmt.jobCount}, comm=${stmt.totalCommission}`
      );
    }
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6C: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
