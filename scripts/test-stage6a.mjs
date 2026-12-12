/**
 * KIỂM THỬ CHẶNG 6A: Nền tảng AI Gemini & Nhập liệu nhanh (KHÔNG gọi API thật — dùng phản hồi giả lập).
 * Chạy: node --experimental-strip-types scripts/test-stage6a.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

import { parseVietnameseMoney, normalizeAliasKey } from '../src/ai/moneyParserVN.ts';
import {
  GeminiProvider,
  AiFriendlyError,
  parseSafeJSONFromAiText,
  pickRecommendedFastModel,
  pickRecommendedProModel,
} from '../src/ai/provider.ts';
import {
  VOICE_QUICK_ENTRY_SCHEMA,
  BILL_SCANNER_SCHEMA,
  MACHINE_LABEL_SCHEMA,
  CUSTOMER_CHAT_SCHEMA,
  validateVoiceQuickEntryJSON,
  validateBillScannerJSON,
  buildBillReconciliationPreview,
  validateAndEnrichMachineLabelJSON,
  validateMessageRewriteJSON,
  validateAndEnrichCustomerChatJSON,
  findUnverifiedPricesInReply,
} from '../src/ai/schemas.ts';
import {
  buildDomainDictionarySlice,
  formatLearningExamplesForPrompt,
} from '../src/ai/domainDictionary.ts';
import {
  buildVoiceQuickEntryPrompt,
  buildBillScannerPrompt,
  buildManualGeminiBillPrompt,
  buildMachineLabelPrompt,
  buildMessageRewritePrompt,
  buildCustomerChatPrompt,
} from '../src/ai/prompts.ts';
import {
  buildPrunedLearningExamples,
  shouldRunPeriodicAiTask,
  MAX_LEARNING_EXAMPLES_PER_FEATURE,
} from '../src/ai/aiLogs.ts';
import { cleanMessageText } from '../src/utils/textClean.ts';
import { DEFAULT_MATERIALS, DEFAULT_PACKAGES, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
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

function makeJsonResponse(status, bodyObj) {
  return new Response(JSON.stringify(bodyObj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeGeminiTextResponse(text) {
  return makeJsonResponse(200, {
    candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
  });
}

// =========================================================================
// 1. ĐỔI CÁCH NÓI TIỀN KIỂU VIỆT SANG SỐ
// =========================================================================
console.log('\n=== 1. Đổi cách nói tiền kiểu Việt sang số ===');
const moneyCases = [
  ['450 nghìn', 450_000],
  ['4 trăm rưỡi', 450_000],
  ['bốn trăm rưỡi', 450_000],
  ['1 triệu 2', 1_200_000],
  ['1 củ 2', 1_200_000],
  ['1 củ rưỡi', 1_500_000],
  ['2 lít', 200_000],
  ['2 lít rưỡi', 250_000],
  ['25 nghìn một cái', 25_000],
  ['5 chục', 50_000],
  ['3tr450', 3_450_000],
  ['300k', 300_000],
  ['5.500.000đ', 5_500_000],
];
for (const [input, expected] of moneyCases) {
  const got = parseVietnameseMoney(input);
  check(`"${input}" -> ${expected.toLocaleString('vi-VN')}đ`, got === expected, `nhận ${got}`);
}

// =========================================================================
// 2. CHỌN MODEL TỰ ĐỘNG (KHÔNG GHI CỨNG 1 TÊN DUY NHẤT)
// =========================================================================
console.log('\n=== 2. Tải danh sách model & tự chọn model nhanh / Pro ===');
{
  const mockProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () =>
      makeJsonResponse(200, {
        models: [
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-2.5-flash-lite',
            displayName: 'Gemini 2.5 Flash Lite',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-2.5-flash',
            displayName: 'Gemini 2.5 Flash',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/text-embedding-004',
            displayName: 'Embedding',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      }),
  });
  const models = await mockProvider.listModels('FAKE_TEST_KEY_NOT_REAL');
  check('Chỉ giữ các model Gemini hỗ trợ generateContent (3 model)', models.length === 3);
  check(
    'Ưu tiên chọn model nhanh & rẻ làm mặc định',
    pickRecommendedFastModel(models) === 'gemini-2.5-flash-lite'
  );
  check(
    'Chọn model Pro cho nút Đọc lại kỹ hơn',
    pickRecommendedProModel(models) === 'gemini-2.5-pro'
  );
}

// =========================================================================
// 3. CÂU NÓI -> ĐÚNG Ý ĐỊNH & ĐIỀN ĐÚNG FORM (3 VÍ DỤ ĐỀ BÀI)
// =========================================================================
console.log('\n=== 3. Giọng nói / câu gõ -> nhận đúng ý định & form ===');
{
  const voiceSamples = [
    {
      label: 'Tạo việc xong thu 4 trăm rưỡi',
      spoken: 'căn A1203 Vinhomes thay 3 lõi thô thu 4 trăm rưỡi xong rồi',
      mockAI: {
        intent: 'create_job',
        transcript: 'căn A1203 Vinhomes thay 3 lõi thô thu 4 trăm rưỡi xong rồi',
        summary: 'Hoàn thành thay 3 lõi thô căn A1203 Vinhomes, thu 450.000đ',
        project: 'Vinhomes',
        unitCode: 'A1203',
        serviceType: 'thay_loi',
        coreGroups: ['loi_tho'],
        status: 'da_xong',
        collectedAmount: '4 trăm rưỡi',
        uncertainFields: [],
      },
      assert: (r) =>
        r.intent === 'create_job' &&
        r.status === 'da_xong' &&
        r.unitCode === 'A1203' &&
        r.project === 'Vinhomes' &&
        r.collectedAmount === 450_000 &&
        r.coreGroups.includes('loi_tho'),
    },
    {
      label: 'Tạo lịch hẹn chiều mai 3 giờ',
      spoken: 'chị Lan B5 hẹn chiều mai 3 giờ thay lõi',
      mockAI: {
        intent: 'create_appointment',
        transcript: 'chị Lan B5 hẹn chiều mai 3 giờ thay lõi',
        summary: 'Hẹn chị Lan căn B5 lúc 15:00 ngày mai thay lõi',
        customerName: 'Chị Lan',
        unitCode: 'B5',
        serviceType: 'thay_loi',
        status: 'hen_lich',
        dateISO: '2026-12-13',
        timeHHmm: '15:00',
        uncertainFields: ['project'],
      },
      assert: (r) =>
        r.intent === 'create_appointment' &&
        r.status === 'hen_lich' &&
        r.customerName === 'Chị Lan' &&
        r.unitCode === 'B5' &&
        r.dateISO === '2026-12-13' &&
        r.timeHHmm === '15:00' &&
        r.uncertainFields.includes('project'),
    },
    {
      label: 'Nhập kho 5 lõi PP giá 25 nghìn một cái',
      spoken: 'mua 5 lõi PP ở Phương Anh 25 nghìn một cái',
      mockAI: {
        intent: 'purchase_stock',
        transcript: 'mua 5 lõi PP ở Phương Anh 25 nghìn một cái',
        summary: 'Nhập kho 5 lõi PP từ Phương Anh giá 25.000đ/cái',
        supplier: 'Phương Anh',
        purchaseLines: [{ itemName: 'Lõi PP 5 micron', quantity: 5, unitCost: '25 nghìn một cái' }],
        uncertainFields: [],
      },
      assert: (r) =>
        r.intent === 'purchase_stock' &&
        r.supplier === 'Phương Anh' &&
        r.purchaseLines?.length === 1 &&
        r.purchaseLines[0].quantity === 5 &&
        r.purchaseLines[0].unitCost === 25_000,
    },
  ];

  for (const s of voiceSamples) {
    const provider = new GeminiProvider({
      retryDelayMs: 5,
      fetchImpl: async () => makeGeminiTextResponse(JSON.stringify(s.mockAI)),
    });
    const prompt = buildVoiceQuickEntryPrompt({
      textInput: s.spoken,
      todayISO: '2026-12-12',
      hasAudio: false,
      domainContext: 'Vật tư: Lõi số 1 PP 5 micron',
    });
    const res = await provider.generateStructuredJSON({
      apiKey: 'FAKE_TEST_KEY_NOT_REAL',
      model: 'gemini-2.5-flash',
      prompt,
      responseSchema: VOICE_QUICK_ENTRY_SCHEMA,
    });
    const validated = validateVoiceQuickEntryJSON(res.json, s.spoken);
    check(`Voice intent: ${s.label}`, s.assert(validated), JSON.stringify(validated));
  }
}

// =========================================================================
// 4. HÓA ĐƠN -> PHIẾU NHẬP KHO + BÍ DANH + KIỂM TỔNG TIỀN
// =========================================================================
console.log('\n=== 4. Chụp hóa đơn -> phiếu nhập + bí danh + đối chiếu tổng ===');
{
  const materials = DEFAULT_MATERIALS;
  const ppMat = materials.find((m) => /số 1|pp/i.test(m.name)) ?? materials[0];
  const roMat = materials.find((m) => m.group === 'loi_ro') ?? materials[3];

  const existingAliases = [
    {
      id: 'alias-1',
      rawName: 'Lõi thô 1 PA',
      aliasKey: normalizeAliasKey('Lõi thô 1 PA'),
      materialId: ppMat.id,
      updatedAt: '2026-12-10T00:00:00.000Z',
    },
  ];

  const mockBillJson = {
    supplier: 'Phương Anh Water',
    dateISO: '2026-12-12',
    billTotal: 675_000,
    items: [
      { rawName: 'Lõi thô 1 PA', quantity: 5, unitCost: 25_000, lineTotal: 125_000 },
      { rawName: roMat.name, quantity: 2, unitCost: 200_000, lineTotal: 400_000 },
      { rawName: 'Van khóa áp cao OEM', quantity: 1, unitCost: 50_000, lineTotal: 50_000 },
      { rawName: 'Đèn UV khử khuẩn 12W nhập khẩu', quantity: 1, unitCost: 100_000, lineTotal: 100_000 },
    ],
    uncertainFields: [],
  };

  const provider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () => makeGeminiTextResponse(JSON.stringify(mockBillJson)),
  });
  const res = await provider.generateStructuredJSON({
    apiKey: 'FAKE_TEST_KEY_NOT_REAL',
    model: 'gemini-2.5-flash',
    prompt: buildBillScannerPrompt({
      todayISO: '2026-12-12',
      domainContext: buildDomainDictionarySlice('bill_scanner', {
        todayISO: '2026-12-12',
        materials,
        aliases: existingAliases,
      }),
    }),
    responseSchema: BILL_SCANNER_SCHEMA,
  });
  const scanned = validateBillScannerJSON(res.json);
  const preview = buildBillReconciliationPreview({
    scanned,
    materials,
    aliases: existingAliases,
    fallbackDateISO: '2026-12-12',
  });

  check('Dòng 1 khớp bí danh đã lưu (xanh)', preview.lines[0].matchConfidence === 'green' && preview.lines[0].matchedMaterialId === ppMat.id);
  check('Dòng 2 khớp chính xác tên vật tư (xanh)', preview.lines[1].matchConfidence === 'green' && preview.lines[1].matchedMaterialId === roMat.id);
  check('Dòng 3 gợi ý gần đúng cần xác nhận (vàng)', preview.lines[2].matchConfidence === 'yellow' && Boolean(preview.lines[2].matchedMaterialId));
  check('Dòng 4 là mặt hàng mới (đỏ)', preview.lines[3].matchConfidence === 'red' && !preview.lines[3].matchedMaterialId);
  check('Đối chiếu tổng bill khớp chính xác (675.000đ)', preview.totalsMatch === true && preview.totalDiff === 0);

  // Ca lệch tổng tiền trên hóa đơn
  const mismatchPreview = buildBillReconciliationPreview({
    scanned: { ...scanned, billTotal: 700_000 },
    materials,
    aliases: existingAliases,
    fallbackDateISO: '2026-12-12',
  });
  check('Phát hiện lệch tổng tiền (-25.000đ)', mismatchPreview.totalsMatch === false && mismatchPreview.totalDiff === -25_000);
  check('Câu lệnh dự phòng không cần khóa (app Gemini) đầy đủ', buildManualGeminiBillPrompt('2026-12-12').includes('billTotal'));
}

// =========================================================================
// 5. TEM MÁY / LÕI LỌC -> KHỚP MODEL PRESET & MÁY BÁN
// =========================================================================
console.log('\n=== 5. Chụp tem máy -> khớp machinePresets & Máy bán ===');
{
  const provider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () =>
      makeGeminiTextResponse(
        JSON.stringify({
          subject: 'machine_label',
          model: 'kaq-u95 pro',
          manufactureDate: '2024-06',
          uncertainFields: ['manufactureDate'],
        })
      ),
  });
  const res = await provider.generateStructuredJSON({
    apiKey: 'FAKE_TEST_KEY_NOT_REAL',
    model: 'gemini-2.5-flash',
    prompt: buildMachineLabelPrompt({ domainContext: '' }),
    responseSchema: MACHINE_LABEL_SCHEMA,
  });
  const enriched = validateAndEnrichMachineLabelJSON(res.json, {
    machineProducts: [
      {
        id: 'prod-u95',
        brand: 'Karofi',
        model: 'KAQ-U95 PRO',
        machineType: 'ro_de_gam',
        coreCount: 10,
        dealerPrice: 4_500_000,
        sellingPrice: 6_200_000,
        status: 'dang_ban',
      },
    ],
    materials: DEFAULT_MATERIALS,
    aliases: [],
  });
  check('Chuẩn hóa model -> KAQ-U95 PRO', enriched.model === 'KAQ-U95 PRO');
  check('Tự điền Hãng Karofi & Loại RO để gầm từ preset', enriched.brand === 'Karofi' && enriched.machineType === 'ro_de_gam');
  check('Khớp luôn sản phẩm trong Máy bán', enriched.matchedProductId === 'prod-u95');
  check('Giữ cờ uncertainFields cho ô cần tô vàng', enriched.uncertainFields.includes('manufactureDate'));
}

// =========================================================================
// 6. AI VIẾT LẠI TIN NHẮN QUA textClean & GIỮ NGUYÊN LINK
// =========================================================================
console.log('\n=== 6. AI viết lại tin nhắn qua textClean & giữ nguyên link ===');
{
  const rawRewritten =
    'Chào chị Lan , bên em mời chị xem mẫu máy tại https://phuonganhwater.com/karofi-u95 nhé !';
  const validated = validateMessageRewriteJSON({ rewrittenMessage: rawRewritten });
  const cleaned = cleanMessageText(validated.rewrittenMessage);
  check(
    'Tin nhắn được làm sạch dấu câu & giữ nguyên URL https://...',
    cleaned.includes('https://phuonganhwater.com/karofi-u95') && !cleaned.includes(' ,')
  );
  const rwDict = buildDomainDictionarySlice('message_rewrite', {
    todayISO: '2026-12-12',
    businessProfile: { displayName: 'Hoàng Lọc Nước', phone: '0909123456', defaultTone: 'lich_su' },
  });
  const rwPrompt = buildMessageRewritePrompt({
    originalMessage: 'Chào chị',
    style: 'lich_su_hon',
    domainContext: rwDict,
  });
  check('Prompt viết lại tin chứa Hồ sơ của tôi', rwPrompt.includes('Hoàng Lọc Nước'));
}

// =========================================================================
// 7. ĐỌC TIN KHÁCH -> KHỚP KHÁCH CÓ SẴN & KIỂM TRA GIÁ THẬT (CHỐNG BỊA GIÁ)
// =========================================================================
console.log('\n=== 7. Đọc tin khách -> khớp khách có sẵn & kiểm tra giá thật ===');
{
  const contacts = [
    { id: 'ct-1', name: 'Chị Hương', phone: '0912345678', zaloName: 'Hương B1.12.05', role: 'chu_nha' },
  ];
  const apartments = [
    {
      id: 'apt-1',
      project: 'Sora Gardens',
      unitCode: 'B1.12.05',
      normalizedUnitCode: 'B1.12.05',
      occupancyStatus: 'chu_nha',
      ownerContactId: 'ct-1',
    },
  ];
  const machineProducts = [
    {
      id: 'mp-1',
      brand: 'Karofi',
      model: 'KAQ-U95 PRO',
      machineType: 'ro_de_gam',
      coreCount: 10,
      dealerPrice: 4_500_000,
      sellingPrice: 6_200_000,
      status: 'dang_ban',
    },
  ];

  const validPkgPrice = DEFAULT_PACKAGES[0].price; // VD 300.000đ
  const mockChat = {
    summary: 'Chị Hương căn B1.12.05 hỏi giá thay 3 lõi thô và máy KAQ-U95 PRO',
    intent: 'hoi_gia',
    customerName: 'Hương',
    phone: '+84 912.345.678',
    unitCode: 'B1 12 05',
    replies: [
      {
        label: 'Báo giá đúng bảng giá',
        text: `Dạ gói thay 3 lõi thô bên em giá ${validPkgPrice.toLocaleString('vi-VN')}đ, còn máy KAQ-U95 PRO giá 6.200.000đ ạ.`,
      },
      {
        label: 'Câu có giá AI tự bịa',
        text: 'Dạ gói thay 3 lõi thô bên em chỉ 199.000đ, máy KAQ-U95 PRO giá 4.999.000đ ạ.',
      },
    ],
    uncertainFields: [],
  };

  const provider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () => makeGeminiTextResponse(JSON.stringify(mockChat)),
  });
  const res = await provider.generateStructuredJSON({
    apiKey: 'FAKE_TEST_KEY_NOT_REAL',
    model: 'gemini-2.5-flash',
    prompt: buildCustomerChatPrompt({
      chatText: 'Chị ở B1.12.05 hỏi giá thay 3 lõi thô',
      todayISO: '2026-12-12',
      hasScreenshots: false,
      domainContext: buildDomainDictionarySlice('customer_chat_reader', {
        todayISO: '2026-12-12',
        materials: DEFAULT_MATERIALS,
        packages: DEFAULT_PACKAGES,
        machineProducts,
        apartments,
        contacts,
      }),
    }),
    responseSchema: CUSTOMER_CHAT_SCHEMA,
  });

  const enriched = validateAndEnrichCustomerChatJSON(res.json, {
    contacts,
    apartments,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    machineProducts,
  });

  check('Khớp đúng khách có sẵn theo SĐT chuẩn hóa', enriched.matchedContactId === 'ct-1');
  check('Khớp đúng căn hộ có sẵn theo mã căn chuẩn hóa', enriched.matchedApartmentId === 'apt-1');
  check('Câu trả lời dùng đúng giá trong app -> 0 giá chưa xác minh', enriched.replies[0].unverifiedPrices.length === 0);
  check(
    'Câu trả lời có giá AI tự bịa -> bắt được cả 199.000đ và 4.999.000đ',
    enriched.replies[1].unverifiedPrices.includes(199_000) &&
      enriched.replies[1].unverifiedPrices.includes(4_999_000)
  );
  check(
    'Hàm findUnverifiedPricesInReply kiểm độc lập chính xác',
    findUnverifiedPricesInReply('Giá 6.200.000đ đã bao gồm lắp đặt', {
      materials: DEFAULT_MATERIALS,
      packages: DEFAULT_PACKAGES,
      machineProducts,
    }).length === 0
  );
}

// =========================================================================
// 8. HỌC TỪ CHỖ SỬA (GIỮ TỐI ĐA 20 VÍ DỤ GẦN NHẤT) + ĐỒNG BỘ 2 MÁY + CHỐNG TRÙNG ĐỊNH KỲ
// =========================================================================
console.log('\n=== 8. Học từ chỗ sửa (20 ví dụ), đồng bộ & chống trùng định kỳ ===');
{
  let list = [];
  for (let i = 1; i <= 25; i++) {
    const ts = `2026-12-${String(Math.min(28, i)).padStart(2, '0')}T10:00:00.000Z`;
    const { newExample, toSoftDelete } = buildPrunedLearningExamples({
      existing: list,
      feature: 'voice_quick_entry',
      inputSummary: `Câu mẫu ${i}`,
      correctedOutput: `Kết quả chuẩn ${i}`,
      deviceId: 'dev-A',
      nowISO: ts,
    });
    const delIds = new Set(toSoftDelete.map((d) => d.id));
    list = [newExample, ...list.map((x) => (delIds.has(x.id) ? toSoftDelete.find((d) => d.id === x.id) : x))];
  }
  const active = list.filter((x) => !x.deleted);
  const deleted = list.filter((x) => x.deleted);
  check(`Giữ đúng ${MAX_LEARNING_EXAMPLES_PER_FEATURE} ví dụ gần nhất`, active.length === 20, `có ${active.length}`);
  check('5 ví dụ cũ nhất được gắn tombstone deleted=true để đồng bộ', deleted.length === 5);
  const formatted = formatLearningExamplesForPrompt('voice_quick_entry', list);
  check('Đưa ví dụ đã sửa mới nhất vào lời nhắc AI', formatted.includes('Câu mẫu 25') && !formatted.includes('Câu mẫu 1\n'));

  // Chống chạy trùng tác vụ AI định kỳ giữa 2 máy
  const beforeSync = shouldRunPeriodicAiTask({
    feature: 'morning_briefing',
    periodKey: '2026-12-12',
    syncEnabled: true,
    syncCompletedAfterOpen: false,
    existingRuns: [],
  });
  check('Chặn chạy tác vụ AI định kỳ khi đồng bộ chưa hoàn tất', beforeSync.allowed === false);

  const alreadyRanOnPhoneB = shouldRunPeriodicAiTask({
    feature: 'morning_briefing',
    periodKey: '2026-12-12',
    syncEnabled: true,
    syncCompletedAfterOpen: true,
    existingRuns: [
      {
        id: 'morning_briefing__2026-12-12',
        feature: 'morning_briefing',
        periodKey: '2026-12-12',
        createdAt: '2026-12-12T01:00:00.000Z',
        updatedAt: '2026-12-12T01:00:00.000Z',
        deviceId: 'dev-B',
      },
    ],
  });
  check('Bỏ qua nếu máy kia đã tạo bản ghi cùng kỳ', alreadyRanOnPhoneB.allowed === false);

  const allowedRun = shouldRunPeriodicAiTask({
    feature: 'morning_briefing',
    periodKey: '2026-12-13',
    syncEnabled: true,
    syncCompletedAfterOpen: true,
    existingRuns: [],
  });
  check('Cho phép chạy khi đã đồng bộ xong và chưa có bản ghi kỳ mới', allowedRun.allowed === true);

  // Kiểm tra đồng bộ aiLearningExamples + aiPeriodicRuns qua mergeAllRemoteSnapshots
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
    reminderCycles: [],
    mergeCandidates: [],
    aiLearningExamples: [],
    aiPeriodicRuns: [],
  };
  const merged = mergeAllRemoteSnapshots({
    localDataset: {
      ...emptyTables,
      aiLearningExamples: [active[0]],
      aiPeriodicRuns: [
        {
          id: 'morning_briefing__2026-12-12',
          feature: 'morning_briefing',
          periodKey: '2026-12-12',
          createdAt: '2026-12-12T01:00:00.000Z',
          updatedAt: '2026-12-12T01:00:00.000Z',
          deviceId: 'dev-A',
        },
      ],
    },
    localSettings: { ...DEFAULT_SETTINGS, id: 'main', deviceId: 'dev-A', deviceName: 'Máy A' },
    localDeviceName: 'Máy A',
    remoteSnapshots: [
      {
        schemaVersion: 1,
        deviceId: 'dev-B',
        deviceName: 'Máy B',
        exportedAt: '2026-12-12T02:05:00.000Z',
        tables: {
          ...emptyTables,
          aiLearningExamples: [active[1]],
        },
      },
    ],
  });
  check(
    'Đồng bộ 2 máy gộp đầy đủ aiLearningExamples & aiPeriodicRuns',
    merged.mergedDataset.aiLearningExamples.length === 2 &&
      merged.mergedDataset.aiPeriodicRuns.length === 1
  );
}

// =========================================================================
// 9. LỖI JSON HỎNG, SAI KHÓA, 429 THỬ LẠI 1 LẦN, QUÁ THỜI GIAN & HÀNG ĐỢI 1 LÚC 1 YÊU CẦU
// =========================================================================
console.log('\n=== 9. Xử lý lỗi (JSON hỏng, sai khóa, 429 retry, timeout, hàng đợi) ===');
{
  // 9a. JSON hỏng
  let jsonErrCode = '';
  try {
    parseSafeJSONFromAiText('Đây không phải JSON hợp lệ {{{');
  } catch (e) {
    jsonErrCode = e instanceof AiFriendlyError ? e.code : '';
  }
  check('JSON hỏng -> báo lỗi thân thiện invalid_json', jsonErrCode === 'invalid_json');

  // 9b. Sai khóa (401/403) -> không thử lại vô ích
  let invalidKeyCalls = 0;
  const badKeyProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () => {
      invalidKeyCalls++;
      return makeJsonResponse(403, { error: { message: 'API_KEY_INVALID' } });
    },
  });
  let badKeyCode = '';
  try {
    await badKeyProvider.generateStructuredJSON({
      apiKey: 'WRONG_KEY',
      model: 'gemini-2.5-flash',
      prompt: 'test',
    });
  } catch (e) {
    badKeyCode = e instanceof AiFriendlyError ? e.code : '';
  }
  check('Sai khóa API -> invalid_api_key (gọi 1 lần, không retry)', badKeyCode === 'invalid_api_key' && invalidKeyCalls === 1);

  // 9c. 429 -> tự thử lại 1 lần rồi thành công
  let rateLimitCalls = 0;
  const retryOkProvider = new GeminiProvider({
    retryDelayMs: 10,
    fetchImpl: async () => {
      rateLimitCalls++;
      if (rateLimitCalls === 1) {
        return makeJsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } });
      }
      return makeGeminiTextResponse('{"ok":true}');
    },
  });
  const retryRes = await retryOkProvider.generateStructuredJSON({
    apiKey: 'FAKE_TEST_KEY_NOT_REAL',
    model: 'gemini-2.5-flash',
    prompt: 'test 429',
  });
  check('Lỗi 429 tự thử lại 1 lần và thành công ở lần 2', rateLimitCalls === 2 && retryRes.json?.ok === true);

  // 9d. 429 liên tục 2 lần -> báo hết hạn mức
  let double429Calls = 0;
  const quotaFailProvider = new GeminiProvider({
    retryDelayMs: 10,
    fetchImpl: async () => {
      double429Calls++;
      return makeJsonResponse(429, { error: { message: 'Quota exceeded' } });
    },
  });
  let quotaCode = '';
  try {
    await quotaFailProvider.generateStructuredJSON({
      apiKey: 'FAKE_TEST_KEY_NOT_REAL',
      model: 'gemini-2.5-flash',
      prompt: 'test 429 fail',
    });
  } catch (e) {
    quotaCode = e instanceof AiFriendlyError ? e.code : '';
  }
  check('429 cả 2 lần -> quota_exceeded (gọi đúng 2 lần)', quotaCode === 'quota_exceeded' && double429Calls === 2);

  // 9e. Quá thời gian (timeout)
  const slowProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      }),
  });
  let timeoutCode = '';
  try {
    await slowProvider.generateStructuredJSON({
      apiKey: 'FAKE_TEST_KEY_NOT_REAL',
      model: 'gemini-2.5-flash',
      prompt: 'test timeout',
      timeoutMs: 30,
    });
  } catch (e) {
    timeoutCode = e instanceof AiFriendlyError ? e.code : '';
  }
  check('Quá thời gian -> hủy bằng AbortController & trả timeout', timeoutCode === 'timeout');

  // 9f. Hàng đợi: mỗi lúc chỉ chạy 1 yêu cầu
  let inFlight = 0;
  let maxConcurrent = 0;
  const queuedProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async () => {
      inFlight++;
      if (inFlight > maxConcurrent) maxConcurrent = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return makeGeminiTextResponse('{"seq":1}');
    },
  });
  await Promise.all([
    queuedProvider.generateStructuredJSON({ apiKey: 'FAKE_KEY', model: 'gemini-2.5-flash', prompt: '1' }),
    queuedProvider.generateStructuredJSON({ apiKey: 'FAKE_KEY', model: 'gemini-2.5-flash', prompt: '2' }),
    queuedProvider.generateStructuredJSON({ apiKey: 'FAKE_KEY', model: 'gemini-2.5-flash', prompt: '3' }),
  ]);
  check('Hàng đợi AI đảm bảo tối đa 1 yêu cầu chạy song song', maxConcurrent === 1, `maxConcurrent=${maxConcurrent}`);
}

// =========================================================================
// 10. QUÉT TOÀN BỘ MÃ NGUỒN SẼ COMMIT: TUYỆT ĐỐI KHÔNG CHỨA KHÓA API THẬT
// =========================================================================
console.log('\n=== 10. Quét mã nguồn đảm bảo KHÔNG chứa khóa API Gemini ===');
{
  const rootDir = process.cwd();
  const scanDirs = ['src', 'scripts'];
  const scanFiles = ['index.html', 'vite.config.ts', 'package.json', 'PROJECT_CONTEXT.md', 'README.md'];
  const apiKeyPattern = /AIza[0-9A-Za-z_-]{30,}/g;
  const leaks = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
        walk(full);
      } else if (/\.(ts|tsx|js|mjs|cjs|json|html|md|css)$/i.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (apiKeyPattern.test(content)) {
          leaks.push(path.relative(rootDir, full));
        }
        apiKeyPattern.lastIndex = 0;
      }
    }
  }

  for (const d of scanDirs) walk(path.join(rootDir, d));
  for (const f of scanFiles) {
    const full = path.join(rootDir, f);
    if (fs.existsSync(full)) {
      const content = fs.readFileSync(full, 'utf8');
      if (apiKeyPattern.test(content)) leaks.push(f);
      apiKeyPattern.lastIndex = 0;
    }
  }
  check('Quét toàn bộ mã nguồn/script/tài liệu: 0 khóa API (AIza...) bị lộ', leaks.length === 0, leaks.join(', '));
}

// =========================================================================
// 11. BẢO TOÀN SỐ LIỆU CŨ TỪ EXCEL (LỆCH 0Đ)
// =========================================================================
console.log('\n=== 11. Kiểm tra bảo toàn số liệu Excel cũ (lệch 0đ) ===');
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
    check('Giữ nguyên 92 việc Đã xong', doneJobs.length === 92, `got ${doneJobs.length}`);
    check('Giữ nguyên Doanh thu 56.810.000đ', revenue === 56_810_000, `got ${revenue}`);
    check('Giữ nguyên Vốn 29.289.000đ', cost === 29_289_000, `got ${cost}`);
    check('Giữ nguyên Hoa hồng 180.000đ', commission === 180_000, `got ${commission}`);
    check('Giữ nguyên Lợi nhuận 27.341.000đ (lệch 0đ)', profit === 27_341_000, `got ${profit}`);
  } else {
    console.log('  [INFO] Không có file Excel mẫu tại thư mục chạy, bỏ qua bước đối chiếu file thật.');
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6A: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
