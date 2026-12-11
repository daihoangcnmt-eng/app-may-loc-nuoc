import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { DEFAULT_MATERIALS, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import {
  filterMachineModelPresets,
  findMachineModelPreset,
  formatMachineDisplayName,
  isMachineIncompleteForForm,
  isMachineMissingBrandOrType,
  MACHINE_MODEL_PRESETS,
} from '../src/data/machinePresets.ts';
import {
  cleanResolvedReviewFlags,
  computeReviewSummary,
} from '../src/utils/reviewEngine.ts';
import {
  buildApproxDate,
  buildMergedApartmentPlan,
  evaluateApartmentCores,
  formatApproxDateVN,
  matchesApartmentSearch,
} from '../src/utils/apartmentLogic.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const excelPath = path.join(rootDir, 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');

// 1. Kiểm thử computeReviewSummary trên dữ liệu Excel thật
const buf = fs.readFileSync(excelPath);
const wb = XLSX.read(buf, { type: 'buffer', cellFormula: true, cellDates: false });
const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

const summary = computeReviewSummary({
  apartments: parsed.apartments,
  machines: parsed.machines,
  contacts: parsed.contacts,
  jobs: parsed.jobs,
  mergeCandidates: parsed.mergeCandidates,
});

assert.equal(summary.mergeGroups.length, parsed.reviewBreakdown.nghi_trung_can, 'Số nhóm trùng khớp 100%');
assert.equal(summary.mergeGroups.length, 6, 'Phải phát hiện đúng 6 nhóm nghi trùng từ Excel thật');
assert.equal(summary.flaggedJobsByCategory.thieu_stt.length, parsed.reviewBreakdown.thieu_stt);
assert.equal(summary.flaggedJobsByCategory.ngay_bat_thuong.length, parsed.reviewBreakdown.ngay_bat_thuong);
assert.equal(summary.flaggedJobsByCategory.xong_thieu_loi.length, parsed.reviewBreakdown.xong_thieu_loi);
assert.equal(summary.flaggedJobsByCategory.thieu_gia_nhap.length, parsed.reviewBreakdown.thieu_gia_nhap);
assert.equal(summary.flaggedJobsByCategory.bao_gia_dang_chu.length, parsed.reviewBreakdown.bao_gia_dang_chu);
assert.equal(summary.flaggedJobsByCategory.chua_xong_co_tien.length, parsed.reviewBreakdown.chua_xong_co_tien);
assert.equal(summary.flaggedJobsByCategory.true_thieu_hoa_hong.length, parsed.reviewBreakdown.true_thieu_hoa_hong);
assert.equal(summary.flaggedJobsByCategory.nghi_nguoi_gioi_thieu.length, parsed.reviewBreakdown.nghi_nguoi_gioi_thieu);
assert.equal(summary.gradualCounts.canChuaRoVaiTro, parsed.reviewBreakdown.can_chua_ro_vai_tro);
assert.equal(summary.gradualCounts.khachThieuSdt, parsed.reviewBreakdown.khach_thieu_sdt);
assert.equal(summary.gradualCounts.mayThieuMocRoCn, parsed.reviewBreakdown.may_thieu_moc_ro_cn);
assert.ok(summary.gradualCounts.mayThieuHangLoai > 0, 'Máy từ Excel thiếu hãng/loại phải được đếm vào Bổ sung dần');

// Kiểm thử preset 27 model & formatMachineDisplayName
assert.equal(MACHINE_MODEL_PRESETS.length, 27, 'Phải có đủ 27 model gợi ý');
const u95 = findMachineModelPreset('KAQ-U95 PRO');
assert.ok(u95, 'Phải tìm thấy KAQ-U95 PRO');
assert.equal(u95.brand, 'Karofi');
assert.equal(u95.machineType, 'ro_de_gam');
assert.equal(
  formatMachineDisplayName({ brand: u95.brand, model: u95.model, machineType: u95.machineType }),
  'Karofi KAQ-U95 PRO – RO để gầm'
);
assert.equal(isMachineIncompleteForForm({ brand: 'Chưa rõ hãng', model: '', machineType: undefined }), true);
assert.equal(isMachineIncompleteForForm({ brand: 'Karofi', model: 'KAQ-U95 PRO', machineType: 'ro_de_gam' }), false);
assert.equal(isMachineMissingBrandOrType({ brand: 'Karofi', model: '', machineType: undefined }), true);
assert.equal(isMachineMissingBrandOrType({ brand: 'Karofi', model: '', machineType: 'ro_de_gam' }), false);
assert.ok(filterMachineModelPresets('u95').some((p) => p.model === 'KAQ-U95 PRO'));

const expectedUrgentTotal =
  6 +
  parsed.reviewBreakdown.thieu_stt +
  parsed.reviewBreakdown.ngay_bat_thuong +
  parsed.reviewBreakdown.xong_thieu_loi +
  parsed.reviewBreakdown.thieu_gia_nhap +
  parsed.reviewBreakdown.bao_gia_dang_chu +
  parsed.reviewBreakdown.chua_xong_co_tien +
  parsed.reviewBreakdown.true_thieu_hoa_hong +
  parsed.reviewBreakdown.nghi_nguoi_gioi_thieu;
assert.equal(summary.urgentTotalCount, expectedUrgentTotal, 'Tổng số huy hiệu Cần sửa ngay khớp 100%');

