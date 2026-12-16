import type {
  Apartment,
  Contact,
  CoreGroup,
  CustomerSource,
  JobStatus,
  MachineProduct,
  MachineType,
  Material,
  MaterialAlias,
  ServicePackage,
  ServiceType,
} from '../types/models.ts';
import { findMachineModelPreset } from '../data/machinePresets.ts';
import { normalizeModelKey } from '../utils/machineCatalogEngine.ts';
import { stripVietnameseAccents } from '../utils/templatesNotebookLogic.ts';
import { normalizePhoneVN } from '../utils/zalo.ts';
import { normalizeAliasKey, parseVietnameseMoney } from './moneyParserVN.ts';

// =========================================================================
// 1. VOICE / TEXT QUICK ENTRY (NÓI / GÕ NHANH → NHẬN Ý ĐỊNH & ĐIỀN SẴN FORM)
// =========================================================================

export type VoiceQuickIntent =
  | 'create_job'
  | 'create_appointment'
  | 'purchase_stock'
  | 'add_customer'
  | 'add_note';

export interface VoicePurchaseLine {
  itemName: string;
  quantity: number;
  unitCost: number;
  matchedMaterialId?: string;
}

export interface VoiceQuickEntryResult {
  transcript: string;
  intent: VoiceQuickIntent;
  summary: string;
  /** Căn hộ / khách hàng */
  project?: string;
  unitCode?: string;
  customerName?: string;
  phone?: string;
  customerSource?: CustomerSource;
  /** Việc / Lịch hẹn */
  serviceTypes?: ServiceType[];
  coreGroups?: CoreGroup[];
  status?: JobStatus;
  dateISO?: string;
  timeHHmm?: string;
  collectedAmount?: number;
  notes?: string;
  /** Nhập kho */
  supplier?: string;
  purchaseLines?: VoicePurchaseLine[];
  /** Ghi chú Sổ tay */
  noteTitle?: string;
  noteContent?: string;
  /** Các ô AI không chắc -> tô vàng trên màn hình xem trước */
  uncertainFields: string[];
}

export const VOICE_QUICK_ENTRY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcript: { type: 'STRING' },
    intent: {
      type: 'STRING',
      enum: ['create_job', 'create_appointment', 'purchase_stock', 'add_customer', 'add_note'],
    },
    summary: { type: 'STRING' },
    project: { type: 'STRING' },
    unitCode: { type: 'STRING' },
    customerName: { type: 'STRING' },
    phone: { type: 'STRING' },
    customerSource: {
      type: 'STRING',
      enum: [
        'quang_cao_zalo',
        'quang_cao_fb',
        'zalo_tu_nhan',
        'fb_tu_nhan',
        'nguoi_gioi_thieu',
        'zalo_chua_ro',
        'fb_chua_ro',
        'khac',
      ],
    },
    serviceTypes: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['thay_loi', 'sua_chua', 'lap_dat', 'tu_van', 'bao_hanh'] },
    },
    coreGroups: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['loi_tho', 'cum_chuc_nang', 'loi_ro'] },
    },
    status: {
      type: 'STRING',
      enum: ['moi_lien_he', 'da_bao_gia', 'hen', 'da_xong', 'doi_phan_hoi', 'khong_phan_hoi', 'huy'],
    },
    dateISO: { type: 'STRING' },
    timeHHmm: { type: 'STRING' },
    collectedAmount: { type: 'NUMBER' },
    collectedAmountText: { type: 'STRING' },
    notes: { type: 'STRING' },
    supplier: { type: 'STRING' },
    purchaseLines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          itemName: { type: 'STRING' },
          quantity: { type: 'NUMBER' },
          unitCost: { type: 'NUMBER' },
          unitCostText: { type: 'STRING' },
        },
        required: ['itemName', 'quantity'],
      },
    },
    noteTitle: { type: 'STRING' },
    noteContent: { type: 'STRING' },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['transcript', 'intent', 'summary'],
};

const VALID_INTENTS = new Set<VoiceQuickIntent>([
  'create_job',
  'create_appointment',
  'purchase_stock',
  'add_customer',
  'add_note',
]);

