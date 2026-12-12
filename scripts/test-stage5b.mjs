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
import { evaluateMachineCoreDue } from '../src/utils/dueEngine.ts';
import {
  buildFullExportWorkbook,
  workbookToXlsxBytes,
} from '../src/utils/excelExporter.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  computeJobStockDeltaMovements,
  computeMaterialBalanceAndAvgCost,
} from '../src/utils/inventoryEngine.ts';
import {
  buildAppliedDealerQuoteUpdates,
  buildAppliedWebJsonUpdates,
  buildInstalledMachineFromSale,
  buildPhuongAnhSearchUrl,
  composeMachineQuoteMessage,
  computeMachineProductMetrics,
  extractDealerQuoteRowsFromAoA,
  filterAndSortMachineProducts,
  getProductPhuongAnhUrl,
  isDealerQuoteStale,
  normalizeModelKey,
  parseCsvToRows,
  previewDealerQuoteImport,
  previewWebJsonImport,
  recommendMachinesForConsultation,
} from '../src/utils/machineCatalogEngine.ts';
import {
  extractNextPageUrl,
  parseSapoCategoryHtml,
  parseSapoProductDetailHtml,
} from '../src/utils/phuongAnhParser.ts';
import { computePeriodStats, isMachineSaleJob } from '../src/utils/statsEngine.ts';
import { mergeAllRemoteSnapshots } from '../src/utils/syncMerge.ts';
import { newUUID } from '../src/utils/uuid.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

function emptyDataset() {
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
    machineProducts: [],
    reminderCycles: [],
    mergeCandidates: [],
  };
}

// =========================================================================
// 1. KIỂM THỬ PARSER SCRIPT CRAWL BẰNG HTML MẪU LƯU SẴN (KHÔNG CẦN MẠNG)
// =========================================================================
const SAMPLE_SAPO_CATEGORY_HTML = `
<!doctype html>
<html lang="vi">
<body>
  <div class="products-view-grid">
    <div class="item_product_main">
      <div class="product-thumbnail">
        <a class="image_thumb" href="/may-loc-nuoc-karofi-kaq-u95-pro" title="Máy lọc nước để gầm Karofi KAQ-U95 PRO 10 lõi">
          <img data-src="//bizweb.dktcdn.net/thumb/large/kaq-u95-pro.jpg" src="data:image/png;base64,AAA" />
        </a>
      </div>
      <h3 class="product-name">
        <a href="/may-loc-nuoc-karofi-kaq-u95-pro">Máy lọc nước để gầm Karofi KAQ-U95 PRO 10 lõi</a>
      </h3>
      <div class="price-box">
        <span class="price">5.790.000₫</span>
        <span class="compare-price">6.950.000₫</span>
      </div>
      <p>Công suất 20 L/giờ • Bảo hành: 36 tháng chính hãng</p>
    </div>

    <div class="item_product_main">
      <div class="product-thumbnail">
        <a class="image_thumb" href="/may-loc-nuoc-nong-lanh-karofi-kad-d66s-pro" title="Máy lọc nước nóng lạnh Karofi KAD-D66S PRO 11 lõi">
          <img src="/assets/kad-d66s-pro.jpg" />
        </a>
      </div>
      <h3 class="product-name">
        <a href="/may-loc-nuoc-nong-lanh-karofi-kad-d66s-pro">Máy lọc nước nóng lạnh Karofi KAD-D66S PRO 11 lõi</a>
      </h3>
      <div class="price-box">
        <span class="special-price">9.450.000đ</span>
        <span class="old-price">11.200.000đ</span>
      </div>
    </div>
  </div>
  <ul class="pagination">
    <li class="page-item"><a class="page-link" href="/may-loc-nuoc?page=2">&raquo;</a></li>
  </ul>
</body>
</html>
`;

const SAMPLE_SAPO_DETAIL_HTML = `
<html><body>
  <h1>Máy lọc nước nóng lạnh Karofi KAD-D66S PRO</h1>
  <table class="specifications">
    <tr><th>Số lõi lọc</th><td>11 lõi Smax</td></tr>
    <tr><th>Công suất lọc</th><td>20 lít/giờ</td></tr>
    <tr><th>Bảo hành</th><td>36 tháng chính hãng</td></tr>
    <tr><th>Chế độ nước</th><td>Nóng - Lạnh - Nguội</td></tr>
  </table>
</body></html>
`;

