import type { MachineType } from '../types/models.ts';
import { findMachineModelPreset } from '../data/machinePresets.ts';

export interface CrawledMachineItem {
  brand: string;
  model: string;
  fullName: string;
  machineType: MachineType;
  coreCount?: number;
  capacity?: string;
  warranty?: string;
  specs?: string;
  webPrice: number;
  webListPrice?: number;
  webUrl: string;
  imageUrl?: string;
  categoryUrl?: string;
}

export interface CrawledCatalogFile {
  source: string;
  crawledAt: string;
  totalItems: number;
  pagesCrawled: number;
  errors?: string[];
  items: CrawledMachineItem[];
}

const KNOWN_BRANDS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\bkarofi\b/i, canonical: 'Karofi' },
  { pattern: /\bkangaroo\b/i, canonical: 'Kangaroo' },
  { pattern: /\bsunhouse\b/i, canonical: 'Sunhouse' },
  { pattern: /\bmutoshi\b/i, canonical: 'Mutosi' },
  { pattern: /\blivotec\b/i, canonical: 'Livotec' },
  { pattern: /\bh[oò]a\s*ph[aá]t\b/i, canonical: 'Hòa Phát' },
  { pattern: /\ba\.?\s*o\.?\s*smith\b/i, canonical: 'AO Smith' },
  { pattern: /\bkorihome\b/i, canonical: 'Korihome' },
  { pattern: /\bpanasonic\b/i, canonical: 'Panasonic' },
  { pattern: /\bkangen\b/i, canonical: 'Kangen' },
  { pattern: /\btrim\s*ion\b/i, canonical: 'Trim Ion' },
  { pattern: /\bcleansui\b/i, canonical: 'Cleansui' },
  { pattern: /\bgeyser\b/i, canonical: 'Geyser' },
  { pattern: /\brobot\b/i, canonical: 'Robot' },
  { pattern: /\bferroli\b/i, canonical: 'Ferroli' },
  { pattern: /\bdaikiosan\b/i, canonical: 'Daikiosan' },
  { pattern: /\bmakano\b/i, canonical: 'Makano' },
  { pattern: /\bhydro[\s-]?ion\b/i, canonical: 'Karofi' },
];

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '));
}

/** Chuyển chuỗi giá tiền Việt Nam (vd "5.490.000₫", "6,250,000 đ") thành số nguyên VNĐ */
export function parsePriceVND(raw?: string | number | null): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (!raw) return 0;
  const str = String(raw).trim();
  if (/liên\s*hệ|lien\s*he/i.test(str)) return 0;
  const digits = str.replace(/[^\d]/g, '');
  if (!digits) return 0;
  const val = Number(digits);
  // Bỏ qua các số bất thường nhỏ hơn 100.000đ khi parse giá máy
  if (!Number.isFinite(val)) return 0;
  return val;
}

export function resolveAbsoluteUrl(href: string | undefined, baseUrl: string): string {
  if (!href) return '';
  const clean = href.trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith('//')) return `https:${clean}`;
  try {
    return new URL(clean, baseUrl).toString();
  } catch {
    return clean;
  }
}

export function detectBrandFromText(text: string): string {
  for (const item of KNOWN_BRANDS) {
    if (item.pattern.test(text)) return item.canonical;
  }
  return 'Khác';
}

export function detectMachineTypeFromText(text: string): MachineType {
  const lower = text.toLowerCase();
  if (/lọc\s*tổng|loc\s*tong|đầu\s*nguồn|dau\s*nguon/.test(lower)) return 'loc_tong';
  if (/ion\s*kiềm|ion\s*kiem|điện\s*giải|dien\s*giai|hydrogen\s*ion\s*kiềm|alkaline/.test(lower)) {
    return 'ion_kiem';
  }
  if (/nano|màng\s*uf|mang\s*uf|\buf\b/.test(lower) && !/\bro\b/.test(lower)) return 'nano_uf';
  if (/nóng\s*[-–]?\s*lạnh|nong\s*[-–]?\s*lanh|3\s*chế\s*độ|nóng\s*lạnh\s*nguội/.test(lower)) {
    return 'nong_lanh';
  }
  if (/nóng\s*[-–]?\s*nguội|nong\s*[-–]?\s*nguoi|2\s*chế\s*độ\s*nóng/.test(lower)) {
    return 'nong_nguoi';
  }
  if (/để\s*gầm|de\s*gam|không\s*tủ|khong\s*tu|gầm\s*tủ|gam\s*tu|âm\s*tủ|under\s*sink/.test(lower)) {
    return 'ro_de_gam';
  }
  if (/tủ\s*đứng|tu\s*dung|có\s*tủ|co\s*tu|\bro\b/.test(lower)) return 'ro_co_tu';
  return 'khac';
}