export function validateVoiceQuickEntryJSON(raw: unknown): VoiceQuickEntryResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Phản hồi AI không phải đối tượng JSON hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const intent = String(obj.intent || '') as VoiceQuickIntent;
  if (!VALID_INTENTS.has(intent)) {
    throw new Error(`Ý định AI trả về không hợp lệ ("${String(obj.intent || '')}").`);
  }

  const rawCollected =
    typeof obj.collectedAmount === 'number' && obj.collectedAmount > 0
      ? Math.round(obj.collectedAmount)
      : parseVietnameseMoney(
          typeof obj.collectedAmountText === 'string'
            ? obj.collectedAmountText
            : typeof obj.collectedAmount === 'string'
              ? obj.collectedAmount
              : undefined
        ) ?? undefined;

  const rawLines = Array.isArray(obj.purchaseLines) ? obj.purchaseLines : [];
  const purchaseLines: VoicePurchaseLine[] = rawLines
    .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
    .map((l) => {
      const unitCost =
        typeof l.unitCost === 'number' && l.unitCost > 0
          ? Math.round(l.unitCost)
          : parseVietnameseMoney(
              typeof l.unitCostText === 'string'
                ? l.unitCostText
                : typeof l.unitCost === 'string'
                  ? l.unitCost
                  : undefined
            ) ?? 0;
      return {
        itemName: String(l.itemName || l.rawName || l.name || '').trim(),
        quantity: Math.max(1, Math.round(Number(l.quantity) || 1)),
        unitCost,
      };
    })
    .filter((l) => Boolean(l.itemName));

  const phoneClean = typeof obj.phone === 'string' ? normalizePhoneVN(obj.phone) : '';
  const dateISO =
    typeof obj.dateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateISO.trim())
      ? obj.dateISO.trim()
      : undefined;
  const timeHHmm =
    typeof obj.timeHHmm === 'string' && /^\d{1,2}:\d{2}$/.test(obj.timeHHmm.trim())
      ? obj.timeHHmm.trim().padStart(5, '0')
      : undefined;

  return {
    transcript: String(obj.transcript || '').trim(),
    intent,
    summary: String(obj.summary || '').trim() || 'Kết quả nhận diện từ AI',
    project: typeof obj.project === 'string' && obj.project.trim() ? obj.project.trim() : undefined,
    unitCode: typeof obj.unitCode === 'string' && obj.unitCode.trim() ? obj.unitCode.trim() : undefined,
    customerName:
      typeof obj.customerName === 'string' && obj.customerName.trim()
        ? obj.customerName.trim()
        : undefined,
    phone: phoneClean.length >= 9 ? phoneClean : undefined,
    customerSource: typeof obj.customerSource === 'string' ? (obj.customerSource as CustomerSource) : undefined,
    serviceTypes: Array.isArray(obj.serviceTypes)
      ? (obj.serviceTypes.filter((s) => typeof s === 'string') as ServiceType[])
      : undefined,
    coreGroups: Array.isArray(obj.coreGroups)
      ? (obj.coreGroups.filter((c) => typeof c === 'string') as CoreGroup[])
      : undefined,
    status: typeof obj.status === 'string' ? (obj.status as JobStatus) : undefined,
    dateISO,
    timeHHmm,
    collectedAmount: rawCollected,
    notes: typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : undefined,
    supplier: typeof obj.supplier === 'string' && obj.supplier.trim() ? obj.supplier.trim() : undefined,
    purchaseLines: purchaseLines.length > 0 ? purchaseLines : undefined,
    noteTitle: typeof obj.noteTitle === 'string' && obj.noteTitle.trim() ? obj.noteTitle.trim() : undefined,
    noteContent:
      typeof obj.noteContent === 'string' && obj.noteContent.trim()
        ? obj.noteContent.trim()
        : undefined,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 2. BILL SCANNER (CHỤP HÓA ĐƠN NHẬP HÀNG → PHIẾU NHẬP KHO + BÍ DANH)
// =========================================================================

export interface BillScannedLine {
  rawName: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
  uncertain?: boolean;
}

export interface BillScannedResult {
  supplier?: string;
  dateISO?: string;
  billTotal: number;
  note?: string;
  items: BillScannedLine[];
  uncertainFields: string[];
}

export type BillMatchConfidence = 'green' | 'yellow' | 'red';

export interface BillPreviewLine extends BillScannedLine {
  lineKey: string;
  matchedMaterialId?: string;
  matchConfidence: BillMatchConfidence;
  matchReason: string;
  createNewMaterialName?: string;
  createNewMaterialGroup?: Material['group'];
}

export interface BillReconciliationPreview {
  supplier: string;
  dateISO: string;
  billTotal: number;
  computedLinesTotal: number;
  totalDiff: number;
  totalsMatch: boolean;
  note: string;
  lines: BillPreviewLine[];
  uncertainFields: string[];
}

export const BILL_SCANNER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    supplier: { type: 'STRING' },
    dateISO: { type: 'STRING' },
    billTotal: { type: 'NUMBER' },
    note: { type: 'STRING' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          rawName: { type: 'STRING' },
          quantity: { type: 'NUMBER' },
          unitCost: { type: 'NUMBER' },
          lineTotal: { type: 'NUMBER' },
          uncertain: { type: 'BOOLEAN' },
        },
        required: ['rawName', 'quantity', 'unitCost'],
      },
    },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['items'],
};

