/**
 * Bộ kiểm thử tự động Chặng 6C.2: Nhập bù việc cũ (6 tháng chưa nhập)
 * Chạy bằng: node scripts/test-stage6c2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import * as backfillEngine from '../src/utils/backfillEngine.ts';
const {
  addIgnoredBankSender,
  buildDraftsFromBankTransactions,
  buildDraftsFromZaloExtractions,
  buildRealJobFromBackfillDraft,
  computeBackfillDueImpact,
  groupPhotosIntoBackfillDrafts,
  isDraftReadyToSave,
  markPossibleDuplicateDrafts,
  mergeBackfillDrafts,
  parseBankStatementWorkbook,
  resolveBackfillDraftItems,
} = backfillEngine;
import { buildCareList } from '../src/utils/careListEngine.ts';
import { buildReferrerCommissionStatement } from '../src/utils/commissionStatement.ts';
import { evaluateApartmentTags } from '../src/utils/customerTagEngine.ts';
import { evaluateMachineCoreDue } from '../src/utils/dueEngine.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  extractExifDateFromArrayBuffer,
  readPhotoTimestampFromFile,
} from '../src/utils/exifReader.ts';
import { computeJobStockDeltaMovements } from '../src/utils/inventoryEngine.ts';
import {
  computeReceivablesSummary,
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
} from '../src/utils/paymentEngine.ts';
import { CURRENT_SYNC_SCHEMA_VERSION } from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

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

/** Tạo buffer JPEG tối giản có chứa đúng segment APP1 EXIF với tag DateTimeOriginal (0x9003) */
function buildSyntheticJpegWithExif(exifDateStr) {
  // Cấu trúc TIFF Little-Endian (II):
  // 0..7: Header "II", 0x002A, offset IFD0 = 8
  // 8..25: IFD0 (1 entry: tag 0x9003 DateTimeOriginal, type ASCII=2, count=20, valueOffset=26) + nextIFD=0
  // 26..45: ASCII string "YYYY:MM:DD HH:mm:ss\0" (20 bytes)
  const dateBytes = Buffer.from(`${exifDateStr}\0`, 'ascii');
  const tiffLen = 26 + dateBytes.length;
  const app1PayloadLen = 6 + tiffLen; // "Exif\0\0" + TIFF
  const totalLen = 2 + 2 + 2 + app1PayloadLen + 2; // SOI + APP1 marker + length + payload + EOI

  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  let pos = 0;
  // SOI
  view.setUint16(pos, 0xffd8, false);
  pos += 2;
  // APP1 marker + length (bao gồm 2 byte length)
  view.setUint16(pos, 0xffe1, false);
  pos += 2;
  view.setUint16(pos, app1PayloadLen + 2, false);
  pos += 2;
  // "Exif\0\0"
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], pos);
  pos += 6;
  const tiffStart = pos;
  // TIFF header II
  buf.set([0x49, 0x49], tiffStart);
  view.setUint16(tiffStart + 2, 0x002a, true);
  view.setUint32(tiffStart + 4, 8, true);
  // IFD0: 1 entry
  view.setUint16(tiffStart + 8, 1, true);
  view.setUint16(tiffStart + 10, 0x9003, true); // DateTimeOriginal
  view.setUint16(tiffStart + 12, 2, true); // ASCII
  view.setUint32(tiffStart + 14, dateBytes.length, true);
  view.setUint32(tiffStart + 18, 26, true); // valueOffset
  view.setUint32(tiffStart + 22, 0, true); // next IFD
  // Date string
  buf.set(dateBytes, tiffStart + 26);
  // EOI
  view.setUint16(tiffStart + tiffLen, 0xffd9, false);
  return buf;
}

const TODAY = '2026-12-13';

