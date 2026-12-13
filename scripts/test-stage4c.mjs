import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import {
  computeDriveBackupRetention,
  hasDailyBackupForDate,
} from '../src/utils/driveBackupLogic.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  buildExcelBackupFilename,
  buildFullExportWorkbook,
  buildPeriodStatsWorkbook,
  formatDateForExcel,
  workbookToXlsxBytes,
} from '../src/utils/excelExporter.ts';
import { computePeriodStats } from '../src/utils/statsEngine.ts';
import {
  buildRestoredDefaultTemplates,
  filterAndSortNotebook,
  insertVariableIntoText,
  renderTemplatePreview,
  sortMessageTemplates,
  stripVietnameseAccents,
} from '../src/utils/templatesNotebookLogic.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

// =========================================================================
// 1. CHÈN BIẾN VÀO MẪU TIN & XEM TRƯỚC QUA TEXTCLEAN
// =========================================================================
test('1. Chèn biến vào mẫu tin đúng vị trí con trỏ & xem trước đi qua textClean', () => {
  const ins1 = insertVariableIntoText('Chào anh/chị', '{ten}');
  assert.equal(ins1.nextText, 'Chào anh/chị {ten}');

  const ins2 = insertVariableIntoText('Hẹn lúc  ngày {ngay}', '{gio}', 8, 8);
  assert.equal(ins2.nextText, 'Hẹn lúc {gio} ngày {ngay}');

  const preview = renderTemplatePreview(
    'Chào anh/chị {ten} , hẹn {gio} ngày {ngay} tại {dia_chi} thay {nhom_loi} ({qua_han}) giá {gia_goi}.',
    {
      customerName: 'Trúc',
      unitCode: 'A2.23.08',
      project: 'định hòa , TDM',
      coreGroupLabel: 'Lõi thô 1-2-3',
      overdueText: 'quá hạn 10 ngày',
      packagePriceText: '300.000đ',
      scheduledDateVN: '15/12/2026',
      scheduledTime: '09:00',
    }
  );
  assert.equal(
    preview,
    'Chào anh/chị Trúc, hẹn 09:00 ngày 15/12/2026 tại A2.23.08, Định Hòa, TDM thay Lõi thô 1-2-3 (quá hạn 10 ngày) giá 300.000đ.'
  );
});

// =========================================================================
// 2. KHÔI PHỤC MẪU MẶC ĐỊNH KHÔNG XÓA MẪU TỰ TẠO & SẮP XẾP THỨ TỰ
// =========================================================================
test('2. Khôi phục mẫu mặc định phục hồi đủ 6 mẫu gốc và KHÔNG xóa mẫu tự tạo', () => {
  const existing = [
    { ...DEFAULT_TEMPLATES[0], body: 'Nội dung đã sửa tay', sortOrder: 2 },
    { ...DEFAULT_TEMPLATES[1], deleted: true },
    {
      id: 'custom-uuid-1',
      key: 'tuy_chinh',
      title: 'Hỏi thăm sau 7 ngày',
      description: 'Mẫu tự tạo 1',
      body: 'Chào {ten}, nước lọc uống ngon không ạ?',
      isCustom: true,
      sortOrder: 0,
    },
    {
      id: 'custom-uuid-2',
      key: 'tuy_chinh',
      title: 'Chúc Tết khách VIP',
      description: 'Mẫu tự tạo 2',
      body: 'Chúc mừng năm mới {ten}!',
      isCustom: true,
      sortOrder: 5,
    },
  ];

  // Kiểm tra sắp xếp theo sortOrder & ẩn mẫu deleted
  const sortedBefore = sortMessageTemplates(existing);
  assert.equal(sortedBefore.length, 3);
  assert.equal(sortedBefore[0].id, 'custom-uuid-1');

  // Khôi phục mẫu mặc định
  const plan = buildRestoredDefaultTemplates({
    existingTemplates: existing,
    deviceId: 'dev-test',
    nowISO: '2026-12-12T08:00:00.000Z',
  });
  assert.equal(plan.toPut.length, DEFAULT_TEMPLATES.length);
  assert.equal(plan.preservedCustomCount, 2);

  // Mô phỏng ghi bulkPut vào DB -> 6 mẫu mặc định + 2 mẫu tự tạo đều còn nguyên!
  const dbMap = new Map(existing.map((t) => [t.id, t]));
  for (const r of plan.toPut) dbMap.set(r.id, r);
  const after = sortMessageTemplates(Array.from(dbMap.values()));

  assert.equal(after.length, DEFAULT_TEMPLATES.length + 2);
  assert.equal(dbMap.get(DEFAULT_TEMPLATES[0].id).body, DEFAULT_TEMPLATES[0].body);
  assert.equal(dbMap.get(DEFAULT_TEMPLATES[1].id).deleted, false);
  assert.ok(dbMap.get('custom-uuid-1'), 'Mẫu tự tạo 1 phải còn nguyên');
  assert.ok(dbMap.get('custom-uuid-2'), 'Mẫu tự tạo 2 phải còn nguyên');
});