/** Tách mã model phổ biến từ tên sản phẩm tiếng Việt (vd "Máy lọc nước Karofi KAQ-U95 PRO 10 lõi" -> "KAQ-U95 PRO") */
export function extractModelFromTitle(title: string): string {
  const clean = title.trim();
  if (!clean) return '';

  // 1) Khớp trực tiếp model có chứa dấu gạch ngang hoặc chữ+số (vd KAQ-U95 PRO, MP-S68HC, SHA8878KV, KG116I, LIVOTEC 628S)
  const livoMatch = clean.match(/\b(LIVOTEC\s+\d{3,4}[A-Z0-9-]*)\b/i);
  if (livoMatch) return livoMatch[1].toUpperCase().replace(/\s+/g, ' ').trim();

  const codeMatch = clean.match(
    /\b([A-Z]{2,6}[-][A-Z0-9]{2,10}(?:\s+(?:PRO|MAX|PLUS|LUX|ULTRA|S|V\d))?|[A-Z]{2,5}\d{2,6}[A-Z0-9-]{0,6})\b/
  );
  if (codeMatch) {
    const candidate = codeMatch[1].trim();
    // Tránh nhầm từ thông thường như "RO10" hay "UF5" hoặc "20L"
    if (!/^(RO|UF|UV|TDS|LED|PRO)\d*$/i.test(candidate)) {
      return candidate.toUpperCase();
    }
  }

  // Fallback: bỏ tiền tố chung lấy phần cuối ngắn gọn
  const stripped = clean
    .replace(/^máy\s*lọc\s*nước\s*/i, '')
    .replace(/\b\d+\s*(lõi|cấp\s*lọc)\b/gi, '')
    .trim();
  return stripped.slice(0, 40);
}

