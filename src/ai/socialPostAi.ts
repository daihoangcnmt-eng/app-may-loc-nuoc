import { db } from '../db/database';
import { DEFAULT_SETTINGS, DEFAULT_SOCIAL_HOLIDAYS } from '../data/defaultCatalog';
import type {
  AiPeriodicRun,
  SocialPostProposal,
  SocialProposalGroupItem,
} from '../types/models';
import { todayISO } from '../utils/format';
import { computeInventorySnapshot } from '../utils/inventoryEngine';
import {
  prepareSocialImageStripExifAndBlur,
  renderSocialAdCardBlob,
} from '../utils/socialCardRenderer';
import { generateAndStoreOfflineProposal } from '../utils/socialPostActions';
import {
  computeSocialGroupPerformance,
  evaluateAutoProposalSchedule,
  getEffectiveSocialConfig,
  SOCIAL_PROPOSAL_PERIODIC_FEATURE,
} from '../utils/socialPostEngine';
import { getLocalDeviceId } from '../utils/uuid';
import { appendAiCallLog } from './aiLogs';
import { defaultAiProvider, type AiInlineMediaPart, type AIProvider } from './provider';
import {
  buildSocialProposalAiPrompt,
  SOCIAL_PROPOSAL_AI_SCHEMA,
  validateAndBuildProposalFromAiJson,
} from './socialPostAiPure';

export {
  buildSocialProposalAiPrompt,
  SOCIAL_PROPOSAL_AI_SCHEMA,
  validateAndBuildProposalFromAiJson,
};

/**
 * Tạo đề xuất đăng bài bằng AI Gemini (1 lần gọi mỗi kỳ) + tự fallback mẫu offline khi không có mạng / khóa / lỗi.
 * Hỗ trợ cả chế độ "Tạo bài từ ảnh" (truyền `photoFile`).
 */