// 2. Kiểm thử đánh dấu "Không phải trùng" không hiện lại
const dismissedCandidate = { ...parsed.mergeCandidates[0], resolved: true, resolution: 'not_duplicate' };
const summaryAfterDismiss = computeReviewSummary({
  apartments: parsed.apartments,
  machines: parsed.machines,
  contacts: parsed.contacts,
  jobs: parsed.jobs,
  mergeCandidates: [dismissedCandidate, ...parsed.mergeCandidates.slice(1)],
});
assert.equal(summaryAfterDismiss.mergeGroups.length, 5, 'Nhóm đã đánh dấu không phải trùng sẽ không hỏi lại');

// 3. Kiểm thử gộp 2 căn trùng (nhóm đầu tiên từ Excel thật)
const firstGroup = summary.mergeGroups[0];
const [keepApt, removeApt] = firstGroup.apartments;
const beforeKeepJobs = parsed.jobs.filter((j) => j.apartmentId === keepApt.id).length;
const beforeRemoveJobs = parsed.jobs.filter((j) => j.apartmentId === removeApt.id).length;

const mergePlan = buildMergedApartmentPlan({
  keepApt,
  removeApts: [removeApt],
  allMachines: parsed.machines,
  allJobs: parsed.jobs,
  allReminderCycles: [],
  preferredUnitCode: firstGroup.normalizedKey,
  nowISO: '2026-12-12T00:00:00.000Z',
});

assert.equal(mergePlan.updatedKeepApt.unitCode, firstGroup.normalizedKey);
assert.equal(mergePlan.updatedKeepApt.normalizedUnitCode, firstGroup.normalizedKey);
assert.equal(mergePlan.apartmentIdsToDelete.length, 1);
assert.equal(mergePlan.apartmentIdsToDelete[0], removeApt.id);
assert.equal(mergePlan.jobsToPut.length, beforeRemoveJobs, 'Mọi việc từ căn bị gộp được chuyển sang căn giữ');
assert.ok(mergePlan.jobsToPut.every((j) => j.apartmentId === keepApt.id));
assert.ok(beforeKeepJobs + mergePlan.jobsToPut.length >= 2, 'Sau gộp căn giữ gom đủ toàn bộ việc');

// 4. Kiểm thử tìm kiếm căn hộ chuẩn hóa mã căn, không dấu, SĐT, Zalo
const sampleApt = {
  id: 'apt_1',
  project: 'Rivana',
  unitCode: 'a2,23,08',
  normalizedUnitCode: 'A2.23.08',
  detailAddress: 'a2,23,08',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};
const sampleContacts = [
  {
    id: 'ct_1',
    name: 'Chị Trúc',
    phone: '0983700089',
    zaloName: 'Truc Rivana',
    source: 'khac',
    role: 'chu_nha',
    createdAt: '',
    updatedAt: '',
  },
];
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: 'a22308' }), true);
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: 'A2 23 08' }), true);
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: 'truc' }), true);
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: '+84 983.700.089' }), true);
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: 'rivana' }), true);
assert.equal(matchesApartmentSearch({ apartment: sampleApt, contacts: sampleContacts, query: 'B0915' }), false);

// 5. Kiểm thử mốc thay lõi ước tính (Tháng/Năm, Chỉ Năm, Ngày cụ thể)
const mApprox = buildApproxDate({ precision: 'month', month: 5, year: 2025 });
assert.equal(mApprox?.isoDate, '2025-05-15');
assert.equal(formatApproxDateVN(mApprox), '05/2025');

const yApprox = buildApproxDate({ precision: 'year', year: 2024 });
assert.equal(yApprox?.isoDate, '2024-07-01');
assert.equal(formatApproxDateVN(yApprox), 'Năm 2024');

const evalSummary = evaluateApartmentCores({
  machines: [
    {
      id: 'm1',
      apartmentId: 'apt_1',
      brand: 'Karofi',
      model: 'KAD-D66',
      purchaseDate: yApprox,
      externalLastReplaced: { loi_tho: mApprox },
      createdAt: '',
      updatedAt: '',
    },
  ],
  jobsByMachine: new Map(),
  cycleById: new Map(),
  settings: DEFAULT_SETTINGS,
  today: '2026-12-12',
});
assert.equal(evalSummary.worstBucket, 'qua_han');
assert.equal(evalSummary.isDue, true);

// 6. Kiểm thử tự động gỡ cờ ReviewFlag khi sửa xong
const fixedJob = {
  ...parsed.jobs.find((j) => j.reviewFlags?.includes('thieu_stt')),
  stt: 199,
};
const remFlags = cleanResolvedReviewFlags(fixedJob);
assert.ok(!remFlags?.includes('thieu_stt'), 'Cờ thieu_stt phải tự động biến mất sau khi nhập STT');

console.log('====================================================');
console.log('TẤT CẢ KIỂM THỬ CHẶNG 4A ĐỀU ĐẠT 100%!');
console.log(`- Số nhóm trùng phát hiện: ${summary.mergeGroups.length}`);
console.log(`- Tổng mục Cần sửa ngay (huy hiệu tab Thêm): ${summary.urgentTotalCount}`);
console.log(`- Tổng mục Bổ sung dần (chỉ hiện số tổng): ${summary.gradualCounts.total}`);
console.log('====================================================');
