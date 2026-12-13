/**
 * Bộ kiểm thử tự động Chặng 6C.1: Lịch sử thi công trực quan (CHỈ ĐỌC)
 * Chạy bằng: node scripts/test-stage6c1.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_SETTINGS,
} from '../src/data/defaultCatalog.ts';
import {
  ALL_CORE_GROUPS,
  evaluateMachineCoreDue,
} from '../src/utils/dueEngine.ts';
import {
  CUSTOMER_TAG_LABELS,
  PRIVATE_CUSTOMER_TAGS,
} from '../src/utils/customerTagEngine.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  getEffectivePaymentStatus,
  PAYMENT_STATUS_LABELS,
} from '../src/utils/paymentEngine.ts';
import { CURRENT_SYNC_SCHEMA_VERSION } from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';
import {
  buildApartmentTimeline,
  buildCustomerViewModel,
  buildCustomerViewPlainText,
  buildMachineCoreAgeDiagram,
  buildWorkCalendarMonth,
  extractApartmentBuilding,
  SERVICE_TYPE_ORDER,
  summarizeAllCalendarMonths,
} from '../src/utils/visualHistoryEngine.ts';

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

const TODAY = '2026-12-12';

const settings = {
  ...DEFAULT_SETTINGS,
  businessProfile: {
    displayName: 'Dịch vụ Lọc Nước Hoàng Tâm',
    phone: '0909111222',
    serviceArea: 'Rivana & Thuận An',
    shortBio: 'Chuyên thay lõi chính hãng tại nhà',
    defaultTone: 'than_thien',
  },
};

const sampleApt = {
  id: 'apt-6c1',
  project: 'Rivana',
  unitCode: 'a2 23 08',
  normalizedUnitCode: 'A2.23.08',
  detailAddress: 'A2.23.08 Rivana',
  ownerContactId: 'ct-owner',
  currentTenantContactId: 'ct-tenant',
  occupancyHistory: [
    { contactId: 'ct-owner', role: 'chu_nha', fromDate: '2023-01-01', isCurrent: true },
    { contactId: 'ct-old-tenant', role: 'khach_thue', fromDate: '2024-01-01', toDate: '2025-01-01', isCurrent: false },
    { contactId: 'ct-tenant', role: 'khach_thue', fromDate: '2025-02-01', isCurrent: true },
  ],
  notes: 'GHI_CHU_NOI_BO_CAN: chu nha ky tinh hay tra gia',
  manualTags: ['khach_so_gia', 'cham_thanh_toan'],
  aiTags: ['tiem_nang_mua_may'],
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

const sampleMachine = {
  id: 'mac-6c1',
  apartmentId: 'apt-6c1',
  brand: 'Karofi',
  machineType: 'ro_de_gam',
  model: 'KAQ-U95 PRO',
  coreCount: 10,
  purchaseDate: { isoDate: '2024-01-15', precision: 'exact', label: '15/01/2024' },
  notes: 'GHI_CHU_NOI_BO_MAY: tu bep chat can mang keo cat ong',
  createdAt: '2024-01-15T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const sampleContacts = [
  {
    id: 'ct-owner',
    name: 'Chị Trúc Chủ Nhà',
    phone: '0983700089',
    source: 'zalo_tu_nhan',
    role: 'chu_nha',
    notes: 'GHI_CHU_CHU_NHA: goi sau 18h',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  },
  {
    id: 'ct-tenant',
    name: 'Anh Nam Khách Thuê',
    phone: '0912345678',
    source: 'khac',
    role: 'khach_thue',
    notes: 'GHI_CHU_KHACH_THUE: hay quen tra tien',
    createdAt: '2025-02-01T00:00:00.000Z',
    updatedAt: '2025-02-01T00:00:00.000Z',
  },
];

const sampleJobs = [
  // Việc 1 (cũ nhất): Lắp đặt / thay lõi thô + RO
  {
    id: 'j-1',
    apartmentId: 'apt-6c1',
    machineId: 'mac-6c1',
    contactId: 'ct-owner',
    serviceTypes: ['lap_dat'],
    items: [{ name: 'Máy Karofi KAQ-U95 PRO', group: 'may', quantity: 1, importPrice: 4_500_000, refPrice: 5_900_000 }],
    totalCost: 4_500_000,
    totalRefPrice: 5_900_000,
    collectedAmount: 5_850_000,
    commissionAmount: 200_000,
    profit: 1_150_000,
    status: 'da_xong',
    executionDate: '2024-01-15',
    coreGroupsReplaced: ['loi_tho', 'cum_chuc_nang', 'loi_ro'],
    paymentStatus: 'da_chuyen_khoan',
    paidAmount: 5_850_000,
    tdsFeed: 165,
    tdsAfterRo: 14,
    notes: 'GHI_CHU_VIEC_1: lai cao',
    createdAt: '2024-01-15T08:00:00.000Z',
    updatedAt: '2024-01-15T10:00:00.000Z',
  },
  // Việc 2: Thay lõi thô tháng 04/2025 -> nếu chỉ thay tới đây sẽ quá hạn
  {
    id: 'j-2',
    apartmentId: 'apt-6c1',
    machineId: 'mac-6c1',
    contactId: 'ct-tenant',
    serviceTypes: ['thay_loi'],
    items: [{ name: 'Karofi thường Duo 1-2-3', group: 'loi_tho', quantity: 1, importPrice: 90_000, refPrice: 300_000 }],
    totalCost: 90_000,
    totalRefPrice: 300_000,
    collectedAmount: 300_000,
    commissionAmount: 45_000,
    profit: 165_000,
    status: 'da_xong',
    executionDate: '2025-04-01',
    coreGroupsReplaced: ['loi_tho'],
    paymentStatus: 'da_thu_tien_mat',
    paidAmount: 300_000,
    tdsFeed: 158,
    tdsAfterRo: 18,
    tdsAfterFunctional: 42,
    thankYouSentAt: '2025-04-03T09:00:00.000Z',
    createdAt: '2025-04-01T08:00:00.000Z',
    updatedAt: '2025-04-01T10:00:00.000Z',
  },
  // Việc 3: Thay cụm chức năng 2025-06-25 (+18 tháng -> 2026-12-25 -> còn 13 ngày -> màu VÀNG sắp đến hạn!)
  {
    id: 'j-3',
    apartmentId: 'apt-6c1',
    machineId: 'mac-6c1',
    contactId: 'ct-owner',
    serviceTypes: ['thay_loi'],
    items: [{ name: 'Cụm chức năng 5-10', group: 'cum_chuc_nang', quantity: 1, importPrice: 350_000, refPrice: 850_000 }],
    totalCost: 350_000,
    totalRefPrice: 850_000,
    collectedAmount: 850_000,
    commissionAmount: 0,
    profit: 500_000,
    status: 'da_xong',
    executionDate: '2025-06-25',
    coreGroupsReplaced: ['cum_chuc_nang'],
    paymentStatus: 'thu_mot_phan',
    paidAmount: 500_000,
    createdAt: '2025-06-25T08:00:00.000Z',
    updatedAt: '2025-06-25T10:00:00.000Z',
  },
  // Việc 4 (mới nhất): Sửa chữa + thay lõi thô 2026-10-01 (+9 tháng -> 2027-07-01 -> màu XANH còn hạn!)
  // Lõi RO vẫn mốc 2024-01-15 (+24 tháng -> 2026-01-15 -> quá hạn 331 ngày -> màu ĐỎ!)
  {
    id: 'j-4',
    apartmentId: 'apt-6c1',
    machineId: 'mac-6c1',
    contactId: 'ct-tenant',
    serviceTypes: ['sua_chua', 'thay_loi'],
    items: [
      { name: 'Van áp thấp', group: 'phu_kien', quantity: 1, importPrice: 55_000, refPrice: 180_000 },
      { name: 'Karofi thường Duo 1-2-3', group: 'loi_tho', quantity: 1, importPrice: 90_000, refPrice: 300_000 },
    ],
    totalCost: 145_000,
    totalRefPrice: 480_000,
    collectedAmount: 480_000,
    commissionAmount: 0,
    profit: 335_000,
    status: 'da_xong',
    executionDate: '2026-10-01',
    coreGroupsReplaced: ['loi_tho'],
    paymentStatus: 'chua_thu',
    paidAmount: 0,
    tdsFeed: 170,
    tdsAfterRo: 22,
    actualCause: 'NGUYEN_NHAN_SU_CO_NOI_BO: van ap thap ket do nuoc yeu',
    notes: 'GHI_CHU_VIEC_4: khach hen cuoi thang chuyen khoan',
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
  },
  // Việc thuộc căn khác (KHÔNG được lọt vào dòng thời gian căn apt-6c1)
  {
    id: 'j-other',
    apartmentId: 'apt-other',
    machineId: 'mac-other',
    contactId: 'ct-other',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 300_000,
    commissionAmount: 0,
    profit: 300_000,
    status: 'da_xong',
    executionDate: '2026-11-01',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-11-01T08:00:00.000Z',
  },
];

const samplePhotos = [
  {
    id: 'ph-before',
    jobId: 'j-4',
    machineId: 'mac-6c1',
    apartmentId: 'apt-6c1',
    category: 'truoc',
    mimeType: 'image/jpeg',
    sizeBytes: 120_000,
    takenAt: '2026-10-01T08:15:00.000Z',
  },
  {
    id: 'ph-after',
    jobId: 'j-4',
    machineId: 'mac-6c1',
    apartmentId: 'apt-6c1',
    category: 'sau',
    mimeType: 'image/jpeg',
    sizeBytes: 115_000,
    takenAt: '2026-10-01T09:05:00.000Z',
  },
  {
    id: 'ph-receipt',
    jobId: 'j-4',
    machineId: 'mac-6c1',
    apartmentId: 'apt-6c1',
    category: 'phieu_dich_vu',
    mimeType: 'image/jpeg',
    sizeBytes: 150_000,
    takenAt: '2026-10-01T09:10:00.000Z',
  },
];

const sampleReminderCycles = [
  {
    id: 'mac-6c1__loi_ro',
    machineId: 'mac-6c1',
    apartmentId: 'apt-6c1',
    coreGroup: 'loi_ro',
    forDueDate: '2026-01-15',
    remindCount: 2,
    firstRemindedAt: '2026-01-16T08:00:00.000Z',
    lastRemindedAt: '2026-01-20T08:00:00.000Z',
    updatedAt: '2026-01-20T08:00:00.000Z',
  },
];

const sampleTroubleshootingLogs = [
  {
    id: 'ts-1',
    jobId: 'j-4',
    machineId: 'mac-6c1',
    apartmentId: 'apt-6c1',
    brand: 'Karofi',
    model: 'KAQ-U95 PRO',
    symptoms: ['May khong chay'],
    actualCause: 'SO_TAY_SU_CO_BI_MAT: hong van ap thap',
    date: '2026-10-01',
    createdAt: '2026-10-01T09:00:00.000Z',
  },
];

// =========================================================================
// 1. DÒNG THỜI GIAN THI CÔNG (thứ tự, đủ việc, lọc, mốc liên hệ, TDS, ảnh, TT)
// =========================================================================
console.log('\n=== 1. Dòng thời gian thi công trong Chi tiết căn ===');
{
  const tlWithMilestones = buildApartmentTimeline({
    apartmentId: 'apt-6c1',
    jobs: sampleJobs,
    photos: samplePhotos,
    reminderCycles: sampleReminderCycles,
    machines: [sampleMachine],
    troubleshootingLogs: sampleTroubleshootingLogs,
    filterServiceType: 'all',
    includeContactMilestones: true,
  });

  const jobEntries = tlWithMilestones.entries.filter((e) => e.kind === 'job');
  const milestoneEntries = tlWithMilestones.entries.filter((e) => e.kind === 'contact_milestone');

  check(
    'Đủ 4 việc của căn apt-6c1 (không lọt việc căn khác) và đúng thứ tự mới nhất ở trên',
    tlWithMilestones.totalJobsCount === 4 &&
      jobEntries.length === 4 &&
      jobEntries.map((e) => e.job.id).join(',') === 'j-4,j-3,j-2,j-1',
    `Thực tế: ${jobEntries.map((e) => e.job.id).join(',')}`
  );

  // Kiểm tra sắp xếp tổng thể (cả việc + mốc liên hệ) không tăng dần theo sortDate
  let sortedDesc = true;
  for (let i = 1; i < tlWithMilestones.entries.length; i++) {
    if (tlWithMilestones.entries[i].sortDate > tlWithMilestones.entries[i - 1].sortDate) {
      sortedDesc = false;
    }
  }
  check(
    'Xen kẽ mốc liên hệ (2 lần nhắc + 1 tin cảm ơn = 3 mốc) theo đúng thứ tự thời gian giảm dần',
    milestoneEntries.length === 3 && sortedDesc,
    `Milestones=${milestoneEntries.length}, sortedDesc=${sortedDesc}`
  );

  // Tắt công tắc mốc liên hệ
  const tlNoMilestones = buildApartmentTimeline({
    apartmentId: 'apt-6c1',
    jobs: sampleJobs,
    photos: samplePhotos,
    reminderCycles: sampleReminderCycles,
    machines: [sampleMachine],
    filterServiceType: 'all',
    includeContactMilestones: false,
  });
  check(
    'Công tắc tắt mốc liên hệ ẩn sạch mốc liên hệ, giữ nguyên đủ 4 việc',
    tlNoMilestones.entries.every((e) => e.kind === 'job') && tlNoMilestones.entries.length === 4
  );

  // Lọc theo loại việc (sửa chữa)
  const tlRepairOnly = buildApartmentTimeline({
    apartmentId: 'apt-6c1',
    jobs: sampleJobs,
    photos: samplePhotos,
    reminderCycles: sampleReminderCycles,
    machines: [sampleMachine],
    filterServiceType: 'sua_chua',
    includeContactMilestones: false,
  });
  const j4Entry = tlRepairOnly.entries[0];
  check(
    'Lọc theo loại việc (Sửa chữa) trả đúng việc j-4 kèm TDS 2 ô (bỏ ô trống), ảnh Trước/Sau (2 ảnh, không kèm phiếu), thanh toán khớp paymentEngine & nguyên nhân thực tế',
    tlRepairOnly.entries.length === 1 &&
      j4Entry.kind === 'job' &&
      j4Entry.job.id === 'j-4' &&
      j4Entry.tdsLines.length === 2 &&
      j4Entry.tdsLines[0].key === 'tdsFeed' &&
      j4Entry.tdsLines[1].key === 'tdsAfterRo' &&
      j4Entry.beforeAfterPhotos.length === 2 &&
      j4Entry.beforeAfterPhotos[0].category === 'truoc' &&
      j4Entry.beforeAfterPhotos[1].category === 'sau' &&
      j4Entry.paymentStatus === getEffectivePaymentStatus(sampleJobs[3]) &&
      j4Entry.remainingDebt === 480_000 &&
      j4Entry.actualCause === 'NGUYEN_NHAN_SU_CO_NOI_BO: van ap thap ket do nuoc yeu'
  );
}

// =========================================================================
// 2. SƠ ĐỒ TUỔI LÕI (khớp 100% dueEngine: ngày đến hạn, chu kỳ, màu)
// =========================================================================
console.log('\n=== 2. Sơ đồ tuổi lõi khớp dueEngine ===');
{
  const diagram = buildMachineCoreAgeDiagram({
    machine: sampleMachine,
    machineJobs: sampleJobs,
    settings,
    today: TODAY,
  });

  check('Sơ đồ đủ 3 nhóm lõi chuẩn (Lõi thô, Cụm chức năng, Lõi RO)', diagram.bars.length === 3);

  let allMatchDueEngine = true;
  for (const cg of ALL_CORE_GROUPS) {
    const expected = evaluateMachineCoreDue({
      machine: sampleMachine,
      coreGroup: cg,
      machineJobs: sampleJobs.filter((j) => j.machineId === sampleMachine.id),
      settings,
      today: TODAY,
    });
    const bar = diagram.bars.find((b) => b.coreGroup === cg);
    if (
      !bar ||
      bar.dueDate !== expected.dueDate ||
      bar.daysUntilDue !== expected.daysUntilDue ||
      bar.overdueDays !== expected.overdueDays ||
      bar.bucket !== expected.bucket
    ) {
      allMatchDueEngine = false;
    }
  }
  check('Ngày đến hạn, daysUntilDue, overdueDays và bucket của cả 3 lõi khớp 100% dueEngine', allMatchDueEngine);

  const thoBar = diagram.bars.find((b) => b.coreGroup === 'loi_tho');
  const cnBar = diagram.bars.find((b) => b.coreGroup === 'cum_chuc_nang');
  const roBar = diagram.bars.find((b) => b.coreGroup === 'loi_ro');

  check(
    'Lõi thô còn hạn >30 ngày -> màu xanh (green), ghi "Còn X ngày" và có đủ 3 chấm lịch sử thay (2024-01-15, 2025-04-01, 2026-10-01)',
    thoBar?.statusColor === 'green' &&
      thoBar?.statusText === `Còn ${thoBar?.daysUntilDue} ngày` &&
      thoBar?.historyDots.length === 3 &&
      thoBar?.dueDate === '2027-07-01',
    JSON.stringify({ color: thoBar?.statusColor, text: thoBar?.statusText, dots: thoBar?.historyDots.length, due: thoBar?.dueDate })
  );

  check(
    'Cụm chức năng còn 13 ngày (≤30 ngày) -> màu vàng (yellow), ghi "Còn 13 ngày", hạn 2026-12-25',
    cnBar?.statusColor === 'yellow' &&
      cnBar?.statusText === 'Còn 13 ngày' &&
      cnBar?.dueDate === '2026-12-25',
    JSON.stringify({ color: cnBar?.statusColor, text: cnBar?.statusText, due: cnBar?.dueDate })
  );

  check(
    'Lõi RO quá hạn (hạn 2026-01-15) -> màu đỏ (red), thanh tiến độ 100%, ghi "Quá X ngày"',
    roBar?.statusColor === 'red' &&
      roBar?.progressPercent === 100 &&
      roBar?.statusText === `Quá ${roBar?.overdueDays} ngày` &&
      roBar?.dueDate === '2026-01-15',
    JSON.stringify({ color: roBar?.statusColor, text: roBar?.statusText, due: roBar?.dueDate })
  );
}

// =========================================================================
// 3. CHẾ ĐỘ "CHO KHÁCH XEM" & HỒ SƠ MÁY — CHỐNG RÒ RỈ DỮ LIỆU NHẠY CẢM 100%
// =========================================================================
console.log('\n=== 3. Chế độ Cho khách xem & ảnh Hồ sơ máy (chống rò rỉ nội bộ) ===');
{
  const cvModel = buildCustomerViewModel({
    apartment: sampleApt,
    machines: [sampleMachine],
    jobs: sampleJobs,
    photos: samplePhotos,
    settings,
    today: TODAY,
  });

  const serializedJson = JSON.stringify(cvModel);
  const plainText = buildCustomerViewPlainText(cvModel);
  const combinedCheckStr = `${serializedJson}\n${plainText}`;

  // Danh sách chuỗi NHẠY CẢM tuyệt đối KHÔNG ĐƯỢC xuất hiện
  const forbiddenStrings = [
    // Giá tiền / vốn / lãi / hoa hồng
    '5.850.000',
    '5850000',
    '4.500.000',
    '4500000',
    '1.150.000',
    '1150000',
    '300.000',
    '300000',
    '480.000',
    '480000',
    '850.000',
    '850000',
    '90000',
    '45000',
    '200000',
    // Trạng thái thanh toán
    PAYMENT_STATUS_LABELS.chua_thu,
    PAYMENT_STATUS_LABELS.thu_mot_phan,
    PAYMENT_STATUS_LABELS.da_thu_tien_mat,
    PAYMENT_STATUS_LABELS.da_chuyen_khoan,
    'paymentStatus',
    'collectedAmount',
    'totalCost',
    'commissionAmount',
    'profit',
    // Nhãn riêng tư (key + nhãn tiếng Việt)
    ...PRIVATE_CUSTOMER_TAGS,
    ...PRIVATE_CUSTOMER_TAGS.map((t) => CUSTOMER_TAG_LABELS[t]),
    // Ghi chú nội bộ (căn, máy, việc, liên hệ)
    'GHI_CHU_NOI_BO_CAN',
    'GHI_CHU_NOI_BO_MAY',
    'GHI_CHU_VIEC_1',
    'GHI_CHU_VIEC_4',
    'GHI_CHU_CHU_NHA',
    'GHI_CHU_KHACH_THUE',
    // Sổ tay sự cố / nguyên nhân nội bộ
    'NGUYEN_NHAN_SU_CO_NOI_BO',
    'SO_TAY_SU_CO_BI_MAT',
    'actualCause',
    // Mốc liên hệ
    'Đã nhắc lần 1',
    'Đã nhắc lần 2',
    'thankYouSentAt',
    'firstRemindedAt',
    // SĐT chủ nhà & khách thuê (SĐT người khác)
    '0983700089',
    '0912345678',
    'Chị Trúc Chủ Nhà',
    'Anh Nam Khách Thuê',
  ];

  const leaked = forbiddenStrings.filter((token) => combinedCheckStr.includes(token));
  check(
    'Chế độ Cho khách xem & dữ liệu ảnh Hồ sơ máy KHÔNG rò rỉ bất kỳ giá/thanh toán/vốn/hoa hồng/nhãn riêng tư/ghi chú nội bộ/Sổ tay sự cố/mốc liên hệ/SĐT người khác nào',
    leaked.length === 0,
    leaked.length > 0 ? `Bị lọt: ${leaked.join(', ')}` : ''
  );

  check(
    'Vẫn đầy đủ nội dung hợp lệ: Hồ sơ của tôi, thông tin máy, sơ đồ tuổi lõi, TDS, lịch sử 4 việc rút gọn và ảnh Trước/Sau (không kèm ảnh phiếu)',
    cvModel.shopName === 'Dịch vụ Lọc Nước Hoàng Tâm' &&
      cvModel.shopPhone === '0909111222' &&
      cvModel.machines.length === 1 &&
      cvModel.machines[0].coreDiagram.length === 3 &&
      cvModel.timeline.length === 4 &&
      cvModel.featuredBeforeAfterPhotos.length === 2 &&
      cvModel.featuredBeforeAfterPhotos.every((p) => p.category === 'truoc' || p.category === 'sau') &&
      plainText.includes('HỒ SƠ MÁY LỌC NƯỚC') &&
      plainText.includes('Karofi') &&
      plainText.includes('0909111222')
  );
}

// =========================================================================
// 4. LỊCH THI CÔNG TỔNG — ĐẾM ĐÚNG THEO NGÀY/LOẠI & KHỚP DỮ LIỆU EXCEL CŨ (92 VIỆC)
// =========================================================================
console.log('\n=== 4. Lịch thi công tổng & đối chiếu dữ liệu Excel thật (92 việc) ===');
{
  // Kiểm tra trên dữ liệu mẫu nhỏ
  const calOct = buildWorkCalendarMonth({
    monthKey: '2026-10',
    jobs: sampleJobs,
    apartments: [sampleApt],
    contacts: sampleContacts,
    statusScope: 'da_xong',
  });
  const oct1Jobs = calOct.jobsByDate.get('2026-10-01') ?? [];
  check(
    'Lịch tháng 2026-10 gom đúng việc vào ngày 01/10/2026, nhận đúng tòa "Rivana – Tòa A2" và đủ 2 loại việc (sửa chữa + thay lõi)',
    calOct.totalJobsInMonth === 1 &&
      oct1Jobs.length === 1 &&
      oct1Jobs[0].buildingLabel === 'Rivana – Tòa A2' &&
      calOct.countsByServiceType.sua_chua === 1 &&
      calOct.countsByServiceType.thay_loi === 1 &&
      extractApartmentBuilding(sampleApt).label === 'Rivana – Tòa A2'
  );

  // Kiểm tra lọc tòa & lọc loại
  const calFilteredOtherBldg = buildWorkCalendarMonth({
    monthKey: '2026-10',
    jobs: sampleJobs,
    apartments: [sampleApt],
    contacts: sampleContacts,
    filterBuildingKey: 'khac',
    statusScope: 'da_xong',
  });
  check(
    'Lọc theo tòa khác không trả về việc của Rivana – Tòa A2',
    calFilteredOtherBldg.totalJobsInMonth === 0
  );

  // Đối chiếu trực tiếp file Excel thật (92 việc Đã xong)
  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const buf = fs.readFileSync(xlsxPath);
    const wb = XLSX.read(buf, { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
    const doneJobs = parsed.jobs.filter((j) => !j.deleted && j.status === 'da_xong');

    const allMonths = summarizeAllCalendarMonths({
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      statusScope: 'da_xong',
    });

    // Đếm thủ công số việc theo từng ngày và theo từng loại việc trên 92 việc Excel
    const manualByDay = new Map();
    const manualByType = { thay_loi: 0, sua_chua: 0, lap_dat: 0, bao_hanh: 0, tu_van: 0 };
    for (const j of doneJobs) {
      const d = (j.executionDate || j.contactDate || '').slice(0, 10);
      manualByDay.set(d, (manualByDay.get(d) || 0) + 1);
      const types = j.serviceTypes && j.serviceTypes.length > 0 ? j.serviceTypes : ['thay_loi'];
      for (const t of new Set(types)) {
        manualByType[t] = (manualByType[t] || 0) + 1;
      }
    }

    // Kiểm tra tổng mọi ngày trong lưới lịch tháng khớp 100% manualByDay
    let allDaysMatch = true;
    let totalInGridCells = 0;
    for (const [, mData] of allMonths.byMonth) {
      for (const cell of mData.gridCells) {
        if (!cell.inCurrentMonth) continue;
        totalInGridCells += cell.jobs.length;
        const expectedDayCount = manualByDay.get(cell.dateISO) || 0;
        if (cell.jobs.length !== expectedDayCount) {
          allDaysMatch = false;
        }
      }
    }

    const allTypesMatch = SERVICE_TYPE_ORDER.every(
      (t) => allMonths.countsByServiceType[t] === manualByType[t]
    );
    const primarySum = SERVICE_TYPE_ORDER.reduce(
      (s, t) => s + allMonths.primaryCountsByServiceType[t],
      0
    );

    check(
      'Lịch thi công tổng khớp 100% dữ liệu Excel thật: tổng 92 việc, đúng từng ngày và đúng số lượng theo từng loại việc',
      doneJobs.length === 92 &&
        allMonths.totalJobs === 92 &&
        totalInGridCells === 92 &&
        primarySum === 92 &&
        allDaysMatch &&
        allTypesMatch,
      `done=${doneJobs.length}, total=${allMonths.totalJobs}, grid=${totalInGridCells}, primarySum=${primarySum}, daysMatch=${allDaysMatch}, typesMatch=${allTypesMatch}`
    );

    // Kiểm tra 1 tháng cụ thể có nhiều việc nhất (2025-03 có 14 việc) khi lọc theo tòa & loại
    const mar2025 = buildWorkCalendarMonth({
      monthKey: '2025-03',
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      statusScope: 'da_xong',
    });
    const sumByBuildingInMar = mar2025.buildingOptions.reduce((sum, opt) => {
      const sub = buildWorkCalendarMonth({
        monthKey: '2025-03',
        jobs: parsed.jobs,
        apartments: parsed.apartments,
        contacts: parsed.contacts,
        filterBuildingKey: opt.key,
        statusScope: 'da_xong',
      });
      return sum + sub.totalJobsInMonth;
    }, 0);
    check(
      'Lọc theo từng tòa trong tháng 03/2025 (14 việc) cộng lại khớp chính xác tổng tháng không mất hay nhân đôi việc',
      mar2025.totalJobsInMonth === 14 && sumByBuildingInMar === 14,
      `mar2025=${mar2025.totalJobsInMonth}, sumByBldg=${sumByBuildingInMar}`
    );
  } else {
    console.log('  [SKIP] Không tìm thấy file Excel thật tại thư mục gốc.');
  }
}

// =========================================================================
// 5. XÁC NHẬN KHÔNG THAY ĐỔI SCHEMA DEXIE & SYNC SCHEMA VERSION
// =========================================================================
console.log('\n=== 5. Xác nhận nguyên tắc CHỈ ĐỌC (không đổi schema Dexie / sync) ===');
{
  const dbSource = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');
  const hasVersion12 = dbSource.includes('this.version(12).stores(');
  const syncedTableMatches = dbSource.match(/export const SYNCED_TABLE_NAMES = \[([\s\S]*?)\] as const;/);
  const syncedTables = syncedTableMatches
    ? Array.from(syncedTableMatches[1].matchAll(/'([^']+)'/g)).map((m) => m[1])
    : [];

  check(
    `6C.1 giữ nguyên lịch sử Dexie v12; danh sách bảng đồng bộ (${SCHEMA_FIXTURE.syncedTables.length}) & CURRENT_SYNC_SCHEMA_VERSION (${SCHEMA_FIXTURE.syncSchemaVersion}) khớp chính xác fixture chuẩn`,
    hasVersion12 &&
      JSON.stringify(syncedTables) === JSON.stringify(SCHEMA_FIXTURE.syncedTables) &&
      CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
    `v12=${hasVersion12}, syncedTables=${syncedTables.length}/${SCHEMA_FIXTURE.syncedTables.length}, syncSchema=${CURRENT_SYNC_SCHEMA_VERSION}`
  );
}

// =========================================================================
// 6. VÁ 6C.1: CHẶN NÚT / CỬ CHỈ QUAY LẠI (BACK / POPSTATE) Ở CHO KHÁCH XEM
// =========================================================================
console.log('\n=== 6. Chặn nút / cử chỉ Quay lại (Android Back / popstate) ở Chế độ Cho khách xem ===');
{
  const cvPath = path.resolve(process.cwd(), 'src/components/CustomerViewModal.tsx');
  const cvSource = fs.readFileSync(cvPath, 'utf8');

  const hasBackGuardHook =
    cvSource.includes('setupCustomerViewBackGuard') &&
    cvSource.includes('pushState') &&
    cvSource.includes('popstate') &&
    cvSource.includes('Bấm giữ 2 giây để thoát');

  check(
    'CustomerViewModal.tsx có cơ chế chặn Quay lại (pushState + popstate) và nhắc "Bấm giữ 2 giây để thoát"',
    hasBackGuardHook,
    'Chưa có setupCustomerViewBackGuard / pushState / popstate trong CustomerViewModal.tsx'
  );

  // Tách & chạy trực tiếp hàm setupCustomerViewBackGuard trên mock window/history mô phỏng Android Back
  const fnMatch = cvSource.match(
    /export function setupCustomerViewBackGuard[\s\S]*?\n\}/
  );
  if (!fnMatch) {
    check(
      'Thực thi runtime setupCustomerViewBackGuard: vuốt/bấm Quay lại nhiều lần KHÔNG thoát & luôn hiện nhắc, chỉ giữ 2 giây mới thoát',
      false,
      'Chưa export hàm setupCustomerViewBackGuard trong CustomerViewModal.tsx'
    );
  } else {
    const esbuild = await import('esbuild');
    const transformed = esbuild.transformSync(fnMatch[0], {
      loader: 'ts',
      format: 'esm',
    });
    const dataUrl = `data:text/javascript;base64,${Buffer.from(transformed.code, 'utf8').toString('base64')}`;
    const mod = await import(dataUrl);

    // Mock window + history giống trình duyệt Android Chrome / PWA
    const stack = [{ page: 'apartment_detail' }];
    let index = 0;
    const listeners = new Set();
    let blockedCount = 0;
    let closedByBack = false;

    const mockWin = {
      location: { href: 'https://app.local/#apt' },
      history: {
        get state() {
          return stack[index];
        },
        get length() {
          return stack.length;
        },
        pushState(state) {
          stack.splice(index + 1);
          stack.push(state);
          index = stack.length - 1;
        },
        back() {
          if (index > 0) {
            index--;
            for (const fn of Array.from(listeners)) {
              fn({ state: stack[index] });
            }
          }
        },
      },
      addEventListener(type, fn) {
        if (type === 'popstate') listeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'popstate') listeners.delete(fn);
      },
    };

    const guard = mod.setupCustomerViewBackGuard(mockWin, () => {
      blockedCount++;
    });

    const pushedOnMount = index === 1 && Boolean(mockWin.history.state?.customerViewLock);

    // Giả lập khách vuốt cạnh / bấm nút Quay lại 3 lần liên tiếp
    mockWin.history.back();
    mockWin.history.back();
    mockWin.history.back();
    if (index === 0) closedByBack = true;

    const stayedLockedAfter3Backs =
      !closedByBack &&
      index === 1 &&
      Boolean(mockWin.history.state?.customerViewLock) &&
      blockedCount === 3;

    // Giả lập chủ app bấm giữ đủ 2 giây để thoát
    guard.releaseForHoldExit();
    const cleanedUpAfterHoldExit =
      listeners.size === 0 && index === 0 && mockWin.history.state?.page === 'apartment_detail';

    check(
      'Thực thi runtime setupCustomerViewBackGuard: vuốt/bấm Quay lại 3 lần KHÔNG thoát & báo nhắc đủ 3 lần; giữ 2 giây mới gỡ chốt và thoát sạch',
      pushedOnMount && stayedLockedAfter3Backs && cleanedUpAfterHoldExit,
      JSON.stringify({
        pushedOnMount,
        stayedLockedAfter3Backs,
        blockedCount,
        index,
        listenersSize: listeners.size,
        cleanedUpAfterHoldExit,
      })
    );
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6C.1: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
