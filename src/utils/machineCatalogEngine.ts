import type {
  CoreGroup,
  Machine,
  MachineProduct,
  MachineProductStatus,
  MachineType,
  MessageTemplate,
} from '../types/models.ts';
import { DEFAULT_TEMPLATES } from '../data/defaultCatalog.ts';
import {
  findMachineModelPreset,
  MACHINE_TYPE_LABEL_MAP,
} from '../data/machinePresets.ts';
import { diffDaysISO } from './dueEngine.ts';
import { formatMoney } from './format.ts';
import type { CrawledCatalogFile, CrawledMachineItem } from './phuongAnhParser.ts';
import { detectBrandFromText, detectMachineTypeFromText, parsePriceVND } from './phuongAnhParser.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { cleanMessageText } from './textClean.ts';
import { newUUID } from './uuid.ts';

export const PHUONG_ANH_BASE_URL = 'https://phuonganhwater.com';
export const DEALER_QUOTE_STALE_DAYS = 90;

/** Chuẩn hóa mã model: viết hoa, bỏ khoảng trắng/dấu gạch/chấm để tự khớp chính xác */
export function normalizeModelKey(model?: string | null): string {
  return (model || '').trim().toUpperCase().replace(/[\s\-_.\/]+/g, '');
}

/** Tạo URL tìm kiếm theo model trên web phuonganhwater.com (nền Sapo) */
export function buildPhuongAnhSearchUrl(model: string, brand?: string): string {
  const q = [brand && brand !== 'Khác' ? brand : '', model].filter(Boolean).join(' ').trim();
  return `${PHUONG_ANH_BASE_URL}/search?query=${encodeURIComponent(q || model)}`;
}

/** Link mở web Phương Anh: ưu tiên link sản phẩm trực tiếp, chưa có thì mở trang tìm kiếm theo model */
export function getProductPhuongAnhUrl(
  product: Pick<MachineProduct, 'webUrl' | 'model' | 'brand'>
): string {
  if (product.webUrl?.trim()) return product.webUrl.trim();
  return buildPhuongAnhSearchUrl(product.model, product.brand);
}

/** Báo giá đại lý quá 3 tháng (90 ngày) → hiện nhãn "Báo giá cũ – nên hỏi giá mới" */
export function isDealerQuoteStale(priceUpdatedDate?: string, todayISO?: string): boolean {
  if (!priceUpdatedDate || !todayISO) return false;
  return diffDaysISO(priceUpdatedDate, todayISO) > DEALER_QUOTE_STALE_DAYS;
}

/** Tính lãi dự kiến, chênh lệch so với GIÁ WEB THỰC BÁN (không dùng giá niêm yết) & biến động giá đại lý */
export function computeMachineProductMetrics(product: MachineProduct): {
  expectedProfit: number;
  diffVsWebActual: number | null;
  dealerPriceDelta: number | null;
} {
  const dealer = Math.max(0, Number(product.dealerPrice) || 0);
  const selling = Math.max(0, Number(product.sellingPrice) || 0);
  const expectedProfit = selling > 0 && dealer > 0 ? selling - dealer : 0;

  const webActual = Number(product.webPrice) || 0;
  const diffVsWebActual = webActual > 0 && selling > 0 ? selling - webActual : null;

  let dealerPriceDelta: number | null = null;
  const hist = product.dealerPriceHistory ?? [];
  if (hist.length >= 2) {
    dealerPriceDelta = hist[hist.length - 1].dealerPrice - hist[hist.length - 2].dealerPrice;
  }

  return { expectedProfit, diffVsWebActual, dealerPriceDelta };
}

/** Tổng hợp thông số ngắn gọn của 1 mẫu máy để hiển thị & chèn vào biến {thong_so} */
export function formatMachineProductSpecs(product: MachineProduct): string {
  const parts: string[] = [];
  if (product.machineType && product.machineType !== 'khac') {
    parts.push(MACHINE_TYPE_LABEL_MAP[product.machineType]);
  }
  if (product.coreCount) parts.push(`${product.coreCount} lõi lọc`);
  if (product.capacity) parts.push(`Công suất ${product.capacity}`);
  if (product.specs && !parts.some((p) => product.specs!.toLowerCase().includes(p.toLowerCase()))) {
    parts.push(product.specs);
  }
  return parts.join(' • ') || 'Lọc sạch đạt chuẩn uống trực tiếp';
}

// =========================================================================
// 1. XEM TRƯỚC & ÁP DỤNG NHẬP FILE JSON TỪ SCRIPT CRAWL PHƯƠNG ANH
// =========================================================================

export type MachineImportPreviewKind = 'new' | 'price_changed' | 'unchanged' | 'discontinued';

