import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import {
  addMonthsISO,
  computeTodayDashboard,
  diffDaysISO,
  evaluateMachineCoreDue,
  makeReminderCycleId,
} from '../src/utils/dueEngine.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { DEFAULT_MATERIALS, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// ======================================================
// 1. UNIT TESTS CHO dueEngine.ts
// ======================================================
console.log('--- Chạy unit test cho dueEngine.ts ---');

assert.equal(addMonthsISO('2025-01-31', 1), '2025-02-28', 'Clamp ngày cuối tháng 2');
assert.equal(addMonthsISO('2025-03-15', 9), '2025-12-15', 'Cộng 9 tháng');
assert.equal(diffDaysISO('2026-01-01', '2026-01-04'), 3, 'Chênh lệch 3 ngày');

const sampleMachine = {
  id: 'm1',
  apartmentId: 'a1',
  brand: 'Karofi',
  model: 'U95',
  purchaseDate: { isoDate: '2024-01-01', precision: 'exact' },
  externalLastReplaced: {
    loi_tho: { isoDate: '2025-06-01', precision: 'month', label: '06/2025' },
  },
  createdAt: '2025-01-01',
  updatedAt: '2025-01-01',
};

// Ưu tiên mốc: job > external > purchase
const evalWithJob = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [
    {
      id: 'j1',
      apartmentId: 'a1',
      machineId: 'm1',
      contactId: 'c1',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 90000,
      totalRefPrice: 150000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 210000,
      status: 'da_xong',
      executionDate: '2026-03-01',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-03-01',
      updatedAt: '2026-03-01',
    },
  ],
  settings: DEFAULT_SETTINGS,
  today: '2026-12-10',
});
assert.equal(evalWithJob.baseSource, 'job');
assert.equal(evalWithJob.isEstimated, false);
assert.equal(evalWithJob.dueDate, '2026-12-01');
assert.equal(evalWithJob.bucket, 'qua_han');
assert.equal(evalWithJob.overdueDays, 9);

// Không có job -> lấy external
const evalExt = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-05',
});
assert.equal(evalExt.baseSource, 'external');
assert.equal(evalExt.isEstimated, true);
assert.equal(evalExt.dueDate, '2026-03-01');

// Không có job & external -> lấy purchaseDate cho RO (24 tháng)
const evalPurchase = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_ro',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2025-12-27',
});
assert.equal(evalPurchase.baseSource, 'purchase');
assert.equal(evalPurchase.isEstimated, true);
assert.equal(evalPurchase.dueDate, '2026-01-01');
assert.equal(evalPurchase.bucket, 'trong_7_ngay');

// Quy trình nhắc 2 lần: Ngày 0 nhắc lần 1 -> ngày 1 ẩn -> ngày 3 hiện "Nhắc lần 2" -> ngày 7 tự dừng
const cycleId = makeReminderCycleId('m1', 'loi_tho');
const cycleDay0 = {
  id: cycleId,
  machineId: 'm1',
  apartmentId: 'a1',
  coreGroup: 'loi_tho',
  forDueDate: '2026-03-01',
  remindCount: 1,
  firstRemindedAt: '2026-03-05',
  lastRemindedAt: '2026-03-05',
  updatedAt: '2026-03-05',
};

const day1 = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-06',
  cycle: cycleDay0,
});
assert.equal(day1.stage, 'da_nhac_1', 'Sau 1 ngày phải đang ẩn (da_nhac_1)');

const day3 = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-08',
  cycle: cycleDay0,
});
assert.equal(day3.stage, 'can_nhac_2', 'Đủ 3 ngày phải hiện Nhắc lần 2');

const day7 = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-12',
  cycle: { ...cycleDay0, remindCount: 2, lastRemindedAt: '2026-03-08' },
});
assert.equal(day7.stage, 'da_dung', 'Đủ 7 ngày từ lần 1 phải tự dừng');
assert.equal(day7.stoppedReason, 'khong_phan_hoi');

