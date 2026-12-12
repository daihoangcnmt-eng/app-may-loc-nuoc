import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  CloudOff,
  ExternalLink,
  History,
  KeyRound,
  LogIn,
  LogOut,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import { DEFAULT_GOOGLE_CLIENT_ID } from '../utils/googleAuth';
import { formatDateTimeVN } from '../utils/format';
import { applyPwaUpdate, checkForPwaUpdate } from '../utils/pwaUpdate';
import {
  runSyncNow,
  signInAndEnableSync,
  signOutAndDisableSync,
  updateDeviceNameSetting,
  updateGoogleClientIdSetting,
  useSyncEngineState,
} from '../utils/syncEngine';

interface GoogleSyncSectionProps {
  googleClientId?: string;
  onNotify: (msg: string) => void;
}

const TABLE_LABEL_VN: Record<string, string> = {
  apartments: 'Căn hộ',
  machines: 'Máy lọc',
  contacts: 'Khách hàng',
  jobs: 'Công việc',
  jobPhotos: 'Ảnh hiện trạng',
  materials: 'Vật tư',
  packages: 'Gói dịch vụ',
  referrers: 'Người giới thiệu',
  templates: 'Tin nhắn mẫu',
  notebook: 'Sổ tay',
  inventory: 'Tồn kho',
  stockMovements: 'Phiếu kho',
  reminderCycles: 'Đợt nhắc',
  mergeCandidates: 'Gộp căn',
  settings: 'Cài đặt chung',
};

