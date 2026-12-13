import { useEffect, useRef, useState } from 'react';
import { Check, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { BlurRectNormalized } from '../utils/socialCardRenderer';

interface PrivacyBlurEditorModalProps {
  blob: Blob;
  title?: string;
  onCancel: () => void;
  onConfirm: (blurRegions: BlurRectNormalized[]) => Promise<void> | void;
}

/**
 * Công cụ kéo khung làm mờ (số nhà, mặt người, giấy tờ) cho ảnh lấy từ việc của khách.
 * BẮT BUỘC người dùng tích "Đã che thông tin riêng" mới được dùng vào Kho ảnh đăng bài.
 */
export function PrivacyBlurEditorModal({
  blob,
  title = 'Che thông tin riêng trên ảnh',
  onCancel,
  onConfirm,
}: PrivacyBlurEditorModalProps) {
  const [imgUrl, setImgUrl] = useState('');
  const [regions, setRegions] = useState<BlurRectNormalized[]>([]);
  const [draftRect, setDraftRect] = useState<BlurRectNormalized | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const startPtRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  function getNormalizedPoint(clientX: number, clientY: number): { x: number; y: number } | null {
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startPtRef.current = pt;
    setDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!startPtRef.current) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;
    const s = startPtRef.current;
    setDraftRect({
      x: Math.min(s.x, pt.x),
      y: Math.min(s.y, pt.y),
      w: Math.abs(pt.x - s.x),
      h: Math.abs(pt.y - s.y),
    });
  }

  function handlePointerUp() {
    if (draftRect && draftRect.w >= 0.03 && draftRect.h >= 0.03) {
      setRegions((prev) => [...prev, draftRect]);
    }
    startPtRef.current = null;
    setDraftRect(null);
  }

  async function handleSave() {
    if (!confirmed || saving) return;
    setSaving(true);
    try {
      await onConfirm(regions);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 sm:items-center sm:p-3">
      <div className="max-h-[94vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500">
              Kéo ngón tay lên ảnh để che mờ số nhà, mặt người, giấy tờ (ảnh xuất tự xóa EXIF/GPS).
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl bg-slate-100 p-2 text-slate-500"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Khung ảnh kéo chọn vùng làm mờ */}
        <div
          ref={containerRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className="relative mx-auto overflow-hidden rounded-2xl border-2 border-slate-200 bg-slate-900 touch-none select-none"
        >
          {imgUrl && (
            <img
              src={imgUrl}
              alt="Ảnh cần che thông tin"
              draggable={false}
              className="block max-h-[52vh] w-full object-contain pointer-events-none"
            />
          )}
          {regions.map((r, idx) => (
            <div
              key={idx}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
              }}
              className="absolute border-2 border-amber-400 bg-slate-900/75 backdrop-blur-md"
            />
          ))}
          {draftRect && (
            <div
              style={{
                left: `${draftRect.x * 100}%`,
                top: `${draftRect.y * 100}%`,
                width: `${draftRect.w * 100}%`,
                height: `${draftRect.h * 100}%`,
              }}
              className="absolute border-2 border-dashed border-sky-400 bg-sky-500/30"
            />
          )}
        </div>

        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>Đã vẽ {regions.length} vùng làm mờ</span>
          {regions.length > 0 && (
            <button
              type="button"
              onClick={() => setRegions((prev) => prev.slice(0, -1))}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-bold text-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Hoàn tác vùng cuối
            </button>
          )}
        </div>

        {/* Bắt buộc xác nhận "Đã che thông tin riêng" */}
        <label className="flex items-start gap-2.5 rounded-2xl border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600"
          />
          <span>
            <strong className="flex items-center gap-1 font-extrabold">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              Đã che thông tin riêng
            </strong>
            <span className="mt-0.5 block text-[11px] text-emerald-800">
              Xác nhận ảnh không lộ mã căn, số nhà, SĐT, mặt khách hoặc giấy tờ riêng tư.
            </span>
          </span>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-11 rounded-xl border border-slate-300 bg-white text-xs font-extrabold text-slate-700"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={!confirmed || saving}
            onClick={() => void handleSave()}
            className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700 disabled:opacity-45"
          >
            <Check className="h-4 w-4" />
            {saving ? 'Đang xử lý...' : 'Lưu vào Kho ảnh'}
          </button>
        </div>
      </div>
    </div>
  );
}
