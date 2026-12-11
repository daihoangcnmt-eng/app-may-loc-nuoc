import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  MessageCircle,
  Pencil,
  Phone,
  Share2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type { Contact, Material, MessageTemplate, ServicePackage } from '../types/models';
import type { EnrichedDueItem } from '../utils/dueEngine';
import { formatOverdueLabel } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, ROLE_LABELS } from '../utils/format';
import {
  canNativeShare,
  composeMessageForDueItem,
  copyToClipboard,
  openZaloTwoTap,
  pickDefaultTemplateKey,
  shareMessageNative,
} from '../utils/messaging';

interface MessageSheetProps {
  /** Dùng cho thẻ nhắc thay lõi */
  dueItem?: EnrichedDueItem;
  /** Hoặc dùng cho nhắn nhanh 1 khách bất kỳ (ví dụ từ Đợi phản hồi / Lịch hẹn) */
  contact?: Contact;
  titleSubtitle?: string;
  initialMessage?: string;
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  onClose: () => void;
  onMarkedReminded?: (item: EnrichedDueItem) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function MessageSheet({
  dueItem,
  contact: directContact,
  titleSubtitle,
  initialMessage,
  templates,
  packages,
  materials,
  onClose,
  onMarkedReminded,
  onNotify,
}: MessageSheetProps) {
  const activeContact = dueItem?.contact ?? directContact;
  const defaultKey = dueItem ? pickDefaultTemplateKey(dueItem) : 'nhac_khach_thue';

  const [tplKey, setTplKey] = useState<MessageTemplate['key']>(defaultKey);
  const [message, setMessage] = useState<string>(() => {
    if (initialMessage) return initialMessage;
    if (dueItem) {
      return composeMessageForDueItem({
        item: dueItem,
        templates,
        packages,
        materials,
        templateKey: defaultKey,
      }).message;
    }
    return `Chào anh/chị ${activeContact?.name || ''}, em bên dịch vụ máy lọc nước nhắn hỏi thăm mình ạ.`;
  });

  const [editingZalo, setEditingZalo] = useState(false);
  const [zaloNameInput, setZaloNameInput] = useState(
    activeContact?.zaloName || activeContact?.name || ''
  );
  const [step2Hint, setStep2Hint] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setZaloNameInput(activeContact?.zaloName || activeContact?.name || '');
  }, [activeContact?.id, activeContact?.zaloName, activeContact?.name]);

  function switchTemplate(nextKey: MessageTemplate['key']) {
    setTplKey(nextKey);
    if (dueItem) {
      const next = composeMessageForDueItem({
        item: dueItem,
        templates,
        packages,
        materials,
        templateKey: nextKey,
      });
      setMessage(next.message);
    }
  }

  async function saveZaloName() {
    if (!activeContact) return;
    const trimmed = zaloNameInput.trim();
    await db.contacts.update(activeContact.id, {
      zaloName: trimmed || undefined,
      updatedAt: new Date().toISOString(),
    });
    setEditingZalo(false);
    onNotify('Đã cập nhật Tên Zalo.');
  }

  async function handleOpenZalo() {
    const contactToUse = activeContact
      ? { ...activeContact, zaloName: zaloNameInput.trim() || activeContact.zaloName }
      : undefined;
    const { hadPhone } = await openZaloTwoTap({
      contact: contactToUse,
      message,
      onNotify,
    });
    if (!hadPhone) {
      setStep2Hint(true);
    }
  }

  async function handleCopyMessage() {
    const ok = await copyToClipboard(message);
    onNotify(ok ? 'Đã chép tin nhắn — dán vào Zalo gửi khách!' : 'Không thể sao chép tin nhắn.');
  }

  async function handleShare() {
    const ok = await shareMessageNative(message);
    if (!ok) {
      await handleCopyMessage();
    }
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

  const quickTemplates: Array<{ key: MessageTemplate['key']; label: string }> = [
    { key: 'nhac_chu_nha', label: 'Chủ nhà (trọn bộ)' },
    { key: 'nhac_khach_thue', label: 'Khách thuê (3 thô)' },
    { key: 'nhac_chu_nha_can_cho_thue', label: 'Báo chủ căn thuê' },
    { key: 'bao_gia', label: 'Báo giá' },
  ];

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
        <div className="mt-3 rounded-2xl bg-slate-50 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-slate-500">
                {activeContact?.phone ? (
                  <span>
                    SĐT: <strong className="text-slate-900">{activeContact.phone}</strong> (mở thẳng khung chat)
                  </span>
                ) : (
                  <span>
                    Tên Zalo: <strong className="text-sky-700">{zaloNameInput || 'Chưa có'}</strong> (chưa có SĐT)
                  </span>
                )}
              </div>
            </div>
            {activeContact && (
              <button
                type="button"
                onClick={() => setEditingZalo((v) => !v)}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
              >
                <Pencil className="h-3 w-3" />
                Sửa Zalo
              </button>
            )}
          </div>

          {editingZalo && (
            <div className="mt-2 flex gap-2">
              <input
                type="text"
                value={zaloNameInput}
                onChange={(e) => setZaloNameInput(e.target.value)}
                placeholder="Nhập đúng tên hiển thị trên Zalo..."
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
          )}
        </div>

        {/* Chọn nhanh mẫu tin nhắn */}
        {dueItem && (
          <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
            {quickTemplates.map((qt) => (
              <button
                key={qt.key}
                type="button"
                onClick={() => switchTemplate(qt.key)}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${
                  tplKey === qt.key
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                {qt.label}
              </button>
            ))}
          </div>
        )}

        {/* Nội dung tin nhắn (chỉnh tay được trước khi gửi) */}
        <div className="mt-2.5">
          <label className="mb-1 block text-xs font-semibold text-slate-500">
            Nội dung tin nhắn (có thể sửa nhanh trước khi gửi)
          </label>
          <textarea
            rows={5}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-2xl border border-slate-300 bg-white p-3 text-sm leading-relaxed text-slate-900 focus:border-sky-500 focus:outline-none"
          />
        </div>

        {step2Hint && (
          <div className="mt-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900">
            Bước 2: Sau khi tìm được khách trong Zalo, quay lại bấm nút <strong>"Chép tin nhắn"</strong> ngay bên dưới rồi dán gửi nhé!
          </div>
        )}

        {/* Nhóm nút 1 chạm: Mở Zalo + Chép tin nhắn + Chia sẻ / Gọi */}
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleOpenZalo}
            className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-sm active:bg-sky-700"
          >
            <MessageCircle className="h-5 w-5" />
            Mở Zalo
          </button>

          <button
            type="button"
            onClick={handleCopyMessage}
            className={`flex h-12 items-center justify-center gap-2 rounded-2xl text-sm font-extrabold active:opacity-90 ${
              step2Hint
                ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-200'
                : 'border border-sky-200 bg-sky-50 text-sky-800'
            }`}
          >
            <Copy className="h-5 w-5" />
            Chép tin nhắn
          </button>
        </div>

        <div className="mt-2.5 flex gap-2">
          {canNativeShare() && (
            <button
              type="button"
              onClick={handleShare}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 active:bg-slate-50"
            >
              <Share2 className="h-4 w-4" />
              Chia sẻ (Android)
            </button>
          )}
          {activeContact?.phone && (
            <a
              href={`tel:${activeContact.phone}`}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 active:bg-emerald-100"
            >
              <Phone className="h-4 w-4" />
              Gọi {activeContact.phone}
            </a>
          )}
        </div>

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
