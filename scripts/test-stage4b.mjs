import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
} from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  classifyNewVsReturningDoneJobs,
  computeCommissionAmount,
  computePeriodStats,
  computeYearly12MonthsSeries,
  getJobMonthKey,
  getJobStatsDate,
  shiftMonthKey,
  summarizeReferrers,
} from '../src/utils/statsEngine.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

// =========================================================================
// 1. KIỂM THỬ TÍNH HOA HỒNG (mặc định cố định / mặc định % / riêng cố định / riêng %)
// =========================================================================
test('1. Tính hoa hồng mặc định (45.000đ hoặc 15% giá thu) và mức riêng từng người giới thiệu', () => {
  const fixedSettings = {
    commissionMode: 'fixed',
    commissionFixedDefault: 45000,
    commissionPercentDefault: 15,
  };
  const percentSettings = {
    commissionMode: 'percent',
    commissionFixedDefault: 45000,
    commissionPercentDefault: 15,
  };

  // Không có người giới thiệu -> 0đ
  assert.equal(
    computeCommissionAmount({ referrer: undefined, collectedAmount: 300000, settings: fixedSettings }),
    0
  );

  // Mặc định cố định: 45.000đ bất kể giá thu
  const refDefault = { customCommissionType: 'default' };
  assert.equal(
    computeCommissionAmount({ referrer: refDefault, collectedAmount: 300000, settings: fixedSettings }),
    45000
  );
  assert.equal(
    computeCommissionAmount({ referrer: refDefault, collectedAmount: 1800000, settings: fixedSettings }),
    45000
  );

  // Mặc định theo %: 15% giá thu
  assert.equal(
    computeCommissionAmount({ referrer: refDefault, collectedAmount: 300000, settings: percentSettings }),
    45000
  );
  assert.equal(
    computeCommissionAmount({ referrer: refDefault, collectedAmount: 1800000, settings: percentSettings }),
    270000
  );

  // Mức riêng cố định (ưu tiên hơn Cài đặt mặc định)
  const refFixed = { customCommissionType: 'fixed', customCommissionValue: 80000 };
  assert.equal(
    computeCommissionAmount({ referrer: refFixed, collectedAmount: 1800000, settings: percentSettings }),
    80000
  );

  // Mức riêng theo % (ưu tiên hơn Cài đặt mặc định)
  const refPercent = { customCommissionType: 'percent', customCommissionValue: 10 };
  assert.equal(
    computeCommissionAmount({ referrer: refPercent, collectedAmount: 1600000, settings: fixedSettings }),
    160000
  );
});

