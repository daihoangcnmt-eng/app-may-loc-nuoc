import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  AiFeatureKey,
  AiFeatureToggles,
  AiModelOption,
  AppSettings,
  Material,
  MaterialAlias,
} from '../types/models';
import { cleanMessageText } from '../utils/textClean';
import { todayISO } from '../utils/format';
import { createManualPurchaseReceipt } from '../utils/inventoryActions';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { appendAiCallLog, buildPrunedLearningExamples } from './aiLogs';
import { buildDomainDictionarySlice } from './domainDictionary';
import { normalizeAliasKey } from './moneyParserVN';
import { computeInventorySnapshot } from '../utils/inventoryEngine';
import { formatDefaultCoreMaterialsForPrompt } from '../utils/defaultCoreMaterials';
import {
  canRunMorningBriefingAI,
  MORNING_BRIEFING_FEATURE,
  type MorningBriefingData,
} from '../utils/morningBriefingEngine';
import {
  executeStructuredStatsQuery,
  type StatsQueryExecutionResult,
} from '../utils/statsQueryEngine';
import {
  retrieveKnowledgeSnippets,
  type KnowledgeSnippet,
} from '../utils/knowledgeSearchEngine';
import {
  buildBankTransferReaderPrompt,
  buildBillScannerPrompt,
  buildCareMessagePrompt,
  buildCustomerChatPrompt,
  buildCustomerTagBatchPrompt,
  buildKnowledgeQaPrompt,
  buildMachineLabelPrompt,
  buildMessageRewritePrompt,
  buildMorningBriefingPriorityPrompt,
  buildReceiptCommentPrompt,
  buildReportCommentaryPrompt,
  buildStatsVoiceQueryPrompt,
  buildTdsReaderPrompt,
  buildTroubleshooterPrompt,
  buildVoiceQuickEntryPrompt,
} from './prompts';
import {
  AiFriendlyError,
  DEFAULT_FAST_MODEL,
  DEFAULT_PRO_MODEL,
  defaultAiProvider,
  pickRecommendedFastModel,
  pickRecommendedProModel,
  type AiGenerateResult,
  type AiInlineMediaPart,
  type AiModelRecoveryInfo,
  type AIProvider,
} from './provider';
import {
  BANK_TRANSFER_SCHEMA,
  BILL_SCANNER_SCHEMA,
  buildBillReconciliationPreview,
  CARE_MESSAGE_SCHEMA,
  CUSTOMER_CHAT_SCHEMA,
  CUSTOMER_TAG_BATCH_SCHEMA,
  KNOWLEDGE_QA_SCHEMA,
  MACHINE_LABEL_SCHEMA,
  MESSAGE_REWRITE_SCHEMA,
  MORNING_PRIORITY_SCHEMA,
  RECEIPT_COMMENT_SCHEMA,
  REPORT_COMMENTARY_SCHEMA,
  STATS_VOICE_QUERY_SCHEMA,
  TDS_READER_SCHEMA,
  TROUBLESHOOTER_SCHEMA,
  validateAndEnrichCustomerChatJSON,
  validateAndEnrichMachineLabelJSON,
  validateAndFilterTroubleshooterJSON,
  validateBankTransferJSON,
  validateBillScannerJSON,
  validateCareMessageJSON,
  validateCustomerTagBatchJSON,
  validateKnowledgeQaJSON,
  validateMessageRewriteJSON,
  validateMorningPriorityJSON,
  validateReceiptCommentJSON,
  validateReportCommentaryJSON,
  validateStatsVoiceQueryJSON,
  validateTdsPhotoJSON,
  validateVoiceQuickEntryJSON,
  VOICE_QUICK_ENTRY_SCHEMA,
  type BankTransferScanResult,
  type BillPreviewLine,
  type BillReconciliationPreview,
  type CustomerChatAnalysisResult,
  type KnowledgeQaResult,
  type MachineLabelScanResult,
  type MessageRewriteResult,
  type MessageRewriteStyle,
  type ReceiptCommentResult,
  type ReportCommentaryResult,
  type TdsPhotoScanResult,
  type TroubleshooterResult,
  type VoiceQuickEntryResult,
} from './schemas';

export const DEFAULT_AI_FEATURES: AiFeatureToggles = {
  voice_quick_entry: true,
  bill_scanner: true,
  machine_label_scanner: true,
  message_rewrite: true,
  customer_chat_reader: true,
  bank_transfer_reader: true,
  receipt_comment: true,
  tds_reader: true,
  troubleshooter: true,
  morning_briefing: true,
  care_message_composer: true,
  customer_tagger: true,
  stats_voice_qa: true,
  knowledge_qa: true,
  report_commentary: true,
  social_post_proposal: true,
};

export function getEffectiveAiFeatures(settings?: AppSettings): AiFeatureToggles {
  return {
    ...DEFAULT_AI_FEATURES,
    ...(settings?.aiFeatures ?? {}),
  };
}

export function getAiAvailability(
  settings: AppSettings | undefined,
  feature?: AiFeatureKey
): { available: boolean; reason?: string } {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { available: false, reason: 'Đang mất mạng — AI cần Internet' };
  }
  if (!settings?.apiKey?.trim()) {
    return { available: false, reason: 'Chưa nhập khóa API Gemini (vào Thêm → Trợ lý AI)' };
  }
  if (feature) {
    const toggles = getEffectiveAiFeatures(settings);
    if (!toggles[feature]) {
      return { available: false, reason: 'Tính năng AI này đang tắt trong Cài đặt AI' };
    }
  }
  return { available: true };
}

