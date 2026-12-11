import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Copy,
  MessageCircle,
  Phone,
  Share2,
  SkipForward,
  X,
} from 'lucide-react';
import type { Material, MessageTemplate, ServicePackage } from '../types/models';
import type { EnrichedDueItem } from '../utils/dueEngine';
import { formatOverdueLabel } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, ROLE_LABELS } from '../utils/format';
import {
  canNativeShare,
  composeMessageForDueItem,
  copyToClipboard,
  openZaloTwoTap,
  shareMessageNative,
} from '../utils/messaging';
import { markReminderSent } from '../utils/reminderActions';

interface BatchReminderModalProps {
  queue: EnrichedDueItem[];
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function BatchReminderModal({
  queue,
  templates,
  packages,
  materials,
  onClose,
  onNotify,
}: BatchReminderModalProps) {
  // Cố định danh sách ngay khi mở để không bị nhảy vị trí khi ghi Dexie
  const [snapshot] = useState<EnrichedDueItem[]>(() => [...queue]);
  const [index, setIndex] = useState(0);
  const [remindedCount, setRemindedCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [message, setMessage] = useState('');
  const [step2Hint, setStep2Hint] = useState(false);
  const [busy, setBusy] = useState(false);

  const current = snapshot[index];
  const isFinished = index >= snapshot.length;

  useEffect(() => {
    if (!current) return;
    const composed = composeMessageForDueItem({
      item: current,
      templates,
      packages,
      materials,
    });
    setMessage(composed.message);
    setStep2Hint(false);
  }, [index, current, templates, packages, materials]);

  async function handleOpenZalo() {
    if (!current) return;
    const { hadPhone } = await openZaloTwoTap({
      contact: current.contact,
      message,
      onNotify,
    });
    if (!hadPhone) setStep2Hint(true);
  }

  async function handleCopy() {
    const ok = await copyToClipboard(message);
    onNotify(ok ? 'Đã chép tin nhắn!' : 'Không thể chép tin nhắn.');
  }

  async function handleShare() {
    const ok = await shareMessageNative(message);
    if (!ok) await handleCopy();
  }

  async function handleMarkAndNext() {
    if (!current || busy) return;
    setBusy(true);
    try {
      await markReminderSent(current);
      setRemindedCount((c) => c + 1);
      setIndex((i) => i + 1);
    } finally {
      setBusy(false);
    }
  }

  function handleSkip() {
    setSkippedCount((c) => c + 1);
    setIndex((i) => i + 1);
  }

  const progressPct = snapshot.length > 0 ? Math.min(100, Math.round((index / snapshot.length) * 100)) : 100;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50">
      {/* Header tiến độ */}
      <header className="bg-sky-600 px-4 pb-3 pt-3 text-white shadow-xs safe-top">
        <div className="mx-auto flex max-w-md items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold">Nhắc hàng loạt</h2>
            <p className="text-xs text-sky-100">
              {isFinished
                ? 'Đã đi hết danh sách!'
                : `Khách ${index + 1} / ${snapshot.length} • Đã nhắc: ${remindedCount}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 items-center gap-1 rounded-xl bg-white/15 px-3 text-xs font-bold text-white"
          >
            <X className="h-4 w-4" />
            Đóng
          </button>
        </div>
        <div className="mx-auto mt-2.5 h-2 max-w-md overflow-hidden rounded-full bg-white/25">
          <div
            className="h-full rounded-full bg-emerald-300 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </header>

      {/* Nội dung */}
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col overflow-y-auto px-4 py-4">
        {isFinished ? (
          <div className="my-auto rounded-3xl border border-emerald-200 bg-white p-6 text-center shadow-sm space-y-4">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-emerald-100 text-emerald-700">
              <CheckCircle2 className="h-9 w-9" />
            </div>
            <div>
              <h3 className="text-xl font-extrabold text-slate-900">Hoàn tất đợt nhắc!</h3>
              <p className="mt-1 text-sm text-slate-600">
                Tuyệt vời! Bạn đã xử lý xong danh sách nhắc hàng loạt.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 text-center">
              <div>
                <div className="text-2xl font-extrabold text-emerald-700">{remindedCount}</div>
                <div className="text-xs font-semibold text-slate-500">Đã đánh dấu nhắc</div>
              </div>
              <div>
                <div className="text-2xl font-extrabold text-slate-600">{skippedCount}</div>
                <div className="text-xs font-semibold text-slate-500">Đã bỏ qua</div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-12 w-full items-center justify-center rounded-2xl bg-sky-600 text-base font-extrabold text-white active:bg-sky-700"
            >
              Quay về màn hình Hôm nay
            </button>
          </div>
        ) : (
          <div className="space-y-3 pb-24">
            {/* Thẻ thông tin khách */}
            <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-lg bg-sky-100 px-2.5 py-0.5 text-xs font-extrabold text-sky-800">
                  {current.apartment.normalizedUnitCode ||
                    current.apartment.unitCode ||
                    current.apartment.detailAddress ||
                    current.apartment.project}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                  {current.apartment.project}
                </span>
                <span
                  className={`rounded-lg px-2 py-0.5 text-xs font-bold ${
                    current.effectiveRole === 'chu_nha'
                      ? 'bg-emerald-100 text-emerald-800'
                      : current.effectiveRole === 'khach_thue'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {ROLE_LABELS[current.effectiveRole]}
                </span>
                {current.stage === 'can_nhac_2' && (
                  <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-xs font-extrabold text-rose-700">
                    Nhắc lần 2
                  </span>
                )}
              </div>

              <div className="mt-2 text-lg font-extrabold text-slate-900">
                {current.contact?.name || 'Khách chưa rõ tên'}
              </div>
              <div className="mt-0.5 text-xs text-slate-600">
                {current.contact?.phone
                  ? `SĐT: ${current.contact.phone}`
                  : `Tên Zalo: ${current.contact?.zaloName || current.contact?.name || '—'} (chưa có SĐT)`}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">
                <span>{CORE_GROUP_LABELS[current.coreGroup]}</span>
                <span>•</span>
                <span>{formatOverdueLabel(current)}</span>
                {current.isEstimated && (
                  <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-rose-700">
                    ước tính
                  </span>
                )}
              </div>
            </div>

            {/* Tin nhắn soạn sẵn */}
            <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
              <div className="text-xs font-bold text-slate-500">
                Tin nhắn soạn sẵn (chạm để sửa nếu cần)
              </div>
              <textarea
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-900 focus:border-sky-500 focus:bg-white focus:outline-none"
              />

              {step2Hint && (
                <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 border border-amber-200">
                  Sau khi tìm khách trên Zalo, bấm <strong>"Chép tin nhắn"</strong> bên dưới rồi dán gửi, xong bấm <strong>"Đã nhắc ✓ → Khách tiếp theo"</strong>.
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleOpenZalo}
                  className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-xs active:bg-sky-700"
                >
                  <MessageCircle className="h-5 w-5" />
                  Nhắn Zalo
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className={`flex h-12 items-center justify-center gap-2 rounded-2xl text-sm font-extrabold ${
                    step2Hint
                      ? 'bg-amber-500 text-white'
                      : 'border border-sky-200 bg-sky-50 text-sky-800'
                  }`}
                >
                  <Copy className="h-5 w-5" />
                  Chép tin nhắn
                </button>
              </div>

              <div className="flex gap-2">
                {canNativeShare() && (
                  <button
                    type="button"
                    onClick={handleShare}
                    className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700"
                  >
                    <Share2 className="h-4 w-4" />
                    Chia sẻ
                  </button>
                )}
                {current.contact?.phone && (
                  <a
                    href={`tel:${current.contact.phone}`}
                    className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800"
                  >
                    <Phone className="h-4 w-4" />
                    Gọi điện
                  </a>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Thanh hành động cố định ở đáy */}
      {!isFinished && (
        <div className="fixed bottom-0 left-0 right-0 border-t border-slate-200 bg-white p-3 safe-bottom">
          <div className="mx-auto flex max-w-md gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={handleSkip}
              className="flex h-13 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 active:bg-slate-100"
            >
              <SkipForward className="h-4 w-4" />
              Bỏ qua
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleMarkAndNext}
              className="flex h-13 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 text-sm font-extrabold text-white shadow-sm active:bg-emerald-700 disabled:opacity-60"
            >
              Đã nhắc ✓ → Khách tiếp theo
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
