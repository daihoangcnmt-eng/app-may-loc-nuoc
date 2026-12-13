import type {
  AiPeriodicRun,
  AppSettings,
  Contact,
  Job,
  MachineProduct,
  ServicePackage,
  SocialCardTheme,
  SocialGroup,
  SocialHoliday,
  SocialPlatform,
  SocialPostHistory,
  SocialPostMethod,
  SocialPostProposal,
  SocialPostSettings,
  SocialPromotion,
  SocialProposalGroupItem,
} from '../types/models.ts';
import { shouldRunPeriodicAiTask } from '../ai/aiLogs.ts';
import { DEFAULT_SOCIAL_HOLIDAYS, DEFAULT_SOCIAL_SETTINGS } from '../data/defaultCatalog.ts';
import { getVNDateParts } from './driveBackupLogic.ts';
import { diffDaysISO } from './dueEngine.ts';
import { formatDateVN, formatMoney } from './format.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { normalizePhoneVN } from './zalo.ts';
import { newUUID } from './uuid.ts';

export const SOCIAL_PLATFORM_LABELS: Record<SocialPlatform, string> = {
  zalo: 'Zalo',
  facebook: 'Facebook',
  khac: 'Khác',
};

export const SOCIAL_METHOD_LABELS: Record<SocialPostMethod, string> = {
  share_direct: 'Chia sẻ thẳng',
  open_and_paste: 'Mở nhóm + Dán',
};

export const SOCIAL_THEME_LABELS: Record<SocialCardTheme, string> = {
  sky: 'Xanh nước sạch',
  emerald: 'Xanh ngọc tươi',
  amber: 'Vàng cam ưu đãi',
};

export const SOCIAL_THEMES_CYCLE: SocialCardTheme[] = ['sky', 'emerald', 'amber'];

export function getEffectiveSocialConfig(settings?: AppSettings): SocialPostSettings {
  const cfg = settings?.socialConfig;
  return {
    enabled: cfg?.enabled ?? DEFAULT_SOCIAL_SETTINGS.enabled,
    cycleDays: Math.max(1, Math.min(30, Math.round(cfg?.cycleDays ?? DEFAULT_SOCIAL_SETTINGS.cycleDays))),
    generateHour: Math.max(0, Math.min(23, Math.round(cfg?.generateHour ?? DEFAULT_SOCIAL_SETTINGS.generateHour))),
    groupsPerProposal: Math.max(
      1,
      Math.min(6, Math.round(cfg?.groupsPerProposal ?? DEFAULT_SOCIAL_SETTINGS.groupsPerProposal))
    ),
    tone: cfg?.tone ?? DEFAULT_SOCIAL_SETTINGS.tone,
    defaultCardTheme: cfg?.defaultCardTheme ?? DEFAULT_SOCIAL_SETTINGS.defaultCardTheme,
    defaultMethodByPlatform: {
      zalo: cfg?.defaultMethodByPlatform?.zalo ?? 'share_direct',
      facebook: cfg?.defaultMethodByPlatform?.facebook ?? 'open_and_paste',
      khac: cfg?.defaultMethodByPlatform?.khac ?? 'open_and_paste',
    },
    excludedProductIds: cfg?.excludedProductIds ?? [],
    excludedPackageIds: cfg?.excludedPackageIds ?? [],
    lastProposalDate: cfg?.lastProposalDate,
  };
}

/** Chuẩn hóa link nhóm để so sánh chống trùng 2 máy */
export function normalizeSocialGroupUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  return trimmed
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^(www\.|m\.)/, '')
    .replace(/\?.*$/, '')
    .replace(/\/+$/, '');
}

/** Tự nhận nền tảng và đặt cách đăng mặc định khi người dùng dán link nhóm */
export function detectPlatformFromGroupUrl(
  rawUrl: string,
  defaultMethods?: Partial<Record<SocialPlatform, SocialPostMethod>>
): { platform: SocialPlatform; postMethod: SocialPostMethod } {
  const lower = (rawUrl || '').trim().toLowerCase();
  if (lower.includes('zalo.me/') || lower.includes('chat.zalo.me') || lower.startsWith('zalo://')) {
    return {
      platform: 'zalo',
      postMethod: defaultMethods?.zalo ?? 'share_direct',
    };
  }
  if (lower.includes('facebook.com/') || lower.includes('fb.com/') || lower.includes('fb.me/')) {
    return {
      platform: 'facebook',
      postMethod: defaultMethods?.facebook ?? 'open_and_paste',
    };
  }
  return {
    platform: 'khac',
    postMethod: defaultMethods?.khac ?? 'open_and_paste',
  };
}

/** Kiểm tra xem nhóm có bị trùng URL hoặc trùng tên + nền tảng với nhóm đã có không */
export function findDuplicateSocialGroup(
  candidate: Pick<SocialGroup, 'name' | 'platform' | 'url'>,
  existingGroups: SocialGroup[],
  excludeId?: string
): SocialGroup | undefined {
  const normUrl = normalizeSocialGroupUrl(candidate.url);
  const normName = stripVietnameseAccents(candidate.name.trim());
  return existingGroups.find((g) => {
    if (g.deleted || (excludeId && g.id === excludeId)) return false;
    if (normUrl && normalizeSocialGroupUrl(g.url) === normUrl) return true;
    if (
      normName &&
      g.platform === candidate.platform &&
      stripVietnameseAccents(g.name.trim()) === normName
    ) {
      return true;
    }
    return false;
  });
}

/** Suy luận luật nhóm từ cả trường cấu trúc lẫn rulesText tự do */
export function parseGroupEffectiveRules(group: SocialGroup): {
  allowedDaysOfWeek: number[];
  noLinks: boolean;
  requirePrice: boolean;
} {
  const textNorm = stripVietnameseAccents(group.rulesText || '');
  const noLinks =
    Boolean(group.noLinks) ||
    textNorm.includes('khong link') ||
    textNorm.includes('cam link') ||
    textNorm.includes('khong kem link') ||
    textNorm.includes('khong dan link');
  const requirePrice =
    Boolean(group.requirePrice) ||
    textNorm.includes('phai co gia') ||
    textNorm.includes('ghi gia') ||
    textNorm.includes('cong khai gia') ||
    textNorm.includes('co gia');

  let allowedDaysOfWeek = Array.isArray(group.allowedDaysOfWeek)
    ? group.allowedDaysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [];

  if (allowedDaysOfWeek.length === 0 && textNorm.includes('chi dang')) {
    const parsed: number[] = [];
    if (textNorm.includes('thu 2') || textNorm.includes('t2')) parsed.push(1);
    if (textNorm.includes('thu 3') || textNorm.includes('t3')) parsed.push(2);
    if (textNorm.includes('thu 4') || textNorm.includes('t4')) parsed.push(3);
    if (textNorm.includes('thu 5') || textNorm.includes('t5')) parsed.push(4);
    if (textNorm.includes('thu 6') || textNorm.includes('t6')) parsed.push(5);
    if (textNorm.includes('thu 7') || textNorm.includes('t7')) parsed.push(6);
    if (textNorm.includes('chu nhat') || textNorm.includes('cn')) parsed.push(0);
    if (textNorm.includes('cuoi tuan')) {
      if (!parsed.includes(6)) parsed.push(6);
      if (!parsed.includes(0)) parsed.push(0);
    }
    allowedDaysOfWeek = parsed;
  }

  return { allowedDaysOfWeek, noLinks, requirePrice };
}

