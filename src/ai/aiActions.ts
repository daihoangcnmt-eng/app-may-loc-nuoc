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
import {
  buildBankTransferReaderPrompt,
  buildBillScannerPrompt,
  buildCustomerChatPrompt,
  buildMachineLabelPrompt,
  buildMessageRewritePrompt,
  buildReceiptCommentPrompt,
  buildTdsReaderPrompt,
  buildTroubleshooterPrompt,
  buildVoiceQuickEntryPrompt,
} from './prompts';
import {
  AiFriendlyError,
  defaultAiProvider,
  pickRecommendedFastModel,
  pickRecommendedProModel,
  type AiInlineMediaPart,
  type AIProvider,
} from './provider';
import {
  BANK_TRANSFER_SCHEMA,
  BILL_SCANNER_SCHEMA,
  buildBillReconciliationPreview,
  CUSTOMER_CHAT_SCHEMA,
  MACHINE_LABEL_SCHEMA,
  MESSAGE_REWRITE_SCHEMA,
  RECEIPT_COMMENT_SCHEMA,
  TDS_READER_SCHEMA,
  TROUBLESHOOTER_SCHEMA,
  validateAndEnrichCustomerChatJSON,
  validateAndEnrichMachineLabelJSON,
  validateAndFilterTroubleshooterJSON,
  validateBankTransferJSON,
  validateBillScannerJSON,
  validateMessageRewriteJSON,
  validateReceiptCommentJSON,
  validateTdsPhotoJSON,
  validateVoiceQuickEntryJSON,
  VOICE_QUICK_ENTRY_SCHEMA,
  type BankTransferScanResult,
  type BillPreviewLine,
  type BillReconciliationPreview,
  type CustomerChatAnalysisResult,
  type MachineLabelScanResult,
  type MessageRewriteResult,
  type MessageRewriteStyle,
  type ReceiptCommentResult,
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

async function getAiRuntimeConfig(usePro = false): Promise<{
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
    ? settings.aiProModel || settings.aiModel || 'gemini-2.5-pro'
    : settings.aiModel || 'gemini-2.5-flash';
  return { settings, apiKey, model };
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

    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      apiKey,
      aiAvailableModels: models,
      aiModel: settings.aiModel || recommendedFast,
      aiProModel: settings.aiProModel || recommendedPro,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');

    appendAiCallLog({
      feature: 'test_key',
      model: recommendedFast,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: `Kiểm tra khóa thành công (${models.length} model khả dụng)`,
    });
    return { models, recommendedFast, recommendedPro };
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
    });
    const parsed = validateAndEnrichCustomerChatJSON(res.json, {
      contacts,
      apartments,
      materials,
      packages,
      machineProducts,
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
  provider?: AIProvider;
}): Promise<TdsPhotoScanResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { apiKey, model } = await getAiRuntimeConfig(false);
  const prompt = buildTdsReaderPrompt();

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      media: [params.image],
      responseSchema: TDS_READER_SCHEMA,
      temperature: 0.1,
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
  replacedSummary: string;
  tdsIn?: number;
  tdsOut?: number;
  notes?: string;
  provider?: AIProvider;
}): Promise<ReceiptCommentResult> {
  const provider = params.provider ?? defaultAiProvider;
  const { settings, apiKey, model } = await getAiRuntimeConfig(false);
  const learningExamples = await db.aiLearningExamples.filter((x) => !x.deleted).toArray();

  const domainContext = buildDomainDictionarySlice('receipt_comment', {
    businessProfile: settings.businessProfile,
    learningExamples,
    todayISO: todayISO(),
  });
  const prompt = buildReceiptCommentPrompt({
    machineLabel: params.machineLabel,
    replacedSummary: params.replacedSummary,
    tdsIn: params.tdsIn,
    tdsOut: params.tdsOut,
    notes: params.notes,
    domainContext,
  });

  try {
    const res = await provider.generateStructuredJSON({
      apiKey,
      model,
      prompt,
      responseSchema: RECEIPT_COMMENT_SCHEMA,
      temperature: 0.3,
    });
    const parsed = validateReceiptCommentJSON(res.json);
    parsed.comment = cleanMessageText(parsed.comment);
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
  const [materials, stockMovements, inventory, troubleLogs, learningExamples] = await Promise.all([
    db.materials.filter((x) => !x.deleted).toArray(),
    db.stockMovements.filter((x) => !x.deleted).toArray(),
    db.inventory.filter((x) => !x.deleted).toArray(),
    db.troubleshootingLogs.filter((x) => !x.deleted).toArray(),
    db.aiLearningExamples.filter((x) => !x.deleted).toArray(),
  ]);

  const today = todayISO();
  const stockSnap = computeInventorySnapshot({
    materials,
    stockMovements,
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

  const prompt = buildTroubleshooterPrompt({
    symptoms: params.symptoms,
    description: params.description,
    machineInfo: params.machineInfo,
    coreAgesInfo: params.coreAgesInfo,
    machineHistory: params.machineHistory,
    pastTroubleshootingLogs,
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