export function validateBillScannerJSON(raw: unknown): BillScannedResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON hóa đơn không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.items) || obj.items.length === 0) {
    throw new Error('AI không đọc được dòng hàng nào trên hóa đơn (có thể ảnh bị mờ).');
  }

  const items: BillScannedLine[] = obj.items
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x) => {
      const qty = Math.max(1, Math.round(Number(x.quantity) || 1));
      const unitCost =
        typeof x.unitCost === 'number'
          ? Math.max(0, Math.round(x.unitCost))
          : parseVietnameseMoney(String(x.unitCost ?? '')) ?? 0;
      const lineTotal =
        typeof x.lineTotal === 'number' && x.lineTotal > 0
          ? Math.round(x.lineTotal)
          : qty * unitCost;
      return {
        rawName: String(x.rawName || x.name || '').trim(),
        quantity: qty,
        unitCost: unitCost > 0 ? unitCost : qty > 0 && lineTotal > 0 ? Math.round(lineTotal / qty) : 0,
        lineTotal,
        uncertain: Boolean(x.uncertain),
      };
    })
    .filter((i) => Boolean(i.rawName));

  if (items.length === 0) {
    throw new Error('Không có dòng hàng hợp lệ nào trên hóa đơn.');
  }

  const linesSum = items.reduce((s, i) => s + i.quantity * i.unitCost, 0);
  const billTotal =
    typeof obj.billTotal === 'number' && obj.billTotal > 0
      ? Math.round(obj.billTotal)
      : parseVietnameseMoney(String(obj.billTotal ?? '')) ?? linesSum;

  const dateISO =
    typeof obj.dateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateISO.trim())
      ? obj.dateISO.trim()
      : undefined;

  return {
    supplier: typeof obj.supplier === 'string' && obj.supplier.trim() ? obj.supplier.trim() : undefined,
    dateISO,
    billTotal,
    note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
    items,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

/** Khớp 1 tên hàng trên hóa đơn với danh mục vật tư + bảng bí danh materialAliases */
export function matchRawBillItemToMaterial(
  rawName: string,
  materials: Material[],
  aliases: MaterialAlias[]
): { material?: Material; confidence: BillMatchConfidence; reason: string } {
  const activeMats = materials.filter((m) => !m.deleted);
  const activeAliases = aliases.filter((a) => !a.deleted);
  const key = normalizeAliasKey(rawName);
  if (!key) return { confidence: 'red', reason: 'Tên hàng trống' };

  // 1. Khớp chính xác bí danh đã lưu (xanh)
  const exactAlias = activeAliases.find((a) => a.aliasKey === key);
  if (exactAlias) {
    const mat = activeMats.find((m) => m.id === exactAlias.materialId);
    if (mat) return { material: mat, confidence: 'green', reason: 'Khớp bí danh đã lưu' };
  }

  // 2. Khớp chính xác tên vật tư (xanh)
  const exactMat = activeMats.find((m) => normalizeAliasKey(m.name) === key);
  if (exactMat) {
    return { material: exactMat, confidence: 'green', reason: 'Khớp tên vật tư' };
  }

  // 3. Khớp gần theo độ trùng từ khóa (vàng hoặc xanh nếu độ trùng rất cao)
  const tokens = key.split(' ').filter((t) => t.length >= 2);
  let bestMat: Material | undefined;
  let bestScore = 0;

  for (const mat of activeMats) {
    const mk = normalizeAliasKey(mat.name);
    if (mk.includes(key) || key.includes(mk)) {
      const score = 0.88;
      if (score > bestScore) {
        bestScore = score;
        bestMat = mat;
      }
      continue;
    }
    const mTokens = mk.split(' ').filter((t) => t.length >= 2);
    if (tokens.length === 0 || mTokens.length === 0) continue;
    const hit = tokens.filter((t) => mTokens.some((mt) => mt === t || mt.includes(t) || t.includes(mt))).length;
    const ratio = hit / Math.max(tokens.length, mTokens.length);
    if (ratio > bestScore) {
      bestScore = ratio;
      bestMat = mat;
    }
  }

  if (bestMat && bestScore >= 0.8) {
    return { material: bestMat, confidence: 'green', reason: 'Khớp rất sát danh mục' };
  }
  if (bestMat && bestScore >= 0.45) {
    return { material: bestMat, confidence: 'yellow', reason: 'Gợi ý gần đúng — cần xác nhận' };
  }
  return { confidence: 'red', reason: 'Mặt hàng mới — chọn vật tư hoặc tạo mới' };
}

export function buildBillReconciliationPreview(params: {
  scanned: BillScannedResult;
  materials: Material[];
  aliases: MaterialAlias[];
  fallbackDateISO: string;
}): BillReconciliationPreview {
  const lines: BillPreviewLine[] = params.scanned.items.map((it, idx) => {
    const m = matchRawBillItemToMaterial(it.rawName, params.materials, params.aliases);
    return {
      ...it,
      lineKey: `bill-line-${idx}`,
      matchedMaterialId: m.material?.id,
      matchConfidence: it.uncertain && m.confidence === 'green' ? 'yellow' : m.confidence,
      matchReason: it.uncertain ? `${m.reason} (chữ mờ)` : m.reason,
      createNewMaterialName: m.material ? undefined : it.rawName,
      createNewMaterialGroup: 'phu_kien',
    };
  });

  const computedLinesTotal = lines.reduce((s, l) => s + l.quantity * l.unitCost, 0);
  const billTotal = params.scanned.billTotal || computedLinesTotal;
  const totalDiff = computedLinesTotal - billTotal;

  return {
    supplier: params.scanned.supplier || '',
    dateISO: params.scanned.dateISO || params.fallbackDateISO,
    billTotal,
    computedLinesTotal,
    totalDiff,
    totalsMatch: Math.abs(totalDiff) <= 1000,
    note: params.scanned.note || '',
    lines,
    uncertainFields: params.scanned.uncertainFields,
  };
}

// =========================================================================
// 3. MACHINE LABEL / FILTER CARTRIDGE SCANNER (CHỤP TEM MÁY / LÕI LỌC)
// =========================================================================

export interface MachineLabelScanResult {
  subject: 'machine_label' | 'filter_core';
  brand?: string;
  model?: string;
  machineType?: MachineType;
  coreCount?: number;
  manufactureDate?: string; // YYYY-MM-DD hoặc YYYY-MM hoặc YYYY
  filterName?: string;
  filterGroup?: Material['group'];
  notes?: string;
  matchedPresetModel?: string;
  matchedProductId?: string;
  matchedMaterialId?: string;
  uncertainFields: string[];
}

export const MACHINE_LABEL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    subject: { type: 'STRING', enum: ['machine_label', 'filter_core'] },
    brand: { type: 'STRING' },
    model: { type: 'STRING' },
    machineType: {
      type: 'STRING',
      enum: ['ro_de_gam', 'ro_co_tu', 'nong_nguoi', 'nong_lanh', 'ion_kiem', 'nano_uf', 'loc_tong', 'khac'],
    },
    coreCount: { type: 'NUMBER' },
    manufactureDate: { type: 'STRING' },
    filterName: { type: 'STRING' },
    filterGroup: { type: 'STRING', enum: ['loi_tho', 'loi_ro', 'cum_chuc_nang', 'phu_kien', 'may'] },
    notes: { type: 'STRING' },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['subject'],
};

export function validateAndEnrichMachineLabelJSON(
  raw: unknown,
  context: { machineProducts: MachineProduct[]; materials: Material[]; aliases: MaterialAlias[] }
): MachineLabelScanResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON nhận diện tem máy / lõi lọc không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const subject: 'machine_label' | 'filter_core' =
    obj.subject === 'filter_core' ? 'filter_core' : 'machine_label';

  let brand = typeof obj.brand === 'string' && obj.brand.trim() ? obj.brand.trim() : undefined;
  let model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : undefined;
  let machineType = typeof obj.machineType === 'string' ? (obj.machineType as MachineType) : undefined;
  let coreCount =
    typeof obj.coreCount === 'number' && obj.coreCount >= 1 && obj.coreCount <= 20
      ? Math.round(obj.coreCount)
      : undefined;

  let matchedPresetModel: string | undefined;
  let matchedProductId: string | undefined;
  let matchedMaterialId: string | undefined;

  if (model) {
    const preset = findMachineModelPreset(model);
    if (preset) {
      matchedPresetModel = preset.model;
      model = preset.model;
      brand = brand || preset.brand;
      machineType = machineType || preset.machineType;
      coreCount = coreCount ?? preset.coreCount;
    }
    const mk = normalizeModelKey(model);
    const prod = context.machineProducts.find(
      (p) => !p.deleted && normalizeModelKey(p.model) === mk
    );
    if (prod) {
      matchedProductId = prod.id;
      brand = brand || prod.brand;
      machineType = machineType || prod.machineType;
      coreCount = coreCount ?? prod.coreCount;
    }
  }

  const filterName =
    typeof obj.filterName === 'string' && obj.filterName.trim() ? obj.filterName.trim() : undefined;
  if (subject === 'filter_core' || filterName) {
    const q = [brand, filterName, model].filter(Boolean).join(' ');
    const matMatch = matchRawBillItemToMaterial(q, context.materials, context.aliases);
    if (matMatch.material && matMatch.confidence !== 'red') {
      matchedMaterialId = matMatch.material.id;
    }
  }

  return {
    subject,
    brand,
    model,
    machineType,
    coreCount,
    manufactureDate:
      typeof obj.manufactureDate === 'string' && obj.manufactureDate.trim()
        ? obj.manufactureDate.trim()
        : undefined,
    filterName,
    filterGroup: typeof obj.filterGroup === 'string' ? (obj.filterGroup as Material['group']) : undefined,
    notes: typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : undefined,
    matchedPresetModel,
    matchedProductId,
    matchedMaterialId,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 4. MESSAGE REWRITE (AI VIẾT LẠI TIN TRONG NHẮN 2 CHẠM)
// =========================================================================

export type MessageRewriteStyle =
  | 'lich_su_hon'
  | 'ngan_hon'
  | 'nhac_lan_2'
  | 'xin_loi_doi_lich'
  | 'cho_chu_nha'
  | 'cho_khach_thue';

export const MESSAGE_REWRITE_STYLE_LABELS: Record<MessageRewriteStyle, string> = {
  lich_su_hon: 'Lịch sự hơn',
  ngan_hon: 'Ngắn gọn hơn',
  nhac_lan_2: 'Nhắc lần 2',
  xin_loi_doi_lich: 'Xin lỗi dời lịch',
  cho_chu_nha: 'Cho Chủ nhà',
  cho_khach_thue: 'Cho Khách thuê',
};

export interface MessageRewriteResult {
  rewrittenMessage: string;
  explanation?: string;
}

export const MESSAGE_REWRITE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    rewrittenMessage: { type: 'STRING' },
    explanation: { type: 'STRING' },
  },
  required: ['rewrittenMessage'],
};

