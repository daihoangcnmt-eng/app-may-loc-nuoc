import type {
  Apartment,
  AppSettings,
  Contact,
  Material,
  MessageTemplate,
  ServicePackage,
} from '../types/models.ts';
import type { EnrichedDueItem } from './dueEngine.ts';
import { formatOverdueLabel } from './dueEngine.ts';
import { CORE_GROUP_LABELS, formatDateVN, formatMoney } from './format.ts';
import {
  getEffectiveNoPhoneMethod,
  getEffectiveWithPhoneMethod,
  launchZaloUrl,
  normalizePhoneVN,
  resolveZaloSearchKeyword,
} from './zalo.ts';
import { cleanMessageText, formatPlaceName } from './textClean.ts';

export { cleanMessageText, formatPlaceName };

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

export async function shareMessageNative(
  text: string,
  title = 'Tin nhắn máy lọc nước'
): Promise<boolean> {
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
    const fullPkgs = activePkgs.filter((p) => p.isFullSet);
    pkg =
      fullPkgs.find((p) => brandLower && p.name.toLowerCase().includes(brandLower)) ??
      fullPkgs[0];
  } else {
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
    dia_chi?: string;
    nhom_loi?: string;
    gia_goi?: string;
    gia_tham_khao?: string;
    qua_han?: string;
    danh_sach_vat_tu?: string;
    ngay?: string;
    gio?: string;
  }
): string {
  const fullAddr =
    vars.dia_chi ||
    [vars.ma_can, vars.du_an].filter((x) => x && x !== 'nhà mình' && x !== 'khu vực mình').join(', ') ||
    vars.ma_can ||
    'nhà mình';

  const rendered = templateBody
    .replace(/\{ten\}/g, vars.ten || 'anh/chị')
    .replace(/\{ma_can\}/g, vars.ma_can || 'nhà mình')
    .replace(/\{du_an\}/g, vars.du_an || 'khu vực mình')
    .replace(/\{dia_chi\}/g, fullAddr)
    .replace(/\{nhom_loi\}/g, vars.nhom_loi || 'lõi lọc')
    .replace(/\{gia_goi\}/g, vars.gia_goi || '300.000đ')
    .replace(/\{gia_tham_khao\}/g, vars.gia_tham_khao || '—')
    .replace(/\{qua_han\}/g, vars.qua_han || 'đến hạn')
    .replace(/\{danh_sach_vat_tu\}/g, vars.danh_sach_vat_tu || '- Theo thực tế máy')
    .replace(/\{ngay\}/g, vars.ngay || 'hôm nay')
    .replace(/\{gio\}/g, vars.gio || 'theo lịch hẹn');
  return cleanMessageText(rendered);
}

export function composeAppointmentConfirmMessage(params: {
  contact?: Contact;
  apartment?: Apartment;
  scheduledDate?: string;
  scheduledTime?: string;
  templates: MessageTemplate[];
}): string {
  const tpl = params.templates.find((t) => t.key === 'xac_nhan_lich_hen');
  const body =
    tpl?.body ??
    'Chào anh/chị {ten}, em xin phép xác nhận lịch hẹn qua làm máy lọc nước căn {ma_can} vào lúc {gio} ngày {ngay} ạ. Anh/chị xác nhận giúp em để em chuẩn bị đầy đủ lõi qua đúng giờ nhé!';

  const rawLoc =
    params.apartment?.normalizedUnitCode ||
    params.apartment?.unitCode ||
    params.apartment?.detailAddress ||
    'nhà mình';

  return renderTemplateString(body, {
    ten: cleanMessageText(params.contact?.name || 'anh/chị'),
    ma_can: formatPlaceName(rawLoc),
    du_an: formatPlaceName(params.apartment?.project || ''),
    ngay: params.scheduledDate ? formatDateVN(params.scheduledDate) : 'hôm nay',
    gio: params.scheduledTime || 'đã hẹn',
  });
}

