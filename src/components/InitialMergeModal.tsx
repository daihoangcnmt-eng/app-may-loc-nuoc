import { useState } from 'react';
import {
  AlertTriangle,
  CloudDownload,
  GitMerge,
  HardDrive,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  cancelPendingInitialMerge,
  resolveInitialMergeChoice,
  type PendingInitialMergePrompt,
} from '../utils/syncEngine';

interface InitialMergeModalProps {
  pending: PendingInitialMergePrompt;
  onNotify: (msg: string) => void;
}

export function InitialMergeModal({ pending, onNotify }: InitialMergeModalProps) {
  const [busy, setBusy] = useState(false);
  const { analysis } = pending;
  const isSuspectedDuplicate = analysis.suspectedDuplicateExcelImport;

  async function handleChoice(choice: 'merge' | 'use_drive_discard_local') {
    if (busy) return;
    if (choice === 'merge' && isSuspectedDuplicate) {
      const ok = window.confirm(
        `Cảnh báo: Có tới ${analysis.overlappingUnitCount} mã căn trùng nhau nhưng khác ID giữa máy này và Google Drive. Nếu gộp 2 bên, các căn này sẽ bị NHÂN ĐÔI. Bạn có chắc vẫn muốn gộp không?`
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      const res = await resolveInitialMergeChoice(choice);
      onNotify(res.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                isSuspectedDuplicate
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-sky-100 text-sky-700'
              }`}
            >
              {isSuspectedDuplicate ? (
                <ShieldAlert className="h-6 w-6" />
              ) : (
                <GitMerge className="h-6 w-6" />
              )}
            </span>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Xác nhận đồng bộ lần đầu
              </h3>
              <p className="text-xs text-slate-500">
                Cả điện thoại này và Google Drive đều đang có dữ liệu
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => cancelPendingInitialMerge()}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Để sau"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* So sánh số bản ghi 2 bên */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-1">
            <div className="flex items-center gap-1.5 font-extrabold text-slate-700">
              <HardDrive className="h-3.5 w-3.5 text-slate-500" />
              Trên máy này
            </div>
            <div className="text-slate-600">
              Căn hộ: <strong className="text-slate-900">{analysis.localCounts.apartments}</strong>
            </div>
            <div className="text-slate-600">
              Công việc: <strong className="text-slate-900">{analysis.localCounts.jobs}</strong>
            </div>
            <div className="text-slate-600">
              Khách hàng: <strong className="text-slate-900">{analysis.localCounts.contacts}</strong>
            </div>
            <div className="text-slate-600">
              Ảnh chụp: <strong className="text-slate-900">{analysis.localCounts.photos}</strong>
            </div>
          </div>

          <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 space-y-1">
            <div className="flex items-center gap-1.5 font-extrabold text-sky-900">
              <CloudDownload className="h-3.5 w-3.5 text-sky-600" />
              Trên Google Drive
            </div>
            <div className="text-sky-900/80">
              Căn hộ: <strong className="text-sky-950">{analysis.remoteCounts.apartments}</strong>
            </div>
            <div className="text-sky-900/80">
              Công việc: <strong className="text-sky-950">{analysis.remoteCounts.jobs}</strong>
            </div>
            <div className="text-sky-900/80">
              Khách hàng: <strong className="text-sky-950">{analysis.remoteCounts.contacts}</strong>
            </div>
            <div className="text-sky-900/80">
              Ảnh chụp: <strong className="text-sky-950">{analysis.remoteCounts.photos}</strong>
            </div>
          </div>
        </div>

        {/* Cảnh báo ĐỎ nếu phát hiện nghi cả 2 máy tự nhập Excel riêng */}
        {isSuspectedDuplicate ? (
          <div className="rounded-2xl border-2 border-rose-400 bg-rose-50 p-3.5 space-y-2 text-xs text-rose-950">
            <div className="flex items-start gap-2 font-extrabold text-rose-800">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              <span>Có vẻ cả 2 máy đều đã nhập Excel riêng – gộp sẽ bị nhân đôi!</span>
            </div>
            <p className="leading-relaxed text-rose-900">
              Phát hiện <strong>{analysis.overlappingUnitCount} mã căn giống nhau</strong>{' '}
              nhưng khác ID giữa máy này và Google Drive
              {analysis.sampleOverlappingUnits.length > 0 && (
                <> (vd: {analysis.sampleOverlappingUnits.slice(0, 5).join(', ')})</>
              )}
              .
            </p>
            <p className="font-semibold text-rose-900">
              Đề xuất an toàn: chọn <strong>"Dùng dữ liệu trên Drive, bỏ dữ liệu máy này"</strong> — app sẽ tự tải 1 file sao lưu JSON của máy này trước khi thay thế.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs leading-relaxed text-emerald-950">
            Không phát hiện dấu hiệu nhập Excel trùng nhau giữa 2 máy. Bạn có thể chọn{' '}
            <strong>Gộp dữ liệu 2 bên</strong> (bản mới hơn giữ lại, không ghi đè mất dữ liệu — app luôn tự sao lưu JSON trước khi gộp).
          </div>
        )}

        {/* Các nút lựa chọn (nút đề xuất luôn nổi bật trên cùng) */}
        <div className="space-y-2.5 pt-1">
          {isSuspectedDuplicate ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChoice('use_drive_discard_local')}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-rose-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm active:bg-rose-700 disabled:opacity-60"
              >
                <CloudDownload className="h-5 w-5 shrink-0" />
                {busy
                  ? 'Đang sao lưu & tải từ Drive...'
                  : 'Dùng dữ liệu trên Drive, bỏ dữ liệu máy này (Đề xuất)'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChoice('merge')}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white text-xs font-bold text-slate-700 active:bg-slate-50 disabled:opacity-60"
              >
                <GitMerge className="h-4 w-4" />
                Vẫn gộp 2 bên (tự sao lưu trước)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChoice('merge')}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
              >
                <GitMerge className="h-5 w-5 shrink-0" />
                {busy
                  ? 'Đang sao lưu & gộp...'
                  : 'Gộp dữ liệu 2 bên (tự sao lưu trước)'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChoice('use_drive_discard_local')}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 text-xs font-bold text-amber-900 active:bg-amber-100 disabled:opacity-60"
              >
                <CloudDownload className="h-4 w-4" />
                Dùng dữ liệu trên Drive, bỏ dữ liệu máy này
              </button>
            </>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => cancelPendingInitialMerge()}
            className="flex h-10 w-full items-center justify-center rounded-xl text-xs font-bold text-slate-500 active:bg-slate-100"
          >
            Để sau (chưa gộp lúc này)
          </button>
        </div>
      </div>
    </div>
  );
}
