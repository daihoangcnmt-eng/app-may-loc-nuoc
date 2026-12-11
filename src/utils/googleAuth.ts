export const DEFAULT_GOOGLE_CLIENT_ID =
  '1056124721079-cvr28otgk0euq5mq3ago2d7ut8n43878.apps.googleusercontent.com';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const TOKEN_STORAGE_KEY = 'mln_google_token_v1';
const OAUTH_STATE_KEY = 'mln_google_oauth_state_v1';
const OAUTH_POST_ACTION_KEY = 'mln_google_oauth_post_action_v1';
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

export interface StoredGoogleSession {
  accessToken: string;
  expiresAt: number; // epoch ms
  email?: string;
  /** Danh sách scope đã được cấp (để kiểm tra incremental auth cho drive.file) */
  grantedScopes?: string[];
}

export interface GoogleAuthErrorInfo {
  code: string;
  rawMessage: string;
  friendlyMessage: string;
  fixHint: string;
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; scope?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            include_granted_scopes?: boolean;
            callback: (resp: GisTokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => GisTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

export function isStandalonePwaMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function getCurrentRedirectUri(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
}

/** Dịch mã lỗi Google OAuth sang tiếng Việt dễ hiểu + hướng dẫn khắc phục, vẫn giữ nguyên lỗi gốc */
export function formatGoogleAuthErrorVN(code: string, rawDetail?: string): GoogleAuthErrorInfo {
  const norm = (code || 'unknown_error').toLowerCase().trim();
  const rawMessage = rawDetail ? `${code}: ${rawDetail}` : code || 'Lỗi không xác định';

  if (norm.includes('redirect_uri_mismatch')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Đường dẫn quay về (Redirect URI) chưa khớp với cấu hình Google Cloud.',
      fixHint: `Vào Google Cloud Console > Credentials > OAuth Client ID > mục Authorized redirect URIs, thêm chính xác: ${getCurrentRedirectUri()}`,
    };
  }
  if (norm.includes('access_denied') || norm.includes('access_blocked') || norm.includes('org_internal')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Tài khoản Google chưa được cấp quyền truy cập hoặc bị từ chối.',
      fixHint:
        'Nếu app trên Google Cloud đang ở chế độ Testing, hãy vào OAuth consent screen > Test users và thêm email Gmail của bạn, rồi đăng nhập lại.',
    };
  }
  if (norm.includes('popup_closed') || norm.includes('user_cancel')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Cửa sổ đăng nhập Google đã bị đóng trước khi hoàn tất.',
      fixHint:
        'Hãy thử bấm Đăng nhập lại. Nếu đang mở app từ Màn hình chính bị lỗi cửa sổ, hãy dùng nút "Đăng nhập qua chuyển trang (Redirect)".',
    };
  }
  if (norm.includes('popup_failed_to_open') || norm.includes('popup_blocked')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Trình duyệt hoặc chế độ app màn hình chính đã chặn cửa sổ popup Google.',
      fixHint:
        'App sẽ dùng phương án chuyển trang (Redirect) dự phòng, hoặc bạn cho phép popup cho trang này trong cài đặt Chrome.',
    };
  }
  if (norm.includes('invalid_client') || norm.includes('origin_mismatch') || norm.includes('idpiframe')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Client ID hoặc tên miền (JavaScript origin) chưa đúng trên Google Cloud.',
      fixHint: `Kiểm tra Client ID trong Cài đặt và đảm bảo Authorized JavaScript origins có: ${typeof window !== 'undefined' ? window.location.origin : ''}`,
    };
  }
  if (norm.includes('token_expired') || norm.includes('401') || norm.includes('interaction_required') || norm.includes('login_required')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Phiên đăng nhập Google đã hết hạn (Google cấp token tạm ~1 giờ).',
      fixHint: 'Bấm nút "Đăng nhập lại" để làm mới phiên đồng bộ.',
    };
  }
  if (norm.includes('offline') || norm.includes('network') || norm.includes('script_load_failed')) {
    return {
      code,
      rawMessage,
      friendlyMessage: 'Không thể kết nối máy chủ đăng nhập Google (kiểm tra mạng Wi-Fi / 4G).',
      fixHint: 'App vẫn hoạt động offline bình thường; khi có mạng hãy bấm Đăng nhập hoặc Đồng bộ lại.',
    };
  }

  return {
    code: code || 'unknown_error',
    rawMessage,
    friendlyMessage: `Đăng nhập Google không thành công (${code || 'lỗi không xác định'}).`,
    fixHint: 'Bạn có thể mở Cài đặt > Nâng cao > Thử đăng nhập Google để xem chi tiết lỗi gốc.',
  };
}