export async function getAiRuntimeConfig(usePro = false): Promise<{
  settings: AppSettings;
  apiKey: string;
  model: string;
}> {
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    throw new AiFriendlyError(
      'missing_api_key',
      'Chưa nhập khóa API Gemini. Vào Thêm → Trợ lý AI để nhập khóa miễn phí từ Google AI Studio.'
    );
  }
  const model = usePro
    ? settings.aiProModel || settings.aiModel || DEFAULT_PRO_MODEL
    : settings.aiModel || DEFAULT_FAST_MODEL;
  return { settings, apiKey, model };
}

async function persistRecoveredAiModel(info: AiModelRecoveryInfo): Promise<void> {
  const current = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const modelIds = new Set(info.models.map((m) => m.id));
  const nextFast = info.usePro
    ? current.aiModel && modelIds.has(current.aiModel)
      ? current.aiModel
      : pickRecommendedFastModel(info.models)
    : info.newModel;
  const nextPro = info.usePro
    ? info.newModel
    : current.aiProModel && modelIds.has(current.aiProModel)
      ? current.aiProModel
      : pickRecommendedProModel(info.models, nextFast);

  await db.settings.put({
    ...DEFAULT_SETTINGS,
    ...current,
    id: 'main',
    aiAvailableModels: info.models,
    aiModel: nextFast,
    aiProModel: nextPro,
    sharedSettingsUpdatedAt: new Date().toISOString(),
    sharedSettingsDeviceId: getLocalDeviceId(),
  });
  notifyLocalDataMutated('settings');
}

/**
 * Cổng gọi AI duy nhất dùng chung cho MỌI tính năng (aiActions, backfillAi, socialPostAi):
 * - Lấy 1 nguồn cấu hình model duy nhất (`getAiRuntimeConfig`)
 * - Tự phục hồi khi gặp 404/model không tồn tại qua `models.list` và lưu lại model mới vào Cài đặt
 */
export async function callAiStructuredJSON(params: {
  prompt: string;
  media?: AiInlineMediaPart[];
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
  usePro?: boolean;
  apiKeyOverride?: string;
  modelOverride?: string;
  provider?: AIProvider;
}): Promise<{ result: AiGenerateResult; settings: AppSettings; recoveredFrom?: string }> {
  const provider = params.provider ?? defaultAiProvider;
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (params.apiKeyOverride ?? settings.apiKey ?? '').trim();
  if (!apiKey) {
    throw new AiFriendlyError(
      'missing_api_key',
      'Chưa nhập khóa API Gemini. Vào Thêm → Trợ lý AI để nhập khóa miễn phí từ Google AI Studio.'
    );
  }
  const usePro = Boolean(params.usePro);
  const model =
    params.modelOverride?.trim() ||
    (usePro
      ? settings.aiProModel || settings.aiModel || DEFAULT_PRO_MODEL
      : settings.aiModel || DEFAULT_FAST_MODEL);

  let recoveredFrom: string | undefined;
  const result = await provider.generateStructuredJSON({
    apiKey,
    model,
    prompt: params.prompt,
    media: params.media,
    responseSchema: params.responseSchema,
    temperature: params.temperature,
    timeoutMs: params.timeoutMs,
    usePro,
    onModelRecovered: async (info) => {
      recoveredFrom = info.oldModel;
      await persistRecoveredAiModel(info);
    },
  });
  return { result, settings, recoveredFrom };
}