export interface WebJsonImportPreviewItem {
  previewId: string;
  kind: MachineImportPreviewKind;
  selectedByDefault: boolean;
  existingProduct?: MachineProduct;
  incoming?: CrawledMachineItem;
  oldWebPrice?: number;
  newWebPrice?: number;
  summaryNote: string;
}

export interface WebJsonImportPreview {
  source: string;
  crawledAt: string;
  newItems: WebJsonImportPreviewItem[];
  priceChangedItems: WebJsonImportPreviewItem[];
  unchangedItems: WebJsonImportPreviewItem[];
  discontinuedItems: WebJsonImportPreviewItem[];
  allItems: WebJsonImportPreviewItem[];
}

/** Chấp nhận cả format CrawledCatalogFile { items: [...] } lẫn mảng CrawledMachineItem[] trực tiếp */
export function normalizeCrawledJsonPayload(raw: unknown): CrawledCatalogFile {
  if (Array.isArray(raw)) {
    return {
      source: PHUONG_ANH_BASE_URL,
      crawledAt: new Date().toISOString(),
      totalItems: raw.length,
      pagesCrawled: 1,
      items: raw as CrawledMachineItem[],
    };
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as CrawledCatalogFile).items)) {
    const obj = raw as CrawledCatalogFile;
    return {
      source: obj.source || PHUONG_ANH_BASE_URL,
      crawledAt: obj.crawledAt || new Date().toISOString(),
      totalItems: obj.items.length,
      pagesCrawled: obj.pagesCrawled || 1,
      errors: obj.errors,
      items: obj.items,
    };
  }
  throw new Error('File JSON không đúng định dạng danh mục máy bán (thiếu mảng "items").');
}

/**
 * So sánh file JSON từ script crawl với danh mục hiện có:
 * - Phân loại: MỚI / ĐỔI GIÁ nguồn / KHÔNG ĐỔI / KHÔNG CÒN trong nguồn (đánh dấu Ngừng bán, KHÔNG xóa).
 * - Tự khớp theo model chuẩn hóa (viết hoa, bỏ khoảng trắng/gạch) hoặc theo webUrl.
 */
export function previewWebJsonImport(params: {
  existingProducts: MachineProduct[];
  crawledData: unknown;
}): WebJsonImportPreview {
  const payload = normalizeCrawledJsonPayload(params.crawledData);
  const activeExisting = params.existingProducts.filter((p) => !p.deleted);

  const byModelKey = new Map<string, MachineProduct>();
  const byUrl = new Map<string, MachineProduct>();
  for (const p of activeExisting) {
    const mk = normalizeModelKey(p.model);
    if (mk) byModelKey.set(mk, p);
    if (p.webUrl) byUrl.set(p.webUrl.trim().toLowerCase(), p);
  }

  const matchedExistingIds = new Set<string>();
  const newItems: WebJsonImportPreviewItem[] = [];
  const priceChangedItems: WebJsonImportPreviewItem[] = [];
  const unchangedItems: WebJsonImportPreviewItem[] = [];

  for (let idx = 0; idx < payload.items.length; idx++) {
    const inc = payload.items[idx];
    if (!inc || (!inc.model && !inc.fullName)) continue;

    const mk = normalizeModelKey(inc.model || inc.fullName);
    const urlKey = (inc.webUrl || '').trim().toLowerCase();
    const existing = (mk ? byModelKey.get(mk) : undefined) || (urlKey ? byUrl.get(urlKey) : undefined);

    if (!existing) {
      newItems.push({
        previewId: `new-${idx}-${mk || idx}`,
        kind: 'new',
        selectedByDefault: true,
        incoming: inc,
        newWebPrice: inc.webPrice,
        summaryNote: `Máy mới từ nguồn • Giá web: ${inc.webPrice > 0 ? formatMoney(inc.webPrice) : 'Liên hệ'}`,
      });
      continue;
    }

    matchedExistingIds.add(existing.id);
    const oldWeb = Number(existing.webPrice) || 0;
    const newWeb = Number(inc.webPrice) || 0;
    const priceChanged = newWeb > 0 && newWeb !== oldWeb;
    const metadataChanged =
      (inc.webUrl && inc.webUrl !== existing.webUrl) ||
      (inc.imageUrl && inc.imageUrl !== existing.imageUrl) ||
      existing.status === 'ngung_ban';

    if (priceChanged || metadataChanged) {
      const diff = newWeb - oldWeb;
      const diffLabel =
        oldWeb > 0 && newWeb > 0 && diff !== 0
          ? `${diff > 0 ? 'Tăng' : 'Giảm'} ${formatMoney(Math.abs(diff))}`
          : existing.status === 'ngung_ban'
            ? 'Có lại trong nguồn (mở lại Đang bán)'
            : 'Cập nhật giá/link nguồn';
      priceChangedItems.push({
        previewId: `chg-${existing.id}`,
        kind: 'price_changed',
        selectedByDefault: true,
        existingProduct: existing,
        incoming: inc,
        oldWebPrice: oldWeb,
        newWebPrice: newWeb,
        summaryNote: `${diffLabel}${existing.manualSellingPrice ? ' • Giữ nguyên giá bán tự sửa' : ''}`,
      });
    } else {
      unchangedItems.push({
        previewId: `same-${existing.id}`,
        kind: 'unchanged',
        selectedByDefault: false,
        existingProduct: existing,
        incoming: inc,
        oldWebPrice: oldWeb,
        newWebPrice: newWeb,
        summaryNote: 'Không thay đổi giá nguồn',
      });
    }
  }

  // Máy đang bán có nguồn từ web (có webUrl hoặc webPrice) nhưng KHÔNG CÒN trong file JSON mới -> đề xuất Ngừng bán
  const discontinuedItems: WebJsonImportPreviewItem[] = [];
  for (const p of activeExisting) {
    if (matchedExistingIds.has(p.id)) continue;
    if (p.status !== 'dang_ban') continue;
    const trackedFromWeb = Boolean(p.webUrl || (p.webPrice && p.webPrice > 0));
    if (!trackedFromWeb) continue;

    discontinuedItems.push({
      previewId: `disc-${p.id}`,
      kind: 'discontinued',
      selectedByDefault: true,
      existingProduct: p,
      oldWebPrice: p.webPrice,
      summaryNote: 'Không còn trên nguồn → đánh dấu Ngừng bán (không xóa)',
    });
  }

  return {
    source: payload.source,
    crawledAt: payload.crawledAt,
    newItems,
    priceChangedItems,
    unchangedItems,
    discontinuedItems,
    allItems: [...newItems, ...priceChangedItems, ...discontinuedItems, ...unchangedItems],
  };
}

