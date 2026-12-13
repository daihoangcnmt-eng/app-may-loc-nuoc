import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_SOCIAL_HOLIDAYS,
} from '../src/data/defaultCatalog.ts';
import {
  buildOfflineSocialProposal,
  computeSocialGroupPerformance,
  detectPlatformFromGroupUrl,
  enforceExactAppPrice,
  evaluateAutoProposalSchedule,
  executeOneTapGroupPost,
  findDuplicateSocialGroup,
  getActiveHolidayOrSeason,
  getRecentlyPostedGroups,
  isGroupEligibleForDate,
  OFFLINE_POST_TEMPLATES,
  sanitizePostTextForPrivacyAndRules,
  SOCIAL_PROPOSAL_PERIODIC_FEATURE,
} from '../src/utils/socialPostEngine.ts';
import {
  buildSocialProposalAiPrompt,
  validateAndBuildProposalFromAiJson,
} from '../src/ai/socialPostAiPure.ts';
import { executeStructuredStatsQuery } from '../src/utils/statsQueryEngine.ts';
import { stripJpegExifBytes } from '../src/utils/socialCardRenderer.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import {
  buildDeviceSnapshot,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

console.log('=== KIỂM THỬ CHẶNG 6D-1: TRỢ LÝ ĐĂNG BÀI NHÓM (PHẦN 1) ===\n');

// -------------------------------------------------------------------------
// 1. Nhóm đăng bài: tự nhận nền tảng/cách đăng, tần suất 3 ngày, luật nhóm, chống trùng
// -------------------------------------------------------------------------
console.log('1. Nhóm đăng bài & luật nhóm:');
const dZalo = detectPlatformFromGroupUrl('https://zalo.me/g/abc123');
const dFb = detectPlatformFromGroupUrl('https://www.facebook.com/groups/cudangovap');
check(
  'Dán link zalo.me/g/... -> Zalo + Chia sẻ thẳng; facebook.com/groups/... -> Facebook + Mở nhóm + Dán',
  dZalo.platform === 'zalo' &&
    dZalo.postMethod === 'share_direct' &&
    dFb.platform === 'facebook' &&
    dFb.postMethod === 'open_and_paste'
);

