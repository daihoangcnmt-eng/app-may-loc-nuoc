import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  BackfillBankTransaction,
  ContactRole,
  CoreGroup,
  ServiceType,
} from '../types/models';
import { todayISO } from '../utils/format';
import { newUUID } from '../utils/uuid';
import { normalizePhoneVN } from '../utils/zalo';
import { appendAiCallLog } from './aiLogs';
import { buildDomainDictionarySlice } from './domainDictionary';
import { parseVietnameseMoney } from './moneyParserVN';
import {
  AiFriendlyError,
  defaultAiProvider,
  type AiInlineMediaPart,
  type AIProvider,
} from './provider';
import type { ZaloBatchExtractedItem } from '../utils/backfillEngine';

// =========================================================================
// 1. AI ĐỌC NỘI DUNG ẢNH HIỆN TRƯỜNG (TÙY CHỌN, THEO LÔ)
// =========================================================================

export interface BackfillPhotoAiAnalysis {
  unitCode?: string;
  machineBrand?: string;
  machineModel?: string;
  serviceTypes?: ServiceType[];
  coreGroups?: CoreGroup[];
  tdsFeed?: number;
  tdsAfterRo?: number;
  tdsAfterFunctional?: number;
  note?: string;
}

const BACKFILL_PHOTO_SCHEMA = {
  type: 'OBJECT',
  properties: {
    unitCode: { type: 'STRING' },
    machineBrand: { type: 'STRING' },
    machineModel: { type: 'STRING' },
    serviceTypes: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['thay_loi', 'sua_chua', 'lap_dat', 'tu_van', 'bao_hanh'] },
    },
    coreGroups: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['loi_tho', 'cum_chuc_nang', 'loi_ro'] },
    },
    tdsFeed: { type: 'NUMBER' },
    tdsAfterRo: { type: 'NUMBER' },
    tdsAfterFunctional: { type: 'NUMBER' },
    note: { type: 'STRING' },
  },
};

export function validateBackfillPhotoAiJSON(raw: unknown): BackfillPhotoAiAnalysis {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const toNum = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 5000 ? Math.round(v) : undefined;
  return {
    unitCode: typeof obj.unitCode === 'string' && obj.unitCode.trim() ? obj.unitCode.trim() : undefined,
    machineBrand:
      typeof obj.machineBrand === 'string' && obj.machineBrand.trim() ? obj.machineBrand.trim() : undefined,
    machineModel:
      typeof obj.machineModel === 'string' && obj.machineModel.trim() ? obj.machineModel.trim() : undefined,
    serviceTypes: Array.isArray(obj.serviceTypes)
      ? (obj.serviceTypes.filter((x) => typeof x === 'string') as ServiceType[])
      : undefined,
    coreGroups: Array.isArray(obj.coreGroups)
      ? (obj.coreGroups.filter((x) => typeof x === 'string') as CoreGroup[])
      : undefined,
    tdsFeed: toNum(obj.tdsFeed),
    tdsAfterRo: toNum(obj.tdsAfterRo),
    tdsAfterFunctional: toNum(obj.tdsAfterFunctional),
    note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
  };
}

export async function runBackfillPhotoGroupAI(params: {
  images: AiInlineMediaPart[];
  provider?: AIProvider;
}): Promise<BackfillPhotoAiAnalysis> {
  const provider = params.provider ?? defaultAiProvider;
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    throw new AiFriendlyError('missing_api_key', 'Chưa nhập khóa API Gemini trong Trợ lý AI.');
  }
  const model = settings.aiModel || 'gemini-2.5-flash';

  const prompt = [
    'Bạn là trợ lý cho thợ dịch vụ máy lọc nước tại nhà ở Việt Nam.',
    'Hãy quan sát các ảnh hiện trường của CÙNG 1 ca thi công máy lọc nước và trích xuất ĐÚNG những gì nhìn thấy rõ (KHÔNG bịa):',
    '- unitCode: mã căn hộ nếu thấy trên cửa/biển/giấy (vd A2.23.08), không thấy thì để trống.',
    '- machineBrand, machineModel: hãng (Karofi, Kangaroo, Sunhouse, Mutosi, AO Smith...) và model máy nếu thấy tem máy.',
    '- serviceTypes: loại việc (thay_loi, sua_chua, lap_dat, bao_hanh).',
    '- coreGroups: nếu thấy lõi thô 1-2-3 -> loi_tho; thấy cụm lõi chức năng 5-10 -> cum_chuc_nang; thấy màng RO xanh/trắng -> loi_ro.',
    '- Nếu ảnh có bút đo TDS: đọc chỉ số ppm vào tdsFeed (nước cấp), tdsAfterRo (nước sau RO), hoặc tdsAfterFunctional (vòi cuối). Không chắc ô nào thì ưu tiên tdsAfterRo nếu < 60 ppm, tdsFeed nếu > 100 ppm.',
    '- note: mô tả ngắn 1 câu tình trạng thực tế trong ảnh.',
  ].join('\n');

  const res = await provider.generateStructuredJSON({
    apiKey,
    model,
    prompt,
    media: params.images.slice(0, 4),
    responseSchema: BACKFILL_PHOTO_SCHEMA,
    temperature: 0.1,
  });

  const parsed = validateBackfillPhotoAiJSON(res.json);
  appendAiCallLog({
    feature: 'machine_label_scanner',
    model: res.modelUsed,
    ok: true,
    durationMs: res.durationMs,
    summary: `Nhập bù đọc ảnh: ${[parsed.unitCode, parsed.machineBrand, parsed.machineModel].filter(Boolean).join(' ') || 'Đã phân tích'}`,
  });
  return parsed;
}

