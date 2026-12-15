const SESSION_COST_PROFIT_KEY = 'mln_job_form_show_cost_profit';

export interface SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

let inMemoryFallback = false;

function resolveStorage(storage?: SessionStorageLike | null): SessionStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window !== 'undefined') {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  }
  return null;
}

/** Mặc định ẩn vốn/lãi trên form việc; nhớ lựa chọn trong phiên qua sessionStorage. */
export function getSessionShowCostProfit(storage?: SessionStorageLike | null): boolean {
  const target = resolveStorage(storage);
  if (!target) return inMemoryFallback;
  try {
    return target.getItem(SESSION_COST_PROFIT_KEY) === '1';
  } catch {
    return inMemoryFallback;
  }
}

export function setSessionShowCostProfit(
  visible: boolean,
  storage?: SessionStorageLike | null
): boolean {
  inMemoryFallback = visible;
  const target = resolveStorage(storage);
  if (target) {
    try {
      target.setItem(SESSION_COST_PROFIT_KEY, visible ? '1' : '0');
    } catch {
      // Bỏ qua nếu sessionStorage bị chặn ở chế độ ẩn danh
    }
  }
  return visible;
}

export function toggleSessionShowCostProfit(
  current: boolean,
  storage?: SessionStorageLike | null
): boolean {
  return setSessionShowCostProfit(!current, storage);
}