/** Kiểm tra 1 nhóm có hợp lệ để đề xuất vào ngày todayISO hay không (tần suất + luật ngày) */
export function isGroupEligibleForDate(
  group: SocialGroup,
  todayISO: string
): { eligible: boolean; reason?: string } {
  if (group.deleted || !group.enabled) {
    return { eligible: false, reason: 'Nhóm đang tắt' };
  }
  const minDays = Math.max(1, Math.round(group.minDaysBetweenPosts || 3));
  if (group.lastPostedAt) {
    const daysAgo = diffDaysISO(group.lastPostedAt.slice(0, 10), todayISO);
    if (daysAgo < minDays) {
      return {
        eligible: false,
        reason: `Mới đăng cách đây ${Math.max(0, daysAgo)} ngày (tối thiểu ${minDays} ngày)`,
      };
    }
  }
  const rules = parseGroupEffectiveRules(group);
  if (rules.allowedDaysOfWeek.length > 0) {
    const dow = new Date(`${todayISO}T00:00:00Z`).getUTCDay();
    if (!rules.allowedDaysOfWeek.includes(dow)) {
      return { eligible: false, reason: 'Hôm nay không đúng ngày luật nhóm cho phép đăng' };
    }
  }
  return { eligible: true };
}

/** Tìm dịp lễ sắp tới hoặc mùa vụ hiện hành từ lịch có sẵn trong app */
export function getActiveHolidayOrSeason(
  holidays: SocialHoliday[],
  todayISO: string
): SocialHoliday | undefined {
  const list = (holidays.length > 0 ? holidays : DEFAULT_SOCIAL_HOLIDAYS).filter(
    (h) => !h.deleted && h.enabled
  );
  const year = Number(todayISO.slice(0, 4)) || 2026;
  const month = Number(todayISO.slice(5, 7)) || 1;

  // 1. Ưu tiên dịp lễ trong cửa sổ [startDate - leadDays .. endDate]
  for (const h of list) {
    if (h.kind !== 'holiday' || !h.startDate) continue;
    const lead = Math.max(0, h.leadDays ?? 7);
    const yearsToCheck = h.startDate.length === 10 ? [Number(h.startDate.slice(0, 4))] : [year, year + 1];
    for (const y of yearsToCheck) {
      const startISO = h.startDate.length === 10 ? h.startDate : `${y}-${h.startDate}`;
      const endRaw = h.endDate || h.startDate;
      const endISO = endRaw.length === 10 ? endRaw : `${y}-${endRaw}`;
      const daysUntilStart = diffDaysISO(todayISO, startISO);
      const daysAfterEnd = diffDaysISO(endISO, todayISO);
      if (daysUntilStart <= lead && daysAfterEnd <= 0) {
        return h;
      }
    }
  }

  // 2. Fallback: mùa vụ hiện tại
  for (const h of list) {
    if (h.kind !== 'season' || !h.startMonth || !h.endMonth) continue;
    if (h.startMonth <= h.endMonth) {
      if (month >= h.startMonth && month <= h.endMonth) return h;
    } else {
      // Vòng qua năm mới (vd tháng 12..4)
      if (month >= h.startMonth || month <= h.endMonth) return h;
    }
  }
  return undefined;
}

/** Lấy khuyến mãi đang có hiệu lực vào ngày todayISO */
export function getActivePromotions(
  promotions: SocialPromotion[],
  todayISO: string
): SocialPromotion[] {
  return promotions.filter(
    (p) =>
      !p.deleted &&
      p.active &&
      (!p.startDate || p.startDate <= todayISO) &&
      (!p.endDate || p.endDate >= todayISO)
  );
}

/**
 * Quét & làm sạch nội dung bài đăng / chữ trên thẻ theo RÀNG BUỘC CỨNG:
 * - Gỡ SĐT KHÔNG phải SĐT chủ shop (tránh lộ SĐT khách)
 * - Gỡ mã căn hộ (vd A2.23.08, B1-05.02, S2.10.04)
 * - Gỡ tên khách nếu trùng danh sách cấm
 * - Gỡ cụm từ cam kết sức khỏe sai ("chữa bệnh", "diệt 100% vi khuẩn"...)
 * - Nếu nhóm cấm link -> gỡ mọi URL
 */
const FORBIDDEN_HEALTH_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  { re: /chữa\s*(khỏi\s*)?bệnh/gi, replacement: 'hỗ trợ nước uống sạch' },
  { re: /trị\s*(khỏi\s*)?bệnh/gi, replacement: 'hỗ trợ nước uống sạch' },
  { re: /diệt\s*100%\s*vi\s*khuẩn/gi, replacement: 'lọc sạch vi khuẩn và tạp chất' },
  { re: /loại\s*bỏ\s*100%\s*(vi\s*khuẩn|độc\s*tố)/gi, replacement: 'giảm hiệu quả tạp chất' },
];

