import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PwaUpdateState {
  needRefresh: boolean;
  checking: boolean;
  hasRegistration: boolean;
  lastCheckedAt?: string;
}

type Listener = (state: PwaUpdateState) => void;

let state: PwaUpdateState = {
  needRefresh: false,
  checking: false,
  hasRegistration: false,
};

let initialized = false;
let swRegistration: ServiceWorkerRegistration | undefined;
let updateSWFn: ((reloadPage?: boolean) => Promise<void>) | undefined;
const listeners = new Set<Listener>();

function emit(patch: Partial<PwaUpdateState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) {
    fn(state);
  }
}

async function triggerRegistrationUpdate(): Promise<void> {
  if (!swRegistration) {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      swRegistration = await navigator.serviceWorker.getRegistration();
    }
  }
  if (!swRegistration) return;
  try {
    await swRegistration.update();
    if (swRegistration.waiting) {
      emit({ needRefresh: true });
    }
  } catch {
    // Offline hoặc trình duyệt chưa có mạng -> bỏ qua êm, không ảnh hưởng dữ liệu
  }
}

/**
 * Khởi tạo đăng ký Service Worker (chế độ prompt) và tự gọi registration.update()
 * mỗi khi mở app hoặc quay lại app (visibilitychange).
 * TUYỆT ĐỐI không chạm hay xóa IndexedDB.
 */
export function initPwaUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  updateSWFn = registerSW({
    immediate: true,
    onNeedRefresh() {
      emit({ needRefresh: true });
    },
    onOfflineReady() {
      console.info('App đã sẵn sàng chạy offline.');
    },
    onRegisteredSW(_swUrl, reg) {
      if (reg) {
        swRegistration = reg;
        emit({ hasRegistration: true, needRefresh: Boolean(reg.waiting) || state.needRefresh });
        // Kiểm tra bản mới ngay khi vừa mở app
        void triggerRegistrationUpdate();
      }
    },
  });

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void triggerRegistrationUpdate();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', () => {
    void triggerRegistrationUpdate();
  });
}

/**
 * Áp dụng bản cập nhật Service Worker mới (skipWaiting + tải lại trang).
 * Chỉ cập nhật vỏ ứng dụng (HTML/JS/CSS), TUYỆT ĐỐI giữ nguyên 100% dữ liệu IndexedDB.
 */
export async function applyPwaUpdate(): Promise<void> {
  if (updateSWFn) {
    await updateSWFn(true);
    return;
  }
  if (swRegistration?.waiting) {
    swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
  window.location.reload();
}

/**
 * Kiểm tra cập nhật thủ công từ nút "Kiểm tra cập nhật" trong Cài đặt.
 */
export async function checkForPwaUpdate(): Promise<
  'update_found' | 'up_to_date' | 'offline' | 'unsupported'
> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'offline';
  }
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return 'unsupported';
  }

  emit({ checking: true });
  try {
    if (!swRegistration) {
      swRegistration = await navigator.serviceWorker.getRegistration();
    }
    if (!swRegistration) {
      return 'unsupported';
    }

    await swRegistration.update();

    // Đợi ngắn nếu SW mới đang tải (installing) để bắt kịp trạng thái waiting
    if (swRegistration.installing) {
      const installing = swRegistration.installing;
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 2500);
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' || installing.state === 'redundant') {
            window.clearTimeout(timer);
            resolve();
          }
        });
      });
    }

    const found = Boolean(swRegistration.waiting) || state.needRefresh;
    emit({
      hasRegistration: true,
      needRefresh: found,
      lastCheckedAt: new Date().toISOString(),
    });
    return found ? 'update_found' : 'up_to_date';
  } catch {
    return 'up_to_date';
  } finally {
    emit({ checking: false });
  }
}

export function usePwaUpdateState(): PwaUpdateState {
  const [snap, setSnap] = useState<PwaUpdateState>(state);
  useEffect(() => {
    setSnap(state);
    listeners.add(setSnap);
    return () => {
      listeners.delete(setSnap);
    };
  }, []);
  return snap;
}
