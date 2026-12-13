import type {
  AppSettings,
  MachineProduct,
  ServicePackage,
  SocialGroup,
  SocialHoliday,
  SocialPostHistory,
  SocialPostProposal,
  SocialPromotion,
  SocialProposalGroupItem,
} from '../types/models.ts';
import { formatDateVN, formatMoney } from '../utils/format.ts';
import {
  buildOfflineSocialProposal,
  enforceExactAppPrice,
  getActiveHolidayOrSeason,
  getActivePromotions,
  getEffectiveSocialConfig,
  isGroupEligibleForDate,
  isTooSimilarToRecentPosts,
  parseGroupEffectiveRules,
  sanitizePostTextForPrivacyAndRules,
  SOCIAL_THEMES_CYCLE,
  type SocialGroupPerformanceRow,
} from '../utils/socialPostEngine.ts';
import { newUUID } from '../utils/uuid.ts';

export const SOCIAL_PROPOSAL_AI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    tieu_de_the: { type: 'STRING' },
    noi_dung: { type: 'STRING' },
    san_pham_ids: { type: 'ARRAY', items: { type: 'STRING' } },
    goi_ids: { type: 'ARRAY', items: { type: 'STRING' } },
    nhom_de_xuat: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          group_id: { type: 'STRING' },
          ly_do: { type: 'STRING' },
        },
        required: ['group_id', 'ly_do'],
      },
    },
    bien_the: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          group_id: { type: 'STRING' },
          tieu_de_the: { type: 'STRING' },
          noi_dung: { type: 'STRING' },
        },
        required: ['group_id', 'tieu_de_the', 'noi_dung'],
      },
    },
  },
  required: ['tieu_de_the', 'noi_dung', 'nhom_de_xuat', 'bien_the'],
};

export interface SocialProposalPromptInput {
  todayISO: string;
  groups: SocialGroup[];
  products: MachineProduct[];
  packages: ServicePackage[];
  promotions: SocialPromotion[];
  holidays: SocialHoliday[];
  recentHistory: SocialPostHistory[];
  settings: AppSettings;
  inStockMaterialNames?: string[];
  slowMovingNames?: string[];
  groupPerformance?: SocialGroupPerformanceRow[];
  hasPhotoAttached?: boolean;
}

const TONE_DESC: Record<string, string> = {
  than_thien: 'Thân thiện, gần gũi như hàng xóm chung cư',
  chuyen_nghiep: 'Chuyên nghiệp, rõ ràng, đáng tin cậy',
  vui_nhon: 'Vui nhộn, trẻ trung, gần gũi (emoji vừa phải)',
};

/**
 * Xây dựng prompt gọi Gemini 1 lần duy nhất cho cả kỳ (hàm thuần — KHÔNG phụ thuộc Dexie, dễ kiểm thử).
 * RÀNG BUỘC CỨNG:
 * - TUYỆT ĐỐI KHÔNG chứa tên khách, SĐT khách, mã căn, số tiền đã thu, nhãn riêng tư.
 * - TUYỆT ĐỐI KHÔNG gửi giá nhập (importPrice/dealerPrice), lãi (profit), hoa hồng (commissionAmount).
 */