test('1. Script crawl Phương Anh (HTML mẫu offline): tách đúng hãng, model, loại, giá, ảnh, link & phân trang', () => {
  const items = parseSapoCategoryHtml(SAMPLE_SAPO_CATEGORY_HTML, {
    baseUrl: 'https://phuonganhwater.com',
    categoryUrl: 'https://phuonganhwater.com/may-loc-nuoc',
  });
  assert.equal(items.length, 2);

  const u95 = items[0];
  assert.equal(u95.brand, 'Karofi');
  assert.equal(u95.model, 'KAQ-U95 PRO');
  assert.equal(u95.machineType, 'ro_de_gam');
  assert.equal(u95.coreCount, 10);
  assert.equal(u95.capacity, '20 L/giờ');
  assert.equal(u95.webPrice, 5_790_000);
  assert.equal(u95.webListPrice, 6_950_000);
  assert.equal(u95.webUrl, 'https://phuonganhwater.com/may-loc-nuoc-karofi-kaq-u95-pro');
  assert.equal(u95.imageUrl, 'https://bizweb.dktcdn.net/thumb/large/kaq-u95-pro.jpg');

  const d66 = items[1];
  assert.equal(d66.brand, 'Karofi');
  assert.equal(d66.model, 'KAD-D66S PRO');
  assert.equal(d66.machineType, 'nong_lanh');
  assert.equal(d66.webPrice, 9_450_000);

  const nextUrl = extractNextPageUrl(
    SAMPLE_SAPO_CATEGORY_HTML,
    'https://phuonganhwater.com/may-loc-nuoc'
  );
  assert.equal(nextUrl, 'https://phuonganhwater.com/may-loc-nuoc?page=2');

  const det = parseSapoProductDetailHtml(SAMPLE_SAPO_DETAIL_HTML);
  assert.equal(det.coreCount, 11);
  assert.equal(det.capacity, '20 L/giờ');
  assert.ok(det.specs?.includes('Nóng - Lạnh - Nguội'));
});

