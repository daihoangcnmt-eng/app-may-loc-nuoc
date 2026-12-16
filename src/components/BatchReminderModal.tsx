import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Copy,
  MessageCircle,
  Phone,
  PhoneCall,
  Share2,
  SkipForward,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Material, MessageTemplate, ServicePackage } from '../types/models';
import { trySendWithinLimit } from '../utils/batchLimitDb';
import {
  computeDailyBatchSendStatus,
  getTodayDateISOVN,
} from '../utils/batchLimitEngine';
import type { EnrichedDueItem } from '../utils/dueEngine';
import { formatOverdueLabel } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, ROLE_LABELS } from '../utils/format';
import {
  canNativeShare,
  cleanMessageText,
  composeMessageForDueItem,
  copyKeywordAndOpenZalo,
  copyToClipboard,
  openZaloChatWithPhone,
  shareMessageNative,
} from '../utils/messaging';
import { markReminderSent } from '../utils/reminderActions';
import {
  normalizePhoneVN,
  resolveZaloSearchKeyword,
} from '../utils/zalo';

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
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const todayDateVN = getTodayDateISOVN();
  const batchCountsToday =
    useLiveQuery(
      () => db.dailyBatchSendCounts.where('dateISO').equals(todayDateVN).toArray(),
      [todayDateVN]
    ) ?? [];
  const batchLimitStatus = computeDailyBatchSendStatus({
    counts: batchCountsToday,
    dateISO: todayDateVN,
    limit: settings.dailyBatchMessageLimit,
  });

  // Cố định danh sách ngay khi mở để không bị nhảy vị trí khi ghi Dexie
  const [snapshot] = useState<EnrichedDueItem[]>(() => [...queue]);
  const [index, setIndex] = useState(0);
  const [remindedCount, setRemindedCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [message, setMessage] = useState('');
  const [step2Hint, setStep2Hint] = useState(false);
  const [addingPhone, setAddingPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [busy, setBusy] = useState(false);
  const countedForIndexRef = useRef<number | null>(null);

  const current = snapshot[index];
  const isFinished = index >= snapshot.length;

  const liveContact = useLiveQuery(
    () => (current?.contact?.id ? db.contacts.get(current.contact.id) : undefined),
    [current?.contact?.id]
  );
  const activeContact = liveContact ?? current?.contact;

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
    setAddingPhone(false);
    setPhoneInput('');
  }, [index, current, templates, packages, materials]);

  const normalizedPhone = normalizePhoneVN(activeContact?.phone);
  const hasPhone = normalizedPhone.length >= 9;
  const { keyword: searchKeyword } = resolveZaloSearchKeyword({
    contact: activeContact,
    apartment: current?.apartment,
    settings,
  });
  const showAndroidSharePrimary = !hasPhone && canNativeShare();

  async function ensureBatchLimitForCurrent(): Promise<{
    allowed: boolean;
    limitJustReached: boolean;
    limit: number;
  }> {
    if (countedForIndexRef.current === index) {
      return {
        allowed: true,
        limitJustReached: batchLimitStatus.isLimitReached,
        limit: batchLimitStatus.limit,
      };
    }
    const res = await trySendWithinLimit({ limit: settings.dailyBatchMessageLimit });
    if (!res.allowed) {
      onNotify(
        res.message ||
          `Đã đạt giới hạn gửi tin hôm nay (${res.status.usedToday}/${res.status.limit} tin trên cả 2 máy).`
      );
      return {
        allowed: false,
        limitJustReached: true,
        limit: res.status.limit,
      };
    }
    countedForIndexRef.current = index;
    return {
      allowed: true,
      limitJustReached: res.status.isLimitReached,
      limit: res.status.limit,
    };
  }

  async function handleOpenChatWithPhone() {
    const check = await ensureBatchLimitForCurrent();
    if (!check.allowed) return;
    await openZaloChatWithPhone({
      phone: normalizedPhone,
      message,
      settings,
      onNotify,
    });
  }

  async function handleCopyKeywordAndOpenZalo() {
    if (!current) return;
    const check = await ensureBatchLimitForCurrent();
    if (!check.allowed) return;
    await copyKeywordAndOpenZalo({
      contact: activeContact,
      apartment: current.apartment,
      settings,
      onNotify,
    });
    setStep2Hint(true);
  }

  async function handleCopy() {
    const check = await ensureBatchLimitForCurrent();
    if (!check.allowed) return;
    const ok = await copyToClipboard(cleanMessageText(message));
    onNotify(ok ? 'Đã chép tin nhắn!' : 'Không thể chép tin nhắn.');
  }

  async function handleShare() {
    const check = await ensureBatchLimitForCurrent();
    if (!check.allowed) return;
    const cleaned = cleanMessageText(message);
    const ok = await shareMessageNative(cleaned);
    if (!ok) {
      await copyToClipboard(cleaned);
      onNotify('Trình duyệt không hỗ trợ Chia sẻ trực tiếp — đã chép sẵn tin nhắn.');
    }
  }

  async function handleSaveQuickPhone() {
    if (!activeContact) return;
    const cleaned = normalizePhoneVN(phoneInput);
    if (cleaned.length < 9) {
      onNotify('SĐT chưa hợp lệ (cần 9–11 chữ số).');
      return;
    }
    await db.contacts.update(activeContact.id, {
      phone: cleaned,
      updatedAt: new Date().toISOString(),
    });
    setAddingPhone(false);
    setPhoneInput('');
    setStep2Hint(false);
    onNotify(`Đã lưu SĐT ${cleaned} — chuyển sang mở chat Zalo!`);
  }

  async function handleMarkAndNext() {
    if (!current || busy) return;
    setBusy(true);
    try {
      const check = await ensureBatchLimitForCurrent();
      if (!check.allowed) return;
      await markReminderSent(current);
      setRemindedCount((c) => c + 1);
      setIndex((i) => i + 1);
      if (check.limitJustReached) {
        onNotify(
          `Đã đạt giới hạn ${check.limit} tin hôm nay (tính chung cả 2 máy) — tạm dừng gửi tiếp.`
        );
      }
    } finally {
      setBusy(false);
    }
  }

  function handleSkip() {
    setSkippedCount((c) => c + 1);
    setIndex((i) => i + 1);
  }

  const progressPct =
    snapshot.length > 0 ? Math.min(100, Math.round((index / snapshot.length) * 100)) : 100;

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
              {' • '}
              Hôm nay: {batchLimitStatus.usedToday}/{batchLimitStatus.limit} tin (2 máy)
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
        {!isFinished && batchLimitStatus.isLimitReached && countedForIndexRef.current !== index ? (
          <div className="my-auto rounded-3xl border-2 border-amber-400 bg-amber-50 p-6 text-center shadow-sm space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
              <AlertTriangle className="h-8 w-8" />
            </div>
            <div>
              <h3 className="text-lg font-extrabold text-amber-950">
                Đã đạt giới hạn gửi hàng loạt hôm nay
              </h3>
              <p className="mt-1.5 text-sm text-amber-900">
                Cả 2 máy đã gửi <strong>{batchLimitStatus.usedToday}/{batchLimitStatus.limit} tin</strong> hôm nay.
                App tạm dừng gửi hàng loạt để bảo vệ tài khoản Zalo (mỗi tin luôn do anh tự bấm gửi trong Zalo).
              </p>
              <p className="mt-1 text-xs text-amber-800">
                Có thể chỉnh mức giới hạn trong Cài đặt nếu cần.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-12 w-full items-center justify-center rounded-2xl bg-amber-600 text-sm font-extrabold text-white active:bg-amber-700"
            >
              Đóng danh sách
            </button>
          </div>
        ) : isFinished ? (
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
                {activeContact?.name || 'Khách chưa rõ tên'}
              </div>
              <div className="mt-0.5 text-xs text-slate-600">
                {hasPhone
                  ? `SĐT: ${normalizedPhone}`
                  : `Tìm Zalo: ${searchKeyword || '—'} (chưa có SĐT)`}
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

            {/* Tin nhắn soạn sẵn & Nhắn 2 chạm */}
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

              {hasPhone ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={handleOpenChatWithPhone}
                    className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-sm active:bg-sky-700"
                  >
                    <MessageCircle className="h-5 w-5" />
                    Mở chat Zalo
                  </button>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl border border-sky-200 bg-sky-50 text-xs font-bold text-sky-800"
                    >
                      <Copy className="h-4 w-4" />
                      Chép tin
                    </button>
                    <button
                      type="button"
                      onClick={handleShare}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700"
                    >
                      <Share2 className="h-4 w-4" />
                      Chia sẻ
                    </button>
                    <a
                      href={`tel:${normalizedPhone}`}
                      className="flex h-10 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800"
                    >
                      <Phone className="h-4 w-4" />
                      Gọi
                    </a>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {showAndroidSharePrimary ? (
                    <>
                      <button
                        type="button"
                        onClick={handleShare}
                        className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-sm active:bg-sky-700"
                      >
                        <Share2 className="h-5 w-5" />
                        Chia sẻ qua Zalo
                      </button>
                      <p className="text-center text-xs text-slate-500">
                        Chọn khách trong danh sách gần đây hoặc dán tên để tìm.
                      </p>
                      <button
                        type="button"
                        onClick={handleCopyKeywordAndOpenZalo}
                        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-sky-300 bg-sky-50 px-3 text-xs font-extrabold text-sky-900 active:bg-sky-100"
                      >
                        <MessageCircle className="h-4 w-4 shrink-0" />
                        <span className="truncate">
                          Chép "{searchKeyword || 'tên khách'}" & mở Zalo
                        </span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCopyKeywordAndOpenZalo}
                      className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 px-3 text-sm font-extrabold text-white shadow-sm active:bg-sky-700"
                    >
                      <MessageCircle className="h-5 w-5 shrink-0" />
                      <span className="truncate">
                        Chép "{searchKeyword || 'tên khách'}" & mở Zalo
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopy}
                    className={`flex h-11 w-full items-center justify-center gap-2 rounded-xl text-xs font-bold ${
                      step2Hint
                        ? 'bg-amber-500 text-white ring-2 ring-amber-200'
                        : 'border border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <Copy className="h-4 w-4" />
                    Chép tin nhắn
                  </button>

                  {activeContact && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-950 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span>Xem SĐT trong Zalo rồi lưu để mở chat nhanh:</span>
                        {!addingPhone && (
                          <button
                            type="button"
                            onClick={() => setAddingPhone(true)}
                            className="flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-extrabold text-white"
                          >
                            <PhoneCall className="h-3 w-3" />
                            Nhập SĐT ngay
                          </button>
                        )}
                      </div>
                      {addingPhone && (
                        <div className="flex gap-2">
                          <input
                            type="tel"
                            inputMode="tel"
                            value={phoneInput}
                            onChange={(e) => setPhoneInput(e.target.value)}
                            placeholder="Nhập SĐT..."
                            className="h-9 flex-1 rounded-lg border border-amber-300 bg-white px-2.5 text-sm font-bold"
                          />
                          <button
                            type="button"
                            onClick={handleSaveQuickPhone}
                            className="h-9 rounded-lg bg-emerald-600 px-3 text-xs font-extrabold text-white"
                          >
                            Lưu
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Thanh hành động cố định ở đáy */}
      {!isFinished && !batchLimitStatus.isLimitReached && (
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