export function buildSocialProposalAiPrompt(input: SocialProposalPromptInput): string {
  const cfg = getEffectiveSocialConfig(input.settings);
  const bp = input.settings.businessProfile;
  const shopName = bp?.displayName?.trim() || 'Dịch vụ Máy Lọc Nước';
  const shopPhone = bp?.zaloPhone?.trim() || bp?.phone?.trim() || '';
  const shopArea = bp?.serviceArea?.trim() || '';

  const excludedProds = new Set(cfg.excludedProductIds);
  const excludedPkgs = new Set(cfg.excludedPackageIds);

  const eligibleGroups = input.groups.filter((g) => isGroupEligibleForDate(g, input.todayISO).eligible);
  const activeProducts = input.products
    .filter((p) => !p.deleted && p.status === 'dang_ban' && !excludedProds.has(p.id) && p.sellingPrice > 0)
    .slice(0, 20);
  const activePackages = input.packages
    .filter((p) => !p.deleted && p.active && !excludedPkgs.has(p.id) && p.price > 0);
  const activePromos = getActivePromotions(input.promotions, input.todayISO);
  const activeHoliday = getActiveHolidayOrSeason(input.holidays, input.todayISO);

  const last10 = [...input.recentHistory]
    .filter((h) => !h.deleted && !h.undone)
    .sort((a, b) => (b.postedAt || b.postedDate).localeCompare(a.postedAt || a.postedDate))
    .slice(0, 10);

  const lines: string[] = [
    'Bạn là trợ lý soạn bài đăng nhóm cư dân (Zalo / Facebook) cho thợ dịch vụ máy lọc nước tại nhà ở Việt Nam.',
    `Hôm nay: ${formatDateVN(input.todayISO)}.`,
    `HỒ SƠ SHOP: Tên="${shopName}", SĐT/Zalo="${shopPhone}", Khu vực="${shopArea}".`,
    `GIỌNG VĂN: ${TONE_DESC[cfg.tone] || TONE_DESC.than_thien}.`,
    '',
    'QUY TẮC BẮT BUỘC:',
    '- CHỈ sử dụng giá bán chính xác có trong danh sách dưới đây, KHÔNG bịa giá.',
    '- KHÔNG cam kết sai về sức khỏe ("chữa bệnh", "diệt 100% vi khuẩn"), KHÔNG chê thương hiệu/thợ khác, KHÔNG bịa đánh giá khách.',
    `- Chọn tối đa ${cfg.groupsPerProposal} nhóm phù hợp nhất từ DANH SÁCH NHÓM HỢP LỆ.`,
    '- Mỗi nhóm trong bien_the PHẢI có tieu_de_the (ngắn <= 45 ký tự in lên ảnh thẻ) và noi_dung KHÁC NHAU để không trùng y hệt giữa các nhóm.',
    '- Tiếng Việt tự nhiên, ngắn gọn (4–6 dòng), emoji vừa phải, có giá rõ ràng, kêu gọi nhắn Zalo/gọi SĐT shop.',
    '- Tôn trọng luật từng nhóm (nhóm cấm link -> không gắn URL; nhóm yêu cầu giá -> ghi rõ giá).',
    ...(input.hasPhotoAttached
      ? ['- Người dùng đính kèm 1 ảnh thực tế (máy mới về hoặc công trình vừa làm): viết bài bám sát ảnh đó nhưng KHÔNG bịa thông tin riêng tư.']
      : []),
    '',
    'DANH SÁCH NHÓM HỢP LỆ:',
    ...eligibleGroups.map(
      (g) =>
        `- id="${g.id}" | tên="${g.name}" | nền tảng=${g.platform} | chủ đề="${g.topic || ''}" | luật="${[
          g.noLinks ? 'KHÔNG link' : '',
          g.requirePrice ? 'PHẢI có giá' : '',
          g.rulesText || '',
        ]
          .filter(Boolean)
          .join('; ')}" | đăng gần nhất=${g.lastPostedAt || 'chưa đăng'}`
    ),
    '',
    'GÓI DỊCH VỤ & GIÁ BÁN:',
    ...activePackages.map((p) => `- id="${p.id}" | tên="${p.name}" | giá bán=${formatMoney(p.price)}`),
    '',
    'MÁY ĐANG BÁN & GIÁ BÁN (CHỈ GIÁ BÁN):',
    ...activeProducts.map(
      (p) => `- id="${p.id}" | tên="${p.fullName || `${p.brand} ${p.model}`}" | giá bán=${formatMoney(p.sellingPrice)}`
    ),
  ];

  if (activePromos.length > 0) {
    lines.push(
      '',
      'KHUYẾN MÃI ĐANG CHẠY:',
      ...activePromos.map(
        (pr) =>
          `- "${pr.title}": ${pr.description}${pr.promoPrice ? ` (giá ưu đãi ${formatMoney(pr.promoPrice)})` : ''} (${formatDateVN(pr.startDate)} - ${formatDateVN(pr.endDate)})`
      )
    );
  }

  if (activeHoliday) {
    lines.push(
      '',
      `DỊP LỄ / MÙA VỤ HIỆN TẠI: ${activeHoliday.name} — ${activeHoliday.angleHint || ''}`
    );
  }

  if ((input.inStockMaterialNames?.length ?? 0) > 0) {
    lines.push('', `VẬT TƯ ĐANG CÒN HÀNG: ${input.inStockMaterialNames!.slice(0, 12).join(', ')}`);
  }
  if ((input.slowMovingNames?.length ?? 0) > 0) {
    lines.push('', `MÁY/VẬT TƯ TỒN LÂU CẦN ĐẨY: ${input.slowMovingNames!.slice(0, 6).join(', ')}`);
  }

  if ((input.groupPerformance?.length ?? 0) > 0) {
    lines.push(
      '',
      'NHÓM & KIỂU NỘI DUNG TỪNG RA KHÁCH HIỆU QUẢ (ưu tiên):',
      ...input.groupPerformance!
        .filter((r) => r.customerCount > 0)
        .slice(0, 5)
        .map(
          (r) =>
            `- nhóm="${r.groupName}" (id="${r.groupId}"): ${r.customerCount} khách${r.topStyle ? `, kiểu hiệu quả: ${r.topStyle}` : ''}`
        )
    );
  }

  if (last10.length > 0) {
    lines.push(
      '',
      '10 BÀI ĐĂNG GẦN NHẤT (KHÔNG lặp lại ý/mở bài y hệt):',
      ...last10.map((h, i) => `${i + 1}. [${h.groupName}] ${h.cardTitle}: ${h.content.slice(0, 120)}`)
    );
  }

  return lines.join('\n');
}