// =========================================================================
// 3. TÌM KIẾM SỔ TAY KHÔNG DẤU & GHIM LÊN ĐẦU
// =========================================================================
test('3. Tìm kiếm Sổ tay không dấu (kể cả chữ đ/Đ) và ghim mục quan trọng lên đầu', () => {
  assert.equal(stripVietnameseAccents('Định Hòa — Lịch Thay Lõi'), 'dinh hoa — lich thay loi');

  const notes = [
    {
      id: 'n1',
      title: 'Mẹo xử lý máy kêu to',
      content: 'Kiểm tra bơm tăng áp và van áp cao ở khu Định Hòa',
      pinned: false,
      updatedAt: '2026-12-12T10:00:00.000Z',
    },
    {
      id: 'n2',
      title: 'Lịch thay lõi khuyến nghị',
      content: 'Lõi thô 9 tháng, cụm chức năng 18 tháng, màng RO 24 tháng',
      pinned: true,
      updatedAt: '2026-12-01T08:00:00.000Z',
    },
    {
      id: 'n3',
      title: 'Ghi chú đã xóa',
      content: 'Lịch thay lõi cũ',
      pinned: true,
      deleted: true,
      updatedAt: '2026-12-12T11:00:00.000Z',
    },
  ];

  // Không từ khóa: mục ghim (n2) lên đầu dù updatedAt cũ hơn n1; n3 bị ẩn
  const all = filterAndSortNotebook(notes, '');
  assert.equal(all.length, 2);
  assert.equal(all[0].id, 'n2');
  assert.equal(all[1].id, 'n1');

  // Tìm không dấu "lich thay loi" -> khớp n2, bỏ qua n3 đã xóa
  const q1 = filterAndSortNotebook(notes, 'lich thay loi');
  assert.equal(q1.length, 1);
  assert.equal(q1[0].id, 'n2');

  // Tìm không dấu "dinh hoa" -> khớp nội dung "Định Hòa" của n1
  const q2 = filterAndSortNotebook(notes, 'dinh hoa');
  assert.equal(q2.length, 1);
  assert.equal(q2[0].id, 'n1');
});

