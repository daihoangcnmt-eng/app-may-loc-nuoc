import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check,
  Copy,
  Loader2,
  MessageCircle,
  Pencil,
  Phone,
  PhoneCall,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  Apartment,
  Contact,
  Material,
  MessageTemplate,
  ServicePackage,
} from '../types/models';
import type { EnrichedDueItem } from '../utils/dueEngine';
import { formatOverdueLabel } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, ROLE_LABELS } from '../utils/format';
import {
  canNativeShare,
  cleanMessageText,
  composeMessageForDueItem,
  copyKeywordAndOpenZalo,
  copyToClipboard,
  formatPlaceName,
  openZaloChatWithPhone,
  pickDefaultTemplateKey,
  renderTemplateString,
  shareMessageNative,
} from '../utils/messaging';
import { trySendWithinLimit } from '../utils/batchLimitDb';
import {
  computeDailyBatchSendStatus,
  getTodayDateISOVN,
} from '../utils/batchLimitEngine';
import { sortMessageTemplates } from '../utils/templatesNotebookLogic';
import {
  buildZaloAutoKeyword,
  normalizePhoneVN,
  resolveZaloSearchKeyword,
} from '../utils/zalo';
import {
  getAiAvailability,
  recordAiLearningCorrection,
  runMessageRewriteAI,
} from '../ai/aiActions';
import {
  MESSAGE_REWRITE_STYLE_LABELS,
  type MessageRewriteStyle,
} from '../ai/schemas';

interface MessageSheetProps {
  dueItem?: EnrichedDueItem;
  contact?: Contact;
  apartment?: Apartment;
  titleSubtitle?: string;
  initialMessage?: string;
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  onClose: () => void;
  onMarkedReminded?: (item: EnrichedDueItem) => Promise<void>;
  /** Callback gọi khi chủ app bấm Mở chat Zalo / Chia sẻ / Chép từ khóa & mở Zalo (không tự gửi) */
  onMessageDispatched?: () => void | Promise<void>;
  onNotify: (msg: string) => void;
}