export function loadStoredGoogleSession(): StoredGoogleSession | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredGoogleSession;
    if (!parsed?.accessToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredGoogleSession(session: StoredGoogleSession): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  window.localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(session));
}

export function clearStoredGoogleSession(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function hasValidAccessToken(session?: StoredGoogleSession | null): boolean {
  const s = session ?? loadStoredGoogleSession();
  if (!s?.accessToken) return false;
  // Dự phòng 60 giây trước khi hết hạn thật
  return Date.now() < s.expiresAt - 60_000;
}

function parseScopes(scopeStr?: string | null): string[] {
  if (!scopeStr) return [];
  return scopeStr
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function mergeScopes(a?: string[], b?: string[]): string[] {
  return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}

export function hasGrantedScope(
  scope: string,
  session?: StoredGoogleSession | null
): boolean {
  const s = session ?? loadStoredGoogleSession();
  if (!s?.grantedScopes?.length) return false;
  return s.grantedScopes.includes(scope);
}

export function hasDriveFileScope(session?: StoredGoogleSession | null): boolean {
  return hasGrantedScope(GOOGLE_DRIVE_FILE_SCOPE, session);
}

let gisLoadPromise: Promise<void> | null = null;

export function loadGisScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(formatGoogleAuthErrorVN('unsupported', 'Không chạy trong trình duyệt'));
  }
  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (!navigator.onLine) {
    return Promise.reject(formatGoogleAuthErrorVN('offline', 'Trình duyệt đang offline'));
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisLoadPromise = null;
          reject(formatGoogleAuthErrorVN('script_load_failed', 'Không tải được gsi/client'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(formatGoogleAuthErrorVN('script_load_failed', 'Không tải được Google Identity Services'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

/**
 * Đăng nhập Google qua GIS Token Client (popup hoặc xin lại im lặng với prompt='').
 * Hỗ trợ xin quyền tăng dần (`include_granted_scopes: true`) khi truyền scope mới như `drive.file`.
 */
export async function requestGoogleTokenPopup(
  clientId: string,
  options?: {
    prompt?: '' | 'select_account' | 'consent' | 'none';
    scope?: string;
    includeGrantedScopes?: boolean;
    timeoutMs?: number;
  }
): Promise<StoredGoogleSession> {
  await loadGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw formatGoogleAuthErrorVN('gis_unavailable', 'Google Identity Services chưa sẵn sàng');
  }

  const scope = options?.scope ?? GOOGLE_DRIVE_SCOPE;
  const includeGrantedScopes = options?.includeGrantedScopes ?? true;
  const prompt = options?.prompt;
  const timeoutMs = options?.timeoutMs ?? (prompt === '' ? 12_000 : 120_000);

  return new Promise<StoredGoogleSession>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        formatGoogleAuthErrorVN(
          prompt === '' ? 'token_expired' : 'popup_timeout',
          'Hết thời gian chờ phản hồi đăng nhập Google'
        )
      );
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      fn();
    };

    try {
      const client = oauth2.initTokenClient({
        client_id: clientId.trim() || DEFAULT_GOOGLE_CLIENT_ID,
        scope,
        include_granted_scopes: includeGrantedScopes,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            finish(() =>
              reject(formatGoogleAuthErrorVN(resp.error || 'access_denied', resp.error_description))
            );
            return;
          }
          const expiresInSec = Number(resp.expires_in) || 3500;
          const prev = loadStoredGoogleSession();
          const respScopes = parseScopes(resp.scope);
          const grantedScopes = mergeScopes(
            includeGrantedScopes ? prev?.grantedScopes : undefined,
            respScopes.length > 0 ? respScopes : parseScopes(scope)
          );
          const session: StoredGoogleSession = {
            accessToken: resp.access_token,
            expiresAt: Date.now() + expiresInSec * 1000,
            email: prev?.email,
            grantedScopes,
          };
          saveStoredGoogleSession(session);
          finish(() => resolve(session));
        },
        error_callback: (err) => {
          finish(() =>
            reject(formatGoogleAuthErrorVN(err.type || 'popup_failed_to_open', err.message))
          );
        },
      });

      client.requestAccessToken(prompt !== undefined ? { prompt } : {});
    } catch (err) {
      finish(() =>
        reject(
          formatGoogleAuthErrorVN(
            'init_token_client_error',
            err instanceof Error ? err.message : String(err)
          )
        )
      );
    }
  });
}

/**
 * Xin thêm quyền `drive.file` theo kiểu tăng dần (include_granted_scopes: true)
 * chỉ khi người dùng bấm Sao lưu / Khôi phục Google Drive lần đầu.
 */