/**
 * Tạo danh sách `MachineProduct` cần lưu khi người dùng xác nhận áp dụng các mục đã chọn từ JSON nguồn.
 * QUY TẮC BẮT BUỘC:
 * - TUYỆT ĐỐI KHÔNG ghi đè `sellingPrice` (nếu đã có / tự sửa tay) và `notes` (nếu người dùng đã nhập).
 * - Chỉ cập nhật giá tham khảo nguồn (`webPrice`, `webListPrice`, `webUrl`, `imageUrl`) và bổ sung thông số còn thiếu.
 * - Máy không còn trong nguồn -> chỉ đổi `status: 'ngung_ban'`, KHÔNG xóa!
 */
export function buildAppliedWebJsonUpdates(params: {
  preview: WebJsonImportPreview;
  selectedPreviewIds: Set<string>;
  deviceId: string;
  nowISO: string;
}): {
  toPut: MachineProduct[];
  addedCount: number;
  updatedCount: number;
  discontinuedCount: number;
} {
  const { preview, selectedPreviewIds, deviceId, nowISO } = params;
  const toPut: MachineProduct[] = [];
  let addedCount = 0;
  let updatedCount = 0;
  let discontinuedCount = 0;

  for (const item of preview.allItems) {
    if (!selectedPreviewIds.has(item.previewId)) continue;

    if (item.kind === 'new' && item.incoming) {
      const inc = item.incoming;
      const preset = findMachineModelPreset(inc.model);
      const webPrice = Math.max(0, Number(inc.webPrice) || 0);
      toPut.push({
        id: newUUID(),
        brand: preset?.brand || inc.brand || detectBrandFromText(inc.fullName),
        model: (inc.model || inc.fullName).trim(),
        fullName: inc.fullName.trim(),
        machineType: preset?.machineType || inc.machineType || detectMachineTypeFromText(inc.fullName),
        coreCount: inc.coreCount ?? preset?.coreCount,
        capacity: inc.capacity,
        specs: inc.specs,
        warranty: inc.warranty || '36 tháng chính hãng',
        listPrice: inc.webListPrice,
        dealerPrice: 0,
        sellingPrice: webPrice,
        manualSellingPrice: false,
        webPrice: webPrice > 0 ? webPrice : undefined,
        webListPrice: inc.webListPrice,
        webUrl: inc.webUrl || undefined,
        imageUrl: inc.imageUrl || undefined,
        status: 'dang_ban',
        missingDealerPrice: true,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
      addedCount++;
    } else if (item.kind === 'price_changed' && item.existingProduct && item.incoming) {
      const ex = item.existingProduct;
      const inc = item.incoming;
      const newWeb = Math.max(0, Number(inc.webPrice) || 0);

      // Bảo vệ tuyệt đối giá bán đã tự sửa tay (hoặc đã có giá bán > 0 và không muốn bị đè)
      const keepSellingPrice = ex.manualSellingPrice || (ex.sellingPrice > 0 && ex.dealerPrice > 0);
      const nextSellingPrice = keepSellingPrice
        ? ex.sellingPrice
        : newWeb > 0
          ? newWeb
          : ex.sellingPrice;

      toPut.push({
        ...ex,
        // Chỉ cập nhật giá nguồn & link/ảnh & thông số còn thiếu; KHÔNG đè notes hay giá bán tự sửa!
        webPrice: newWeb > 0 ? newWeb : ex.webPrice,
        webListPrice: inc.webListPrice ?? ex.webListPrice,
        webUrl: inc.webUrl || ex.webUrl,
        imageUrl: inc.imageUrl || ex.imageUrl,
        coreCount: ex.coreCount ?? inc.coreCount,
        capacity: ex.capacity || inc.capacity,
        warranty: ex.warranty || inc.warranty,
        specs: ex.specs || inc.specs,
        sellingPrice: nextSellingPrice,
        notes: ex.notes,
        status: 'dang_ban',
        updatedAt: nowISO,
        deviceId,
      });
      updatedCount++;
    } else if (item.kind === 'discontinued' && item.existingProduct) {
      toPut.push({
        ...item.existingProduct,
        status: 'ngung_ban',
        updatedAt: nowISO,
        deviceId,
      });
      discontinuedCount++;
    }
  }

  return { toPut, addedCount, updatedCount, discontinuedCount };
}

// =========================================================================
// 2. NHẬP BÁO GIÁ ĐẠI LÝ TỪ CSV / EXCEL (Mục 3.9: nhom, hang, ten_day_du, model, gia_niem_yet, gia_dai_ly, ghi_chu)
// =========================================================================

export interface DealerQuoteRow {
  nhom: string;
  hang: string;
  ten_day_du: string;
  model: string;
  gia_niem_yet: number;
  gia_dai_ly: number;
  ghi_chu: string;
}

/** Parse CSV hỗ trợ dấu ngoặc kép & BOM UTF-8 */
export function parseCsvToRows(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export function extractDealerQuoteRowsFromAoA(aoa: unknown[][]): DealerQuoteRow[] {
  if (aoa.length < 2) return [];
  const header = aoa[0].map((c) =>
    stripVietnameseAccents(String(c ?? '')).replace(/[^a-z0-9]+/g, '_')
  );
  const idx = (keys: string[]) => header.findIndex((h) => keys.some((k) => h.includes(k)));

  const iNhom = idx(['nhom', 'loai']);
  const iHang = idx(['hang', 'thuong_hieu', 'brand']);
  const iTen = idx(['ten_day_du', 'ten_san_pham', 'ten']);
  const iModel = idx(['model', 'ma_san_pham', 'ma_may']);
  const iNiemYet = idx(['gia_niem_yet', 'niem_yet']);
  const iDaiLy = idx(['gia_dai_ly', 'gia_nhap', 'dai_ly']);
  const iNote = idx(['ghi_chu', 'note']);

  const out: DealerQuoteRow[] = [];
  for (let r = 1; r < aoa.length; r++) {
    const row = aoa[r];
    if (!row || row.every((c) => String(c ?? '').trim() === '')) continue;
    const model = iModel >= 0 ? String(row[iModel] ?? '').trim() : '';
    const fullName = iTen >= 0 ? String(row[iTen] ?? '').trim() : '';
    if (!model && !fullName) continue;

    out.push({
      nhom: iNhom >= 0 ? String(row[iNhom] ?? '').trim() : '',
      hang: iHang >= 0 ? String(row[iHang] ?? '').trim() : '',
      ten_day_du: fullName || model,
      model: model || fullName,
      gia_niem_yet: iNiemYet >= 0 ? parsePriceVND(String(row[iNiemYet] ?? '')) : 0,
      gia_dai_ly: iDaiLy >= 0 ? parsePriceVND(String(row[iDaiLy] ?? '')) : 0,
      ghi_chu: iNote >= 0 ? String(row[iNote] ?? '').trim() : '',
    });
  }
  return out;
}

export interface DealerQuoteImportPreviewItem {
  previewId: string;
  kind: 'new' | 'price_changed' | 'unchanged';
  selectedByDefault: boolean;
  existingProduct?: MachineProduct;
  row: DealerQuoteRow;
  oldDealerPrice?: number;
  newDealerPrice: number;
  missingDealerPrice: boolean;
  summaryNote: string;
}

export function previewDealerQuoteImport(params: {
  existingProducts: MachineProduct[];
  rows: DealerQuoteRow[];
}): DealerQuoteImportPreviewItem[] {
  const byModelKey = new Map<string, MachineProduct>();
  for (const p of params.existingProducts.filter((x) => !x.deleted)) {
    const mk = normalizeModelKey(p.model);
    if (mk) byModelKey.set(mk, p);
  }

  return params.rows.map((row, i) => {
    const mk = normalizeModelKey(row.model);
    const existing = mk ? byModelKey.get(mk) : undefined;
    const missingDealerPrice = row.gia_dai_ly <= 0;

    if (!existing) {
      return {
        previewId: `csv-new-${i}-${mk}`,
        kind: 'new',
        selectedByDefault: true,
        row,
        newDealerPrice: row.gia_dai_ly,
        missingDealerPrice,
        summaryNote: missingDealerPrice
          ? 'Máy mới • THIẾU giá đại lý (sẽ đưa vào Cần kiểm tra)'
          : `Máy mới • Giá đại lý: ${formatMoney(row.gia_dai_ly)}`,
      };
    }

    const oldDealer = existing.dealerPrice || 0;
    const changed = row.gia_dai_ly !== oldDealer || (row.gia_niem_yet > 0 && row.gia_niem_yet !== existing.listPrice);
    const diff = row.gia_dai_ly - oldDealer;

    return {
      previewId: `csv-upd-${existing.id}`,
      kind: changed ? 'price_changed' : 'unchanged',
      selectedByDefault: changed,
      existingProduct: existing,
      row,
      oldDealerPrice: oldDealer,
      newDealerPrice: row.gia_dai_ly,
      missingDealerPrice,
      summaryNote: !changed
        ? 'Giá đại lý không đổi'
        : oldDealer > 0 && row.gia_dai_ly > 0
          ? `Giá đại lý ${diff > 0 ? 'tăng' : 'giảm'} ${formatMoney(Math.abs(diff))}`
          : missingDealerPrice
            ? 'Thiếu giá đại lý'
            : `Cập nhật giá đại lý: ${formatMoney(row.gia_dai_ly)}`,
    };
  });
}

export function buildAppliedDealerQuoteUpdates(params: {
  items: DealerQuoteImportPreviewItem[];
  selectedPreviewIds: Set<string>;
  quoteDate: string; // YYYY-MM-DD
  deviceId: string;
  nowISO: string;
}): { toPut: MachineProduct[]; addedCount: number; updatedCount: number } {
  const { items, selectedPreviewIds, quoteDate, deviceId, nowISO } = params;
  const toPut: MachineProduct[] = [];
  let addedCount = 0;
  let updatedCount = 0;

  for (const it of items) {
    if (!selectedPreviewIds.has(it.previewId)) continue;
    const r = it.row;
    const preset = findMachineModelPreset(r.model);

    if (it.kind === 'new') {
      const defaultSell =
        r.gia_niem_yet > r.gia_dai_ly
          ? r.gia_niem_yet
          : r.gia_dai_ly > 0
            ? Math.round((r.gia_dai_ly * 1.18) / 50000) * 50000
            : 0;
      toPut.push({
        id: newUUID(),
        brand: preset?.brand || r.hang || detectBrandFromText(r.ten_day_du),
        model: r.model,
        fullName: r.ten_day_du,
        machineType:
          preset?.machineType || detectMachineTypeFromText(`${r.nhom} ${r.ten_day_du}`),
        priceGroup: r.nhom || undefined,
        coreCount: preset?.coreCount,
        listPrice: r.gia_niem_yet > 0 ? r.gia_niem_yet : undefined,
        dealerPrice: r.gia_dai_ly,
        sellingPrice: defaultSell,
        manualSellingPrice: false,
        notes: r.ghi_chu || undefined,
        priceUpdatedDate: quoteDate,
        dealerPriceHistory:
          r.gia_dai_ly > 0 ? [{ date: quoteDate, dealerPrice: r.gia_dai_ly, source: 'csv' }] : [],
        status: 'dang_ban',
        missingDealerPrice: r.gia_dai_ly <= 0,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
      addedCount++;
    } else if (it.existingProduct) {
      const ex = it.existingProduct;
      const nextHistory = [...(ex.dealerPriceHistory ?? [])];
      if (
        r.gia_dai_ly > 0 &&
        (nextHistory.length === 0 || nextHistory[nextHistory.length - 1].dealerPrice !== r.gia_dai_ly)
      ) {
        nextHistory.push({ date: quoteDate, dealerPrice: r.gia_dai_ly, source: 'csv' });
      }
      toPut.push({
        ...ex,
        priceGroup: r.nhom || ex.priceGroup,
        listPrice: r.gia_niem_yet > 0 ? r.gia_niem_yet : ex.listPrice,
        dealerPrice: r.gia_dai_ly > 0 ? r.gia_dai_ly : ex.dealerPrice,
        // Giữ nguyên giá bán & ghi chú đã tự sửa
        sellingPrice: ex.sellingPrice,
        notes: ex.notes || r.ghi_chu || undefined,
        priceUpdatedDate: quoteDate,
        dealerPriceHistory: nextHistory,
        missingDealerPrice: (r.gia_dai_ly > 0 ? r.gia_dai_ly : ex.dealerPrice) <= 0,
        updatedAt: nowISO,
        deviceId,
      });
      updatedCount++;
    }
  }

  return { toPut, addedCount, updatedCount };
}

// =========================================================================
// 3. TÌM KIẾM & LỌC DANH MỤC MÁY BÁN
// =========================================================================

export interface MachineCatalogFilter {
  query?: string;
  brand?: string; // 'all' hoặc tên hãng
  machineType?: 'all' | MachineType;
  priceRange?: 'all' | 'under_5m' | '5m_8m' | '8m_12m' | 'over_12m';
  status?: 'all' | MachineProductStatus;
}

export function filterAndSortMachineProducts(
  products: MachineProduct[],
  filter: MachineCatalogFilter
): MachineProduct[] {
  const q = stripVietnameseAccents((filter.query || '').trim());
  const qCompact = normalizeModelKey(filter.query || '');

  return products
    .filter((p) => {
      if (p.deleted) return false;
      if (filter.status && filter.status !== 'all' && p.status !== filter.status) return false;
      if (filter.brand && filter.brand !== 'all' && p.brand !== filter.brand) return false;
      if (
        filter.machineType &&
        filter.machineType !== 'all' &&
        p.machineType !== filter.machineType
      ) {
        return false;
      }

      const price = p.sellingPrice || p.webPrice || p.dealerPrice || 0;
      if (filter.priceRange && filter.priceRange !== 'all') {
        if (filter.priceRange === 'under_5m' && !(price > 0 && price < 5_000_000)) return false;
        if (filter.priceRange === '5m_8m' && !(price >= 5_000_000 && price <= 8_000_000)) return false;
        if (filter.priceRange === '8m_12m' && !(price > 8_000_000 && price <= 12_000_000)) return false;
        if (filter.priceRange === 'over_12m' && !(price > 12_000_000)) return false;
      }

      if (!q) return true;
      const hay = stripVietnameseAccents(
        `${p.brand} ${p.model} ${p.fullName} ${MACHINE_TYPE_LABEL_MAP[p.machineType] || ''} ${p.specs || ''} ${p.notes || ''}`
      );
      return hay.includes(q) || (qCompact.length >= 2 && normalizeModelKey(p.model).includes(qCompact));
    })
    .sort((a, b) => {
      // Đang bán lên trước Ngừng bán
      if (a.status !== b.status) return a.status === 'dang_ban' ? -1 : 1;
      const pa = a.sellingPrice || a.webPrice || 0;
      const pb = b.sellingPrice || b.webPrice || 0;
      if (pa !== pb) return pa - pb;
      return a.fullName.localeCompare(b.fullName, 'vi');
    });
}

// =========================================================================
// 4. TƯ VẤN BÁN MÁY (GỢI Ý TOP 3 MÁY PHÙ HỢP NHẤT + LÝ DO NGẮN)
// =========================================================================

export type WaterSourceType = 'nuoc_may' | 'nuoc_gieng' | 'nhiem_phen' | 'nuoc_cung' | 'chung_cu';
export type HouseholdSize = '1_2' | '3_5' | '6_plus';
export type PlacementPref = 'de_gam' | 'co_tu' | 'khong_quan_trong';
export type HotColdPref = 'khong' | 'nong_nguoi' | 'nong_lanh';

export interface ConsultationCriteria {
  budgetMax: number; // VNĐ (0 = không giới hạn)
  waterSource: WaterSourceType;
  peopleCount: HouseholdSize;
  placement: PlacementPref;
  needHotCold: HotColdPref;
  preferIonKiem?: boolean;
}

export interface ConsultationRecommendation {
  product: MachineProduct;
  score: number;
  reasons: string[];
}

function parseCapacityLph(capacity?: string): number {
  if (!capacity) return 0;
  const m = capacity.match(/(\d+(?:[.,]\d+)?)/);
  return m ? Number(m[1].replace(',', '.')) : 0;
}

export function recommendMachinesForConsultation(
  products: MachineProduct[],
  criteria: ConsultationCriteria,
  limit = 3
): ConsultationRecommendation[] {
  const active = products.filter((p) => !p.deleted && p.status === 'dang_ban');
  if (active.length === 0) return [];

  const scored: ConsultationRecommendation[] = active.map((p) => {
    let score = 50;
    const reasons: string[] = [];
    const price = p.sellingPrice || p.webPrice || p.dealerPrice || 0;

    // 1. Ngân sách
    if (criteria.budgetMax > 0 && price > 0) {
      if (price <= criteria.budgetMax) {
        score += 35;
        // Ưu tiên sát ngân sách hơn một chút (tối ưu giá trị trong tầm giá)
        const ratio = price / criteria.budgetMax;
        if (ratio >= 0.65) score += 6;
        reasons.push(`Vừa tầm ngân sách (${formatMoney(price)})`);
      } else if (price <= criteria.budgetMax * 1.15) {
        score += 8;
        reasons.push(`Nhỉnh nhẹ ngân sách (${formatMoney(price)})`);
      } else {
        score -= 45;
      }
    }

    // 2. Nguồn nước (rất quan trọng!)
    const isHardOrDirtyWater =
      criteria.waterSource === 'nuoc_gieng' ||
      criteria.waterSource === 'nhiem_phen' ||
      criteria.waterSource === 'nuoc_cung';
    const isROBased =
      p.machineType === 'ro_de_gam' ||
      p.machineType === 'ro_co_tu' ||
      p.machineType === 'nong_nguoi' ||
      p.machineType === 'nong_lanh';

    if (isHardOrDirtyWater) {
      if (p.machineType === 'nano_uf') {
        score -= 60; // Nano UF không phù hợp nước giếng / nhiễm phèn / nước cứng
      } else if (p.machineType === 'loc_tong') {
        score += 28;
        reasons.push('Chuyên xử lý nước giếng / nhiễm phèn đầu nguồn');
      } else if (isROBased) {
        score += 25;
        if ((p.coreCount ?? 0) >= 9) {
          score += 10;
          reasons.push(`Màng RO + ${p.coreCount} lõi lọc sạch nước giếng/phèn`);
        } else {
          reasons.push('Công nghệ RO lọc sạch cặn, phèn & khoáng cứng');
        }
      } else if (p.machineType === 'ion_kiem') {
        score += 5;
      }
    } else {
      // Nước máy / Chung cư
      if (criteria.preferIonKiem && p.machineType === 'ion_kiem') {
        score += 32;
        reasons.push('Tạo nước ION kiềm tốt cho sức khỏe');
      } else if (isROBased || p.machineType === 'nano_uf') {
        score += 15;
        if (criteria.waterSource === 'chung_cu' && p.machineType === 'ro_de_gam') {
          score += 8;
          reasons.push('Gọn nhẹ, rất hợp bếp chung cư');
        }
      }
    }

    // 3. Chỗ đặt (gầm tủ / tủ đứng)
    if (criteria.placement === 'de_gam') {
      if (p.machineType === 'ro_de_gam' || p.machineType === 'nano_uf') {
        score += 28;
        reasons.push('Thiết kế để gầm bếp siêu gọn');
      } else if (p.machineType === 'loc_tong') {
        score -= 40;
      } else {
        score -= 18;
      }
    } else if (criteria.placement === 'co_tu') {
      if (
        p.machineType === 'ro_co_tu' ||
        p.machineType === 'nong_nguoi' ||
        p.machineType === 'nong_lanh' ||
        p.machineType === 'ion_kiem'
      ) {
        score += 20;
        reasons.push('Tủ đứng sang trọng, đặt phòng khách/bếp');
      } else if (p.machineType === 'ro_de_gam') {
        score -= 10;
      }
    }

    // 4. Nhu cầu nóng / lạnh
    if (criteria.needHotCold === 'nong_lanh') {
      if (p.machineType === 'nong_lanh') {
        score += 36;
        reasons.push('Đủ chế độ Nóng – Lạnh – Nguội tiện lợi');
      } else if (p.machineType === 'nong_nguoi') {
        score += 4;
      } else {
        score -= 25;
      }
    } else if (criteria.needHotCold === 'nong_nguoi') {
      if (p.machineType === 'nong_nguoi') {
        score += 32;
        reasons.push('Có nước nóng pha trà/sữa + nước nguội');
      } else if (p.machineType === 'nong_lanh') {
        score += 18;
        reasons.push('Có sẵn Nóng + Lạnh tiện dụng');
      } else {
        score -= 18;
      }
    } else {
      // Không cần nóng lạnh
      if (p.machineType === 'ro_de_gam' || p.machineType === 'ro_co_tu' || p.machineType === 'nano_uf') {
        score += 12;
      }
    }

    // 5. Số người dùng
    const lph = parseCapacityLph(p.capacity);
    if (criteria.peopleCount === '6_plus') {
      if (lph >= 18 || (p.coreCount ?? 0) >= 10) {
        score += 15;
        reasons.push(`Đáp ứng tốt gia đình đông người (${p.capacity || `${p.coreCount} lõi`})`);
      }
    } else if (criteria.peopleCount === '3_5' && (p.coreCount ?? 0) >= 8) {
      score += 6;
    }

    // Ưu tiên nhẹ máy có giá bán rõ ràng
    if (price <= 0) score -= 20;

    if (reasons.length === 0) {
      reasons.push(`${p.brand} ${p.model} (${MACHINE_TYPE_LABEL_MAP[p.machineType]})`);
    }

    return { product: p, score, reasons: reasons.slice(0, 3) };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const pa = a.product.sellingPrice || a.product.webPrice || 999_999_999;
    const pb = b.product.sellingPrice || b.product.webPrice || 999_999_999;
    return pa - pb;
  });

  return scored.slice(0, limit);
}

// =========================================================================
// 5. SOẠN TIN NHẮN BÁO GIÁ MÁY TỪ TIN NHẮN MẪU (bao_gia_may)
// =========================================================================

export function composeMachineQuoteMessage(params: {
  product: MachineProduct;
  customerName?: string;
  templates: MessageTemplate[];
}): string {
  const tpl =
    params.templates.find((t) => !t.deleted && t.key === 'bao_gia_may') ??
    DEFAULT_TEMPLATES.find((t) => t.key === 'bao_gia_may');

  const body =
    tpl?.body ??
    'Chào anh/chị {ten}, em gửi báo giá mẫu máy {ten_may} ({thong_so}), bảo hành {bao_hanh}, giá trọn gói giao lắp {gia_ban}. Xem thêm: {link_web}';

  const price = params.product.sellingPrice || params.product.webPrice || 0;
  const priceText = price > 0 ? formatMoney(price) : 'Liên hệ báo giá tốt nhất';
  const webLink = getProductPhuongAnhUrl(params.product);
  const specs = formatMachineProductSpecs(params.product);
  const warranty = params.product.warranty?.trim() || '24–36 tháng chính hãng';

  const rendered = body
    .replace(/\{ten\}/g, params.customerName?.trim() || 'mình')
    .replace(/\{ten_may\}/g, params.product.fullName || `${params.product.brand} ${params.product.model}`)
    .replace(/\{gia_ban\}/g, priceText)
    .replace(/\{bao_hanh\}/g, warranty)
    .replace(/\{thong_so\}/g, specs)
    .replace(/\{link_web\}/g, webLink);

  return cleanMessageText(rendered);
}

// =========================================================================
// 6. TẠO BẢN GHI MÁY TRONG CĂN HỘ KHI HOÀN THÀNH VIỆC BÁN / LẮP MÁY MỚI
// =========================================================================

export function buildInstalledMachineFromSale(params: {
  product: MachineProduct;
  apartmentId: string;
  installDate: string; // ISO YYYY-MM-DD
  deviceId: string;
  nowISO: string;
  existingMachineId?: string;
}): Machine {
  const preset = findMachineModelPreset(params.product.model);
  const id = params.existingMachineId || newUUID();
  const coreMonths: Partial<Record<CoreGroup, number>> | undefined =
    params.product.defaultCoreMonths &&
    Object.values(params.product.defaultCoreMonths).some((v) => typeof v === 'number' && v > 0)
      ? params.product.defaultCoreMonths
      : undefined;

  return {
    id,
    apartmentId: params.apartmentId,
    brand: params.product.brand || preset?.brand || 'Khác',
    machineType: params.product.machineType || preset?.machineType,
    model: params.product.model,
    coreCount: params.product.coreCount ?? preset?.coreCount,
    purchaseDate: {
      isoDate: params.installDate,
      precision: 'exact',
      label: `Lắp máy mới (${params.installDate})`,
    },
    purchaseNote: `Bán & lắp đặt: ${params.product.fullName}`,
    warrantyStatus: params.product.warranty || '36 tháng chính hãng',
    coreMonths,
    machineProductId: params.product.id,
    notes: params.product.specs ? `Thông số: ${params.product.specs}` : undefined,
    createdAt: params.nowISO,
    updatedAt: params.nowISO,
    deviceId: params.deviceId,
    deleted: false,
  };
}