// =========================================================================
// 2. NHẬP JSON TỪ SCRIPT CRAWL: MỚI / ĐỔI GIÁ / NGỪNG BÁN & KHÔNG GHI ĐÈ GIÁ/GHI CHÚ TỰ SỬA
// =========================================================================
test('2. Nhập JSON phát hiện mới / đổi giá / ngừng bán và KHÔNG ghi đè giá bán + ghi chú tự sửa', () => {
  const existingProducts = [
    {
      id: 'mp-1',
      brand: 'Karofi',
      model: 'KAQ-U95 PRO',
      fullName: 'Máy lọc nước Karofi KAQ-U95 PRO',
      machineType: 'ro_de_gam',
      dealerPrice: 4_200_000,
      sellingPrice: 5_400_000, // Chủ app tự đặt giá bán riêng
      manualSellingPrice: true,
      webPrice: 5_590_000, // Giá web cũ -> lần crawl mới tăng thành 5.790.000
      webUrl: 'https://phuonganhwater.com/may-loc-nuoc-karofi-kaq-u95-pro',
      notes: 'Tặng kèm bộ lõi thô dự phòng cho khách Rivana',
      status: 'dang_ban',
      createdAt: '2026-10-01T00:00:00Z',
    },
    {
      id: 'mp-old',
      brand: 'Sunhouse',
      model: 'SHA8878KV',
      fullName: 'Máy lọc nước Sunhouse SHA8878KV',
      machineType: 'ro_de_gam',
      dealerPrice: 3_100_000,
      sellingPrice: 3_950_000,
      webPrice: 4_190_000,
      webUrl: 'https://phuonganhwater.com/sunhouse-sha8878kv',
      status: 'dang_ban',
      createdAt: '2026-10-01T00:00:00Z',
    },
  ];

  const crawledItems = parseSapoCategoryHtml(SAMPLE_SAPO_CATEGORY_HTML, {
    baseUrl: 'https://phuonganhwater.com',
  });

  const preview = previewWebJsonImport({
    existingProducts,
    crawledData: { source: 'https://phuonganhwater.com', crawledAt: '2026-12-12T08:00:00Z', items: crawledItems },
  });

  assert.equal(preview.newItems.length, 1, 'KAD-D66S PRO là máy mới');
  assert.equal(preview.priceChangedItems.length, 1, 'KAQ-U95 PRO đổi giá nguồn từ 5.59tr -> 5.79tr');
  assert.equal(preview.discontinuedItems.length, 1, 'SHA8878KV không còn trong nguồn -> Ngừng bán');

  const allSelected = new Set(preview.allItems.map((x) => x.previewId));
  const applied = buildAppliedWebJsonUpdates({
    preview,
    selectedPreviewIds: allSelected,
    deviceId: 'dev-a',
    nowISO: '2026-12-12T09:00:00Z',
  });

  assert.equal(applied.addedCount, 1);
  assert.equal(applied.updatedCount, 1);
  assert.equal(applied.discontinuedCount, 1);

  const updatedU95 = applied.toPut.find((p) => p.id === 'mp-1');
  assert.equal(updatedU95.webPrice, 5_790_000, 'Giá tham khảo web phải cập nhật sang 5.790.000đ');
  assert.equal(updatedU95.sellingPrice, 5_400_000, 'TUYỆT ĐỐI không ghi đè giá bán tự sửa tay');
  assert.equal(
    updatedU95.notes,
    'Tặng kèm bộ lõi thô dự phòng cho khách Rivana',
    'TUYỆT ĐỐI không ghi đè ghi chú riêng'
  );

  // Kiểm tra chênh lệch so với GIÁ WEB THỰC BÁN (5.400k - 5.790k = -390k, không dùng giá niêm yết 6.950k!)
  const metrics = computeMachineProductMetrics(updatedU95);
  assert.equal(metrics.expectedProfit, 1_200_000);
  assert.equal(metrics.diffVsWebActual, -390_000);

  const discOld = applied.toPut.find((p) => p.id === 'mp-old');
  assert.equal(discOld.status, 'ngung_ban', 'Không còn trong nguồn phải chuyển Ngừng bán');
  assert.notEqual(discOld.deleted, true, 'Tuyệt đối không xóa máy cũ');
});

// =========================================================================
// 3. NHẬP BÁO GIÁ ĐẠI LÝ CSV, LỊCH SỬ TĂNG/GIẢM GIÁ & BÁO GIÁ CŨ > 3 THÁNG
// =========================================================================
test('3. Nhập báo giá đại lý CSV: chuẩn hóa model, lưu lịch sử giá, thiếu giá đại lý & cảnh báo > 3 tháng', () => {
  assert.equal(normalizeModelKey('kaq-u95 pro'), 'KAQU95PRO');
  assert.equal(
    buildPhuongAnhSearchUrl('KAQ-U95 PRO', 'Karofi'),
    'https://phuonganhwater.com/search?query=Karofi%20KAQ-U95%20PRO'
  );
  assert.equal(
    getProductPhuongAnhUrl({ brand: 'Karofi', model: 'KAQ-U95 PRO' }),
    'https://phuonganhwater.com/search?query=Karofi%20KAQ-U95%20PRO'
  );

  const csvText = [
    'nhom,hang,ten_day_du,model,gia_niem_yet,gia_dai_ly,ghi_chu',
    'RO để gầm,Karofi,Máy lọc nước Karofi KAQ-U95 PRO,KAQ-U95 PRO,6950000,4350000,Tăng nhẹ đầu năm',
    'Nóng lạnh,Mutosi,Máy lọc nước nóng lạnh Mutosi MP-S68HC,MP-S68HC,9800000,,Chưa có giá đại lý',
  ].join('\n');

  const rows = extractDealerQuoteRowsFromAoA(parseCsvToRows(csvText));
  assert.equal(rows.length, 2);

  const existing = [
    {
      id: 'mp-1',
      brand: 'Karofi',
      model: 'KAQ-U95 PRO',
      fullName: 'Karofi KAQ-U95 PRO',
      machineType: 'ro_de_gam',
      dealerPrice: 4_200_000,
      sellingPrice: 5_400_000,
      manualSellingPrice: true,
      priceUpdatedDate: '2026-01-15',
      dealerPriceHistory: [{ date: '2026-01-15', dealerPrice: 4_200_000, source: 'csv' }],
      status: 'dang_ban',
      createdAt: '2026-01-15T00:00:00Z',
    },
  ];
  assert.equal(isDealerQuoteStale('2026-01-15', '2026-12-12'), true, 'Quá 90 ngày là báo giá cũ');
  assert.equal(isDealerQuoteStale('2026-11-01', '2026-12-12'), false);

  const preview = previewDealerQuoteImport({ existingProducts: existing, rows });
  assert.equal(preview.length, 2);
  assert.equal(preview[0].kind, 'price_changed');
  assert.equal(preview[1].kind, 'new');
  assert.equal(preview[1].missingDealerPrice, true);

  const applied = buildAppliedDealerQuoteUpdates({
    items: preview,
    selectedPreviewIds: new Set(preview.map((x) => x.previewId)),
    quoteDate: '2026-12-12',
    deviceId: 'dev-a',
    nowISO: '2026-12-12T09:00:00Z',
  });
  const updated = applied.toPut.find((p) => p.id === 'mp-1');
  assert.equal(updated.dealerPrice, 4_350_000);
  assert.equal(updated.dealerPriceHistory.length, 2);
  assert.equal(computeMachineProductMetrics(updated).dealerPriceDelta, 150_000);
  assert.equal(updated.sellingPrice, 5_400_000, 'Giữ nguyên giá bán đã tự đặt');

  const added = applied.toPut.find((p) => p.model === 'MP-S68HC');
  assert.equal(added.missingDealerPrice, true, 'Dòng thiếu gia_dai_ly phải đánh dấu vào Cần kiểm tra');
});