// =========================================================================
// 2. AI ĐỌC ẢNH CHỤP MÀN HÌNH ZALO THEO LÔ (DÙNG LẠI LOGIC ĐỌC TIN KHÁCH 6A)
// =========================================================================

const BACKFILL_ZALO_SCHEMA = {
  type: 'OBJECT',
  properties: {
    unitCode: { type: 'STRING' },
    project: { type: 'STRING' },
    customerName: { type: 'STRING' },
    phone: { type: 'STRING' },
    role: { type: 'STRING', enum: ['chu_nha', 'khach_thue', 'chua_ro'] },
    dateISO: { type: 'STRING' },
    dateUncertain: { type: 'BOOLEAN' },
    serviceTypes: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['thay_loi', 'sua_chua', 'lap_dat', 'tu_van', 'bao_hanh'] },
    },
    coreGroups: {
      type: 'ARRAY',
      items: { type: 'STRING', enum: ['loi_tho', 'cum_chuc_nang', 'loi_ro'] },
    },
    amount: { type: 'NUMBER' },
    amountText: { type: 'STRING' },
    summary: { type: 'STRING' },
  },
  required: ['dateUncertain'],
};

export function validateBackfillZaloAiJSON(raw: unknown): ZaloBatchExtractedItem {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawDate = typeof obj.dateISO === 'string' ? obj.dateISO.trim() : '';
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : undefined;
  const dateUncertain = Boolean(obj.dateUncertain) || !validDate;

  const amt =
    typeof obj.amount === 'number' && obj.amount > 0
      ? Math.round(obj.amount)
      : parseVietnameseMoney(
          typeof obj.amountText === 'string'
            ? obj.amountText
            : typeof obj.amount === 'string'
              ? obj.amount
              : undefined
        ) ?? 0;

  const roleRaw = String(obj.role || 'chua_ro');
  const role: ContactRole =
    roleRaw === 'chu_nha' || roleRaw === 'khach_thue' ? roleRaw : 'chua_ro';

  return {
    unitCode: typeof obj.unitCode === 'string' && obj.unitCode.trim() ? obj.unitCode.trim() : undefined,
    project: typeof obj.project === 'string' && obj.project.trim() ? obj.project.trim() : undefined,
    customerName:
      typeof obj.customerName === 'string' && obj.customerName.trim()
        ? obj.customerName.trim()
        : undefined,
    phone: typeof obj.phone === 'string' ? normalizePhoneVN(obj.phone) || undefined : undefined,
    role,
    dateISO: validDate,
    dateUncertain,
    serviceTypes: Array.isArray(obj.serviceTypes)
      ? (obj.serviceTypes.filter((x) => typeof x === 'string') as ServiceType[])
      : undefined,
    coreGroups: Array.isArray(obj.coreGroups)
      ? (obj.coreGroups.filter((x) => typeof x === 'string') as CoreGroup[])
      : undefined,
    amount: amt > 0 ? amt : undefined,
    summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined,
  };
}

