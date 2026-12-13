import { db } from '../db/database';
import { DEFAULT_SETTINGS, DEFAULT_SOCIAL_HOLIDAYS } from '../data/defaultCatalog';
import type {
  SocialAsset,
  SocialAssetTargetKind,
  SocialGroup,
  SocialHoliday,
  SocialPlatform,
  SocialPostHistory,
  SocialPostMethod,
  SocialPostProposal,
  SocialPromotion,
  SocialProposalGroupItem,
} from '../types/models';
import { todayISO } from './format';
import { computeInventorySnapshot } from './inventoryEngine';
import type { BlurRectNormalized } from './socialCardRenderer';
import {
  buildOfflineSocialProposal,
  detectPlatformFromGroupUrl,
  findDuplicateSocialGroup,
} from './socialPostEngine';
import { getLocalDeviceId, newUUID } from './uuid';
import { isAndroidDevice } from './zalo';

// =========================================================================
// 1. NHÓM ĐĂNG BÀI
// =========================================================================

export async function saveSocialGroup(
  input: Omit<SocialGroup, 'id' | 'createdAt' | 'updatedAt' | 'deviceId' | 'deleted'> & {
    id?: string;
  }
): Promise<SocialGroup> {
  const existing = await db.socialGroups.filter((g) => !g.deleted).toArray();
  const dup = findDuplicateSocialGroup(input, existing, input.id);
  if (dup) {
    throw new Error(`Nhóm này đã tồn tại ("${dup.name}"). Không tạo trùng!`);
  }
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const prev = input.id ? await db.socialGroups.get(input.id) : undefined;
  const record: SocialGroup = {
    ...(prev ?? {}),
    ...input,
    id: input.id || newUUID(),
    name: input.name.trim(),
    url: input.url.trim(),
    minDaysBetweenPosts: Math.max(1, Math.round(input.minDaysBetweenPosts || 3)),
    createdAt: prev?.createdAt || nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };
  await db.socialGroups.put(record);
  return record;
}

export async function softDeleteSocialGroup(groupId: string): Promise<void> {
  await db.socialGroups.update(groupId, {
    deleted: true,
    updatedAt: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
  });
}

// =========================================================================
// 2. KHUYẾN MÃI & LỊCH DỊP LỄ
// =========================================================================

export async function saveSocialPromotion(
  input: Omit<SocialPromotion, 'id' | 'createdAt' | 'updatedAt' | 'deviceId' | 'deleted'> & {
    id?: string;
  }
): Promise<SocialPromotion> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const prev = input.id ? await db.socialPromotions.get(input.id) : undefined;
  const record: SocialPromotion = {
    ...(prev ?? {}),
    ...input,
    id: input.id || newUUID(),
    title: input.title.trim(),
    description: input.description.trim(),
    createdAt: prev?.createdAt || nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };
  await db.socialPromotions.put(record);
  return record;
}

export async function softDeleteSocialPromotion(promoId: string): Promise<void> {
  await db.socialPromotions.update(promoId, {
    deleted: true,
    updatedAt: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
  });
}

export async function saveSocialHoliday(
  input: Omit<SocialHoliday, 'id' | 'updatedAt' | 'deviceId' | 'deleted'> & { id?: string }
): Promise<SocialHoliday> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const record: SocialHoliday = {
    ...input,
    id: input.id || newUUID(),
    name: input.name.trim(),
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };
  await db.socialHolidays.put(record);
  return record;
}

export async function softDeleteSocialHoliday(holidayId: string): Promise<void> {
  await db.socialHolidays.update(holidayId, {
    deleted: true,
    updatedAt: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
  });
}

// =========================================================================
// 3. KHO ẢNH ĐĂNG BÀI (NÉN ~1080px, XÓA EXIF/GPS, LÀM MỜ ẢNH KHÁCH)
// =========================================================================

