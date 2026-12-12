import type { MessageTemplate, NotebookEntry } from '../types/models.ts';
import { DEFAULT_TEMPLATES } from '../data/defaultCatalog.ts';
import { cleanMessageText, formatPlaceName } from './textClean.ts';

export interface TemplateVariableDef {
  token: string;
  label: string;
  example: string;
}

/** Danh sách các biến chèn nhanh vào mẫu tin nhắn */
export const TEMPLATE_VARIABLES: TemplateVariableDef[] = [
  { token: '{ten}', label: 'Tên khách', example: 'Chị Trúc' },
  { token: '{ma_can}', label: 'Mã căn', example: 'A2.23.08' },
  { token: '{du_an}', label: 'Dự án / Tòa', example: 'Rivana' },
  { token: '{dia_chi}', label: 'Địa chỉ đầy đủ', example: 'A2.23.08, Rivana' },
  { token: '{nhom_loi}', label: 'Lõi đến hạn', example: 'Lõi thô 1-2-3' },
  { token: '{qua_han}', label: 'Quá hạn / Còn hạn', example: 'quá hạn 12 ngày' },
  { token: '{gia_goi}', label: 'Giá trọn gói', example: '300.000đ' },
  { token: '{gia_tham_khao}', label: 'Giá tham khảo', example: '360.000đ' },
  { token: '{ngay}', label: 'Ngày hẹn', example: '15/12/2026' },
  { token: '{gio}', label: 'Giờ hẹn', example: '09:00' },
  { token: '{danh_sach_vat_tu}', label: 'DS vật tư', example: '- Thay 3 lõi thô: 300.000đ' },
  { token: '{ten_may}', label: 'Tên máy bán', example: 'Karofi KAQ-U95 PRO' },
  { token: '{gia_ban}', label: 'Giá bán máy', example: '5.500.000đ' },
  { token: '{bao_hanh}', label: 'Bảo hành', example: '36 tháng chính hãng' },
  { token: '{thong_so}', label: 'Thông số máy', example: '10 lõi • 20 L/giờ • RO để gầm' },
  { token: '{link_web}', label: 'Link tham khảo', example: 'https://phuonganhwater.com/...' },
];

const DEFAULT_TEMPLATE_ID_SET = new Set(DEFAULT_TEMPLATES.map((t) => t.id));
const DEFAULT_TEMPLATE_INDEX_MAP = new Map(DEFAULT_TEMPLATES.map((t, idx) => [t.id, idx]));

export function isDefaultTemplateId(id: string): boolean {
  return DEFAULT_TEMPLATE_ID_SET.has(id);
}

/** Chèn biến `{token}` tại vị trí con trỏ của textarea */
export function insertVariableIntoText(
  text: string,
  token: string,
  selectionStart?: number,
  selectionEnd?: number
): { nextText: string; nextCursor: number } {
  const start =
    typeof selectionStart === 'number' && selectionStart >= 0 && selectionStart <= text.length
      ? selectionStart
      : text.length;
  const end =
    typeof selectionEnd === 'number' && selectionEnd >= start && selectionEnd <= text.length
      ? selectionEnd
      : start;

  const before = text.slice(0, start);
  const after = text.slice(end);

  const needLeadingSpace = before.length > 0 && !/[\s(\n-]$/.test(before);
  const needTrailingSpace = after.length > 0 && !/^[\s.,!?:;)\n]/.test(after);
  const inserted = `${needLeadingSpace ? ' ' : ''}${token}${needTrailingSpace ? ' ' : ''}`;

  const nextText = `${before}${inserted}${after}`;
  const nextCursor = before.length + inserted.length;
  return { nextText, nextCursor };
}

/** Sắp xếp mẫu tin nhắn theo sortOrder (mẫu chưa có sortOrder giữ thứ tự mặc định) */
export function sortMessageTemplates(templates: MessageTemplate[]): MessageTemplate[] {
  return [...templates]
    .filter((t) => !t.deleted)
    .sort((a, b) => {
      const oa = a.sortOrder ?? DEFAULT_TEMPLATE_INDEX_MAP.get(a.id) ?? 1000;
      const ob = b.sortOrder ?? DEFAULT_TEMPLATE_INDEX_MAP.get(b.id) ?? 1000;
      if (oa !== ob) return oa - ob;
      return a.title.localeCompare(b.title, 'vi');
    });
}