export function sanitizePostTextForPrivacyAndRules(params: {
  text: string;
  shopPhones: string[];
  noLinks?: boolean;
  forbiddenCustomerNames?: string[];
}): { cleaned: string; removedPrivacyItems: string[] } {
  let out = (params.text || '').trim();
  const removedPrivacyItems: string[] = [];
  const allowedPhones = new Set(
    params.shopPhones.map((p) => normalizePhoneVN(p)).filter((p) => p.length >= 9)
  );

  // 1. Quét mọi SĐT VN 10-11 số: chỉ giữ lại SĐT của chủ shop
  out = out.replace(/(?:\+84|0)(?:[\s.-]?\d){8,10}/g, (match) => {
    const norm = normalizePhoneVN(match);
    if (norm.length >= 9 && norm.length <= 11 && !allowedPhones.has(norm)) {
      removedPrivacyItems.push(`phone:${norm}`);
      return '';
    }
    return match;
  });

  // 2. Quét mã căn hộ kiểu A2.23.08, B1-05.02, S1.02.15, T3.12A.05
  out = out.replace(/\b[A-Z]{1,3}\d{0,2}[.-]\d{1,2}[A-Z]?[.-]\d{2,3}\b/gi, (match) => {
    removedPrivacyItems.push(`unit:${match}`);
    return 'chung cư';
  });

  // 3. Quét tên khách hàng nếu được truyền để đối chiếu
  for (const rawName of params.forbiddenCustomerNames ?? []) {
    const name = rawName.trim();
    if (name.length < 4) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'gi');
    if (re.test(out)) {
      removedPrivacyItems.push(`customer:${name}`);
      out = out.replace(re, 'khách hàng');
    }
  }

  // 4. Sửa cam kết sức khỏe sai
  for (const rule of FORBIDDEN_HEALTH_PATTERNS) {
    if (rule.re.test(out)) {
      out = out.replace(rule.re, rule.replacement);
    }
  }

  // 5. Nếu luật nhóm cấm link -> gỡ URL
  if (params.noLinks) {
    out = out
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\b(?:zalo\.me|facebook\.com|fb\.com|phuonganhwater\.com)\/\S*/gi, '');
  }

  out = out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { cleaned: out, removedPrivacyItems };
}

/**
 * Kiểm tra & sửa giá sai về ĐÚNG giá app (cả trên chữ thẻ lẫn nội dung bài).
 */
export function enforceExactAppPrice(params: {
  text: string;
  cardTitle: string;
  priceText: string;
  expectedPrice: number;
  requirePrice?: boolean;
}): { text: string; cardTitle: string; priceText: string; priceCorrected: boolean } {
  const expectedPrice = Math.max(0, Math.round(params.expectedPrice || 0));
  if (expectedPrice <= 0) {
    return {
      text: params.text,
      cardTitle: params.cardTitle,
      priceText: params.priceText,
      priceCorrected: false,
    };
  }

  const exactStr = formatMoney(expectedPrice);
  let priceCorrected = false;
  let nextText = params.text;
  let nextCardTitle = params.cardTitle;
  let nextPriceText = params.priceText;

  // Chuẩn hóa giá trên thẻ luôn là giá đúng từ app
  const parseDigits = (s: string) => Number((s || '').replace(/[^\d]/g, '')) || 0;
  if (parseDigits(nextPriceText) !== expectedPrice) {
    nextPriceText = exactStr;
    priceCorrected = true;
  }

  // Tìm các con số dạng tiền (vd 350.000đ, 4.500.000 đ, 450k, 4,5tr) trong text & cardTitle
  const moneyTokenRe = /(\d{1,3}(?:[.,]\d{3})+\s*(?:đ|vnđ|vnd)?|\d+(?:[.,]\d+)?\s*(?:k|nghin|ngàn|tr|triệu))/gi;
  const parseMoneyToken = (tok: string): number => {
    const low = tok.toLowerCase().trim();
    if (/(tr|triệu)/.test(low)) {
      const n = parseFloat(low.replace(/[^\d.,]/g, '').replace(',', '.'));
      return Number.isFinite(n) ? Math.round(n * 1_000_000) : 0;
    }
    if (/(k|nghin|ngàn)/.test(low)) {
      const n = parseFloat(low.replace(/[^\d.,]/g, '').replace(',', '.'));
      return Number.isFinite(n) ? Math.round(n * 1_000) : 0;
    }
    return Number(low.replace(/[^\d]/g, '')) || 0;
  };

  const replaceWrongPrices = (input: string): string =>
    input.replace(moneyTokenRe, (tok) => {
      const val = parseMoneyToken(tok);
      // Bỏ qua số quá nhỏ không phải giá (vd 100%, 3 lõi) hoặc số đúng rồi
      if (val < 50_000) return tok;
      if (val === expectedPrice) return exactStr;
      priceCorrected = true;
      return exactStr;
    });

  nextText = replaceWrongPrices(nextText);
  nextCardTitle = replaceWrongPrices(nextCardTitle);

  if (params.requirePrice && !nextText.includes(exactStr)) {
    nextText = `${nextText}\n💰 Giá công khai: ${exactStr}`;
  }

  return { text: nextText, cardTitle: nextCardTitle, priceText: nextPriceText, priceCorrected };
}

/** Tính độ tương đồng đơn giản (Jaccard từ) để chống lặp 10 bài gần nhất */
export function computeTextSimilarity(a: string, b: string): number {
  const toSet = (s: string) =>
    new Set(
      stripVietnameseAccents(s)
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    );
  const sa = toSet(a);
  const sb = toSet(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const w of sa) {
    if (sb.has(w)) inter++;
  }
  return inter / (sa.size + sb.size - inter);
}

export function isTooSimilarToRecentPosts(
  content: string,
  recentHistory: SocialPostHistory[],
  threshold = 0.78
): boolean {
  const last10 = [...recentHistory]
    .filter((h) => !h.deleted && !h.undone)
    .sort((a, b) => (b.postedAt || b.postedDate).localeCompare(a.postedAt || a.postedDate))
    .slice(0, 10);
  return last10.some((h) => computeTextSimilarity(content, h.content) >= threshold);
}

// =========================================================================
// 8 MẪU BÀI OFFLINE CÓ SẴN (khi không có mạng / chưa cài khóa / hết lượt AI)
// =========================================================================

export interface OfflinePostTemplate {
  id: string;
  style: 'thay_loi' | 'mua_vu' | 'ban_may' | 'khuyen_mai' | 'dip_le' | 'kiem_tra_tds' | 'chu_nha' | 'day_ton';
  cardTitles: [string, string, string];
  buildBody: (ctx: {
    itemName: string;
    priceText: string;
    promoText?: string;
    holidayName?: string;
    holidayHint?: string;
    shopName: string;
    shopPhone: string;
    shopArea: string;
    variantIndex: number;
  }) => string;
}