export async function runBackfillZaloScreenshotAI(params: {
  image: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<ZaloBatchExtractedItem> {
  const provider = params.provider ?? defaultAiProvider;
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    throw new AiFriendlyError('missing_api_key', 'Chưa nhập khóa API Gemini trong Trợ lý AI.');
  }
  const model = settings.aiModel || 'gemini-2.5-flash';

  const [contacts, apartments, materials, packages] = await Promise.all([
    db.contacts.filter((x) => !x.deleted).toArray(),
    db.apartments.filter((x) => !x.deleted).toArray(),
    db.materials.filter((x) => !x.deleted).toArray(),
    db.packages.filter((x) => !x.deleted).toArray(),
  ]);

  const today = todayISO();
  const domainContext = buildDomainDictionarySlice('customer_chat_reader', {
    contacts,
    apartments,
    materials,
    packages,
    businessProfile: settings.businessProfile,
    todayISO: today,
  });

  const prompt = [
    `Hôm nay là ${today}. Bạn đang hỗ trợ NHẬP BÙ VIỆC CŨ từ ảnh chụp màn hình đoạn chat Zalo của thợ máy lọc nước.`,
    'Trích xuất thông tin chính xác từ ảnh chụp Zalo:',
    '- unitCode, project, customerName, phone, role (chu_nha / khach_thue / chua_ro).',
    '- dateISO (YYYY-MM-DD): CHỈ lấy từ dải ngày hiển thị trong Zalo (vd "15/08/2026", "T5 12/09/2026").',
    '- QUY TẮC BẮT BUỘC: Nếu ảnh KHÔNG hiện rõ ngày/tháng/năm cụ thể (ví dụ chỉ ghi "Hôm qua", "T3", hoặc bị cắt mất ngày) thì TUYỆT ĐỐI KHÔNG tự đoán ngày — hãy để dateISO = "" và đặt dateUncertain = true!',
    '- serviceTypes (thay_loi / sua_chua / lap_dat / bao_hanh / tu_van), coreGroups (loi_tho / cum_chuc_nang / loi_ro).',
    '- amount: giá đã báo/đã chốt/đã thanh toán (VNĐ, số nguyên).',
    '- summary: tóm tắt ngắn 1 câu công việc trong đoạn chat.',
    domainContext,
  ].join('\n');

  const res = await provider.generateStructuredJSON({
    apiKey,
    model,
    prompt,
    media: [params.image],
    responseSchema: BACKFILL_ZALO_SCHEMA,
    temperature: 0.1,
  });

  const parsed = validateBackfillZaloAiJSON(res.json);
  appendAiCallLog({
    feature: 'customer_chat_reader',
    model: res.modelUsed,
    ok: true,
    durationMs: res.durationMs,
    summary: `Nhập bù Zalo: ${parsed.unitCode || parsed.customerName || 'Đoạn chat'} (${parsed.dateISO || 'không chắc ngày'})`,
  });
  return parsed;
}

// =========================================================================
// 3. AI DỰ PHÒNG: ĐỌC ẢNH CHỤP MÀN HÌNH LỊCH SỬ GIAO DỊCH NGÂN HÀNG (CHỈ TIỀN VÀO)
// =========================================================================

const BACKFILL_BANK_SCREENSHOT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transactions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          dateISO: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          content: { type: 'STRING' },
          senderName: { type: 'STRING' },
          referenceCode: { type: 'STRING' },
        },
        required: ['dateISO', 'amount'],
      },
    },
  },
  required: ['transactions'],
};

export function validateBackfillBankScreenshotJSON(
  raw: unknown,
  idGenerator: () => string = newUUID
): BackfillBankTransaction[] {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const arr = Array.isArray(obj.transactions) ? obj.transactions : [];
  const out: BackfillBankTransaction[] = [];

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const dateISO = typeof rec.dateISO === 'string' ? rec.dateISO.trim() : '';
    const amount =
      typeof rec.amount === 'number'
        ? Math.round(rec.amount)
        : parseVietnameseMoney(String(rec.amount ?? '')) ?? 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO) || amount <= 0) continue;
    out.push({
      id: idGenerator(),
      dateISO,
      amount,
      content: typeof rec.content === 'string' ? rec.content.trim() : '',
      senderName:
        typeof rec.senderName === 'string' && rec.senderName.trim()
          ? rec.senderName.trim()
          : undefined,
      referenceCode:
        typeof rec.referenceCode === 'string' && rec.referenceCode.trim()
          ? rec.referenceCode.trim()
          : undefined,
    });
  }
  return out;
}

export async function runBackfillBankScreenshotAI(params: {
  image: AiInlineMediaPart;
  provider?: AIProvider;
}): Promise<BackfillBankTransaction[]> {
  const provider = params.provider ?? defaultAiProvider;
  const settings = (await db.settings.get('main')) ?? DEFAULT_SETTINGS;
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    throw new AiFriendlyError('missing_api_key', 'Chưa nhập khóa API Gemini trong Trợ lý AI.');
  }
  const model = settings.aiModel || 'gemini-2.5-flash';
  const today = todayISO();

  const prompt = [
    `Hôm nay là ${today}. Hãy đọc ảnh chụp màn hình lịch sử giao dịch ngân hàng Việt Nam.`,
    'QUY TẮC: CHỈ trích xuất các giao dịch TIỀN VÀO (dấu +, màu xanh, nhận tiền). BỎ QUA hoàn toàn mọi giao dịch tiền ra / chi / trừ tiền.',
    'Mỗi giao dịch trả về: dateISO (YYYY-MM-DD), amount (số nguyên VNĐ dương), content (nội dung chuyển khoản), senderName (tên người chuyển nếu thấy), referenceCode (mã GD nếu thấy).',
  ].join('\n');

  const res = await provider.generateStructuredJSON({
    apiKey,
    model,
    prompt,
    media: [params.image],
    responseSchema: BACKFILL_BANK_SCREENSHOT_SCHEMA,
    temperature: 0.1,
  });

  const txs = validateBackfillBankScreenshotJSON(res.json);
  appendAiCallLog({
    feature: 'bank_transfer_reader',
    model: res.modelUsed,
    ok: true,
    durationMs: res.durationMs,
    summary: `Nhập bù sao kê ảnh: đọc ${txs.length} giao dịch tiền vào`,
  });
  return txs;
}
