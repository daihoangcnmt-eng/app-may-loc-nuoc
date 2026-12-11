import type {
  Apartment,
  AppSettings,
  Contact,
  ZaloOpenMethodNoPhone,
  ZaloOpenMethodWithPhone,
  ZaloUnitFormat,
} from '../types/models';

export const ZALO_SEARCH_PRESETS = [
  { value: '{ten} {ma_can}', label: '{ten} {ma_can}' },
  { value: '{ma_can} {ten}', label: '{ma_can} {ten}' },
  { value: '{ma_can}', label: '{ma_can}' },
] as const;

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent || '');
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent || '');
}

/**
 * Chuẩn hóa SĐT Việt Nam:
 * - Bỏ khoảng trắng, dấu chấm, dấu phẩy, dấu gạch ngang, ngoặc
 * - Đổi đầu +84 hoặc 84 (khi >= 10 số) thành 0
 */
export function normalizePhoneVN(raw?: string | null): string {
  if (!raw) return '';
  let digits = String(raw).trim().replace(/[^\d+]/g, '');
  if (digits.startsWith('+84')) {
    digits = '0' + digits.slice(3);
  } else if (digits.startsWith('84') && digits.length >= 10) {
    digits = '0' + digits.slice(2);
  }
  return digits.replace(/\D/g, '');
}

export function formatUnitForZalo(
  apartment?: Pick<Apartment, 'unitCode' | 'normalizedUnitCode' | 'detailAddress'>,
  format: ZaloUnitFormat = 'normalized'
): string {
  if (!apartment) return '';
  if (format === 'raw') {
    return (apartment.unitCode || apartment.normalizedUnitCode || '').trim();
  }
  return (apartment.normalizedUnitCode || apartment.unitCode || '').trim();
}

/** Tạo từ khóa tìm Zalo tự động theo mẫu trong Cài đặt (ví dụ "Trúc A2.23.08") */
export function buildZaloAutoKeyword(params: {
  name?: string;
  apartment?: Pick<Apartment, 'unitCode' | 'normalizedUnitCode' | 'detailAddress'>;
  template?: string;
  unitFormat?: ZaloUnitFormat;
}): string {
  const tpl = (params.template || '{ten} {ma_can}').trim();
  const ten = (params.name || '').trim();
  const maCan = formatUnitForZalo(params.apartment, params.unitFormat ?? 'normalized');

  const rendered = tpl
    .replace(/\{ten\}/g, ten)
    .replace(/\{ma_can\}/g, maCan)
    .replace(/\s{2,}/g, ' ')
    .trim();

  return rendered || ten || maCan;
}

/**
 * Lấy từ khóa tìm kiếm Zalo thực tế cho khách chưa có SĐT:
 * - Nếu khách đã lưu ô Tên Zalo -> dùng Tên Zalo
 * - Nếu ô Tên Zalo trống -> tự tạo theo Mẫu tên gợi nhớ Zalo trong Cài đặt
 */
export function resolveZaloSearchKeyword(params: {
  contact?: Pick<Contact, 'name' | 'zaloName'>;
  apartment?: Pick<Apartment, 'unitCode' | 'normalizedUnitCode' | 'detailAddress'>;
  settings?: Pick<AppSettings, 'zaloSearchTemplate' | 'zaloUnitFormat'>;
}): { keyword: string; fromZaloName: boolean } {
  const explicitZalo = params.contact?.zaloName?.trim();
  if (explicitZalo) {
    return { keyword: explicitZalo, fromZaloName: true };
  }
  const auto = buildZaloAutoKeyword({
    name: params.contact?.name,
    apartment: params.apartment,
    template: params.settings?.zaloSearchTemplate,
    unitFormat: params.settings?.zaloUnitFormat,
  });
  return { keyword: auto, fromZaloName: false };
}

/** Các cách thử mở Zalo (A & B chỉ giữ lại trong trang Thử mở Zalo) */
export type ZaloTestMethod = 'A' | 'B' | 'C' | 'D' | 'E';

/** Tạo URL mở Zalo theo đúng từng phương án A–E */
export function buildZaloUrl(method: ZaloTestMethod, rawPhone?: string): string {
  const phone = normalizePhoneVN(rawPhone);
  const webChatUrl = phone ? `https://zalo.me/${phone}` : 'https://zalo.me/';

  switch (method) {
    case 'A':
      return 'intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.zing.zalo;end';
    case 'B':
      return 'intent://#Intent;package=com.zing.zalo;end';
    case 'C': {
      const encodedFallback = encodeURIComponent(webChatUrl);
      if (phone) {
        return `intent://zalo.me/${phone}#Intent;scheme=https;package=com.zing.zalo;S.browser_fallback_url=${encodedFallback};end`;
      }
      return `intent://zalo.me/#Intent;scheme=https;package=com.zing.zalo;S.browser_fallback_url=${encodedFallback};end`;
    }
    case 'D':
      return webChatUrl;
    case 'E':
      return phone ? `zalo://conversation?phone=${phone}` : 'zalo://';
  }
}

/**
 * Mở Zalo trực tiếp qua window.location.href.
 * Khi fallbackToD = true (mặc định cho cách C trên Android có SĐT):
 * nếu sau 1,5 giây trang vẫn hiển thị (chưa chuyển sang app Zalo), tự chuyển sang cách D (https://zalo.me/<SĐT>).
 */
export function launchZaloUrl(
  method: ZaloTestMethod,
  rawPhone?: string,
  options?: { fallbackToD?: boolean }
): string {
  const url = buildZaloUrl(method, rawPhone);

  if (options?.fallbackToD && method === 'C' && typeof window !== 'undefined') {
    let leftPage = false;
    const onLeave = () => {
      leftPage = true;
      cleanup();
    };
    const onVisibility = () => {
      if (document.hidden) onLeave();
    };
    const cleanup = () => {
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };

    window.addEventListener('pagehide', onLeave, { once: true });
    window.addEventListener('blur', onLeave, { once: true });
    document.addEventListener('visibilitychange', onVisibility);

    window.setTimeout(() => {
      cleanup();
      if (!leftPage && !document.hidden) {
        window.location.href = buildZaloUrl('D', rawPhone);
      }
    }, 1500);
  }

  window.location.href = url;
  return url;
}

export function getEffectiveWithPhoneMethod(
  settings?: Pick<AppSettings, 'zaloOpenMethodWithPhone'>
): ZaloOpenMethodWithPhone {
  if (isIOSDevice()) return 'D';
  if (isAndroidDevice()) return settings?.zaloOpenMethodWithPhone ?? 'C';
  return settings?.zaloOpenMethodWithPhone === 'C'
    ? 'D'
    : settings?.zaloOpenMethodWithPhone ?? 'D';
}

export function getEffectiveNoPhoneMethod(
  settings?: Pick<AppSettings, 'zaloOpenMethodNoPhone'>
): ZaloOpenMethodNoPhone {
  if (isIOSDevice()) return 'D';
  const saved = settings?.zaloOpenMethodNoPhone as string | undefined;
  // Tự nâng cấp cài đặt cũ (A/B đã bỏ khỏi mặc định) sang E
  if (saved === 'D') return 'D';
  return isAndroidDevice() ? 'E' : 'D';
}