export const OFFLINE_POST_TEMPLATES: OfflinePostTemplate[] = [
  {
    id: 'tpl_thay_loi_nhanh',
    style: 'thay_loi',
    cardTitles: [
      'THAY LÕI TẠI NHÀ – GIÁ RÕ RÀNG',
      'ĐẾN HẠN THAY LÕI? GỌI LÀ CÓ MẶT',
      'BẢO DƯỠNG & THAY LÕI CHÍNH HÃNG',
    ],
    buildBody: (c) => {
      const openers = [
        `💧 ${c.itemName} tại nhà cho anh/chị khu vực ${c.shopArea}.`,
        `🔧 Máy lọc nước dùng 6–9 tháng chưa thay lõi thô dễ gây tắc màng và giảm chất lượng nước.`,
        `✨ Dịch vụ ${c.itemName} gọn gàng, sạch sẽ ngay tại căn hộ ${c.shopArea}.`,
      ];
      return [
        openers[c.variantIndex % openers.length],
        `• Giá trọn gói: ${c.priceText} (báo rõ trước khi làm, không phát sinh).`,
        c.promoText ? `🎁 Ưu đãi: ${c.promoText}` : '• Miễn phí kiểm tra chỉ số TDS nước sau khi thay.',
        `📞 Nhắn Zalo / gọi ${c.shopPhone} (${c.shopName}) để đặt lịch tiện giờ nhất ạ!`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_mua_vu',
    style: 'mua_vu',
    cardTitles: [
      'CHĂM SÓC MÁY LỌC NƯỚC THEO MÙA',
      'NƯỚC SẠCH AN TÂM CHO CẢ NHÀ',
      'KIỂM TRA LÕI LỌC ĐỊNH KỲ',
    ],
    buildBody: (c) => {
      const seasonLine = c.holidayHint || 'Thay lõi định kỳ giúp nước uống luôn trong lành, máy chạy êm bền hơn.';
      const intros = [
        `🌿 ${c.holidayName ? `${c.holidayName}: ` : ''}${seasonLine}`,
        `💧 Thời tiết thay đổi khiến nguồn nước dễ có cặn hơn bình thường — anh/chị nhớ kiểm tra lõi nhé!`,
        `🏠 Khu vực ${c.shopArea} cần kiểm tra máy hoặc ${c.itemName} cứ nhắn em ghé hỗ trợ tận nơi.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `• Dịch vụ/Sản phẩm: ${c.itemName} — Giá: ${c.priceText}.`,
        c.promoText ? `🎁 ${c.promoText}` : '• Có đo kiểm tra TDS trực tiếp để anh/chị yên tâm.',
        `📲 Liên hệ ${c.shopName} • Zalo/SĐT: ${c.shopPhone}.`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_ban_may',
    style: 'ban_may',
    cardTitles: [
      'MÁY LỌC NƯỚC CHÍNH HÃNG – LẮP TẬN NƠI',
      'NÂNG CẤP MÁY LỌC NƯỚC GIA ĐÌNH',
      'TƯ VẤN & LẮP ĐẶT TRỌN GÓI',
    ],
    buildBody: (c) => {
      const intros = [
        `🚰 Giới thiệu dòng ${c.itemName} chính hãng, lắp đặt gọn đẹp tận nơi tại ${c.shopArea}.`,
        `🏡 Anh/chị đang tìm máy lọc nước bền, dễ thay lõi? Tham khảo ngay ${c.itemName} nhé!`,
        `✨ Lắp đặt trọn gói ${c.itemName} — bảo hành chính hãng, hỗ trợ bảo dưỡng định kỳ lâu dài.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 Giá bán trọn gói: ${c.priceText}.`,
        c.promoText ? `🎁 Ưu đãi hiện tại: ${c.promoText}` : '• Hỗ trợ khảo sát vị trí lắp đặt và đo nước sau lắp.',
        `📞 Nhắn Zalo ${c.shopPhone} (${c.shopName}) để em gửi thông số chi tiết ạ!`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_khuyen_mai',
    style: 'khuyen_mai',
    cardTitles: [
      'ƯU ĐÃI ĐANG ÁP DỤNG TUẦN NÀY',
      'CHƯƠNG TRÌNH ƯU ĐÃI DỊCH VỤ',
      'GIÁ TỐT CHO CƯ DÂN KHU VỰC',
    ],
    buildBody: (c) => {
      const intros = [
        `🎉 Ưu đãi dành riêng cho cư dân ${c.shopArea}: ${c.promoText || c.itemName}!`,
        `💥 Đang có giá tốt cho ${c.itemName} — anh/chị đặt lịch sớm để giữ suất nhé.`,
        `📣 Chia sẻ nhanh ưu đãi ${c.itemName} tại nhà, giá công khai rõ ràng.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 Mức giá: ${c.priceText}.`,
        '• Làm gọn gàng, kiểm tra rò rỉ và đo TDS trước khi bàn giao.',
        `📞 Zalo / Điện thoại: ${c.shopPhone} (${c.shopName}).`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_dip_le',
    style: 'dip_le',
    cardTitles: [
      'CHUẨN BỊ NƯỚC SẠCH ĐÓN LỄ',
      'THAY LÕI SỚM – KHÔNG LO KÍN LỊCH',
      'ƯU ĐÃI DỊP LỄ CHO GIA ĐÌNH',
    ],
    buildBody: (c) => {
      const dip = c.holidayName || 'dịp lễ sắp tới';
      const intros = [
        `🎊 Sắp tới ${dip}, anh/chị kiểm tra máy lọc nước sớm để cả nhà yên tâm dùng nước sạch nhé!`,
        `✨ Đón ${dip}: em nhận lịch ${c.itemName} tận nhà tại ${c.shopArea}, làm nhanh trong 30–45 phút.`,
        `💐 Trước ${dip} thường kín lịch cuối tuần — anh/chị đặt trước để em sắp xếp giờ đẹp ạ.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 ${c.itemName}: ${c.priceText}.`,
        c.promoText ? `🎁 ${c.promoText}` : '• Kiểm tra toàn bộ đường ống, bơm áp và chỉ số TDS miễn phí.',
        `📲 Nhắn Zalo ${c.shopPhone} (${c.shopName}).`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_kiem_tra_tds',
    style: 'kiem_tra_tds',
    cardTitles: [
      'ĐO TDS KIỂM TRA NƯỚC MIỄN PHÍ',
      'NƯỚC NHÀ BẠN ĐANG BAO NHIÊU PPM?',
      'BẢO DƯỠNG MÁY – ĐO TDS TẠI CHỖ',
    ],
    buildBody: (c) => {
      const intros = [
        `🧪 Anh/chị có biết chỉ số TDS nước lọc nhà mình hiện là bao nhiêu không?`,
        `💧 Khi ${c.itemName}, em luôn đo TDS nước cấp & nước sau màng RO tại chỗ để anh/chị tự kiểm chứng.`,
        `🔎 Máy lọc chảy yếu, nước có mùi lạ hoặc đã lâu chưa thay lõi? Em ghé kiểm tra tận nơi khu vực ${c.shopArea}.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 ${c.itemName}: ${c.priceText}.`,
        '• Minh bạch vật tư chính hãng, chụp ảnh lõi cũ/mới rõ ràng.',
        `📞 Gọi / Zalo ${c.shopPhone} (${c.shopName}).`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_chu_nha',
    style: 'chu_nha',
    cardTitles: [
      'BẢO DƯỠNG MÁY CHO CĂN CHO THUÊ',
      'THAY LÕI TRỌN BỘ – BỀN MÁY LÂU DÀI',
      'DỊCH VỤ MÁY LỌC NƯỚC CĂN HỘ',
    ],
    buildBody: (c) => {
      const intros = [
        `🏢 Dành cho anh/chị chủ nhà và cư dân chung cư ${c.shopArea}: nhận thay lõi, vệ sinh máy lọc nước tận căn hộ.`,
        `🔑 Bàn giao căn hộ cho khách thuê mới hoặc bảo dưỡng định kỳ? Em có đủ gói ${c.itemName}.`,
        `✨ Làm xong có gửi ảnh trước/sau và phiếu theo dõi hạn thay lõi lần tới rõ ràng cho chủ nhà.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 Giá công khai: ${c.priceText}.`,
        `📲 Liên hệ ${c.shopName} • Zalo/SĐT: ${c.shopPhone}.`,
      ].join('\n');
    },
  },
  {
    id: 'tpl_day_ton',
    style: 'day_ton',
    cardTitles: [
      'SẴN HÀNG TẠI KHO – LẮP NGAY TRONG NGÀY',
      'CÓ SẴN LÕI & MÁY – KHÔNG PHẢI CHỜ',
      'LẮP NHANH TRONG NGÀY TẠI KHU VỰC',
    ],
    buildBody: (c) => {
      const intros = [
        `📦 Đang có sẵn ${c.itemName} tại kho khu vực ${c.shopArea}, anh/chị cần là em mang qua làm ngay trong ngày!`,
        `⚡ Không cần chờ đặt hàng lâu: ${c.itemName} sẵn kho, kỹ thuật ghé tận nhà lắp đặt/thay thế.`,
        `💧 Sẵn hàng chính hãng ${c.itemName} — làm nhanh gọn, dọn sạch sau thi công.`,
      ];
      return [
        intros[c.variantIndex % intros.length],
        `💰 Giá niêm yết rõ ràng: ${c.priceText}.`,
        c.promoText ? `🎁 ${c.promoText}` : '• Tư vấn đúng nhu cầu, không vẽ thêm bệnh.',
        `📞 Zalo / SĐT: ${c.shopPhone} (${c.shopName}).`,
      ].join('\n');
    },
  },
];

/**
 * Tạo đề xuất đăng bài OFFLINE (dùng 8 mẫu bài có sẵn, xoay biến thể khác nhau cho từng nhóm,
 * lọc đúng nhóm hợp lệ, không nhắc máy ngừng bán / bị loại, kiểm tra giá đúng app & quét riêng tư).
 */
export function buildOfflineSocialProposal(params: {
  todayISO: string;
  groups: SocialGroup[];
  products: MachineProduct[];
  packages: ServicePackage[];
  promotions: SocialPromotion[];
  holidays: SocialHoliday[];
  recentHistory: SocialPostHistory[];
  settings: AppSettings;
  slowMovingProductIds?: string[];
  forbiddenCustomerNames?: string[];
  preferredTemplateIndex?: number;
  groupPerformance?: SocialGroupPerformanceRow[];
  customFocus?: {
    itemName: string;
    price: number;
    promoText?: string;
    productIds?: string[];
    packageIds?: string[];
  };
}): SocialPostProposal {
  const cfg = getEffectiveSocialConfig(params.settings);
  const bp = params.settings.businessProfile;
  const shopName = bp?.displayName?.trim() || 'Dịch vụ Máy Lọc Nước';
  const shopPhone = bp?.zaloPhone?.trim() || bp?.phone?.trim() || 'Liên hệ Zalo';
  const shopArea = bp?.serviceArea?.trim() || 'khu vực của bạn';
  const shopPhones = [bp?.phone || '', bp?.zaloPhone || ''].filter(Boolean);

  const perfByGroupId = new Map((params.groupPerformance ?? []).map((r) => [r.groupId, r]));

  // 1. Chọn nhóm hợp lệ (đang bật, không vi phạm tần suất 3 ngày, đúng luật ngày)
  // Ưu tiên nhóm hiệu quả (từng ra nhiều khách) kết hợp nhóm lâu chưa đăng
  const eligibleGroups = params.groups
    .filter((g) => isGroupEligibleForDate(g, params.todayISO).eligible)
    .sort((a, b) => {
      const custA = perfByGroupId.get(a.id)?.customerCount ?? 0;
      const custB = perfByGroupId.get(b.id)?.customerCount ?? 0;
      if (custB !== custA) return custB - custA;
      const la = a.lastPostedAt || '0000-00-00';
      const lb = b.lastPostedAt || '0000-00-00';
      if (la !== lb) return la.localeCompare(lb);
      return a.name.localeCompare(b.name, 'vi');
    })
    .slice(0, cfg.groupsPerProposal);

  // 2. Chọn sản phẩm / gói / khuyến mãi hợp lệ (CHỈ đang bán & KHÔNG nằm trong danh sách loại trừ)
  const excludedProds = new Set(cfg.excludedProductIds);
  const excludedPkgs = new Set(cfg.excludedPackageIds);
  const activeProducts = params.products.filter(
    (p) => !p.deleted && p.status === 'dang_ban' && !excludedProds.has(p.id) && p.sellingPrice > 0
  );
  const activePackages = params.packages.filter(
    (p) => !p.deleted && p.active && !excludedPkgs.has(p.id) && p.price > 0
  );
  const activePromos = getActivePromotions(params.promotions, params.todayISO);
  const activeHoliday = getActiveHolidayOrSeason(params.holidays, params.todayISO);

  // Xác định chủ đề chính của đợt này
  let itemName = params.customFocus?.itemName || '';
  let expectedPrice = params.customFocus?.price || 0;
  let promoText = params.customFocus?.promoText;
  let promotionId: string | undefined;
  let productIds: string[] = params.customFocus?.productIds ?? [];
  let packageIds: string[] = params.customFocus?.packageIds ?? [];
  let chosenTplIndex = params.preferredTemplateIndex ?? 0;

  if (!itemName) {
    if (activePromos.length > 0) {
      const pr = activePromos[0];
      promotionId = pr.id;
      promoText = `${pr.title}${pr.endDate ? ` (đến ${formatDateVN(pr.endDate)})` : ''}`;
      const linkedProd = (pr.productIds ?? [])
        .map((id) => activeProducts.find((p) => p.id === id))
        .find(Boolean);
      const linkedPkg = (pr.packageIds ?? [])
        .map((id) => activePackages.find((p) => p.id === id))
        .find(Boolean);
      if (linkedProd) {
        itemName = linkedProd.fullName || `${linkedProd.brand} ${linkedProd.model}`;
        expectedPrice = pr.promoPrice && pr.promoPrice > 0 ? pr.promoPrice : linkedProd.sellingPrice;
        productIds = [linkedProd.id];
      } else if (linkedPkg) {
        itemName = linkedPkg.name;
        expectedPrice = pr.promoPrice && pr.promoPrice > 0 ? pr.promoPrice : linkedPkg.price;
        packageIds = [linkedPkg.id];
      } else {
        itemName = pr.title;
        expectedPrice = pr.promoPrice || activePackages[0]?.price || 350000;
      }
      chosenTplIndex = params.preferredTemplateIndex ?? 3; // tpl_khuyen_mai
    } else if ((params.slowMovingProductIds?.length ?? 0) > 0) {
      const slowProd = activeProducts.find((p) => params.slowMovingProductIds?.includes(p.id));
      if (slowProd) {
        itemName = slowProd.fullName || `${slowProd.brand} ${slowProd.model}`;
        expectedPrice = slowProd.sellingPrice;
        productIds = [slowProd.id];
        chosenTplIndex = params.preferredTemplateIndex ?? 7; // tpl_day_ton
      }
    }
  }

  if (!itemName) {
    // Xoay vòng giữa gói thay lõi và máy bán theo số lượng lịch sử
    const histCount = params.recentHistory.filter((h) => !h.deleted).length;
    const useMachine = activeProducts.length > 0 && histCount % 2 === 1;
    if (useMachine) {
      const prod = activeProducts[histCount % activeProducts.length];
      itemName = prod.fullName || `${prod.brand} ${prod.model}`;
      expectedPrice = prod.sellingPrice;
      productIds = [prod.id];
      chosenTplIndex = params.preferredTemplateIndex ?? 2; // tpl_ban_may
    } else if (activePackages.length > 0) {
      const pkg = activePackages[histCount % activePackages.length];
      itemName = pkg.name;
      expectedPrice = pkg.price;
      packageIds = [pkg.id];
      chosenTplIndex =
        params.preferredTemplateIndex ??
        (activeHoliday?.kind === 'holiday' ? 4 : activeHoliday?.kind === 'season' ? 1 : 0);
    } else {
      itemName = 'Thay bộ 3 lõi thô tại nhà';
      expectedPrice = 350000;
      chosenTplIndex = params.preferredTemplateIndex ?? 0;
    }
  }

  const priceText = expectedPrice > 0 ? formatMoney(expectedPrice) : 'Liên hệ báo giá';
  const startThemeIdx = Math.max(0, SOCIAL_THEMES_CYCLE.indexOf(cfg.defaultCardTheme));
  const nowISO = new Date().toISOString();

  const items: SocialProposalGroupItem[] = eligibleGroups.map((group, idx) => {
    const rules = parseGroupEffectiveRules(group);
    // Chọn mẫu không trùng 10 bài gần nhất
    let tpl = OFFLINE_POST_TEMPLATES[(chosenTplIndex + idx) % OFFLINE_POST_TEMPLATES.length];
    let rawBody = '';
    for (let attempt = 0; attempt < OFFLINE_POST_TEMPLATES.length; attempt++) {
      const candidateTpl =
        OFFLINE_POST_TEMPLATES[(chosenTplIndex + idx + attempt) % OFFLINE_POST_TEMPLATES.length];
      const body = candidateTpl.buildBody({
        itemName,
        priceText,
        promoText,
        holidayName: activeHoliday?.name,
        holidayHint: activeHoliday?.angleHint,
        shopName,
        shopPhone,
        shopArea,
        variantIndex: idx,
      });
      if (!isTooSimilarToRecentPosts(body, params.recentHistory)) {
        tpl = candidateTpl;
        rawBody = body;
        break;
      }
      rawBody = body;
    }

    const rawCardTitle = tpl.cardTitles[idx % tpl.cardTitles.length];
    const sanitized = sanitizePostTextForPrivacyAndRules({
      text: rawBody,
      shopPhones,
      noLinks: rules.noLinks,
      forbiddenCustomerNames: params.forbiddenCustomerNames,
    });
    const sanitizedTitle = sanitizePostTextForPrivacyAndRules({
      text: rawCardTitle,
      shopPhones,
      noLinks: true,
      forbiddenCustomerNames: params.forbiddenCustomerNames,
    });
    const priced = enforceExactAppPrice({
      text: sanitized.cleaned,
      cardTitle: sanitizedTitle.cleaned,
      priceText,
      expectedPrice,
      requirePrice: rules.requirePrice,
    });

    const theme = SOCIAL_THEMES_CYCLE[(startThemeIdx + idx) % SOCIAL_THEMES_CYCLE.length];
    const reason = group.lastPostedAt
      ? `Chưa đăng từ ${formatDateVN(group.lastPostedAt)}${group.topic ? ` • ${group.topic}` : ''}`
      : `Nhóm mới chưa đăng lần nào${group.topic ? ` • ${group.topic}` : ''}`;

    return {
      groupId: group.id,
      groupName: group.name,
      platform: group.platform,
      groupUrl: group.url,
      postMethod: group.postMethod,
      reason,
      cardTitle: priced.cardTitle,
      cardSubtitle: itemName,
      priceText: priced.priceText,
      promoText,
      theme,
      content: priced.text,
      status: 'pending',
    };
  });

  return {
    id: newUUID(),
    periodKey: params.todayISO,
    source: 'offline_template',
    status: 'pending',
    holidayName: activeHoliday?.name,
    promotionId,
    productIds,
    packageIds,
    contentStyle: OFFLINE_POST_TEMPLATES[chosenTplIndex % OFFLINE_POST_TEMPLATES.length].style,
    items,
    createdAt: nowISO,
    updatedAt: nowISO,
  };
}

// =========================================================================
// THỰC THI ĐĂNG 1 CHẠM — TUÂN THỦ NGHIÊM NGẶT 6 SỰ THẬT KỸ THUẬT (a–f)
// =========================================================================

export interface OneTapPostDeps {
  copyText: (text: string) => Promise<boolean> | boolean;
  canShareFiles: (files: File[]) => boolean;
  shareFiles: (data: { files: File[]; text: string; title?: string }) => Promise<void>;
  downloadFiles: (files: File[]) => void;
  openGroupUrl: (url: string, platform: SocialPlatform) => void;
}

export interface OneTapPostResult {
  outcome: 'posted_direct' | 'aborted' | 'opened_group_awaiting_return' | 'error';
  effectiveMethod: SocialPostMethod;
  fallbackFromShareDirect?: boolean;
  toastMessage: string;
}

/**
 * Thực thi 1 chạm cho nút [Đăng] của 1 nhóm:
 * - Mọi File ảnh (`preparedFiles`) PHẢI đã dựng SẴN trước khi gọi hàm này (KHÔNG await vẽ ảnh / đọc DB!).
 * - Với 'share_direct': kiểm tra `canShareFiles(files)` trước; nếu false -> tự fallback sang 'open_and_paste'.
 *   Nếu hỗ trợ: gọi `copyText` TRƯỚC, rồi gọi `shareFiles` SAU.
 *   Resolve -> `posted_direct`; reject AbortError -> `aborted` (im lặng, không đánh dấu đã đăng!).
 * - Với 'open_and_paste': chép chữ -> tải thẻ + ảnh -> mở link nhóm -> trả `opened_group_awaiting_return`
 *   để UI tự đánh dấu khi người dùng quay lại app (`visibilitychange`) kèm nút Hoàn tác 10 giây.
 */
export async function executeOneTapGroupPost(params: {
  item: Pick<SocialProposalGroupItem, 'postMethod' | 'content' | 'cardTitle' | 'groupUrl' | 'platform'>;
  preparedFiles: File[];
  deps: OneTapPostDeps;
}): Promise<OneTapPostResult> {
  const { item, preparedFiles, deps } = params;
  const wantDirect = item.postMethod === 'share_direct';
  const canDirect =
    wantDirect && preparedFiles.length > 0 && deps.canShareFiles(preparedFiles);

  if (canDirect) {
    // (b) Chép chữ TRƯỚC, gọi share SAU (không await việc nặng ở giữa!)
    try {
      await deps.copyText(item.content);
    } catch {
      // Không chặn share nếu clipboard bị hạn chế
    }
    try {
      await deps.shareFiles({
        files: preparedFiles,
        text: item.content,
        title: item.cardTitle,
      });
      return {
        outcome: 'posted_direct',
        effectiveMethod: 'share_direct',
        toastMessage: 'Đã chép chữ — nếu chữ không hiện, giữ ô nhập → Dán',
      };
    } catch (err) {
      const errName = (err as { name?: string })?.name;
      if (errName === 'AbortError') {
        // (e) Hủy giữa chừng -> im lặng, không báo lỗi, không đánh dấu đã đăng
        return {
          outcome: 'aborted',
          effectiveMethod: 'share_direct',
          toastMessage: '',
        };
      }
      // Nếu lỗi khác (vd thiết bị không nhận share files) -> fallback sang Mở nhóm + Dán
    }
  }

  // Cách "Mở nhóm + Dán" (mặc định cho Facebook hoặc fallback khi canShare = false)
  try {
    await deps.copyText(item.content);
  } catch {
    // ignore
  }
  if (preparedFiles.length > 0) {
    deps.downloadFiles(preparedFiles);
  }
  deps.openGroupUrl(item.groupUrl, item.platform);

  return {
    outcome: 'opened_group_awaiting_return',
    effectiveMethod: 'open_and_paste',
    fallbackFromShareDirect: wantDirect && !canDirect,
    toastMessage: 'Viết bài → Dán → Ảnh (ảnh mới nhất ở đầu)',
  };
}

// =========================================================================
// CHẶNG 6D-2: LỊCH TỰ TẠO ĐỀ XUẤT & HỌC DẦN (HIỆU QUẢ THEO NHÓM)
// =========================================================================

export const SOCIAL_PROPOSAL_PERIODIC_FEATURE = 'social_post_proposal';

export interface AutoProposalScheduleCheck {
  shouldGenerate: boolean;
  periodKey: string;
  todayVN: string;
  hourVN: number;
  reason: string;
}

/**
 * Kiểm tra đã đến lúc tự tạo đề xuất đăng bài nhóm chưa (Mục 4):
 * - Chỉ chạy khi bật tính năng + có ít nhất 1 nhóm hợp lệ hôm nay
 * - Đủ chu kỳ (`diffDaysISO(lastProposalDate, todayVN) >= cycleDays`)
 * - Đã qua giờ cài đặt theo múi giờ Asia/Ho_Chi_Minh (mặc định 8:00)
 * - Chưa có đề xuất pending trong ngày hôm nay
 * - Sau khi đồng bộ xong & máy kia chưa tạo kỳ này (`aiPeriodicRuns`)
 */
export function evaluateAutoProposalSchedule(params: {
  nowDate?: Date;
  settings?: AppSettings;
  groups: SocialGroup[];
  existingPeriodicRuns: AiPeriodicRun[];
  hasPendingProposalToday: boolean;
  syncEnabled: boolean;
  syncCompletedAfterOpen: boolean;
}): AutoProposalScheduleCheck {
  const vn = getVNDateParts(params.nowDate ?? new Date());
  const todayVN = `${vn.year}-${vn.month}-${vn.day}`;
  const hourVN = Number(vn.hour) || 0;
  const cfg = getEffectiveSocialConfig(params.settings);

  if (!cfg.enabled) {
    return { shouldGenerate: false, periodKey: todayVN, todayVN, hourVN, reason: 'Đang tắt tự tạo đề xuất' };
  }
  if (params.hasPendingProposalToday) {
    return { shouldGenerate: false, periodKey: todayVN, todayVN, hourVN, reason: 'Đã có đề xuất chờ duyệt hôm nay' };
  }
  if (hourVN < cfg.generateHour) {
    return {
      shouldGenerate: false,
      periodKey: todayVN,
      todayVN,
      hourVN,
      reason: `Chưa đến giờ tạo đề xuất (${cfg.generateHour}:00 giờ VN)`,
    };
  }
  if (cfg.lastProposalDate) {
    const daysSince = diffDaysISO(cfg.lastProposalDate.slice(0, 10), todayVN);
    if (daysSince < cfg.cycleDays) {
      return {
        shouldGenerate: false,
        periodKey: todayVN,
        todayVN,
        hourVN,
        reason: `Chưa đủ chu kỳ ${cfg.cycleDays} ngày (mới tạo cách đây ${Math.max(0, daysSince)} ngày)`,
      };
    }
  }
  const hasEligibleGroup = params.groups.some((g) => isGroupEligibleForDate(g, todayVN).eligible);
  if (!hasEligibleGroup) {
    return {
      shouldGenerate: false,
      periodKey: todayVN,
      todayVN,
      hourVN,
      reason: 'Không có nhóm nào đủ điều kiện đăng hôm nay',
    };
  }

  const periodic = shouldRunPeriodicAiTask({
    feature: SOCIAL_PROPOSAL_PERIODIC_FEATURE,
    periodKey: todayVN,
    syncEnabled: params.syncEnabled,
    syncCompletedAfterOpen: params.syncCompletedAfterOpen,
    existingRuns: params.existingPeriodicRuns,
  });
  if (!periodic.allowed) {
    return {
      shouldGenerate: false,
      periodKey: todayVN,
      todayVN,
      hourVN,
      reason: periodic.reason,
    };
  }

  return {
    shouldGenerate: true,
    periodKey: todayVN,
    todayVN,
    hourVN,
    reason: 'Đủ chu kỳ và đúng giờ',
  };
}

/** Lấy danh sách nhóm vừa đăng trong `withinDays` ngày (mặc định 14 ngày) để hiện chip "Khách từ đâu?" */
export function getRecentlyPostedGroups(params: {
  history: SocialPostHistory[];
  groups: SocialGroup[];
  todayISO: string;
  withinDays?: number;
}): Array<{ groupId: string; groupName: string; platform: SocialPlatform; lastPostedDate: string }> {
  const within = params.withinDays ?? 14;
  const groupById = new Map(params.groups.filter((g) => !g.deleted).map((g) => [g.id, g]));
  const latestByGroup = new Map<
    string,
    { groupId: string; groupName: string; platform: SocialPlatform; lastPostedDate: string }
  >();

  for (const h of params.history) {
    if (h.deleted || h.undone || !h.groupId || !h.postedDate) continue;
    const days = diffDaysISO(h.postedDate.slice(0, 10), params.todayISO);
    if (days < 0 || days > within) continue;
    const prev = latestByGroup.get(h.groupId);
    if (!prev || h.postedDate > prev.lastPostedDate) {
      const grp = groupById.get(h.groupId);
      latestByGroup.set(h.groupId, {
        groupId: h.groupId,
        groupName: grp?.name || h.groupName,
        platform: grp?.platform || h.platform,
        lastPostedDate: h.postedDate.slice(0, 10),
      });
    }
  }

  return Array.from(latestByGroup.values()).sort((a, b) =>
    b.lastPostedDate.localeCompare(a.lastPostedDate)
  );
}

export interface SocialGroupPerformanceRow {
  groupId: string;
  groupName: string;
  platform: SocialPlatform;
  postCount: number;
  customerCount: number;
  doneJobCount: number;
  revenue: number;
  topStyle?: string;
}

/**
 * Thống kê hiệu quả từng nhóm đăng bài (Mục 6 — Học dần):
 * - Số bài đã đăng, số khách mang về (contact / job gắn sourceGroupId), doanh thu (việc Đã xong)
 * - Dùng trong Thống kê, Hỏi số liệu bằng lời ("nhóm nào ra khách nhiều nhất"), và ưu tiên đề xuất sau!
 */
export function computeSocialGroupPerformance(params: {
  groups: SocialGroup[];
  contacts: Contact[];
  jobs: Job[];
  history: SocialPostHistory[];
}): SocialGroupPerformanceRow[] {
  const map = new Map<
    string,
    {
      groupId: string;
      groupName: string;
      platform: SocialPlatform;
      postCount: number;
      customerIds: Set<string>;
      doneJobCount: number;
      revenue: number;
      styleCounts: Map<string, number>;
    }
  >();

  const ensure = (groupId: string, groupName: string, platform: SocialPlatform) => {
    let row = map.get(groupId);
    if (!row) {
      row = {
        groupId,
        groupName,
        platform,
        postCount: 0,
        customerIds: new Set(),
        doneJobCount: 0,
        revenue: 0,
        styleCounts: new Map(),
      };
      map.set(groupId, row);
    }
    return row;
  };

  for (const g of params.groups) {
    if (g.deleted) continue;
    ensure(g.id, g.name, g.platform);
  }

  for (const h of params.history) {
    if (h.deleted || h.undone || !h.groupId) continue;
    const r = ensure(h.groupId, h.groupName, h.platform);
    r.postCount++;
    if (h.contentStyle) {
      r.styleCounts.set(h.contentStyle, (r.styleCounts.get(h.contentStyle) ?? 0) + 1);
    }
  }

  const contactById = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  for (const c of params.contacts) {
    if (c.deleted || !c.sourceGroupId) continue;
    const r = ensure(
      c.sourceGroupId,
      c.sourceGroupName || map.get(c.sourceGroupId)?.groupName || 'Nhóm đăng bài',
      map.get(c.sourceGroupId)?.platform || 'zalo'
    );
    r.customerIds.add(c.id);
  }

  for (const j of params.jobs) {
    if (j.deleted || j.status !== 'da_xong') continue;
    const ct = contactById.get(j.contactId);
    const gid = j.sourceGroupId || ct?.sourceGroupId;
    if (!gid) continue;
    const gname = j.sourceGroupName || ct?.sourceGroupName || map.get(gid)?.groupName || 'Nhóm đăng bài';
    const r = ensure(gid, gname, map.get(gid)?.platform || 'zalo');
    r.doneJobCount++;
    r.revenue += Number(j.collectedAmount) || 0;
    if (j.contactId) r.customerIds.add(j.contactId);
  }

  return Array.from(map.values())
    .map((r) => {
      let topStyle: string | undefined;
      let bestCnt = 0;
      for (const [st, cnt] of r.styleCounts.entries()) {
        if (cnt > bestCnt) {
          bestCnt = cnt;
          topStyle = st;
        }
      }
      return {
        groupId: r.groupId,
        groupName: r.groupName,
        platform: r.platform,
        postCount: r.postCount,
        customerCount: r.customerIds.size,
        doneJobCount: r.doneJobCount,
        revenue: r.revenue,
        topStyle,
      };
    })
    .filter((r) => r.postCount > 0 || r.customerCount > 0 || r.doneJobCount > 0)
    .sort((a, b) => {
      if (b.customerCount !== a.customerCount) return b.customerCount - a.customerCount;
      if (b.revenue !== a.revenue) return b.revenue - a.revenue;
      return b.postCount - a.postCount;
    });
}