export async function saveSocialAssetFromFile(params: {
  file: File | Blob;
  targetKind: SocialAssetTargetKind;
  targetId?: string;
  caption?: string;
  sourceJobPhotoId?: string;
  privacyBlurredConfirmed?: boolean;
  blurRegions?: BlurRectNormalized[];
}): Promise<SocialAsset> {
  if (params.sourceJobPhotoId && !params.privacyBlurredConfirmed) {
    throw new Error('Ảnh lấy từ việc khách bắt buộc phải bấm xác nhận "Đã che thông tin riêng".');
  }
  const { prepareSocialImageStripExifAndBlur } = await import('./socialCardRenderer');
  const processed = await prepareSocialImageStripExifAndBlur({
    fileOrBlob: params.file,
    blurRegions: params.blurRegions,
    maxLongEdge: 1080,
    quality: 0.82,
  });

  const nowISO = new Date().toISOString();
  const asset: SocialAsset = {
    id: newUUID(),
    targetKind: params.targetKind,
    targetId: params.targetId || undefined,
    caption: params.caption?.trim() || undefined,
    sourceJobPhotoId: params.sourceJobPhotoId,
    privacyBlurredConfirmed: params.sourceJobPhotoId ? true : undefined,
    blob: processed.blob,
    driveUploaded: false,
    mimeType: processed.mimeType,
    sizeBytes: processed.sizeBytes,
    width: processed.width,
    height: processed.height,
    createdAt: nowISO,
    updatedAt: nowISO,
    deviceId: getLocalDeviceId(),
    deleted: false,
  };
  await db.socialAssets.put(asset);
  return asset;
}

export async function softDeleteSocialAsset(assetId: string): Promise<void> {
  await db.socialAssets.update(assetId, {
    deleted: true,
    blob: undefined,
    updatedAt: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
  });
}

// =========================================================================
// 4. TẠO ĐỀ XUẤT OFFLINE + VẼ SẴN THẺ QUẢNG CÁO 1080x1350 CHO TỪNG NHÓM
// =========================================================================

function pickAssetsForProposal(params: {
  assets: SocialAsset[];
  productIds?: string[];
  packageIds?: string[];
}): { heroAsset?: SocialAsset; extraAssets: SocialAsset[] } {
  const ready = params.assets.filter((a) => !a.deleted && Boolean(a.blob));
  const matched = ready.filter(
    (a) =>
      (a.targetKind === 'machine' && a.targetId && params.productIds?.includes(a.targetId)) ||
      (a.targetKind === 'package' && a.targetId && params.packageIds?.includes(a.targetId))
  );
  const general = ready.filter((a) => a.targetKind === 'general');
  const pool = [...matched, ...general];
  const heroAsset = pool[0];
  // Kèm tối đa 3 ảnh thật
  const extraAssets = pool.slice(0, 3);
  return { heroAsset, extraAssets };
}

/**
 * Tạo đề xuất offline (dùng 8 mẫu bài có sẵn) và VẼ SẴN toàn bộ `cardBlob` 1080×1350 cho từng nhóm,
 * lưu vào bảng cục bộ `socialProposals` để màn Hôm nay bấm [Đăng] 1 chạm tức thì (không await vẽ ảnh).
 */