export async function runSocialPostProposalWithAiFallback(options?: {
  photoFile?: File | Blob;
  recordPeriodicRun?: boolean;
  provider?: AIProvider;
}): Promise<{ proposal: SocialPostProposal; usedAi: boolean; fallbackReason?: string }> {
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
    jobs,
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
    db.jobs.filter((j) => !j.deleted).toArray(),
    db.materials.filter((m) => !m.deleted).toArray(),
    db.stockMovements.filter((m) => !m.deleted).toArray(),
    db.stockAudits.filter((a) => !a.deleted).toArray(),
    db.settings.get('main'),
  ]);

  const settings = settingsRaw ?? DEFAULT_SETTINGS;
  const holidays = holidaysRaw.length > 0 ? holidaysRaw : DEFAULT_SOCIAL_HOLIDAYS;
  const apiKey = (settings.apiKey || '').trim();
  const aiEnabled = settings.aiFeatures?.social_post_proposal !== false;
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  let customHeroBlob: Blob | undefined;
  let photoMedia: AiInlineMediaPart[] | undefined;
  if (options?.photoFile) {
    const stripped = await prepareSocialImageStripExifAndBlur({
      fileOrBlob: options.photoFile,
      maxLongEdge: 1080,
      quality: 0.82,
    });
    customHeroBlob = stripped.blob;
    const buf = await stripped.blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    photoMedia = [{ mimeType: 'image/jpeg', base64Data: btoa(bin) }];
  }

  const recordLastProposalMeta = async (usedAi: boolean) => {
    const nowISO = new Date().toISOString();
    const deviceId = settings.deviceId || getLocalDeviceId();
    const cfg = getEffectiveSocialConfig(settings);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      socialConfig: { ...cfg, lastProposalDate: today },
      sharedSettingsUpdatedAt: nowISO,
      sharedSettingsDeviceId: deviceId,
    });
    if (options?.recordPeriodicRun) {
      const runRecord: AiPeriodicRun = {
        id: `${SOCIAL_PROPOSAL_PERIODIC_FEATURE}__${today}`,
        feature: SOCIAL_PROPOSAL_PERIODIC_FEATURE,
        periodKey: today,
        createdByDeviceId: deviceId,
        resultText: usedAi ? 'ai' : 'offline_template',
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      };
      await db.aiPeriodicRuns.put(runRecord);
    }
  };

  // Không có mạng / chưa cài khóa / tắt AI -> dùng 8 mẫu offline ngay
  if (!apiKey || !aiEnabled || !isOnline) {
    const proposal = await generateAndStoreOfflineProposal({
      customHeroBlob,
      source: options?.photoFile ? 'from_photo' : 'offline_template',
    });
    await recordLastProposalMeta(false);
    return {
      proposal,
      usedAi: false,
      fallbackReason: !isOnline ? 'Đang offline' : !apiKey ? 'Chưa cài khóa AI' : 'Đã tắt AI đề xuất bài',
    };
  }

  try {
    const invSnap = computeInventorySnapshot({
      materials,
      stockMovements,
      stockAudits,
      settings,
      todayISO: today,
    });
    const inStockMaterialNames = invSnap.items
      .filter((i) => i.stockQty > 0)
      .slice(0, 12)
      .map((i) => i.material.name);
    const slowMovingNames = invSnap.slowMovingItems.slice(0, 6).map((i) => i.material.name);
    const groupPerformance = computeSocialGroupPerformance({
      groups,
      contacts,
      jobs,
      history: recentHistory,
    });

    const prompt = buildSocialProposalAiPrompt({
      todayISO: today,
      groups,
      products,
      packages,
      promotions,
      holidays,
      recentHistory,
      settings,
      inStockMaterialNames,
      slowMovingNames,
      groupPerformance,
      hasPhotoAttached: Boolean(photoMedia),
    });

    const provider = options?.provider ?? defaultAiProvider;
    const model = settings.aiModel || 'gemini-2.5-flash';
    const aiRes = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: photoMedia,
      responseSchema: SOCIAL_PROPOSAL_AI_SCHEMA,
      temperature: 0.45,
    });

    appendAiCallLog({
      feature: 'social_post_proposal',
      model: aiRes.modelUsed,
      ok: true,
      durationMs: aiRes.durationMs,
      summary: options?.photoFile ? 'Tạo đề xuất đăng bài từ ảnh' : `Tạo đề xuất đăng bài kỳ ${today}`,
    });

    const forbiddenCustomerNames = contacts.map((c) => c.name).filter((n) => n && n.length >= 4);
    const proposal = validateAndBuildProposalFromAiJson({
      rawJson: aiRes.json,
      todayISO: today,
      groups,
      products,
      packages,
      promotions,
      holidays,
      recentHistory,
      settings,
      forbiddenCustomerNames,
      source: options?.photoFile ? 'from_photo' : 'ai',
    });

    // Vẽ sẵn thẻ 1080x1350 + gắn tối đa 3 ảnh thật cho từng nhóm
    const readyAssets = assets.filter((a) => !a.deleted && Boolean(a.blob));
    const matchedAssets = readyAssets.filter(
      (a) =>
        (a.targetKind === 'machine' && a.targetId && proposal.productIds?.includes(a.targetId)) ||
        (a.targetKind === 'package' && a.targetId && proposal.packageIds?.includes(a.targetId))
    );
    const pool = [...matchedAssets, ...readyAssets.filter((a) => a.targetKind === 'general')];
    const heroBlob = customHeroBlob ?? pool[0]?.blob;
    const extraAssetIds = pool.slice(0, 3).map((a) => a.id);

    const renderedItems: SocialProposalGroupItem[] = [];
    for (const item of proposal.items) {
      let cardBlob: Blob | undefined;
      try {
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
      renderedItems.push({ ...item, cardBlob, extraAssetIds });
    }

    const finalProposal: SocialPostProposal = {
      ...proposal,
      items: renderedItems,
      updatedAt: new Date().toISOString(),
    };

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

    await recordLastProposalMeta(true);
    return { proposal: finalProposal, usedAi: true };
  } catch (err) {
    // Lỗi mạng / 429 / schema -> tự fallback mẫu offline mượt mà
    const proposal = await generateAndStoreOfflineProposal({
      customHeroBlob,
      source: options?.photoFile ? 'from_photo' : 'offline_template',
    });
    await recordLastProposalMeta(false);
    return {
      proposal,
      usedAi: false,
      fallbackReason: err instanceof Error ? err.message : 'AI tạm không khả dụng',
    };
  }
}

let autoProposalTriedForDay = '';

/**
 * Tự kích hoạt tạo đề xuất 1 lần khi mở app (SAU khi đồng bộ xong) nếu đủ chu kỳ & qua giờ cài đặt.
 */
export async function maybeRunAutoSocialProposalOnOpen(params: {
  syncEnabled: boolean;
  syncCompletedAfterOpen: boolean;
}): Promise<{ triggered: boolean; reason: string }> {
  const today = todayISO();
  if (autoProposalTriedForDay === today) {
    return { triggered: false, reason: 'Đã kiểm tra trong phiên này' };
  }
  const [settingsRaw, groups, periodicRuns, pendingProposals] = await Promise.all([
    db.settings.get('main'),
    db.socialGroups.filter((g) => !g.deleted).toArray(),
    db.aiPeriodicRuns.filter((r) => !r.deleted).toArray(),
    db.socialProposals.where('status').equals('pending').toArray(),
  ]);

  const check = evaluateAutoProposalSchedule({
    settings: settingsRaw ?? DEFAULT_SETTINGS,
    groups,
    existingPeriodicRuns: periodicRuns,
    hasPendingProposalToday: pendingProposals.some((p) => p.periodKey === today),
    syncEnabled: params.syncEnabled,
    syncCompletedAfterOpen: params.syncCompletedAfterOpen,
  });

  if (!check.shouldGenerate) {
    return { triggered: false, reason: check.reason };
  }

  autoProposalTriedForDay = today;
  await runSocialPostProposalWithAiFallback({ recordPeriodicRun: true });
  return { triggered: true, reason: 'Đã tự tạo đề xuất kỳ này' };
}