export function composeMessageForDueItem(params: {
  item: EnrichedDueItem;
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  templateKey?: MessageTemplate['key'];
  templateId?: string;
}): { message: string; templateKey: MessageTemplate['key']; templateId?: string; suggestedPkg?: ServicePackage } {
  const { item, templates, packages, materials } = params;
  const activeTemplates = templates.filter((t) => !t.deleted);
  const key = params.templateKey ?? pickDefaultTemplateKey(item);
  const tpl =
    (params.templateId ? activeTemplates.find((t) => t.id === params.templateId) : undefined) ??
    activeTemplates.find((t) => t.key === key) ??
    activeTemplates[0] ?? {
      id: undefined,
      key,
      body: 'Chào anh/chị {ten}, máy lọc nước căn {ma_can} ({du_an}) đã {qua_han} thay {nhom_loi}. Trọn gói {gia_goi} ạ.',
    };

  const { pkg, refPrice } = suggestPackageForDueItem(item, packages, materials);
  const overdueText = formatOverdueLabel(item).toLowerCase();

  const rawLocation =
    item.apartment.normalizedUnitCode ||
    item.apartment.unitCode ||
    item.apartment.detailAddress ||
    'nhà mình';
  const formattedLocation = formatPlaceName(rawLocation);
  const formattedProject = formatPlaceName(item.apartment.project || '');
  const formattedAddr = formatPlaceName(
    [rawLocation, item.apartment.project].filter(Boolean).join(', ') || rawLocation
  );

  let message = renderTemplateString(tpl.body, {
    ten: cleanMessageText(item.contact?.name || 'anh/chị'),
    ma_can: formattedLocation,
    du_an: formattedProject,
    dia_chi: formattedAddr,
    nhom_loi: CORE_GROUP_LABELS[item.coreGroup],
    gia_goi: formatMoney(pkg?.price ?? 300000),
    gia_tham_khao: refPrice > 0 ? formatMoney(refPrice) : formatMoney(pkg?.price ?? 300000),
    qua_han: overdueText,
    danh_sach_vat_tu: pkg
      ? `- ${pkg.name}: ${formatMoney(pkg.price)}`
      : `- Thay ${CORE_GROUP_LABELS[item.coreGroup]}`,
  });

  if (!tpl.body.includes('{qua_han}') && item.overdueDays > 0 && !tpl.isCustom) {
    message = cleanMessageText(message.replace('rồi ạ.', `(${overdueText}) rồi ạ.`));
  }

  return { message, templateKey: tpl.key, templateId: tpl.id, suggestedPkg: pkg };
}

/**
 * Mở khung chat Zalo khi khách CÓ SĐT:
 * - Tự chép nội dung tin nhắn trước
 * - Mở bằng cách lưu trong Cài đặt (Android mặc định C: Intent; iPhone mặc định D: zalo.me)
 */
export async function openZaloChatWithPhone(params: {
  phone: string;
  message: string;
  settings?: Pick<AppSettings, 'zaloOpenMethodWithPhone'>;
  onNotify: (msg: string) => void;
}): Promise<void> {
  const cleanPhone = normalizePhoneVN(params.phone);
  await copyToClipboard(cleanMessageText(params.message));
  params.onNotify('Đã chép tin nhắn & mở chat Zalo!');
  const method = getEffectiveWithPhoneMethod(params.settings);
  launchZaloUrl(method, cleanPhone, { fallbackToD: method === 'C' });
}

/**
 * Chép từ khóa tìm Zalo (Tên Zalo hoặc Mẫu tự động) & mở app Zalo khi khách CHƯA có SĐT
 */
export async function copyKeywordAndOpenZalo(params: {
  contact?: Pick<Contact, 'name' | 'zaloName'>;
  apartment?: Pick<Apartment, 'unitCode' | 'normalizedUnitCode' | 'detailAddress'>;
  settings?: Pick<AppSettings, 'zaloSearchTemplate' | 'zaloUnitFormat' | 'zaloOpenMethodNoPhone'>;
  onNotify: (msg: string) => void;
}): Promise<{ keyword: string }> {
  const { keyword } = resolveZaloSearchKeyword({
    contact: params.contact,
    apartment: params.apartment,
    settings: params.settings,
  });

  if (keyword) {
    await copyToClipboard(keyword);
    params.onNotify(`Đã chép '${keyword}' — dán vào ô tìm kiếm Zalo`);
  } else {
    params.onNotify('Mở app Zalo — hãy chọn khách trong danh sách gần đây');
  }

  const method = getEffectiveNoPhoneMethod(params.settings);
  launchZaloUrl(method);
  return { keyword };
}