const gZaloOk = {
  id: 'grp-1',
  name: 'Cư dân Rivana',
  platform: 'zalo',
  url: 'https://zalo.me/g/rivana',
  topic: 'Cư dân chung cư',
  minDaysBetweenPosts: 3,
  lastPostedAt: '2026-12-09',
  postMethod: 'share_direct',
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const gZaloTooRecent = {
  id: 'grp-2',
  name: 'Cư dân Gò Vấp',
  platform: 'zalo',
  url: 'https://zalo.me/g/govap',
  minDaysBetweenPosts: 3,
  lastPostedAt: '2026-12-12', // mới 1 ngày trước 2026-12-13 -> KHÔNG được đề xuất!
  postMethod: 'share_direct',
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const gFbSatOnly = {
  id: 'grp-3',
  name: 'Chợ cư dân Thủ Đức',
  platform: 'facebook',
  url: 'https://facebook.com/groups/thuduc',
  rulesText: 'Chỉ đăng thứ 7, không link, phải có giá',
  allowedDaysOfWeek: [6], // Thứ 7
  noLinks: true,
  requirePrice: true,
  minDaysBetweenPosts: 3,
  postMethod: 'open_and_paste',
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const gFbOk = {
  id: 'grp-4',
  name: 'Hội chủ nhà cho thuê',
  platform: 'facebook',
  url: 'https://facebook.com/groups/chunha',
  noLinks: true,
  requirePrice: true,
  minDaysBetweenPosts: 3,
  postMethod: 'open_and_paste',
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};

check(
  'Không đề xuất nhóm vừa đăng dưới 3 ngày (2026-12-12 vs 2026-12-13)',
  isGroupEligibleForDate(gZaloTooRecent, '2026-12-13').eligible === false &&
    isGroupEligibleForDate(gZaloOk, '2026-12-13').eligible === true
);
// 2026-12-13 là Chủ nhật (day=0), 2026-12-12 là Thứ 7 (day=6)
check(
  'Tôn trọng luật nhóm "Chỉ đăng thứ 7": Chủ nhật (13/12) bị loại, Thứ 7 (12/12) hợp lệ',
  isGroupEligibleForDate(gFbSatOnly, '2026-12-13').eligible === false &&
    isGroupEligibleForDate(gFbSatOnly, '2026-12-12').eligible === true
);
check(
  'Chống tạo trùng nhóm theo URL chuẩn hóa',
  Boolean(
    findDuplicateSocialGroup(
      { name: 'Tên khác', platform: 'zalo', url: 'http://www.zalo.me/g/rivana/' },
      [gZaloOk]
    )
  )
);

// -------------------------------------------------------------------------
// 2. Lịch dịp lễ & mùa vụ (Tết Nguyên Đán 2027 = 06/02/2027)
// -------------------------------------------------------------------------
console.log('\n2. Lịch dịp lễ & mùa vụ có sẵn:');
const tet2027 = DEFAULT_SOCIAL_HOLIDAYS.find((h) => h.id === 'hol_tet_nd_2027');
const activeNearTet = getActiveHolidayOrSeason(DEFAULT_SOCIAL_HOLIDAYS, '2027-01-25');
const activeRain = getActiveHolidayOrSeason(DEFAULT_SOCIAL_HOLIDAYS, '2026-08-10');
check(
  'Tết Nguyên Đán 2027 đúng ngày 2027-02-06 và tự gợi ý trước Tết; tháng 8 nhận Mùa mưa',
  tet2027?.startDate === '2027-02-06' &&
    activeNearTet?.id === 'hol_tet_nd_2027' &&
    activeRain?.id === 'hol_mua_mua',
  `tet=${tet2027?.startDate}, nearTet=${activeNearTet?.id}, rain=${activeRain?.id}`
);

// -------------------------------------------------------------------------
// 3. Kiểm duyệt giá, riêng tư, luật nhóm, máy ngừng bán / bị loại, biến thể khác nhau
// -------------------------------------------------------------------------
console.log('\n3. Kiểm duyệt giá, riêng tư, máy ngừng bán, biến thể & xóa EXIF:');
const privCheck = sanitizePostTextForPrivacyAndRules({
  text: 'Vừa thay cho anh Nguyễn Văn Bình căn A2.23.08 số 0912345678, máy chữa bệnh diệt 100% vi khuẩn, xem https://spam.vn, gọi shop 0988111222',
  shopPhones: ['0988111222'],
  noLinks: true,
  forbiddenCustomerNames: ['Nguyễn Văn Bình'],
});
check(
  'Quét riêng tư xóa tên khách, SĐT khách, mã căn A2.23.08, link cấm & cam kết chữa bệnh; giữ SĐT shop',
  !privCheck.cleaned.includes('Nguyễn Văn Bình') &&
    !privCheck.cleaned.includes('0912345678') &&
    !privCheck.cleaned.includes('A2.23.08') &&
    !privCheck.cleaned.includes('https://spam.vn') &&
    !privCheck.cleaned.includes('chữa bệnh') &&
    !privCheck.cleaned.includes('diệt 100% vi khuẩn') &&
    privCheck.cleaned.includes('0988111222'),
  privCheck.cleaned
);

const priceFix = enforceExactAppPrice({
  text: 'Thay bộ 3 lõi thô chỉ 299.000đ siêu rẻ!',
  cardTitle: 'THAY LÕI CHỈ 299.000Đ',
  priceText: '299.000đ',
  expectedPrice: 350000,
  requirePrice: true,
});
check(
  'Sửa giá sai về ĐÚNG giá app (350.000đ) ở cả nội dung bài lẫn chữ trên thẻ',
  priceFix.priceCorrected === true &&
    priceFix.priceText === '350.000đ' &&
    priceFix.text.includes('350.000đ') &&
    priceFix.cardTitle.includes('350.000đ') &&
    !priceFix.text.includes('299.000'),
  JSON.stringify(priceFix)
);

// Tạo đề xuất offline với 1 máy ngừng bán + 1 máy bị loại trừ + 1 gói hợp lệ
const settingsWithShop = {
  ...DEFAULT_SETTINGS,
  businessProfile: {
    displayName: 'Lọc Nước Minh Tâm',
    phone: '0988111222',
    zaloPhone: '0988111222',
    serviceArea: 'Gò Vấp - Thủ Đức',
    shortBio: 'Chuyên máy lọc nước tại nhà',
    defaultTone: 'than_thien',
  },
  socialConfig: {
    ...DEFAULT_SETTINGS.socialConfig,
    excludedProductIds: ['prod-excluded'],
    excludedPackageIds: [],
  },
};
const testProducts = [
  {
    id: 'prod-stopped',
    brand: 'Karofi',
    model: 'NGUNG-BAN',
    fullName: 'Karofi Ngừng Bán',
    machineType: 'ro_de_gam',
    dealerPrice: 3000000,
    sellingPrice: 4500000,
    status: 'ngung_ban',
    createdAt: '2026-01-01',
  },
  {
    id: 'prod-excluded',
    brand: 'Karofi',
    model: 'LOAI-TRU',
    fullName: 'Karofi Loại Trừ',
    machineType: 'ro_de_gam',
    dealerPrice: 3000000,
    sellingPrice: 4800000,
    status: 'dang_ban',
    createdAt: '2026-01-01',
  },
];

const offlineProp = buildOfflineSocialProposal({
  todayISO: '2026-12-13',
  groups: [gZaloOk, gZaloTooRecent, gFbSatOnly, gFbOk],
  products: testProducts,
  packages: DEFAULT_PACKAGES,
  promotions: [],
  holidays: DEFAULT_SOCIAL_HOLIDAYS,
  recentHistory: [],
  settings: settingsWithShop,
});

check(
  'Đề xuất offline chỉ chọn 2 nhóm hợp lệ (bỏ nhóm <3 ngày & nhóm chỉ T7), không nhắc máy ngừng bán/bị loại',
  offlineProp.items.length === 2 &&
    offlineProp.items.every((i) => i.groupId !== 'grp-2' && i.groupId !== 'grp-3') &&
    offlineProp.items.every(
      (i) => !i.content.includes('Ngừng Bán') && !i.content.includes('Loại Trừ')
    ) &&
    OFFLINE_POST_TEMPLATES.length >= 6,
  `count=${offlineProp.items.length}`
);
check(
  'Mỗi nhóm nhận biến thể khác nhau (màu thẻ, tiêu đề, nội dung) và có đủ giá + SĐT shop',
  offlineProp.items[0].theme !== offlineProp.items[1].theme &&
    offlineProp.items[0].cardTitle !== offlineProp.items[1].cardTitle &&
    offlineProp.items[0].content !== offlineProp.items[1].content &&
    offlineProp.items.every(
      (i) => i.priceText.includes('đ') && i.content.includes('0988111222')
    )
);

// Test xóa EXIF/GPS trên JPEG bytes (APP1 0xFFE1)
const fakeJpegWithExif = new Uint8Array([
  0xff, 0xd8, // SOI
  0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x01, 0x02, // APP1 EXIF
  0xff, 0xdb, 0x00, 0x04, 0x00, 0x01, // DQT
  0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9, // SOS + data + EOI
]);
const strippedJpeg = stripJpegExifBytes(fakeJpegWithExif);
let hasApp1 = false;
for (let i = 0; i < strippedJpeg.length - 1; i++) {
  if (strippedJpeg[i] === 0xff && strippedJpeg[i + 1] === 0xe1) hasApp1 = true;
}
check('stripJpegExifBytes xóa sạch phân đoạn EXIF/GPS (APP1 0xFFE1)', !hasApp1 && strippedJpeg[0] === 0xff && strippedJpeg[1] === 0xd8);

// -------------------------------------------------------------------------
// 4. Thực thi đăng 1 chạm (giả lập navigator.share / clipboard / AbortError / canShare=false)
// -------------------------------------------------------------------------
console.log('\n4. Thực thi đăng 1 chạm (thứ tự copy -> share, AbortError, canShare=false):');
const dummyFile = new File([new Uint8Array([1, 2, 3])], 'the-quang-cao-2026-12-13-1.jpg', {
  type: 'image/jpeg',
});
const zaloItem = offlineProp.items.find((i) => i.platform === 'zalo');

// 4a. Chia sẻ thẳng thành công: chép chữ TRƯỚC, share SAU
const callOrder = [];
const resDirectOk = await executeOneTapGroupPost({
  item: zaloItem,
  preparedFiles: [dummyFile],
  deps: {
    copyText: async () => {
      callOrder.push('copy');
      return true;
    },
    canShareFiles: () => true,
    shareFiles: async () => {
      callOrder.push('share');
    },
    downloadFiles: () => callOrder.push('download'),
    openGroupUrl: () => callOrder.push('open'),
  },
});
check(
  'Chia sẻ thẳng resolve -> chép chữ TRƯỚC, share SAU, outcome = posted_direct',
  resDirectOk.outcome === 'posted_direct' &&
    callOrder.join(',') === 'copy,share',
  `outcome=${resDirectOk.outcome}, order=${callOrder.join(',')}`
);

// 4b. Người dùng hủy (AbortError) -> outcome = aborted, không đánh dấu đã đăng, không báo lỗi
const resAborted = await executeOneTapGroupPost({
  item: zaloItem,
  preparedFiles: [dummyFile],
  deps: {
    copyText: async () => true,
    canShareFiles: () => true,
    shareFiles: async () => {
      const err = new Error('User cancelled');
      err.name = 'AbortError';
      throw err;
    },
    downloadFiles: () => {},
    openGroupUrl: () => {},
  },
});
check(
  'Share reject AbortError -> outcome = aborted (im lặng, không đánh dấu đã đăng)',
  resAborted.outcome === 'aborted' && resAborted.toastMessage === ''
);

// 4c. canShare = false -> tự chuyển sang "Mở nhóm + Dán" (chép + tải ảnh + mở link)
const fbOrder = [];
const resFallback = await executeOneTapGroupPost({
  item: zaloItem, // đang là share_direct nhưng thiết bị không hỗ trợ canShare
  preparedFiles: [dummyFile],
  deps: {
    copyText: async () => {
      fbOrder.push('copy');
      return true;
    },
    canShareFiles: () => false,
    shareFiles: async () => {
      fbOrder.push('share');
    },
    downloadFiles: () => fbOrder.push('download'),
    openGroupUrl: () => fbOrder.push('open'),
  },
});
check(
  'canShare=false -> tự chuyển "Mở nhóm + Dán" (copy -> download -> open, không gọi share)',
  resFallback.outcome === 'opened_group_awaiting_return' &&
    resFallback.effectiveMethod === 'open_and_paste' &&
    resFallback.fallbackFromShareDirect === true &&
    fbOrder.join(',') === 'copy,download,open',
  `order=${fbOrder.join(',')}`
);

// -------------------------------------------------------------------------
// 5. Đồng bộ 2 máy (chống trùng), Schema Dexie v15 / Sync v6 & Excel sheet "Bài đăng nhóm"
// -------------------------------------------------------------------------
console.log('\n5. Đồng bộ 2 máy, Schema v15/v6 & Excel sheet Bài đăng nhóm:');
const postHistSample = {
  id: '55555555-5555-4555-8555-555555555551',
  proposalId: offlineProp.id,
  groupId: gZaloOk.id,
  groupName: gZaloOk.name,
  platform: 'zalo',
  postedDate: '2026-12-13',
  postedAt: '2026-12-13T01:30:00.000Z',
  cardTitle: offlineProp.items[0].cardTitle,
  content: offlineProp.items[0].content,
  theme: offlineProp.items[0].theme,
  methodUsed: 'share_direct',
  createdAt: '2026-12-13T01:30:00.000Z',
  updatedAt: '2026-12-13T01:30:00.000Z',
  deviceId: 'dev-a',
  deleted: false,
};

const emptyDs = () => ({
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
});

const snapA = buildDeviceSnapshot({
  deviceId: 'dev-a',
  deviceName: 'Samsung S20 FE',
  dataset: {
    ...emptyDs(),
    socialGroups: [gZaloOk],
    socialPostHistory: [postHistSample],
  },
  settings: settingsWithShop,
});
const mergedB = mergeAllRemoteSnapshots({
  localDataset: emptyDs(),
  localSettings: DEFAULT_SETTINGS,
  localDeviceName: 'May 2',
  remoteSnapshots: [snapA],
});
const mergedBAgain = mergeAllRemoteSnapshots({
  localDataset: mergedB.mergedDataset,
  localSettings: mergedB.mergedSettings,
  localDeviceName: 'May 2',
  remoteSnapshots: [snapA],
});
check(
  'Đồng bộ 2 máy nhận đủ socialGroups & socialPostHistory, đồng bộ lại không trùng',
  (mergedB.mergedDataset.socialGroups?.length ?? 0) === 1 &&
    (mergedB.mergedDataset.socialPostHistory?.length ?? 0) === 1 &&
    mergedBAgain.totalPulled === 0
);

const fullWb = buildFullExportWorkbook({
  apartments: [],
  contacts: [],
  machines: [],
  jobs: [],
  referrers: [],
  materials: DEFAULT_MATERIALS,
  packages: DEFAULT_PACKAGES,
  templates: [],
  notebook: [],
  socialPostHistory: [postHistSample],
});
const socialSheet = fullWb.Sheets['Bài đăng nhóm'];
const socialRows = socialSheet ? XLSX.utils.sheet_to_json(socialSheet) : [];
check(
  'Xuất Excel đầy đủ có sheet "Bài đăng nhóm" với đủ dòng lịch sử đã đăng',
  Boolean(socialSheet) && socialRows.length === 1,
  `rows=${socialRows.length}`
);

const dbSrc = fs.readFileSync(path.resolve('src/db/database.ts'), 'utf8');
const syncedBlock = dbSrc.match(/export const SYNCED_TABLE_NAMES = \[([\s\S]*?)\] as const;/)?.[1] || '';
check(
  `Dexie v${SCHEMA_FIXTURE.dexieVersion} có 5 bảng 6D đồng bộ, socialProposals cục bộ KHÔNG đồng bộ, CURRENT_SYNC_SCHEMA_VERSION === ${SCHEMA_FIXTURE.syncSchemaVersion}`,
  dbSrc.includes(`this.version(${SCHEMA_FIXTURE.dexieVersion}).stores`) &&
    syncedBlock.includes("'socialGroups'") &&
    syncedBlock.includes("'socialPostHistory'") &&
    !syncedBlock.includes('socialProposals') &&
    CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
  `schemaVer=${CURRENT_SYNC_SCHEMA_VERSION}`
);

// -------------------------------------------------------------------------
// 6. CHẶNG 6D-2: LỊCH TỰ TẠO ĐỀ XUẤT (ĐỦ CHU KỲ, ĐÚNG GIỜ, 1 LẦN/2 MÁY)
// -------------------------------------------------------------------------
console.log('\n6. Lịch tự tạo đề xuất (chu kỳ, giờ VN, chống lặp 2 máy):');
// 2026-12-13 07:30 VN = 00:30 UTC (chưa tới 8:00 VN -> KHÔNG chạy)
const schedBeforeHour = evaluateAutoProposalSchedule({
  nowDate: new Date('2026-12-13T00:30:00.000Z'),
  settings: {
    ...settingsWithShop,
    socialConfig: { ...settingsWithShop.socialConfig, cycleDays: 3, generateHour: 8, lastProposalDate: '2026-12-09' },
  },
  groups: [gZaloOk],
  existingPeriodicRuns: [],
  hasPendingProposalToday: false,
  syncEnabled: false,
  syncCompletedAfterOpen: true,
});
// 2026-12-13 08:15 VN = 01:15 UTC, đủ 4 ngày >= 3 -> CHẠY
const schedReady = evaluateAutoProposalSchedule({
  nowDate: new Date('2026-12-13T01:15:00.000Z'),
  settings: {
    ...settingsWithShop,
    socialConfig: { ...settingsWithShop.socialConfig, cycleDays: 3, generateHour: 8, lastProposalDate: '2026-12-09' },
  },
  groups: [gZaloOk],
  existingPeriodicRuns: [],
  hasPendingProposalToday: false,
  syncEnabled: true,
  syncCompletedAfterOpen: true,
});
// Chưa đủ chu kỳ (mới tạo ngày 12/12, chu kỳ 3 ngày) -> KHÔNG chạy
const schedTooSoon = evaluateAutoProposalSchedule({
  nowDate: new Date('2026-12-13T01:15:00.000Z'),
  settings: {
    ...settingsWithShop,
    socialConfig: { ...settingsWithShop.socialConfig, cycleDays: 3, generateHour: 8, lastProposalDate: '2026-12-12' },
  },
  groups: [gZaloOk],
  existingPeriodicRuns: [],
  hasPendingProposalToday: false,
  syncEnabled: false,
  syncCompletedAfterOpen: true,
});
// Máy kia đã tạo kỳ 2026-12-13 trong aiPeriodicRuns -> KHÔNG chạy lặp!
const schedOtherDeviceDone = evaluateAutoProposalSchedule({
  nowDate: new Date('2026-12-13T01:15:00.000Z'),
  settings: {
    ...settingsWithShop,
    socialConfig: { ...settingsWithShop.socialConfig, cycleDays: 3, generateHour: 8, lastProposalDate: '2026-12-09' },
  },
  groups: [gZaloOk],
  existingPeriodicRuns: [
    {
      id: `${SOCIAL_PROPOSAL_PERIODIC_FEATURE}__2026-12-13`,
      feature: SOCIAL_PROPOSAL_PERIODIC_FEATURE,
      periodKey: '2026-12-13',
      createdByDeviceId: 'dev-b',
      createdAt: '2026-12-13T01:05:00.000Z',
    },
  ],
  hasPendingProposalToday: false,
  syncEnabled: true,
  syncCompletedAfterOpen: true,
});

check(
  'Chỉ tạo đề xuất khi đủ chu kỳ, đúng giờ (>=8:00 VN), và máy kia chưa tạo kỳ này',
  schedBeforeHour.shouldGenerate === false &&
    schedReady.shouldGenerate === true &&
    schedTooSoon.shouldGenerate === false &&
    schedOtherDeviceDone.shouldGenerate === false,
  `before=${schedBeforeHour.shouldGenerate}, ready=${schedReady.shouldGenerate}, soon=${schedTooSoon.shouldGenerate}, other=${schedOtherDeviceDone.shouldGenerate}`
);

// -------------------------------------------------------------------------
// 7. CHẶNG 6D-2: PROMPT AI SẠCH RIÊNG TƯ & HẬU KIỂM ĐẦU RA AI GIẢ LẬP
// -------------------------------------------------------------------------
console.log('\n7. Prompt AI sạch riêng tư/giá vốn & hậu kiểm đầu ra AI giả lập:');
const activeProdForAi = {
  id: 'prod-active-1',
  brand: 'Karofi',
  model: 'KAD-D66',
  fullName: 'Karofi Nóng Lạnh KAD-D66',
  machineType: 'nong_lanh',
  dealerPrice: 5123456, // GIÁ NHẬP BÍ MẬT — TUYỆT ĐỐI KHÔNG VÀO PROMPT!
  sellingPrice: 7500000,
  status: 'dang_ban',
  createdAt: '2026-01-01',
};

const aiPrompt = buildSocialProposalAiPrompt({
  todayISO: '2026-12-13',
  groups: [gZaloOk, gFbOk],
  products: [...testProducts, activeProdForAi],
  packages: DEFAULT_PACKAGES,
  promotions: [],
  holidays: DEFAULT_SOCIAL_HOLIDAYS,
  recentHistory: [postHistSample],
  settings: settingsWithShop,
});

check(
  'Prompt AI KHÔNG chứa giá nhập (5.123.456), máy ngừng bán, máy bị loại, tên/SĐT khách, mã căn',
  !aiPrompt.includes('5.123.456') &&
    !aiPrompt.includes('5123456') &&
    !aiPrompt.includes('Ngừng Bán') &&
    !aiPrompt.includes('Loại Trừ') &&
    aiPrompt.includes('7.500.000đ'),
  aiPrompt.slice(0, 180)
);

// AI giả lập cố tình trả giá sai (6.999.000đ), kèm SĐT lạ, mã căn, link cấm và sản phẩm ngừng bán
const fakeAiJson = {
  tieu_de_the: 'MÁY KAROFI CHỈ 6.999.000Đ',
  noi_dung: 'Lắp máy cho chị Trần Thị Lan căn B2.10.05 số 0909888777 giá 6.999.000đ xem https://evil.com',
  san_pham_ids: ['prod-stopped', 'prod-active-1'],
  goi_ids: [],
  nhom_de_xuat: [
    { group_id: gZaloOk.id, ly_do: 'Nhóm cư dân đông' },
    { group_id: gFbOk.id, ly_do: 'Chủ nhà cho thuê' },
  ],
  bien_the: [
    {
      group_id: gZaloOk.id,
      tieu_de_the: 'KAROFI KAD-D66 GIÁ 6.999.000Đ',
      noi_dung: 'Máy Karofi KAD-D66 chỉ 6.999.000đ cho căn B2.10.05, gọi 0988111222',
    },
    {
      group_id: gFbOk.id,
      tieu_de_the: 'NÓNG LẠNH KAROFI 6.999.000Đ',
      noi_dung: 'Chị Trần Thị Lan gọi 0909888777 xem https://evil.com giá 6.999.000đ liên hệ 0988111222',
    },
  ],
};

const validatedAiProp = validateAndBuildProposalFromAiJson({
  rawJson: fakeAiJson,
  todayISO: '2026-12-13',
  groups: [gZaloOk, gZaloTooRecent, gFbOk],
  products: [...testProducts, activeProdForAi],
  packages: DEFAULT_PACKAGES,
  promotions: [],
  holidays: DEFAULT_SOCIAL_HOLIDAYS,
  recentHistory: [postHistSample],
  settings: settingsWithShop,
  forbiddenCustomerNames: ['Trần Thị Lan'],
});

check(
  'Hậu kiểm AI loại máy ngừng bán, sửa giá sai -> 7.500.000đ (cả thẻ & bài), xóa riêng tư & link cấm',
  validatedAiProp.productIds?.length === 1 &&
    validatedAiProp.productIds[0] === 'prod-active-1' &&
    validatedAiProp.items.length === 2 &&
    validatedAiProp.items.every(
      (i) =>
        i.priceText === '7.500.000đ' &&
        !i.content.includes('6.999.000') &&
        !i.cardTitle.includes('6.999.000') &&
        !i.content.includes('Trần Thị Lan') &&
        !i.content.includes('0909888777') &&
        !i.content.includes('B2.10.05') &&
        !i.content.includes('https://evil.com')
    ),
  JSON.stringify(validatedAiProp.items.map((i) => ({ p: i.priceText, t: i.cardTitle, c: i.content })))
);

// -------------------------------------------------------------------------
// 8. CHẶNG 6D-2: HỌC DẦN — CHIP 14 NGÀY, THỐNG KÊ NHÓM & HỎI SỐ LIỆU 6C
// -------------------------------------------------------------------------
console.log('\n8. Học dần — Chip nhóm 14 ngày, Thống kê hiệu quả & Hỏi số liệu 6C:');
const recent14 = getRecentlyPostedGroups({
  history: [postHistSample],
  groups: [gZaloOk, gFbOk],
  todayISO: '2026-12-13',
  withinDays: 14,
});
check(
  'Chip "Khách từ đâu?" hiển thị nhóm vừa đăng trong 14 ngày',
  recent14.length === 1 && recent14[0].groupId === gZaloOk.id
);

const sampleContacts = [
  { id: 'c1', name: 'Khách 1', source: 'zalo_tu_nhan', sourceGroupId: gZaloOk.id, sourceGroupName: gZaloOk.name, role: 'chu_nha', createdAt: '2026-12-13', updatedAt: '2026-12-13' },
  { id: 'c2', name: 'Khách 2', source: 'zalo_tu_nhan', sourceGroupId: gZaloOk.id, sourceGroupName: gZaloOk.name, role: 'khach_thue', createdAt: '2026-12-13', updatedAt: '2026-12-13' },
  { id: 'c3', name: 'Khách 3', source: 'fb_tu_nhan', sourceGroupId: gFbOk.id, sourceGroupName: gFbOk.name, role: 'chu_nha', createdAt: '2026-12-13', updatedAt: '2026-12-13' },
];
const sampleJobs = [
  { id: 'j1', apartmentId: 'a1', contactId: 'c1', status: 'da_xong', serviceTypes: ['thay_loi'], items: [], executionDate: '2026-12-13', collectedAmount: 950000, totalCost: 400000, commissionAmount: 0, profit: 550000, sourceGroupId: gZaloOk.id, sourceGroupName: gZaloOk.name, createdAt: '2026-12-13', updatedAt: '2026-12-13' },
  { id: 'j2', apartmentId: 'a2', contactId: 'c2', status: 'da_xong', serviceTypes: ['thay_loi'], items: [], executionDate: '2026-12-13', collectedAmount: 350000, totalCost: 150000, commissionAmount: 0, profit: 200000, sourceGroupId: gZaloOk.id, sourceGroupName: gZaloOk.name, createdAt: '2026-12-13', updatedAt: '2026-12-13' },
  { id: 'j3', apartmentId: 'a3', contactId: 'c3', status: 'da_xong', serviceTypes: ['thay_loi'], items: [], executionDate: '2026-12-13', collectedAmount: 400000, totalCost: 150000, commissionAmount: 0, profit: 250000, sourceGroupId: gFbOk.id, sourceGroupName: gFbOk.name, createdAt: '2026-12-13', updatedAt: '2026-12-13' },
];

const perfRows = computeSocialGroupPerformance({
  groups: [gZaloOk, gFbOk],
  contacts: sampleContacts,
  jobs: sampleJobs,
  history: [postHistSample],
});
check(
  'Thống kê nhóm đếm đúng khách & doanh thu: Cư dân Rivana đứng đầu (2 khách, 1.300.000đ)',
  perfRows[0]?.groupId === gZaloOk.id &&
    perfRows[0]?.customerCount === 2 &&
    perfRows[0]?.revenue === 1300000,
  JSON.stringify(perfRows[0])
);

const qaRes = executeStructuredStatsQuery({
  query: { metric: 'best_social_group', periodType: 'this_month' },
  jobs: sampleJobs,
  apartments: [],
  contacts: sampleContacts,
  packages: DEFAULT_PACKAGES,
  materials: DEFAULT_MATERIALS,
  stockMovements: [],
  referrers: [],
  socialGroups: [gZaloOk, gFbOk],
  socialPostHistory: [postHistSample],
  todayISO: '2026-12-13',
});
check(
  'Hỏi số liệu bằng lời ("nhóm nào ra khách nhiều nhất") trả đúng Cư dân Rivana (2 khách)',
  qaRes.supported === true &&
    qaRes.primaryValueText.includes('Cư dân Rivana') &&
    qaRes.jobs.length === 2,
  qaRes.primaryValueText
);

console.log(`\n=== KẾT QUẢ CHẶNG 6D (ĐẦY ĐỦ): ${passed} ĐẠT / ${failed} THẤT BẠI ===`);
if (failed > 0) process.exit(1);