export async function generateAndStoreOfflineProposal(options?: {
  preferredTemplateIndex?: number;
  customHeroBlob?: Blob;
  customFocus?: {
    itemName: string;
    price: number;
    promoText?: string;
    productIds?: string[];
    packageIds?: string[];
  };
  source?: SocialPostProposal['source'];
}): Promise<SocialPostProposal> {
  const today = todayISO();
  const [
    groups,
    products,
    packages,
    promotions,
    holidaysRaw,
    recentHistory,
    assets,
    contacts,
    materials,
    stockMovements,
    stockAudits,
    settingsRaw,
  ] = await Promise.all([
    db.socialGroups.filter((g) => !g.deleted).toArray(),
    db.machineProducts.filter((p) => !p.deleted).toArray(),
    db.packages.filter((p) => !p.deleted).toArray(),
    db.socialPromotions.filter((p) => !p.deleted).toArray(),
    db.socialHolidays.filter((h) => !h.deleted).toArray(),
    db.socialPostHistory.filter((h) => !h.deleted && !h.undone).toArray(),
    db.socialAssets.filter((a) => !a.deleted).toArray(),
    db.contacts.filter((c) => !c.deleted).toArray(),
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
    db.stockAudits.filter((a) => !a.deleted).toArray(),
    db.settings.get('main'),
  ]);

  const settings = settingsRaw ?? DEFAULT_SETTINGS;
  const holidays = holidaysRaw.length > 0 ? holidaysRaw : DEFAULT_SOCIAL_HOLIDAYS;

  // Tìm máy tồn lâu (>90 ngày) từ inventoryEngine để ưu tiên đẩy hàng
  const invSnap = computeInventorySnapshot({
    materials,
    stockMovements,
    stockAudits,
    settings,
    todayISO: today,
  });
  const slowMatIds = new Set(invSnap.slowMovingItems.map((i) => i.material.id));
  const slowMovingProductIds = products
    .filter((p) => p.linkedMaterialId && slowMatIds.has(p.linkedMaterialId))
    .map((p) => p.id);

  const forbiddenCustomerNames = contacts.map((c) => c.name).filter((n) => n && n.length >= 4);

  const proposal = buildOfflineSocialProposal({
    todayISO: today,
    groups,
    products,
    packages,
    promotions,
    holidays,
    recentHistory,
    settings,
    slowMovingProductIds,
    forbiddenCustomerNames,
    preferredTemplateIndex: options?.preferredTemplateIndex,
    customFocus: options?.customFocus,
  });

  if (options?.source) {
    proposal.source = options.source;
  }

  const { heroAsset, extraAssets } = pickAssetsForProposal({
    assets,
    productIds: proposal.productIds,
    packageIds: proposal.packageIds,
  });
  const heroBlob = options?.customHeroBlob ?? heroAsset?.blob;

  // Vẽ SẴN thẻ quảng cáo 1080x1350 cho từng nhóm (chạy ngay khi tạo đề xuất, KHÔNG đợi lúc bấm Đăng!)
  const renderedItems: SocialProposalGroupItem[] = [];
  for (const item of proposal.items) {
    let cardBlob: Blob | undefined;
    try {
      const { renderSocialAdCardBlob } = await import('./socialCardRenderer');
      cardBlob = await renderSocialAdCardBlob({
        theme: item.theme,
        cardTitle: item.cardTitle,
        productOrPackageName: item.cardSubtitle || 'Dịch vụ máy lọc nước tại nhà',
        priceText: item.priceText,
        promoText: item.promoText,
        businessProfile: settings.businessProfile,
        heroPhotoBlob: heroBlob,
      });
    } catch {
      cardBlob = undefined;
    }
    renderedItems.push({
      ...item,
      cardBlob,
      extraAssetIds: extraAssets.map((a) => a.id),
    });
  }

  const finalProposal: SocialPostProposal = {
    ...proposal,
    items: renderedItems,
    updatedAt: new Date().toISOString(),
  };

  // Đóng các đề xuất pending cũ trước khi lưu đề xuất mới
  const oldPending = await db.socialProposals.where('status').equals('pending').toArray();
  await db.transaction('rw', [db.socialProposals], async () => {
    for (const old of oldPending) {
      await db.socialProposals.update(old.id, {
        status: 'dismissed',
        updatedAt: finalProposal.updatedAt,
      });
    }
    await db.socialProposals.put(finalProposal);
  });

  return finalProposal;
}