// =========================================================================
// 4. TÊN FILE .XLSX GIỜ VIỆT NAM & QUY TẮC DỌN BẢN CŨ KHÔNG XÓA .XLSX
// =========================================================================
test('4. Tên file .xlsx chuẩn giờ VN (sao-luu-YYYY-MM-DD-HHmm.xlsx) và dọn bản cũ KHÔNG đụng .xlsx', () => {
  // 2026-12-12T02:05:00Z = 09:05 giờ Việt Nam (+07:00)
  const dt = new Date('2026-12-12T02:05:00.000Z');
  assert.equal(buildExcelBackupFilename(dt), 'sao-luu-2026-12-12-0905.xlsx');
  assert.equal(formatDateForExcel('2026-12-05'), '05/12/2026');

  // Tạo 35 bản sao lưu .json cũ + 3 file .xlsx cũ (cùng tiền tố sao-luu-)
  const files = [];
  for (let i = 1; i <= 35; i++) {
    const day = String(((i - 1) % 28) + 1).padStart(2, '0');
    const month = i <= 28 ? '10' : '11';
    files.push({ id: `json-${i}`, name: `sao-luu-2026-${month}-${day}-0800.json` });
  }
  files.push({ id: 'xlsx-1', name: 'sao-luu-2025-01-10-0800.xlsx' });
  files.push({ id: 'xlsx-2', name: 'sao-luu-2026-12-12-0905.xlsx' });
  files.push({ id: 'xlsx-3', name: 'sao-luu-2026-12-12-0905-thong-ke-2026-12.xlsx' });

  const plan = computeDriveBackupRetention(files, 30);
  // Tuyệt đối KHÔNG xóa bất kỳ file .xlsx nào!
  assert.equal(
    plan.toDelete.some((f) => f.name.endsWith('.xlsx')),
    false,
    'Quy tắc dọn bản cũ KHÔNG được xóa file .xlsx'
  );
  assert.equal(plan.ignoredNonAppFiles.length, 3);

  // File .xlsx không được tính là bản sao lưu JSON tự động hằng ngày
  assert.equal(hasDailyBackupForDate(files, '2026-12-12'), false);
});