// =========================================================================
// 2. GOM THÁNG THEO NGÀY THI CÔNG (TRỐNG LẤY NGÀY LIÊN HỆ) & CHỈ TÍNH VIỆC ĐÃ XONG
// =========================================================================
test('2. Gom tháng ưu tiên Ngày thi công, trống lấy Ngày liên hệ; CHỈ tính việc Đã xong', () => {
  assert.equal(
    getJobStatsDate({ executionDate: '2026-08-02', contactDate: '2026-07-30', createdAt: '2026-07-30T00:00:00Z' }),
    '2026-08-02'
  );
  assert.equal(
    getJobMonthKey({ executionDate: undefined, contactDate: '2026-07-30', createdAt: '2026-08-01T00:00:00Z' }),
    '2026-07'
  );
  assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
  assert.equal(shiftMonthKey('2026-12', 1), '2027-01');

  const apartments = [
    { id: 'apt-1', project: 'Rivana', unitCode: 'A1.01', normalizedUnitCode: 'A1.01', detailAddress: 'A1.01', ownerContactId: 'ct-1', occupancyHistory: [], createdAt: '2026-01-01' },
    { id: 'apt-2', project: 'Rivana', unitCode: 'A2.02', normalizedUnitCode: 'A2.02', detailAddress: 'A2.02', currentTenantContactId: 'ct-2', occupancyHistory: [], createdAt: '2026-01-01' },
    { id: 'apt-3', project: 'Rivana', unitCode: 'B1.03', normalizedUnitCode: 'B1.03', detailAddress: 'B1.03', occupancyHistory: [], createdAt: '2026-01-01' },
  ];
  const contacts = [
    { id: 'ct-1', name: 'Chủ 1', role: 'chu_nha', source: 'quang_cao_zalo', createdAt: '2026-01-01' },
    { id: 'ct-2', name: 'Thuê 2', role: 'khach_thue', source: 'nguoi_gioi_thieu', referrerId: 'ref-1', createdAt: '2026-01-01' },
    { id: 'ct-3', name: 'Chưa rõ 3', role: 'chua_ro', source: 'fb_tu_nhan', createdAt: '2026-01-01' },
  ];

  const fullSetPkg = DEFAULT_PACKAGES.find((p) => p.isFullSet);
  assert.ok(fullSetPkg);

  const jobs = [
    // Tháng 07/2026: Chủ nhà 1 (lần đầu = Khách mới), thay toàn bộ (gói isFullSet)
    {
      id: 'j-1',
      contactDate: '2026-07-01',
      executionDate: '2026-07-05',
      apartmentId: 'apt-1',
      contactId: 'ct-1',
      serviceTypes: ['thay_loi'],
      items: [],
      packageId: fullSetPkg.id,
      totalCost: 900000,
      totalRefPrice: 1800000,
      collectedAmount: 1800000,
      commissionAmount: 0,
      profit: 900000,
      status: 'da_xong',
      coreGroupsReplaced: ['loi_tho', 'cum_chuc_nang', 'loi_ro'],
      createdAt: '2026-07-01T00:00:00Z',
    },
    // Tháng 08/2026: Khách thuê 2 (lần đầu = Khách mới), KHÔNG có executionDate -> lấy contactDate 2026-08-10
    {
      id: 'j-2',
      contactDate: '2026-08-10',
      executionDate: undefined,
      apartmentId: 'apt-2',
      contactId: 'ct-2',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 90000,
      totalRefPrice: 300000,
      collectedAmount: 300000,
      referrerId: 'ref-1',
      commissionAmount: 45000,
      commissionStatus: 'chua_tra',
      profit: 165000,
      status: 'da_xong',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-08-10T00:00:00Z',
    },
    // Tháng 08/2026: Chủ nhà 1 làm lần 2 -> Khách QUAY LẠI! (contactDate tháng 7, nhưng executionDate tháng 8 -> phải vào tháng 8)
    {
      id: 'j-3',
      contactDate: '2026-07-29',
      executionDate: '2026-08-15',
      apartmentId: 'apt-1',
      contactId: 'ct-1',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 90000,
      totalRefPrice: 300000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 210000,
      status: 'da_xong',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-07-29T00:00:00Z',
    },
    // Việc CHƯA xong (hen) & việc đã HỦY & việc xóa mềm (deleted: true) -> KHÔNG ĐƯỢC tính vào thống kê!
    {
      id: 'j-hen',
      contactDate: '2026-08-16',
      executionDate: '2026-08-16',
      apartmentId: 'apt-3',
      contactId: 'ct-3',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 100000,
      totalRefPrice: 500000,
      collectedAmount: 500000,
      commissionAmount: 50000,
      profit: 350000,
      status: 'hen',
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-08-16T00:00:00Z',
    },
    {
      id: 'j-deleted',
      contactDate: '2026-08-18',
      executionDate: '2026-08-18',
      apartmentId: 'apt-3',
      contactId: 'ct-3',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 100000,
      totalRefPrice: 500000,
      collectedAmount: 500000,
      commissionAmount: 0,
      profit: 400000,
      status: 'da_xong',
      deleted: true,
      coreGroupsReplaced: ['loi_tho'],
      createdAt: '2026-08-18T00:00:00Z',
    },
  ];

  // Kiểm tra phân loại Khách mới / Khách quay lại
  const cls = classifyNewVsReturningDoneJobs(jobs);
  assert.equal(cls.newJobIds.has('j-1'), true);
  assert.equal(cls.newJobIds.has('j-2'), true);
  assert.equal(cls.returningJobIds.has('j-3'), true);
  assert.equal(cls.newJobIds.has('j-hen'), false);
  assert.equal(cls.newJobIds.has('j-deleted'), false);

  // Thống kê Tháng 08/2026: chỉ gồm j-2 và j-3
  const aug = computePeriodStats({
    mode: 'month',
    periodKey: '2026-08',
    jobs,
    apartments,
    contacts,
    packages: DEFAULT_PACKAGES,
  });
  assert.equal(aug.jobCount, 2);
  assert.equal(aug.revenue, 600000);
  assert.equal(aug.cost, 180000);
  assert.equal(aug.commission, 45000);
  assert.equal(aug.profit, 375000);
  assert.equal(aug.newCustomerJobs.length, 1);
  assert.equal(aug.returningCustomerJobs.length, 1);
  assert.equal(aug.commissionJobs.length, 1);

  // Thống kê Cả năm 2026: gồm j-1, j-2, j-3
  const y2026 = computePeriodStats({
    mode: 'year',
    periodKey: '2026',
    jobs,
    apartments,
    contacts,
    packages: DEFAULT_PACKAGES,
  });
  assert.equal(y2026.jobCount, 3);
  assert.equal(y2026.revenue, 2400000);
  assert.equal(y2026.cost, 1080000);
  assert.equal(y2026.commission, 45000);
  assert.equal(y2026.profit, 1275000);
  assert.equal(y2026.newCustomerJobs.length, 2);
  assert.equal(y2026.returningCustomerJobs.length, 1);

  // Phân tích vai trò năm 2026: Chủ nhà 2 việc (1 thay toàn bộ = 50%, lãi TB = (900k+210k)/2 = 555k)
  const ownerRow = y2026.byRole.find((r) => r.role === 'chu_nha');
  assert.equal(ownerRow.jobCount, 2);
  assert.equal(ownerRow.fullSetCount, 1);
  assert.equal(ownerRow.fullSetRate, 50);
  assert.equal(ownerRow.avgProfit, 555000);

  const tenantRow = y2026.byRole.find((r) => r.role === 'khach_thue');
  assert.equal(tenantRow.jobCount, 1);
  assert.equal(tenantRow.fullSetRate, 0);
  assert.equal(tenantRow.avgProfit, 165000);

  // Phân tích nguồn khách: quang_cao_zalo (2 việc), nguoi_gioi_thieu (1 việc)
  assert.equal(y2026.bySource[0].source, 'quang_cao_zalo');
  assert.equal(y2026.bySource[0].jobCount, 2);
  assert.equal(y2026.bySource[1].source, 'nguoi_gioi_thieu');
  assert.equal(y2026.bySource[1].jobCount, 1);

  // Biểu đồ 12 tháng năm 2026 khớp tổng cả năm
  const series = computeYearly12MonthsSeries(jobs, 2026);
  assert.equal(series.length, 12);
  assert.equal(series[6].revenue, 1800000); // T7
  assert.equal(series[7].revenue, 600000); // T8
  assert.equal(
    series.reduce((s, p) => s + p.revenue, 0),
    y2026.revenue
  );
  assert.equal(
    series.reduce((s, p) => s + p.profit, 0),
    y2026.profit
  );
});

