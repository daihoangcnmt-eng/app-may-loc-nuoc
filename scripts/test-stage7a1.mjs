import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import { DEFAULT_MATERIALS, DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { evaluateApartmentTags } from '../src/utils/customerTagEngine.ts';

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

console.log(`\nKẾT QUẢ TEST 7A.1: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