export async function requestDriveFileScopePopup(clientId: string): Promise<StoredGoogleSession> {
  return requestGoogleTokenPopup(clientId, {
    scope: GOOGLE_DRIVE_FILE_SCOPE,
    includeGrantedScopes: true,
    prompt: 'consent',
  });
}

/**
 * Dự phòng đăng nhập qua Redirect OAuth2 (dùng khi popup bị chặn trong PWA standalone trên Android).
 */
export function startGoogleRedirectLogin(
  clientId: string,
  prompt: 'select_account' | 'consent' = 'select_account',
  options?: { scope?: string; postAction?: string }
): void {
  const redirectUri = getCurrentRedirectUri();
  const state = `mln_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    window.sessionStorage.setItem(OAUTH_STATE_KEY, state);
    if (options?.postAction) {
      window.sessionStorage.setItem(OAUTH_POST_ACTION_KEY, options.postAction);
    } else {
      window.sessionStorage.removeItem(OAUTH_POST_ACTION_KEY);
    }
  }

  const params = new URLSearchParams({
    client_id: clientId.trim() || DEFAULT_GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: options?.scope ?? GOOGLE_DRIVE_SCOPE,
    prompt,
    include_granted_scopes: 'true',
    state,
  });

  window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/**
 * Đọc kết quả quay về từ Redirect OAuth2 (hash `#access_token=...` hoặc `#error=...`).
 * Gọi 1 lần khi app khởi động.
 */
export function consumeGoogleRedirectCallback(): {
  session?: StoredGoogleSession;
  error?: GoogleAuthErrorInfo;
  postAction?: string;
} {
  if (typeof window === 'undefined') return {};
  const rawHash = window.location.hash || '';
  if (!rawHash.includes('access_token=') && !rawHash.includes('error=')) {
    return {};
  }

  const params = new URLSearchParams(rawHash.replace(/^#/, ''));
  const accessToken = params.get('access_token');
  const returnedScope = params.get('scope');
  const error = params.get('error');
  const errorDesc = params.get('error_description') || undefined;
  const expiresIn = Number(params.get('expires_in')) || 3500;
  const returnedState = params.get('state');

  // Xóa token khỏi thanh địa chỉ ngay để an toàn & sạch URL
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);

  let postAction: string | undefined;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    const expectedState = window.sessionStorage.getItem(OAUTH_STATE_KEY);
    postAction = window.sessionStorage.getItem(OAUTH_POST_ACTION_KEY) || undefined;
    window.sessionStorage.removeItem(OAUTH_STATE_KEY);
    window.sessionStorage.removeItem(OAUTH_POST_ACTION_KEY);
    if (expectedState && returnedState && expectedState !== returnedState) {
      return {
        error: formatGoogleAuthErrorVN('state_mismatch', 'Phiên chuyển hướng không khớp, hãy thử lại.'),
      };
    }
  }

  if (error) {
    return { error: formatGoogleAuthErrorVN(error, errorDesc), postAction };
  }

  if (accessToken) {
    const prev = loadStoredGoogleSession();
    const parsedScopes = parseScopes(returnedScope);
    const grantedScopes = mergeScopes(
      prev?.grantedScopes,
      parsedScopes.length > 0 ? parsedScopes : [GOOGLE_DRIVE_SCOPE]
    );
    const session: StoredGoogleSession = {
      accessToken,
      expiresAt: Date.now() + expiresIn * 1000,
      email: prev?.email,
      grantedScopes,
    };
    saveStoredGoogleSession(session);
    return { session, postAction };
  }

  return {};
}

/**
 * Thử xin lại token im lặng khi token hiện tại đã hết hạn (không làm phiền người dùng).
 * Trả về session mới hoặc null nếu trình duyệt yêu cầu người dùng bấm "Đăng nhập lại".
 */
export async function trySilentTokenRefresh(
  clientId: string,
  options?: { scope?: string }
): Promise<StoredGoogleSession | null> {
  try {
    const prev = loadStoredGoogleSession();
    const targetScope =
      options?.scope ??
      (prev?.grantedScopes?.includes(GOOGLE_DRIVE_FILE_SCOPE)
        ? `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_DRIVE_FILE_SCOPE}`
        : GOOGLE_DRIVE_SCOPE);
    return await requestGoogleTokenPopup(clientId, {
      prompt: '',
      scope: targetScope,
      includeGrantedScopes: true,
      timeoutMs: 10_000,
    });
  } catch {
    return null;
  }
}

export function signOutGoogle(): void {
  const session = loadStoredGoogleSession();
  if (session?.accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(session.accessToken);
    } catch {
      // ignore
    }
  }
  clearStoredGoogleSession();
}