/**
 * Hậu kiểm & dựng SocialPostProposal chuẩn từ JSON Gemini trả về (hàm thuần — dễ test 100%).
 */
export function validateAndBuildProposalFromAiJson(params: {
  rawJson: unknown;
  todayISO: string;
  groups: SocialGroup[];
  products: MachineProduct[];
  packages: ServicePackage[];
  promotions: SocialPromotion[];
  holidays: SocialHoliday[];
  recentHistory: SocialPostHistory[];
  settings: AppSettings;
  forbiddenCustomerNames?: string[];
  source?: SocialPostProposal['source'];
}): SocialPostProposal {
  const cfg = getEffectiveSocialConfig(params.settings);
  const bp = params.settings.businessProfile;
  const shopPhones = [bp?.phone || '', bp?.zaloPhone || ''].filter(Boolean);
  const obj =
    params.rawJson && typeof params.rawJson === 'object'
      ? (params.rawJson as Record<string, unknown>)
      : {};

  const excludedProds = new Set(cfg.excludedProductIds);
  const excludedPkgs = new Set(cfg.excludedPackageIds);
  const validProducts = params.products.filter(
    (p) => !p.deleted && p.status === 'dang_ban' && !excludedProds.has(p.id) && p.sellingPrice > 0
  );
  const validPackages = params.packages.filter(
    (p) => !p.deleted && p.active && !excludedPkgs.has(p.id) && p.price > 0
  );
  const validProdById = new Map(validProducts.map((p) => [p.id, p]));
  const validPkgById = new Map(validPackages.map((p) => [p.id, p]));

  const aiProdIds = Array.isArray(obj.san_pham_ids)
    ? obj.san_pham_ids.filter((id): id is string => typeof id === 'string' && validProdById.has(id))
    : [];
  const aiPkgIds = Array.isArray(obj.goi_ids)
    ? obj.goi_ids.filter((id): id is string => typeof id === 'string' && validPkgById.has(id))
    : [];

  const activePromos = getActivePromotions(params.promotions, params.todayISO);
  const activeHoliday = getActiveHolidayOrSeason(params.holidays, params.todayISO);

  let expectedPrice = 0;
  let cardSubtitle = 'Dịch vụ máy lọc nước tại nhà';
  let promoText: string | undefined;

  if (aiProdIds.length > 0) {
    const p = validProdById.get(aiProdIds[0])!;
    expectedPrice = p.sellingPrice;
    cardSubtitle = p.fullName || `${p.brand} ${p.model}`;
  } else if (aiPkgIds.length > 0) {
    const pkg = validPkgById.get(aiPkgIds[0])!;
    expectedPrice = pkg.price;
    cardSubtitle = pkg.name;
  } else if (validPackages.length > 0) {
    expectedPrice = validPackages[0].price;
    cardSubtitle = validPackages[0].name;
  }

  if (activePromos.length > 0) {
    const pr = activePromos[0];
    promoText = `${pr.title}${pr.endDate ? ` (đến ${formatDateVN(pr.endDate)})` : ''}`;
    if (pr.promoPrice && pr.promoPrice > 0) expectedPrice = pr.promoPrice;
  }

  const priceText = expectedPrice > 0 ? formatMoney(expectedPrice) : 'Liên hệ báo giá';

  const eligibleGroups = params.groups.filter((g) => isGroupEligibleForDate(g, params.todayISO).eligible);
  const eligibleById = new Map(eligibleGroups.map((g) => [g.id, g]));

  const rawSuggested = Array.isArray(obj.nhom_de_xuat) ? obj.nhom_de_xuat : [];
  const rawVariants = Array.isArray(obj.bien_the) ? obj.bien_the : [];

  const chosenGroups: Array<{ group: SocialGroup; reason: string }> = [];
  const usedGroupIds = new Set<string>();

  for (const s of rawSuggested) {
    if (!s || typeof s !== 'object') continue;
    const rec = s as Record<string, unknown>;
    const gid = typeof rec.group_id === 'string' ? rec.group_id : '';
    const grp = eligibleById.get(gid);
    if (grp && !usedGroupIds.has(grp.id)) {
      usedGroupIds.add(grp.id);
      chosenGroups.push({
        group: grp,
        reason: typeof rec.ly_do === 'string' && rec.ly_do.trim() ? rec.ly_do.trim() : 'Nhóm phù hợp',
      });
      if (chosenGroups.length >= cfg.groupsPerProposal) break;
    }
  }

  for (const grp of eligibleGroups) {
    if (chosenGroups.length >= cfg.groupsPerProposal) break;
    if (!usedGroupIds.has(grp.id)) {
      usedGroupIds.add(grp.id);
      chosenGroups.push({ group: grp, reason: grp.topic || 'Nhóm sẵn sàng đăng' });
    }
  }

  const fallbackOffline = buildOfflineSocialProposal({
    todayISO: params.todayISO,
    groups: chosenGroups.map((c) => c.group),
    products: validProducts,
    packages: validPackages,
    promotions: params.promotions,
    holidays: params.holidays,
    recentHistory: params.recentHistory,
    settings: params.settings,
    forbiddenCustomerNames: params.forbiddenCustomerNames,
  });

  const baseTitle = typeof obj.tieu_de_the === 'string' ? obj.tieu_de_the.trim() : '';
  const baseBody = typeof obj.noi_dung === 'string' ? obj.noi_dung.trim() : '';
  const startThemeIdx = Math.max(0, SOCIAL_THEMES_CYCLE.indexOf(cfg.defaultCardTheme));

  const seenBodies = new Set<string>();
  const items: SocialProposalGroupItem[] = chosenGroups.map((entry, idx) => {
    const grp = entry.group;
    const rules = parseGroupEffectiveRules(grp);
    const variantRaw = rawVariants.find(
      (v) => v && typeof v === 'object' && (v as Record<string, unknown>).group_id === grp.id
    ) as Record<string, unknown> | undefined;

    const offlineFallbackItem = fallbackOffline.items.find((i) => i.groupId === grp.id);
    const rawTitle =
      (typeof variantRaw?.tieu_de_the === 'string' && variantRaw.tieu_de_the.trim()) ||
      baseTitle ||
      offlineFallbackItem?.cardTitle ||
      'DỊCH VỤ MÁY LỌC NƯỚC TẠI NHÀ';
    let rawContent =
      (typeof variantRaw?.noi_dung === 'string' && variantRaw.noi_dung.trim()) ||
      baseBody ||
      offlineFallbackItem?.content ||
      '';

    if (
      !rawContent ||
      isTooSimilarToRecentPosts(rawContent, params.recentHistory) ||
      seenBodies.has(rawContent)
    ) {
      rawContent = offlineFallbackItem?.content || rawContent;
      if (seenBodies.has(rawContent)) {
        rawContent = `${rawContent}\n✨ Phục vụ nhanh tại ${grp.topic || bp?.serviceArea || 'khu vực'}.`;
      }
    }

    const cleanBody = sanitizePostTextForPrivacyAndRules({
      text: rawContent,
      shopPhones,
      noLinks: rules.noLinks,
      forbiddenCustomerNames: params.forbiddenCustomerNames,
    });
    const cleanTitle = sanitizePostTextForPrivacyAndRules({
      text: rawTitle,
      shopPhones,
      noLinks: true,
      forbiddenCustomerNames: params.forbiddenCustomerNames,
    });
    const priced = enforceExactAppPrice({
      text: cleanBody.cleaned,
      cardTitle: cleanTitle.cleaned,
      priceText,
      expectedPrice,
      requirePrice: rules.requirePrice,
    });

    seenBodies.add(priced.text);

    return {
      groupId: grp.id,
      groupName: grp.name,
      platform: grp.platform,
      groupUrl: grp.url,
      postMethod: grp.postMethod,
      reason: entry.reason,
      cardTitle: priced.cardTitle,
      cardSubtitle,
      priceText: priced.priceText,
      promoText,
      theme: SOCIAL_THEMES_CYCLE[(startThemeIdx + idx) % SOCIAL_THEMES_CYCLE.length],
      content: priced.text,
      status: 'pending',
    };
  });

  const nowISO = new Date().toISOString();
  return {
    id: newUUID(),
    periodKey: params.todayISO,
    source: params.source ?? 'ai',
    status: 'pending',
    holidayName: activeHoliday?.name,
    promotionId: activePromos[0]?.id,
    productIds: aiProdIds,
    packageIds: aiPkgIds,
    contentStyle: activePromos.length > 0 ? 'khuyen_mai' : aiProdIds.length > 0 ? 'ban_may' : 'thay_loi',
    items,
    createdAt: nowISO,
    updatedAt: nowISO,
  };
}