export function MessageSheet({
  dueItem,
  contact: directContact,
  apartment: directApartment,
  titleSubtitle,
  initialMessage,
  templates,
  packages,
  materials,
  onClose,
  onMarkedReminded,
  onMessageDispatched,
  onNotify,
}: MessageSheetProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const todayVN = getTodayDateISOVN();
  const todayBatchRows =
    useLiveQuery(
      () => db.dailyBatchSendCounts.where('dateISO').equals(todayVN).toArray(),
      [todayVN]
    ) ?? [];
  const batchLimitStatus = useMemo(
    () =>
      computeDailyBatchSendStatus({
        counts: todayBatchRows,
        dateISO: todayVN,
        limit: settings.dailyBatchMessageLimit,
      }),
    [todayBatchRows, todayVN, settings.dailyBatchMessageLimit]
  );
  // Mỗi phiên mở MessageSheet cho 1 khách chỉ cộng tối đa 1 lượt vào giới hạn ngày (không đếm 2 lần)
  const sentCountedInSheetRef = useRef(false);

  const baseContact = dueItem?.contact ?? directContact;
  const liveContact = useLiveQuery(
    () => (baseContact?.id ? db.contacts.get(baseContact.id) : undefined),
    [baseContact?.id]
  );
  const activeContact = liveContact ?? baseContact;
  const activeApartment = dueItem?.apartment ?? directApartment;

  const sortedTemplates = useMemo(() => sortMessageTemplates(templates), [templates]);
  const defaultKey = dueItem ? pickDefaultTemplateKey(dueItem) : 'nhac_khach_thue';
  const defaultTpl =
    sortedTemplates.find((t) => t.key === defaultKey) ?? sortedTemplates[0];

  const [selectedTplId, setSelectedTplId] = useState<string>(defaultTpl?.id ?? '');
  const [message, setMessage] = useState<string>(() => {
    if (initialMessage) return cleanMessageText(initialMessage);
    if (dueItem) {
      return composeMessageForDueItem({
        item: dueItem,
        templates: sortedTemplates,
        packages,
        materials,
        templateKey: defaultKey,
        templateId: defaultTpl?.id,
      }).message;
    }
    return cleanMessageText(
      `Chào anh/chị ${activeContact?.name || ''}, em bên dịch vụ máy lọc nước nhắn hỏi thăm mình ạ.`
    );
  });

  const [editingZalo, setEditingZalo] = useState(false);
  const [zaloNameInput, setZaloNameInput] = useState(activeContact?.zaloName || '');

  const [addingPhone, setAddingPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');

  const [step2Hint, setStep2Hint] = useState(false);
  const [busy, setBusy] = useState(false);

  // AI viết lại tin nhắn (Chặng 6A #6)
  const [showAiRewrite, setShowAiRewrite] = useState(false);
  const [aiRewriteBusy, setAiRewriteBusy] = useState(false);
  const [aiRewriteDraft, setAiRewriteDraft] = useState<{
    original: string;
    rewritten: string;
    style: MessageRewriteStyle;
    explanation?: string;
  } | null>(null);
  const aiRewriteAvail = getAiAvailability(settings, 'message_rewrite');

  async function handleRunAiRewrite(style: MessageRewriteStyle) {
    if (aiRewriteBusy) return;
    if (!aiRewriteAvail.available) {
      onNotify(aiRewriteAvail.reason || 'Chưa sẵn sàng dùng AI.');
      return;
    }
    setAiRewriteBusy(true);
    try {
      const ctx = [
        activeContact?.name ? `Khách: ${activeContact.name}` : '',
        activeContact?.role ? `Vai trò: ${ROLE_LABELS[activeContact.role]}` : '',
        activeApartment?.normalizedUnitCode ? `Căn: ${activeApartment.normalizedUnitCode}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      const res = await runMessageRewriteAI({
        originalMessage: message,
        style,
        customerContext: ctx || undefined,
      });
      setAiRewriteDraft({
        original: message,
        rewritten: res.rewrittenMessage,
        style,
        explanation: res.explanation,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không viết lại được tin nhắn.');
    } finally {
      setAiRewriteBusy(false);
    }
  }

  useEffect(() => {
    setZaloNameInput(activeContact?.zaloName || '');
  }, [activeContact?.id, activeContact?.zaloName]);

  const normalizedPhone = normalizePhoneVN(activeContact?.phone);
  const hasPhone = normalizedPhone.length >= 9;

  const { keyword: searchKeyword, fromZaloName } = resolveZaloSearchKeyword({
    contact: activeContact,
    apartment: activeApartment,
    settings,
  });

  const showAndroidSharePrimary = !hasPhone && canNativeShare();

  function switchTemplate(tpl: MessageTemplate) {
    setSelectedTplId(tpl.id);
    if (dueItem) {
      const next = composeMessageForDueItem({
        item: dueItem,
        templates: sortedTemplates,
        packages,
        materials,
        templateKey: tpl.key,
        templateId: tpl.id,
      });
      setMessage(next.message);
      return;
    }
    const rawLoc =
      activeApartment?.normalizedUnitCode ||
      activeApartment?.unitCode ||
      activeApartment?.detailAddress ||
      'nhà mình';
    const rendered = renderTemplateString(tpl.body, {
      ten: cleanMessageText(activeContact?.name || 'anh/chị'),
      ma_can: formatPlaceName(rawLoc),
      du_an: formatPlaceName(activeApartment?.project || ''),
    });
    setMessage(rendered);
  }

  function applyAutoZaloTemplate() {
    const auto = buildZaloAutoKeyword({
      name: activeContact?.name,
      apartment: activeApartment,
      template: settings.zaloSearchTemplate,
      unitFormat: settings.zaloUnitFormat,
    });
    setZaloNameInput(auto);
  }

  async function saveZaloName() {
    if (!activeContact) return;
    const trimmed = zaloNameInput.trim();
    await db.contacts.update(activeContact.id, {
      zaloName: trimmed || undefined,
      updatedAt: new Date().toISOString(),
    });
    setEditingZalo(false);
    onNotify('Đã lưu Tên Zalo.');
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
    onNotify(`Đã lưu SĐT ${cleaned} — chuyển sang mở thẳng chat Zalo!`);
  }

  async function checkAndConsumeDailyLimit(): Promise<boolean> {
    const gate = await trySendWithinLimit({
      limit: settings.dailyBatchMessageLimit,
      skipIncrement: sentCountedInSheetRef.current,
    });
    if (!gate.allowed) {
      onNotify(gate.message || 'Đã đạt giới hạn gửi tin hôm nay.');
      return false;
    }
    sentCountedInSheetRef.current = true;
    return true;
  }

  async function handleOpenChatWithPhone() {
    if (!(await checkAndConsumeDailyLimit())) return;
    await openZaloChatWithPhone({
      phone: normalizedPhone,
      message,
      settings,
      onNotify,
    });
    await onMessageDispatched?.();
  }

  async function handleCopyKeywordAndOpenZalo() {
    if (!(await checkAndConsumeDailyLimit())) return;
    await copyKeywordAndOpenZalo({
      contact: activeContact,
      apartment: activeApartment,
      settings,
      onNotify,
    });
    setStep2Hint(true);
    await onMessageDispatched?.();
  }

  async function handleCopyMessage() {
    if (!(await checkAndConsumeDailyLimit())) return;
    const ok = await copyToClipboard(cleanMessageText(message));
    onNotify(ok ? 'Đã chép tin nhắn — dán vào Zalo gửi khách!' : 'Không thể sao chép tin nhắn.');
  }

  async function handleShare() {
    if (!(await checkAndConsumeDailyLimit())) return;
    const cleaned = cleanMessageText(message);
    const ok = await shareMessageNative(cleaned);
    if (!ok) {
      await copyToClipboard(cleaned);
      onNotify('Trình duyệt không hỗ trợ Chia sẻ trực tiếp — đã chép sẵn tin nhắn.');
      return;
    }
    await onMessageDispatched?.();
  }

  async function handleMarkDone() {
    if (!dueItem || !onMarkedReminded) return;
    setBusy(true);
    try {
      await onMarkedReminded(dueItem);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-extrabold text-slate-900">
              Nhắn 2 chạm • {activeContact?.name || 'Khách hàng'}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {dueItem
                ? `${dueItem.apartment.normalizedUnitCode || dueItem.apartment.unitCode || dueItem.apartment.detailAddress} (${dueItem.apartment.project}) • ${ROLE_LABELS[dueItem.effectiveRole]} • ${CORE_GROUP_LABELS[dueItem.coreGroup]} (${formatOverdueLabel(dueItem)})`
                : titleSubtitle || ''}
            </p>
            <p
              className={`mt-1 text-[11px] font-bold ${
                batchLimitStatus.isLimitReached ? 'text-rose-600' : 'text-slate-500'
              }`}
            >
              Hôm nay: {batchLimitStatus.usedToday}/{batchLimitStatus.limit} tin (2 máy)
              {batchLimitStatus.isLimitReached ? ' — Đã đạt giới hạn hôm nay' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Thông tin Zalo / SĐT */}
        <div className="mt-3 rounded-2xl bg-slate-50 p-3 text-sm space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 text-xs text-slate-600">
              {hasPhone ? (
                <span>
                  SĐT: <strong className="text-emerald-700">{normalizedPhone}</strong> (mở thẳng khung chat)
                </span>
              ) : (
                <span>
                  Từ khóa tìm Zalo:{' '}
                  <strong className="text-sky-700">{searchKeyword || 'Chưa có'}</strong>{' '}
                  <span className="text-[11px] text-slate-400">
                    ({fromZaloName ? 'Tên Zalo' : 'mẫu tự động'})
                  </span>
                </span>
              )}
            </div>
            {activeContact && (
              <button
                type="button"
                onClick={() => setEditingZalo((v) => !v)}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
              >
                <Pencil className="h-3 w-3" />
                Tên Zalo
              </button>
            )}
          </div>

          {editingZalo && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">Nên giống tên gợi nhớ trong Zalo</span>
                <button
                  type="button"
                  onClick={applyAutoZaloTemplate}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-bold text-sky-700"
                >
                  <Sparkles className="h-3 w-3" />
                  Dùng mẫu tự động
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={zaloNameInput}
                  onChange={(e) => setZaloNameInput(e.target.value)}
                  placeholder="Ví dụ: Trúc A2.23.08"
                  className="h-10 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                />
                <button
                  type="button"
                  onClick={saveZaloName}
                  className="h-10 rounded-xl bg-sky-600 px-3.5 text-xs font-bold text-white"
                >
                  Lưu
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Chọn nhanh mẫu tin nhắn (hiển thị toàn bộ mẫu đã sửa & mẫu tự tạo theo thứ tự) */}
        {sortedTemplates.length > 0 && (
          <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
            {sortedTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => switchTemplate(tpl)}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${
                  selectedTplId === tpl.id
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                {tpl.title}
              </button>
            ))}
          </div>
        )}

        {/* Nội dung tin nhắn + AI viết lại (Chặng 6A) */}
        <div className="mt-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-semibold text-slate-500">
              Nội dung tin nhắn (có thể sửa nhanh trước khi gửi)
            </label>
            <button
              type="button"
              onClick={() => {
                if (!aiRewriteAvail.available) {
                  onNotify(aiRewriteAvail.reason || 'Chưa sẵn sàng dùng AI.');
                  return;
                }
                setShowAiRewrite((v) => !v);
              }}
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-extrabold ${
                aiRewriteAvail.available
                  ? 'bg-violet-100 text-violet-800 active:bg-violet-200'
                  : 'bg-slate-100 text-slate-400'
              }`}
              title={aiRewriteAvail.reason || 'Nhờ AI viết lại tin nhắn'}
            >
              <Sparkles className="h-3 w-3" />
              AI viết lại
            </button>
          </div>

          {showAiRewrite && (
            <div className="rounded-2xl border border-violet-200 bg-violet-50/70 p-2.5 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(MESSAGE_REWRITE_STYLE_LABELS) as MessageRewriteStyle[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    disabled={aiRewriteBusy}
                    onClick={() => void handleRunAiRewrite(st)}
                    className="rounded-xl border border-violet-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-violet-900 active:bg-violet-100 disabled:opacity-50"
                  >
                    {MESSAGE_REWRITE_STYLE_LABELS[st]}
                  </button>
                ))}
              </div>
              {aiRewriteBusy && (
                <div className="flex items-center gap-1.5 text-xs font-bold text-violet-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Đang nhờ Gemini viết lại...
                </div>
              )}
              {aiRewriteDraft && (
                <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-white p-2.5 text-xs">
                  <div className="font-extrabold text-emerald-800">
                    Gợi ý ({MESSAGE_REWRITE_STYLE_LABELS[aiRewriteDraft.style]}):
                  </div>
                  <textarea
                    rows={3}
                    value={aiRewriteDraft.rewritten}
                    onChange={(e) =>
                      setAiRewriteDraft({ ...aiRewriteDraft, rewritten: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 p-2 text-xs"
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const finalMsg = cleanMessageText(aiRewriteDraft.rewritten);
                        setMessage(finalMsg);
                        // Nếu chủ app chỉnh tay bản AI viết lại -> lưu ví dụ học
                        if (finalMsg !== cleanMessageText(aiRewriteDraft.original)) {
                          await recordAiLearningCorrection({
                            feature: 'message_rewrite',
                            inputSummary: `${aiRewriteDraft.style}: ${aiRewriteDraft.original.slice(0, 120)}`,
                            correctedOutput: finalMsg.slice(0, 260),
                          });
                        }
                        setAiRewriteDraft(null);
                        setShowAiRewrite(false);
                        onNotify('Đã áp dụng tin nhắn AI viết lại!');
                      }}
                      className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 text-[11px] font-extrabold text-white"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Áp dụng
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiRewriteDraft(null)}
                      className="h-8 rounded-lg bg-slate-100 px-3 text-[11px] font-bold text-slate-600"
                    >
                      Bỏ qua
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <textarea
            rows={5}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-2xl border border-slate-300 bg-white p-3 text-sm leading-relaxed text-slate-900 focus:border-sky-500 focus:outline-none"
          />
        </div>

        {/* NHÓM NÚT HÀNH ĐỘNG THEO TRẠNG THÁI CÓ SĐT / CHƯA SĐT */}
        {hasPhone ? (
          <div className="mt-3 space-y-2">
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
                onClick={handleCopyMessage}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 text-xs font-bold text-sky-800 active:bg-sky-100"
              >
                <Copy className="h-4 w-4" />
                Chép tin
              </button>
              <button
                type="button"
                onClick={handleShare}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 active:bg-slate-50"
              >
                <Share2 className="h-4 w-4" />
                Chia sẻ
              </button>
              <a
                href={`tel:${normalizedPhone}`}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 active:bg-emerald-100"
              >
                <Phone className="h-4 w-4" />
                Gọi
              </a>
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-2">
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
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-sky-300 bg-sky-50 px-3 text-sm font-extrabold text-sky-900 active:bg-sky-100"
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
                className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 px-3 text-base font-extrabold text-white shadow-sm active:bg-sky-700"
              >
                <MessageCircle className="h-5 w-5 shrink-0" />
                <span className="truncate">
                  Chép "{searchKeyword || 'tên khách'}" & mở Zalo
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCopyMessage}
              className={`flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-bold ${
                step2Hint
                  ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-200'
                  : 'border border-slate-200 bg-white text-slate-700 active:bg-slate-50'
              }`}
            >
              <Copy className="h-4 w-4" />
              Chép tin nhắn
            </button>

            {/* Mẹo lấy SĐT từ hồ sơ Zalo + nút Nhập SĐT ngay */}
            {activeContact && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="leading-snug">
                    <strong>Mẹo:</strong> Xem SĐT trong hồ sơ Zalo của khách rồi lưu để lần sau mở thẳng khung chat.
                  </span>
                  {!addingPhone && (
                    <button
                      type="button"
                      onClick={() => setAddingPhone(true)}
                      className="flex shrink-0 items-center gap-1 rounded-xl bg-amber-600 px-3 py-2 text-xs font-extrabold text-white active:bg-amber-700"
                    >
                      <PhoneCall className="h-3.5 w-3.5" />
                      Nhập SĐT ngay
                    </button>
                  )}
                </div>

                {addingPhone && (
                  <div className="flex gap-2 pt-1">
                    <input
                      type="tel"
                      inputMode="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="Nhập SĐT (vd: 098...)"
                      className="h-10 flex-1 rounded-xl border border-amber-300 bg-white px-3 text-sm font-bold text-slate-900"
                    />
                    <button
                      type="button"
                      onClick={handleSaveQuickPhone}
                      className="h-10 rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white"
                    >
                      Lưu SĐT
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Nút xác nhận đã nhắc */}
        {dueItem && onMarkedReminded && (
          <button
            type="button"
            disabled={busy}
            onClick={handleMarkDone}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-base font-extrabold text-white shadow-sm active:bg-emerald-700 disabled:opacity-60"
          >
            <Check className="h-5 w-5" />
            {dueItem.stage === 'can_nhac_2' ? 'Đã nhắc lần 2 ✓' : 'Đã nhắc lần 1 ✓'}
          </button>
        )}
      </div>
    </div>
  );
}