// =========================================================================
// 5. XUẤT EXCEL TOÀN BỘ (8 TRANG TÍNH) & XUẤT THỐNG KÊ KỲ KHỚP 100% SỐ LIỆU
// =========================================================================
const excelPath = path.resolve('QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
assert.ok(fs.existsSync(excelPath), 'Không tìm thấy file Excel thật');
const rawWb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', cellFormula: true, cellDates: false });
const parsed = parseExcelWorkbook(rawWb, DEFAULT_MATERIALS);

test('5. Xuất Excel toàn bộ (8 trang tính, tiếng Việt, ngày dd/mm/yyyy, tiền dạng số) đọc lại khớp 100% thống kê', () => {
  const fullWb = buildFullExportWorkbook({
    apartments: parsed.apartments,
    contacts: parsed.contacts,
    machines: parsed.machines,
    jobs: parsed.jobs,
    referrers: parsed.referrers,
    materials: [...DEFAULT_MATERIALS, ...parsed.newMaterials],
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: parsed.notebook,
  });

  // Đủ 14 trang tính tiếng Việt (Chặng 4C + Kho & Sổ nhập xuất 5 + Máy bán 5b + Sổ tay sự cố 6B + Kiểm kho 6C.3 + Bài đăng nhóm 6D)
  assert.deepEqual(fullWb.SheetNames, [
    'Căn hộ',
    'Chủ nhà & Khách thuê',
    'Máy lọc nước',
    'Công việc',
    'Người giới thiệu & HH',
    'Vật tư & Gói',
    'Tin nhắn mẫu',
    'Sổ tay',
    'Kho',
    'Sổ nhập xuất',
    'Máy bán',
    'Sổ tay sự cố',
    'Kiểm kho',
    'Bài đăng nhóm',
  ]);

  // Ghi ra binary .xlsx rồi đọc lại bằng SheetJS (đảm bảo mở tốt bằng Excel / Google Sheets)
  const bytes = workbookToXlsxBytes(fullWb);
  assert.ok(bytes.byteLength > 5000);
  const reloaded = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(reloaded.SheetNames, fullWb.SheetNames);

  const jobSheet = reloaded.Sheets['Công việc'];
  const jobAoA = XLSX.utils.sheet_to_json(jobSheet, { header: 1 });
  const header = jobAoA[0];
  const idxStatus = header.indexOf('Trạng thái');
  const idxExecDate = header.indexOf('Ngày thi công');
  const idxRev = header.indexOf('Giá thu (đ)');
  const idxCost = header.indexOf('Giá vốn (đ)');
  const idxComm = header.indexOf('Hoa hồng (đ)');
  const idxProfit = header.indexOf('Lợi nhuận (đ)');

  const dataRows = jobAoA.slice(1);
  assert.equal(dataRows.length, parsed.jobs.length);

  // Kiểm tra ngày dd/mm/yyyy & tiền dạng number
  const doneRows = dataRows.filter((r) => r[idxStatus] === 'Đã xong');
  assert.equal(doneRows.length, 92);
  for (const r of doneRows) {
    assert.equal(typeof r[idxRev], 'number', 'Giá thu phải là kiểu số trong Excel');
    assert.equal(typeof r[idxCost], 'number', 'Giá vốn phải là kiểu số trong Excel');
    assert.equal(typeof r[idxComm], 'number', 'Hoa hồng phải là kiểu số trong Excel');
    assert.equal(typeof r[idxProfit], 'number', 'Lợi nhuận phải là kiểu số trong Excel');
    if (r[idxExecDate]) {
      assert.match(String(r[idxExecDate]), /^\d{2}\/\d{2}\/\d{4}$/, 'Ngày phải dạng dd/mm/yyyy');
    }
  }

  assert.equal(
    doneRows.reduce((s, r) => s + r[idxRev], 0),
    56_810_000
  );
  assert.equal(
    doneRows.reduce((s, r) => s + r[idxCost], 0),
    29_289_000
  );
  assert.equal(
    doneRows.reduce((s, r) => s + r[idxComm], 0),
    180_000
  );
  assert.equal(
    doneRows.reduce((s, r) => s + r[idxProfit], 0),
    27_341_000
  );
});

test('6. Xuất Excel kỳ thống kê đang xem (Thống kê tab) khớp 100% với computePeriodStats', () => {
  const stats2026 = computePeriodStats({
    mode: 'year',
    periodKey: '2026',
    jobs: parsed.jobs,
    apartments: parsed.apartments,
    contacts: parsed.contacts,
    packages: DEFAULT_PACKAGES,
  });

  const periodWb = buildPeriodStatsWorkbook({
    mode: 'year',
    periodKey: '2026',
    jobs: parsed.jobs,
    apartments: parsed.apartments,
    contacts: parsed.contacts,
    packages: DEFAULT_PACKAGES,
  });

  const bytes = workbookToXlsxBytes(periodWb);
  const reloaded = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(reloaded.SheetNames, ['Tổng hợp', 'Danh sách việc']);

  const summaryRows = XLSX.utils.sheet_to_json(reloaded.Sheets['Tổng hợp'], { header: 1 });
  const findVal = (label) => summaryRows.find((r) => r[0] === label)?.[1];
  assert.equal(findVal('Số việc Đã xong'), stats2026.jobCount);
  assert.equal(findVal('Doanh thu (đ)'), stats2026.revenue);
  assert.equal(findVal('Vốn vật tư (đ)'), stats2026.cost);
  assert.equal(findVal('Hoa hồng giới thiệu (đ)'), stats2026.commission);
  assert.equal(findVal('Lợi nhuận (đ)'), stats2026.profit);
  assert.equal(findVal('Khách mới (số việc)'), stats2026.newCustomerJobs.length);
  assert.equal(findVal('Khách quay lại (số việc)'), stats2026.returningCustomerJobs.length);

  const detailRows = XLSX.utils.sheet_to_json(reloaded.Sheets['Danh sách việc'], { header: 1 });
  const header = detailRows[0];
  const idxRev = header.indexOf('Giá thu (đ)');
  const idxProfit = header.indexOf('Lợi nhuận (đ)');
  const list = detailRows.slice(1);
  assert.equal(list.length, stats2026.jobCount);
  assert.equal(
    list.reduce((s, r) => s + r[idxRev], 0),
    stats2026.revenue
  );
  assert.equal(
    list.reduce((s, r) => s + r[idxProfit], 0),
    stats2026.profit
  );
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Chặng 4C (Tin nhắn mẫu, Sổ tay, Xuất Excel) ĐẠT 100%!`);