/** Kiểm tra kết nối AI thực tế (gọi thử 1 lệnh nhẹ tới Gemini + tự phục hồi 404 nếu model cũ chết) */
export async function testAiConnection(params?: {
  apiKeyOverride?: string;
  modelOverride?: string;
  provider?: AIProvider;
}): Promise<{ ok: true; modelUsed: string; recoveredFrom?: string; durationMs: number }> {
  const startedAt = Date.now();
  try {
    const { result, recoveredFrom } = await callAiStructuredJSON({
      prompt: 'Trả về JSON {"ok": true} để xác nhận kết nối hoạt động.',
      responseSchema: {
        type: 'OBJECT',
        properties: { ok: { type: 'BOOLEAN' } },
        required: ['ok'],
      },
      temperature: 0,
      timeoutMs: 20_000,
      apiKeyOverride: params?.apiKeyOverride,
      modelOverride: params?.modelOverride,
      provider: params?.provider,
    });
    appendAiCallLog({
      feature: 'test_key',
      model: result.modelUsed,
      ok: true,
      durationMs: result.durationMs,
      summary: recoveredFrom
        ? `Kiểm tra kết nối OK (tự đổi ${recoveredFrom} → ${result.modelUsed})`
        : `Kiểm tra kết nối AI OK (${result.modelUsed})`,
    });
    return {
      ok: true,
      modelUsed: result.modelUsed,
      recoveredFrom,
      durationMs: result.durationMs,
    };
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('unknown_error', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'test_key',
      model: params?.modelOverride || DEFAULT_FAST_MODEL,
      ok: false,
      durationMs: Date.now() - startedAt,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

/** Tải danh sách model từ Gemini API, tự chọn model nhanh mặc định + model Pro và lưu vào Cài đặt */
export async function fetchAndCacheAiModels(
  apiKeyOverride?: string,
  provider: AIProvider = defaultAiProvider
): Promise<{ models: AiModelOption[]; recommendedFast: string; recommendedPro: string }> {
  const startedAt = Date.now();
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (apiKeyOverride ?? settings.apiKey ?? '').trim();
  try {
    const models = await provider.listModels(apiKey);
    const recommendedFast = pickRecommendedFastModel(models);
    const recommendedPro = pickRecommendedProModel(models, recommendedFast);
    const availableIds = new Set(models.map((m) => m.id));
    // Nếu model cũ đã bị Google gỡ khỏi danh sách -> tự thay bằng model khuyến nghị mới!
    const validFast =
      settings.aiModel && availableIds.has(settings.aiModel) ? settings.aiModel : recommendedFast;
    const validPro =
      settings.aiProModel && availableIds.has(settings.aiProModel)
        ? settings.aiProModel
        : recommendedPro;

    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      apiKey,
      aiAvailableModels: models,
      aiModel: validFast,
      aiProModel: validPro,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');

    appendAiCallLog({
      feature: 'test_key',
      model: validFast,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: `Kiểm tra khóa thành công (${models.length} model khả dụng)`,
    });
    return { models, recommendedFast: validFast, recommendedPro: validPro };
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('unknown_error', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'test_key',
      model: settings.aiModel || 'listModels',
      ok: false,
      durationMs: Date.now() - startedAt,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

/** Lưu 1 cặp ví dụ học khi chủ app chỉnh sửa kết quả AI trước khi Lưu (giữ tối đa 20 ví dụ/tính năng) */
export async function recordAiLearningCorrection(params: {
  feature: AiFeatureKey;
  inputSummary: string;
  correctedOutput: string;
}): Promise<void> {
  if (!params.inputSummary.trim() || !params.correctedOutput.trim()) return;
  const existing = await db.aiLearningExamples.toArray();
  const { newExample, toSoftDelete } = buildPrunedLearningExamples({
    existing,
    feature: params.feature,
    inputSummary: params.inputSummary,
    correctedOutput: params.correctedOutput,
    deviceId: getLocalDeviceId(),
    nowISO: new Date().toISOString(),
  });
  await db.aiLearningExamples.bulkPut([newExample, ...toSoftDelete]);
}

// =========================================================================
// 1. NÓI / GÕ NHẬP LIỆU NHANH (CHẶNG 6A #3)
// =========================================================================
export async function runVoiceQuickEntryAI(params: {
  userText?: string;
  audioMedia?: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<VoiceQuickEntryResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const [materials, aliases, packages, apartments, contacts, learningExamples] = await Promise.all([
    db.materials.filter((x) => !x.deleted).toArray(),
    db.materialAliases.filter((x) => !x.deleted).toArray(),
    db.packages.filter((x) => !x.deleted).toArray(),
    db.apartments.filter((x) => !x.deleted).toArray(),
    db.contacts.filter((x) => !x.deleted).toArray(),
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
  ]);

  const today = todayISO();
  const domainContext = buildDomainDictionarySlice('voice_quick_entry', {
    materials,
    aliases,
    packages,
    apartments,
    contacts,
    learningExamples,
    todayISO: today,
  });

  const prompt = buildVoiceQuickEntryPrompt({
    todayISO: today,
    userText: params.userText,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: params.audioMedia ? [params.audioMedia] : undefined,
      responseSchema: VOICE_QUICK_ENTRY_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateVoiceQuickEntryJSON(res.json);
    appendAiCallLog({
      feature: 'voice_quick_entry',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `${parsed.intent}: ${parsed.summary}`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'voice_quick_entry',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 2. CHỤP HÓA ĐƠN NHẬP HÀNG → PHIẾU NHẬP KHO + BÍ DANH (CHẶNG 6A #4)
// =========================================================================
export async function runBillScannerAI(params: {
  images: AiInlineMediaPart[];
  useProModel?: boolean;
  provider?: AIProvider;
}): Promise<BillReconciliationPreview> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(Boolean(params.useProModel));
  const [materials, aliases, learningExamples] = await Promise.all([
    db.materials.filter((x) => !x.deleted).toArray(),
    db.materialAliases.filter((x) => !x.deleted).toArray(),
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
  ]);

  const today = todayISO();
  const domainContext = buildDomainDictionarySlice('bill_scanner', {
    materials,
    aliases,
    learningExamples,
    todayISO: today,
  });
  const prompt = buildBillScannerPrompt({ todayISO: today, domainContext });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: params.images,
      responseSchema: BILL_SCANNER_SCHEMA,
      temperature: 0.1,
      usePro: Boolean(params.useProModel),
      onModelRecovered: persistRecoveredAiModel,
    });
    const scanned = validateBillScannerJSON(res.json);
    const preview = buildBillReconciliationPreview({
      scanned,
      materials,
      aliases,
      fallbackDateISO: today,
    });
    appendAiCallLog({
      feature: 'bill_scanner',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `Đọc hóa đơn ${preview.supplier || 'NCC'}: ${preview.lines.length} dòng`,
    });
    return preview;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'bill_scanner',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

/** Áp dụng hóa đơn đã được chủ app kiểm tra -> tạo Phiếu nhập kho Chặng 5 + tự lưu MaterialAlias + tạo vật tư mới nếu chọn */
export async function applyVerifiedBillToInventory(params: {
  supplier: string;
  dateISO: string;
  note: string;
  lines: BillPreviewLine[];
  originalBillSummary?: string;
}): Promise<{ receiptTotal: number; linesCount: number; aliasesSaved: number; newMaterialsCount: number }> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const existingAliases = await db.materialAliases.filter((a) => !a.deleted).toArray();
  const existingAliasKeys = new Set(existingAliases.map((a) => a.aliasKey));

  const receiptLines: Array<{ materialId: string; quantity: number; unitCost: number }> = [];
  const newMaterials: Material[] = [];
  const newAliases: MaterialAlias[] = [];

  for (const line of params.lines) {
    if (line.quantity <= 0) continue;
    let matId = line.matchedMaterialId;

    if (!matId) {
      const newName = (line.createNewMaterialName || line.rawName).trim();
      if (!newName) continue;
      matId = newUUID();
      newMaterials.push({
        id: matId,
        name: newName,
        group: line.createNewMaterialGroup || 'phu_kien',
        importPrice: Math.max(0, Math.round(line.unitCost)),
        refPrice: Math.max(0, Math.round(line.unitCost * 1.35)),
        active: true,
        notes: 'Tạo tự động từ hóa đơn nhập hàng (AI)',
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    }

    receiptLines.push({
      materialId: matId,
      quantity: line.quantity,
      unitCost: line.unitCost,
    });

    const aliasKey = normalizeAliasKey(line.rawName);
    if (aliasKey && !existingAliasKeys.has(aliasKey)) {
      existingAliasKeys.add(aliasKey);
      newAliases.push({
        id: newUUID(),
        aliasText: line.rawName.trim(),
        aliasKey,
        materialId: matId,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    }
  }

  if (newMaterials.length > 0) {
    await db.materials.bulkPut(newMaterials);
  }
  if (newAliases.length > 0) {
    await db.materialAliases.bulkPut(newAliases);
  }

  const res = await createManualPurchaseReceipt({
    date: params.dateISO || todayISO(),
    supplier: params.supplier,
    note: params.note || 'Nhập từ chụp hóa đơn (AI)',
    lines: receiptLines,
  });

  if (params.originalBillSummary) {
    const correctedStr = params.lines
      .map((l) => `${l.rawName} -> mat:${l.matchedMaterialId || l.createNewMaterialName} (x${l.quantity} @ ${l.unitCost})`)
      .join('; ');
    await recordAiLearningCorrection({
      feature: 'bill_scanner',
      inputSummary: params.originalBillSummary,
      correctedOutput: correctedStr,
    });
  }

  return {
    receiptTotal: res.receipt.totalAmount,
    linesCount: res.movementsCount,
    aliasesSaved: newAliases.length,
    newMaterialsCount: newMaterials.length,
  };
}

// =========================================================================
// 3. CHỤP TEM MÁY / LÕI LỌC (CHẶNG 6A #5)
// =========================================================================
export async function runMachineLabelScannerAI(params: {
  image: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<MachineLabelScanResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const [machineProducts, materials, aliases, learningExamples] = await Promise.all([
    db.machineProducts.filter((x) => !x.deleted).toArray(),
    db.materials.filter((x) => !x.deleted).toArray(),
    db.materialAliases.filter((x) => !x.deleted).toArray(),
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
  ]);

  const domainContext = buildDomainDictionarySlice('machine_label_scanner', {
    machineProducts,
    materials,
    aliases,
    learningExamples,
    todayISO: todayISO(),
  });
  const prompt = buildMachineLabelPrompt({ domainContext });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: [params.image],
      responseSchema: MACHINE_LABEL_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateAndEnrichMachineLabelJSON(res.json, {
      machineProducts,
      materials,
      aliases,
    });
    appendAiCallLog({
      feature: 'machine_label_scanner',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `${parsed.subject}: ${parsed.brand || ''} ${parsed.model || parsed.filterName || ''}`.trim(),
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'machine_label_scanner',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 4. AI VIẾT LẠI TIN NHẮN TRONG NHẮN 2 CHẠM (CHẶNG 6A #6)
// =========================================================================
export async function runMessageRewriteAI(params: {
  originalMessage: string;
  style: MessageRewriteStyle;
  customerContext?: string;
  provider?: AIProvider;
}): Promise<MessageRewriteResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const learningExamples = await db.aiLearningExamples.filter((x) => !x.deleted).toArray();

  const domainContext = buildDomainDictionarySlice('message_rewrite', {
    businessProfile: settings.businessProfile,
    learningExamples,
    todayISO: todayISO(),
  });
  const prompt = buildMessageRewritePrompt({
    originalMessage: params.originalMessage,
    style: params.style,
    customerContext: params.customerContext,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      responseSchema: MESSAGE_REWRITE_SCHEMA,
      temperature: 0.35,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateMessageRewriteJSON(res.json);
    // Luôn đi qua textClean (đã bảo vệ URL https://)
    parsed.rewrittenMessage = cleanMessageText(parsed.rewrittenMessage);
    appendAiCallLog({
      feature: 'message_rewrite',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `Viết lại tin (${params.style})`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'message_rewrite',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 5. ĐỌC TIN KHÁCH & GỢI Ý TRẢ LỜI (CHẶNG 6A #7)
// =========================================================================
export async function runCustomerChatReaderAI(params: {
  chatText?: string;
  screenshots?: AiInlineMediaPart[];
  provider?: AIProvider;
}): Promise<CustomerChatAnalysisResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const [contacts, apartments, materials, packages, machineProducts, stockMovements, learningExamples] =
    await Promise.all([
      db.contacts.filter((x) => !x.deleted).toArray(),
      db.apartments.filter((x) => !x.deleted).toArray(),
      db.materials.filter((x) => !x.deleted).toArray(),
      db.packages.filter((x) => !x.deleted).toArray(),
      db.machineProducts.filter((x) => !x.deleted).toArray(),
      db.stockMovements.filter((x) => !x.deleted).toArray(),
      db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
    ]);

  const today = todayISO();
  const domainContext = buildDomainDictionarySlice('customer_chat_reader', {
    contacts,
    apartments,
    materials,
    packages,
    machineProducts,
    stockMovements,
    businessProfile: settings.businessProfile,
    learningExamples,
    todayISO: today,
  });
  const prompt = buildCustomerChatPrompt({
    todayISO: today,
    chatText: params.chatText,
    hasScreenshots: Boolean(params.screenshots?.length),
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: params.screenshots,
      responseSchema: CUSTOMER_CHAT_SCHEMA,
      temperature: 0.2,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateAndEnrichCustomerChatJSON(res.json, {
      contacts,
      apartments,
      materials,
      packages,
      machineProducts,
      shopPhone: settings.businessProfile?.phone,
    });
    // Làm sạch các câu trả lời gợi ý qua textClean (giữ nguyên link)
    parsed.replies = parsed.replies.map((r) => ({
      ...r,
      text: cleanMessageText(r.text),
    }));
    appendAiCallLog({
      feature: 'customer_chat_reader',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `${parsed.intent}: ${parsed.summary.slice(0, 80)}`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'customer_chat_reader',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 6. AI ĐỌC ẢNH CHUYỂN KHOẢN NGÂN HÀNG (CHẶNG 6B #3)
// =========================================================================
export async function runBankTransferReaderAI(params: {
  image: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<BankTransferScanResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const learningExamples = await db.aiLearningExamples.filter((x) => !x.deleted).toArray();
  const today = todayISO();

  const domainContext = buildDomainDictionarySlice('bank_transfer_reader', {
    learningExamples,
    todayISO: today,
  });
  const prompt = buildBankTransferReaderPrompt({ todayISO: today, domainContext });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: [params.image],
      responseSchema: BANK_TRANSFER_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateBankTransferJSON(res.json);
    appendAiCallLog({
      feature: 'bank_transfer_reader',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `CK ${parsed.amount.toLocaleString('vi-VN')}đ${parsed.content ? ` — ${parsed.content.slice(0, 40)}` : ''}`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'bank_transfer_reader',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 7. AI ĐỌC BÚT ĐO TDS TỪ ẢNH (CHẶNG 6B #5)
// =========================================================================
export async function runTdsReaderAI(params: {
  image: AiInlineMediaPart;
  targetFieldLabel?: string;
  provider?: AIProvider;
}): Promise<TdsPhotoScanResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const prompt = buildTdsReaderPrompt(params.targetFieldLabel);

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: [params.image],
      responseSchema: TDS_READER_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateTdsPhotoJSON(res.json);
    appendAiCallLog({
      feature: 'tds_reader',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `TDS đọc được: ${parsed.tdsOut ?? parsed.singleReading ?? parsed.tdsIn ?? '?'} ppm`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'tds_reader',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 8. AI VIẾT NHẬN XÉT TÌNH TRẠNG MÁY TRÊN PHIẾU DỊCH VỤ (CHẶNG 6B #4)
// =========================================================================
export async function runReceiptCommentAI(params: {
  machineLabel: string;
  replacedSummary?: string;
  jobItemNames?: string[];
  tdsAssessmentText?: string;
  tdsNeedsRoCheck?: boolean;
  tdsFunctionalAbnormal?: boolean;
  notes?: string;
  provider?: AIProvider;
}): Promise<ReceiptCommentResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const [learningExamples, materials] = await Promise.all([
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
    db.materials.filter((x) => !x.deleted).toArray(),
  ]);

  const domainContext = buildDomainDictionarySlice('receipt_comment', {
    businessProfile: settings.businessProfile,
    learningExamples,
    todayISO: todayISO(),
  });
  const prompt = buildReceiptCommentPrompt({
    machineLabel: params.machineLabel,
    tdsAssessmentText: params.tdsAssessmentText,
    tdsNeedsRoCheck: params.tdsNeedsRoCheck,
    tdsFunctionalAbnormal: params.tdsFunctionalAbnormal,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      responseSchema: RECEIPT_COMMENT_SCHEMA,
      temperature: 0.3,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateReceiptCommentJSON(res.json);
    const { sanitizeReceiptAiComment } = await import('../utils/serviceReceiptRenderer');
    parsed.comment = sanitizeReceiptAiComment(cleanMessageText(parsed.comment), {
      jobItemNames: params.jobItemNames,
      catalogMaterialNames: materials.map((m) => m.name),
    });
    appendAiCallLog({
      feature: 'receipt_comment',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: parsed.comment.slice(0, 70),
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'receipt_comment',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 9. AI CHẨN ĐOÁN SỰ CỐ & GỢI Ý VẬT TƯ NÊN MANG (CHẶNG 6B #6)
// =========================================================================
export async function runTroubleshooterAI(params: {
  symptoms: string[];
  description?: string;
  machineInfo?: string;
  coreAgesInfo?: string;
  machineHistory?: string;
  provider?: AIProvider;
}): Promise<TroubleshooterResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const [materials, stockMovements, stockAudits, inventory, troubleLogs, learningExamples] = await Promise.all([
    db.materials.filter((x) => !x.deleted).toArray(),
    db.stockMovements.filter((x) => !x.deleted).toArray(),
    db.stockAudits.filter((x) => !x.deleted).toArray(),
    db.inventory.filter((x) => !x.deleted).toArray(),
    db.troubleshootingLogs.filter((x) => !x.deleted).toArray(),
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
  ]);

  const today = todayISO();
  const stockSnap = computeInventorySnapshot({
    materials,
    stockMovements,
    stockAudits,
    inventory,
    settings,
    todayISO: today,
  });
  const stockByMaterialId = new Map(stockSnap.items.map((it) => [it.material.id, it.stockQty]));

  const activeMats = materials.filter((m) => m.active);
  const catalogWithStock = activeMats
    .map(
      (m) =>
        `- id="${m.id}" | tên="${m.name}" | nhóm=${m.group} | tồn kho=${stockByMaterialId.get(m.id) ?? 0}`
    )
    .join('\n');

  const pastTroubleshootingLogs = troubleLogs
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .slice(0, 15)
    .map(
      (l) =>
        `- [${l.date}] ${[l.brand, l.model].filter(Boolean).join(' ') || 'Máy RO'}: Triệu chứng (${(l.symptoms ?? []).join(', ')}) => Nguyên nhân thực tế: ${l.actualCause}${l.materialsUsed?.length ? ` | Đã dùng: ${l.materialsUsed.join(', ')}` : ''}`
    )
    .join('\n');

  const domainContext = buildDomainDictionarySlice('troubleshooter', {
    learningExamples,
    todayISO: today,
  });

  const defaultCoreMaterialsText = formatDefaultCoreMaterialsForPrompt({
    materials: activeMats,
    settings,
  });

  const prompt = buildTroubleshooterPrompt({
    symptoms: params.symptoms,
    description: params.description,
    machineInfo: params.machineInfo,
    coreAgesInfo: params.coreAgesInfo,
    machineHistory: params.machineHistory,
    pastTroubleshootingLogs,
    defaultCoreMaterialsText,
    catalogWithStock,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      responseSchema: TROUBLESHOOTER_SCHEMA,
      temperature: 0.2,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateAndFilterTroubleshooterJSON(res.json, {
      materials: activeMats,
      stockByMaterialId,
    });
    appendAiCallLog({
      feature: 'troubleshooter',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `${params.symptoms[0] || 'Sự cố'}: ${parsed.causes.length} nguyên nhân, ${parsed.recommendedMaterials.length} vật tư`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'troubleshooter',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 10. BẢN TIN BUỔI SÁNG — CÂU "ƯU TIÊN HÔM NAY" (TỐI ĐA 1 LẦN/NGÀY CHO CẢ 2 MÁY!)
// =========================================================================
export async function runMorningBriefingPriorityAI(params: {
  briefing: MorningBriefingData;
  syncCompletedAfterOpen: boolean;
  provider?: AIProvider;
}): Promise<{ text: string; fromCache: boolean; skippedReason?: string }> {
  const provider = params.provider ?? defaultAiProvider;
  const existingRuns = await db.aiPeriodicRuns.filter((r) => !r.deleted).toArray();
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;

  // Nếu hôm nay đã có bản ghi (từ máy này hoặc đồng bộ từ máy kia) -> trả về ngay, KHÔNG gọi API!
  const existingToday = existingRuns.find(
    (r) => r.feature === MORNING_BRIEFING_FEATURE && r.periodKey === params.briefing.todayISO
  );
  if (existingToday?.resultText) {
    return { text: existingToday.resultText, fromCache: true };
  }

  const gate = canRunMorningBriefingAI({
    todayISO: params.briefing.todayISO,
    syncEnabled: Boolean(settings.syncEnabled),
    syncCompletedAfterOpen: params.syncCompletedAfterOpen,
    existingRuns,
  });
  if (!gate.allowed) {
    return { text: existingToday?.resultText || '', fromCache: true, skippedReason: gate.reason };
  }

  const { apiKey, model } = await getAiRuntimeConfig(false);
  const b = params.briefing;
  const summaryLines = [
    `- Lịch hẹn hôm nay: ${b.scheduledTodayCount} việc (đồ cần mang: ${b.packingItemsCount} món, thiếu kho: ${b.packingShortageCount} món)`,
    `- Khách cần gọi/nhắn lại: ${b.needCallbackCount}`,
    `- Khách đến hạn/quá hạn thay lõi: ${b.dueCoreMachinesCount} máy (quá hạn: ${b.overdueMachinesCount})`,
    `- Tiền chưa thu: ${b.unpaidAmount.toLocaleString('vi-VN')}đ (${b.unpaidCount} việc)`,
    `- Máy TDS cao cần kiểm tra màng RO: ${b.roCheckCount}`,
    `- Máy TDS sau lõi chức năng quá thấp (hết khoáng): ${b.functionalLowCount}`,
    `- Vật tư sắp hết/hết hàng: ${b.lowStockCount} loại`,
    `- Hôm qua: ${b.yesterdayJobsCount} việc, thu ${b.yesterdayRevenue.toLocaleString('vi-VN')}đ, lãi ${b.yesterdayProfit.toLocaleString('vi-VN')}đ`,
    `- Hoa hồng còn nợ: ${b.unpaidCommissionAmount.toLocaleString('vi-VN')}đ (${b.unpaidCommissionReferrersCount} người)`,
  ].join('\n');

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt: buildMorningBriefingPriorityPrompt({ todayISO: b.todayISO, summaryLines }),
      responseSchema: MORNING_PRIORITY_SCHEMA,
      temperature: 0.3,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateMorningPriorityJSON(res.json);
    const cleanText = cleanMessageText(parsed.priorityMessage);
    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    await db.aiPeriodicRuns.put({
      id: gate.runId,
      feature: MORNING_BRIEFING_FEATURE,
      periodKey: b.todayISO,
      createdByDeviceId: deviceId,
      resultText: cleanText,
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    });
    appendAiCallLog({
      feature: 'morning_briefing',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: cleanText.slice(0, 80),
    });
    return { text: cleanText, fromCache: false };
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'morning_briefing',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 11. AI SOẠN TIN CHĂM SÓC RIÊNG TỪNG NGƯỜI (CHẶNG 6C #2)
// =========================================================================
export async function runCareMessageComposerAI(params: {
  careContext: string;
  defaultDraft: string;
  roleLabel: string;
  provider?: AIProvider;
}): Promise<string> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const learningExamples = await db.aiLearningExamples.filter((x) => !x.deleted).toArray();

  const domainContext = buildDomainDictionarySlice('care_message_composer', {
    businessProfile: settings.businessProfile,
    learningExamples,
    todayISO: todayISO(),
  });
  const prompt = buildCareMessagePrompt({
    careContext: params.careContext,
    defaultDraft: params.defaultDraft,
    roleLabel: params.roleLabel,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      responseSchema: CARE_MESSAGE_SCHEMA,
      temperature: 0.35,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateCareMessageJSON(res.json);
    const cleaned = cleanMessageText(parsed.message);
    appendAiCallLog({
      feature: 'care_message_composer',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: cleaned.slice(0, 75),
    });
    return cleaned;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'care_message_composer',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 12. AI PHÂN LOẠI NHÃN KHÁCH THEO LÔ (CHỈ GẮN aiTags, KHÔNG ĐỤNG manualTags!)
// =========================================================================
export async function runCustomerTagBatchAI(params?: {
  maxApartments?: number;
  provider?: AIProvider;
}): Promise<{ processed: number; taggedCount: number }> {
  const provider = params?.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const [apartments, contacts, jobs] = await Promise.all([
    db.apartments.filter((x) => !x.deleted).toArray(),
    db.contacts.filter((x) => !x.deleted).toArray(),
    db.jobs.filter((x) => !x.deleted).toArray(),
  ]);

  const ctMap = new Map(contacts.map((c) => [c.id, c]));
  const batchInput: Array<{ apartmentId: string; summary: string }> = [];

  for (const apt of apartments) {
    const aptJobs = jobs.filter((j) => j.apartmentId === apt.id);
    const ownerNotes = apt.ownerContactId ? ctMap.get(apt.ownerContactId)?.notes : '';
    const tenantNotes = apt.currentTenantContactId ? ctMap.get(apt.currentTenantContactId)?.notes : '';
    const combined = [
      apt.notes,
      ownerNotes,
      tenantNotes,
      ...aptJobs.slice(0, 5).map((j) => j.notes),
    ]
      .filter((s) => Boolean(s && s.trim()))
      .join(' | ');
    if (combined.length >= 6) {
      batchInput.push({ apartmentId: apt.id, summary: combined.slice(0, 220) });
    }
    if (batchInput.length >= (params?.maxApartments ?? 25)) break;
  }

  if (batchInput.length === 0) {
    return { processed: 0, taggedCount: 0 };
  }

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt: buildCustomerTagBatchPrompt({ items: batchInput }),
      responseSchema: CUSTOMER_TAG_BATCH_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateCustomerTagBatchJSON(res.json);
    let taggedCount = 0;
    for (const row of parsed) {
      if (row.aiTags.length > 0) taggedCount++;
      await db.apartments.update(row.apartmentId, { aiTags: row.aiTags });
    }
    appendAiCallLog({
      feature: 'customer_tagger',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `Phân loại lô ${batchInput.length} căn (${taggedCount} căn có nhãn AI)`,
    });
    return { processed: batchInput.length, taggedCount };
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'customer_tagger',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 13. HỎI SỐ LIỆU BẰNG LỜI (CHẶNG 6C #4 — AI DỊCH TRUY VẤN, APP TỰ TÍNH!)
// =========================================================================
export async function runStatsVoiceQueryAI(params: {
  question?: string;
  audio?: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<StatsQueryExecutionResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const today = todayISO();

  const prompt = buildStatsVoiceQueryPrompt({
    question: params.question?.trim() || '(Nghe câu hỏi trong file âm thanh đính kèm)',
    todayISO: today,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: params.audio ? [params.audio] : undefined,
      responseSchema: STATS_VOICE_QUERY_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const query = validateStatsVoiceQueryJSON(res.json);

    const [
      jobs,
      apartments,
      contacts,
      packages,
      materials,
      stockMovements,
      referrers,
      socialGroups,
      socialPostHistory,
    ] = await Promise.all([
      db.jobs.filter((x) => !x.deleted).toArray(),
      db.apartments.filter((x) => !x.deleted).toArray(),
      db.contacts.filter((x) => !x.deleted).toArray(),
      db.packages.filter((x) => !x.deleted).toArray(),
      db.materials.filter((x) => !x.deleted).toArray(),
      db.stockMovements.filter((x) => !x.deleted).toArray(),
      db.referrers.filter((x) => !x.deleted).toArray(),
      db.socialGroups.filter((x) => !x.deleted).toArray(),
      db.socialPostHistory.filter((x) => !x.deleted).toArray(),
    ]);

    const result = executeStructuredStatsQuery({
      query,
      jobs,
      apartments,
      contacts,
      packages,
      materials,
      stockMovements,
      referrers,
      socialGroups,
      socialPostHistory,
      todayISO: today,
    });

    appendAiCallLog({
      feature: 'stats_voice_qa',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `${query.metric} (${query.periodType}) -> ${result.primaryValueText}`,
    });
    return result;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'stats_voice_qa',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 14. HỎI ĐÁP SỔ TAY & KỸ THUẬT (CHẶNG 6C #5 — CHỈ TRÍCH TỪ DỮ LIỆU THẬT)
// =========================================================================
export async function runKnowledgeQaAI(params: {
  question: string;
  provider?: AIProvider;
}): Promise<{ qa: KnowledgeQaResult; citedSnippets: KnowledgeSnippet[] }> {
  const provider = params.provider ?? defaultAiProvider;
  const [notebook, troubleshootingLogs, materials, machineProducts, apartments, machines, contacts, jobs] =
    await Promise.all([
      db.notebook.filter((x) => !x.deleted).toArray(),
      db.troubleshootingLogs.filter((x) => !x.deleted).toArray(),
      db.materials.filter((x) => !x.deleted).toArray(),
      db.machineProducts.filter((x) => !x.deleted).toArray(),
      db.apartments.filter((x) => !x.deleted).toArray(),
      db.machines.filter((x) => !x.deleted).toArray(),
      db.contacts.filter((x) => !x.deleted).toArray(),
      db.jobs.filter((x) => !x.deleted).toArray(),
    ]);

  const snippets = retrieveKnowledgeSnippets({
    question: params.question,
    notebook,
    troubleshootingLogs,
    materials,
    machineProducts,
    apartments,
    machines,
    contacts,
    jobs,
    limit: 8,
  });

  // Nếu không có bất kỳ dữ liệu nào khớp -> báo không có ngay, tuyệt đối không bịa & tiết kiệm lượt gọi AI!
  if (snippets.length === 0) {
    return {
      qa: {
        found: false,
        answer: 'Trong Sổ tay, Sổ tay sự cố, danh mục và lịch sử căn hộ hiện chưa có dữ liệu liên quan đến câu hỏi này.',
        citedSourceKeys: [],
      },
      citedSnippets: [],
    };
  }

  const { apiKey, model } = await getAiRuntimeConfig(false);
  const snippetsText = snippets
    .map((s) => `[${s.sourceKey}] ${s.title}\n${s.excerpt}`)
    .join('\n\n');
  const allowedKeys = new Set(snippets.map((s) => s.sourceKey));

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt: buildKnowledgeQaPrompt({ question: params.question, snippetsText }),
      responseSchema: KNOWLEDGE_QA_SCHEMA,
      temperature: 0.1,
      onModelRecovered: persistRecoveredAiModel,
    });
    const qa = validateKnowledgeQaJSON(res.json, allowedKeys);
    qa.answer = cleanMessageText(qa.answer);
    const citedSnippets = snippets.filter((s) => qa.citedSourceKeys.includes(s.sourceKey));
    appendAiCallLog({
      feature: 'knowledge_qa',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `Hỏi đáp: ${params.question.slice(0, 60)} (${citedSnippets.length} nguồn)`,
    });
    return { qa, citedSnippets };
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'knowledge_qa',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}

// =========================================================================
// 15. AI NHẬN XÉT BÁO CÁO (THỐNG KÊ & BÁO CÁO KHO — CHỈ GỬI SỐ TỔNG HỢP)
// =========================================================================
export async function runReportCommentaryAI(params: {
  reportType: 'stats' | 'inventory';
  periodLabel: string;
  aggregatedMetricsText: string;
  provider?: AIProvider;
}): Promise<ReportCommentaryResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt: buildReportCommentaryPrompt(params),
      responseSchema: REPORT_COMMENTARY_SCHEMA,
      temperature: 0.3,
      onModelRecovered: persistRecoveredAiModel,
    });
    const parsed = validateReportCommentaryJSON(res.json);
    appendAiCallLog({
      feature: 'report_commentary',
      model: res.modelUsed,
      ok: true,
      durationMs: res.durationMs,
      summary: `Nhận xét ${params.reportType} (${params.periodLabel})`,
    });
    return parsed;
  } catch (err) {
    const friendly =
      err instanceof AiFriendlyError
        ? err
        : new AiFriendlyError('invalid_json', err instanceof Error ? err.message : String(err));
    appendAiCallLog({
      feature: 'report_commentary',
      model,
      ok: false,
      durationMs: 0,
      summary: friendly.message,
      errorCode: friendly.code,
    });
    throw friendly;
  }
}