export function GoogleSyncSection({ googleClientId, onNotify }: GoogleSyncSectionProps) {
  const syncState = useSyncEngineState();
  const [deviceNameInput, setDeviceNameInput] = useState(syncState.deviceName);
  const [deviceNameDirty, setDeviceNameDirty] = useState(false);
  const [showClientId, setShowClientId] = useState(false);
  const [clientIdInput, setClientIdInput] = useState(
    googleClientId || DEFAULT_GOOGLE_CLIENT_ID
  );
  const [showLogs, setShowLogs] = useState(false);
  const [busy, setBusy] = useState(false);

  const displayDeviceName = deviceNameDirty ? deviceNameInput : syncState.deviceName;

  async function handleSignIn(forceRedirect = false) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await signInAndEnableSync({ forceRedirect });
      if (res.redirected) {
        onNotify('Đang chuyển sang trang đăng nhập Google...');
      } else if (res.ok) {
        onNotify('Đã đăng nhập Google & đồng bộ dữ liệu!');
      } else if (res.error) {
        onNotify(res.error.friendlyMessage);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    const ok = window.confirm(
      'Đăng xuất đồng bộ Google Drive trên máy này? Dữ liệu offline trên máy và trên Drive đều được giữ nguyên.'
    );
    if (!ok) return;
    await signOutAndDisableSync();
    onNotify('Đã đăng xuất đồng bộ Google Drive.');
  }

  async function handleSaveDeviceName() {
    await updateDeviceNameSetting(displayDeviceName);
    setDeviceNameDirty(false);
    onNotify(`Đã lưu tên máy: "${displayDeviceName.trim() || 'Điện thoại của tôi'}"`);
  }

  async function handleSaveClientId() {
    await updateGoogleClientIdSetting(clientIdInput);
    setShowClientId(false);
    onNotify('Đã lưu Google Client ID.');
  }

  async function handleSyncNow() {
    if (busy || syncState.status === 'syncing') return;
    setBusy(true);
    try {
      const res = await runSyncNow({ reason: 'manual' });
      if (res.ok) {
        if (res.pushed === 0 && res.pulled === 0) {
          onNotify('Dữ liệu 2 máy đã khớp mới nhất!');
        } else {
          onNotify(`Đồng bộ xong: gửi ${res.pushed}, nhận ${res.pulled} bản ghi.`);
        }
      } else if (res.message) {
        onNotify(res.message);
      }
    } finally {
      setBusy(false);
    }
  }

  const statusBadge = (() => {
    switch (syncState.status) {
      case 'syncing':
        return {
          text: 'Đang đồng bộ...',
          cls: 'bg-sky-100 text-sky-800',
        };
      case 'synced':
        return {
          text: syncState.pendingPush ? 'Chờ đẩy thay đổi...' : 'Đã đồng bộ',
          cls: 'bg-emerald-100 text-emerald-800',
        };
      case 'offline_pending':
        return {
          text: 'Chờ mạng (đã xếp hàng)',
          cls: 'bg-amber-100 text-amber-900',
        };
      case 'needs_reauth':
        return {
          text: 'Cần đăng nhập lại',
          cls: 'bg-rose-100 text-rose-800',
        };
      case 'needs_app_update':
        return {
          text: 'Cần cập nhật app',
          cls: 'bg-rose-600 text-white',
        };
      case 'awaiting_merge_confirm':
        return {
          text: 'Chờ xác nhận gộp',
          cls: 'bg-amber-100 text-amber-900',
        };
      case 'error':
        return {
          text: 'Lỗi đồng bộ',
          cls: 'bg-rose-100 text-rose-800',
        };
      default:
        return {
          text: 'Chưa bật',
          cls: 'bg-slate-100 text-slate-600',
        };
    }
  })();

  const totalConflictsInRecentLogs = syncState.logs.reduce(
    (s, l) => s + (l.conflicts?.length ?? 0),
    0
  );

  return (
    <section
      id="google-drive-sync-section"
      className="rounded-3xl border border-sky-200 bg-white p-4 shadow-xs space-y-3.5"
    >
      {/* Tiêu đề & trạng thái */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <span
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
              syncState.enabled
                ? 'bg-sky-100 text-sky-700'
                : 'bg-slate-100 text-slate-500'
            }`}
          >
            {syncState.enabled ? <Cloud className="h-6 w-6" /> : <CloudOff className="h-6 w-6" />}
          </span>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Đồng bộ Google Drive (2 máy)
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${statusBadge.cls}`}>
                {statusBadge.text}
              </span>
              {syncState.email && syncState.enabled && (
                <span className="truncate text-xs font-semibold text-slate-600">
                  {syncState.email}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Chặn đồng bộ khi máy này có schema thấp hơn file trên Drive (Chặng 6B.1 mục 5) */}
      {syncState.status === 'needs_app_update' && (
        <div className="rounded-2xl border-2 border-rose-400 bg-rose-50 p-3.5 text-xs text-rose-950 space-y-2.5">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div>
              <div className="font-extrabold text-rose-800">
                Máy này cần cập nhật trước khi đồng bộ
              </div>
              <div className="mt-0.5 text-rose-900">
                {syncState.schemaBlockReason ||
                  'Máy kia đang dùng phiên bản mới hơn. Đã tạm chặn đẩy dữ liệu để bảo vệ an toàn dữ liệu.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              const res = await checkForPwaUpdate();
              if (res === 'update_found') {
                await applyPwaUpdate();
              } else {
                window.location.reload();
              }
            }}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 text-xs font-extrabold text-white active:bg-rose-700"
          >
            <RefreshCw className="h-4 w-4" />
            Cập nhật ngay
          </button>
        </div>
      )}

      {/* Cảnh báo lệch giờ điện thoại (> 2 phút so với giờ Google) */}
      {syncState.clockSkew.hasSkew && (
        <div className="flex items-start gap-2 rounded-2xl border-2 border-rose-300 bg-rose-50 p-3 text-xs text-rose-950">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <div>
            <div className="font-extrabold text-rose-800">
              Giờ điện thoại không chính xác – bật Ngày giờ tự động
            </div>
            <div className="mt-0.5 text-rose-900">
              {syncState.clockSkew.warningMessage}
            </div>
          </div>
        </div>
      )}

      {/* Lỗi đồng bộ / đăng nhập tiếng Việt rõ ràng + hướng dẫn */}
      {syncState.lastError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs space-y-1">
          <div className="flex items-start gap-1.5 font-extrabold text-rose-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{syncState.lastError.friendlyMessage}</span>
          </div>
          <div className="text-rose-900 leading-relaxed">{syncState.lastError.fixHint}</div>
          <div className="break-all rounded-lg bg-white/80 px-2 py-1 font-mono text-[10px] text-rose-700">
            Mã lỗi: {syncState.lastError.rawMessage}
          </div>
        </div>
      )}

      {/* Tên máy (ví dụ: "Máy anh", "Máy vợ") */}
      <div className="rounded-2xl bg-slate-50 p-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-bold text-slate-600 flex items-center gap-1.5">
            <Smartphone className="h-3.5 w-3.5 text-slate-400" />
            Tên máy này
          </span>
          <span className="font-mono text-[10px] text-slate-400">
            ID: {syncState.deviceId.slice(0, 8)}
          </span>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={displayDeviceName}
            onChange={(e) => {
              setDeviceNameInput(e.target.value);
              setDeviceNameDirty(true);
            }}
            placeholder='Ví dụ: "Máy anh", "Máy vợ"'
            className="h-10 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900"
          />
          {deviceNameDirty && (
            <button
              type="button"
              onClick={() => void handleSaveDeviceName()}
              className="h-10 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white active:bg-sky-700"
            >
              Lưu
            </button>
          )}
        </div>
      </div>

      {/* Trạng thái Chưa đăng nhập vs Đã đăng nhập */}
      {!syncState.enabled ? (
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-slate-600">
            Đăng nhập <strong>cùng 1 tài khoản Google</strong> trên cả 2 điện thoại để tự động đồng bộ qua thư mục ẩn riêng của app trên Google Drive (vẫn chạy offline 100%, không đồng bộ khóa AI hay cấu hình riêng máy).
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSignIn(false)}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
          >
            <LogIn className="h-4 w-4" />
            {busy ? 'Đang mở Google...' : 'Đăng nhập Google để bật đồng bộ'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSignIn(true)}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 active:bg-slate-100"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Đăng nhập bằng chuyển trang (dự phòng khi bị chặn popup)
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Nút hành động chính */}
          {syncState.status === 'needs_reauth' ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSignIn(false)}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-rose-600 text-sm font-extrabold text-white shadow-sm active:bg-rose-700 disabled:opacity-60"
              >
                <LogIn className="h-4 w-4" />
                Đăng nhập lại Google
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSignIn(true)}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 text-xs font-bold text-rose-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Đăng nhập lại bằng chuyển trang (Redirect)
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy || syncState.status === 'syncing'}
                onClick={() => void handleSyncNow()}
                className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-xs active:bg-sky-700 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-4 w-4 ${syncState.status === 'syncing' ? 'animate-spin' : ''}`}
                />
                {syncState.status === 'syncing' ? 'Đang đồng bộ...' : 'Đồng bộ ngay'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSignOut()}
                className="flex h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                <LogOut className="h-4 w-4" />
                Đăng xuất
              </button>
            </div>
          )}

          {/* Thông tin lần đồng bộ cuối & Danh sách các máy đã thấy trên Drive */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Đồng bộ gần nhất:</span>
              <strong className="text-slate-900">
                {formatDateTimeVN(syncState.lastSyncedAt)}
              </strong>
            </div>

            {syncState.knownDevices.length > 0 && (
              <div className="border-t border-slate-200 pt-2 space-y-1.5">
                <div className="font-bold text-slate-700">
                  Các máy đã thấy trên Drive ({syncState.knownDevices.length}):
                </div>
                {syncState.knownDevices.map((d) => (
                  <div
                    key={d.deviceId}
                    className="flex items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-2 border border-slate-100"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-900">{d.deviceName}</div>
                      <div className="text-[11px] text-slate-500">
                        Lần cuối: {formatDateTimeVN(d.lastSyncedAt)}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">
                      {d.recordCount ?? 0} mục
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Nhật ký đồng bộ & các ca 2 máy cùng sửa 1 bản ghi */}
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left text-xs font-bold text-slate-700"
          >
            <span className="flex items-center gap-1.5">
              <History className="h-4 w-4 text-slate-500" />
              Nhật ký đồng bộ ({syncState.logs.length})
              {totalConflictsInRecentLogs > 0 && (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                  {totalConflictsInRecentLogs} trùng sửa
                </span>
              )}
            </span>
            <ChevronDown
              className={`h-4 w-4 text-slate-400 transition-transform ${showLogs ? 'rotate-180' : ''}`}
            />
          </button>

          {showLogs && (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
              {syncState.logs.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-400">
                  Chưa có nhật ký đồng bộ nào.
                </div>
              ) : (
                syncState.logs.map((log) => (
                  <div
                    key={log.id}
                    className={`rounded-xl border p-2.5 text-xs space-y-1 ${
                      log.status === 'error'
                        ? 'border-rose-200 bg-rose-50/70'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-800 flex items-center gap-1">
                        {log.status === 'success' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                        )}
                        {formatDateTimeVN(log.timestamp)}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500">
                        Gửi {log.pushedRecords} • Nhận {log.pulledRecords}
                        {log.photosUploaded > 0 ? ` • +${log.photosUploaded} ảnh` : ''}
                      </span>
                    </div>
                    {log.message && (
                      <div className="text-[11px] text-slate-600">{log.message}</div>
                    )}
                    {log.conflicts.length > 0 && (
                      <div className="mt-1 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-950 space-y-1">
                        <div className="font-bold">
                          2 máy cùng sửa ({log.conflicts.length} bản ghi — bản mới hơn thắng):
                        </div>
                        {log.conflicts.slice(0, 5).map((c, idx) => (
                          <div key={`${c.recordId}-${idx}`} className="text-[10px]">
                            • {TABLE_LABEL_VN[c.table] || c.table}: giữ bản của{' '}
                            <strong>{c.winnerDeviceName}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Tùy chọn sửa Google Client ID (gập gọn, mặc định dùng Client ID sẵn có) */}
      <div className="border-t border-slate-100 pt-2">
        <button
          type="button"
          onClick={() => {
            setClientIdInput(googleClientId || DEFAULT_GOOGLE_CLIENT_ID);
            setShowClientId((v) => !v);
          }}
          className="flex w-full items-center justify-between text-[11px] font-bold text-slate-500"
        >
          <span className="flex items-center gap-1">
            <KeyRound className="h-3.5 w-3.5" />
            Google Client ID (mặc định đã điền sẵn)
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${showClientId ? 'rotate-180' : ''}`}
          />
        </button>

        {showClientId && (
          <div className="mt-2 space-y-2">
            <input
              type="text"
              value={clientIdInput}
              onChange={(e) => setClientIdInput(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 px-2.5 font-mono text-[11px]"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleSaveClientId()}
                className="h-9 flex-1 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
              >
                Lưu Client ID
              </button>
              <button
                type="button"
                onClick={() => setClientIdInput(DEFAULT_GOOGLE_CLIENT_ID)}
                className="h-9 rounded-xl border border-slate-300 px-3 text-xs font-bold text-slate-600"
              >
                Khôi phục mặc định
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
