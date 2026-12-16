import QRCode from 'qrcode';
import type {
  Apartment,
  AppSettings,
  Contact,
  CoreGroup,
  Job,
  JobPhoto,
  Machine,
} from '../types/models.ts';
import { DEFAULT_MATERIALS } from '../data/defaultCatalog.ts';
import { evaluateMachineCoreDue } from './dueEngine.ts';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  formatMoney,
  MACHINE_TYPE_LABELS,
  SERVICE_LABELS,
} from './format.ts';
import {
  canCreatePaymentQr,
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
  PAYMENT_STATUS_LABELS,
} from './paymentEngine.ts';
import {
  formatTdsAssessmentForReceipt,
  type ReceiptTdsLine,
} from './tdsEngine.ts';
import {
  buildDefaultTransferNote,
  buildVietQRPayload,
  isBankAccountConfigured,
} from './vietqr.ts';
import { normalizeInspectionFindings } from './inspectionFindingsHelper.ts';

export const RECEIPT_STORAGE_MAX_LONG_EDGE = 1600;
export const RECEIPT_STORAGE_MAX_BYTES = 300 * 1024; // 300KB

/** Tính kích thước thu gọn giữ nguyên tỷ lệ sao cho cạnh dài <= maxLongEdge (hàm thuần dễ test) */
export function computeTargetResizeDimensions(
  width: number,
  height: number,
  maxLongEdge = RECEIPT_STORAGE_MAX_LONG_EDGE
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longEdge = Math.max(w, h);
  if (longEdge <= maxLongEdge) return { width: w, height: h };
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export type ReceiptRecipientMode = 'chu_nha' | 'khach_thue' | 'ca_hai';

export interface InitialReceiptRecipientResolution {
  initialRecipient: ReceiptRecipientMode | null;
  requiresRecipientSelection: boolean;
  canDispatch: boolean;
  defaultHidePrice: boolean;
}

/**
 * Quyết định người nhận mặc định khi mở Phiếu dịch vụ (Chặng 7B.4 – C2):
 * - Căn CÓ khách thuê và khác chủ nhà -> chưa chọn (`null`), khóa nút Gửi/Chép cho tới khi chủ app tự chọn
 *   [Chủ nhà] hoặc [Khách thuê] để tránh vô tình gửi giá cho khách thuê.
 * - Căn chỉ có chủ nhà (hoặc không có khách thuê khác chủ) -> mặc định `'chu_nha'` như cũ, gửi được ngay.
 */
export function resolveInitialReceiptRecipient(params: {
  apartment?: Pick<Apartment, 'ownerContactId' | 'currentTenantContactId'>;
  ownerContact?: Pick<Contact, 'id'>;
  tenantContact?: Pick<Contact, 'id'>;
}): InitialReceiptRecipientResolution {
  const ownerId = params.ownerContact?.id || params.apartment?.ownerContactId;
  const tenantId = params.tenantContact?.id || params.apartment?.currentTenantContactId;
  const hasDistinctTenant = Boolean(tenantId && tenantId !== ownerId);

  if (hasDistinctTenant) {
    return {
      initialRecipient: null,
      requiresRecipientSelection: true,
      canDispatch: false,
      defaultHidePrice: false,
    };
  }
  return {
    initialRecipient: 'chu_nha',
    requiresRecipientSelection: false,
    canDispatch: true,
    defaultHidePrice: false,
  };
}

/**
 * Tính trạng thái người nhận + cờ Ẩn giá khi chủ app bấm chọn [Chủ nhà] / [Khách thuê] / [Cả hai] (Chặng 7B.4 – C2):
 * - Chọn Khách thuê -> tự động Ẩn giá (`hidePrice = true`).
 * - Chọn Chủ nhà hoặc Cả hai -> hiện giá (`hidePrice = false`).
 */
export function computeReceiptRecipientSelectionChange(
  mode: ReceiptRecipientMode
): { recipientMode: ReceiptRecipientMode; hidePrice: boolean } {
  return {
    recipientMode: mode,
    hidePrice: mode === 'khach_thue',
  };
}

export interface NextDueLine {
  coreGroup: CoreGroup;
  label: string;
  dueDateISO: string;
  dueDateVN: string;
  isEstimated: boolean;
}

/** Chuẩn hóa chuỗi để so khớp tên vật tư (không dấu, chữ thường, gọn khoảng trắng) */
function normalizeMaterialMatchText(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BARE_BRAND_TOKENS = new Set([
  'karofi',
  'kangaroo',
  'sunhouse',
  'mutoshi',
  'aqua',
  'hoa phat',
  'livotec',
  'ro',
  'may',
  'loi',
]);

const DISTINCTIVE_MATERIAL_TOKENS = [
  'filmtec',
  'filmtech',
  'purifim',
  'smax pro',
  'smax hp6 0',
  'smax hp6 2',
  'hp6 0',
  'hp6 2',
  'hp60',
  'hp62',
  't33',
  'hydrogen',
  'nano ag',
  'uf han quoc',
  'van ap cao',
  'van ap thap',
  'van dien tu',
  'van flow',
  'van 1 chieu',
  'van khoa',
  'van nguon',
  'vo mang ro',
  'voi inox',
  'binh ap',
  'bon nong',
  'cut giam',
  'co noi',
  'duo 1 2 3',
  'thuong 1 2 3',
  'duc 1 2 3',
  '5 6 7 8 9',
  '5 6 7 8',
  '5 9',
  '5 10',
];

function sentenceHasMoneyMention(sentence: string): boolean {
  const s = sentence || '';
  // Số kèm đơn vị tiền tệ (đ, ₫, vnđ, vnd, đồng)
  if (/\d[\d.,]*\s*(?:đ|₫|vnđ|vnd|đồng)(?![a-zà-ỹ0-9])/i.test(s)) return true;
  // Số kèm đơn vị tiền tiếng Việt (150k, 300 nghìn, 1,2 triệu, 2 lít, 1 củ)
  if (/\b\d+(?:[.,]\d+)?\s*(?:k|nghìn|nghin|ngàn|ngan|triệu|trieu|tr|củ|cu|lít|lit)(?![a-zà-ỹ0-9])/i.test(s)) {
    return true;
  }
  // Số có dấu phân cách hàng nghìn (vd 123.457, 300.000, 1,200,000)
  if (/\b\d{1,3}(?:[.,]\d{3})+\b/.test(s)) return true;
  // Từ khóa giá/tiền/vốn/lãi/hoa hồng đi kèm con số
  if (/(?:giá|tiền|phí|vốn|lãi|chi\s*phí|hoa\s*hồng|thu\s*khách)\s*[:=]?\s*\d/i.test(s)) return true;
  return false;
}

function splitSentencesPreserveNumbers(text: string): string[] {
  const sentences: string[] = [];
  let cur = '';
  const trimmed = (text || '').trim();
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\n' || ch === '\r') {
      if (cur.trim()) sentences.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
    if (ch === '.' || ch === '!' || ch === '?') {
      const prev = i > 0 ? trimmed[i - 1] : '';
      const next = i + 1 < trimmed.length ? trimmed[i + 1] : '';
      // Không tách dấu chấm nằm giữa 2 chữ số (vd 123.457đ, HP6.0)
      const isDotBetweenDigits = ch === '.' && /\d/.test(prev) && /\d/.test(next);
      if (!isDotBetweenDigits && (!next || /\s/.test(next))) {
        if (cur.trim()) sentences.push(cur.trim());
        cur = '';
      }
    }
  }
  if (cur.trim()) sentences.push(cur.trim());
  return sentences;
}

/**
 * Hậu kiểm nhận xét AI trên Phiếu dịch vụ (Chặng 6D.1):
 * - Bỏ câu có chứa số tiền / giá cả.
 * - Bỏ câu có nhắc tên vật tư KHÔNG có trong danh sách vật tư đã lưu của việc.
 * - Giữ tối đa 2 câu sạch về tình trạng máy.
 */
export function sanitizeReceiptAiComment(
  comment: string | undefined,
  options?: {
    jobItemNames?: string[];
    catalogMaterialNames?: string[];
  }
): string {
  const raw = (comment || '').trim();
  if (!raw) return '';

  const allowedNorms = (options?.jobItemNames ?? [])
    .map(normalizeMaterialMatchText)
    .filter(Boolean);

  const isCoveredByJob = (needle: string): boolean => {
    if (!needle) return false;
    return allowedNorms.some((a) => a.includes(needle) || needle.includes(a));
  };

  // Gom toàn bộ tên vật tư từ danh mục thật + mặc định để phát hiện vật tư AI bịa / không có trong việc
  const allCatalogNames = Array.from(
    new Set([
      ...DEFAULT_MATERIALS.map((m) => m.name),
      ...(options?.catalogMaterialNames ?? []),
    ])
  );

  const forbiddenPhrases = new Set<string>();
  for (const name of allCatalogNames) {
    const norm = normalizeMaterialMatchText(name);
    if (!norm || norm.length < 4 || BARE_BRAND_TOKENS.has(norm)) continue;
    if (isCoveredByJob(norm)) continue;
    forbiddenPhrases.add(norm);
    // Thêm biến thể bỏ tiền tố chung ("loi ", "bo ", "cum ", "mang ") nếu vẫn đủ đặc trưng
    const stripped = norm.replace(/^(?:loi|bo|cum|mang)\s+/, '').trim();
    if (stripped.length >= 4 && !BARE_BRAND_TOKENS.has(stripped) && !isCoveredByJob(stripped)) {
      forbiddenPhrases.add(stripped);
    }
  }
  for (const tok of DISTINCTIVE_MATERIAL_TOKENS) {
    if (!isCoveredByJob(tok)) {
      forbiddenPhrases.add(tok);
    }
  }

  const sentences = splitSentencesPreserveNumbers(raw);
  const kept: string[] = [];

  for (const sent of sentences) {
    if (sentenceHasMoneyMention(sent)) continue;
    const normSent = ` ${normalizeMaterialMatchText(sent)} `;
    let mentionsWrongMaterial = false;
    for (const phrase of forbiddenPhrases) {
      if (normSent.includes(` ${phrase} `)) {
        mentionsWrongMaterial = true;
        break;
      }
    }
    if (mentionsWrongMaterial) continue;
    kept.push(sent);
    if (kept.length >= 2) break;
  }

  return kept.join(' ').trim();
}

export interface ServiceReceiptModel {
  shopName: string;
  shopPhone: string;
  shopArea: string;
  jobDateISO: string;
  jobDateVN: string;
  apartmentLabel: string;
  projectLabel: string;
  customerLabel: string;
  recipientMode: ReceiptRecipientMode;
  machineLabel: string;
  serviceLabel: string;
  /** Kết quả kiểm tra đã xác nhận tại máy (Chặng 6F — chỉ có khi >= 1 dòng) */
  inspectionFindings?: string[];
  replacedItems: Array<{ name: string; quantity: number; priceText?: string }>;
  replacedCoreLabels: string[];
  nextDueLines: NextDueLine[];
  warrantyText: string;
  hidePrice: boolean;
  totalAmount?: number;
  paidAmount?: number;
  remainingAmount?: number;
  paymentStatusLabel?: string;
  vietQrPayload?: string;
  vietQrTransferNote?: string;
  bankSummary?: string;
  /** 3 ô đo TDS theo đúng thứ tự (Nước cấp -> Nước sau lõi RO -> Nước sau cụm lõi chức năng), bỏ qua ô trống */
  tdsLines: ReceiptTdsLine[];
  tdsNeedsRoCheck?: boolean;
  tdsFunctionalTooLow?: boolean;
  tdsFunctionalAbnormal?: boolean;
  tdsFunctionalNote?: string;
  tdsFunctionalCustomerNote?: string;
  tdsAssessmentSummary?: string;
  aiComment?: string;
  notes?: string;
}

/**
 * Xây dựng dữ liệu Phiếu dịch vụ gửi khách / chủ nhà (hàm thuần — dễ test 100%).
 * - Ngày thay dự kiến lần sau lấy TRỰC TIẾP từ `dueEngine.evaluateMachineCoreDue`.
 * - Khi `hidePrice = true` (gửi khách thuê mà chủ nhà trả tiền): ẩn toàn bộ đơn giá, tổng tiền, trạng thái thu tiền & QR thanh toán!
 */
export function buildServiceReceiptModel(params: {
  job: Job;
  apartment?: Apartment;
  machine?: Machine;
  ownerContact?: Contact;
  tenantContact?: Contact;
  fallbackContact?: Contact;
  allJobs: Job[];
  settings: AppSettings;
  recipientMode: ReceiptRecipientMode;
  hidePrice: boolean;
  aiComment?: string;
  /** Danh sách tên vật tư trong danh mục hiện có để hậu kiểm câu AI không nhắc nhầm vật tư khác */
  catalogMaterialNames?: string[];
  todayISO?: string;
}): ServiceReceiptModel {
  const { job, apartment, machine, settings, recipientMode, hidePrice } = params;
  const bp = settings.businessProfile;
  const jobDateISO = job.executionDate || job.scheduledDate || job.contactDate || params.todayISO || '';
  const evalToday = params.todayISO || jobDateISO || new Date().toISOString().slice(0, 10);

  // Xác định tên khách hiển thị theo người nhận
  const recipientNames: string[] = [];
  if (recipientMode === 'chu_nha' && params.ownerContact?.name) {
    recipientNames.push(`Chủ nhà: ${params.ownerContact.name}`);
  } else if (recipientMode === 'khach_thue' && params.tenantContact?.name) {
    recipientNames.push(`Khách thuê: ${params.tenantContact.name}`);
  } else if (recipientMode === 'ca_hai') {
    if (params.ownerContact?.name) recipientNames.push(`Chủ nhà: ${params.ownerContact.name}`);
    if (params.tenantContact?.name) recipientNames.push(`Khách thuê: ${params.tenantContact.name}`);
  }
  if (recipientNames.length === 0 && params.fallbackContact?.name) {
    recipientNames.push(params.fallbackContact.name);
  }

  const apartmentLabel =
    apartment?.normalizedUnitCode || apartment?.unitCode || apartment?.detailAddress || 'Tại nhà khách';
  const projectLabel = apartment?.project || '';

  const machineParts = [
    machine?.brand,
    machine?.model,
    machine?.machineType ? MACHINE_TYPE_LABELS[machine.machineType] : '',
  ].filter(Boolean);
  const machineLabel = machineParts.length > 0 ? machineParts.join(' • ') : 'Máy lọc nước';

  const serviceLabel =
    (job.serviceTypes ?? []).map((s) => SERVICE_LABELS[s] || s).join(', ') || 'Bảo trì máy lọc nước';

  const inspectionFindings = normalizeInspectionFindings(job.inspectionFindings);

  const replacedCoreLabels = (job.coreGroupsReplaced ?? []).map((cg) => CORE_GROUP_LABELS[cg] || cg);

  // Danh sách vật tư CHỈ lấy từ vật tư đã lưu trong việc đó; TUYỆT ĐỐI không in đơn giá nhập/refPrice từng món
  const replacedItems = (job.items ?? []).map((it) => ({
    name: it.name,
    quantity: Math.max(1, it.quantity || 1),
    priceText: undefined as string | undefined,
  }));

  // Tính ngày thay dự kiến lần sau từ dueEngine (đảm bảo bao gồm chính job hiện tại!)
  const nextDueLines: NextDueLine[] = [];
  if (machine) {
    const jobsWithCurrent = params.allJobs.some((j) => j.id === job.id)
      ? params.allJobs
      : [...params.allJobs, job];
    const machineJobs = jobsWithCurrent.filter((j) => !j.deleted && j.machineId === machine.id);
    const groups: CoreGroup[] = ['loi_tho', 'cum_chuc_nang', 'loi_ro'];
    for (const cg of groups) {
      const ev = evaluateMachineCoreDue({
        machine,
        coreGroup: cg,
        machineJobs,
        settings,
        today: evalToday,
      });
      if (ev.dueDate) {
        nextDueLines.push({
          coreGroup: cg,
          label: CORE_GROUP_LABELS[cg],
          dueDateISO: ev.dueDate,
          dueDateVN: formatDateVN(ev.dueDate),
          isEstimated: ev.isEstimated,
        });
      }
    }
  }

  const totalAmount = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  const paidAmount = getJobPaidAmount(job);
  const remainingAmount = getJobRemainingDebt(job);
  const paymentStatus = getEffectivePaymentStatus(job);

  const tdsAssessment = formatTdsAssessmentForReceipt({
    job,
    allJobs: params.allJobs,
    settings,
  });

  let vietQrPayload: string | undefined;
  let vietQrTransferNote: string | undefined;
  let bankSummary: string | undefined;

  // Việc 0đ hoặc đã thu đủ hoặc ẩn giá -> TUYỆT ĐỐI không tạo QR thanh toán
  if (!hidePrice && canCreatePaymentQr(job) && remainingAmount > 0 && isBankAccountConfigured(settings.bankAccount)) {
    const bank = settings.bankAccount!;
    vietQrTransferNote = buildDefaultTransferNote({
      unitCode: apartment?.normalizedUnitCode || apartment?.unitCode,
      project: apartment?.project,
      dateISO: jobDateISO,
    });
    vietQrPayload = buildVietQRPayload({
      bankBin: bank.bankBin,
      accountNumber: bank.accountNumber,
      amount: remainingAmount,
      description: vietQrTransferNote,
    });
    bankSummary = `${bank.bankName} • ${bank.accountNumber} • ${(bank.accountName || '').toUpperCase()}`;
  }

  return {
    shopName: bp?.displayName?.trim() || 'Dịch vụ Máy Lọc Nước',
    shopPhone: bp?.phone?.trim() || '',
    shopArea: bp?.serviceArea?.trim() || '',
    jobDateISO,
    jobDateVN: formatDateVN(jobDateISO),
    apartmentLabel,
    projectLabel,
    customerLabel: recipientNames.join(' | ') || 'Quý khách',
    recipientMode,
    machineLabel,
    serviceLabel,
    ...(inspectionFindings.length > 0 ? { inspectionFindings } : {}),
    replacedItems,
    replacedCoreLabels,
    nextDueLines,
    warrantyText:
      job.warrantyText?.trim() ||
      'Bảo hành kỹ thuật lắp đặt & rò rỉ nước 30 ngày tại nhà.',
    hidePrice,
    ...(!hidePrice
      ? {
          totalAmount,
          paidAmount,
          remainingAmount,
          paymentStatusLabel: PAYMENT_STATUS_LABELS[paymentStatus],
          vietQrPayload,
          vietQrTransferNote,
          bankSummary,
        }
      : {}),
    tdsLines: tdsAssessment.lines,
    tdsNeedsRoCheck: tdsAssessment.needsRoCheck,
    tdsFunctionalTooLow: tdsAssessment.functionalTooLow,
    tdsFunctionalAbnormal: tdsAssessment.functionalAbnormal,
    tdsFunctionalNote: tdsAssessment.functionalNote,
    tdsFunctionalCustomerNote: tdsAssessment.functionalCustomerNote,
    tdsAssessmentSummary: tdsAssessment.summaryLine,
    aiComment:
      sanitizeReceiptAiComment(params.aiComment, {
        jobItemNames: replacedItems.map((i) => i.name),
        catalogMaterialNames: params.catalogMaterialNames,
      }) || undefined,
    notes: undefined,
  };
}

/** Tạo văn bản tóm tắt Phiếu dịch vụ để Copy + mở Zalo bằng zalo.ts */
export function buildServiceReceiptSummaryText(model: ServiceReceiptModel): string {
  const lines: string[] = [];
  lines.push(`PHIẾU DỊCH VỤ MÁY LỌC NƯỚC — ${model.shopName}`);
  lines.push(`- Căn hộ: ${model.apartmentLabel}${model.projectLabel ? ` (${model.projectLabel})` : ''}`);
  lines.push(`- Ngày làm: ${model.jobDateVN}`);
  lines.push(`- Máy: ${model.machineLabel}`);
  if (model.inspectionFindings && model.inspectionFindings.length > 0) {
    lines.push('- Kết quả kiểm tra:');
    for (const finding of model.inspectionFindings) {
      lines.push(`  • ${finding}`);
    }
  }
  if (model.replacedItems.length > 0) {
    lines.push(
      `- Đã thay: ${model.replacedItems.map((i) => `${i.name} x${i.quantity}`).join(', ')}`
    );
  } else if (model.replacedCoreLabels.length > 0) {
    lines.push(`- Nhóm lõi: ${model.replacedCoreLabels.join(', ')}`);
  }
  if (model.tdsLines.length > 0) {
    lines.push('- Chỉ số TDS:');
    for (const tl of model.tdsLines) {
      lines.push(
        `  • ${tl.label}: ${tl.value} ppm${tl.isLegacyUncertain ? ' (dữ liệu cũ)' : ''}`
      );
    }
    if (model.tdsNeedsRoCheck) {
      lines.push('  • Lưu ý: Nên kiểm tra màng RO');
    }
    const customerFuncNote = model.tdsFunctionalCustomerNote || model.tdsFunctionalNote;
    if (customerFuncNote) {
      lines.push(`  • Lưu ý: ${customerFuncNote}`);
    }
  }
  if (model.nextDueLines.length > 0) {
    lines.push(
      `- Hạn thay dự kiến lần sau: ${model.nextDueLines
        .map((d) => `${d.label}: ${d.dueDateVN}${d.isEstimated ? ' (ước tính)' : ''}`)
        .join(' | ')}`
    );
  }
  if (model.aiComment) {
    lines.push(`- Tình trạng máy: ${model.aiComment}`);
  }
  if (!model.hidePrice && typeof model.totalAmount === 'number') {
    lines.push(`- Tổng tiền: ${formatMoney(model.totalAmount)} (${model.paymentStatusLabel})`);
    if (model.remainingAmount && model.remainingAmount > 0 && model.bankSummary) {
      lines.push(`- Còn cần thanh toán: ${formatMoney(model.remainingAmount)}`);
      lines.push(`- Chuyển khoản: ${model.bankSummary} (ND: ${model.vietQrTransferNote || ''})`);
    }
  }
  if (model.warrantyText) {
    lines.push(`- Bảo hành: ${model.warrantyText}`);
  }
  if (model.shopPhone) {
    lines.push(`Hotline/Zalo hỗ trợ: ${model.shopPhone}`);
  }
  return lines.join('\n');
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [''];
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

/**
 * Nén ảnh Phiếu dịch vụ để lưu vào `jobPhotos` (Chặng 6B.1 mục 9):
 * JPEG cạnh dài tối đa 1600px, tự điều chỉnh chất lượng để mục tiêu <= 300KB.
 */
async function compressReceiptCanvasForStorage(
  sourceCanvas: HTMLCanvasElement,
  options?: { maxLongEdge?: number; maxBytes?: number }
): Promise<{ blob: Blob; width: number; height: number }> {
  const maxLongEdge = options?.maxLongEdge ?? RECEIPT_STORAGE_MAX_LONG_EDGE;
  const maxBytes = options?.maxBytes ?? RECEIPT_STORAGE_MAX_BYTES;

  let { width, height } = computeTargetResizeDimensions(
    sourceCanvas.width,
    sourceCanvas.height,
    maxLongEdge
  );

  const canvasToJpegBlob = (c: HTMLCanvasElement, q: number): Promise<Blob> =>
    new Promise((resolve, reject) => {
      c.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Không nén được ảnh phiếu dịch vụ.'))),
        'image/jpeg',
        q
      );
    });

  let bestBlob: Blob | null = null;
  let bestW = width;
  let bestH = height;

  for (let pass = 0; pass < 3; pass++) {
    const workCanvas = document.createElement('canvas');
    workCanvas.width = width;
    workCanvas.height = height;
    const wCtx = workCanvas.getContext('2d')!;
    wCtx.fillStyle = '#ffffff';
    wCtx.fillRect(0, 0, width, height);
    wCtx.drawImage(sourceCanvas, 0, 0, width, height);

    for (const q of [0.8, 0.7, 0.6, 0.5, 0.42]) {
      const b = await canvasToJpegBlob(workCanvas, q);
      bestBlob = b;
      bestW = width;
      bestH = height;
      if (b.size <= maxBytes) {
        return { blob: b, width: bestW, height: bestH };
      }
    }

    // Nếu vẫn > 300KB (phiếu quá dài hoặc có ảnh trước/sau chi tiết) -> giảm kích thước 85%
    width = Math.max(480, Math.round(width * 0.85));
    height = Math.max(480, Math.round(height * 0.85));
  }

  return {
    blob: bestBlob!,
    width: bestW,
    height: bestH,
  };
}

/**
 * Vẽ 1 ẢNH Phiếu dịch vụ sắc nét ngay trên máy (100% offline).
 * - `blob` / `file`: bản nét để gửi trực tiếp qua Zalo.
 * - `storageBlob`: bản nén JPEG cạnh dài <= 1600px, mục tiêu <= 300KB để lưu vào `jobPhotos` (Chặng 6B.1).
 */
export async function renderServiceReceiptImageBlob(params: {
  model: ServiceReceiptModel;
  beforeAfterPhotos?: JobPhoto[];
}): Promise<{
  blob: Blob;
  file: File;
  storageBlob: Blob;
  storageWidth: number;
  storageHeight: number;
  dataUrl: string;
}> {
  const { model } = params;
  const photosWithBlob = (params.beforeAfterPhotos ?? [])
    .filter((p) => Boolean(p.blob))
    .slice(0, 2);

  const loadedImgs: Array<{ img: HTMLImageElement; label: string }> = [];
  for (const p of photosWithBlob) {
    if (!p.blob) continue;
    try {
      const img = await loadImageFromBlob(p.blob);
      loadedImgs.push({
        img,
        label: p.category === 'truoc' ? 'Trước khi làm' : p.category === 'sau' ? 'Sau khi làm' : 'Ảnh hiện trạng',
      });
    } catch {
      // Bỏ qua nếu ảnh lỗi
    }
  }

  let qrCanvas: HTMLCanvasElement | null = null;
  if (model.vietQrPayload) {
    qrCanvas = document.createElement('canvas');
    await QRCode.toCanvas(qrCanvas, model.vietQrPayload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' },
    });
  }

  const W = 820;
  const PAD = 38;
  const CONTENT_W = W - PAD * 2;

  // Ước lượng chiều cao động đủ rộng rồi cắt đúng chiều cao thực tế
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = W;
  tempCanvas.height = 2800;
  const ctx = tempCanvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ tạo ảnh phiếu dịch vụ.');

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, 2800);

  // Header xanh dương sang trọng
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(0, 0, W, 148);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.fillText('PHIẾU DỊCH VỤ MÁY LỌC NƯỚC', PAD, 58);

  ctx.font = 'bold 23px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#e0f2fe';
  ctx.fillText(
    [model.shopName, model.shopPhone].filter(Boolean).join('  •  '),
    PAD,
    98
  );
  if (model.shopArea) {
    ctx.font = '500 18px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#bae6fd';
    ctx.fillText(model.shopArea, PAD, 128);
  }

  let y = 178;

  const drawCard = (title: string, drawContent: (startY: number) => number, accentColor = '#0284c7') => {
    const cardTop = y;
    // Đo trước bằng cách vẽ lên vị trí thực rồi vẽ khung sau? Ta vẽ nội dung trên layer hoặc ước lượng đơn giản:
    // Vẽ thanh tiêu đề + nền thẻ sau khi biết chiều cao bằng cách dùng offscreen hoặc tính chính xác:
    const startY = cardTop + 48;
    // Lưu path: ta vẽ nền tạm rộng rồi vẽ lại viền? Tốt hơn: đo trước chiều cao hoặc vẽ với nền trắng cao tối đa rồi che bằng bg ở cuối!
    // Giải pháp sạch: vẽ nền thẻ trước với padding tính chính xác nhờ 2 pass (đơn giản dùng drawCard đơn khối).
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(PAD, cardTop, CONTENT_W, 1200);
    // Viền trái nhấn
    ctx.fillStyle = accentColor;
    ctx.fillRect(PAD, cardTop, 6, 42);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 21px system-ui, -apple-system, sans-serif';
    ctx.fillText(title, PAD + 18, cardTop + 30);

    const endY = drawContent(startY) + 18;
    // Xóa phần trắng thừa bên dưới endY
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(PAD - 2, endY, CONTENT_W + 4, 1200);
    // Viền khung
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(PAD, cardTop, CONTENT_W, endY - cardTop);
    y = endY + 18;
  };

  // 1. Thông tin khách & máy
  drawCard('THÔNG TIN CĂN HỘ & THIẾT BỊ', (sy) => {
    let cy = sy + 8;
    const rows: Array<[string, string]> = [
      ['Căn hộ:', `${model.apartmentLabel}${model.projectLabel ? ` — ${model.projectLabel}` : ''}`],
      ['Khách hàng:', model.customerLabel],
      ['Ngày làm:', model.jobDateVN],
      ['Thiết bị:', model.machineLabel],
      ['Dịch vụ:', model.serviceLabel],
    ];
    for (const [k, v] of rows) {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 19px system-ui, -apple-system, sans-serif';
      ctx.fillText(k, PAD + 20, cy);
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 19px system-ui, -apple-system, sans-serif';
      const wrapped = wrapCanvasLines(ctx, v, CONTENT_W - 185);
      for (const line of wrapped) {
        ctx.fillText(line, PAD + 165, cy);
        cy += 28;
      }
    }
    return cy;
  });

  // 1b. Kết quả kiểm tra tại máy (Chặng 6F — CHỈ hiện khi có ít nhất 1 dòng; 0 dòng thì phiếu giống hệt cũ)
  if (model.inspectionFindings && model.inspectionFindings.length > 0) {
    drawCard(
      'KẾT QUẢ KIỂM TRA',
      (sy) => {
        let cy = sy + 8;
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 19px system-ui, -apple-system, sans-serif';
        for (const finding of model.inspectionFindings!) {
          const wrapped = wrapCanvasLines(ctx, `• ${finding}`, CONTENT_W - 40);
          for (const line of wrapped) {
            ctx.fillText(line, PAD + 20, cy);
            cy += 28;
          }
        }
        return cy;
      },
      '#d97706'
    );
  }

  // 2. Hạng mục / Lõi đã thay
  drawCard('HẠNG MỤC & VẬT TƯ ĐÃ THAY', (sy) => {
    let cy = sy + 8;
    if (model.replacedItems.length > 0) {
      for (const it of model.replacedItems) {
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 19px system-ui, -apple-system, sans-serif';
        ctx.fillText(`• ${it.name} (x${it.quantity})`, PAD + 20, cy);
        cy += 30;
      }
    } else if (model.replacedCoreLabels.length > 0) {
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 19px system-ui, -apple-system, sans-serif';
      ctx.fillText(`• Đã thay: ${model.replacedCoreLabels.join(', ')}`, PAD + 20, cy);
      cy += 30;
    } else {
      ctx.fillStyle = '#475569';
      ctx.font = '500 19px system-ui, -apple-system, sans-serif';
      ctx.fillText(`• ${model.serviceLabel}`, PAD + 20, cy);
      cy += 30;
    }

    // TDS 3 điểm đo theo đúng thứ tự chuẩn (ô trống thì bỏ dòng đó)
    if (model.tdsLines.length > 0) {
      cy += 6;
      const customerFuncNote = model.tdsFunctionalCustomerNote || model.tdsFunctionalNote;
      const warnLines: string[] = [];
      if (model.tdsNeedsRoCheck) warnLines.push('Lưu ý: Nên kiểm tra màng RO');
      if (customerFuncNote) warnLines.push(`Lưu ý: ${customerFuncNote}`);
      const boxH = 32 + model.tdsLines.length * 26 + warnLines.length * 24;
      ctx.fillStyle = model.tdsNeedsRoCheck
        ? '#fff1f2'
        : model.tdsFunctionalAbnormal
          ? '#fffbeb'
          : '#ecfeff';
      ctx.fillRect(PAD + 18, cy - 22, CONTENT_W - 36, boxH);
      ctx.fillStyle = model.tdsNeedsRoCheck
        ? '#be123c'
        : model.tdsFunctionalAbnormal
          ? '#b45309'
          : '#0e7490';
      ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
      ctx.fillText('Chỉ số chất lượng nước (TDS):', PAD + 30, cy + 2);
      let ty = cy + 28;
      ctx.font = '600 17px system-ui, -apple-system, sans-serif';
      for (const tl of model.tdsLines) {
        ctx.fillText(
          `• ${tl.label}: ${tl.value} ppm${tl.isLegacyUncertain ? ' (dữ liệu cũ)' : ''}`,
          PAD + 38,
          ty
        );
        ty += 26;
      }
      for (const wl of warnLines) {
        ctx.fillStyle = model.tdsNeedsRoCheck ? '#be123c' : '#92400e';
        ctx.font = 'bold 16px system-ui, -apple-system, sans-serif';
        ctx.fillText(wl, PAD + 38, ty);
        ty += 24;
      }
      cy += boxH - 8;
    }

    // Nhận xét tình trạng máy (AI hoặc ghi chú)
    if (model.aiComment) {
      cy += 6;
      ctx.fillStyle = '#0369a1';
      ctx.font = 'italic 600 18px system-ui, -apple-system, sans-serif';
      const lines = wrapCanvasLines(ctx, `Nhận xét kỹ thuật: ${model.aiComment}`, CONTENT_W - 40);
      for (const l of lines) {
        ctx.fillText(l, PAD + 20, cy);
        cy += 26;
      }
    }
    return cy;
  }, '#0d9488');

  // 3. Hạn thay lõi dự kiến lần sau & Bảo hành
  drawCard('LỊCH THAY LÕI DỰ KIẾN & BẢO HÀNH', (sy) => {
    let cy = sy + 8;
    if (model.nextDueLines.length > 0) {
      for (const d of model.nextDueLines) {
        ctx.fillStyle = '#334155';
        ctx.font = '600 19px system-ui, -apple-system, sans-serif';
        ctx.fillText(`• ${d.label}:`, PAD + 20, cy);
        ctx.fillStyle = '#0284c7';
        ctx.font = 'bold 19px system-ui, -apple-system, sans-serif';
        ctx.fillText(`${d.dueDateVN}${d.isEstimated ? ' (ước tính)' : ''}`, PAD + 260, cy);
        cy += 28;
      }
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 18px system-ui, -apple-system, sans-serif';
      ctx.fillText('• Định kỳ thay 3 lõi thô sau 9 tháng, chức năng 18 tháng, màng RO 24 tháng.', PAD + 20, cy);
      cy += 28;
    }
    cy += 4;
    ctx.fillStyle = '#0f766e';
    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    const wLines = wrapCanvasLines(ctx, `Bảo hành: ${model.warrantyText}`, CONTENT_W - 40);
    for (const l of wLines) {
      ctx.fillText(l, PAD + 20, cy);
      cy += 25;
    }
    return cy;
  }, '#2563eb');

  // 4. Thanh toán & VietQR (CHỈ HIỆN KHI KHÔNG ẨN GIÁ)
  if (!model.hidePrice && typeof model.totalAmount === 'number') {
    drawCard('THANH TOÁN', (sy) => {
      let cy = sy + 10;
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Tổng tiền: ${formatMoney(model.totalAmount!)}`, PAD + 20, cy);
      cy += 34;

      ctx.fillStyle = model.remainingAmount && model.remainingAmount > 0 ? '#dc2626' : '#059669';
      ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        model.remainingAmount && model.remainingAmount > 0
          ? `Trạng thái: ${model.paymentStatusLabel} (Còn lại: ${formatMoney(model.remainingAmount)})`
          : `Trạng thái: ${model.paymentStatusLabel}`,
        PAD + 20,
        cy
      );
      cy += 30;

      if (qrCanvas && model.bankSummary) {
        const qrTop = cy;
        ctx.drawImage(qrCanvas, PAD + 20, qrTop, 210, 210);
        const textX = PAD + 250;
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 19px system-ui, -apple-system, sans-serif';
        ctx.fillText('Quét mã VietQR để chuyển khoản:', textX, qrTop + 34);
        ctx.fillStyle = '#334155';
        ctx.font = '600 18px system-ui, -apple-system, sans-serif';
        const bLines = wrapCanvasLines(ctx, model.bankSummary, CONTENT_W - 270);
        let by = qrTop + 68;
        for (const bl of bLines) {
          ctx.fillText(bl, textX, by);
          by += 26;
        }
        if (model.vietQrTransferNote) {
          ctx.fillStyle = '#0284c7';
          ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
          ctx.fillText(`Nội dung: ${model.vietQrTransferNote}`, textX, by + 12);
        }
        cy = qrTop + 225;
      }
      return cy;
    }, model.remainingAmount && model.remainingAmount > 0 ? '#dc2626' : '#059669');
  }

  // 5. Ảnh Trước / Sau (tùy chọn)
  if (loadedImgs.length > 0) {
    drawCard('ẢNH HIỆN TRẠNG THỰC TẾ', (sy) => {
      const gap = 16;
      const boxW = Math.floor((CONTENT_W - 40 - gap * (loadedImgs.length - 1)) / loadedImgs.length);
      const boxH = 220;
      loadedImgs.forEach((item, idx) => {
        const x = PAD + 20 + idx * (boxW + gap);
        ctx.drawImage(item.img, x, sy, boxW, boxH);
        ctx.fillStyle = 'rgba(15,23,42,0.72)';
        ctx.fillRect(x, sy + boxH - 30, boxW, 30);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.fillText(item.label, x + 10, sy + boxH - 9);
      });
      return sy + boxH + 10;
    }, '#475569');
  }

  // Footer
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'center';
  ctx.font = '600 16px system-ui, -apple-system, sans-serif';
  ctx.fillText('Cảm ơn anh/chị đã tin tưởng sử dụng dịch vụ!', W / 2, y + 16);
  const finalH = y + 44;

  // Cắt canvas đúng chiều cao thực tế
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = finalH;
  const outCtx = outCanvas.getContext('2d')!;
  outCtx.drawImage(tempCanvas, 0, 0, W, finalH, 0, 0, W, finalH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Không xuất được ảnh phiếu dịch vụ.'))),
      'image/jpeg',
      0.9
    );
  });

  const compressed = await compressReceiptCanvasForStorage(outCanvas, {
    maxLongEdge: RECEIPT_STORAGE_MAX_LONG_EDGE,
    maxBytes: RECEIPT_STORAGE_MAX_BYTES,
  });

  const safeUnit = model.apartmentLabel.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const file = new File([blob], `phieu-dich-vu-${safeUnit}-${model.jobDateISO || 'hom-nay'}.jpg`, {
    type: 'image/jpeg',
  });
  const dataUrl = outCanvas.toDataURL('image/jpeg', 0.88);
  return {
    blob,
    file,
    storageBlob: compressed.blob,
    storageWidth: compressed.width,
    storageHeight: compressed.height,
    dataUrl,
  };
}
