import type {
  Apartment,
  Contact,
  Material,
  MessageTemplate,
  ServicePackage,
} from '../types/models';
import type { EnrichedDueItem } from './dueEngine';
import { formatOverdueLabel } from './dueEngine';
import { CORE_GROUP_LABELS, formatMoney } from './format';

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function canNativeShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export async function shareMessageNative(text: string, title = 'Tin nhắn máy lọc nước'): Promise<boolean> {
  if (!canNativeShare()) return false;
  try {
    await navigator.share({ title, text });
    return true;
  } catch {
    return false;
  }
}

export function buildGoogleMapsUrl(apartment: Apartment): string {
  if (apartment.mapsLink && /^https?:\/\//i.test(apartment.mapsLink)) {
    return apartment.mapsLink;
  }
  const parts = [apartment.project, apartment.unitCode ? '' : apartment.detailAddress]
    .map((s) => s?.trim())
    .filter(Boolean);
  const query = parts.join(', ') || apartment.detailAddress || apartment.project || 'Rivana';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function suggestPackageForDueItem(
  item: EnrichedDueItem,
  packages: ServicePackage[],
  materials: Material[]
): { pkg?: ServicePackage; refPrice: number } {
  const activePkgs = packages.filter((p) => p.active);
  const brandLower = (item.machine.brand || '').toLowerCase();
  const modelLower = (item.machine.model || '').toLowerCase();

  let pkg: ServicePackage | undefined;

  if (item.isNeedOwnerContact || item.effectiveRole === 'chu_nha') {
    // Chủ nhà: ưu tiên gợi ý gói thay toàn bộ khớp hãng máy
    const fullPkgs = activePkgs.filter((p) => p.isFullSet);
    pkg =
      fullPkgs.find((p) => brandLower && p.name.toLowerCase().includes(brandLower)) ??
      fullPkgs[0];
  } else {
    // Khách thuê / Chưa rõ: gợi ý gói 3 lõi thô
    if (brandLower.includes('mutoshi') || modelLower.includes('đúc')) {
      pkg = activePkgs.find((p) => p.id === 'pkg_3_loi_tho_mutoshi_duc');
    }
    if (!pkg) {
      pkg =
        activePkgs.find((p) => p.id === 'pkg_3_loi_tho_thuong') ??
        activePkgs.find((p) => !p.isFullSet && p.targetRole === 'khach_thue');
    }
  }

  let refPrice = 0;
  if (pkg && pkg.defaultMaterialIds?.length > 0) {
    const matMap = new Map(materials.map((m) => [m.id, m]));
    refPrice = pkg.defaultMaterialIds.reduce((sum, id) => sum + (matMap.get(id)?.refPrice ?? 0), 0);
  }
  if (!refPrice && pkg) {
    refPrice = Math.round(pkg.price * 1.15);
  }

  return { pkg, refPrice };
}

export function pickDefaultTemplateKey(item: EnrichedDueItem): MessageTemplate['key'] {
  if (item.isNeedOwnerContact) return 'nhac_chu_nha_can_cho_thue';
  if (item.effectiveRole === 'chu_nha') return 'nhac_chu_nha';
  return 'nhac_khach_thue';
}

export function renderTemplateString(
  templateBody: string,
  vars: {
    ten?: string;
    ma_can?: string;
    du_an?: string;
    nhom_loi?: string;
    gia_goi?: string;
    gia_tham_khao?: string;
    qua_han?: string;
    danh_sach_vat_tu?: string;
  }
): string {
  return templateBody
    .replace(/\{ten\}/g, vars.ten || 'anh/chị')
    .replace(/\{ma_can\}/g, vars.ma_can || 'nhà mình')
    .replace(/\{du_an\}/g, vars.du_an || 'khu vực mình')
    .replace(/\{nhom_loi\}/g, vars.nhom_loi || 'lõi lọc')
    .replace(/\{gia_goi\}/g, vars.gia_goi || '300.000đ')
    .replace(/\{gia_tham_khao\}/g, vars.gia_tham_khao || '—')
    .replace(/\{qua_han\}/g, vars.qua_han || 'đến hạn')
    .replace(/\{danh_sach_vat_tu\}/g, vars.danh_sach_vat_tu || '- Theo thực tế máy');
}

export function composeMessageForDueItem(params: {
  item: EnrichedDueItem;
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  templateKey?: MessageTemplate['key'];
}): { message: string; templateKey: MessageTemplate['key']; suggestedPkg?: ServicePackage } {
  const { item, templates, packages, materials } = params;
  const key = params.templateKey ?? pickDefaultTemplateKey(item);
  const tpl =
    templates.find((t) => t.key === key) ??
    templates[0] ?? {
      body: 'Chào anh/chị {ten}, máy lọc nước căn {ma_can} ({du_an}) đã {qua_han} thay {nhom_loi}. Trọn gói {gia_goi} ạ.',
    };

  const { pkg, refPrice } = suggestPackageForDueItem(item, packages, materials);
  const overdueText = formatOverdueLabel(item).toLowerCase();

  let message = renderTemplateString(tpl.body, {
    ten: item.contact?.name || 'anh/chị',
    ma_can: item.apartment.normalizedUnitCode || item.apartment.unitCode || item.apartment.detailAddress || 'nhà mình',
    du_an: item.apartment.project || '',
    nhom_loi: CORE_GROUP_LABELS[item.coreGroup],
    gia_goi: formatMoney(pkg?.price ?? 300000),
    gia_tham_khao: refPrice > 0 ? formatMoney(refPrice) : formatMoney(pkg?.price ?? 300000),
    qua_han: overdueText,
    danh_sach_vat_tu: pkg ? `- ${pkg.name}: ${formatMoney(pkg.price)}` : `- Thay ${CORE_GROUP_LABELS[item.coreGroup]}`,
  });

  // Nếu mẫu tin chưa chứa {qua_han} và máy đang quá hạn, chèn gọn thông tin quá hạn tự nhiên vào cuối câu đầu tiên nếu cần
  if (!tpl.body.includes('{qua_han}') && item.overdueDays > 0) {
    message = message.replace('rồi ạ.', `(${overdueText}) rồi ạ.`);
  }

  return { message, templateKey: key, suggestedPkg: pkg };
}

/**
 * Nhắn 2 chạm qua Zalo:
 * - Có SĐT: chép tin nhắn + mở thẳng zalo.me/<SĐT>
 * - Chưa có SĐT: chép Tên Zalo + báo "Đã chép tên Zalo — dán vào ô tìm kiếm" + mở Zalo
 */
export async function openZaloTwoTap(params: {
  contact?: Contact;
  message: string;
  onNotify: (msg: string) => void;
}): Promise<{ hadPhone: boolean }> {
  const { contact, message, onNotify } = params;
  const phone = contact?.phone?.replace(/\D/g, '');

  if (phone && phone.length >= 9) {
    await copyToClipboard(message);
    onNotify('Đã chép tin nhắn & mở khung chat Zalo!');
    window.open(`https://zalo.me/${phone}`, '_blank', 'noopener,noreferrer');
    return { hadPhone: true };
  }

  const searchName = (contact?.zaloName || contact?.name || '').trim();
  if (searchName) {
    await copyToClipboard(searchName);
    onNotify('Đã chép tên Zalo — dán vào ô tìm kiếm');
  } else {
    await copyToClipboard(message);
    onNotify('Chưa có tên Zalo — đã chép tin nhắn sẵn');
  }
  window.open('https://zalo.me/', '_blank', 'noopener,noreferrer');
  return { hadPhone: false };
}