export function validateMessageRewriteJSON(raw: unknown): MessageRewriteResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON viết lại tin nhắn không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const rewrittenMessage = String(obj.rewrittenMessage || '').trim();
  if (!rewrittenMessage) {
    throw new Error('AI không trả về nội dung tin nhắn viết lại.');
  }
  return {
    rewrittenMessage,
    explanation: typeof obj.explanation === 'string' ? obj.explanation.trim() : undefined,
  };
}

// =========================================================================
// 5. CUSTOMER CHAT READER (ĐỌC TIN KHÁCH ZALO / ẢNH CHAT → GỢI Ý HÀNH ĐỘNG & TRẢ LỜI)
// =========================================================================

export type CustomerChatIntent =
  | 'hen_lich'
  | 'bao_hong'
  | 'hoi_gia'
  | 'hoi_mua_may'
  | 'khac';

export interface CustomerChatReplySuggestion {
  label: string;
  text: string;
  /** Các mức giá trong câu trả lời không khớp bảng giá/Máy bán (tô vàng cảnh báo!) */
  unverifiedPrices: number[];
  /** Chặng 7B.4 (C1): các SĐT / tên khách khác đã bị hậu kiểm tự lọc khỏi câu trả lời */
  removedPrivacyItems?: string[];
}

export interface CustomerChatAnalysisResult {
  summary: string;
  intent: CustomerChatIntent;
  customerName?: string;
  phone?: string;
  project?: string;
  unitCode?: string;
  requestedDateISO?: string;
  requestedTimeHHmm?: string;
  requestedService?: ServiceType;
  matchedContactId?: string;
  matchedApartmentId?: string;
  matchedLabel?: string;
  replies: CustomerChatReplySuggestion[];
  uncertainFields: string[];
}

export const CUSTOMER_CHAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    intent: {
      type: 'STRING',
      enum: ['hen_lich', 'bao_hong', 'hoi_gia', 'hoi_mua_may', 'khac'],
    },
    customerName: { type: 'STRING' },
    phone: { type: 'STRING' },
    project: { type: 'STRING' },
    unitCode: { type: 'STRING' },
    requestedDateISO: { type: 'STRING' },
    requestedTimeHHmm: { type: 'STRING' },
    requestedService: {
      type: 'STRING',
      enum: ['thay_loi', 'sua_chua', 'lap_dat', 'tu_van', 'bao_hanh'],
    },
    replies: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING' },
          text: { type: 'STRING' },
        },
        required: ['label', 'text'],
      },
    },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'intent', 'replies'],
};

/** Trích xuất mọi số tiền VNĐ (>= 20.000đ) xuất hiện trong 1 đoạn tin nhắn trả lời */
export function extractPricesMentionedInReply(text: string): number[] {
  const found = new Set<number>();
  // Dạng 300.000đ, 5.500.000 đ, 1,800,000đ
  const formattedRe = /\b(\d{1,3}(?:[.,]\d{3})+)\s*(?:đ|d|vnd|₫)?\b/gi;
  let m: RegExpExecArray | null;
  while ((m = formattedRe.exec(text)) !== null) {
    const v = Number(m[1].replace(/[.,]/g, ''));
    if (v >= 20_000 && v <= 200_000_000) found.add(v);
  }
  // Dạng 300k, 450 nghìn, 5,5 triệu
  const unitRe = /\b(\d+(?:[.,]\d+)?\s*(?:triệu|trieu|tr|nghìn|nghin|ngàn|ngan|k))\b/gi;
  while ((m = unitRe.exec(text)) !== null) {
    const v = parseVietnameseMoney(m[1]);
    if (v && v >= 20_000 && v <= 200_000_000) found.add(v);
  }
  return Array.from(found);
}

/** Kiểm tra mọi giá tiền trong câu trả lời AI so với giá thật trong bảng giá / gói / Máy bán (chống bịa giá!) */
export function findUnverifiedPricesInReply(
  replyText: string,
  catalog: {
    materials: Material[];
    packages: ServicePackage[];
    machineProducts: MachineProduct[];
  }
): number[] {
  const allowed = new Set<number>();
  for (const p of catalog.packages) {
    if (!p.deleted && p.price > 0) allowed.add(p.price);
  }
  for (const m of catalog.materials) {
    if (!m.deleted) {
      if (m.refPrice > 0) allowed.add(m.refPrice);
    }
  }
  for (const mp of catalog.machineProducts) {
    if (!mp.deleted) {
      if (mp.sellingPrice > 0) allowed.add(mp.sellingPrice);
      if (mp.webPrice && mp.webPrice > 0) allowed.add(mp.webPrice);
      if (mp.listPrice && mp.listPrice > 0) allowed.add(mp.listPrice);
    }
  }
  // Nếu bảng giá chưa có giá nào -> không báo sai giả
  if (allowed.size === 0) return [];

  const mentioned = extractPricesMentionedInReply(replyText);
  return mentioned.filter((val) => !allowed.has(val));
}