/** Sửa nhanh 1 biến thể nhóm trong đề xuất & vẽ lại thẻ quảng cáo 1080×1350 ngay */
export async function updateProposalItemAndRerenderCard(params: {
  proposalId: string;
  groupId: string;
  patch: Partial<
    Pick<
      SocialProposalGroupItem,
      'cardTitle' | 'cardSubtitle' | 'priceText' | 'promoText' | 'content' | 'theme' | 'postMethod'
    >
  >;
}): Promise<SocialPostProposal | undefined> {
  const proposal = await db.socialProposals.get(params.proposalId);
  if (!proposal) return undefined;
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const assets = await db.socialAssets.filter((a) => !a.deleted).toArray();
  const assetMap = new Map(assets.map((a) => [a.id, a]));

  const nextItems: SocialProposalGroupItem[] = [];
  for (const item of proposal.items) {
    if (item.groupId !== params.groupId) {
      nextItems.push(item);
      continue;
    }
    const merged: SocialProposalGroupItem = { ...item, ...params.patch };
    const needRerender =
      params.patch.cardTitle !== undefined ||
      params.patch.cardSubtitle !== undefined ||
      params.patch.priceText !== undefined ||
      params.patch.promoText !== undefined ||
      params.patch.theme !== undefined;

    if (needRerender) {
      const firstAsset = (merged.extraAssetIds ?? []).map((id) => assetMap.get(id)).find((a) => a?.blob);
      try {
        const { renderSocialAdCardBlob } = await import('./socialCardRenderer');
        merged.cardBlob = await renderSocialAdCardBlob({
          theme: merged.theme,
          cardTitle: merged.cardTitle,
          productOrPackageName: merged.cardSubtitle || 'Dịch vụ máy lọc nước tại nhà',
          priceText: merged.priceText,
          promoText: merged.promoText,
          businessProfile: settings.businessProfile,
          heroPhotoBlob: firstAsset?.blob,
        });
      } catch {
        // giữ nguyên cardBlob cũ nếu lỗi
      }
    }
    nextItems.push(merged);
  }

  const updated: SocialPostProposal = {
    ...proposal,
    items: nextItems,
    updatedAt: new Date().toISOString(),
  };
  await db.socialProposals.put(updated);
  return updated;
}

// =========================================================================
// 5. ĐÁNH DẤU ĐÃ ĐĂNG, HOÀN TÁC 10 GIÂY & MỞ LINK NHÓM
// =========================================================================

export async function markProposalGroupPosted(params: {
  proposalId: string;
  groupId: string;
  methodUsed: SocialPostMethod;
}): Promise<{ historyId: string; prevLastPostedAt?: string }> {
  const proposal = await db.socialProposals.get(params.proposalId);
  if (!proposal) throw new Error('Không tìm thấy đề xuất.');
  const item = proposal.items.find((i) => i.groupId === params.groupId);
  if (!item) throw new Error('Không tìm thấy nhóm trong đề xuất.');

  const nowISO = new Date().toISOString();
  const today = todayISO();
  const deviceId = getLocalDeviceId();
  const group = await db.socialGroups.get(params.groupId);
  const prevLastPostedAt = group?.lastPostedAt;

  // Chống trùng 2 máy: nếu đã ghi lịch sử cho cặp (proposalId, groupId) thì dùng lại ID đó
  const existingHist = await db.socialPostHistory
    .where('proposalId')
    .equals(params.proposalId)
    .filter((h) => !h.deleted && h.groupId === params.groupId)
    .first();

  const historyId = existingHist?.id || newUUID();
  const historyRecord: SocialPostHistory = {
    id: historyId,
    proposalId: params.proposalId,
    groupId: item.groupId,
    groupName: item.groupName,
    platform: item.platform,
    postedDate: today,
    postedAt: nowISO,
    cardTitle: item.cardTitle,
    content: item.content,
    theme: item.theme,
    methodUsed: params.methodUsed,
    productIds: proposal.productIds,
    packageIds: proposal.packageIds,
    contentStyle: proposal.contentStyle,
    undone: false,
    createdAt: existingHist?.createdAt || nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };

  const nextItems: SocialProposalGroupItem[] = proposal.items.map((it) =>
    it.groupId === params.groupId
      ? {
          ...it,
          postMethod: params.methodUsed,
          status: 'posted',
          postedHistoryId: historyId,
          postedAt: nowISO,
        }
      : it
  );
  const allDone = nextItems.every((it) => it.status !== 'pending');

  await db.transaction('rw', [db.socialPostHistory, db.socialGroups, db.socialProposals], async () => {
    await db.socialPostHistory.put(historyRecord);
    if (group && !group.deleted) {
      // Nhớ cách đăng thành công gần nhất cho từng nhóm + cập nhật ngày đăng gần nhất
      await db.socialGroups.update(group.id, {
        lastPostedAt: today,
        postMethod: params.methodUsed,
        updatedAt: nowISO,
        deviceId,
      });
    }
    await db.socialProposals.update(proposal.id, {
      items: nextItems,
      status: allDone ? 'completed' : 'pending',
      updatedAt: nowISO,
    });
  });

  return { historyId, prevLastPostedAt };
}