// =========================================================================
// 4. TƯ VẤN BÁN MÁY THEO NGÂN SÁCH & NGUỒN NƯỚC + TIN BÁO GIÁ MÁY
// =========================================================================
test('4. Tư vấn bán máy gợi ý đúng Top 3 theo ngân sách, nguồn nước, chỗ đặt, nóng lạnh & soạn tin báo giá', () => {
  const catalog = [
    {
      id: 'p-nano',
      brand: 'Geyser',
      model: 'ECOTAR 5',
      fullName: 'Máy lọc nước Nano Geyser Ecotar 5',
      machineType: 'nano_uf',
      coreCount: 3,
      capacity: '180 L/giờ',
      dealerPrice: 3_500_000,
      sellingPrice: 4_800_000,
      status: 'dang_ban',
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'p-ro-gam',
      brand: 'Karofi',
      model: 'KAQ-U95 PRO',
      fullName: 'Máy lọc nước Karofi KAQ-U95 PRO',
      machineType: 'ro_de_gam',
      coreCount: 10,
      capacity: '20 L/giờ',
      warranty: '36 tháng chính hãng',
      dealerPrice: 4_200_000,
      sellingPrice: 5_500_000,
      webUrl: 'https://phuonganhwater.com/karofi-kaq-u95-pro',
      status: 'dang_ban',
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'p-nl',
      brand: 'Karofi',
      model: 'KAD-D66S PRO',
      fullName: 'Máy lọc nước nóng lạnh Karofi KAD-D66S PRO',
      machineType: 'nong_lanh',
      coreCount: 11,
      capacity: '20 L/giờ',
      dealerPrice: 7_500_000,
      sellingPrice: 9_200_000,
      status: 'dang_ban',
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'p-ion',
      brand: 'Panasonic',
      model: 'TK-AS45',
      fullName: 'Máy lọc nước ION kiềm Panasonic TK-AS45',
      machineType: 'ion_kiem',
      coreCount: 5,
      dealerPrice: 18_000_000,
      sellingPrice: 22_000_000,
      status: 'dang_ban',
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'p-stopped',
      brand: 'Karofi',
      model: 'OLD-01',
      fullName: 'Máy ngừng bán',
      machineType: 'ro_de_gam',
      dealerPrice: 2_000_000,
      sellingPrice: 3_000_000,
      status: 'ngung_ban',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ];

  // Ca A: Nước giếng/nhiễm phèn + để gầm + ngân sách 6 triệu -> RO để gầm 10 lõi #1, Nano UF bị hạ điểm mạnh, Ngừng bán bị loại
  const recA = recommendMachinesForConsultation(catalog, {
    budgetMax: 6_000_000,
    waterSource: 'nhiem_phen',
    peopleCount: '3_5',
    placement: 'de_gam',
    needHotCold: 'khong',
  });
  assert.equal(recA.length, 3);
  assert.equal(recA[0].product.id, 'p-ro-gam');
  assert.ok(recA.every((r) => r.product.status === 'dang_ban'));
  assert.ok(recA[0].reasons.length > 0);

  // Ca B: Cần nóng lạnh + tủ đứng + ngân sách 10 triệu -> KAD-D66S PRO đứng #1
  const recB = recommendMachinesForConsultation(catalog, {
    budgetMax: 10_000_000,
    waterSource: 'nuoc_may',
    peopleCount: '6_plus',
    placement: 'co_tu',
    needHotCold: 'nong_lanh',
  });
  assert.equal(recB[0].product.id, 'p-nl');

  // Tìm kiếm không dấu trong danh mục
  const found = filterAndSortMachineProducts(catalog, { query: 'nong lanh', status: 'dang_ban' });
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'p-nl');

  // Tin nhắn báo giá máy từ mẫu bao_gia_may
  const quoteMsg = composeMachineQuoteMessage({
    product: catalog[1],
    customerName: 'Chị Trúc',
    templates: DEFAULT_TEMPLATES,
  });
  assert.ok(quoteMsg.includes('Karofi KAQ-U95 PRO'));
  assert.ok(quoteMsg.includes('5.500.000đ'));
  assert.ok(quoteMsg.includes('36 tháng chính hãng'));
  assert.ok(quoteMsg.includes('https://phuonganhwater.com/karofi-kaq-u95-pro'));
});