/** Khớp khách / căn hộ có sẵn từ SĐT, mã căn hoặc tên */
export function matchCustomerFromChat(params: {
  phone?: string;
  unitCode?: string;
  project?: string;
  customerName?: string;
  contacts: Contact[];
  apartments: Apartment[];
}): { contact?: Contact; apartment?: Apartment } {
  const activeContacts = params.contacts.filter((c) => !c.deleted);
  const activeApts = params.apartments.filter((a) => !a.deleted);

  let matchedContact: Contact | undefined;
  let matchedApt: Apartment | undefined;

  // 1. Ưu tiên khớp SĐT chính xác
  const cleanPhone = normalizePhoneVN(params.phone);
  if (cleanPhone.length >= 9) {
    matchedContact = activeContacts.find((c) => normalizePhoneVN(c.phone) === cleanPhone);
  }

  // 2. Khớp mã căn chuẩn hóa
  if (params.unitCode?.trim()) {
    const compactQ = params.unitCode.toUpperCase().replace(/[\s\-_.]+/g, '');
    const projQ = stripVietnameseAccents(params.project || '');
    const aptMatches = activeApts.filter((a) => {
      const aComp = (a.normalizedUnitCode || a.unitCode || '').toUpperCase().replace(/[\s\-_.]+/g, '');
      return aComp && aComp === compactQ;
    });
    matchedApt =
      (projQ
        ? aptMatches.find((a) => stripVietnameseAccents(a.project).includes(projQ))
        : undefined) ?? aptMatches[0];
  }

  // 3. Nếu đã tìm được căn mà chưa có contact -> lấy liên hệ chính của căn
  if (matchedApt && !matchedContact) {
    const cid =
      matchedApt.currentTenantContactId ||
      matchedApt.ownerContactId ||
      matchedApt.occupancyHistory?.[matchedApt.occupancyHistory.length - 1]?.contactId;
    if (cid) matchedContact = activeContacts.find((c) => c.id === cid);
  }

  // 4. Nếu đã có contact mà chưa có căn -> tìm căn gắn với contact đó
  if (matchedContact && !matchedApt) {
    matchedApt = activeApts.find(
      (a) =>
        a.ownerContactId === matchedContact!.id ||
        a.currentTenantContactId === matchedContact!.id ||
        a.occupancyHistory?.some((h) => h.contactId === matchedContact!.id)
    );
  }

  // 5. Cuối cùng khớp theo tên khách / tên Zalo (không dấu)
  if (!matchedContact && params.customerName?.trim()) {
    const nameQ = stripVietnameseAccents(params.customerName.trim());
    if (nameQ.length >= 2) {
      matchedContact = activeContacts.find((c) => {
        const cn = stripVietnameseAccents(c.name || '');
        const zn = stripVietnameseAccents(c.zaloName || '');
        return (cn && (cn === nameQ || cn.includes(nameQ))) || (zn && zn.includes(nameQ));
      });
      if (matchedContact && !matchedApt) {
        matchedApt = activeApts.find(
          (a) =>
            a.ownerContactId === matchedContact!.id ||
            a.currentTenantContactId === matchedContact!.id
        );
      }
    }
  }

  return { contact: matchedContact, apartment: matchedApt };
}

/**
 * Hậu kiểm câu trả lời gợi ý của AI Đọc tin khách (Chặng 7B.4 – C1):
 * - Gỡ mọi SĐT VN không thuộc chính người đang nhắn hoặc SĐT chủ shop.
 * - Gỡ mọi tên khách KHÁC có trong danh bạ (tránh rò thông tin khách khác sang tin nhắn trả lời).
 */