// =========================================================================
// 3. TỔNG HỢP NGƯỜI GIỚI THIỆU, CHƯA TRẢ / ĐÃ TRẢ & XÓA MỀM
// =========================================================================
test('3. Tổng hợp danh bạ Người giới thiệu: tính đúng đã trả / còn nợ, bỏ qua việc hủy & bản ghi xóa mềm', () => {
  const referrers = [
    { id: 'r1', name: 'Chị Lan', customCommissionType: 'default', createdAt: '2026-01-01' },
    { id: 'r2', name: 'Anh Xóa', customCommissionType: 'fixed', customCommissionValue: 50000, deleted: true, createdAt: '2026-01-01' },
  ];
  const jobs = [
    { id: 'j1', apartmentId: 'a1', contactId: 'c1', referrerId: 'r1', collectedAmount: 300000, totalCost: 90000, commissionAmount: 45000, commissionStatus: 'da_tra', commissionPaidDate: '2026-08-01', profit: 165000, status: 'da_xong', executionDate: '2026-08-01', serviceTypes: ['thay_loi'], items: [], totalRefPrice: 300000, coreGroupsReplaced: ['loi_tho'], createdAt: '2026-08-01' },
    { id: 'j2', apartmentId: 'a2', contactId: 'c2', referrerId: 'r1', collectedAmount: 400000, totalCost: 100000, commissionAmount: 45000, commissionStatus: 'chua_tra', profit: 255000, status: 'da_xong', executionDate: '2026-08-05', serviceTypes: ['thay_loi'], items: [], totalRefPrice: 400000, coreGroupsReplaced: ['loi_tho'], createdAt: '2026-08-05' },
    { id: 'j3', apartmentId: 'a3', contactId: 'c3', referrerId: 'r1', collectedAmount: 0, totalCost: 0, commissionAmount: 45000, commissionStatus: 'chua_tra', profit: 0, status: 'huy', executionDate: '2026-08-06', serviceTypes: ['thay_loi'], items: [], totalRefPrice: 0, coreGroupsReplaced: [], createdAt: '2026-08-06' },
  ];

  const ov = summarizeReferrers({ referrers, jobs, apartments: [], contacts: [] });
  assert.equal(ov.totalReferrers, 1, 'Người giới thiệu xóa mềm không được hiện');
  assert.equal(ov.totalRevenueBrought, 700000);
  assert.equal(ov.totalCommission, 90000, 'Việc hủy không tính nợ hoa hồng');
  assert.equal(ov.totalPaid, 45000);
  assert.equal(ov.totalUnpaid, 45000);
  assert.equal(ov.summaries[0].unpaidJobs.length, 1);
  assert.equal(ov.summaries[0].unpaidJobs[0].id, 'j2');
});