export function extractCoreCountFromText(text: string): number | undefined {
  const m = text.match(/(\d{1,2})\s*(?:lõi|cấp\s*lọc|loi\s*loc)/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 1 && n <= 20 ? n : undefined;
}

export function extractCapacityFromText(text: string): string | undefined {
  const m = text.match(/(\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?)\s*(?:lít|l)\s*\/\s*(?:giờ|h)/i);
  if (!m) return undefined;
  return `${m[1].replace(/\s+/g, '')} L/giờ`;
}

export function extractWarrantyFromText(text: string): string | undefined {
  const m = text.match(/bảo\s*hành\s*:?\s*(\d+\s*(?:tháng|năm)[^.;,\n<]{0,25})/i);
  if (!m) return undefined;
  return m[1].trim();
}

/**
 * Tách danh sách sản phẩm từ HTML trang danh mục Sapo (phuonganhwater.com).
 * Hỗ trợ cấu trúc phổ biến của theme Sapo: `.product-thumbnail`, `.product-box`, `.item_product_main`,
 * `.product-name`, `.special-price` / `.price`, `.old-price` / `.compare-price`, `data-src` / `src`.
 */
export function parseSapoCategoryHtml(
  html: string,
  options?: { baseUrl?: string; categoryUrl?: string }
): CrawledMachineItem[] {
  const baseUrl = options?.baseUrl || 'https://phuonganhwater.com';
  const results: CrawledMachineItem[] = [];
  const seenUrls = new Set<string>();

  // 1) Tách theo khối thẻ sản phẩm Sapo (item_product_main / product-box / product-col / product-card)
  const cardStarts: number[] = [];
  const cardMarkerRe =
    /<(?:div|article|li)\b[^>]*class="[^"]*(?:item_product_main|product-box|product-col|product-card|product-item)[^"]*"[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = cardMarkerRe.exec(html)) !== null) {
    cardStarts.push(match.index);
  }

  const chunks: string[] = [];
  for (let i = 0; i < cardStarts.length; i++) {
    const start = cardStarts[i];
    const end = i + 1 < cardStarts.length ? cardStarts[i + 1] : Math.min(html.length, start + 6000);
    chunks.push(html.slice(start, Math.min(end, start + 6000)));
  }

  for (const chunk of chunks) {
    // Link & tên sản phẩm
    const titleLinkMatch =
      chunk.match(
        /<h[234][^>]*class="[^"]*product-name[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
      ) ||
      chunk.match(/<a[^>]*class="[^"]*(?:product-name|image_thumb|thumb)[^"]*"[^>]*href="([^"]+)"[^>]*title="([^"]+)"/i) ||
      chunk.match(/<a[^>]*href="([^"]+)"[^>]*title="([^"]+)"[^>]*class="[^"]*(?:product-name|image_thumb|thumb)[^"]*"/i) ||
      chunk.match(/<a[^>]*href="(\/[^"#?]+)"[^>]*title="([^"]+)"/i);

    if (!titleLinkMatch) continue;
    const rawHref = titleLinkMatch[1];
    const fullName = stripHtmlTags(titleLinkMatch[2]);
    if (!fullName || fullName.length < 4) continue;

    const webUrl = resolveAbsoluteUrl(rawHref, baseUrl);
    if (!webUrl || seenUrls.has(webUrl)) continue;

    // Ảnh (ưu tiên data-src / data-lazyload cho lazy-load Sapo)
    const imgMatch =
      chunk.match(/<img[^>]*data-src="([^"]+)"/i) ||
      chunk.match(/<img[^>]*data-lazyload="([^"]+)"/i) ||
      chunk.match(/<img[^>]*src="([^"]+)"/i);
    const rawImg = imgMatch?.[1];
    const imageUrl =
      rawImg && !rawImg.startsWith('data:image') ? resolveAbsoluteUrl(rawImg, baseUrl) : undefined;

    // Giá bán thực tế & giá niêm yết
    const compareMatch = chunk.match(
      /class="[^"]*(?:compare-price|old-price|price-old|product-price-old)[^"]*"[^>]*>([\s\S]*?)<\/(?:span|del|div|p)>/i
    );
    const webListPrice = compareMatch ? parsePriceVND(stripHtmlTags(compareMatch[1])) : 0;

    // Xóa khối giá cũ trước khi tìm giá bán thực tế để tránh bắt nhầm
    const chunkWithoutOld = compareMatch ? chunk.replace(compareMatch[0], '') : chunk;
    const priceMatch =
      chunkWithoutOld.match(
        /class="[^"]*(?:special-price|product-price|price-new|price)[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|p|strong)>/i
      ) || chunkWithoutOld.match(/(\d{1,2}(?:[.,]\d{3}){2})\s*(?:₫|đ|vnd)/i);
    const webPrice = priceMatch ? parsePriceVND(stripHtmlTags(priceMatch[1])) : 0;

    const model = extractModelFromTitle(fullName);
    const preset = findMachineModelPreset(model);
    const brand =
      preset?.brand || detectBrandFromText(fullName);
    const machineType =
      preset?.machineType || detectMachineTypeFromText(`${fullName} ${options?.categoryUrl || ''}`);
    const coreCount = extractCoreCountFromText(fullName) ?? preset?.coreCount;
    const capacity = extractCapacityFromText(chunk);
    const warranty = extractWarrantyFromText(chunk);

    const specParts = [
      coreCount ? `${coreCount} lõi` : undefined,
      capacity,
      warranty ? `BH ${warranty}` : undefined,
    ].filter(Boolean);

    seenUrls.add(webUrl);
    results.push({
      brand,
      model,
      fullName,
      machineType,
      coreCount,
      capacity,
      warranty,
      specs: specParts.length > 0 ? specParts.join(' • ') : undefined,
      webPrice,
      webListPrice: webListPrice > webPrice ? webListPrice : undefined,
      webUrl,
      imageUrl,
      categoryUrl: options?.categoryUrl,
    });
  }

  // 2) Dự phòng: nếu trang dùng JSON-LD Product / ItemList
  const jsonLdRe = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch: RegExpExecArray | null;
  while ((ldMatch = jsonLdRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1].trim());
      const list = Array.isArray(parsed)
        ? parsed
        : parsed?.['@type'] === 'ItemList' && Array.isArray(parsed.itemListElement)
          ? parsed.itemListElement.map((el: { item?: unknown }) => el.item || el)
          : parsed?.['@type'] === 'Product'
            ? [parsed]
            : [];
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const name = typeof entry.name === 'string' ? decodeHtmlEntities(entry.name) : '';
        const url = resolveAbsoluteUrl(entry.url || entry.offers?.url, baseUrl);
        if (!name || !url || seenUrls.has(url)) continue;
        const offer = Array.isArray(entry.offers) ? entry.offers[0] : entry.offers;
        const webPrice = parsePriceVND(offer?.price);
        const imageRaw = Array.isArray(entry.image) ? entry.image[0] : entry.image;
        const model = extractModelFromTitle(name);
        const preset = findMachineModelPreset(model);

        seenUrls.add(url);
        results.push({
          brand: preset?.brand || detectBrandFromText(name),
          model,
          fullName: name,
          machineType: preset?.machineType || detectMachineTypeFromText(name),
          coreCount: extractCoreCountFromText(name) ?? preset?.coreCount,
          capacity: extractCapacityFromText(String(entry.description || '')),
          warranty: extractWarrantyFromText(String(entry.description || '')),
          webPrice,
          webUrl: url,
          imageUrl: typeof imageRaw === 'string' ? resolveAbsoluteUrl(imageRaw, baseUrl) : undefined,
          categoryUrl: options?.categoryUrl,
        });
      }
    } catch {
      // Bỏ qua JSON-LD lỗi cú pháp
    }
  }

  return results;
}