// Hoãn nhắc 1 tuần
const snoozed = evaluateMachineCoreDue({
  machine: sampleMachine,
  coreGroup: 'loi_tho',
  machineJobs: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-08',
  cycle: { ...cycleDay0, remindCount: 0, snoozedUntil: '2026-03-15' },
});
assert.equal(snoozed.stage, 'hoan');

// Căn khách thuê đến hạn RO -> vào mục Cần liên hệ chủ nhà
const dashTenant = computeTodayDashboard({
  apartments: [
    {
      id: 'a1',
      project: 'Rivana',
      unitCode: 'A2.10.01',
      normalizedUnitCode: 'A2.10.01',
      detailAddress: 'A2.10.01',
      currentTenantContactId: 'ct_tenant',
      ownerContactId: 'ct_owner',
      occupancyHistory: [],
      createdAt: '2025-01-01',
      updatedAt: '2025-01-01',
    },
  ],
  machines: [sampleMachine],
  contacts: [
    { id: 'ct_tenant', name: 'Anh Thuê', source: 'zalo_chua_ro', role: 'khach_thue', createdAt: '', updatedAt: '' },
    { id: 'ct_owner', name: 'Chị Chủ', source: 'zalo_chua_ro', role: 'chu_nha', createdAt: '', updatedAt: '' },
  ],
  jobs: [],
  reminderCycles: [],
  settings: DEFAULT_SETTINGS,
  today: '2026-03-10',
});
assert.equal(dashTenant.needOwnerContactItems.length, 2, 'RO + Cụm chức năng căn khách thuê vào Cần liên hệ chủ nhà');
assert.equal(dashTenant.needOwnerContactItems[0].contact?.id, 'ct_owner', 'Ưu tiên hiện liên hệ Chủ nhà');
assert.equal(dashTenant.overdueItems.length, 1, 'Lõi thô căn khách thuê vẫn ở mục Quá hạn thường');

console.log('✓ Tất cả unit test dueEngine.ts ĐẠT 100%!');

// ======================================================
// 2. CHẠY THỰC TẾ TRÊN FILE EXCEL THẬT
// ======================================================
const excelPath = path.join(rootDir, 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
if (fs.existsSync(excelPath)) {
  const buf = fs.readFileSync(excelPath);
  const wb = XLSX.read(buf, { type: 'buffer', cellFormula: true, cellDates: false });
  const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

  // Chạy cho ngày hôm nay (theo đồng hồ máy) VÀ cả mốc đầu 2026 tham khảo nếu cần
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const dash = computeTodayDashboard({
    apartments: parsed.apartments,
    machines: parsed.machines,
    contacts: parsed.contacts,
    jobs: parsed.jobs,
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
    today: todayStr,
  });

  console.log(`\n=== KẾT QUẢ TÍNH HẠN TỪ DỮ LIỆU EXCEL THẬT (ngày ${todayStr}) ===`);
  console.log(`- Máy Quá hạn             : ${dash.summary.overdueMachineCount} máy (${dash.overdueItems.length} nhóm lõi)`);
  console.log(`- Máy Đến hạn trong 7 ngày: ${dash.summary.due7MachineCount} máy (${dash.due7Items.length} nhóm lõi)`);
  console.log(`- Máy Đến hạn trong 30 ngày: ${dash.summary.due30MachineCount} máy (${dash.due30Items.length} nhóm lõi)`);
  console.log(`- Cần liên hệ chủ nhà     : ${dash.summary.needOwnerMachineCount} máy (${dash.needOwnerContactItems.length} nhóm lõi)`);
  console.log(`- Máy thiếu mốc RO/CN     : ${dash.summary.missingMilestoneMachineCount} máy`);
  console.log(`- Lịch thi công (Hẹn)     : Hôm nay ${dash.scheduledToday.length} | Ngày mai ${dash.scheduledTomorrow.length} | Khác ${dash.scheduledOther.length}`);
  console.log(`- Đang đợi phản hồi       : ${dash.waitingFeedbackJobs.length} việc`);
}
