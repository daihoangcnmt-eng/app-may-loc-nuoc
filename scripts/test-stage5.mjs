import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import {
  buildFullExportWorkbook,
  buildMonthlyInventoryWorkbook,
  workbookToXlsxBytes,
} from '../src/utils/excelExporter.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  buildPurchaseListText,
  computeInventorySnapshot,
  computeJobStockDeltaMovements,
  computeMaterialBalanceAndAvgCost,
  computeMonthlyInventoryReport,
  getPackageComponents,
} from '../src/utils/inventoryEngine.ts';
import { mergeAllRemoteSnapshots } from '../src/utils/syncMerge.ts';
import { newUUID } from '../src/utils/uuid.ts';

function createEmptyLocalDataset() {
  return {
    apartments: [],
    machines: [],
    contacts: [],
    jobs: [],
    jobPhotos: [],
    materials: [],
    packages: [],
    referrers: [],
    templates: [],
    notebook: [],
    inventory: [],
    stockMovements: [],
    purchaseReceipts: [],
    materialAliases: [],
    reminderCycles: [],
    mergeCandidates: [],
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

const matTho = DEFAULT_MATERIALS.find((m) => m.id === 'mat_tho_karofi_duo');
const matRo = DEFAULT_MATERIALS.find((m) => m.id === 'mat_ro_filmtec');
const matCn = DEFAULT_MATERIALS.find((m) => m.id === 'mat_cn_karofi_56789');
assert.ok(matTho && matRo && matCn, 'Phải có sẵn 3 vật tư chuẩn trong DEFAULT_MATERIALS');

// =========================================================================
// 1. TỒN KHO TÍNH TỪ SỔ PHÁT SINH & GIÁ VỐN BÌNH QUÂN DI ĐỘNG
// =========================================================================
test('1. Tính tồn kho từ sổ phát sinh (append-only) & giá vốn bình quân di động chính xác', () => {
  const movs = [
    {
      id: 'm1',
      materialId: matTho.id,
      type: 'dau-ky',
      quantity: 10,
      unitCost: 100_000,
      date: '2026-11-01',
      createdAt: '2026-11-01T08:00:00Z',
    },
    {
      id: 'm2',
      materialId: matTho.id,
      type: 'nhap',
      quantity: 10,
      unitCost: 140_000,
      date: '2026-11-10',
      createdAt: '2026-11-10T09:00:00Z',
    },
    {
      id: 'm3',
      materialId: matTho.id,
      type: 'xuat',
      quantity: 4,
      unitCost: 120_000,
      date: '2026-11-15',
      createdAt: '2026-11-15T10:00:00Z',
    },
    // Dòng đã xóa mềm (tombstone) phải bị bỏ qua
    {
      id: 'm4',
      materialId: matTho.id,
      type: 'xuat',
      quantity: 99,
      unitCost: 120_000,
      date: '2026-11-16',
      deleted: true,
    },
  ];

  const bal = computeMaterialBalanceAndAvgCost({ material: matTho, movements: movs });
  assert.equal(bal.stockQty, 16, '10 + 10 - 4 = 16');
  assert.equal(bal.avgCost, 120_000, '(10*100k + 10*140k) / 20 = 120.000đ');
  assert.equal(bal.stockValue, 16 * 120_000);
});

// =========================================================================
// 2. TRỪ KHO THEO THÀNH PHẦN GÓI (KỂ CẢ SỐ LƯỢNG > 1) & CHỐNG TRỪ TRÙNG
// =========================================================================
test('2. Tự trừ kho theo thành phần gói khi Đã xong & không bao giờ trừ 2 lần', () => {
  const comboPkg = {
    ...DEFAULT_PACKAGES.find((p) => p.id === 'pkg_full_karofi'),
    components: [
      { materialId: matTho.id, quantity: 2 },
      { materialId: matRo.id, quantity: 1 },
      { materialId: matCn.id, quantity: 1 },
    ],
  };
  assert.equal(getPackageComponents(comboPkg).length, 3);

  const packages = [comboPkg];
  const avgMap = new Map([
    [matTho.id, 120_000],
    [matRo.id, 270_000],
    [matCn.id, 370_000],
  ]);

  const jobId = newUUID();
  const jobHen = {
    id: jobId,
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'hen',
    serviceTypes: ['thay_loi'],
    packageId: comboPkg.id,
    items: [],
    collectedAmount: 1_500_000,
    totalCost: 750_000,
    commissionAmount: 0,
    profit: 750_000,
  };

  // Trạng thái Hẹn -> KHÔNG trừ kho
  const step0 = computeJobStockDeltaMovements({
    job: jobHen,
    existingJobMovements: [],
    packages,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T08:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(step0.movementsToAdd.length, 0);

  // Chuyển sang Đã xong -> trừ đúng 2 bộ thô + 1 RO + 1 cụm CN
  const jobDone = { ...jobHen, status: 'da_xong', executionDate: '2026-12-10' };
  const step1 = computeJobStockDeltaMovements({
    job: jobDone,
    prevJob: jobHen,
    existingJobMovements: [],
    packages,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T09:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(step1.movementsToAdd.length, 3);
  assert.equal(step1.markInventoryTracked, true);
  assert.equal(
    step1.movementsToAdd.find((m) => m.materialId === matTho.id)?.quantity,
    2
  );
  assert.equal(
    step1.movementsToAdd.find((m) => m.materialId === matRo.id)?.quantity,
    1
  );
  assert.equal(
    step1.movementsToAdd.find((m) => m.materialId === matCn.id)?.quantity,
    1
  );
  assert.ok(step1.movementsToAdd.every((m) => m.type === 'xuat' && m.jobId === jobId));

  // Lưu lại cùng việc Đã xong đó lần 2 -> KHÔNG trừ trùng (0 dòng mới!)
  const ledger = [...step1.movementsToAdd];
  const step2 = computeJobStockDeltaMovements({
    job: { ...jobDone, inventoryTracked: true, notes: 'Sửa ghi chú' },
    prevJob: { ...jobDone, inventoryTracked: true },
    existingJobMovements: ledger,
    packages,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T10:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(step2.movementsToAdd.length, 0, 'Lưu lại việc Đã xong tuyệt đối không trừ 2 lần');
});

// =========================================================================
// 3. TỰ HOÀN KHO KHI HỦY / XÓA / CHUYỂN TRẠNG THÁI / SỬA SỐ LƯỢNG
// =========================================================================
test('3. Tự hoàn kho khi giảm SL, chuyển ngược khỏi Đã xong, hủy hoặc xóa việc', () => {
  const avgMap = new Map([[matTho.id, 110_000]]);
  const jobId = newUUID();
  const baseDone = {
    id: jobId,
    apartmentId: 'apt-1',
    contactId: 'ct-1',
    status: 'da_xong',
    executionDate: '2026-12-10',
    serviceTypes: ['thay_loi'],
    items: [
      { materialId: matTho.id, name: matTho.name, quantity: 3, importPrice: 110_000, refPrice: 300_000 },
    ],
    collectedAmount: 900_000,
    totalCost: 330_000,
    commissionAmount: 0,
    profit: 570_000,
    inventoryTracked: true,
  };

  // Ban đầu xuất 3
  const r1 = computeJobStockDeltaMovements({
    job: baseDone,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T09:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(r1.movementsToAdd.length, 1);
  assert.equal(r1.movementsToAdd[0].type, 'xuat');
  assert.equal(r1.movementsToAdd[0].quantity, 3);
  const ledger = [...r1.movementsToAdd];

  // Sửa giảm SL từ 3 xuống 1 -> hoàn lại 2
  const reduced = {
    ...baseDone,
    items: [{ ...baseDone.items[0], quantity: 1 }],
  };
  const r2 = computeJobStockDeltaMovements({
    job: reduced,
    prevJob: baseDone,
    existingJobMovements: ledger,
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T10:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(r2.movementsToAdd.length, 1);
  assert.equal(r2.movementsToAdd[0].type, 'hoan');
  assert.equal(r2.movementsToAdd[0].quantity, 2);
  ledger.push(...r2.movementsToAdd);

  // Sửa tăng lại từ 1 lên 2 -> xuất thêm 1
  const increased = {
    ...baseDone,
    items: [{ ...baseDone.items[0], quantity: 2 }],
  };
  const r3 = computeJobStockDeltaMovements({
    job: increased,
    prevJob: reduced,
    existingJobMovements: ledger,
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T11:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(r3.movementsToAdd.length, 1);
  assert.equal(r3.movementsToAdd[0].type, 'xuat');
  assert.equal(r3.movementsToAdd[0].quantity, 1);
  ledger.push(...r3.movementsToAdd);

  // Chuyển ngược sang Hủy -> hoàn nốt 2 cái còn lại -> ròng = 0
  const cancelled = { ...increased, status: 'huy' };
  const r4 = computeJobStockDeltaMovements({
    job: cancelled,
    prevJob: increased,
    existingJobMovements: ledger,
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T12:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(r4.movementsToAdd.length, 1);
  assert.equal(r4.movementsToAdd[0].type, 'hoan');
  assert.equal(r4.movementsToAdd[0].quantity, 2);
  ledger.push(...r4.movementsToAdd);

  const bal = computeMaterialBalanceAndAvgCost({ material: matTho, movements: ledger });
  assert.equal(bal.stockQty, 0, 'Sau khi hủy việc tổng xuất - hoàn phải bằng 0');

  // Kiểm tra tương tự khi xóa việc (deleted: true) từ trạng thái Đã xong
  const r5 = computeJobStockDeltaMovements({
    job: { ...baseDone, id: 'job-del-1' },
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T13:00:00Z',
    todayISO: '2026-12-10',
  });
  const delLedger = [...r5.movementsToAdd];
  const r6 = computeJobStockDeltaMovements({
    job: { ...baseDone, id: 'job-del-1', deleted: true },
    prevJob: { ...baseDone, id: 'job-del-1' },
    existingJobMovements: delLedger,
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-10T14:00:00Z',
    todayISO: '2026-12-10',
  });
  assert.equal(r6.movementsToAdd.length, 1);
  assert.equal(r6.movementsToAdd[0].type, 'hoan');
  assert.equal(r6.movementsToAdd[0].quantity, 3);
});

// =========================================================================
// 4. ĐỒNG BỘ 2 MÁY CÙNG XUẤT KHO OFFLINE RỒI GỘP -> KHÔNG MẤT SỐ!
// =========================================================================
test('4. 2 máy cùng xuất kho offline rồi đồng bộ (syncMerge) vẫn giữ đủ tổng, không mất số', () => {
  const openingMov = {
    id: newUUID(),
    materialId: matTho.id,
    type: 'dau-ky',
    quantity: 10,
    unitCost: 110_000,
    date: '2026-12-01',
    updatedAt: '2026-12-01T08:00:00Z',
    deviceId: 'phone-A',
    deleted: false,
  };

  // Cả 2 máy đều xuất phát từ tồn đầu kỳ = 10
  const dbA = createEmptyLocalDataset();
  dbA.materials = [matTho];
  dbA.stockMovements = [openingMov];

  const dbB = createEmptyLocalDataset();
  dbB.materials = [matTho];
  dbB.stockMovements = [openingMov];

  // Offline: Máy A xuất 2 cái cho việc A + nhập thêm 5 cái (phiếu nhập A)
  const receiptAId = newUUID();
  const movAOut = {
    id: newUUID(),
    materialId: matTho.id,
    type: 'xuat',
    quantity: 2,
    unitCost: 110_000,
    date: '2026-12-12',
    jobId: 'job-A',
    updatedAt: '2026-12-12T09:00:00Z',
    deviceId: 'phone-A',
    deleted: false,
  };
  const movAIn = {
    id: newUUID(),
    materialId: matTho.id,
    type: 'nhap',
    quantity: 5,
    unitCost: 120_000,
    date: '2026-12-12',
    receiptId: receiptAId,
    updatedAt: '2026-12-12T09:05:00Z',
    deviceId: 'phone-A',
    deleted: false,
  };
  const receiptA = {
    id: receiptAId,
    date: '2026-12-12',
    supplier: 'Đại lý Karofi',
    items: [{ materialId: matTho.id, materialName: matTho.name, quantity: 5, unitCost: 120_000 }],
    totalAmount: 600_000,
    createdAt: '2026-12-12T09:05:00Z',
    updatedAt: '2026-12-12T09:05:00Z',
    deviceId: 'phone-A',
    deleted: false,
  };
  dbA.stockMovements.push(movAOut, movAIn);
  dbA.purchaseReceipts.push(receiptA);

  // Offline cùng lúc: Máy B xuất 3 cái cho việc B
  const movBOut = {
    id: newUUID(),
    materialId: matTho.id,
    type: 'xuat',
    quantity: 3,
    unitCost: 110_000,
    date: '2026-12-12',
    jobId: 'job-B',
    updatedAt: '2026-12-12T09:02:00Z',
    deviceId: 'phone-B',
    deleted: false,
  };
  dbB.stockMovements.push(movBOut);

  // Gộp 2 chiều như Google Drive syncEngine
  const snapA = {
    schemaVersion: 1,
    deviceId: 'phone-A',
    deviceName: 'Máy anh',
    exportedAt: '2026-12-12T10:00:00Z',
    tables: dbA,
  };
  const snapB = {
    schemaVersion: 1,
    deviceId: 'phone-B',
    deviceName: 'Máy vợ',
    exportedAt: '2026-12-12T10:00:00Z',
    tables: dbB,
  };

  const mergedOnA = mergeAllRemoteSnapshots({
    localDataset: dbA,
    localSettings: { ...DEFAULT_SETTINGS },
    localDeviceName: 'Máy anh',
    remoteSnapshots: [snapB],
  });
  const mergedOnB = mergeAllRemoteSnapshots({
    localDataset: dbB,
    localSettings: { ...DEFAULT_SETTINGS },
    localDeviceName: 'Máy vợ',
    remoteSnapshots: [snapA],
  });

  // Áp dụng vào 2 DB -> cả 2 máy phải có ĐÚNG 4 dòng stockMovements & tồn = 10 + 5 - 2 - 3 = 10!
  const finalMovsA = mergedOnA.mergedDataset.stockMovements;
  const finalMovsB = mergedOnB.mergedDataset.stockMovements;
  assert.equal(finalMovsA.length, 4);
  assert.equal(finalMovsB.length, 4);
  assert.equal(mergedOnB.writesByTable.purchaseReceipts?.length, 1);

  const balA = computeMaterialBalanceAndAvgCost({ material: matTho, movements: finalMovsA });
  const balB = computeMaterialBalanceAndAvgCost({ material: matTho, movements: finalMovsB });
  assert.equal(balA.stockQty, 10, '10 (đầu) + 5 (A nhập) - 2 (A xuất) - 3 (B xuất) = 10');
  assert.equal(balB.stockQty, 10, 'Máy B sau đồng bộ phải khớp 100% với Máy A');
});

// =========================================================================
// 5. KIỂM KHO ĐIỀU CHỈNH, NHẮC SẮP HẾT & TỒN ÂM
// =========================================================================
test('5. Kiểm kho điều chỉnh (+ / -), cảnh báo sắp hết, tồn âm & Danh sách đi mua', () => {
  const movs = [
    // matTho: nhập 5, kiểm kho thiếu 3 -> còn 2 (đúng mức tối thiểu 2 => sắp hết)
    { id: 'k1', materialId: matTho.id, type: 'nhap', quantity: 5, unitCost: 110_000, date: '2026-12-01' },
    { id: 'k2', materialId: matTho.id, type: 'dieu-chinh', quantity: -3, unitCost: 110_000, date: '2026-12-05', note: 'Kiểm kho thực tế' },
    // matRo: nhập 1, xuất 3 -> tồn âm -2 (phải nằm trong negativeItems & lowOrOutItems)
    { id: 'k3', materialId: matRo.id, type: 'nhap', quantity: 1, unitCost: 270_000, date: '2026-12-01' },
    { id: 'k4', materialId: matRo.id, type: 'xuat', quantity: 3, unitCost: 270_000, date: '2026-12-06' },
    // matCn: nhập 5, kiểm kho thừa +2 -> tồn 7 (đủ dùng)
    { id: 'k5', materialId: matCn.id, type: 'nhap', quantity: 5, unitCost: 370_000, date: '2026-12-01' },
    { id: 'k6', materialId: matCn.id, type: 'dieu-chinh', quantity: 2, unitCost: 370_000, date: '2026-12-07' },
  ];

  const snap = computeInventorySnapshot({
    materials: [matTho, matRo, matCn],
    stockMovements: movs,
    settings: { defaultMinStock: 2 },
    todayISO: '2026-12-12',
  });

  const sTho = snap.items.find((i) => i.material.id === matTho.id);
  const sRo = snap.items.find((i) => i.material.id === matRo.id);
  const sCn = snap.items.find((i) => i.material.id === matCn.id);

  assert.equal(sTho.stockQty, 2);
  assert.equal(sTho.status, 'sap_het');
  assert.equal(sRo.stockQty, -2);
  assert.equal(sRo.status, 'am');
  assert.equal(sCn.stockQty, 7);
  assert.equal(sCn.status, 'du');

  assert.equal(snap.negativeItems.length, 1);
  assert.equal(snap.negativeItems[0].material.id, matRo.id);
  assert.equal(snap.lowOrOutItems.length, 2);

  const buyList = buildPurchaseListText(snap.lowOrOutItems);
  assert.ok(buyList.includes(matRo.name));
  assert.ok(buyList.includes(matTho.name));
});

// =========================================================================
// 6. BÁO CÁO KHO THÁNG CÂN ĐỐI TOÁN HỌC (ĐẦU KỲ + NHẬP - XUẤT = CUỐI KỲ)
// =========================================================================
test('6. Báo cáo kho tháng cân đối 100% (đầu kỳ + nhập - xuất = cuối kỳ) & xuất Excel khớp', () => {
  const movs = [
    // Tháng 11 -> góp vào tồn đầu kỳ tháng 12
    { id: 'r1', materialId: matTho.id, type: 'dau-ky', quantity: 10, unitCost: 110_000, date: '2026-11-01' },
    { id: 'r2', materialId: matTho.id, type: 'xuat', quantity: 3, unitCost: 110_000, date: '2026-11-20' },
    // Tháng 12: nhập 6, hoàn 1, xuất 4, kiểm kho -1 -> đầu 7 + nhập 7 - xuất 5 = cuối 9
    { id: 'r3', materialId: matTho.id, type: 'nhap', quantity: 6, unitCost: 120_000, date: '2026-12-03' },
    { id: 'r4', materialId: matTho.id, type: 'xuat', quantity: 4, unitCost: 115_000, date: '2026-12-08' },
    { id: 'r5', materialId: matTho.id, type: 'hoan', quantity: 1, unitCost: 115_000, date: '2026-12-09' },
    { id: 'r6', materialId: matTho.id, type: 'dieu-chinh', quantity: -1, unitCost: 115_000, date: '2026-12-10' },
    // Tháng 01/2027 -> KHÔNG được lọt vào tháng 12/2026
    { id: 'r7', materialId: matTho.id, type: 'xuat', quantity: 5, unitCost: 115_000, date: '2027-01-02' },
  ];

  const report = computeMonthlyInventoryReport({
    monthKey: '2026-12',
    materials: [matTho, matRo],
    stockMovements: movs,
  });

  assert.equal(report.rows.length, 1);
  const row = report.rows[0];
  assert.equal(row.openingQty, 7);
  assert.equal(row.inQty, 7, '6 nhập + 1 hoàn = 7');
  assert.equal(row.outQty, 5, '4 xuất + 1 điều chỉnh giảm = 5');
  assert.equal(row.closingQty, 9);
  assert.equal(row.openingQty + row.inQty - row.outQty, row.closingQty);
  assert.equal(
    report.totalOpeningQty + report.totalInQty - report.totalOutQty,
    report.totalClosingQty
  );

  // Xuất Excel tháng đọc lại bằng SheetJS khớp từng con số
  const wb = buildMonthlyInventoryWorkbook({
    monthKey: '2026-12',
    materials: [matTho, matRo],
    stockMovements: movs,
  });
  const reloaded = XLSX.read(workbookToXlsxBytes(wb), { type: 'array' });
  assert.deepEqual(reloaded.SheetNames, ['Kho 2026-12']);
  const aoa = XLSX.utils.sheet_to_json(reloaded.Sheets['Kho 2026-12'], { header: 1 });
  const totalRow = aoa[aoa.length - 1];
  assert.equal(totalRow[3], report.totalOpeningQty);
  assert.equal(totalRow[4], report.totalInQty);
  assert.equal(totalRow[5], report.totalOutQty);
  assert.equal(totalRow[6], report.totalClosingQty);
  assert.equal(totalRow[8], report.totalClosingValue);
});

// =========================================================================
// 7. BẢO VỆ DỮ LIỆU EXCEL THẬT (92 VIỆC, VỐN 29.289.000Đ, LỢI NHUẬN 27.341.000Đ, LỆCH 0Đ)
// =========================================================================
const excelPath = path.resolve('QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
assert.ok(fs.existsSync(excelPath), 'Không tìm thấy file Excel thật');
const rawWb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', cellFormula: true, cellDates: false });
const parsed = parseExcelWorkbook(rawWb, DEFAULT_MATERIALS);

test('7. Dữ liệu Excel cũ giữ nguyên tuyệt đối (92 việc, vốn 29.289.000đ, LN 27.341.000đ) & không trừ ngược kho', () => {
  const allMaterials = [...DEFAULT_MATERIALS, ...parsed.newMaterials];
  const doneJobs = parsed.jobs.filter((j) => j.status === 'da_xong');
  assert.equal(doneJobs.length, 92);
  assert.equal(doneJobs.reduce((s, j) => s + j.collectedAmount, 0), 56_810_000);
  assert.equal(doneJobs.reduce((s, j) => s + j.totalCost, 0), 29_289_000);
  assert.equal(doneJobs.reduce((s, j) => s + j.commissionAmount, 0), 180_000);
  assert.equal(doneJobs.reduce((s, j) => s + j.profit, 0), 27_341_000);

  // Kiểm tra tồn đầu kỳ từ Trang tính 3 Excel được nạp vào stockMovements
  assert.ok(parsed.stockMovements.length > 0, 'Excel Trang tính 3 phải có tồn đầu kỳ trong stockMovements');
  const invSnap = computeInventorySnapshot({
    materials: allMaterials,
    stockMovements: parsed.stockMovements,
    inventory: parsed.inventory,
    jobs: parsed.jobs,
    packages: DEFAULT_PACKAGES,
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  assert.ok(invSnap.totalStockQty > 0, 'Tổng số lượng tồn đầu kỳ từ Excel phải > 0');

  // Mở sửa ghi chú 1 việc cũ đã xong từ Excel (kể cả có gắn materialId) -> KHÔNG trừ ngược kho!
  const sampleOldDone = {
    ...doneJobs[0],
    items: [
      { materialId: matTho.id, name: matTho.name, quantity: 1, importPrice: 120_000, refPrice: 300_000 },
    ],
  };
  assert.equal(sampleOldDone.importedFromExcel, true);
  const deltaOld = computeJobStockDeltaMovements({
    job: { ...sampleOldDone, notes: `${sampleOldDone.notes || ''} (đã xem)` },
    prevJob: sampleOldDone,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: invSnap.avgCostByMaterial,
    deviceId: 'dev-a',
    nowISO: '2026-12-12T10:00:00Z',
    todayISO: '2026-12-12',
  });
  assert.equal(
    deltaOld.movementsToAdd.length,
    0,
    'Việc cũ nhập từ Excel đã Đã xong tuyệt đối không được trừ ngược kho'
  );

  // Xuất Excel toàn bộ (10 sheet) phải chứa sheet Kho & Sổ nhập xuất đầy đủ
  const fullWb = buildFullExportWorkbook({
    apartments: parsed.apartments,
    contacts: parsed.contacts,
    machines: parsed.machines,
    jobs: parsed.jobs,
    referrers: parsed.referrers,
    materials: allMaterials,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: parsed.notebook,
    stockMovements: parsed.stockMovements,
    inventory: parsed.inventory,
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-12',
  });
  assert.ok(fullWb.SheetNames.includes('Kho'));
  assert.ok(fullWb.SheetNames.includes('Sổ nhập xuất'));

  const movSheet = XLSX.utils.sheet_to_json(fullWb.Sheets['Sổ nhập xuất'], { header: 1 });
  assert.equal(movSheet.length - 1, parsed.stockMovements.length);
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Chặng 5 (Kho vật tư) ĐẠT 100%!`);