const apt1 = {
  id: 'apt-a2',
  project: 'Rivana',
  unitCode: 'A2.23.08',
  normalizedUnitCode: 'A2.23.08',
  detailAddress: 'A2.23.08 Rivana',
  ownerContactId: 'ct-truc',
  occupancyHistory: [{ contactId: 'ct-truc', role: 'chu_nha', isCurrent: true }],
  defaultReferrerId: 'ref-uyen',
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const apt2 = {
  id: 'apt-b1',
  project: 'Rivana',
  unitCode: 'B.10.05',
  normalizedUnitCode: 'B.10.05',
  detailAddress: 'B.10.05 Rivana',
  ownerContactId: 'ct-minh',
  occupancyHistory: [{ contactId: 'ct-minh', role: 'chu_nha', isCurrent: true }],
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const mac1 = {
  id: 'mac-a2',
  apartmentId: 'apt-a2',
  brand: 'Karofi',
  model: 'KAQ-U95',
  purchaseDate: { isoDate: '2024-01-01', precision: 'exact', label: '01/01/2024' },
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const mac2 = {
  id: 'mac-b1',
  apartmentId: 'apt-b1',
  brand: 'Kangaroo',
  model: 'KG100HA',
  purchaseDate: { isoDate: '2024-01-01', precision: 'exact', label: '01/01/2024' },
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const contacts = [
  { id: 'ct-truc', name: 'Chị Trúc', phone: '0983700089', role: 'chu_nha', source: 'zalo_tu_nhan', createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-01T00:00:00Z' },
  { id: 'ct-minh', name: 'Anh Minh Hoàng', phone: '0911222333', role: 'chu_nha', source: 'khac', createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-01T00:00:00Z' },
];

const referrers = [
  { id: 'ref-uyen', name: 'Uyên', customCommissionType: 'default', createdAt: '2024-01-01T00:00:00Z' },
];

// =========================================================================
// 1. NGUỒN ẢNH ĐIỆN THOẠI: ĐỌC EXIF TRÊN MÁY, MẤT EXIF GẮN CỜ & GOM NHÓM <= 2 GIỜ
// =========================================================================
console.log('\n=== 1. Đọc EXIF trên máy, cờ mất EXIF & gom ảnh cách nhau <= 2 giờ ===');
{
  const jpeg1 = buildSyntheticJpegWithExif('2026:08:15 09:10:00');
  const jpeg2 = buildSyntheticJpegWithExif('2026:08:15 10:35:00'); // cách 1h25p -> cùng nhóm
  const jpeg3 = buildSyntheticJpegWithExif('2026:08:15 15:00:00'); // cách > 2h -> nhóm riêng
  const noExifBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // PNG không EXIF

  const ts1 = extractExifDateFromArrayBuffer(jpeg1);
  const ts2 = extractExifDateFromArrayBuffer(jpeg2);
  const ts3 = extractExifDateFromArrayBuffer(jpeg3);
  const tsNoExif = await readPhotoTimestampFromFile({
    arrayBuffer: async () => noExifBytes.buffer,
    lastModified: Date.parse('2026-08-20T04:00:00Z'), // 11:00 giờ VN
  });

  check(
    'Đọc đúng ngày giờ chụp EXIF trực tiếp từ JPEG (không cần AI)',
    ts1?.dateISO === '2026-08-15' &&
      ts1?.timeHHmm === '09:10' &&
      ts1?.fromExif === true &&
      ts1?.dateUncertain === false &&
      ts2?.timeHHmm === '10:35'
  );

  check(
    'Ảnh mất EXIF tự dùng ngày sửa file (lastModified) và gắn cờ "ngày không chắc" (dateUncertain = true)',
    tsNoExif.fromExif === false &&
      tsNoExif.dateUncertain === true &&
      tsNoExif.dateISO === '2026-08-20'
  );

  const grouped = groupPhotosIntoBackfillDrafts([
    { id: 'p1', fileName: '1.jpg', dateISO: ts1.dateISO, timeHHmm: ts1.timeHHmm, takenAtISO: ts1.takenAtISO, epochMs: ts1.epochMs, dateUncertain: false, mimeType: 'image/jpeg', sizeBytes: 100_000 },
    { id: 'p2', fileName: '2.jpg', dateISO: ts2.dateISO, timeHHmm: ts2.timeHHmm, takenAtISO: ts2.takenAtISO, epochMs: ts2.epochMs, dateUncertain: false, mimeType: 'image/jpeg', sizeBytes: 120_000 },
    { id: 'p3', fileName: '3.jpg', dateISO: ts3.dateISO, timeHHmm: ts3.timeHHmm, takenAtISO: ts3.takenAtISO, epochMs: ts3.epochMs, dateUncertain: false, mimeType: 'image/jpeg', sizeBytes: 110_000 },
    { id: 'p4', fileName: '4.png', dateISO: tsNoExif.dateISO, timeHHmm: tsNoExif.timeHHmm, takenAtISO: tsNoExif.takenAtISO, epochMs: tsNoExif.epochMs, dateUncertain: true, mimeType: 'image/jpeg', sizeBytes: 90_000 },
  ]);

  check(
    'Gom đúng 2 ảnh cùng ngày cách nhau 1h25p thành 1 nháp, tách ảnh cách >2h và tách ảnh ngày khác (có cờ dateUncertain)',
    grouped.length === 3 &&
      grouped[0].photos.length === 2 &&
      grouped[0].dateISO === '2026-08-15' &&
      grouped[0].dateUncertain === false &&
      grouped[1].photos.length === 1 &&
      grouped[1].dateISO === '2026-08-15' &&
      grouped[2].photos.length === 1 &&
      grouped[2].dateISO === '2026-08-20' &&
      grouped[2].dateUncertain === true,
    JSON.stringify(grouped.map((g) => ({ d: g.dateISO, n: g.photos.length, u: g.dateUncertain })))
  );
}

// =========================================================================
// 2. NGUỒN SAO KÊ NGÂN HÀNG: CHỈ TIỀN VÀO, NHỚ "KHÔNG PHẢI KHÁCH", TỰ GỢI Ý CĂN
// =========================================================================
console.log('\n=== 2. Đọc sao kê Excel mẫu (chỉ tiền vào, nhớ Không phải khách, gợi ý căn) ===');
{
  const sheetData = [
    ['SAO KÊ TÀI KHOẢN NGÂN HÀNG'],
    ['Ngày GD', 'Ghi nợ (Tiền ra)', 'Ghi có (Tiền vào)', 'Người chuyển', 'Nội dung'],
    ['16/08/2026', '', '300,000', 'NGUYEN THI TRUC', 'A2.23.08 thanh toan thay loi'],
    ['17/08/2026', '500,000', '', 'RUT TIEN ATM', 'Rut tien mat'],
    ['18/08/2026', '', '2,000,000', 'NGUYEN VAN NHA', 'Chuyen tien cho vo'],
    ['19/08/2026', '', '450,000', 'TRAN MINH HOANG', 'Thanh toan sua may loc nuoc'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'SaoKe');

  const firstParse = parseBankStatementWorkbook(wb, XLSX, { ignoredSenders: [] });
  check(
    'Đọc sao kê Excel trên máy: CHỈ lấy 3 giao dịch tiền vào, bỏ qua 1 giao dịch tiền ra',
    firstParse.transactions.length === 3 &&
      firstParse.skippedOutgoingCount === 1 &&
      firstParse.transactions[0].dateISO === '2026-08-16' &&
      firstParse.transactions[0].amount === 300_000,
    JSON.stringify({ count: firstParse.transactions.length, out: firstParse.skippedOutgoingCount })
  );

  // Đánh dấu "NGUYEN VAN NHA" là Không phải khách -> lần sau tự bỏ qua!
  const ignoredList = addIgnoredBankSender([], 'NGUYEN VAN NHA');
  const secondParse = parseBankStatementWorkbook(wb, XLSX, { ignoredSenders: ignoredList });
  check(
    'Sau khi bấm "Không phải khách" (NGUYEN VAN NHA), lần đọc lại sao kê tự động bỏ qua người chuyển đó',
    secondParse.transactions.length === 2 &&
      secondParse.skippedIgnoredSenderCount === 1 &&
      !secondParse.transactions.some((t) => (t.senderName || '').includes('NGUYEN VAN NHA'))
  );

  const bankDrafts = buildDraftsFromBankTransactions({
    transactions: secondParse.transactions,
    apartments: [apt1, apt2],
    machines: [mac1, mac2],
    contacts,
  });
  check(
    'Tự gợi ý đúng căn từ nội dung CK (A2.23.08) và từ tên người chuyển (Minh Hoàng -> B.10.05)',
    bankDrafts[0].matchedApartmentId === 'apt-a2' &&
      bankDrafts[0].paymentStatus === 'da_chuyen_khoan' &&
      bankDrafts[1].matchedApartmentId === 'apt-b1',
    JSON.stringify(bankDrafts.map((d) => ({ apt: d.matchedApartmentId, pay: d.paymentStatus })))
  );
}

// =========================================================================
// 3. GHÉP 3 NGUỒN (ẢNH + ZALO + NGÂN HÀNG) THÀNH 1 NHÁP & CHỐNG TRÙNG 2 MÁY
// =========================================================================
console.log('\n=== 3. Ghép 3 nguồn thành 1 nháp & phát hiện trùng (cùng máy + máy kia) ===');
{
  const photoDrafts = groupPhotosIntoBackfillDrafts([
    {
      id: 'ph-a2-1',
      fileName: 'truoc.jpg',
      dateISO: '2026-08-15',
      timeHHmm: '09:00',
      takenAtISO: '2026-08-15T09:00:00',
      epochMs: Date.parse('2026-08-15T09:00:00+07:00'),
      dateUncertain: false,
      mimeType: 'image/jpeg',
      sizeBytes: 150_000,
    },
  ]);
  // Giả lập AI đọc ảnh ra mã căn A2.23.08
  photoDrafts[0].matchedApartmentId = 'apt-a2';
  photoDrafts[0].unitCode = 'A2.23.08';
  photoDrafts[0].normalizedUnitCode = 'A2.23.08';

  // Giả lập AI đọc ảnh Zalo (ngày 15/08, chốt thay 3 lõi thô 300k)
  const zaloDrafts = buildDraftsFromZaloExtractions({
    items: [
      {
        unitCode: 'A2.23.08',
        customerName: 'Chị Trúc',
        role: 'chu_nha',
        dateISO: '2026-08-15',
        dateUncertain: false,
        serviceTypes: ['thay_loi'],
        coreGroups: ['loi_tho'],
        amount: 300_000,
        summary: 'Khách chốt thay 3 lõi thô Karofi 300k',
      },
      {
        // Ca Zalo không có ngày -> phải gắn cờ dateUncertain, không tự đoán ngày!
        unitCode: 'B.10.05',
        customerName: 'Anh Minh',
        role: 'chu_nha',
        dateISO: undefined,
        dateUncertain: true,
        serviceTypes: ['sua_chua'],
        summary: 'Khách báo máy kêu to',
      },
    ],
    apartments: [apt1, apt2],
    machines: [mac1, mac2],
    contacts,
  });

  check(
    'Zalo thiếu ngày gắn cờ dateUncertain = true, không tự đoán ngày',
    zaloDrafts[1].dateUncertain === true && zaloDrafts[1].dateISO === undefined
  );

  // Giao dịch ngân hàng ngày 16/08 (lệch 1 ngày <= 3 ngày), cùng căn & cùng 300k
  const bankDrafts = buildDraftsFromBankTransactions({
    transactions: [
      {
        id: 'tx-1',
        dateISO: '2026-08-16',
        amount: 300_000,
        content: 'A2.23.08 chuyen khoan thay loi',
        senderName: 'NGUYEN THI TRUC',
        referenceCode: 'FT260816001',
      },
    ],
    apartments: [apt1, apt2],
    machines: [mac1, mac2],
    contacts,
  });

  const merged = mergeBackfillDrafts([...photoDrafts, ...zaloDrafts, ...bankDrafts]);
  const mergedA2 = merged.find((d) => d.matchedApartmentId === 'apt-a2');

  check(
    'Ghép 3 nguồn (📷 ảnh + 💬 Zalo + 💳 ngân hàng) cùng căn lệch 1 ngày thành DUY NHẤT 1 nháp đủ 3 biểu tượng nguồn',
    merged.length === 2 &&
      Boolean(mergedA2) &&
      mergedA2.sources.join(',') === 'photo,zalo,bank' &&
      mergedA2.collectedAmount === 300_000 &&
      mergedA2.paymentStatus === 'da_chuyen_khoan' &&
      mergedA2.paidDate === '2026-08-16' &&
      mergedA2.photos.length === 1 &&
      isDraftReadyToSave(mergedA2),
    JSON.stringify({ len: merged.length, a2Sources: mergedA2?.sources, pay: mergedA2?.paymentStatus })
  );

  // Kiểm tra phát hiện trùng với việc ĐÃ CÓ trên máy này và việc ĐỒNG BỘ từ máy kia (device-B)
  const existingJobsFromLocalAndRemote = [
    {
      id: 'job-remote-b',
      apartmentId: 'apt-a2',
      machineId: 'mac-a2',
      contactId: 'ct-truc',
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 90_000,
      totalRefPrice: 300_000,
      collectedAmount: 300_000,
      commissionAmount: 0,
      profit: 210_000,
      status: 'da_xong',
      executionDate: '2026-08-17', // lệch 2 ngày <= 3 ngày so với 2026-08-15
      coreGroupsReplaced: ['loi_tho'],
      deviceId: 'device-B',
      createdAt: '2026-08-17T08:00:00Z',
      updatedAt: '2026-08-17T08:00:00Z',
    },
  ];
  const checkedDup = markPossibleDuplicateDrafts({
    drafts: [mergedA2],
    existingJobs: existingJobsFromLocalAndRemote,
    apartments: [apt1, apt2],
  });
  check(
    'Phát hiện trùng với việc đã có (kể cả việc đồng bộ từ máy kia, lệch <= 3 ngày) -> đánh dấu possibleDuplicate & mặc định Bỏ (skipped)',
    checkedDup[0].possibleDuplicate === true &&
      checkedDup[0].duplicateJobId === 'job-remote-b' &&
      checkedDup[0].status === 'skipped'
  );
}

// =========================================================================
// 4. QUY TẮC VIỆC NHẬP BÙ (ĐÃ THU, KHÔNG TRỪ KHO, KHÔNG NỢ/CẢM ƠN/CHẬM TT, DUEENGINE TÍNH LẠI)
// =========================================================================
console.log('\n=== 4. Quy tắc việc nhập bù: Đã thu, không trừ kho, không công nợ/tin cảm ơn/Chậm TT, dueEngine tính lại ===');
{
  // (a) Nháp khớp giao dịch ngân hàng -> mặc định Đã chuyển khoản đúng ngày & số tiền
  const draftBankMatched = {
    id: 'd-bank',
    sources: ['photo', 'bank'],
    status: 'pending',
    dateISO: '2026-12-12', // 1 ngày trước TODAY để test không tạo tin cảm ơn!
    dateUncertain: false,
    matchedApartmentId: 'apt-a2',
    matchedMachineId: 'mac-a2',
    matchedContactId: 'ct-truc',
    serviceTypes: ['thay_loi'],
    coreGroupsReplaced: ['loi_tho'],
    items: [],
    collectedAmount: 300_000,
    paymentStatus: 'da_chuyen_khoan',
    paidDate: '2026-12-12',
    deductInventory: false,
    attachPhotos: true,
    photos: [],
    bankTransaction: {
      id: 'tx-12',
      dateISO: '2026-12-12',
      amount: 300_000,
      content: 'A2.23.08 thay loi',
      senderName: 'NGUYEN THI TRUC',
    },
    createdAt: '2026-12-13T00:00:00Z',
    updatedAt: '2026-12-13T00:00:00Z',
  };

  // (b) Nháp KHÔNG có nguồn ngân hàng -> mặc định Đã thu (KHÔNG áp dụng mặc định Chưa thu 6B.1)
  const draftCash = {
    id: 'd-cash',
    sources: ['photo'],
    status: 'pending',
    dateISO: '2025-10-01', // thay lõi thô 2025-10-01 -> +9th = 2026-07-01 (giờ đã quá hạn!)
    dateUncertain: false,
    matchedApartmentId: 'apt-b1',
    matchedMachineId: 'mac-b1',
    matchedContactId: 'ct-minh',
    serviceTypes: ['thay_loi'],
    coreGroupsReplaced: ['loi_tho'],
    items: [],
    collectedAmount: 300_000,
    paymentStatus: 'da_thu_tien_mat',
    deductInventory: false,
    attachPhotos: false,
    photos: [],
    createdAt: '2026-12-13T00:00:00Z',
    updatedAt: '2026-12-13T00:00:00Z',
  };

  const built1 = buildRealJobFromBackfillDraft({
    draft: draftBankMatched,
    apartment: apt1,
    machine: mac1,
    contact: contacts[0],
    materials: DEFAULT_MATERIALS,
    referrers,
    settings: DEFAULT_SETTINGS,
    deviceId: 'dev-A',
    nowISO: '2026-12-13T01:00:00Z',
  });
  const built2 = buildRealJobFromBackfillDraft({
    draft: draftCash,
    apartment: apt2,
    machine: mac2,
    contact: contacts[1],
    materials: DEFAULT_MATERIALS,
    referrers,
    settings: DEFAULT_SETTINGS,
    deviceId: 'dev-A',
    nowISO: '2026-12-13T01:00:00Z',
  });

  const j1 = built1.job;
  const j2 = built2.job;

  check(
    'Việc nhập bù gắn cờ isBackfill=true, tự điền vật tư mặc định 6B.2 (Karofi thường Duo 1-2-3), mặc định ĐÃ THU (CK đúng ngày/tiền hoặc tiền mặt)',
    j1.isBackfill === true &&
      j2.isBackfill === true &&
      j1.items.some((it) => it.materialId === 'mat_tho_karofi_duo') &&
      getEffectivePaymentStatus(j1) === 'da_chuyen_khoan' &&
      getJobPaidAmount(j1) === 300_000 &&
      getJobRemainingDebt(j1) === 0 &&
      j1.paidDate === '2026-12-12' &&
      getEffectivePaymentStatus(j2) === 'da_thu_tien_mat' &&
      getJobRemainingDebt(j2) === 0
  );

  // Kiểm tra kho: mặc định KHÔNG trừ kho; bật deductInventory=true mới trừ
  const stockDefault = computeJobStockDeltaMovements({
    job: j1,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: new Map(),
    deviceId: 'dev-A',
    nowISO: '2026-12-13T01:00:00Z',
    todayISO: TODAY,
  });
  const builtWithDeduct = buildRealJobFromBackfillDraft({
    draft: { ...draftBankMatched, deductInventory: true },
    apartment: apt1,
    machine: mac1,
    contact: contacts[0],
    materials: DEFAULT_MATERIALS,
    referrers,
    settings: DEFAULT_SETTINGS,
    deviceId: 'dev-A',
    nowISO: '2026-12-13T01:00:00Z',
  });
  const stockOptIn = computeJobStockDeltaMovements({
    job: builtWithDeduct.job,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: new Map(),
    deviceId: 'dev-A',
    nowISO: '2026-12-13T01:00:00Z',
    todayISO: TODAY,
  });

  check(
    'Kho: mặc định KHÔNG trừ kho (0 dòng xuất); khi bật công tắc "Trừ kho" thì mới tạo dòng xuất kho',
    stockDefault.movementsToAdd.length === 0 &&
      j1.inventoryTracked === false &&
      stockOptIn.movementsToAdd.length === 1 &&
      stockOptIn.movementsToAdd[0].type === 'xuat'
  );

  // Kiểm tra không vào Công nợ, không tạo Tin cảm ơn, không gắn Chậm thanh toán
  const rec = computeReceivablesSummary({
    jobs: [j1, j2],
    apartments: [apt1, apt2],
    contacts,
  });
  const careItems = buildCareList({
    todayISO: TODAY,
    apartments: [apt1, apt2],
    machines: [mac1, mac2],
    contacts,
    jobs: [j1, j2],
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  const hasThankYou = careItems.some((c) => c.category === 'cam_on_sau_lam');

  // Thử cả trường hợp user chỉnh tay 1 việc backfill sang chưa thu vẫn KHÔNG bị gắn nhãn "Chậm thanh toán"
  const jBackfillUnpaid = { ...j2, paymentStatus: 'chua_thu', paidAmount: 0, payments: [] };
  const tagEval = evaluateApartmentTags({
    apartment: apt2,
    allApartments: [apt1, apt2],
    machines: [mac1, mac2],
    contacts,
    jobs: [jBackfillUnpaid],
    referrers,
    settings: DEFAULT_SETTINGS,
    todayISO: TODAY,
  });

  check(
    'Không đưa vào "Chưa thanh toán", không tạo Tin cảm ơn (dù vừa làm hôm qua), không gắn nhãn "Chậm thanh toán"',
    rec.totalJobs === 0 &&
      rec.totalUnpaidAmount === 0 &&
      !hasThankYou &&
      !tagEval.effectiveTags.includes('cham_thanh_toan')
  );

  // Hoa hồng: vẫn tính nếu có NGT & bảng đối soát bật cảnh báo kiểm tra
  const stmt = buildReferrerCommissionStatement({
    referrer: referrers[0],
    jobs: [j1],
    apartments: [apt1],
    contacts,
    monthKey: '2026-12',
  });
  check(
    'Hoa hồng: việc nhập bù có người giới thiệu vẫn tính đúng hoa hồng (45.000đ) và bật cảnh báo kiểm tra trước đối soát',
    built1.hasReferrerWarning === true &&
      j1.commissionAmount === 45_000 &&
      stmt.totalCommission === 45_000 &&
      stmt.hasBackfillWarning === true &&
      stmt.backfillJobCount === 1
  );

  // dueEngine tính lại hạn thay lõi chuẩn xác & computeBackfillDueImpact báo đúng số căn đổi hạn / quá hạn
  const dueA2After = evaluateMachineCoreDue({
    machine: mac1,
    coreGroup: 'loi_tho',
    machineJobs: [j1],
    settings: DEFAULT_SETTINGS,
    today: TODAY,
  });
  const impact = computeBackfillDueImpact({
    machines: [mac1, mac2],
    jobsBefore: [],
    addedJobs: [j1, j2],
    settings: DEFAULT_SETTINGS,
    todayISO: TODAY,
  });
  check(
    'dueEngine tính lại hạn lõi thô căn A2.23.08 (2026-12-12 + 9 tháng = 2027-09-12) và tóm tắt đúng 2 căn đổi hạn',
    dueA2After.dueDate === '2027-09-12' &&
      dueA2After.bucket === 'chua_den_han' &&
      impact.apartmentsDueChangedCount === 2 &&
      impact.apartmentsNowOverdueCount >= 1,
    JSON.stringify({ dueA2After: dueA2After.dueDate, impact })
  );
}

// =========================================================================
// 5. SCHEMA DEXIE V13 (BACKFILL CỤC BỘ KHÔNG ĐỒNG BỘ) + EXCEL CŨ 92 VIỆC LỆCH 0Đ
// =========================================================================
console.log('\n=== 5. Schema Dexie v13 / Sync v4 & Bảo toàn Excel cũ 92 việc (lệch 0đ) ===');
{
  const dbSource = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');
  const hasV13 = dbSource.includes('this.version(13).stores(');
  const syncedBlock = dbSource.match(/export const SYNCED_TABLE_NAMES = \[([\s\S]*?)\] as const;/)?.[1] || '';
  const backfillNotSynced = !syncedBlock.includes('backfillDrafts');

  check(
    `Đã giữ lịch sử Dexie v13 (backfillDrafts cục bộ KHÔNG đồng bộ) & CURRENT_SYNC_SCHEMA_VERSION === ${SCHEMA_FIXTURE.syncSchemaVersion}`,
    hasV13 && backfillNotSynced && CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion
  );

  const xlsxPath = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  if (fs.existsSync(xlsxPath)) {
    const buf = fs.readFileSync(xlsxPath);
    const wb = XLSX.read(buf, { type: 'buffer' });
    const parsed = parseExcelWorkbook(wb, DEFAULT_MATERIALS);
    const done = parsed.jobs.filter((j) => !j.deleted && j.status === 'da_xong');
    const rev = done.reduce((s, j) => s + (j.collectedAmount || 0), 0);
    const cost = done.reduce((s, j) => s + (j.totalCost || 0), 0);
    const comm = done.reduce((s, j) => s + (j.commissionAmount || 0), 0);
    const profit = rev - cost - comm;

    // Tạo nháp thử trong hàng chờ (chưa Lưu) KHÔNG hề làm thay đổi mảng parsed.jobs
    const beforeSnapshot = JSON.stringify({ len: done.length, rev, cost, comm, profit });
    const pendingDrafts = buildDraftsFromBankTransactions({
      transactions: [{ id: 'tmp-1', dateISO: '2026-09-01', amount: 999_000, content: 'Test nhap chua luu' }],
      apartments: parsed.apartments,
      machines: parsed.machines,
      contacts: parsed.contacts,
    });
    markPossibleDuplicateDrafts({ drafts: pendingDrafts, existingJobs: parsed.jobs, apartments: parsed.apartments });
    const afterDone = parsed.jobs.filter((j) => !j.deleted && j.status === 'da_xong');
    const afterSnapshot = JSON.stringify({
      len: afterDone.length,
      rev: afterDone.reduce((s, j) => s + (j.collectedAmount || 0), 0),
      cost: afterDone.reduce((s, j) => s + (j.totalCost || 0), 0),
      comm: afterDone.reduce((s, j) => s + (j.commissionAmount || 0), 0),
      profit: afterDone.reduce((s, j) => s + (j.collectedAmount || 0) - (j.totalCost || 0) - (j.commissionAmount || 0), 0),
    });

    check(
      'Số liệu cũ không đổi khi nháp chưa Lưu & Excel cũ khớp 100% (92 việc, DT 56.810.000đ, Vốn 29.289.000đ, HH 180.000đ, Lãi 27.341.000đ, lệch 0đ)',
      beforeSnapshot === afterSnapshot &&
        done.length === 92 &&
        rev === 56_810_000 &&
        cost === 29_289_000 &&
        comm === 180_000 &&
        profit === 27_341_000
    );
  }
}

// =========================================================================
// 6. VÁ 6C.2: KHÔNG ĐIỀN SẴN LOẠI VIỆC, NGUỒN LOẠI VIỆC & SIẾT "LƯU TẤT CẢ"
// =========================================================================
console.log('\n=== 6. Vá 6C.2: Không điền sẵn loại việc, nguồn loại việc & siết Lưu tất cả ===');
{
  const photoOnly = groupPhotosIntoBackfillDrafts([
    {
      id: 'p-v1',
      fileName: 'a.jpg',
      dateISO: '2026-09-10',
      timeHHmm: '09:00',
      takenAtISO: '2026-09-10T09:00:00',
      epochMs: Date.parse('2026-09-10T09:00:00+07:00'),
      dateUncertain: false,
      mimeType: 'image/jpeg',
      sizeBytes: 100_000,
    },
  ])[0];

  const bankOnly = buildDraftsFromBankTransactions({
    transactions: [
      {
        id: 'tx-v1',
        dateISO: '2026-09-10',
        amount: 300_000,
        content: 'A2.23.08 thanh toan',
        senderName: 'NGUYEN THI TRUC',
      },
    ],
    apartments: [apt1],
    machines: [mac1],
    contacts,
  })[0];

  const zaloNoType = buildDraftsFromZaloExtractions({
    items: [
      {
        unitCode: 'A2.23.08',
        customerName: 'Chị Trúc',
        dateISO: '2026-09-10',
        dateUncertain: false,
        summary: 'Chị nhắn đã chuyển khoản nhé',
      },
    ],
    apartments: [apt1],
    machines: [mac1],
    contacts,
  })[0];

  const zaloWithAiType = buildDraftsFromZaloExtractions({
    items: [
      {
        unitCode: 'A2.23.08',
        customerName: 'Chị Trúc',
        dateISO: '2026-09-11',
        dateUncertain: false,
        serviceTypes: ['thay_loi'],
        coreGroups: ['loi_tho'],
        amount: 300_000,
        summary: 'Thay 3 lõi thô 300k',
      },
    ],
    apartments: [apt1],
    machines: [mac1],
    contacts,
  })[0];

  check(
    'Nháp từ ảnh / sao kê / Zalo không rõ việc KHÔNG tự điền loại việc (serviceTypes=[], coreGroups=[], serviceTypeSource="empty") và KHÔNG tính là đủ thông tin',
    photoOnly.serviceTypes.length === 0 &&
      photoOnly.coreGroupsReplaced.length === 0 &&
      photoOnly.serviceTypeSource === 'empty' &&
      bankOnly.serviceTypes.length === 0 &&
      bankOnly.coreGroupsReplaced.length === 0 &&
      bankOnly.serviceTypeSource === 'empty' &&
      !isDraftReadyToSave(bankOnly) &&
      zaloNoType.serviceTypes.length === 0 &&
      zaloNoType.serviceTypeSource === 'empty' &&
      resolveBackfillDraftItems({ draft: bankOnly, materials: DEFAULT_MATERIALS, settings: DEFAULT_SETTINGS }).length === 0,
    JSON.stringify({
      photoTypes: photoOnly.serviceTypes,
      bankTypes: bankOnly.serviceTypes,
      bankSrc: bankOnly.serviceTypeSource,
      bankReady: isDraftReadyToSave(bankOnly),
    })
  );

  check(
    'Nháp có loại việc từ AI đọc Zalo ghi rõ serviceTypeSource = "ai"',
    zaloWithAiType.serviceTypes.includes('thay_loi') &&
      zaloWithAiType.serviceTypeSource === 'ai'
  );

  // Kiểm tra hàm chọn nhanh 1 chạm + phân loại Lưu tất cả
  const hasNewHelpers =
    typeof backfillEngine.applyManualServicePreset === 'function' &&
    typeof backfillEngine.summarizeBulkSaveEligibility === 'function' &&
    typeof backfillEngine.isBankOnlyDraft === 'function';

  if (!hasNewHelpers) {
    check(
      'Tồn tại helper chọn nhanh 1 chạm, gợi ý chỉ-ngân-hàng và siết "Lưu tất cả"',
      false,
      'Chưa có applyManualServicePreset / summarizeBulkSaveEligibility / isBankOnlyDraft trong backfillEngine.ts'
    );
  } else {
    const manualReady = backfillEngine.applyManualServicePreset({
      draft: bankOnly,
      preset: 'thay_loi_tho',
      materials: DEFAULT_MATERIALS,
      settings: DEFAULT_SETTINGS,
    });
    const manualUncertainDate = { ...manualReady, id: 'd-uncertain', dateUncertain: true };
    const manualPossibleDup = { ...manualReady, id: 'd-dup', possibleDuplicate: true };
    const aiUnconfirmed = { ...zaloWithAiType, id: 'd-ai-unconfirmed' };
    const emptyType = { ...bankOnly, id: 'd-empty-type' };

    check(
      'Chọn nhanh 1 chạm (Thay 3 lõi thô) đặt serviceTypeSource="manual" và lúc này mới tự điền vật tư mặc định 6B.2',
      manualReady.serviceTypeSource === 'manual' &&
        manualReady.serviceTypes.includes('thay_loi') &&
        manualReady.coreGroupsReplaced.includes('loi_tho') &&
        manualReady.items.some((it) => it.materialId === 'mat_tho_karofi_duo') &&
        backfillEngine.isBankOnlyDraft(bankOnly) === true &&
        backfillEngine.isBankOnlyDraft(photoOnly) === false
    );

    const summary = backfillEngine.summarizeBulkSaveEligibility([
      manualReady,
      manualUncertainDate,
      manualPossibleDup,
      aiUnconfirmed,
      emptyType,
    ]);

    check(
      '"Lưu tất cả" CHỈ lưu 1 nháp đủ căn+ngày+loại việc do tôi chọn & không có cờ cảnh báo; 4 nháp còn lại (ngày không chắc, nghi trùng, AI chưa xác nhận, chưa chọn loại việc) bị giữ lại kèm đúng lý do',
      summary.eligible.length === 1 &&
        summary.eligible[0].id === manualReady.id &&
        summary.needManualReview.length === 4 &&
        summary.reasonCounts.dateUncertain === 1 &&
        summary.reasonCounts.possibleDuplicate === 1 &&
        summary.reasonCounts.aiUnconfirmed === 1 &&
        summary.reasonCounts.missingServiceType === 1,
      JSON.stringify({
        eligible: summary.eligible.length,
        review: summary.needManualReview.length,
        reasons: summary.reasonCounts,
      })
    );
  }
}

console.log(`\n=== KẾT QUẢ CHẶNG 6C.2: ${passed} ĐẠT / ${failed} LỖI ===`);
if (failed > 0) process.exit(1);
