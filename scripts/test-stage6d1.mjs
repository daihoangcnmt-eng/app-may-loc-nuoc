/**
 * Bộ kiểm thử tái hiện & xác minh Chặng 6D.1 (sửa 7 lỗi sau test thực tế trên điện thoại)
 * Chạy bằng: node scripts/test-stage6d1.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_SOCIAL_HOLIDAYS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  GeminiProvider,
  mapHttpErrorToFriendly,
} from '../src/ai/provider.ts';
import {
  buildServiceReceiptModel,
  buildServiceReceiptSummaryText,
} from '../src/utils/serviceReceiptRenderer.ts';
import {
  buildCustomerViewModel,
  buildCustomerViewPlainText,
} from '../src/utils/visualHistoryEngine.ts';
import { buildOfflineSocialProposal } from '../src/utils/socialPostEngine.ts';
import {
  buildSocialProposalAiPrompt,
  validateAndBuildProposalFromAiJson,
} from '../src/ai/socialPostAiPure.ts';
import {
  buildCareMessagePrompt,
  buildCustomerChatPrompt,
  buildMessageRewritePrompt,
  buildReceiptCommentPrompt,
} from '../src/ai/prompts.ts';
import { buildDomainDictionarySlice } from '../src/ai/domainDictionary.ts';
import { findUnverifiedPricesInReply } from '../src/ai/schemas.ts';
import { composeMessageForDueItem } from '../src/utils/messaging.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
import { buildReferrerCommissionStatement } from '../src/utils/commissionStatement.ts';
import { buildDefaultTransferNote, buildVietQRPayload } from '../src/utils/vietqr.ts';
import { computeTodayDashboard } from '../src/utils/dueEngine.ts';
import {
  evaluateMachineTdsHealth,
  evaluateSingleTdsPreview,
  getMachinesNeedingRoCheck,
} from '../src/utils/tdsEngine.ts';
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { evaluateApartmentTags } from '../src/utils/customerTagEngine.ts';
import {
  buildDefaultJobItemForCoreGroup,
  findUniqueMaterialByFuzzyQuery,
  resolveDefaultMaterialForCoreGroup,
} from '../src/utils/defaultCoreMaterials.ts';
import * as apartmentLogic from '../src/utils/apartmentLogic.ts';
import * as inventoryEngine from '../src/utils/inventoryEngine.ts';
import { computeDailyPackingList } from '../src/utils/packingEngine.ts';
import { buildJobItemsForPackage } from '../src/utils/defaultCoreMaterials.ts';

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

// Nạp dữ liệu THẬT từ file Excel thật (danh mục vật tư thật + tồn đầu kỳ thật)
const excelPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
if (!fs.existsSync(excelPath)) {
  console.error('Thiếu file Excel thật:', excelPath);
  process.exit(1);
}
const excelBuf = fs.readFileSync(excelPath);
const wb = XLSX.read(excelBuf, { type: 'buffer', cellFormula: true, cellDates: false });
const realExcel = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
const realMaterials = [...DEFAULT_MATERIALS, ...realExcel.newMaterials];

console.log(`Đã nạp dữ liệu Excel thật: ${realExcel.jobs.length} việc, ${realMaterials.length} vật tư (${realExcel.newMaterials.length} vật tư từ Sheet 3).`);

// =========================================================================
// LỖI 1 (NGHIÊM TRỌNG) – PHIẾU DỊCH VỤ LỘ GIÁ NHẬP & SAI VẬT TƯ + RÀ TOÀN BỘ ĐẦU RA GỬI KHÁCH
// =========================================================================
console.log('\n=== LỖI 1: Phiếu dịch vụ không lộ giá nhập/sai vật tư & rà toàn bộ đầu ra gửi khách ===');
{
  const SENTINEL_IMPORT = 123457;
  const SENTINEL_REF = 145678;
  const SENTINEL_PROFIT = 226543;
  const SENTINEL_DEALER = 4123457;
  const COLLECTED = 350000;

  const hasSentinel = (text) =>
    text.includes('123457') ||
    text.includes('123.457') ||
    text.includes('123,457') ||
    text.includes('123,5k') ||
    text.includes('4123457') ||
    text.includes('4.123.457');

  const matWithSentinel = {
    ...(realMaterials.find((m) => m.id === 'mat_tho_karofi_duo') || realMaterials[0]),
    importPrice: SENTINEL_IMPORT,
    refPrice: SENTINEL_REF,
  };
  const testMaterials = realMaterials.map((m) =>
    m.id === matWithSentinel.id ? matWithSentinel : m
  );

  const apt = {
    id: 'apt-leak-1',
    project: 'Rivana',
    unitCode: 'A2.10.05',
    normalizedUnitCode: 'A2.10.05',
    detailAddress: 'A2.10.05 Rivana',
    ownerContactId: 'ct-leak-1',
    occupancyHistory: [{ contactId: 'ct-leak-1', role: 'chu_nha', isCurrent: true }],
    notes: `Ghi chú nội bộ: giá vốn ${SENTINEL_IMPORT}đ, khách hay so giá`,
    manualTags: ['khach_so_gia'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const ct = {
    id: 'ct-leak-1',
    name: 'Nguyễn Minh Quân',
    phone: '0909111222',
    source: 'nguoi_gioi_thieu',
    role: 'chu_nha',
    referrerId: 'ref-leak-1',
    notes: `Ghi chú nội bộ: vốn 123.457đ`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const ref = {
    id: 'ref-leak-1',
    name: 'Chị Uyên',
    customCommissionType: 'fixed',
    customCommissionValue: 45000,
    createdAt: '2026-01-01T00:00:00Z',
  };
  const mac = {
    id: 'mac-leak-1',
    apartmentId: apt.id,
    brand: 'Karofi',
    model: 'KAQ-U95',
    machineType: 'ro_de_gam',
    coreCount: 10,
    purchaseDate: { isoDate: '2024-01-01', precision: 'exact' },
    notes: `Nội bộ vốn ${SENTINEL_IMPORT}đ`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const job = {
    id: 'job-leak-1',
    apartmentId: apt.id,
    machineId: mac.id,
    contactId: ct.id,
    contactDate: '2026-12-10',
    executionDate: '2026-12-10',
    serviceTypes: ['thay_loi'],
    items: [
      {
        materialId: matWithSentinel.id,
        name: matWithSentinel.name,
        group: 'loi_tho',
        quantity: 1,
        importPrice: SENTINEL_IMPORT,
        refPrice: SENTINEL_REF,
      },
    ],
    totalCost: SENTINEL_IMPORT,
    totalRefPrice: SENTINEL_REF,
    collectedAmount: COLLECTED,
    referrerId: ref.id,
    commissionAmount: 45000,
    commissionStatus: 'chua_tra',
    profit: SENTINEL_PROFIT,
    status: 'da_xong',
    paymentStatus: 'chua_thu',
    coreGroupsReplaced: ['loi_tho'],
    tdsFeed: 140,
    tdsAfterRo: 12,
    tdsAfterFunctional: 38,
    notes: `Ghi chú nội bộ: nhập ${SENTINEL_IMPORT}đ (123.457đ), lãi ${SENTINEL_PROFIT}đ`,
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
  };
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

  // 1.1 Phiếu dịch vụ: chỉ lấy vật tư từ việc, KHÔNG hiện giá gốc/refPrice từng dòng, KHÔNG lộ notes nội bộ
  const dirtyAiComment =
    'Đã thay màng RO Mỹ Purifim với giá 370.000đ. Giá nhập là 123.457đ. Nước sau lọc đạt 12 ppm, máy hoạt động êm ổn định.';
  const receiptModel = buildServiceReceiptModel({
    job,
    apartment: apt,
    machine: mac,
    ownerContact: ct,
    allJobs: [job],
    settings,
    recipientMode: 'chu_nha',
    hidePrice: false,
    aiComment: dirtyAiComment,
    catalogMaterialNames: testMaterials.map((m) => m.name),
    todayISO: '2026-12-10',
  });
  const receiptText = buildServiceReceiptSummaryText(receiptModel);
  const receiptSerialized = JSON.stringify(receiptModel) + '\n' + receiptText;

  check(
    'Phiếu dịch vụ: vật tư chỉ lấy từ việc và KHÔNG có đơn giá nhập/refPrice trên từng dòng vật tư',
    receiptModel.replacedItems.length === 1 &&
      receiptModel.replacedItems[0].name === matWithSentinel.name &&
      receiptModel.replacedItems[0].priceText === undefined &&
      !receiptSerialized.includes('145.678') &&
      !receiptSerialized.includes('145678'),
    `replacedItems=${JSON.stringify(receiptModel.replacedItems)}`
  );
  check(
    'Phiếu dịch vụ: tổng tiền chỉ là giá thu khách 350.000đ, KHÔNG chứa giá nhập 123.457đ hay lãi/ghi chú nội bộ',
    receiptModel.totalAmount === COLLECTED &&
      receiptText.includes('350.000đ') &&
      !hasSentinel(receiptSerialized) &&
      !receiptSerialized.includes(String(SENTINEL_PROFIT)),
    `receiptModel.notes=${receiptModel.notes}, aiComment=${receiptModel.aiComment}`
  );

  // 1.2 Hậu kiểm AI nhận xét phiếu: bỏ câu có số tiền hoặc tên vật tư không có trong việc
  check(
    'Hậu kiểm AI nhận xét phiếu bỏ câu chứa tiền (370.000đ, 123.457đ) & vật tư sai (RO Mỹ Purifim), giữ câu tình trạng máy',
    typeof receiptModel.aiComment === 'string' &&
      !receiptModel.aiComment.includes('Purifim') &&
      !receiptModel.aiComment.includes('370.000') &&
      !receiptModel.aiComment.includes('123.457') &&
      receiptModel.aiComment.includes('12 ppm') &&
      receiptModel.aiComment.includes('êm'),
    `aiComment="${receiptModel.aiComment}"`
  );

  // 1.3 Prompt AI nhận xét phiếu: không chứa giá vốn/ghi chú nội bộ/tên vật tư & cấm nhắc vật tư/giá
  const receiptPrompt = buildReceiptCommentPrompt({
    machineLabel: receiptModel.machineLabel,
    replacedSummary: 'Karofi thường Duo 1-2-3 x1',
    tdsAssessmentText: receiptModel.tdsAssessmentSummary,
    tdsNeedsRoCheck: receiptModel.tdsNeedsRoCheck,
    tdsFunctionalAbnormal: receiptModel.tdsFunctionalAbnormal,
    notes: job.notes,
    domainContext: '',
  });
  check(
    'Prompt AI nhận xét phiếu không chứa giá vốn/ghi chú nội bộ, không nhắc vật tư & yêu cầu rõ không nhắc tên vật tư/giá',
    !hasSentinel(receiptPrompt) &&
      !receiptPrompt.includes('Karofi thường Duo') &&
      /không\s+nhắc.*vật\s*tư/i.test(receiptPrompt) &&
      /không\s+nhắc.*giá|không.*số\s*tiền/i.test(receiptPrompt),
    `prompt snippet: ${receiptPrompt.slice(0, 350)}`
  );

  // 1.4 Test chung: KHÔNG đầu ra gửi khách/người ngoài nào chứa giá nhập đặc biệt 123.457đ / 4.123.457đ
  const custViewModel = buildCustomerViewModel({
    apartment: apt,
    machines: [mac],
    jobs: [job],
    photos: [],
    settings,
    today: '2026-12-12',
  });
  const custViewText = buildCustomerViewPlainText(custViewModel);

  const testProduct = {
    id: 'prod-leak-1',
    brand: 'Karofi',
    model: 'KAD-D66',
    fullName: 'Karofi KAD-D66 Nóng Lạnh',
    machineType: 'nong_lanh',
    dealerPrice: SENTINEL_DEALER,
    sellingPrice: 6800000,
    status: 'dang_ban',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const testPkg = {
    ...DEFAULT_PACKAGES[0],
    components: [{ materialId: matWithSentinel.id, quantity: 1 }],
  };
  const testGroup = {
    id: 'grp-leak-1',
    name: 'Cư dân Rivana',
    platform: 'zalo',
    url: 'https://zalo.me/g/rivana',
    postMethod: 'share_direct',
    enabled: true,
    minDaysBetweenPosts: 3,
    requirePrice: true,
    noLinks: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const offlineSocial = buildOfflineSocialProposal({
    todayISO: '2026-12-12',
    groups: [testGroup],
    products: [testProduct],
    packages: [testPkg],
    promotions: [],
    holidays: DEFAULT_SOCIAL_HOLIDAYS,
    recentHistory: [],
    settings,
  });
  const socialPrompt = buildSocialProposalAiPrompt({
    todayISO: '2026-12-12',
    groups: [testGroup],
    products: [testProduct],
    packages: [testPkg],
    promotions: [],
    holidays: DEFAULT_SOCIAL_HOLIDAYS,
    recentHistory: [],
    settings,
  });
  const socialValidated = validateAndBuildProposalFromAiJson({
    rawJson: {
      tieu_de_the: 'THAY LÕI CHÍNH HÃNG',
      noi_dung: 'Giá 300.000đ tận nhà',
      goi_ids: [testPkg.id],
      nhom_de_xuat: [{ group_id: testGroup.id, ly_do: 'Phù hợp' }],
      bien_the: [
        {
          group_id: testGroup.id,
          tieu_de_the: 'THAY LÕI TẠI NHÀ',
          noi_dung: 'Thay 3 lõi chỉ 300.000đ tại Rivana, gọi 0988777666',
        },
      ],
    },
    todayISO: '2026-12-12',
    groups: [testGroup],
    products: [testProduct],
    packages: [testPkg],
    promotions: [],
    holidays: DEFAULT_SOCIAL_HOLIDAYS,
    recentHistory: [],
    settings,
  });

  const dueDash = computeTodayDashboard({
    apartments: [apt],
    machines: [mac],
    contacts: [ct],
    jobs: [
      {
        ...job,
        id: 'job-old-due',
        executionDate: '2025-01-01',
        contactDate: '2025-01-01',
      },
    ],
    reminderCycles: [],
    settings,
    today: '2026-12-12',
  });
  const dueMsg = dueDash.overdueItems[0]
    ? composeMessageForDueItem({
        item: dueDash.overdueItems[0],
        templates: DEFAULT_TEMPLATES,
        packages: [testPkg],
        materials: testMaterials,
      }).message
    : '';
  const careItems = buildCareList({
    todayISO: '2026-12-11',
    apartments: [apt],
    machines: [mac],
    contacts: [ct],
    jobs: [job],
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: [testPkg],
    materials: testMaterials,
    settings,
  });
  const chatDomain = buildDomainDictionarySlice('customer_chat_reader', {
    materials: testMaterials,
    packages: [testPkg],
    machineProducts: [testProduct],
    apartments: [apt],
    contacts: [ct],
    businessProfile: settings.businessProfile,
    todayISO: '2026-12-12',
  });
  const chatPrompt = buildCustomerChatPrompt({
    todayISO: '2026-12-12',
    chatText: 'Thay 3 lõi thô bao nhiêu em?',
    hasScreenshots: false,
    domainContext: chatDomain,
  });
  const rewritePrompt = buildMessageRewritePrompt({
    originalMessage: dueMsg || 'Chào anh/chị, đến hạn thay lõi 300.000đ ạ.',
    style: 'lich_su',
    domainContext: buildDomainDictionarySlice('message_rewrite', {
      businessProfile: settings.businessProfile,
      todayISO: '2026-12-12',
    }),
  });
  const carePrompt = buildCareMessagePrompt({
    careContext: careItems[0]?.aiContextSummary || 'Khách thay lõi',
    defaultDraft: careItems[0]?.defaultMessage || 'Chào anh/chị',
    roleLabel: 'Chủ nhà',
    domainContext: buildDomainDictionarySlice('care_message_composer', {
      businessProfile: settings.businessProfile,
      todayISO: '2026-12-12',
    }),
  });
  const commStatementOff = buildReferrerCommissionStatement({
    referrer: ref,
    jobs: [job],
    apartments: [apt],
    contacts: [ct],
    monthKey: '2026-12',
    includeCollectedAmount: false,
    businessProfile: settings.businessProfile,
  });
  const commStatementOn = buildReferrerCommissionStatement({
    referrer: ref,
    jobs: [job],
    apartments: [apt],
    contacts: [ct],
    monthKey: '2026-12',
    includeCollectedAmount: true,
    businessProfile: settings.businessProfile,
  });
  const qrNote = buildDefaultTransferNote({
    unitCode: apt.normalizedUnitCode,
    project: apt.project,
    dateISO: job.executionDate,
  });
  const qrPayload = buildVietQRPayload({
    bankBin: settings.bankAccount.bankBin,
    accountNumber: settings.bankAccount.accountNumber,
    amount: COLLECTED,
    description: qrNote,
  });

  const externalOutputs = {
    receiptModel: JSON.stringify(receiptModel),
    receiptText,
    receiptPrompt,
    custViewModel: JSON.stringify(custViewModel),
    custViewText,
    offlineSocial: JSON.stringify(offlineSocial),
    socialPrompt,
    socialValidated: JSON.stringify(socialValidated),
    dueMsg,
    careItems: JSON.stringify(careItems.map((c) => ({ m: c.defaultMessage, a: c.aiContextSummary }))),
    chatPrompt,
    rewritePrompt,
    carePrompt,
    commStatementOff: commStatementOff.messageText,
    commStatementOn: commStatementOn.messageText,
    qrNote,
    qrPayload,
  };
  const leakedKeys = Object.entries(externalOutputs)
    .filter(([, val]) => hasSentinel(val))
    .map(([k]) => k);
  const unverifiedImport = findUnverifiedPricesInReply('Giá thay lõi là 123.457đ ạ.', {
    materials: testMaterials,
    packages: [testPkg],
    machineProducts: [testProduct],
  });

  check(
    'Test chung toàn bộ đầu ra gửi khách/người ngoài: KHÔNG đầu ra nào chứa giá nhập 123.457đ / 4.123.457đ',
    leakedKeys.length === 0,
    leakedKeys.length ? `Bị lộ ở: ${leakedKeys.join(', ')}` : ''
  );
  check(
    'Bộ kiểm tra giá trả lời khách (findUnverifiedPricesInReply) PHẢI chặn giá nhập 123.457đ (không coi giá nhập là giá hợp lệ)',
    unverifiedImport.includes(SENTINEL_IMPORT),
    `unverified=${JSON.stringify(unverifiedImport)}`
  );
}

// =========================================================================
// LỖI 2 (KHẨN) – TOÀN BỘ AI LỖI 404: GOM 1 CẤU HÌNH MODEL, TỰ PHỤC HỒI 404 QUA models.list
// =========================================================================
console.log('\n=== LỖI 2: AI tự phục hồi 404 qua models.list, gom 1 cấu hình model, báo lỗi TV dễ hiểu ===');
{
  const makeJsonRes = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });

  // 2.1: Khi gặp 404 -> tự gọi models.list -> chọn model khả dụng -> báo callback lưu -> gọi lại 1 lần và thành công
  const calls = [];
  let recoveredInfo = null;
  const recoveringProvider = new GeminiProvider({
    retryDelayMs: 5,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes('/models?key=')) {
        return makeJsonRes(200, {
          models: [
            {
              name: 'models/gemini-flash-latest',
              displayName: 'Gemini Flash Latest',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-pro-latest',
              displayName: 'Gemini Pro Latest',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        });
      }
      if (String(url).includes('/models/gemini-old-retired:generateContent')) {
        return makeJsonRes(404, {
          error: { code: 404, message: 'models/gemini-old-retired is not found for API version v1beta' },
        });
      }
      if (String(url).includes('/models/gemini-flash-latest:generateContent')) {
        return makeJsonRes(200, {
          candidates: [{ content: { parts: [{ text: '{"ok": true}' }] } }],
        });
      }
      return makeJsonRes(500, { error: { message: 'unexpected url' } });
    },
  });

  let recoveryOk = false;
  let recoveryDetail = '';
  try {
    const res = await recoveringProvider.generateStructuredJSON({
      apiKey: 'FAKE_KEY_FOR_UNIT_TEST',
      model: 'gemini-old-retired',
      prompt: 'Ping',
      onModelRecovered: (info) => {
        recoveredInfo = info;
      },
    });
    recoveryOk =
      res.modelUsed === 'gemini-flash-latest' &&
      res.json?.ok === true &&
      recoveredInfo?.newModel === 'gemini-flash-latest' &&
      calls.some((u) => u.includes('/models?key=')) &&
      calls.length === 3;
    recoveryDetail = `modelUsed=${res.modelUsed}, calls=${calls.length}, recovered=${recoveredInfo?.newModel}`;
  } catch (err) {
    recoveryDetail = err instanceof Error ? err.message : String(err);
  }
  check(
    'Gặp 404 model cũ -> tự gọi models.list, chọn model mới, callback lưu lại, gọi lại đúng 1 lần và thành công',
    recoveryOk,
    recoveryDetail
  );

  // 2.2: Báo lỗi 404 bằng tiếng Việt dễ hiểu (KHÔNG chứa chữ "404" thô) & mã lỗi model_not_found
  const err404 = mapHttpErrorToFriendly(404, '{"error":{"message":"model not found"}}');
  check(
    'Lỗi 404 trả mã model_not_found và câu tiếng Việt dễ hiểu (không hiện "404")',
    err404.code === 'model_not_found' && !err404.message.includes('404'),
    `code=${err404.code}, message="${err404.message}"`
  );

  // 2.3: Gom tên model mặc định về 1 chỗ duy nhất (provider.ts) — các file caller không hardcode gemini-*
  const callerFiles = ['src/ai/aiActions.ts', 'src/ai/backfillAi.ts', 'src/ai/socialPostAi.ts'];
  const hardcodedCallers = callerFiles.filter((rel) => {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    return /['"]gemini-[0-9a-z.-]+['"]/i.test(src);
  });
  check(
    'Toàn bộ caller AI (aiActions, backfillAi, socialPostAi) dùng chung 1 cấu hình model, không hardcode tên model rải rác',
    hardcodedCallers.length === 0,
    hardcodedCallers.length ? `Còn hardcode ở: ${hardcodedCallers.join(', ')}` : ''
  );
}

// =========================================================================
// LỖI 3 – QUY TẮC TDS (tdsEngine LÀ NGUỒN DUY NHẤT)
// =========================================================================
console.log('\n=== LỖI 3: Quy tắc TDS mới (Sau RO <= 20 luôn đạt; Sau chức năng < 10 cảnh báo lõi khoáng) ===');
{
  const apt = {
    id: 'apt-tds-6d1',
    project: 'Rivana',
    unitCode: 'B1.08.02',
    normalizedUnitCode: 'B1.08.02',
    detailAddress: 'B1.08.02 Rivana',
    ownerContactId: 'ct-tds-6d1',
    occupancyHistory: [{ contactId: 'ct-tds-6d1', role: 'chu_nha', isCurrent: true }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const ct = {
    id: 'ct-tds-6d1',
    name: 'Chị Lan',
    phone: '0909333444',
    source: 'zalo_tu_nhan',
    role: 'chu_nha',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const macLowRo = {
    id: 'mac-tds-ro5',
    apartmentId: apt.id,
    brand: 'Karofi',
    model: 'KAQ-U95',
    purchaseDate: { isoDate: '2026-01-01', precision: 'exact' },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  // Ca tái hiện 3.1: Nước cấp thấp 30 ppm, Sau RO = 5 ppm (tỷ lệ loại bỏ 83.3% < 90%, nhưng Sau RO <= 20) -> KHÔNG báo màng RO!
  const jobRo5 = {
    id: 'job-ro5',
    apartmentId: apt.id,
    machineId: macLowRo.id,
    contactId: ct.id,
    executionDate: '2026-12-10',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    tdsFeed: 30,
    tdsAfterRo: 5,
    tdsAfterFunctional: 35,
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
  };

  const healthRo5 = evaluateMachineTdsHealth({
    machineId: macLowRo.id,
    jobs: [jobRo5],
    settings: DEFAULT_SETTINGS,
  });
  const previewRo5 = evaluateSingleTdsPreview({
    machineId: macLowRo.id,
    draftTdsFeed: 30,
    draftTdsAfterRo: 5,
    draftTdsAfterFunctional: 35,
    jobs: [],
    settings: DEFAULT_SETTINGS,
  });
  const roAlertsRo5 = getMachinesNeedingRoCheck({
    machines: [macLowRo],
    apartments: [apt],
    contacts: [ct],
    jobs: [jobRo5],
    settings: DEFAULT_SETTINGS,
  });
  const tagsRo5 = evaluateApartmentTags({
    apartment: apt,
    allApartments: [apt],
    machines: [macLowRo],
    contacts: [ct],
    jobs: [jobRo5],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  check(
    'Ca tái hiện: Nước cấp 30, Sau RO = 5 (<= 20 ppm) -> KHÔNG cảnh báo màng RO dù tỷ lệ loại bỏ 83.3% < 90%',
    healthRo5.needsRoCheck === false &&
      healthRo5.lowRejection === false &&
      previewRo5.needsRoCheck === false &&
      roAlertsRo5.length === 0 &&
      !tagsRo5.effectiveTags.includes('may_can_thay_mang'),
    `needsRoCheck=${healthRo5.needsRoCheck}, lowRejection=${healthRo5.lowRejection}, detail=${healthRo5.warningDetail}`
  );

  // Ca tái hiện 3.2: Quy tắc tỷ lệ loại bỏ < 90% vẫn áp dụng khi Sau RO > ngưỡng (mặc định 20, chỉnh được trong Cài đặt)
  const previewRo25 = evaluateSingleTdsPreview({
    draftTdsFeed: 200,
    draftTdsAfterRo: 25,
    jobs: [],
    settings: DEFAULT_SETTINGS,
  });
  const previewCustom10 = evaluateSingleTdsPreview({
    draftTdsFeed: 100,
    draftTdsAfterRo: 15,
    jobs: [],
    settings: { ...DEFAULT_SETTINGS, tdsRoAlwaysPassThreshold: 10 },
  });
  check(
    'Sau RO > 20 (25/200 = 87.5%) vẫn cảnh báo RO & ngưỡng "Sau RO luôn đạt" chỉnh được trong Cài đặt (10 ppm -> 15/100 cảnh báo)',
    previewRo25.needsRoCheck === true &&
      previewRo25.lowRejection === true &&
      previewCustom10.needsRoCheck === true &&
      previewCustom10.lowRejection === true,
    `ro25=${previewRo25.needsRoCheck}, custom10=${previewCustom10.needsRoCheck}`
  );

  // Ca tái hiện 3.3: Sau RO = 3, Sau chức năng = 1 (< 10 ppm) -> KHÔNG báo RO, PHẢI CẢNH BÁO lõi chức năng hết khoáng ở mọi nơi!
  const macFunc1 = {
    id: 'mac-tds-func1',
    apartmentId: apt.id,
    brand: 'Karofi',
    model: 'KAQ-U95',
    purchaseDate: { isoDate: '2026-01-01', precision: 'exact' },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const jobFunc1 = {
    ...jobRo5,
    id: 'job-func1',
    machineId: macFunc1.id,
    tdsFeed: 25,
    tdsAfterRo: 3,
    tdsAfterFunctional: 1,
  };
  const healthFunc1 = evaluateMachineTdsHealth({
    machineId: macFunc1.id,
    jobs: [jobFunc1],
    settings: DEFAULT_SETTINGS,
  });
  const previewFunc1 = evaluateSingleTdsPreview({
    draftTdsFeed: 25,
    draftTdsAfterRo: 3,
    draftTdsAfterFunctional: 1,
    jobs: [],
    settings: DEFAULT_SETTINGS,
  });
  const briefingFunc1 = computeMorningBriefing({
    todayISO: '2026-12-12',
    apartments: [apt],
    machines: [macFunc1],
    contacts: [ct],
    jobs: [jobFunc1],
    materials: realMaterials,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
  });
  const careFunc1 = buildCareList({
    todayISO: '2026-12-12',
    apartments: [apt],
    machines: [macFunc1],
    contacts: [ct],
    jobs: [jobFunc1],
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: realMaterials,
    settings: DEFAULT_SETTINGS,
  });
  const tagsFunc1 = evaluateApartmentTags({
    apartment: apt,
    allApartments: [apt],
    machines: [macFunc1],
    contacts: [ct],
    jobs: [jobFunc1],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  const receiptFunc1 = buildServiceReceiptModel({
    job: jobFunc1,
    apartment: apt,
    machine: macFunc1,
    ownerContact: ct,
    allJobs: [jobFunc1],
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-12',
  });
  const receiptTextFunc1 = buildServiceReceiptSummaryText(receiptFunc1);
  const custViewFunc1 = buildCustomerViewModel({
    apartment: apt,
    machines: [macFunc1],
    jobs: [jobFunc1],
    photos: [],
    settings: DEFAULT_SETTINGS,
    today: '2026-12-12',
  });
  const custTextFunc1 = buildCustomerViewPlainText(custViewFunc1);

  check(
    'Ca tái hiện: Sau RO = 3, Sau chức năng = 1 -> KHÔNG báo RO, PHẢI cảnh báo "Lõi chức năng (khoáng) có thể đã hết – nên kiểm tra/thay" ở Form & Engine',
    healthFunc1.needsRoCheck === false &&
      healthFunc1.functionalTooLow === true &&
      healthFunc1.functionalAbnormal === true &&
      healthFunc1.functionalNote === 'Lõi chức năng (khoáng) có thể đã hết – nên kiểm tra/thay' &&
      previewFunc1.functionalTooLow === true &&
      previewFunc1.functionalAbnormal === true,
    `needsRo=${healthFunc1.needsRoCheck}, funcLow=${healthFunc1.functionalTooLow}, note="${healthFunc1.functionalNote}"`
  );
  check(
    'Cảnh báo lõi khoáng quá thấp đồng bộ đủ: Bản tin sáng, Danh sách chăm sóc, Nhãn khách',
    briefingFunc1.functionalLowCount === 1 &&
      careFunc1.some((c) => c.category === 'kiem_tra_loi_khoang' && c.machine?.id === macFunc1.id) &&
      tagsFunc1.effectiveTags.includes('loi_khoang_het'),
    `briefing=${briefingFunc1.functionalLowCount}, care=${careFunc1.map((c) => c.category).join(',')}, tags=${tagsFunc1.effectiveTags.join(',')}`
  );
  check(
    'Phiếu dịch vụ & Cho khách xem/Hồ sơ máy dùng lời dễ hiểu "Lõi bổ sung khoáng cần thay" (không ghi "Đạt" hay "Ổn định")',
    receiptTextFunc1.includes('Lõi bổ sung khoáng cần thay') &&
      !receiptTextFunc1.includes('Đạt') &&
      !(receiptFunc1.tdsAssessmentSummary || '').includes('Ổn định') &&
      custTextFunc1.includes('Lõi bổ sung khoáng cần thay') &&
      !custTextFunc1.includes('Đạt'),
    `receiptSummary="${receiptFunc1.tdsAssessmentSummary}", custHas=${custTextFunc1.includes('Lõi bổ sung khoáng cần thay')}`
  );
}

// =========================================================================
// LỖI 4 – VẬT TƯ MẶC ĐỊNH KHÔNG TỰ ĐIỀN + THÊM GÓI "THAY LÕI RO"
// =========================================================================
console.log('\n=== LỖI 4: Vật tư mặc định khớp bền trên danh mục thật & gói "Thay lõi RO" ===');
{
  // 4.1: Danh mục giống dữ liệu thật nhập từ Sheet 3 Excel ("lõi 1,2,3 karofi duo", "lõi Ro Mỹ filmtech", thậm chí nhóm phu_kien)
  const realSheet3LikeMaterials = [
    { id: 'excel_kang', name: 'lõi 1,2,3 kagaroo', group: 'loi_tho', unit: 'bộ', importPrice: 85000, refPrice: 150000, active: true },
    { id: 'excel_duo', name: 'lõi 1,2,3 karofi duo', group: 'phu_kien', unit: 'bộ', importPrice: 120000, refPrice: 170000, active: true },
    { id: 'excel_ro', name: 'lõi Ro Mỹ filmtech', group: 'phu_kien', unit: 'cái', importPrice: 270000, refPrice: 370000, active: true },
    { id: 'excel_ro_other', name: 'Màng RO Purifim', group: 'loi_ro', unit: 'cái', importPrice: 450000, refPrice: 650000, active: true },
  ];
  const resThoExcel = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_tho',
    materials: realSheet3LikeMaterials,
    settings: DEFAULT_SETTINGS,
  });
  const resRoExcel = resolveDefaultMaterialForCoreGroup({
    coreGroup: 'loi_ro',
    materials: realSheet3LikeMaterials,
    settings: DEFAULT_SETTINGS,
  });
  check(
    'Khớp bền trên danh mục Excel thật ("lõi 1,2,3 karofi duo" & "lõi Ro Mỹ filmtech" kể cả khác group)',
    resThoExcel?.material.id === 'excel_duo' &&
      resThoExcel.quantity === 1 &&
      resRoExcel?.material.id === 'excel_ro' &&
      resRoExcel.quantity === 1,
    `tho=${resThoExcel?.material.name}, ro=${resRoExcel?.material.name}`
  );

  // 4.2: Khớp 2 chiều tên thật ("lõi 1,2,3 karofi duo" ~ "Karofi thường Duo 1-2-3"; "lõi Ro Mỹ filmtech" ~ "RO Mỹ Filmtec")
  const matchDuoReverse = findUniqueMaterialByFuzzyQuery({
    query: 'lõi 1,2,3 karofi duo',
    materials: realMaterials,
    preferredGroup: 'loi_tho',
  });
  const matchRoReverse = findUniqueMaterialByFuzzyQuery({
    query: 'lõi Ro Mỹ filmtech',
    materials: realMaterials,
    preferredGroup: 'loi_ro',
  });
  check(
    'Khớp tên bền bỏ dấu/ký tự thừa: "lõi 1,2,3 karofi duo" ~ "Karofi thường Duo 1-2-3" & "lõi Ro Mỹ filmtech" ~ "RO Mỹ Filmtec"',
    matchDuoReverse.status === 'matched' &&
      matchDuoReverse.material?.id === 'mat_tho_karofi_duo' &&
      matchRoReverse.status === 'matched' &&
      matchRoReverse.material?.id === 'mat_ro_filmtec',
    `duo=${matchDuoReverse.status}:${matchDuoReverse.material?.id}, ro=${matchRoReverse.status}:${matchRoReverse.material?.id}`
  );

  // 4.3: Gói mẫu "Thay 3 lõi thô" và gói MỚI "Thay lõi RO" đều dùng chung nguồn defaultCoreMaterials
  const pkgTho = DEFAULT_PACKAGES.find((p) => p.id === 'pkg_3_loi_tho_thuong');
  const pkgRo = DEFAULT_PACKAGES.find(
    (p) => p.id === 'pkg_thay_loi_ro' || /thay\s+lõi\s+ro/i.test(p.name)
  );
  check(
    'Danh mục gói mẫu có gói "Thay lõi RO" & gói "Thay 3 lõi thô" mặc định dùng Karofi Duo (cùng nguồn defaultCoreMaterials)',
    Boolean(pkgRo) &&
      pkgRo?.components?.[0]?.materialId === 'mat_ro_filmtec' &&
      pkgTho?.components?.[0]?.materialId === 'mat_tho_karofi_duo',
    `pkgRo=${pkgRo?.id}/${pkgRo?.name}, pkgThoMat=${pkgTho?.components?.[0]?.materialId}`
  );

  // 4.4: Khi dùng helper resolve gói mẫu -> cùng nguồn defaultCoreMaterials (tự đổi theo Cài đặt)
  const dcmMod = await import('../src/utils/defaultCoreMaterials.ts');
  const hasPkgResolver = typeof dcmMod.buildJobItemsForPackage === 'function';
  let pkgResolverOk = false;
  if (hasPkgResolver && pkgTho && pkgRo) {
    const thoItemsDefault = dcmMod.buildJobItemsForPackage({
      pkg: pkgTho,
      materials: realMaterials,
      settings: DEFAULT_SETTINGS,
    });
    const roItemsDefault = dcmMod.buildJobItemsForPackage({
      pkg: pkgRo,
      materials: realMaterials,
      settings: DEFAULT_SETTINGS,
    });
    const customSettings = {
      ...DEFAULT_SETTINGS,
      defaultCoreMaterials: {
        loiThoMaterialId: 'mat_tho_sunhouse_thuong',
        loiRoMaterialId: 'mat_ro_purifim',
      },
    };
    const thoItemsCustom = dcmMod.buildJobItemsForPackage({
      pkg: pkgTho,
      materials: realMaterials,
      settings: customSettings,
    });
    const roItemsCustom = dcmMod.buildJobItemsForPackage({
      pkg: pkgRo,
      materials: realMaterials,
      settings: customSettings,
    });
    pkgResolverOk =
      thoItemsDefault.items.length === 1 &&
      thoItemsDefault.items[0].materialId === 'mat_tho_karofi_duo' &&
      thoItemsDefault.items[0].quantity === 1 &&
      roItemsDefault.items.length === 1 &&
      roItemsDefault.items[0].materialId === 'mat_ro_filmtec' &&
      roItemsDefault.items[0].quantity === 1 &&
      thoItemsCustom.items[0]?.materialId === 'mat_tho_sunhouse_thuong' &&
      roItemsCustom.items[0]?.materialId === 'mat_ro_purifim';
  }
  check(
    'Chọn nhanh gói "Thay 3 lõi thô" và "Thay lõi RO" đều lấy đúng vật tư từ defaultCoreMaterials (kể cả khi đổi trong Cài đặt)',
    hasPkgResolver && pkgResolverOk,
    `hasPkgResolver=${hasPkgResolver}, pkgResolverOk=${pkgResolverOk}`
  );
}

// =========================================================================
// LỖI 5 – KHÔNG TÌM LẠI ĐƯỢC KHÁCH VỪA LÀM (VỪA LÀM XONG, SẮP XẾP GẦN ĐÂY, TÌM SĐT)
// =========================================================================
console.log('\n=== LỖI 5: Mục "Vừa làm xong" (7 ngày), sắp xếp "Làm gần đây nhất" & tìm vài số cuối SĐT ===');
{
  const aptToday = {
    id: 'apt-r1',
    project: 'Rivana',
    unitCode: 'A1.05.02',
    normalizedUnitCode: 'A1.05.02',
    detailAddress: 'A1.05.02 Rivana',
    ownerContactId: 'ct-r1',
    occupancyHistory: [{ contactId: 'ct-r1', role: 'chu_nha', isCurrent: true }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const apt3d = {
    id: 'apt-r2',
    project: 'Rivana',
    unitCode: 'B2.11.09',
    normalizedUnitCode: 'B2.11.09',
    detailAddress: 'B2.11.09 Rivana',
    ownerContactId: 'ct-r2',
    occupancyHistory: [{ contactId: 'ct-r2', role: 'chu_nha', isCurrent: true }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const apt10d = {
    id: 'apt-r3',
    project: 'Ehome 4',
    unitCode: 'C1.02.04',
    normalizedUnitCode: 'C1.02.04',
    detailAddress: 'C1.02.04 Ehome 4',
    ownerContactId: 'ct-r3',
    occupancyHistory: [{ contactId: 'ct-r3', role: 'chu_nha', isCurrent: true }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const ctR1 = { id: 'ct-r1', name: 'Anh Hùng', phone: '0909.123.8901', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  const ctR2 = { id: 'ct-r2', name: 'Chị Mai', phone: '+84 912 555 4321', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  const ctR3 = { id: 'ct-r3', name: 'Anh Tuấn', phone: '0988777666', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

  const recentJobs = [
    {
      id: 'j-today-am',
      apartmentId: apt3d.id,
      contactId: ctR2.id,
      executionDate: '2026-12-13',
      serviceTypes: ['sua_chua'],
      items: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 200000,
      commissionAmount: 0,
      profit: 200000,
      status: 'da_xong',
      paymentStatus: 'da_thu_tien_mat',
      paidAmount: 200000,
      coreGroupsReplaced: [],
      createdAt: '2026-12-13T02:00:00Z',
      updatedAt: '2026-12-13T02:15:00Z',
    },
    {
      id: 'j-today-pm',
      apartmentId: aptToday.id,
      contactId: ctR1.id,
      executionDate: '2026-12-13',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 120000,
      totalRefPrice: 170000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 180000,
      status: 'da_xong',
      paymentStatus: 'chua_thu',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-12-13T08:00:00Z',
      updatedAt: '2026-12-13T08:20:00Z',
    },
    {
      id: 'j-5d',
      apartmentId: apt3d.id,
      contactId: ctR2.id,
      executionDate: '2026-12-08',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 350000,
      commissionAmount: 0,
      profit: 350000,
      status: 'da_xong',
      paymentStatus: 'da_chuyen_khoan',
      paidAmount: 350000,
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-12-08T03:00:00Z',
      updatedAt: '2026-12-08T03:00:00Z',
    },
    {
      id: 'j-10d-old',
      apartmentId: apt10d.id,
      contactId: ctR3.id,
      executionDate: '2026-12-03',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 300000,
      status: 'da_xong',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-12-03T03:00:00Z',
      updatedAt: '2026-12-03T03:00:00Z',
    },
    {
      id: 'j-hen-today',
      apartmentId: apt10d.id,
      contactId: ctR3.id,
      scheduledDate: '2026-12-13',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 0,
      totalRefPrice: 0,
      collectedAmount: 0,
      commissionAmount: 0,
      profit: 0,
      status: 'hen',
      coreGroupsReplaced: [],
      createdAt: '2026-12-13T09:00:00Z',
      updatedAt: '2026-12-13T09:00:00Z',
    },
  ];

  // 5.1: Mục "Vừa làm xong" (hôm nay + 7 ngày gần nhất, mới nhất ở trên, đủ giờ/mã căn/loại việc/tiền/trạng thái thu)
  const hasRecentHelper = typeof apartmentLogic.getRecentlyCompletedJobs === 'function';
  let recentOk = false;
  let recentDetail = 'Chưa có getRecentlyCompletedJobs';
  if (hasRecentHelper) {
    const list = apartmentLogic.getRecentlyCompletedJobs({
      jobs: recentJobs,
      apartments: [aptToday, apt3d, apt10d],
      contacts: [ctR1, ctR2, ctR3],
      todayISO: '2026-12-13',
      daysWindow: 7,
    });
    recentOk =
      list.length === 3 &&
      list[0].job.id === 'j-today-pm' &&
      list[1].job.id === 'j-today-am' &&
      list[2].job.id === 'j-5d' &&
      list[0].unitLabel === 'A1.05.02' &&
      Boolean(list[0].timeLabel) &&
      list[0].collectedAmount === 300000 &&
      list[0].paymentStatusLabel === 'Chưa thu';
    recentDetail = `len=${list.length}, ids=${list.map((x) => x.job.id).join(',')}, first=${JSON.stringify({
      unit: list[0]?.unitLabel,
      time: list[0]?.timeLabel,
      pay: list[0]?.paymentStatusLabel,
    })}`;
  }
  check(
    'Mục "Vừa làm xong" lọc đúng việc Đã xong hôm nay + 7 ngày gần nhất, mới nhất lên đầu, đủ giờ/mã căn/loại việc/tiền/trạng thái thu',
    hasRecentHelper && recentOk,
    recentDetail
  );

  // 5.2: Sắp xếp Tab Căn hộ theo "Làm gần đây nhất"
  const hasLastDoneHelper = typeof apartmentLogic.getApartmentLastDoneSortKey === 'function';
  let sortRecentOk = false;
  if (hasLastDoneHelper) {
    const k1 = apartmentLogic.getApartmentLastDoneSortKey(
      recentJobs.filter((j) => j.apartmentId === aptToday.id)
    );
    const k2 = apartmentLogic.getApartmentLastDoneSortKey(
      recentJobs.filter((j) => j.apartmentId === apt3d.id)
    );
    const k3 = apartmentLogic.getApartmentLastDoneSortKey(
      recentJobs.filter((j) => j.apartmentId === apt10d.id)
    );
    const kNone = apartmentLogic.getApartmentLastDoneSortKey([]);
    sortRecentOk = k1 > k2 && k2 > k3 && k3 > kNone;
  }
  check(
    'Tab Căn hộ có khóa sắp xếp "Làm gần đây nhất" đưa căn vừa làm lên đầu (A1.05.02 > B2.11.09 > C1.02.04 > chưa làm)',
    hasLastDoneHelper && sortRecentOk,
    `hasLastDoneHelper=${hasLastDoneHelper}, sortRecentOk=${sortRecentOk}`
  );

  // 5.3: Tìm theo vài số cuối SĐT (không chỉ tên/mã căn)
  const phoneHit1 = apartmentLogic.matchesApartmentSearch({
    apartment: aptToday,
    contacts: [ctR1],
    query: '8901',
  });
  const phoneHit2 = apartmentLogic.matchesApartmentSearch({
    apartment: apt3d,
    contacts: [ctR2],
    query: '555 4321',
  });
  const phoneMiss = apartmentLogic.matchesApartmentSearch({
    apartment: aptToday,
    contacts: [ctR1],
    query: '4321',
  });
  check(
    'Tìm kiếm Căn hộ khớp chính xác khi gõ vài số cuối SĐT ("8901", "555 4321")',
    phoneHit1 && phoneHit2 && !phoneMiss,
    `hit1=${phoneHit1}, hit2=${phoneHit2}, miss=${phoneMiss}`
  );
}

// =========================================================================
// LỖI 6 – GÓI DỊCH VỤ NHIỀU DÒNG VẬT TƯ (CỘNG DỒN TRÙNG, ÁP DỤNG VIỆC, TRỪ KHO, ĐỒ MANG, DỰ BÁO)
// =========================================================================
console.log('\n=== LỖI 6: Gói dịch vụ nhiều dòng vật tư ("Thay full" 3 món) ===');
{
  // 6.1: Cộng dồn khi chọn trùng vật tư, không tạo dòng trùng
  const hasMergeFn = typeof inventoryEngine.addOrMergePackageComponent === 'function';
  let dedupeOk = false;
  if (hasMergeFn) {
    let list = [];
    list = inventoryEngine.addOrMergePackageComponent(list, 'mat_tho_karofi_duo', 1);
    list = inventoryEngine.addOrMergePackageComponent(list, 'mat_ro_filmtec', 1);
    list = inventoryEngine.addOrMergePackageComponent(list, 'mat_tho_karofi_duo', 2);
    list = inventoryEngine.addOrMergePackageComponent(list, 'mat_cn_loi10_hydrogen', 1);
    const mergedFromRaw = inventoryEngine.getPackageComponents({
      components: [
        { materialId: 'mat_tho_karofi_duo', quantity: 1 },
        { materialId: 'mat_tho_karofi_duo', quantity: 1 },
        { materialId: 'mat_ro_filmtec', quantity: 1 },
      ],
      defaultMaterialIds: [],
    });
    dedupeOk =
      list.length === 3 &&
      list.find((c) => c.materialId === 'mat_tho_karofi_duo')?.quantity === 3 &&
      mergedFromRaw.length === 2 &&
      mergedFromRaw.find((c) => c.materialId === 'mat_tho_karofi_duo')?.quantity === 2;
  }
  check(
    'Thêm trùng vật tư vào gói thì cộng dồn số lượng (không tạo dòng trùng) ở cả helper & getPackageComponents',
    hasMergeFn && dedupeOk,
    `hasMergeFn=${hasMergeFn}, dedupeOk=${dedupeOk}`
  );

  // 6.2: Ca tái hiện "Thay full" (Karofi Duo x1 + RO Filmtec x1 + 1 lõi chức năng x1)
  const fullPkg = {
    id: 'pkg-custom-thay-full',
    name: 'Thay full',
    price: 1500000,
    targetRole: 'chu_nha',
    isFullSet: true,
    defaultMaterialIds: ['mat_tho_karofi_duo', 'mat_ro_filmtec', 'mat_cn_loi10_hydrogen'],
    components: [
      { materialId: 'mat_tho_karofi_duo', quantity: 1 },
      { materialId: 'mat_ro_filmtec', quantity: 1 },
      { materialId: 'mat_cn_loi10_hydrogen', quantity: 1 },
    ],
    active: true,
  };
  const sentinelFullMaterials = realMaterials.map((m) =>
    m.id === 'mat_tho_karofi_duo' ? { ...m, importPrice: 123457 } : m
  );

  const applied = buildJobItemsForPackage({
    pkg: fullPkg,
    materials: sentinelFullMaterials,
    settings: DEFAULT_SETTINGS,
  });
  const appliedIds = applied.items.map((i) => i.materialId);
  const fullJob = {
    id: 'job-thay-full-1',
    apartmentId: 'apt-full',
    contactId: 'ct-full',
    scheduledDate: '2026-12-13',
    executionDate: '2026-12-13',
    serviceTypes: ['thay_loi'],
    packageId: fullPkg.id,
    items: applied.items,
    coreGroupsReplaced: applied.coreGroups,
    totalCost: applied.items.reduce((s, i) => s + i.importPrice * i.quantity, 0),
    totalRefPrice: applied.items.reduce((s, i) => s + i.refPrice * i.quantity, 0),
    collectedAmount: fullPkg.price,
    commissionAmount: 0,
    profit: fullPkg.price - applied.items.reduce((s, i) => s + i.importPrice * i.quantity, 0),
    status: 'da_xong',
    inventoryTracked: true,
    createdAt: '2026-12-13T08:00:00Z',
    updatedAt: '2026-12-13T08:00:00Z',
  };

  // Trừ kho đúng cả 3 món
  const stockDeltaRes = inventoryEngine.computeJobStockDeltaMovements({
    job: fullJob,
    existingJobMovements: [],
    packages: [fullPkg],
    materials: sentinelFullMaterials,
    avgCostByMaterial: new Map(),
    nowISO: '2026-12-13T08:05:00Z',
    todayISO: '2026-12-13',
    deviceId: 'dev-test',
  });
  const stockDeltas = stockDeltaRes.movementsToAdd;
  // Đồ cần mang hôm nay & Dự báo nhập hàng tính đủ cả 3 món của gói (kể cả khi job hẹn chỉ gắn packageId)
  const scheduledPkgJob = {
    ...fullJob,
    id: 'job-thay-full-hen',
    status: 'hen',
    items: [],
  };
  const packingFull = computeDailyPackingList({
    dateISO: '2026-12-13',
    jobs: [scheduledPkgJob],
    apartments: [{ id: 'apt-full', project: 'Rivana', unitCode: 'A1.01.01', normalizedUnitCode: 'A1.01.01', detailAddress: '', occupancyHistory: [], createdAt: '', updatedAt: '' }],
    machines: [],
    materials: sentinelFullMaterials,
    packages: [fullPkg],
    stockMovements: [],
    inventory: [],
    settings: DEFAULT_SETTINGS,
  });
  const forecastFull = inventoryEngine.computeInventorySnapshot({
    materials: sentinelFullMaterials,
    stockMovements: [],
    jobs: [scheduledPkgJob],
    packages: [fullPkg],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-13',
  });
  const forecastNeedIds = forecastFull.items
    .filter((i) => i.scheduledDemand > 0)
    .map((i) => i.material.id);

  check(
    'Ca tái hiện "Thay full" (3 món): áp dụng vào việc đủ 3 món, trừ kho đủ 3 món, Đồ cần mang & Dự báo nhập hàng đủ 3 món',
    applied.items.length === 3 &&
      appliedIds.includes('mat_tho_karofi_duo') &&
      appliedIds.includes('mat_ro_filmtec') &&
      appliedIds.includes('mat_cn_loi10_hydrogen') &&
      stockDeltas.length === 3 &&
      packingFull.items.length === 3 &&
      forecastNeedIds.includes('mat_tho_karofi_duo') &&
      forecastNeedIds.includes('mat_ro_filmtec') &&
      forecastNeedIds.includes('mat_cn_loi10_hydrogen'),
    `applied=${applied.items.length}, deltas=${stockDeltas.length}, packing=${packingFull.items.length}, forecast=${forecastNeedIds.length}`
  );

  // 6.3: Gói cũ chỉ có 1 vật tư (defaultMaterialIds không có components) vẫn chạy bình thường & giá vốn gói không lộ ra khách
  const legacySinglePkg = {
    id: 'pkg-legacy-1',
    name: 'Gói cũ 1 món',
    price: 450000,
    targetRole: 'tat_ca',
    isFullSet: false,
    defaultMaterialIds: ['mat_tho_mutoshi_duc'],
    active: true,
  };
  const legacyApplied = buildJobItemsForPackage({
    pkg: legacySinglePkg,
    materials: sentinelFullMaterials,
    settings: DEFAULT_SETTINGS,
  });
  const fullReceipt = buildServiceReceiptModel({
    job: fullJob,
    allJobs: [fullJob],
    settings: DEFAULT_SETTINGS,
    recipientMode: 'chu_nha',
    hidePrice: false,
    todayISO: '2026-12-13',
  });
  const fullReceiptText = JSON.stringify(fullReceipt) + buildServiceReceiptSummaryText(fullReceipt);
  check(
    'Gói cũ 1 vật tư vẫn hoạt động bình thường & giá vốn gói (123.457đ) KHÔNG lọt ra đầu ra gửi khách',
    legacyApplied.items.length === 1 &&
      legacyApplied.items[0].materialId === 'mat_tho_mutoshi_duc' &&
      !fullReceiptText.includes('123457') &&
      !fullReceiptText.includes('123.457'),
    `legacyLen=${legacyApplied.items.length}`
  );

  // 6.4: Kiểm tra UI CatalogManager có nút "+ Thêm vật tư" rõ ràng & dùng addOrMergePackageComponent (không mất món đang chọn khi Lưu)
  const catalogSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'),
    'utf8'
  );
  check(
    'CatalogManager có nút "+ Thêm vật tư", dùng addOrMergePackageComponent và tự gộp vật tư đang chọn nếu bấm Lưu gói',
    catalogSrc.includes('+ Thêm vật tư') &&
      catalogSrc.includes('addOrMergePackageComponent'),
    'CatalogManager chưa cập nhật giao diện nhiều dòng vật tư chuẩn'
  );
}

// =========================================================================
// LỖI 7 (NHỎ) – THÔNG BÁO CHƯA CÀI TÀI KHOẢN NGÂN HÀNG MỞ THẲNG VIETQR
// =========================================================================
console.log('\n=== LỖI 7: Nút mở thẳng Cài đặt → Tài khoản nhận tiền (VietQR) khi bấm QR ===');
{
  const quickJobSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'),
    'utf8'
  );
  const appSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8'
  );
  const vietQrSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/VietQrModal.tsx'),
    'utf8'
  );
  const settingsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
    'utf8'
  );

  const quickJobHasBankShortcut =
    /<VietQrModal[\s\S]*?onOpenBankSettings=\{[\s\S]*?onOpenSettingsSection\?\.\('bank'\)/.test(
      quickJobSrc
    ) ||
    /<VietQrModal[\s\S]*?onOpenBankSettings=\{[\s\S]*?onOpenSettingsSection\('bank'\)/.test(
      quickJobSrc
    );

  const receivablesHasBankShortcut =
    /<ReceivablesView[\s\S]*?onOpenBankSettings=\{\(\) => openSettingsSection\('bank'\)\}/.test(
      appSrc
    );

  const settingsSupportsBankFocus =
    settingsSrc.includes("focusSection.section === 'bank'") &&
    settingsSrc.includes('setShowBankEditor(true)') &&
    settingsSrc.includes('id="settings-bank-vietqr"');

  const modalRendersButton =
    vietQrSrc.includes('Chưa cài đặt tài khoản ngân hàng nhận tiền') &&
    vietQrSrc.includes('onOpenBankSettings()');

  check(
    'QuickJobForm truyền onOpenBankSettings mở thẳng Cài đặt → Tài khoản nhận tiền (VietQR) vào VietQrModal',
    quickJobHasBankShortcut,
    'QuickJobForm chưa truyền onOpenBankSettings cho VietQrModal'
  );
  check(
    'ReceivablesView (App.tsx) mở thẳng mục Tài khoản nhận tiền (VietQR) thay vì chỉ đóng subView',
    receivablesHasBankShortcut && settingsSupportsBankFocus && modalRendersButton,
    `receivables=${receivablesHasBankShortcut}, settings=${settingsSupportsBankFocus}, modal=${modalRendersButton}`
  );
}

console.log(`\n========================================`);
console.log(`KẾT QUẢ TEST 6D.1: ${passed} PASS / ${failed} FAIL`);
console.log(`========================================`);
if (failed > 0) process.exit(1);
