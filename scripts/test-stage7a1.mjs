import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import { DEFAULT_MATERIALS, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { evaluateApartmentTags } from '../src/utils/customerTagEngine.ts';
import * as dueEngineMod from '../src/utils/dueEngine.ts';
import { evaluateApartmentCores } from '../src/utils/apartmentLogic.ts';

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
const wb = XLSX.read(fs.readFileSync(EXCEL_PATH), { type: 'buffer' });
const realData = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
const realMaterials = [...DEFAULT_MATERIALS, ...realData.newMaterials];
const TODAY = '2026-12-14';

// =========================================================================
// MỤC 1 – NHÃN "MÁY CẦN THAY MÀNG" CHỈ GẮN KHI TDS RO CẢNH BÁO
// =========================================================================
console.log('\n=== MỤC 1: Nhãn "Máy cần thay màng" chỉ gắn theo TDS (KHÔNG gắn vì RO quá hạn) ===');
{
  const realMembraneCount = realData.apartments.filter((apt) => {
    const ev = evaluateApartmentTags({
      apartment: apt,
      allApartments: realData.apartments,
      machines: realData.machines,
      contacts: realData.contacts,
      jobs: realData.jobs,
      referrers: realData.referrers,
      settings: DEFAULT_SETTINGS,
      todayISO: TODAY,
    });
    return ev.effectiveTags.includes('may_can_thay_mang');
  }).length;
  console.log(`  [INFO] Số căn thật gắn "Máy cần thay màng": ${realMembraneCount}/${realData.apartments.length}`);

  const aptRoOverdue = {
    id: 'apt-ro-overdue',
    project: 'Rivana',
    unitCode: 'A1.01.01',
    normalizedUnitCode: 'A1.01.01',
    detailAddress: 'A1.01.01 Rivana',
    occupancyHistory: [],
    createdAt: '2022-01-01T00:00:00Z',
    updatedAt: '2022-01-01T00:00:00Z',
  };
  const macRoOverdue = {
    id: 'mac-ro-overdue',
    apartmentId: 'apt-ro-overdue',
    brand: 'Karofi',
    model: 'K9IQ',
    purchaseDate: { isoDate: '2022-01-01', precision: 'day' },
    coreCycles: {
      loi_tho: { months: 9 },
      loi_chuc_nang: { months: 18 },
      loi_ro: { months: 24 },
    },
    createdAt: '2022-01-01T00:00:00Z',
    updatedAt: '2022-01-01T00:00:00Z',
  };
  const evNoTds = evaluateApartmentTags({
    apartment: aptRoOverdue,
    allApartments: [aptRoOverdue],
    machines: [macRoOverdue],
    contacts: [],
    jobs: [],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: TODAY,
  });

  const jobHighTds = {
    id: 'j-high-tds',
    apartmentId: 'apt-ro-overdue',
    machineId: macRoOverdue.id,
    contactId: 'ct-1',
    serviceTypes: ['thay_loi'],
    items: [],
    status: 'da_xong',
    executionDate: '2026-12-10',
    tdsInput: 150,
    tdsAfterRo: 65,
    tdsPoint: 'sau_ro',
    collectedAmount: 0,
    totalCost: 0,
    commissionAmount: 0,
    profit: 0,
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };
  const evHighTds = evaluateApartmentTags({
    apartment: aptRoOverdue,
    allApartments: [aptRoOverdue],
    machines: [macRoOverdue],
    contacts: [],
    jobs: [jobHighTds],
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: TODAY,
  });

  check(
    'Lõi RO quá hạn nhưng KHÔNG có cảnh báo TDS RO -> KHÔNG gắn "Máy cần thay màng" (và dữ liệu Excel thật không gắn tràn lan)',
    !evNoTds.effectiveTags.includes('may_can_thay_mang') && realMembraneCount === 0,
    `evNoTdsHas=${evNoTds.effectiveTags.includes('may_can_thay_mang')}, realMembraneCount=${realMembraneCount}`
  );
  check(
    'Có số đo TDS Sau RO cảnh báo (65/150 ppm) -> PHẢI gắn "Máy cần thay màng"',
    evHighTds.effectiveTags.includes('may_can_thay_mang'),
    `evHighTds=${evHighTds.effectiveTags.join(',')}`
  );
}

// =========================================================================
// MỤC 2 – GỘP THẺ TRÙNG "CẦN LIÊN HỆ CHỦ NHÀ" & "CẦN NHẮC THAY LÕI"
// =========================================================================
console.log('\n=== MỤC 2: Gộp thẻ trùng theo căn (1 căn = 1 thẻ, lý do liệt kê đủ lõi) ===');
{
  const hasGroupFn = typeof dueEngineMod.groupDueItemsByApartment === 'function';
  let groupedOwnerCount = 0;
  let ownerReason = '';
  let groupedDueCount = 0;
  let dueReason = '';

  if (hasGroupFn) {
    const aptB0305 = {
      id: 'apt-b0305',
      project: 'Rivana',
      unitCode: 'B.03.05',
      normalizedUnitCode: 'B.03.05',
      detailAddress: 'B.03.05 Rivana',
      ownerContactId: 'ct-owner-b0305',
      currentTenantContactId: 'ct-tenant-b0305',
      occupancyHistory: [
        { contactId: 'ct-owner-b0305', role: 'chu_nha', isCurrent: true },
        { contactId: 'ct-tenant-b0305', role: 'khach_thue', isCurrent: true },
      ],
      createdAt: '2022-01-01T00:00:00Z',
      updatedAt: '2022-01-01T00:00:00Z',
    };
    const macB0305 = {
      id: 'mac-b0305',
      apartmentId: 'apt-b0305',
      brand: 'Karofi',
      model: 'K9IQ',
      externalLastReplaced: {
        loi_tho: { isoDate: '2025-08-01', precision: 'exact' },
        cum_chuc_nang: { isoDate: '2024-11-01', precision: 'exact' },
        loi_ro: { isoDate: '2024-05-01', precision: 'exact' },
      },
      coreCycles: {
        loi_tho: { months: 9 },
        loi_chuc_nang: { months: 18 },
        loi_ro: { months: 24 },
      },
      createdAt: '2022-01-01T00:00:00Z',
      updatedAt: '2022-01-01T00:00:00Z',
    };
    const ctOwner = { id: 'ct-owner-b0305', name: 'Anh Chủ', phone: '0909111222', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: '2022-01-01T00:00:00Z', updatedAt: '2022-01-01T00:00:00Z' };
    const ctTenant = { id: 'ct-tenant-b0305', name: 'Chị Thuê', phone: '0909333444', source: 'zalo_tu_nhan', role: 'khach_thue', createdAt: '2022-01-01T00:00:00Z', updatedAt: '2022-01-01T00:00:00Z' };

    const dashOwner = dueEngineMod.computeTodayDashboard({
      apartments: [aptB0305],
      machines: [macB0305],
      contacts: [ctOwner, ctTenant],
      jobs: [],
      reminderCycles: [],
      settings: DEFAULT_SETTINGS,
      today: TODAY,
    });
    const groupedOwner = dueEngineMod.groupDueItemsByApartment(dashOwner.needOwnerContactItems);
    groupedOwnerCount = groupedOwner.length;
    ownerReason = groupedOwner[0]?.mergedReasonLabel || '';

    const aptOwnerOnly = {
      ...aptB0305,
      id: 'apt-owner-only',
      currentTenantContactId: undefined,
      occupancyHistory: [{ contactId: 'ct-owner-b0305', role: 'chu_nha', isCurrent: true }],
    };
    const macOwnerOnly = { ...macB0305, id: 'mac-owner-only', apartmentId: 'apt-owner-only' };
    const dashDue = dueEngineMod.computeTodayDashboard({
      apartments: [aptOwnerOnly],
      machines: [macOwnerOnly],
      contacts: [ctOwner],
      jobs: [],
      reminderCycles: [],
      settings: DEFAULT_SETTINGS,
      today: TODAY,
    });
    const groupedDue = dueEngineMod.groupDueItemsByApartment(dashDue.overdueItems);
    groupedDueCount = groupedDue.length;
    dueReason = groupedDue[0]?.mergedReasonLabel || '';
  }

  check(
    'Căn B.03.05 có nhiều lõi quá hạn trong "Cần liên hệ chủ nhà" -> gộp còn 1 thẻ & liệt kê đủ "Lõi RO + Cụm 5-10"',
    hasGroupFn &&
      groupedOwnerCount === 1 &&
      ownerReason.includes('Lõi RO') &&
      ownerReason.includes('Cụm 5-10'),
    `hasFn=${hasGroupFn}, count=${groupedOwnerCount}, reason="${ownerReason}"`
  );
  check(
    'Danh sách "Cần nhắc thay lõi" cùng 1 căn quá hạn 3 nhóm lõi -> gộp còn 1 thẻ & liệt kê đủ 3 lõi',
    hasGroupFn &&
      groupedDueCount === 1 &&
      dueReason.includes('Lõi thô') &&
      dueReason.includes('Lõi RO') &&
      dueReason.includes('Cụm 5-10'),
    `hasFn=${hasGroupFn}, count=${groupedDueCount}, reason="${dueReason}"`
  );
}

// =========================================================================
// MỤC 3 – KHÁCH QUÁ HẠN LÂU NĂM (> 12 THÁNG) VÀO "LÂU KHÔNG LIÊN LẠC"
// =========================================================================
console.log('\n=== MỤC 3: Quá hạn > 12 tháng vào "Lâu không liên lạc", KHÔNG tính vào Đến hạn / Quá hạn ===');
{
  const realDash = dueEngineMod.computeTodayDashboard({
    apartments: realData.apartments,
    machines: realData.machines,
    contacts: realData.contacts,
    jobs: realData.jobs,
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
    today: TODAY,
  });
  const jobsByMachine = new Map();
  for (const j of realData.jobs) {
    if (!j.machineId) continue;
    const arr = jobsByMachine.get(j.machineId) ?? [];
    arr.push(j);
    jobsByMachine.set(j.machineId, arr);
  }
  const realDueAptCount = realData.apartments.filter((apt) => {
    const ms = realData.machines.filter((m) => m.apartmentId === apt.id);
    return evaluateApartmentCores({
      machines: ms,
      jobsByMachine,
      cycleById: new Map(),
      settings: DEFAULT_SETTINGS,
      today: TODAY,
    }).isDue;
  }).length;
  console.log(
    `  [INFO] Dữ liệu Excel thật: Đến hạn=${realDueAptCount} căn, Quá hạn=${realDash.overdueItems.length} nhóm lõi (${realDash.summary.overdueMachineCount} máy), Lâu không liên lạc=${realDash.longOverdueItems?.length ?? 0}`
  );

  // Ca tái hiện: căn quá hạn 15 tháng (450 ngày) vs căn quá hạn 2 tháng (60 ngày)
  const aptOld = {
    id: 'apt-old-15m',
    project: 'Rivana',
    unitCode: 'A1.09.01',
    normalizedUnitCode: 'A1.09.01',
    detailAddress: 'A1.09.01 Rivana',
    ownerContactId: 'ct-old-15m',
    occupancyHistory: [{ contactId: 'ct-old-15m', role: 'chu_nha', isCurrent: true }],
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
  };
  const macOld = {
    id: 'mac-old-15m',
    apartmentId: 'apt-old-15m',
    brand: 'Karofi',
    purchaseDate: { isoDate: '2023-06-01', precision: 'day' },
    coreCycles: { loi_tho: { months: 9 }, loi_chuc_nang: { months: 18 }, loi_ro: { months: 24 } },
    createdAt: '2023-06-01T00:00:00Z',
    updatedAt: '2023-06-01T00:00:00Z',
  };
  const ctOld = { id: 'ct-old-15m', name: 'Anh Cũ', phone: '0909000111', source: 'zalo_tu_nhan', role: 'chu_nha', createdAt: '2023-01-01T00:00:00Z', updatedAt: '2023-01-01T00:00:00Z' };
  const dashOld = dueEngineMod.computeTodayDashboard({
    apartments: [aptOld],
    machines: [macOld],
    contacts: [ctOld],
    jobs: [],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
    today: TODAY,
  });
  const oldAptSummary = evaluateApartmentCores({
    machines: [macOld],
    jobsByMachine: new Map(),
    cycleById: new Map(),
    settings: DEFAULT_SETTINGS,
    today: TODAY,
  });

  // Nếu chỉnh Cài đặt longOverdueMonths = 36 tháng -> căn quá hạn ~27 tháng quay lại Quá hạn & Đến hạn
  const dash36 = dueEngineMod.computeTodayDashboard({
    apartments: [aptOld],
    machines: [macOld],
    contacts: [ctOld],
    jobs: [],
    reminderCycles: [],
    settings: { ...DEFAULT_SETTINGS, longOverdueMonths: 36 },
    today: TODAY,
  });

  check(
    'Căn quá hạn > 12 tháng vào longOverdueItems, KHÔNG tính vào overdueItems / overdueMachineCount / isDue',
    Array.isArray(dashOld.longOverdueItems) &&
      dashOld.longOverdueItems.length >= 1 &&
      dashOld.overdueItems.length === 0 &&
      dashOld.summary.overdueMachineCount === 0 &&
      oldAptSummary.isDue === false,
    `long=${dashOld.longOverdueItems?.length}, overdue=${dashOld.overdueItems.length}, isDue=${oldAptSummary.isDue}`
  );
  check(
    'Ngưỡng longOverdueMonths chỉnh được trong Cài đặt (36 tháng -> không đưa vào Lâu không liên lạc)',
    Array.isArray(dash36.longOverdueItems) &&
      dash36.longOverdueItems.length === 0 &&
      dash36.overdueItems.length >= 1,
    `long36=${dash36.longOverdueItems?.length}, overdue36=${dash36.overdueItems.length}`
  );
}

// =========================================================================
// MỤC 4 – HUY HIỆU TAB THÊM CHỈ ĐẾM CHƯA THU TIỀN
// =========================================================================
console.log('\n=== MỤC 4: Huy hiệu tab Thêm chỉ đếm Chưa thu tiền (không cộng Cần kiểm tra) ===');
{
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  check(
    'BottomNav reviewBadge chỉ truyền unpaidJobsCount (không cộng urgentReviewCount)',
    appSrc.includes('reviewBadge={unpaidJobsCount}') &&
      !appSrc.includes('reviewBadge={urgentReviewCount + unpaidJobsCount}'),
    'App.tsx vẫn đang cộng urgentReviewCount vào reviewBadge'
  );
}

// =========================================================================
// MỤC 5 – MẶC ĐỊNH ẨN VỐN / TỔNG VỐN NHẬP / LỢI NHUẬN TRÊN FORM VIỆC
// =========================================================================
console.log('\n=== MỤC 5: Mặc định ẩn Vốn/Tổng vốn nhập/Lợi nhuận + nút con mắt nhớ trong phiên ===');
{
  const helperPath = path.resolve(process.cwd(), 'src/utils/jobCostVisibility.ts');
  const formSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'), 'utf8');

  let helperMod = null;
  if (fs.existsSync(helperPath)) {
    helperMod = await import('../src/utils/jobCostVisibility.ts');
  }

  // Mock sessionStorage cho 1 phiên
  const makeMemoryStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  };

  const sessionA = makeMemoryStorage();
  const defaultVisible = helperMod ? helperMod.getSessionShowCostProfit(sessionA) : null;
  check(
    'Mặc định phiên mới ẩn Vốn / Tổng vốn nhập / Lợi nhuận (false)',
    defaultVisible === false,
    `defaultVisible=${String(defaultVisible)}`
  );

  let afterToggleOn = null;
  let reopenedSameSession = null;
  let afterToggleOff = null;
  if (helperMod) {
    afterToggleOn = helperMod.toggleSessionShowCostProfit(defaultVisible, sessionA);
    // Mở lại form trong cùng phiên -> vẫn nhớ đang hiện
    reopenedSameSession = helperMod.getSessionShowCostProfit(sessionA);
    afterToggleOff = helperMod.toggleSessionShowCostProfit(reopenedSameSession, sessionA);
  }
  check(
    'Bấm nút con mắt thì hiện (true) và được nhớ khi mở lại form trong cùng phiên',
    afterToggleOn === true && reopenedSameSession === true && afterToggleOff === false,
    `on=${afterToggleOn}, reopened=${reopenedSameSession}, off=${afterToggleOff}`
  );

  const sessionB = makeMemoryStorage();
  const newSessionDefault = helperMod ? helperMod.getSessionShowCostProfit(sessionB) : null;
  check(
    'Phiên mới (sessionStorage trống) quay về mặc định ẩn (false)',
    newSessionDefault === false,
    `newSessionDefault=${String(newSessionDefault)}`
  );

  check(
    'QuickJobForm có nút con mắt "Hiện vốn/lãi" và ẩn Tổng vốn nhập, Lợi nhuận, Vốn vật tư khi showCostProfit=false',
    formSrc.includes('Hiện vốn/lãi') &&
      formSrc.includes('Ẩn vốn/lãi') &&
      formSrc.includes('showCostProfit && (') &&
      formSrc.includes('getSessionShowCostProfit'),
    'QuickJobForm.tsx chưa gắn điều kiện showCostProfit và nút Hiện vốn/lãi'
  );

  check(
    'Việc đã lưu vẫn tính và lưu đúng totalCost: effectiveCost và profit (không bị ẩn khỏi dữ liệu lưu)',
    formSrc.includes('const profit = collectedNum - effectiveCost - effectiveCommission;') &&
      formSrc.includes('totalCost: effectiveCost,') &&
      formSrc.includes('profit,'),
    'Thiếu tính hoặc lưu totalCost / profit khi lưu việc'
  );
}

console.log(`\nKẾT QUẢ TEST 7A.1: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