/** Xem trước nội dung mẫu tin nhắn với dữ liệu 1 khách thật, đi qua cleanMessageText (textClean) */
export function renderTemplatePreview(
  body: string,
  sample: {
    customerName?: string;
    unitCode?: string;
    project?: string;
    detailAddress?: string;
    coreGroupLabel?: string;
    overdueText?: string;
    packagePriceText?: string;
    refPriceText?: string;
    scheduledDateVN?: string;
    scheduledTime?: string;
    itemsListText?: string;
    machineName?: string;
    machinePriceText?: string;
    machineWarranty?: string;
    machineSpecs?: string;
    machineWebUrl?: string;
  }
): string {
  const maCan = formatPlaceName(sample.unitCode || sample.detailAddress || 'A2.23.08');
  const duAn = formatPlaceName(sample.project || 'Rivana');
  const diaChi = formatPlaceName(
    [sample.unitCode || sample.detailAddress, sample.project].filter(Boolean).join(', ') ||
      'A2.23.08, Rivana'
  );

  const rendered = body
    .replace(/\{ten\}/g, cleanMessageText(sample.customerName || 'Trúc'))
    .replace(/\{ma_can\}/g, maCan)
    .replace(/\{du_an\}/g, duAn)
    .replace(/\{dia_chi\}/g, diaChi)
    .replace(/\{nhom_loi\}/g, sample.coreGroupLabel || 'Lõi thô 1-2-3')
    .replace(/\{qua_han\}/g, sample.overdueText || 'quá hạn 12 ngày')
    .replace(/\{gia_goi\}/g, sample.packagePriceText || '300.000đ')
    .replace(/\{gia_tham_khao\}/g, sample.refPriceText || '360.000đ')
    .replace(/\{ngay\}/g, sample.scheduledDateVN || '15/12/2026')
    .replace(/\{gio\}/g, sample.scheduledTime || '09:00')
    .replace(
      /\{danh_sach_vat_tu\}/g,
      sample.itemsListText || '- Thay 3 lõi thô máy thường: 300.000đ'
    )
    .replace(/\{ten_may\}/g, sample.machineName || 'Karofi KAQ-U95 PRO')
    .replace(/\{gia_ban\}/g, sample.machinePriceText || '5.500.000đ')
    .replace(/\{bao_hanh\}/g, sample.machineWarranty || '36 tháng chính hãng')
    .replace(/\{thong_so\}/g, sample.machineSpecs || '10 lõi • 20 L/giờ • RO để gầm')
    .replace(/\{link_web\}/g, sample.machineWebUrl || 'https://phuonganhwater.com/');

  return cleanMessageText(rendered);
}

/**
 * Tạo danh sách bản ghi cần ghi khi bấm "Khôi phục mẫu mặc định":
 * - Phục hồi toàn bộ 6 mẫu mặc định (`DEFAULT_TEMPLATES`) về nguyên gốc (`deleted: false`, có `updatedAt`/`deviceId`).
 * - KHÔNG ĐỘNG VÀO / KHÔNG XÓA bất kỳ mẫu tự tạo nào của người dùng!
 */
export function buildRestoredDefaultTemplates(params: {
  existingTemplates: MessageTemplate[];
  deviceId: string;
  nowISO?: string;
}): {
  toPut: MessageTemplate[];
  preservedCustomCount: number;
} {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const toPut: MessageTemplate[] = DEFAULT_TEMPLATES.map((tpl, idx) => ({
    ...tpl,
    sortOrder: idx,
    isCustom: false,
    deleted: false,
    updatedAt: nowISO,
    deviceId: params.deviceId,
  }));

  const preservedCustomCount = params.existingTemplates.filter(
    (t) => !t.deleted && !DEFAULT_TEMPLATE_ID_SET.has(t.id)
  ).length;

  return { toPut, preservedCustomCount };
}

// =========================================================================
// SỔ TAY: TÌM KIẾM KHÔNG DẤU & SẮP XẾP GHIM LÊN ĐẦU
// =========================================================================

/** Chuẩn hóa chuỗi tiếng Việt về không dấu, chữ thường để tìm kiếm không dấu */
export function stripVietnameseAccents(input: string): string {
  if (!input) return '';
  return input
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lọc danh sách Sổ tay theo từ khóa không dấu và sắp xếp:
 * 1) Mục được ghim (`pinned: true`) lên đầu
 * 2) Cập nhật mới nhất lên trước
 */
export function filterAndSortNotebook(
  entries: NotebookEntry[],
  searchQuery: string
): NotebookEntry[] {
  const q = stripVietnameseAccents(searchQuery);

  return entries
    .filter((e) => !e.deleted)
    .filter((e) => {
      if (!q) return true;
      const hay = stripVietnameseAccents(`${e.title} ${e.content}`);
      return hay.includes(q);
    })
    .sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pb !== pa) return pb - pa;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
}