// =========================================================================
// 4. ĐỐI CHIẾU VỚI FILE EXCEL THẬT (HOA HỒNG UYÊN = 180.000đ, LỆCH 0đ; 92 VIỆC XONG KHỚP 100%)
// =========================================================================
const excelPath = path.resolve('QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
assert.ok(fs.existsSync(excelPath), 'Không tìm thấy file Excel thật');
const wb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', cellFormula: true, cellDates: false });
const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

test('4. Đối chiếu dữ liệu Excel thật: Hoa hồng Uyên = 180.000đ (4 việc, đã trả, lệch 0đ)', () => {
  const ov = summarizeReferrers({
    referrers: parsed.referrers,
    jobs: parsed.jobs,
    apartments: parsed.apartments,
    contacts: parsed.contacts,
  });

  assert.equal(ov.totalReferrers, 1);
  const uyen = ov.summaries[0];
  assert.equal(uyen.doneJobs.length, 4);
  assert.equal(uyen.revenueBrought, 1_200_000);
  assert.equal(uyen.totalCommission, 180_000);
  assert.equal(uyen.paidCommission, 180_000);
  assert.equal(uyen.unpaidCommission, 0);
});

test('5. Đối chiếu Thống kê các năm trên file Excel thật: tổng khớp 92 việc xong, 56.810.000đ thu, 27.341.000đ lãi (lệch 0đ)', () => {
  const years = Array.from(
    new Set(
      parsed.jobs
        .filter((j) => j.status === 'da_xong')
        .map((j) => getJobStatsDate(j).slice(0, 4))
        .filter(Boolean)
    )
  ).sort();

  let sumJobs = 0;
  let sumRev = 0;
  let sumCost = 0;
  let sumComm = 0;
  let sumProfit = 0;

  for (const y of years) {
    const st = computePeriodStats({
      mode: 'year',
      periodKey: y,
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      packages: DEFAULT_PACKAGES,
    });
    const series = computeYearly12MonthsSeries(parsed.jobs, Number(y));
    assert.equal(
      series.reduce((s, p) => s + p.jobCount, 0),
      st.jobCount,
      `Tổng 12 tháng năm ${y} phải khớp tổng cả năm`
    );
    assert.equal(
      st.newCustomerJobs.length + st.returningCustomerJobs.length,
      st.jobCount,
      `Khách mới + Khách quay lại năm ${y} phải bằng tổng số việc`
    );

    sumJobs += st.jobCount;
    sumRev += st.revenue;
    sumCost += st.cost;
    sumComm += st.commission;
    sumProfit += st.profit;
  }

  assert.equal(sumJobs, 92);
  assert.equal(sumRev, 56_810_000);
  assert.equal(sumCost, 29_289_000);
  assert.equal(sumComm, 180_000);
  assert.equal(sumProfit, 27_341_000);
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Chặng 4B Phần 1 (Hoa hồng & Thống kê tháng) ĐẠT 100%!`);