export async function undoProposalGroupPosted(params: {
  proposalId: string;
  groupId: string;
  historyId: string;
  prevLastPostedAt?: string;
}): Promise<void> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const proposal = await db.socialProposals.get(params.proposalId);

  await db.transaction('rw', [db.socialPostHistory, db.socialGroups, db.socialProposals], async () => {
    await db.socialPostHistory.update(params.historyId, {
      undone: true,
      deleted: true,
      updatedAt: nowISO,
      deviceId,
    });
    const group = await db.socialGroups.get(params.groupId);
    if (group && !group.deleted) {
      await db.socialGroups.update(group.id, {
        lastPostedAt: params.prevLastPostedAt,
        updatedAt: nowISO,
        deviceId,
      });
    }
    if (proposal) {
      const nextItems = proposal.items.map((it) =>
        it.groupId === params.groupId
          ? { ...it, status: 'pending' as const, postedHistoryId: undefined, postedAt: undefined }
          : it
      );
      await db.socialProposals.update(proposal.id, {
        items: nextItems,
        status: 'pending',
        updatedAt: nowISO,
      });
    }
  });
}

export async function dismissSocialProposal(proposalId: string): Promise<void> {
  await db.socialProposals.update(proposalId, {
    status: 'dismissed',
    updatedAt: new Date().toISOString(),
  });
}

export async function skipProposalGroupItem(proposalId: string, groupId: string): Promise<void> {
  const proposal = await db.socialProposals.get(proposalId);
  if (!proposal) return;
  const nextItems = proposal.items.map((it) =>
    it.groupId === groupId ? { ...it, status: 'skipped' as const } : it
  );
  const allDone = nextItems.every((it) => it.status !== 'pending');
  await db.socialProposals.update(proposalId, {
    items: nextItems,
    status: allDone ? 'completed' : 'pending',
    updatedAt: new Date().toISOString(),
  });
}

/** Tải lần lượt thẻ + ảnh kèm xuống máy (tên file có ngày -> nằm ở Download, hiện ngay đầu Thư viện) */
export function downloadSocialFilesToDevice(files: File[]): void {
  files.forEach((file, idx) => {
    window.setTimeout(() => {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, idx * 220);
  });
}

/** Mở link nhóm đích (Zalo dùng intent Android có fallback https; Facebook/khác mở thẳng link nhóm) */
export function openSocialGroupUrl(rawUrl: string, platform: SocialPlatform): void {
  const url = (rawUrl || '').trim();
  if (!url) return;
  const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;

  if (platform === 'zalo' && isAndroidDevice() && normalized.includes('zalo.me/')) {
    const pathPart = normalized.replace(/^https?:\/\//i, '');
    const fallback = encodeURIComponent(normalized);
    window.location.href = `intent://${pathPart}#Intent;scheme=https;package=com.zing.zalo;S.browser_fallback_url=${fallback};end`;
    return;
  }

  // Facebook & khác: mở link nhóm (Android tự mở app Facebook nếu đã cài)
  window.open(normalized, '_blank', 'noopener,noreferrer');
}

export { detectPlatformFromGroupUrl };