export function sanitizeCustomerChatReplyPrivacy(params: {
  text: string;
  allowedPhones: string[];
  forbiddenOtherNames: string[];
}): { cleaned: string; removedPrivacyItems: string[] } {
  let out = (params.text || '').trim();
  const removedPrivacyItems: string[] = [];
  const allowedPhones = new Set(
    params.allowedPhones.map((p) => normalizePhoneVN(p)).filter((p) => p.length >= 9)
  );

  // 1. Quét mọi SĐT VN 9–11 số: chỉ giữ lại SĐT của chính người đang nhắn hoặc chủ shop
  out = out.replace(/(?:\+84|0)(?:[\s.-]?\d){8,10}/g, (match) => {
    const norm = normalizePhoneVN(match);
    if (norm.length >= 9 && norm.length <= 11 && !allowedPhones.has(norm)) {
      removedPrivacyItems.push(`phone:${norm}`);
      return '';
    }
    return match;
  });

  // 2. Quét tên khách khác trong danh bạ (dài nhất trước, dùng biên chữ Unicode cho tiếng Việt)
  const uniqueNames = Array.from(
    new Set(
      params.forbiddenOtherNames
        .map((n) => n.trim())
        .filter((n) => n.length >= 4)
    )
  ).sort((a, b) => b.length - a.length);

  for (const name of uniqueNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped})(?=$|[^\\p{L}\\p{N}])`, 'giu');
    if (re.test(out)) {
      removedPrivacyItems.push(`customer:${name}`);
      out = out.replace(re, '$1khách hàng');
    }
  }

  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim();

  return { cleaned: out, removedPrivacyItems };
}

export function validateAndEnrichCustomerChatJSON(
  raw: unknown,
  context: {
    contacts: Contact[];
    apartments: Apartment[];
    materials: Material[];
    packages: ServicePackage[];
    machineProducts: MachineProduct[];
    shopPhone?: string;
  }
): CustomerChatAnalysisResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON phân tích tin nhắn khách không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const validIntents = new Set<CustomerChatIntent>([
    'hen_lich',
    'bao_hong',
    'hoi_gia',
    'hoi_mua_may',
    'khac',
  ]);
  const intent: CustomerChatIntent = validIntents.has(obj.intent as CustomerChatIntent)
    ? (obj.intent as CustomerChatIntent)
    : 'khac';

  const phoneClean = typeof obj.phone === 'string' ? normalizePhoneVN(obj.phone) : '';
  const unitCode = typeof obj.unitCode === 'string' && obj.unitCode.trim() ? obj.unitCode.trim() : undefined;
  const project = typeof obj.project === 'string' && obj.project.trim() ? obj.project.trim() : undefined;
  const customerName =
    typeof obj.customerName === 'string' && obj.customerName.trim()
      ? obj.customerName.trim()
      : undefined;

  const { contact, apartment } = matchCustomerFromChat({
    phone: phoneClean || undefined,
    unitCode,
    project,
    customerName,
    contacts: context.contacts,
    apartments: context.apartments,
  });

  const allowedPhones = [
    phoneClean,
    contact?.phone || '',
    context.shopPhone || '',
  ].filter(Boolean);

  const allowedNamesNorm = [
    customerName || '',
    contact?.name || '',
    contact?.zaloName || '',
  ]
    .map((n) => stripVietnameseAccents(n.trim()))
    .filter(Boolean);

  const forbiddenOtherNames: string[] = [];
  for (const c of context.contacts) {
    if (c.deleted) continue;
    if (contact && c.id === contact.id) continue;
    for (const candidate of [c.name, c.zaloName]) {
      const trimmed = (candidate || '').trim();
      if (trimmed.length < 4) continue;
      const norm = stripVietnameseAccents(trimmed);
      if (!norm) continue;
      // Không chặn nếu tên trùng hoặc nằm trong tên chính người đang nhắn
      if (allowedNamesNorm.some((a) => a === norm || a.includes(norm))) continue;
      forbiddenOtherNames.push(trimmed);
    }
  }

  const rawReplies = Array.isArray(obj.replies) ? obj.replies : [];
  const replies: CustomerChatReplySuggestion[] = rawReplies
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r) => {
      const rawText = String(r.text || '').trim();
      const sanitized = sanitizeCustomerChatReplyPrivacy({
        text: rawText,
        allowedPhones,
        forbiddenOtherNames,
      });
      const unverifiedPrices = findUnverifiedPricesInReply(sanitized.cleaned, {
        materials: context.materials,
        packages: context.packages,
        machineProducts: context.machineProducts,
      });
      return {
        label: String(r.label || 'Gợi ý trả lời').trim(),
        text: sanitized.cleaned,
        unverifiedPrices,
        removedPrivacyItems: sanitized.removedPrivacyItems,
      };
    })
    .filter((r) => Boolean(r.text))
    .slice(0, 3);

  const matchedParts = [
    apartment?.normalizedUnitCode || apartment?.unitCode,
    apartment?.project,
    contact?.name,
  ].filter(Boolean);

  return {
    summary: String(obj.summary || '').trim() || 'Tin nhắn từ khách hàng',
    intent,
    customerName: customerName || contact?.name,
    phone: (phoneClean.length >= 9 ? phoneClean : undefined) || contact?.phone,
    project: project || apartment?.project,
    unitCode: unitCode || apartment?.normalizedUnitCode || apartment?.unitCode,
    requestedDateISO:
      typeof obj.requestedDateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.requestedDateISO.trim())
        ? obj.requestedDateISO.trim()
        : undefined,
    requestedTimeHHmm:
      typeof obj.requestedTimeHHmm === 'string' && /^\d{1,2}:\d{2}$/.test(obj.requestedTimeHHmm.trim())
        ? obj.requestedTimeHHmm.trim().padStart(5, '0')
        : undefined,
    requestedService:
      typeof obj.requestedService === 'string' ? (obj.requestedService as ServiceType) : undefined,
    matchedContactId: contact?.id,
    matchedApartmentId: apartment?.id,
    matchedLabel: matchedParts.length > 0 ? matchedParts.join(' • ') : undefined,
    replies,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 6. BANK TRANSFER SCREENSHOT READER (CHẶNG 6B #3 - ĐỌC ẢNH CHUYỂN KHOẢN)
// =========================================================================

export interface BankTransferScanResult {
  amount: number;
  content?: string;
  transferDateISO?: string;
  transferTimeHHmm?: string;
  senderName?: string;
  bankName?: string;
  referenceCode?: string;
  uncertainFields: string[];
}

export const BANK_TRANSFER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    amount: { type: 'NUMBER' },
    content: { type: 'STRING' },
    transferDateISO: { type: 'STRING' },
    transferTimeHHmm: { type: 'STRING' },
    senderName: { type: 'STRING' },
    bankName: { type: 'STRING' },
    referenceCode: { type: 'STRING' },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['amount'],
};

export function validateBankTransferJSON(raw: unknown): BankTransferScanResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON ảnh chuyển khoản không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const amount =
    typeof obj.amount === 'number' && obj.amount > 0
      ? Math.round(obj.amount)
      : parseVietnameseMoney(String(obj.amount ?? '')) ?? 0;

  if (amount <= 0) {
    throw new Error('AI không đọc được số tiền trên ảnh chuyển khoản (ảnh có thể mờ).');
  }

  const transferDateISO =
    typeof obj.transferDateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.transferDateISO.trim())
      ? obj.transferDateISO.trim()
      : undefined;
  const transferTimeHHmm =
    typeof obj.transferTimeHHmm === 'string' && /^\d{1,2}:\d{2}$/.test(obj.transferTimeHHmm.trim())
      ? obj.transferTimeHHmm.trim().padStart(5, '0')
      : undefined;

  return {
    amount,
    content: typeof obj.content === 'string' && obj.content.trim() ? obj.content.trim() : undefined,
    transferDateISO,
    transferTimeHHmm,
    senderName:
      typeof obj.senderName === 'string' && obj.senderName.trim() ? obj.senderName.trim() : undefined,
    bankName: typeof obj.bankName === 'string' && obj.bankName.trim() ? obj.bankName.trim() : undefined,
    referenceCode:
      typeof obj.referenceCode === 'string' && obj.referenceCode.trim()
        ? obj.referenceCode.trim()
        : undefined,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 7. TDS METER READER (CHẶNG 6B #5 - ĐỌC CHỈ SỐ BÚT ĐO TDS TỪ ẢNH)
// =========================================================================

export interface TdsPhotoScanResult {
  tdsIn?: number;
  tdsOut?: number;
  singleReading?: number;
  notes?: string;
  uncertainFields: string[];
}

export const TDS_READER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    tdsIn: { type: 'NUMBER' },
    tdsOut: { type: 'NUMBER' },
    singleReading: { type: 'NUMBER' },
    notes: { type: 'STRING' },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

export function validateTdsPhotoJSON(raw: unknown): TdsPhotoScanResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON đọc bút TDS không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const parsePpm = (v: unknown): number | undefined => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 5000) return undefined;
    return Math.round(n);
  };
  const tdsIn = parsePpm(obj.tdsIn);
  const tdsOut = parsePpm(obj.tdsOut);
  const singleReading = parsePpm(obj.singleReading);

  if (tdsIn === undefined && tdsOut === undefined && singleReading === undefined) {
    throw new Error('AI không đọc được con số nào trên màn hình bút TDS.');
  }

  return {
    tdsIn,
    tdsOut,
    singleReading,
    notes: typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : undefined,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 8. RECEIPT MACHINE HEALTH COMMENT (CHẶNG 6B #4 - NHẬN XÉT TRÊN PHIẾU)
// =========================================================================

export interface ReceiptCommentResult {
  comment: string;
}

export const RECEIPT_COMMENT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    comment: { type: 'STRING' },
  },
  required: ['comment'],
};

export function validateReceiptCommentJSON(raw: unknown): ReceiptCommentResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON nhận xét phiếu dịch vụ không hợp lệ.');
  }
  const comment = String((raw as Record<string, unknown>).comment || '').trim();
  if (!comment) throw new Error('AI không tạo được câu nhận xét tình trạng máy.');
  return { comment };
}

// =========================================================================
// 9. FAULT TROUBLESHOOTER (CHẶNG 6B #6 - CHẨN ĐOÁN SỰ CỐ & VẬT TƯ NÊN MANG)
// =========================================================================

export const COMMON_SYMPTOMS: string[] = [
  'Nước yếu / chảy nhỏ giọt',
  'Không ra nước tinh khiết',
  'Máy chạy liên tục không ngắt',
  'Rò rỉ nước',
  'Máy kêu to / rung mạnh',
  'Nước có mùi / vị lạ',
  'TDS nước ra cao',
  'Nước thải chảy nhiều / không ngắt',
  'Máy không chạy / mất nguồn',
  'Nóng / lạnh không hoạt động',
];

export interface TroubleshootCause {
  title: string;
  likelihood: 'cao' | 'trung_binh' | 'thap';
  checkSteps: string;
}

export interface TroubleshootRecommendedMaterial {
  materialId: string;
  materialName: string;
  onHandQty: number;
  reason?: string;
}

export interface TroubleshooterResult {
  disclaimer: string;
  summary: string;
  causes: TroubleshootCause[];
  recommendedMaterials: TroubleshootRecommendedMaterial[];
  uncertainFields: string[];
}

export const TROUBLESHOOTER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    causes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          likelihood: { type: 'STRING', enum: ['cao', 'trung_binh', 'thap'] },
          checkSteps: { type: 'STRING' },
        },
        required: ['title', 'checkSteps'],
      },
    },
    recommendedMaterials: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          materialId: { type: 'STRING' },
          materialName: { type: 'STRING' },
          reason: { type: 'STRING' },
        },
      },
    },
    uncertainFields: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'causes'],
};

/**
 * Kiểm tra & lọc kết quả Chẩn đoán sự cố:
 * TUYỆT ĐỐI CHỈ giữ lại các vật tư THỰC SỰ CÓ TRONG DANH MỤC APP (`materials`), gắn kèm tồn kho thực tế!
 */
export function validateAndFilterTroubleshooterJSON(
  raw: unknown,
  context: {
    materials: Material[];
    stockByMaterialId: Map<string, number>;
  }
): TroubleshooterResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON chẩn đoán sự cố không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const activeMats = context.materials.filter((m) => !m.deleted && m.active);
  const matById = new Map(activeMats.map((m) => [m.id, m]));

  const rawCauses = Array.isArray(obj.causes) ? obj.causes : [];
  const causes: TroubleshootCause[] = rawCauses
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => {
      const lk = c.likelihood === 'cao' || c.likelihood === 'thap' ? c.likelihood : 'trung_binh';
      return {
        title: String(c.title || '').trim(),
        likelihood: lk as 'cao' | 'trung_binh' | 'thap',
        checkSteps: String(c.checkSteps || '').trim(),
      };
    })
    .filter((c) => Boolean(c.title))
    .slice(0, 3);

  if (causes.length === 0) {
    throw new Error('AI không trả về nguyên nhân chẩn đoán nào.');
  }

  const rawMats = Array.isArray(obj.recommendedMaterials) ? obj.recommendedMaterials : [];
  const seenIds = new Set<string>();
  const recommendedMaterials: TroubleshootRecommendedMaterial[] = [];

  for (const rm of rawMats) {
    if (!rm || typeof rm !== 'object') continue;
    const rec = rm as Record<string, unknown>;
    const rawId = typeof rec.materialId === 'string' ? rec.materialId.trim() : '';
    const rawName = typeof rec.materialName === 'string' ? rec.materialName.trim() : '';

    // 1. Ưu tiên khớp chính xác ID trong danh mục app
    let matched: Material | undefined = rawId ? matById.get(rawId) : undefined;
    // 2. Nếu AI chỉ trả tên -> khớp chính xác tên vật tư chuẩn hóa trong danh mục (KHÔNG nhận vật tư bịa ngoài danh mục!)
    if (!matched && rawName) {
      const qk = normalizeAliasKey(rawName);
      matched = activeMats.find((m) => normalizeAliasKey(m.name) === qk);
    }
    if (!matched || seenIds.has(matched.id)) continue;

    seenIds.add(matched.id);
    recommendedMaterials.push({
      materialId: matched.id,
      materialName: matched.name,
      onHandQty: context.stockByMaterialId.get(matched.id) ?? 0,
      reason: typeof rec.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : undefined,
    });
  }

  return {
    disclaimer: 'Lưu ý: Đây chỉ là gợi ý tham khảo từ AI — kỹ thuật kiểm tra thực tế tại máy trước khi thay thế.',
    summary: String(obj.summary || '').trim() || 'Gợi ý nguyên nhân & kiểm tra sự cố',
    causes,
    recommendedMaterials,
    uncertainFields: Array.isArray(obj.uncertainFields)
      ? obj.uncertainFields.map((x) => String(x))
      : [],
  };
}

// =========================================================================
// 10. STAGE 6C SCHEMAS & VALIDATORS (BẢN TIN SÁNG, CHĂM SÓC, PHÂN LOẠI, HỎI SỐ LIỆU, HỎI SỔ TAY, NHẬN XÉT BÁO CÁO)
// =========================================================================

export const MORNING_PRIORITY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    priorityMessage: { type: 'STRING' },
  },
  required: ['priorityMessage'],
};

export function validateMorningPriorityJSON(raw: unknown): { priorityMessage: string } {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON bản tin sáng không hợp lệ.');
  }
  const msg = String((raw as Record<string, unknown>).priorityMessage || '').trim();
  if (!msg) throw new Error('AI không trả về câu ưu tiên hôm nay.');
  return { priorityMessage: msg };
}

export const CARE_MESSAGE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    message: { type: 'STRING' },
  },
  required: ['message'],
};

export function validateCareMessageJSON(raw: unknown): { message: string } {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON soạn tin chăm sóc không hợp lệ.');
  }
  const msg = String((raw as Record<string, unknown>).message || '').trim();
  if (!msg) throw new Error('AI không tạo được nội dung tin nhắn chăm sóc.');
  return { message: msg };
}

export const CUSTOMER_TAG_BATCH_SCHEMA = {
  type: 'OBJECT',
  properties: {
    results: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          apartmentId: { type: 'STRING' },
          aiTags: {
            type: 'ARRAY',
            items: { type: 'STRING', enum: ['khach_so_gia', 'tiem_nang_mua_may'] },
          },
        },
        required: ['apartmentId', 'aiTags'],
      },
    },
  },
  required: ['results'],
};

export function validateCustomerTagBatchJSON(
  raw: unknown
): Array<{ apartmentId: string; aiTags: Array<'khach_so_gia' | 'tiem_nang_mua_may'> }> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON phân loại khách theo lô không hợp lệ.');
  }
  const arr = (raw as Record<string, unknown>).results;
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && r.apartmentId))
    .map((r) => ({
      apartmentId: String(r.apartmentId),
      aiTags: (Array.isArray(r.aiTags) ? r.aiTags : []).filter(
        (t): t is 'khach_so_gia' | 'tiem_nang_mua_may' =>
          t === 'khach_so_gia' || t === 'tiem_nang_mua_may'
      ),
    }));
}

export const STATS_VOICE_QUERY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    metric: {
      type: 'STRING',
      enum: [
        'profit_revenue_summary',
        'top_materials_used',
        'top_customers',
        'best_customer_source',
        'best_social_group',
        'unpaid_receivables',
        'machine_sales_count',
        'commission_owed',
        'unsupported',
      ],
    },
    periodType: {
      type: 'STRING',
      enum: [
        'this_month',
        'last_month',
        'specific_month',
        'this_quarter',
        'this_year',
        'specific_year',
        'all_time',
      ],
    },
    periodValue: { type: 'STRING' },
    unsupportedReason: { type: 'STRING' },
  },
  required: ['metric', 'periodType'],
};

export function validateStatsVoiceQueryJSON(raw: unknown): {
  metric:
    | 'profit_revenue_summary'
    | 'top_materials_used'
    | 'top_customers'
    | 'best_customer_source'
    | 'best_social_group'
    | 'unpaid_receivables'
    | 'machine_sales_count'
    | 'commission_owed'
    | 'unsupported';
  periodType:
    | 'this_month'
    | 'last_month'
    | 'specific_month'
    | 'this_quarter'
    | 'this_year'
    | 'specific_year'
    | 'all_time';
  periodValue?: string;
  unsupportedReason?: string;
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON truy vấn số liệu không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const validMetrics = new Set([
    'profit_revenue_summary',
    'top_materials_used',
    'top_customers',
    'best_customer_source',
    'best_social_group',
    'unpaid_receivables',
    'machine_sales_count',
    'commission_owed',
    'unsupported',
  ]);
  const validPeriods = new Set([
    'this_month',
    'last_month',
    'specific_month',
    'this_quarter',
    'this_year',
    'specific_year',
    'all_time',
  ]);
  const metric = validMetrics.has(String(obj.metric))
    ? (String(obj.metric) as ReturnType<typeof validateStatsVoiceQueryJSON>['metric'])
    : 'unsupported';
  const periodType = validPeriods.has(String(obj.periodType))
    ? (String(obj.periodType) as ReturnType<typeof validateStatsVoiceQueryJSON>['periodType'])
    : 'this_month';

  return {
    metric,
    periodType,
    periodValue:
      typeof obj.periodValue === 'string' && obj.periodValue.trim()
        ? obj.periodValue.trim()
        : undefined,
    unsupportedReason:
      typeof obj.unsupportedReason === 'string' && obj.unsupportedReason.trim()
        ? obj.unsupportedReason.trim()
        : undefined,
  };
}

export interface KnowledgeQaResult {
  found: boolean;
  answer: string;
  citedSourceKeys: string[];
}

export const KNOWLEDGE_QA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    found: { type: 'BOOLEAN' },
    answer: { type: 'STRING' },
    citedSourceKeys: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['found', 'answer', 'citedSourceKeys'],
};

/**
 * Kiểm tra kết quả Hỏi đáp Sổ tay & Kỹ thuật:
 * CHỈ giữ lại các `citedSourceKeys` thực sự tồn tại trong danh sách trích dẫn đã cung cấp cho AI (chống bịa nguồn!).
 */
export function validateKnowledgeQaJSON(
  raw: unknown,
  allowedSourceKeys: Set<string>
): KnowledgeQaResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON hỏi đáp sổ tay không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const rawCited = Array.isArray(obj.citedSourceKeys)
    ? obj.citedSourceKeys.map((x) => String(x)).filter((k) => allowedSourceKeys.has(k))
    : [];
  const found = Boolean(obj.found) && (rawCited.length > 0 || allowedSourceKeys.size > 0);
  const answer =
    String(obj.answer || '').trim() ||
    'Hiện chưa có dữ liệu về nội dung này trong Sổ tay, danh mục hoặc lịch sử căn hộ.';
  return {
    found,
    answer,
    citedSourceKeys: rawCited,
  };
}

export interface ReportCommentaryResult {
  summary: string;
  highlights: string[];
  actionItems: string[];
}

export const REPORT_COMMENTARY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    highlights: { type: 'ARRAY', items: { type: 'STRING' } },
    actionItems: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'highlights', 'actionItems'],
};

export function validateReportCommentaryJSON(raw: unknown): ReportCommentaryResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON nhận xét báo cáo không hợp lệ.');
  }
  const obj = raw as Record<string, unknown>;
  const summary = String(obj.summary || '').trim();
  if (!summary) throw new Error('AI không trả về tóm tắt nhận xét.');
  return {
    summary,
    highlights: Array.isArray(obj.highlights)
      ? obj.highlights.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
      : [],
    actionItems: Array.isArray(obj.actionItems)
      ? obj.actionItems.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
      : [],
  };
}
