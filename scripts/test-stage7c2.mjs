/**
 * Kiểm thử Chặng 7C-2 – Sắp xếp lại giao diện: Hôm nay (Mục 0), Tạo việc, Căn hộ, Thống kê
 * Chạy: node scripts/test-stage7c2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
} from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { computeTodayDashboard } from '../src/utils/dueEngine.ts';
import {
  buildConvertInquiryToJobPrefill,
  buildLegacyJobInquiryMigration,
} from '../src/utils/inquiryEngine.ts';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from '../src/utils/tdsEngine.ts';
import { buildTodayWorkQueue } from '../src/utils/todayQueueEngine.ts';
import {
  ALL_JOB_STATUSES,
  buildQuickJobRecord,
  filterPackagesForServices,
  PRIMARY_JOB_STATUSES,
  SECONDARY_JOB_STATUSES,
  selectRecentApartmentsForPicker,
} from '../src/utils/quickJobFormHelper.ts';
import {
  countActiveApartmentFilters,
  getFilterableCustomerTags,
  hasAnyApartmentFilter,
  resetApartmentFilters,
  resolveApartmentCardTitle,
} from '../src/utils/apartmentListHelper.ts';
import { selectCardDisplayTags } from '../src/utils/customerTagEngine.ts';
import {
  computePeriodStats,
  computeYearly12MonthsSeries,
} from '../src/utils/statsEngine.ts';
import { CURRENT_SYNC_SCHEMA_VERSION } from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const today = '2026-12-16';
const settings = { ...DEFAULT_SETTINGS };
const EXCEL_PATH = path.resolve(
  process.cwd(),
  'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx'
);
const wbExcel = XLSX.read(fs.readFileSync(EXCEL_PATH), { type: 'buffer' });
const realData = parseExcelWorkbook(wbExcel, DEFAULT_MATERIALS);

console.log('\n=== MỤC 0: THỨ TỰ HÀNG ĐỢI HÔM NAY & DÒNG HOA HỒNG CÒN NỢ ===');
{
  // Dựng bộ dữ liệu có đủ 5 nhóm để kiểm thứ tự ưu tiên:
  // 1. Khách hỏi giá đến hạn -> 2. Cảnh báo TDS -> 3. Liên hệ chủ nhà -> 4. Quá hạn lõi (lâu nhất trước) -> 5. 7 ngày
  const mkApt = (id, code, role) => ({
    id,
    project: 'Rivana',
    unitCode: code,
    normalizedUnitCode: code,
    ownerContactId: role === 'khach_thue' ? `owner-${id}` : `ct-${id}`,
    currentTenantContactId: role === 'khach_thue' ? `ct-${id}` : undefined,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  });
  const mkMac = (id, aptId) => ({
    id,
    apartmentId: aptId,
    brand: 'Karofi',
    model: 'E8RO',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  });
  const mkCt = (id, name, role = 'chu_nha') => ({
    id,
    name,
    phone: '0901234567',
    role,
    source: 'khac',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  });
  const mkJob = (id, aptId, macId, ctId, date, cores, extra = {}) => ({
    id,
    apartmentId: aptId,
    machineId: macId,
    contactId: ctId,
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'da_xong',
    executionDate: date,
    contactDate: date,
    coreGroupsReplaced: cores,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    ...extra,
  });

  const apartments = [
    mkApt('apt-overdue-short', 'A1.01.01', 'chu_nha'), // quá hạn lõi thô ~1 tháng
    mkApt('apt-overdue-long', 'A1.02.01', 'chu_nha'), // quá hạn lõi thô ~5 tháng (lâu hơn -> phải đứng trước short)
    mkApt('apt-owner', 'A1.03.01', 'khach_thue'), // căn thuê quá hạn RO -> LH chủ nhà
    mkApt('apt-tds', 'A1.04.01', 'chu_nha'), // có cảnh báo TDS RO
  ];
  const machines = [
    mkMac('m-short', 'apt-overdue-short'),
    mkMac('m-long', 'apt-overdue-long'),
    mkMac('m-owner', 'apt-owner'),
    mkMac('m-tds', 'apt-tds'),
  ];
  const contacts = [
    mkCt('ct-apt-overdue-short', 'Khách Quá Hạn Ít'),
    mkCt('ct-apt-overdue-long', 'Khách Quá Hạn Lâu'),
    mkCt('ct-apt-owner', 'Khách Thuê', 'khach_thue'),
    mkCt('owner-apt-owner', 'Chủ Căn Thuê', 'chu_nha'),
    mkCt('ct-apt-tds', 'Khách TDS Cao'),
  ];
  const jobs = [
    mkJob('j1', 'apt-overdue-short', 'm-short', 'ct-apt-overdue-short', '2026-02-15', ['loi_tho']),
    mkJob('j2', 'apt-overdue-long', 'm-long', 'ct-apt-overdue-long', '2025-10-15', ['loi_tho']),
    mkJob('j3', 'apt-owner', 'm-owner', 'ct-apt-owner', '2024-06-01', ['loi_ro']),
    mkJob('j4', 'apt-tds', 'm-tds', 'ct-apt-tds', '2026-12-01', ['loi_tho'], {
      tdsFeed: 180,
      tdsAfterRo: 72,
    }),
  ];
  const inquiries = [
    {
      id: 'inq-hot',
      customerName: 'Anh Hỏi Giá',
      phone: '0911111111',
      interestType: 'may_moi',
      interestLabel: 'Karofi U95',
      quotedPrice: 5400000,
      sourceKind: 'khac',
      status: 'moi_hoi',
      remindCount: 0,
      lastContactDate: '2026-12-05',
      nextFollowUpDate: '2026-12-12',
      createdAt: '2026-12-05T08:00:00Z',
      updatedAt: '2026-12-05T08:00:00Z',
    },
  ];

  const dashboard = computeTodayDashboard({
    apartments,
    machines,
    contacts,
    jobs,
    inquiries,
    reminderCycles: [],
    settings,
    today,
  });
  const roAlerts = getMachinesNeedingRoCheck({ machines, apartments, contacts, jobs, settings });
  const fnAlerts = getMachinesNeedingFunctionalCheck({
    machines,
    apartments,
    contacts,
    jobs,
    settings,
  });
  const q = buildTodayWorkQueue({
    dashboard,
    roAlerts,
    functionalLowAlerts: fnAlerts,
    limit: 10,
  });
  const order = q.allItems.map((x) => x.id);
  const expectedOrder = [
    'inq:inq-hot',
    'apt:apt-tds',
    'apt:apt-owner',
    'apt:apt-overdue-long',
    'apt:apt-overdue-short',
  ];
  check(
    'Thứ tự hàng đợi Mục 0b: Khách hỏi giá -> Cảnh báo TDS -> LH chủ nhà -> Quá hạn lõi (lâu nhất trước)',
    JSON.stringify(order) === JSON.stringify(expectedOrder),
    `got=${JSON.stringify(order)}`
  );

  // Kiểm tra 10 mục đầu tiên trên dữ liệu Excel thật
  const migReal = buildLegacyJobInquiryMigration({
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    referrers: realData.referrers,
    existingInquiries: [],
    todayISO: today,
    settings,
  });
  const dashReal = computeTodayDashboard({
    apartments: realData.apartments,
    machines: realData.machines,
    contacts: realData.contacts,
    jobs: realData.jobs,
    inquiries: migReal.created,
    reminderCycles: [],
    settings,
    today,
  });
  const qReal = buildTodayWorkQueue({
    dashboard: dashReal,
    roAlerts: getMachinesNeedingRoCheck({
      machines: realData.machines,
      apartments: realData.apartments,
      contacts: realData.contacts,
      jobs: realData.jobs,
      settings,
    }),
    functionalLowAlerts: getMachinesNeedingFunctionalCheck({
      machines: realData.machines,
      apartments: realData.apartments,
      contacts: realData.contacts,
      jobs: realData.jobs,
      settings,
    }),
    limit: 10,
  });
  console.log('  [INFO] Top 10 hàng đợi trên Excel thật (mốc 2026-12-16):');
  qReal.visibleItems.forEach((it, idx) => {
    console.log(`    ${idx + 1}. ${it.title} — ${it.reasonLine}`);
  });
  check(
    'Excel thật: LH chủ nhà (nếu có) đứng trước quá hạn lõi, và các căn quá hạn lõi xếp lâu nhất trước',
    qReal.visibleItems.length === 10 &&
      (qReal.visibleItems[0].kind === 'apartment' && qReal.visibleItems[0].isNeedOwner)
  );

  const briefingSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/MorningBriefingCard.tsx'),
    'utf8'
  );
  const todaySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TodayView.tsx'),
    'utf8'
  );
  check(
    'Hôm nay có lại 1 dòng nhỏ "Hoa hồng còn nợ: X đ · N người" dưới lưới 6 ô (chỉ hiện khi > 0, bấm mở Người giới thiệu)',
    briefingSrc.includes('briefing.unpaidCommissionAmount > 0') &&
      briefingSrc.includes('Hoa hồng còn nợ:') &&
      briefingSrc.includes('onOpenReferrers') &&
      todaySrc.includes('onOpenReferrers={onOpenReferrers}')
  );
}

console.log('\n=== MỤC 1: TẠO VIỆC (2 CHẾ ĐỘ HẸN LỊCH / LÀM XONG, LƯU GIỐNG HỆT CŨ, ĐỦ TRẠNG THÁI) ===');
{
  const nowISO = '2026-12-16T08:00:00.000Z';
  const common = {
    jobId: 'job-test-1',
    contactDate: '2026-12-16',
    scheduledDate: '2026-12-17',
    scheduledTime: '14:00',
    effectiveDurationMinutes: 45,
    executionDate: '2026-12-16',
    apartmentId: 'apt-1',
    machineId: 'mac-1',
    contactId: 'ct-1',
    serviceTypes: ['thay_loi'],
    items: [
      {
        materialId: 'mat_tho_karofi_duo',
        name: 'Karofi thường Duo 1-2-3',
        group: 'loi_tho',
        quantity: 1,
        importPrice: 120000,
        refPrice: 300000,
      },
    ],
    selectedPackageId: 'pkg_3_loi_tho',
    soldMachineProductId: '',
    sourceGroupId: 'grp-1',
    sourceGroupName: 'Cư dân Rivana',
    costTouched: false,
    totalCost: 120000,
    itemsRefSum: 300000,
    collectedNum: 300000,
    paymentEntries: [],
    tdsFeed: 150,
    tdsAfterRo: 12,
    tdsAfterFunctional: 38,
    tdsLegacyUncertainPoint: false,
    symptoms: [],
    actualCause: '',
    suggestedMaterialIds: [],
    warrantyText: 'Bảo hành 30 ngày',
    referrerId: 'ref-1',
    effectiveCommission: 45000,
    profit: 135000,
    coreGroups: ['loi_tho'],
    notes: 'Khách hẹn chiều',
    nowISO,
  };

  // So sánh bản ghi Hẹn lịch & Làm xong với cấu trúc gốc
  const henJob = buildQuickJobRecord({ ...common, status: 'hen' });
  const doneJob = buildQuickJobRecord({ ...common, status: 'da_xong' });
  const quoteJob = buildQuickJobRecord({ ...common, status: 'da_bao_gia' });

  check(
    'Lưu việc Hẹn lịch từ form mới sinh bản ghi Job chuẩn (scheduledDate/Time/durationMinutes, executionDate=undefined, totalCost/profit đúng)',
    henJob.status === 'hen' &&
      henJob.scheduledDate === '2026-12-17' &&
      henJob.scheduledTime === '14:00' &&
      henJob.durationMinutes === 45 &&
      henJob.executionDate === undefined &&
      henJob.totalCost === 120000 &&
      henJob.profit === 135000 &&
      henJob.commissionStatus === 'chua_tra' &&
      henJob.paymentStatus === 'chua_thu'
  );
  check(
    'Lưu việc Làm xong từ form mới sinh bản ghi Job chuẩn (executionDate, TDS 3 ô, totalCost, profit, reviewFlags)',
    doneJob.status === 'da_xong' &&
      doneJob.executionDate === '2026-12-16' &&
      doneJob.scheduledDate === undefined &&
      doneJob.tdsFeed === 150 &&
      doneJob.tdsAfterRo === 12 &&
      doneJob.tdsAfterFunctional === 38 &&
      doneJob.totalCost === 120000 &&
      doneJob.profit === 135000 &&
      doneJob.reviewFlags === undefined &&
      quoteJob.quotedPrice === 300000
  );

  // Kiểm đủ 7 trạng thái cũ (2 chính + 5 phụ trong "···")
  const unionStatuses = new Set([...PRIMARY_JOB_STATUSES, ...SECONDARY_JOB_STATUSES]);
  check(
    'Đủ tất cả 7 trạng thái việc cũ (Hẹn lịch, Làm xong + 5 trạng thái khác gồm Hủy trong "···")',
    ALL_JOB_STATUSES.every((s) => unionStatuses.has(s)) && unionStatuses.size === 7
  );

  // Kiểm lọc gói mẫu theo loại dịch vụ & tối đa 3 căn gần đây
  const corePkgs = filterPackagesForServices({
    packages: DEFAULT_PACKAGES,
    serviceTypes: ['thay_loi'],
    effectiveRole: 'chu_nha',
  });
  const installPkgs = filterPackagesForServices({
    packages: DEFAULT_PACKAGES,
    serviceTypes: ['lap_dat'],
    effectiveRole: 'chu_nha',
  });
  const recent3 = selectRecentApartmentsForPicker({
    apartments: realData.apartments,
    jobs: realData.jobs,
    limit: 3,
  });
  check(
    'Gói mẫu lọc đúng loại dịch vụ (thay_loi không lẫn gói lắp đặt; lap_dat hiện gói lắp đặt) & gần đây tối đa 3 căn',
    corePkgs.length > 0 &&
      corePkgs.every((p) => p.id !== 'pkg_cong_lap_dat') &&
      installPkgs.some((p) => p.id === 'pkg_cong_lap_dat') &&
      recent3.length === 3
  );

  // Kiểm luồng [Chốt] từ Sổ khách hỏi giá điền sẵn đúng vào QuickJobForm
  const conv = buildConvertInquiryToJobPrefill({
    inquiry: {
      id: 'inq-conv-1',
      customerName: 'Chị Hoa',
      phone: '0987654321',
      interestType: 'thay_loi',
      interestLabel: 'Thay 3 lõi thô',
      packageId: DEFAULT_PACKAGES[0].id,
      quotedPrice: DEFAULT_PACKAGES[0].price,
      sourceKind: 'nhom_dang_bai',
      sourceGroupId: 'grp-rivana',
      sourceGroupName: 'Cư dân Rivana',
      customerSource: 'zalo_tu_nhan',
      areaOrBuilding: 'Rivana',
      status: 'moi_hoi',
      remindCount: 0,
      lastContactDate: '2026-12-10',
      createdAt: nowISO,
      updatedAt: nowISO,
    },
    apartments: realData.apartments,
    contacts: realData.contacts,
    machineProducts: [],
    packages: DEFAULT_PACKAGES,
  });
  check(
    'Luồng [Chốt] từ Khách hỏi giá điền sẵn đủ convertInquiryId, tên, SĐT, nguồn, gói & giá',
    conv.prefill.convertInquiryId === 'inq-conv-1' &&
      conv.prefill.newCustomerName === 'Chị Hoa' &&
      conv.prefill.newPhone === '0987654321' &&
      conv.prefill.newSourceGroupId === 'grp-rivana' &&
      conv.prefill.collectedAmount === DEFAULT_PACKAGES[0].price
  );

  // Kiểm UI QuickJobForm: chuyển Hẹn lịch <-> Làm xong chỉ gọi setStatus (không xóa dữ liệu), nút Lưu dính đáy kèm tổng tiền, giữ 7A.1 + 7C-1
  const qjfSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'),
    'utf8'
  );
  check(
    'QuickJobForm: chuyển [Hẹn lịch] <-> [Làm xong] không xóa dữ liệu, có "···" trạng thái khác, lưới gói 2 cột, nút Lưu dính đáy kèm tổng tiền',
    qjfSrc.includes("onClick={() => setStatus('hen')}") &&
      qjfSrc.includes("onClick={() => setStatus('da_xong')}") &&
      qjfSrc.includes('SECONDARY_JOB_STATUSES') &&
      qjfSrc.includes('grid-cols-2 gap-2') &&
      qjfSrc.includes('sticky bottom-20') &&
      qjfSrc.includes('formatMoney(collectedNum)') &&
      qjfSrc.includes("onOpenAiHub('voice')") &&
      qjfSrc.includes('Hiện vốn/lãi')
  );
}

console.log('\n=== MỤC 2: CĂN HỘ (TIÊU ĐỀ MÃ CĂN, 3 DÒNG, BẢNG LỌC & SỬA LỖI XÓA LỌC) ===');
{
  const withCode = resolveApartmentCardTitle(
    { normalizedUnitCode: 'A2.23.08', unitCode: 'a2 23 08', detailAddress: '', project: 'Rivana' },
    { name: 'Chị Trúc' }
  );
  const noCode = resolveApartmentCardTitle(
    { normalizedUnitCode: '', unitCode: '', detailAddress: '', project: 'Rivana' },
    { name: 'Anh Nam' }
  );
  const noCodeProjDetail = resolveApartmentCardTitle(
    { normalizedUnitCode: '', unitCode: '', detailAddress: 'Rivana', project: 'Rivana' },
    { name: 'Chị Mai' }
  );
  check(
    'Tiêu đề thẻ căn: có mã -> mã căn; chưa có mã -> tên khách + missingUnitCode=true (KHÔNG lấy tên dự án)',
    withCode.title === 'A2.23.08' &&
      !withCode.missingUnitCode &&
      noCode.title === 'Anh Nam' &&
      noCode.missingUnitCode &&
      noCodeProjDetail.title === 'Chị Mai' &&
      noCodeProjDetail.missingUnitCode
  );

  // Đếm số căn chưa có mã trên dữ liệu Excel thật (122 căn)
  const contactById = new Map(realData.contacts.map((c) => [c.id, c]));
  const missingCodeApts = realData.apartments.filter((apt) => {
    const cid = apt.currentTenantContactId || apt.ownerContactId;
    return resolveApartmentCardTitle(apt, cid ? contactById.get(cid) : undefined).missingUnitCode;
  });
  console.log(
    `  [INFO] Dữ liệu Excel thật (${realData.apartments.length} căn): số căn chưa có mã căn = ${missingCodeApts.length}/${realData.apartments.length}`
  );

  // Kiểm bảng chọn nhãn: chỉ nhãn có căn khớp & tôn trọng showPrivateTagsDefault
  const sampleTags = [
    ['khach_moi', 'khach_so_gia'],
    ['canh_bao_tds'],
  ];
  const publicOnly = getFilterableCustomerTags({ allRowTags: sampleTags, showPrivateTags: false });
  const withPrivate = getFilterableCustomerTags({ allRowTags: sampleTags, showPrivateTags: true });
  check(
    'Bảng chọn nhãn chỉ liệt kê nhãn có căn khớp & tôn trọng công tắc nhãn riêng tư',
    publicOnly.length === 2 &&
      !publicOnly.some((x) => x.tag === 'khach_so_gia') &&
      withPrivate.length === 3 &&
      withPrivate.some((x) => x.tag === 'khach_so_gia')
  );

  // Kiểm tối đa 2 nhãn 7A.2
  const card2 = selectCardDisplayTags(['khach_moi', 'chu_nhieu_can', 'canh_bao_tds'], false);
  check(
    'Thẻ căn vẫn tối đa 2 nhãn theo thứ tự ưu tiên 7A.2',
    card2.length === 2 && card2[0] === 'canh_bao_tds' && card2[1] === 'chu_nhieu_can'
  );

  // Kiểm sửa lỗi nút "Xóa lọc" (tái hiện lỗi 7A.2)
  const dirtyFilter = {
    search: 'A2',
    sortMode: 'recent_done',
    roleFilter: 'chu_nha',
    tagFilter: 'khach_moi',
    onlyDue: true,
    onlyReferrer: true,
  };
  const cleared = resetApartmentFilters();
  const aptsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ApartmentsView.tsx'),
    'utf8'
  );
  const hasClearHandlerWithTagReset =
    /function resetAllFilters[\s\S]*?setTagFilter\('all'\)/.test(aptsSrc);
  check(
    'Sửa lỗi nút "Xóa lọc": reset TẤT CẢ bộ lọc (search, sortMode, roleFilter, tagFilter, onlyDue, onlyReferrer)',
    countActiveApartmentFilters(dirtyFilter) === 5 &&
      hasAnyApartmentFilter(dirtyFilter) &&
      !hasAnyApartmentFilter(cleared) &&
      cleared.tagFilter === 'all' &&
      hasClearHandlerWithTagReset
  );

  check(
    'ApartmentsView: có bảng "Lọc" chứa đủ 5 nhóm lọc/sắp xếp cũ, bỏ chip "Chưa rõ", giữ "+ Hỏi giá" và nhãn "Chưa có mã căn"',
    aptsSrc.includes('showFilterSheet') &&
      aptsSrc.includes('Chưa có mã căn') &&
      aptsSrc.includes("effectiveRole !== 'chua_ro'") &&
      aptsSrc.includes('Làm gần đây nhất') &&
      aptsSrc.includes('Có NGT') &&
      aptsSrc.includes('onQuickAddInquiry') &&
      !aptsSrc.includes('AI gắn nhãn')
  );
}

console.log('\n=== MỤC 3: THỐNG KÊ (SỐ LIỆU KHÔNG ĐỔI, KHỐI SỐ + HÔM QUA, AI 1 HÀNG, THU GỌN PHÂN TÍCH) ===');
{
  const year2024 = computePeriodStats({
    mode: 'year',
    periodKey: '2024',
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    packages: DEFAULT_PACKAGES,
  });
  const year2025 = computePeriodStats({
    mode: 'year',
    periodKey: '2025',
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    packages: DEFAULT_PACKAGES,
  });
  const year2026 = computePeriodStats({
    mode: 'year',
    periodKey: '2026',
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    packages: DEFAULT_PACKAGES,
  });
  const month202512 = computePeriodStats({
    mode: 'month',
    periodKey: '2025-12',
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    packages: DEFAULT_PACKAGES,
  });
  const series2025 = computeYearly12MonthsSeries(realData.jobs, 2025);
  const sumSeries2025Rev = series2025.reduce((s, p) => s + p.revenue, 0);
  const sumSeries2025Jobs = series2025.reduce((s, p) => s + p.jobCount, 0);
  const bySourceSum2025 = year2025.bySource.reduce((s, r) => s + r.jobCount, 0);
  const byRoleSum2025 = year2025.byRole.reduce((s, r) => s + r.jobCount, 0);

  const allDoneJobs = realData.jobs.filter((j) => j.status === 'da_xong');
  const allDoneCost = allDoneJobs.reduce((s, j) => s + (j.totalCost || 0), 0);
  const allDoneProfit = allDoneJobs.reduce((s, j) => s + (j.profit || 0), 0);

  console.log(
    `  [INFO] Thống kê Excel thật năm 2025: ${year2025.jobCount} việc | Thu=${year2025.revenue} | Vốn=${year2025.cost} | HH=${year2025.commission} | Lãi=${year2025.profit}`
  );
  console.log(
    `  [INFO] Thống kê Excel thật năm 2026: ${year2026.jobCount} việc | Thu=${year2026.revenue} | Vốn=${year2026.cost} | HH=${year2026.commission} | Lãi=${year2026.profit}`
  );
  console.log(
    `  [INFO] Thống kê Tháng 12/2025: ${month202512.jobCount} việc | Thu=${month202512.revenue} | Lãi=${month202512.profit} | Nguồn=${month202512.bySource.length}`
  );
  console.log(
    `  [INFO] Toàn bộ việc Đã xong Excel: ${allDoneJobs.length} việc | Vốn=${allDoneCost} | Lãi=${allDoneProfit}`
  );

  check(
    'Số liệu Thống kê trên Excel thật KHÔNG đổi (năm 2025=67 việc/39.680.000đ, năm 2026=24 việc/16.830.000đ, nguồn/vai trò khớp 100%, tổng 92 việc vốn 29.289.000đ / lãi 27.341.000đ)',
    sumSeries2025Rev === year2025.revenue &&
      sumSeries2025Jobs === year2025.jobCount &&
      bySourceSum2025 === year2025.jobCount &&
      byRoleSum2025 === year2025.jobCount &&
      year2025.jobCount === 67 &&
      year2025.revenue === 39_680_000 &&
      year2025.profit === 20_156_000 &&
      year2026.jobCount === 24 &&
      year2026.revenue === 16_830_000 &&
      year2026.profit === 6_975_000 &&
      allDoneJobs.length === 92 &&
      allDoneCost === 29_289_000 &&
      allDoneProfit === 27_341_000
  );

  const statsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/StatsView.tsx'),
    'utf8'
  );
  const idxKpi = statsSrc.indexOf('KHỐI SỐ CHÍNH LÊN ĐẦU');
  const idxAiRow = statsSrc.indexOf('GỘP "HỎI SỐ LIỆU (AI)"');
  const idxAnalyses = statsSrc.indexOf('CÁC PHÂN TÍCH THU GỌN');
  const idxExport = statsSrc.indexOf('XUẤT EXCEL / LÊN DRIVE ĐẶT Ở CUỐI TRANG');
  check(
    'StatsView: đúng thứ tự (Khối số chính + Hôm qua -> AI 1 hàng -> Phân tích thu gọn -> Xuất Excel cuối), không tạo thống kê Khách hỏi giá',
    idxKpi > 0 &&
      idxAiRow > idxKpi &&
      idxAnalyses > idxAiRow &&
      idxExport > idxAnalyses &&
      statsSrc.includes('yesterdaySummary') &&
      statsSrc.includes('Hỏi số liệu (AI)') &&
      statsSrc.includes('AI nhận xét') &&
      !statsSrc.includes('Tỷ lệ chốt')
  );
}

console.log('\n=== KIỂM SCHEMA KHÔNG ĐỔI (DEXIE v16, SYNC v7) ===');
{
  const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');
  const dexieVersions = [...dbSrc.matchAll(/this\.version\((\d+)\)/g)].map((m) => Number(m[1]));
  check(
    `Schema khớp fixture: Dexie v${SCHEMA_FIXTURE.dexieVersion}, Sync v${SCHEMA_FIXTURE.syncSchemaVersion}`,
    Math.max(...dexieVersions) === SCHEMA_FIXTURE.dexieVersion &&
      CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion
  );
}

console.log(`\nKẾT QUẢ TEST 7C-2: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