/** Tìm link trang kế tiếp (pagination) trong HTML danh mục Sapo */
export function extractNextPageUrl(html: string, currentUrl: string): string | null {
  const relNext = html.match(/<a[^>]*rel="next"[^>]*href="([^"]+)"/i);
  if (relNext?.[1]) return resolveAbsoluteUrl(relNext[1], currentUrl);

  const pageNext =
    html.match(/<li[^>]*class="[^"]*page-item[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(?:&raquo;|»|›|Trang\s*sau|Next)/i) ||
    html.match(/<a[^>]*class="[^"]*page-link[^"]*"[^>]*href="([^"]+)"[^>]*>(?:&raquo;|»|›)/i);
  if (pageNext?.[1] && !pageNext[1].startsWith('#') && !pageNext[1].startsWith('javascript')) {
    return resolveAbsoluteUrl(pageNext[1], currentUrl);
  }
  return null;
}

/** Đọc bổ sung thông số chi tiết (số lõi, công suất, bảo hành, thông số chính) từ HTML trang chi tiết sản phẩm */
export function parseSapoProductDetailHtml(html: string): {
  coreCount?: number;
  capacity?: string;
  warranty?: string;
  specs?: string;
  webPrice?: number;
  webListPrice?: number;
} {
  const text = stripHtmlTags(html);
  const coreCount = extractCoreCountFromText(text);
  const capacity = extractCapacityFromText(text);
  const warranty = extractWarrantyFromText(text);

  // Tìm bảng thông số nếu có
  const specRows: string[] = [];
  const trRe = /<tr[^>]*>\s*<t[hd][^>]*>([\s\S]*?)<\/t[hd]>\s*<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi;
  let m: RegExpExecArray | null;
  while ((m = trRe.exec(html)) !== null && specRows.length < 5) {
    const k = stripHtmlTags(m[1]);
    const v = stripHtmlTags(m[2]);
    if (k && v && k.length <= 40 && v.length <= 80) {
      if (/lõi|công\s*suất|màng|bảo\s*hành|chế\s*độ|kích\s*thước|điện\s*áp/i.test(k)) {
        specRows.push(`${k}: ${v}`);
      }
    }
  }

  const fallbackParts = [
    coreCount ? `${coreCount} lõi` : undefined,
    capacity ? `Công suất ${capacity}` : undefined,
    warranty ? `BH ${warranty}` : undefined,
  ].filter(Boolean);

  return {
    coreCount,
    capacity,
    warranty,
    specs: specRows.length > 0 ? specRows.join(' • ') : fallbackParts.join(' • ') || undefined,
  };
}