// =========================================================================
// 5. BÁN MÁY -> TẠO MÁY VÀO CĂN + BẮT ĐẦU CHU KỲ LÕI + TRỪ/HOÀN KHO + THỐNG KÊ RIÊNG
// =========================================================================
test('5. Chốt bán máy: tự thêm máy vào căn + tính chu kỳ lõi + trừ/hoàn kho + thống kê Bán máy riêng', () => {
  const machineMatId = newUUID();
  const machineMaterial = {
    id: machineMatId,
    name: 'Máy lọc nước Karofi KAQ-U95 PRO',
    group: 'may',
    unit: 'máy',
    importPrice: 4_200_000,
    refPrice: 5_500_000,
    active: true,
  };

  const product = {
    id: newUUID(),
    brand: 'Karofi',
    model: 'KAQ-U95 PRO',
    fullName: 'Máy lọc nước Karofi KAQ-U95 PRO',
    machineType: 'ro_de_gam',
    coreCount: 10,
    warranty: '36 tháng chính hãng',
    dealerPrice: 4_200_000,
    sellingPrice: 5_500_000,
    defaultCoreMonths: { loi_tho: 6, cum_chuc_nang: 12, loi_ro: 24 },
    linkedMaterialId: machineMatId,
    status: 'dang_ban',
    createdAt: '2026-12-01T00:00:00Z',
  };

  // Khi hoàn thành việc lắp máy ngày 2026-12-12 -> tạo máy vào căn + bắt đầu chu kỳ lõi
  const installedMachine = buildInstalledMachineFromSale({
    product,
    apartmentId: 'apt-rivana-1',
    installDate: '2026-12-12',
    deviceId: 'dev-a',
    nowISO: '2026-12-12T10:00:00Z',
  });
  assert.equal(installedMachine.brand, 'Karofi');
  assert.equal(installedMachine.model, 'KAQ-U95 PRO');
  assert.equal(installedMachine.purchaseDate?.isoDate, '2026-12-12');

  // Kiểm tra dueEngine dùng đúng ngày lắp + chu kỳ lõi riêng của máy (lõi thô 6 tháng -> 2027-06-12)
  const evalTho = evaluateMachineCoreDue({
    machine: installedMachine,
    coreGroup: 'loi_tho',
    machineJobs: [],
    settings: DEFAULT_SETTINGS,
    today: '2026-12-12',
  });
  assert.equal(evalTho.baseSource, 'purchase');
  assert.equal(evalTho.dueDate, '2027-06-12');

  const evalRo = evaluateMachineCoreDue({
    machine: installedMachine,
    coreGroup: 'loi_ro',
    machineJobs: [],
    settings: DEFAULT_SETTINGS,
    today: '2026-12-12',
  });
  assert.equal(evalRo.dueDate, '2028-12-12');

  // Kiểm tra trừ kho khi bán Đã xong & hoàn kho khi Hủy (sổ phát sinh Chặng 5)
  const initialStock = [
    {
      id: newUUID(),
      materialId: machineMatId,
      type: 'nhap',
      quantity: 3,
      unitCost: 4_200_000,
      date: '2026-12-01',
    },
  ];
  const saleJobDone = {
    id: newUUID(),
    apartmentId: 'apt-rivana-1',
    machineId: installedMachine.id,
    contactId: 'ct-1',
    executionDate: '2026-12-12',
    serviceTypes: ['lap_dat'],
    soldMachineProductId: product.id,
    soldMachineCreatedId: installedMachine.id,
    items: [
      {
        materialId: machineMatId,
        name: product.fullName,
        group: 'may',
        quantity: 1,
        importPrice: 4_200_000,
        refPrice: 5_500_000,
      },
    ],
    collectedAmount: 5_500_000,
    totalCost: 4_200_000,
    totalRefPrice: 5_500_000,
    commissionAmount: 200_000,
    profit: 1_100_000,
    status: 'da_xong',
    coreGroupsReplaced: [],
    createdAt: '2026-12-12T10:00:00Z',
    updatedAt: '2026-12-12T10:00:00Z',
  };
  assert.equal(isMachineSaleJob(saleJobDone), true);

  const avgMap = new Map([[machineMatId, 4_200_000]]);
  const deduct = computeJobStockDeltaMovements({
    job: saleJobDone,
    existingJobMovements: [],
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-12T10:00:00Z',
    todayISO: '2026-12-12',
  });
  assert.equal(deduct.movementsToAdd.length, 1);
  assert.equal(deduct.movementsToAdd[0].type, 'xuat');
  assert.equal(deduct.movementsToAdd[0].quantity, 1);

  const ledgerAfterSale = [...initialStock, ...deduct.movementsToAdd];
  assert.equal(
    computeMaterialBalanceAndAvgCost({ material: machineMaterial, movements: ledgerAfterSale }).stockQty,
    2
  );

  // Hủy đơn bán máy -> hoàn lại kho đúng 1 máy (về lại 3)
  const refund = computeJobStockDeltaMovements({
    job: { ...saleJobDone, status: 'huy' },
    prevJob: saleJobDone,
    existingJobMovements: deduct.movementsToAdd,
    packages: DEFAULT_PACKAGES,
    avgCostByMaterial: avgMap,
    deviceId: 'dev-a',
    nowISO: '2026-12-12T11:00:00Z',
    todayISO: '2026-12-12',
  });
  assert.equal(refund.movementsToAdd.length, 1);
  assert.equal(refund.movementsToAdd[0].type, 'hoan');
  assert.equal(
    computeMaterialBalanceAndAvgCost({
      material: machineMaterial,
      movements: [...ledgerAfterSale, ...refund.movementsToAdd],
    }).stockQty,
    3
  );

  // Thống kê tháng tách riêng Bán máy & Dịch vụ
  const coreJobDone = {
    id: newUUID(),
    apartmentId: 'apt-rivana-1',
    contactId: 'ct-1',
    executionDate: '2026-12-15',
    serviceTypes: ['thay_loi'],
    items: [],
    collectedAmount: 300_000,
    totalCost: 90_000,
    totalRefPrice: 360_000,
    commissionAmount: 0,
    profit: 210_000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-15T10:00:00Z',
    updatedAt: '2026-12-15T10:00:00Z',
  };
  const stats = computePeriodStats({
    mode: 'month',
    periodKey: '2026-12',
    jobs: [saleJobDone, coreJobDone],
    apartments: [],
    contacts: [],
    packages: DEFAULT_PACKAGES,
  });
  assert.equal(stats.machineSales.jobCount, 1);
  assert.equal(stats.machineSales.revenue, 5_500_000);
  assert.equal(stats.machineSales.cost, 4_200_000);
  assert.equal(stats.machineSales.commission, 200_000);
  assert.equal(stats.machineSales.profit, 1_100_000);
  assert.equal(stats.serviceOnly.jobCount, 1);
  assert.equal(stats.serviceOnly.profit, 210_000);
  assert.equal(stats.revenue, 5_800_000);
  assert.equal(stats.profit, 1_310_000);
});

