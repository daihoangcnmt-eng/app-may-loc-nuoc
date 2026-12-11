/**
 * Sinh UUID v4 chuẩn RFC 4122 (ưu tiên crypto.randomUUID, có fallback an toàn).
 */
export function newUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUUID(value?: string | null): boolean {
  return Boolean(value && UUID_RE.test(value));
}

const DEVICE_ID_STORAGE_KEY = 'mln_device_id_v1';
const DEVICE_NAME_STORAGE_KEY = 'mln_device_name_v1';

let cachedDeviceId: string | null = null;

/**
 * Lấy hoặc khởi tạo deviceId duy nhất cho thiết bị này (lưu bền vững trong localStorage, KHÔNG đồng bộ).
 */
export function getLocalDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  if (typeof window !== 'undefined' && window.localStorage) {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim()) {
      cachedDeviceId = existing.trim();
      return cachedDeviceId;
    }
    const created = newUUID();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    cachedDeviceId = created;
    return created;
  }
  cachedDeviceId = newUUID();
  return cachedDeviceId;
}

export function getLocalDeviceName(): string {
  if (typeof window !== 'undefined' && window.localStorage) {
    const saved = window.localStorage.getItem(DEVICE_NAME_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  }
  return 'Điện thoại của tôi';
}

export function setLocalDeviceName(name: string): void {
  const clean = name.trim() || 'Điện thoại của tôi';
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(DEVICE_NAME_STORAGE_KEY, clean);
  }
}

export function activeOnly<T extends { deleted?: boolean }>(items: T[]): T[] {
  return items.filter((item) => !item.deleted);
}
