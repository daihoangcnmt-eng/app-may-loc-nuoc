import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { DEFAULT_MATERIALS, DEFAULT_PACKAGES, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import * as inventoryEngineMod from '../src/utils/inventoryEngine.ts';
const {
  buildAuditCountSheetText,
  buildFinalizedAuditRecords,
  buildStockAuditSessionPreview,
  canUndoStockAudit,
  computeInventorySnapshot,
  computeJobStockDeltaMovements,
  computeMaterialBalanceAndAvgCost,
  computeMonthlyInventoryReport,
  evaluateMonthlyAuditReminder,
  isAuditLockedByOtherDevice,
  isDateBeforeAuditBaseline,
} = inventoryEngineMod;
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import {
  buildDeviceSnapshot,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';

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

console.log('=== KIỂM THỬ CHẶNG 6C.3: KIỂM KHO HÀNG THÁNG ===\n');

const matTho = DEFAULT_MATERIALS.find((m) => m.id === 'mat_karofi_duo') || DEFAULT_MATERIALS[0];
const matRo = DEFAULT_MATERIALS.find((m) => m.group === 'loi_ro') || DEFAULT_MATERIALS[1];
const matCn = DEFAULT_MATERIALS.find((m) => m.group === 'cum_chuc_nang') || DEFAULT_MATERIALS[2];
const testMaterials = [
  { ...matTho, importPrice: 200000, minStock: 3, unit: 'bộ' },
  { ...matRo, importPrice: 350000, minStock: 2, unit: 'cái' },
  { ...matCn, importPrice: 600000, minStock: 2, unit: 'bộ' },
];

const DEV_A = '11111111-1111-4111-8111-111111111111';
const DEV_B = '22222222-2222-4222-8222-222222222222';
const SESSION_1 = '33333333-3333-4333-8333-333333333331';

// Sổ ban đầu trước kiểm kho:
// matTho: nhập 10, xuất 2 => app = 8 (giá vốn 200k)
// matRo: nhập 5 => app = 5 (giá vốn 350k)
// matCn: nhập 4 => app = 4 (giá vốn 600k)
const baseMovements = [
  {
    id: 'mv-1',
    materialId: matTho.id,
    type: 'nhap',
    quantity: 10,
    unitCost: 200000,
    date: '2026-11-10',
    createdAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    deviceId: DEV_A,
    deleted: false,
  },
  {
    id: 'mv-2',
    materialId: matTho.id,
    type: 'xuat',
    quantity: 2,
    unitCost: 200000,
    date: '2026-11-20',
    jobId: 'job-old-1',
    createdAt: '2026-11-20T09:00:00.000Z',
    updatedAt: '2026-11-20T09:00:00.000Z',
    deviceId: DEV_A,
    deleted: false,
  },
  {
    id: 'mv-3',
    materialId: matRo.id,
    type: 'nhap',
    quantity: 5,
    unitCost: 350000,
    date: '2026-11-10',
    createdAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    deviceId: DEV_A,
    deleted: false,
  },
  {
    id: 'mv-4',
    materialId: matCn.id,
    type: 'nhap',
    quantity: 4,
    unitCost: 600000,
    date: '2026-11-12',
    createdAt: '2026-11-12T08:00:00.000Z',
    updatedAt: '2026-11-12T08:00:00.000Z',
    deviceId: DEV_A,
    deleted: false,
  },
];

// -------------------------------------------------------------------------
// 1. Tồn sau kiểm kho = số đếm; món chưa đếm giữ số app; chuyển động máy kia trong lúc đếm
// -------------------------------------------------------------------------
console.log('1. Kiểm kho chốt mốc chuẩn, món chưa đếm, chuyển động máy kia trong lúc đếm:');
const startedAt = '2026-12-01T08:00:00.000Z';
const completedAt = '2026-12-01T08:20:00.000Z';

// Máy B xuất 1 lõi thô trong lúc máy A đang đếm (08:10 > startedAt 08:00)
const concurrentMovFromB = {
  id: 'mv-concurrent-b',
  materialId: matTho.id,
  type: 'xuat',
  quantity: 1,
  unitCost: 200000,
  date: '2026-12-01',
  jobId: 'job-b-concurrent',
  createdAt: '2026-12-01T08:10:00.000Z',
  updatedAt: '2026-12-01T08:10:00.000Z',
  deviceId: DEV_B,
  deleted: false,
};

const movementsDuringAudit = [...baseMovements, concurrentMovFromB];
const snapBeforeAudit = computeInventorySnapshot({
  materials: testMaterials,
  stockMovements: movementsDuringAudit,
  settings: DEFAULT_SETTINGS,
  todayISO: '2026-12-01',
});

// Máy A đếm:
// - matTho: đếm trên kệ = 6 (app trước lúc đếm = 8 -> thiếu 2; cộng thêm -1 máy B vừa xuất -> mốc cuối = 5!)
// - matRo: đếm thực tế = 1 (app = 5 -> thiếu 4, lý do dung_chua_ghi -> sau mốc sẽ báo Sắp hết!)
// - matCn: KHÔNG đếm (chọn "Món chưa đếm giữ nguyên số app" => giữ 4)
const draftEntries = {
  [matTho.id]: { countedQty: 6, reason: 'dung_chua_ghi', updatedAt: '2026-12-01T08:08:00.000Z' },
  [matRo.id]: { countedQty: 1, reason: 'hong_bao_hanh', updatedAt: '2026-12-01T08:12:00.000Z' },
};

const preview1 = buildStockAuditSessionPreview({
  snapshot: snapBeforeAudit,
  stockMovements: movementsDuringAudit,
  entries: draftEntries,
  sessionDeviceId: DEV_A,
  startedAt,
  auditDate: '2026-12-01',
  completedAt,
  keepUncountedAsAppQty: true,
});

check(
  'Chưa đếm hết -> canFinalizeWithoutKeepUncounted = false, uncountedCount = 1',
  preview1.canFinalizeWithoutKeepUncounted === false && preview1.uncountedCount === 1,
  `uncounted=${preview1.uncountedCount}`
);
check(
  'Phát hiện chuyển động máy B trong lúc đang đếm và báo rõ trong concurrentSummary',
  preview1.concurrentMovements.length === 1 && preview1.concurrentSummary.length === 1,
  JSON.stringify(preview1.concurrentSummary)
);

const thoPv = preview1.items.find((i) => i.materialId === matTho.id);
const roPv = preview1.items.find((i) => i.materialId === matRo.id);
const cnPv = preview1.items.find((i) => i.materialId === matCn.id);

check(
  'Lõi thô: appAtStart=8, đếm=6, lệch=-2, máy kia -1 -> finalBaselineQty=5',
  thoPv?.appQty === 8 &&
    thoPv?.countedQty === 6 &&
    thoPv?.diff === -2 &&
    thoPv?.concurrentDelta === -1 &&
    thoPv?.finalBaselineQty === 5,
  JSON.stringify(thoPv)
);
check(
  'Món chưa đếm (Cụm chức năng) giữ nguyên số app = 4, diff = 0, counted = false',
  cnPv?.counted === false && cnPv?.countedQty === 4 && cnPv?.finalBaselineQty === 4 && cnPv?.diff === 0,
  JSON.stringify(cnPv)
);
check(
  'Tổng hao hụt giá vốn = 2*200k + 4*350k = 1.800.000đ',
  preview1.totalShortageQty === 6 && preview1.totalShortageValue === 1800000,
  `qty=${preview1.totalShortageQty}, val=${preview1.totalShortageValue}`
);

const { audit: audit1, movements: auditMovements1 } = buildFinalizedAuditRecords({
  sessionId: SESSION_1,
  auditDate: '2026-12-01',
  startedAt,
  completedAt,
  deviceId: DEV_A,
  deviceName: 'Samsung S20 FE',
  preview: preview1,
  uncountedKeptAppQty: true,
});

check(
  'Tạo đúng 2 chuyển động loại kiem-ke cho 2 món lệch, giữ nguyên lịch sử cũ',
  auditMovements1.length === 2 &&
    auditMovements1.every((m) => m.type === 'kiem-ke' && m.auditId === SESSION_1),
  `len=${auditMovements1.length}`
);

let allMovements = [...movementsDuringAudit, ...auditMovements1];
let allAudits = [audit1];

const snapAfterAudit = computeInventorySnapshot({
  materials: testMaterials,
  stockMovements: allMovements,
  stockAudits: allAudits,
  settings: DEFAULT_SETTINGS,
  todayISO: '2026-12-01',
});

const thoAfter = snapAfterAudit.items.find((i) => i.material.id === matTho.id);
const roAfter = snapAfterAudit.items.find((i) => i.material.id === matRo.id);
const cnAfter = snapAfterAudit.items.find((i) => i.material.id === matCn.id);

check(
  'Tồn ngay sau kiểm kho: Lõi thô=5 (đếm 6 - 1 máy B), RO=1, Chức năng=4',
  thoAfter?.stockQty === 5 && roAfter?.stockQty === 1 && cnAfter?.stockQty === 4,
  `tho=${thoAfter?.stockQty}, ro=${roAfter?.stockQty}, cn=${cnAfter?.stockQty}`
);

// -------------------------------------------------------------------------
// 2. Cảnh báo sắp hết và dự báo nhập hàng dùng tồn mới sau kiểm kho
// -------------------------------------------------------------------------
console.log('\n2. Cảnh báo sắp hết & dự báo nhập hàng dùng tồn mới:');
check(
  'Màng RO từ 5 xuống 1 (minStock=2) -> cảnh báo sap_het & có suggestedBuyQty > 0',
  roAfter?.status === 'sap_het' &&
    roAfter?.isLowOrOut === true &&
    (roAfter?.suggestedBuyQty ?? 0) >= 3 &&
    snapAfterAudit.lowOrOutItems.some((i) => i.material.id === matRo.id),
  `status=${roAfter?.status}, buy=${roAfter?.suggestedBuyQty}`
);

// -------------------------------------------------------------------------
// 3. Nhập/xuất SAU mốc cộng trừ đúng
// -------------------------------------------------------------------------
console.log('\n3. Nhập/xuất SAU mốc cộng/trừ đúng:');
const postInSameDay = {
  id: 'mv-post-in',
  materialId: matRo.id,
  type: 'nhap',
  quantity: 6,
  unitCost: 360000,
  date: '2026-12-01',
  createdAt: '2026-12-01T10:00:00.000Z', // sau completedAt 08:20
  updatedAt: '2026-12-01T10:00:00.000Z',
  deviceId: DEV_A,
  deleted: false,
};
const postOutNextDay = {
  id: 'mv-post-out',
  materialId: matTho.id,
  type: 'xuat',
  quantity: 2,
  unitCost: 200000,
  date: '2026-12-02',
  createdAt: '2026-12-02T09:00:00.000Z',
  updatedAt: '2026-12-02T09:00:00.000Z',
  deviceId: DEV_A,
  deleted: false,
};
allMovements = [...allMovements, postInSameDay, postOutNextDay];

const snapPost = computeInventorySnapshot({
  materials: testMaterials,
  stockMovements: allMovements,
  stockAudits: allAudits,
  settings: DEFAULT_SETTINGS,
  todayISO: '2026-12-02',
});
const thoPost = snapPost.items.find((i) => i.material.id === matTho.id);
const roPost = snapPost.items.find((i) => i.material.id === matRo.id);

check(
  'Nhập 6 RO sau mốc (1+6=7 -> hết sắp hết), xuất 2 Lõi thô ngày sau (5-2=3)',
  roPost?.stockQty === 7 && roPost?.status === 'du' && thoPost?.stockQty === 3,
  `ro=${roPost?.stockQty} (${roPost?.status}), tho=${thoPost?.stockQty}`
);

// -------------------------------------------------------------------------
// 4. Tạo / sửa / xóa việc TRƯỚC mốc (kể cả nhập bù 6C.2 bật Trừ kho) KHÔNG đổi tồn
// -------------------------------------------------------------------------
console.log('\n4. Tạo / sửa / xóa việc & phiếu nhập TRƯỚC mốc KHÔNG làm đổi tồn:');
const backfillBeforeAuditJob = {
  id: 'job-backfill-old',
  apartmentId: 'apt-1',
  contactId: 'ct-1',
  status: 'da_xong',
  serviceTypes: ['thay_loi'],
  coreGroupsReplaced: ['loi_tho'],
  items: [{ materialId: matTho.id, name: matTho.name, quantity: 3, importPrice: 200000, unitPrice: 350000 }],
  executionDate: '2026-11-15',
  collectedAmount: 350000,
  totalCost: 600000,
  commissionAmount: 0,
  profit: -250000,
  isBackfill: true,
  inventoryTracked: true, // cố tình bật "Trừ kho"!
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z',
  deleted: false,
};

const deltaBackfillOld = computeJobStockDeltaMovements({
  job: backfillBeforeAuditJob,
  existingJobMovements: [],
  packages: DEFAULT_PACKAGES,
  avgCostByMaterial: snapPost.avgCostByMaterial,
  deviceId: DEV_A,
  nowISO: '2026-12-03T10:00:00.000Z',
  todayISO: '2026-12-03',
  stockAudits: allAudits,
});
check(
  'Việc nhập bù 6C.2 trước mốc bật "Trừ kho" -> blockedByAuditBaseline=true, không tạo movement',
  deltaBackfillOld.blockedByAuditBaseline === true && deltaBackfillOld.movementsToAdd.length === 0
);

// Xóa 1 việc Đã xong từ tháng 11 (từng xuất 2 lõi thô ở mv-2) -> KHÔNG được tạo movement hoàn kho làm tăng tồn!
const oldJobDeleted = {
  id: 'job-old-1',
  apartmentId: 'apt-1',
  contactId: 'ct-1',
  status: 'da_xong',
  serviceTypes: ['thay_loi'],
  coreGroupsReplaced: ['loi_tho'],
  items: [{ materialId: matTho.id, name: matTho.name, quantity: 2, importPrice: 200000, unitPrice: 350000 }],
  executionDate: '2026-11-20',
  collectedAmount: 350000,
  totalCost: 400000,
  commissionAmount: 0,
  profit: 0,
  inventoryTracked: true,
  createdAt: '2026-11-20T09:00:00.000Z',
  updatedAt: '2026-12-03T11:00:00.000Z',
  deleted: true,
};
const deltaDeleteOld = computeJobStockDeltaMovements({
  job: oldJobDeleted,
  prevJob: { ...oldJobDeleted, deleted: false },
  existingJobMovements: [baseMovements[1]],
  packages: DEFAULT_PACKAGES,
  avgCostByMaterial: snapPost.avgCostByMaterial,
  deviceId: DEV_A,
  nowISO: '2026-12-03T11:00:00.000Z',
  todayISO: '2026-12-03',
  stockAudits: allAudits,
});
check(
  'Xóa việc cũ trước mốc -> blockedByAuditBaseline=true, không hoàn kho làm sai tồn',
  deltaDeleteOld.blockedByAuditBaseline === true && deltaDeleteOld.movementsToAdd.length === 0
);

// Phiếu nhập ngày trước mốc (ví dụ 2026-11-25) thêm mới hoặc xóa mềm -> tồn hiện tại KHÔNG đổi!
const preAuditReceiptMv = {
  id: 'mv-pre-receipt',
  materialId: matTho.id,
  type: 'nhap',
  quantity: 50,
  unitCost: 200000,
  date: '2026-11-25',
  createdAt: '2026-12-03T12:00:00.000Z',
  updatedAt: '2026-12-03T12:00:00.000Z',
  deviceId: DEV_A,
  deleted: false,
};
check(
  'isDateBeforeAuditBaseline nhận diện đúng phiếu nhập ngày 2026-11-25 < 2026-12-01',
  isDateBeforeAuditBaseline('2026-11-25', audit1) === true &&
    isDateBeforeAuditBaseline('2026-12-02', audit1) === false
);
const balWithOldReceipt = computeMaterialBalanceAndAvgCost({
  material: testMaterials[0],
  materialId: matTho.id,
  movements: [...allMovements, preAuditReceiptMv],
  stockAudits: allAudits,
});
check(
  'Thêm phiếu nhập +50 ngày trước mốc -> tồn hiện tại Lõi thô vẫn giữ nguyên = 3',
  balWithOldReceipt.stockQty === 3,
  `actual=${balWithOldReceipt.stockQty}`
);

// -------------------------------------------------------------------------
// 5. Hoàn tác chỉ lần gần nhất trong vòng 7 ngày
// -------------------------------------------------------------------------
console.log('\n5. Hoàn tác chỉ lần gần nhất trong 7 ngày:');
const olderAudit = {
  ...audit1,
  id: 'audit-older-nov',
  monthKey: '2026-11',
  auditDate: '2026-11-29',
  completedAt: '2026-11-29T08:00:00.000Z',
};
const twoAudits = [olderAudit, audit1];

check(
  'Lần gần nhất (01/12) tại ngày 07/12 (6 ngày) -> ĐƯỢC hoàn tác',
  canUndoStockAudit({ audit: audit1, allAudits: twoAudits, todayISO: '2026-12-07' }).allowed === true
);
check(
  'Lần gần nhất (01/12) tại ngày 08/12 (7 ngày) -> ĐƯỢC hoàn tác',
  canUndoStockAudit({ audit: audit1, allAudits: twoAudits, todayISO: '2026-12-08' }).allowed === true
);
check(
  'Lần gần nhất (01/12) tại ngày 09/12 (8 ngày > 7 ngày) -> CHẶN hoàn tác',
  canUndoStockAudit({ audit: audit1, allAudits: twoAudits, todayISO: '2026-12-09' }).allowed === false
);
check(
  'Lần cũ hơn (29/11 dù mới cách 3 ngày) -> CHẶN vì không phải lần gần nhất',
  canUndoStockAudit({ audit: olderAudit, allAudits: twoAudits, todayISO: '2026-12-02' }).allowed === false
);

// Mô phỏng hoàn tác audit1 (xóa mềm audit1 và các movement kiem-ke gắn SESSION_1)
const auditsAfterUndo = [{ ...audit1, deleted: true }];
const movsAfterUndo = allMovements.map((m) =>
  m.auditId === SESSION_1 ? { ...m, deleted: true } : m
);
const balThoAfterUndo = computeMaterialBalanceAndAvgCost({
  material: testMaterials[0],
  materialId: matTho.id,
  movements: movsAfterUndo,
  stockAudits: auditsAfterUndo,
});
// Trước kiểm kho: +10 -2 (tháng 11) -1 (máy B) -2 (ngày 02/12) = 5
check(
  'Sau hoàn tác kiểm kho, tồn Lõi thô tự quay về sổ cũ = 5 (10 - 2 - 1 - 2)',
  balThoAfterUndo.stockQty === 5,
  `actual=${balThoAfterUndo.stockQty}`
);

// -------------------------------------------------------------------------
// 6. Nhắc kiểm kho đầu tháng hiện/ẩn/hoãn đúng
// -------------------------------------------------------------------------
console.log('\n6. Nhắc kiểm kho đầu tháng & lần đầu chưa có mốc:');
const remNoBaseline = evaluateMonthlyAuditReminder({
  stockAudits: [],
  settings: { auditRemindDay: 1 },
  todayISO: '2026-12-15',
});
check(
  'Chưa có mốc nào -> hiện ngay "Chưa có mốc kiểm kho – tồn kho đang theo file Excel cũ"',
  remNoBaseline.show === true &&
    remNoBaseline.kind === 'no_baseline' &&
    remNoBaseline.title.includes('Chưa có mốc kiểm kho'),
  remNoBaseline.title
);

const remDay1Due = evaluateMonthlyAuditReminder({
  stockAudits: [olderAudit], // mới có mốc tháng 11
  settings: { auditRemindDay: 1 },
  todayISO: '2026-12-01',
});
check(
  'Đã có mốc tháng 11, ngày 01/12 (auditRemindDay=1) -> hiện "Đến kỳ kiểm kho tháng 12"',
  remDay1Due.show === true &&
    remDay1Due.kind === 'monthly_due' &&
    remDay1Due.title === 'Đến kỳ kiểm kho tháng 12',
  remDay1Due.title
);

const remBeforeCustomDay = evaluateMonthlyAuditReminder({
  stockAudits: [olderAudit],
  settings: { auditRemindDay: 5 },
  todayISO: '2026-12-03',
});
const remOnCustomDay = evaluateMonthlyAuditReminder({
  stockAudits: [olderAudit],
  settings: { auditRemindDay: 5 },
  todayISO: '2026-12-05',
});
check(
  'Chỉnh ngày nhắc = 5: ngày 3 ẩn, ngày 5 hiện',
  remBeforeCustomDay.show === false && remOnCustomDay.show === true
);

const remSnoozedToday = evaluateMonthlyAuditReminder({
  stockAudits: [olderAudit],
  settings: { auditRemindDay: 1, auditSnoozedUntil: '2026-12-02' },
  todayISO: '2026-12-01',
});
const remAfterSnooze = evaluateMonthlyAuditReminder({
  stockAudits: [olderAudit],
  settings: { auditRemindDay: 1, auditSnoozedUntil: '2026-12-02' },
  todayISO: '2026-12-02',
});
check(
  'Hoãn 1 ngày: hôm nay ẩn, ngày mai tự hiện lại',
  remSnoozedToday.show === false && remAfterSnooze.show === true
);

const remCompletedMonth = evaluateMonthlyAuditReminder({
  stockAudits: [audit1],
  settings: { auditRemindDay: 1 },
  todayISO: '2026-12-05',
});
check(
  'Đã hoàn tất kiểm kho tháng 12 -> ẩn nhắc trong tháng 12',
  remCompletedMonth.show === false
);

// Bản tin sáng tích hợp auditReminder và tồn mới
const briefing = computeMorningBriefing({
  todayISO: '2026-12-01',
  apartments: [],
  machines: [],
  contacts: [],
  jobs: [],
  materials: testMaterials,
  packages: DEFAULT_PACKAGES,
  stockMovements: allMovements.slice(0, allMovements.length - 2), // ngay sau kiểm kho (RO=1)
  stockAudits: allAudits,
  inventory: [],
  referrers: [],
  reminderCycles: [],
  settings: DEFAULT_SETTINGS,
});
check(
  'Bản tin sáng dùng tồn sau kiểm kho (lowStockCount=1 cho RO) và ẩn nhắc khi tháng 12 đã kiểm',
  briefing.lowStockCount === 1 && briefing.auditReminder.show === false,
  `low=${briefing.lowStockCount}, show=${briefing.auditReminder.show}`
);

// -------------------------------------------------------------------------
// 7. Báo cáo Hao hụt theo tháng, Xuất danh sách đếm & Xuất Excel sheet "Kiểm kho"
// -------------------------------------------------------------------------
console.log('\n7. Báo cáo Hao hụt theo tháng, Danh sách đếm & Excel sheet Kiểm kho:');
const monthlyRep = computeMonthlyInventoryReport({
  monthKey: '2026-12',
  materials: testMaterials,
  stockMovements: allMovements,
  stockAudits: allAudits,
});
check(
  'Báo cáo tháng 12 tính đúng Hao hụt theo tháng = 1.800.000đ (6 món thiếu)',
  monthlyRep.monthAuditCount === 1 &&
    monthlyRep.monthlyShortageQty === 6 &&
    monthlyRep.monthlyShortageValue === 1800000,
  `val=${monthlyRep.monthlyShortageValue}`
);

const countSheetText = buildAuditCountSheetText({
  snapshot: snapAfterAudit,
  auditDate: '2026-12-01',
});
check(
  'Xuất danh sách đếm dạng chữ có tiêu đề, nhóm vật tư và đơn vị rõ ràng',
  countSheetText.includes('PHIẾU ĐẾM KIỂM KHO') && countSheetText.includes('[bộ]'),
  countSheetText.slice(0, 120)
);

const fullWb = buildFullExportWorkbook({
  apartments: [],
  contacts: [],
  machines: [],
  jobs: [],
  referrers: [],
  materials: testMaterials,
  packages: DEFAULT_PACKAGES,
  templates: [],
  notebook: [],
  stockMovements: allMovements,
  stockAudits: allAudits,
  todayISO: '2026-12-02',
});
const auditSheet = fullWb.Sheets['Kiểm kho'];
const auditSheetRows = auditSheet ? XLSX.utils.sheet_to_json(auditSheet) : [];
check(
  'Xuất Excel đầy đủ có sheet "Kiểm kho" với đủ 3 dòng chi tiết vật tư của lần kiểm kho',
  Boolean(auditSheet) && auditSheetRows.length === 3,
  `sheets=${fullWb.SheetNames.join(', ')}, rows=${auditSheetRows.length}`
);

// -------------------------------------------------------------------------
// 8. Khóa phiên 1 máy, Đồng bộ 2 máy không trùng & Schema Dexie v14 / Sync v5
// -------------------------------------------------------------------------
console.log('\n8. Khóa phiên 1 máy, đồng bộ 2 máy không trùng & Schema:');
const activeLock = {
  sessionId: SESSION_1,
  deviceId: DEV_A,
  deviceName: 'Samsung S20 FE',
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
check(
  'Máy B mở kiểm kho khi máy A đang giữ khóa -> báo khóa; chính máy A thì không bị khóa',
  isAuditLockedByOtherDevice({ lock: activeLock, localDeviceId: DEV_B }).locked === true &&
    isAuditLockedByOtherDevice({ lock: activeLock, localDeviceId: DEV_A }).locked === false
);

// Đồng bộ 2 máy: Máy A có audit1 + auditMovements1 + auditRemindDay=5; Máy B trống -> merge 2 chiều không trùng
const emptyTables = () => ({
  apartments: [],
  machines: [],
  contacts: [],
  jobs: [],
  jobPhotos: [],
  materials: testMaterials,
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
});

const snapFromA = buildDeviceSnapshot({
  deviceId: DEV_A,
  deviceName: 'Samsung S20 FE',
  dataset: {
    ...emptyTables(),
    stockMovements: allMovements,
    stockAudits: allAudits,
  },
  settings: {
    ...DEFAULT_SETTINGS,
    auditRemindDay: 5,
    activeAuditLock: activeLock,
    sharedSettingsUpdatedAt: '2026-12-01T08:25:00.000Z',
    sharedSettingsDeviceId: DEV_A,
  },
});

const mergeIntoB = mergeAllRemoteSnapshots({
  localDataset: emptyTables(),
  localSettings: { ...DEFAULT_SETTINGS, deviceId: DEV_B },
  localDeviceName: 'iPhone 13',
  remoteSnapshots: [snapFromA],
});
// Đồng bộ lặp lại lần 2 -> KHÔNG nhân đôi bản ghi nào!
const mergeIntoBAgain = mergeAllRemoteSnapshots({
  localDataset: mergeIntoB.mergedDataset,
  localSettings: mergeIntoB.mergedSettings,
  localDeviceName: 'iPhone 13',
  remoteSnapshots: [snapFromA],
});
check(
  'Đồng bộ 2 máy nhận đủ stockAudits, kiem-ke movements, auditRemindDay=5, activeAuditLock & lặp lại không trùng',
  (mergeIntoB.mergedDataset.stockAudits?.length ?? 0) === 1 &&
    mergeIntoB.mergedDataset.stockMovements.filter((m) => m.type === 'kiem-ke').length === 2 &&
    mergeIntoB.mergedSettings.auditRemindDay === 5 &&
    mergeIntoB.mergedSettings.activeAuditLock?.deviceId === DEV_A &&
    mergeIntoBAgain.totalPulled === 0 &&
    (mergeIntoBAgain.mergedDataset.stockAudits?.length ?? 0) === 1,
  `audits=${mergeIntoB.mergedDataset.stockAudits?.length}, pulledAgain=${mergeIntoBAgain.totalPulled}`
);

// Kiểm tra schema Dexie v14 & CURRENT_SYNC_SCHEMA_VERSION khớp chính xác fixture chuẩn
const dbSrc = fs.readFileSync(path.resolve('src/db/database.ts'), 'utf8');
const syncedBlock = dbSrc.match(/export const SYNCED_TABLE_NAMES = \[([\s\S]*?)\] as const;/)?.[1] || '';
check(
  `Dexie v14 có stockAudits (đồng bộ), stockAuditDrafts (KHÔNG đồng bộ), CURRENT_SYNC_SCHEMA_VERSION === ${SCHEMA_FIXTURE.syncSchemaVersion}`,
  dbSrc.includes('this.version(14).stores') &&
    syncedBlock.includes("'stockAudits'") &&
    !syncedBlock.includes('stockAuditDrafts') &&
    CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
  `schemaVer=${CURRENT_SYNC_SCHEMA_VERSION}`
);

// -------------------------------------------------------------------------
// 9. Đối chiếu file Excel thật 92 việc lệch 0đ
// -------------------------------------------------------------------------
console.log('\n9. Kiểm tra file Excel thật (92 việc lệch 0đ):');
const excelFiles = fs.readdirSync(process.cwd()).filter((f) => f.endsWith('.xlsx'));
if (excelFiles.length > 0) {
  const wbReal = XLSX.read(fs.readFileSync(excelFiles[0]), { type: 'buffer' });
  const parsed = parseExcelWorkbook(wbReal, DEFAULT_MATERIALS, DEFAULT_PACKAGES);
  const doneJobs = parsed.jobs.filter((j) => j.status === 'da_xong');
  const sumRev = doneJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0);
  const sumCost = doneJobs.reduce((s, j) => s + (j.totalCost || 0), 0);
  const sumComm = doneJobs.reduce((s, j) => s + (j.commissionAmount || 0), 0);
  const sumProfit = doneJobs.reduce((s, j) => s + (j.profit || 0), 0);
  check(
    `Import file Excel thật đúng 92 việc Đã xong và công thức lợi nhuận lệch 0đ (${excelFiles[0]})`,
    doneJobs.length === 92 && sumRev - sumCost - sumComm === sumProfit,
    `doneJobs=${doneJobs.length}, total=${parsed.jobs.length}, diff=${sumRev - sumCost - sumComm - sumProfit}`
  );
} else {
  console.log('  [SKIP] Không thấy file .xlsx mẫu trong thư mục gốc.');
}

// -------------------------------------------------------------------------
// 10. VÁ 6C.3: MỐC KIỂM KHO BAN ĐẦU KHÔNG TÍNH HAO HỤT & KHÔNG GỬI AI
// -------------------------------------------------------------------------
console.log('\n10. Vá 6C.3 — Mốc kiểm kho ban đầu không tính hao hụt:');
{
  const initialBuilt = buildFinalizedAuditRecords({
    sessionId: '44444444-4444-4444-8444-444444444441',
    auditDate: '2026-12-01',
    startedAt,
    completedAt,
    deviceId: DEV_A,
    deviceName: 'Samsung S20 FE',
    preview: preview1,
    uncountedKeptAppQty: true,
    isInitialBaseline: true,
  });

  check(
    'buildFinalizedAuditRecords gắn cờ isInitialBaseline=true khi người dùng chọn mốc ban đầu',
    initialBuilt.audit.isInitialBaseline === true,
    `isInitialBaseline=${initialBuilt.audit.isInitialBaseline}`
  );

  // Vẫn làm mốc chuẩn tính tồn bình thường
  const snapWithInitial = computeInventorySnapshot({
    materials: testMaterials,
    stockMovements: [...movementsDuringAudit, ...initialBuilt.movements],
    stockAudits: [initialBuilt.audit],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-01',
  });
  const thoInit = snapWithInitial.items.find((i) => i.material.id === matTho.id);
  const roInit = snapWithInitial.items.find((i) => i.material.id === matRo.id);
  check(
    'Mốc ban đầu vẫn làm mốc chuẩn tính tồn bình thường (Lõi thô=5, RO=1)',
    thoInit?.stockQty === 5 && roInit?.stockQty === 1,
    `tho=${thoInit?.stockQty}, ro=${roInit?.stockQty}`
  );

  // KHÔNG cộng vào Hao hụt theo tháng
  const repInitialOnly = computeMonthlyInventoryReport({
    monthKey: '2026-12',
    materials: testMaterials,
    stockMovements: [...movementsDuringAudit, ...initialBuilt.movements],
    stockAudits: [initialBuilt.audit],
  });
  check(
    'Mốc ban đầu KHÔNG cộng vào Hao hụt theo tháng (monthlyShortageValue=0, monthlyShortageQty=0, monthInitialBaselineCount=1)',
    repInitialOnly.monthlyShortageValue === 0 &&
      repInitialOnly.monthlyShortageQty === 0 &&
      repInitialOnly.monthAuditCount === 0 &&
      repInitialOnly.monthInitialBaselineCount === 1,
    `shortageVal=${repInitialOnly.monthlyShortageValue}, shortageQty=${repInitialOnly.monthlyShortageQty}, auditCount=${repInitialOnly.monthAuditCount}, initCount=${repInitialOnly.monthInitialBaselineCount}`
  );

  // KHÔNG gửi số liệu hao hụt của mốc ban đầu vào AI nhận xét kho
  const aiLineInitialOnly =
    typeof inventoryEngineMod.buildInventoryAiShortageLine === 'function'
      ? inventoryEngineMod.buildInventoryAiShortageLine(repInitialOnly)
      : 'MISSING_HELPER';
  check(
    'Tháng chỉ có Mốc ban đầu -> không gửi dòng hao hụt vào AI nhận xét kho',
    aiLineInitialOnly === '',
    `aiLine=${JSON.stringify(aiLineInitialOnly)}`
  );

  // Lần kiểm kho thứ 2 (không phải mốc ban đầu) VẪN tính hao hụt bình thường & gửi vào AI!
  const secondAudit = {
    ...audit1,
    id: '44444444-4444-4444-8444-444444444442',
    monthKey: '2026-12',
    auditDate: '2026-12-20',
    completedAt: '2026-12-20T09:00:00.000Z',
    isInitialBaseline: false,
    totalShortageQty: 1,
    totalShortageValue: 200000,
    totalSurplusQty: 0,
    totalSurplusValue: 0,
  };
  const repWithSecond = computeMonthlyInventoryReport({
    monthKey: '2026-12',
    materials: testMaterials,
    stockMovements: [...movementsDuringAudit, ...initialBuilt.movements],
    stockAudits: [initialBuilt.audit, secondAudit],
  });
  const aiLineWithSecond =
    typeof inventoryEngineMod.buildInventoryAiShortageLine === 'function'
      ? inventoryEngineMod.buildInventoryAiShortageLine(repWithSecond)
      : '';
  check(
    'Lần kiểm kho sau (không phải mốc ban đầu) tính hao hụt bình thường (200.000đ) và gửi AI',
    repWithSecond.monthlyShortageQty === 1 &&
      repWithSecond.monthlyShortageValue === 200000 &&
      repWithSecond.monthAuditCount === 1 &&
      repWithSecond.monthInitialBaselineCount === 1 &&
      aiLineWithSecond.includes('200.000'),
    `val=${repWithSecond.monthlyShortageValue}, aiLine=${JSON.stringify(aiLineWithSecond)}`
  );
}

console.log(`\n=== KẾT QUẢ CHẶNG 6C.3: ${passed} ĐẠT / ${failed} THẤT BẠI ===`);
if (failed > 0) process.exit(1);