// =========================================================================
// 6. ĐỒNG BỘ 2 MÁY CHO machineProducts + XUẤT EXCEL SHEET "Máy bán" + GIỮ NGUYÊN SỐ LIỆU EXCEL CŨ
// =========================================================================
test('6. Đồng bộ 2 máy cho machineProducts, xuất Excel sheet "Máy bán" & giữ nguyên 0đ lệch dữ liệu Excel cũ', () => {
  const prod = {
    id: newUUID(),
    brand: 'Karofi',
    model: 'KAQ-U95 PRO',
    fullName: 'Máy lọc nước Karofi KAQ-U95 PRO',
    machineType: 'ro_de_gam',
    coreCount: 10,
    capacity: '20 L/giờ',
    warranty: '36 tháng',
    dealerPrice: 4_200_000,
    sellingPrice: 5_500_000,
    webPrice: 5_790_000,
    status: 'dang_ban',
    createdAt: '2026-12-12T08:00:00Z',
    updatedAt: '2026-12-12T08:00:00Z',
    deviceId: 'phone-A',
    deleted: false,
  };

  // Đồng bộ từ Máy A sang Máy B
  const dsA = emptyDataset();
  dsA.machineProducts.push(prod);
  const dsB = emptyDataset();

  const mergedB = mergeAllRemoteSnapshots({
    localDataset: dsB,
    localSettings: { ...DEFAULT_SETTINGS },
    localDeviceName: 'Máy vợ',
    remoteSnapshots: [
      {
        schemaVersion: 1,
        deviceId: 'phone-A',
        deviceName: 'Máy anh',
        exportedAt: '2026-12-12T09:00:00Z',
        tables: dsA,
      },
    ],
  });
  assert.equal(mergedB.mergedDataset.machineProducts?.length, 1);
  assert.equal(mergedB.mergedDataset.machineProducts[0].model, 'KAQ-U95 PRO');

  // Đối chiếu Excel thật (lệch 0đ) & Xuất Excel toàn bộ có trang tính "Máy bán"
  const excelPath = path.resolve('QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
  assert.ok(fs.existsSync(excelPath), 'Không tìm thấy file Excel thật');
  const rawWb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', cellFormula: true, cellDates: false });
  const parsed = parseExcelWorkbook(rawWb, DEFAULT_MATERIALS);

  const doneJobs = parsed.jobs.filter((j) => j.status === 'da_xong');
  assert.equal(doneJobs.length, 92);
  assert.equal(doneJobs.reduce((s, j) => s + j.collectedAmount, 0), 56_810_000);
  assert.equal(doneJobs.reduce((s, j) => s + j.totalCost, 0), 29_289_000);
  assert.equal(doneJobs.reduce((s, j) => s + j.profit, 0), 27_341_000);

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
    stockMovements: parsed.stockMovements,
    inventory: parsed.inventory,
    machineProducts: [prod],
    settings: DEFAULT_SETTINGS,
  });
  assert.ok(fullWb.SheetNames.includes('Máy bán'));
  const reloaded = XLSX.read(workbookToXlsxBytes(fullWb), { type: 'array' });
  const mpRows = XLSX.utils.sheet_to_json(reloaded.Sheets['Máy bán'], { header: 1 });
  assert.equal(mpRows.length, 2);
  assert.equal(mpRows[1][1], 'KAQ-U95 PRO');
  assert.equal(mpRows[1][7], 4_200_000);
  assert.equal(mpRows[1][8], 5_500_000);
  assert.equal(mpRows[1][9], 1_300_000);
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Chặng 5B (Danh mục máy bán & Tư vấn) ĐẠT 100%!`);
