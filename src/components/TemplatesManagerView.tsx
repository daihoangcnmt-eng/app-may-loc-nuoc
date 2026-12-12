import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Eye,
  MessageSquareText,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type { MessageTemplate } from '../types/models';
import {
  buildRestoredDefaultTemplates,
  insertVariableIntoText,
  isDefaultTemplateId,
  renderTemplatePreview,
  sortMessageTemplates,
  TEMPLATE_VARIABLES,
} from '../utils/templatesNotebookLogic';
import { getLocalDeviceId, newUUID } from '../utils/uuid';

interface TemplatesManagerViewProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
}

interface EditingTemplateState {
  id?: string;
  key: MessageTemplate['key'];
  title: string;
  description: string;
  body: string;
  sortOrder: number;
  isCustom: boolean;
}

export function TemplatesManagerView({ onBack, onNotify }: TemplatesManagerViewProps) {
  const rawTemplates =
    useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];

  // Lấy 1 khách thật từ IndexedDB để xem trước tin nhắn đã qua textClean
  const realSample = useLiveQuery(async () => {
    const apts = await db.apartments.filter((a) => !a.deleted).toArray();
    const pickedApt = apts.find((a) => a.unitCode || a.normalizedUnitCode) ?? apts[0];
    if (!pickedApt) return null;
    const cid =
      pickedApt.currentTenantContactId ||
      pickedApt.ownerContactId ||
      pickedApt.occupancyHistory?.[0]?.contactId;
    const ct = cid ? await db.contacts.get(cid) : undefined;
    return {
      customerName: ct?.name || 'Trúc',
      unitCode: pickedApt.normalizedUnitCode || pickedApt.unitCode || pickedApt.detailAddress,
      project: pickedApt.project,
      detailAddress: pickedApt.detailAddress,
    };
  }, []);

  const templates = useMemo(() => sortMessageTemplates(rawTemplates), [rawTemplates]);

  const [editing, setEditing] = useState<EditingTemplateState | null>(null);
  const [busy, setBusy] = useState(false);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);

  function openNewModal() {
    const maxOrder = templates.reduce((m, t, i) => Math.max(m, t.sortOrder ?? i), -1);
    setEditing({
      key: 'tuy_chinh',
      title: '',
      description: '',
      body: 'Chào anh/chị {ten}, máy lọc nước căn {ma_can} ({du_an}) ',
      sortOrder: maxOrder + 1,
      isCustom: true,
    });
  }

  function openEditModal(tpl: MessageTemplate, idx: number) {
    setEditing({
      id: tpl.id,
      key: tpl.key,
      title: tpl.title,
      description: tpl.description,
      body: tpl.body,
      sortOrder: tpl.sortOrder ?? idx,
      isCustom: tpl.isCustom ?? !isDefaultTemplateId(tpl.id),
    });
  }

  function handleInsertVariable(token: string) {
    if (!editing) return;
    const el = bodyTextareaRef.current;
    const start = el?.selectionStart ?? editing.body.length;
    const end = el?.selectionEnd ?? start;
    const { nextText, nextCursor } = insertVariableIntoText(editing.body, token, start, end);
    setEditing({ ...editing, body: nextText });
    requestAnimationFrame(() => {
      if (bodyTextareaRef.current) {
        bodyTextareaRef.current.focus();
        bodyTextareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || busy) return;
    if (!editing.title.trim() || !editing.body.trim()) {
      onNotify('Hãy nhập đầy đủ Tiêu đề và Nội dung tin nhắn mẫu.');
      return;
    }

    setBusy(true);
    try {
      const nowISO = new Date().toISOString();
      const deviceId = getLocalDeviceId();
      const existing = editing.id ? await db.templates.get(editing.id) : undefined;
      const record: MessageTemplate = {
        ...(existing ?? {}),
        id: existing?.id ?? newUUID(),
        key: existing?.key ?? editing.key ?? 'tuy_chinh',
        title: editing.title.trim(),
        description: editing.description.trim(),
        body: editing.body.trim(),
        sortOrder: editing.sortOrder,
        isCustom: existing ? existing.isCustom ?? !isDefaultTemplateId(existing.id) : true,
        deleted: false,
        updatedAt: nowISO,
        deviceId,
      };
      await db.templates.put(record);
      setEditing(null);
      onNotify(
        editing.id
          ? 'Đã lưu mẫu tin nhắn (áp dụng ngay cho Nhắn 2 chạm & Nhắc hàng loạt)!'
          : 'Đã thêm mẫu tin nhắn mới!'
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(tpl: MessageTemplate) {
    const isDefault = isDefaultTemplateId(tpl.id);
    const ok = window.confirm(
      isDefault
        ? `Xóa mẫu mặc định "${tpl.title}"? (Bạn vẫn có thể bấm "Khôi phục mẫu mặc định" bất cứ lúc nào để lấy lại.)`
        : `Bạn chắc chắn muốn xóa mẫu tin "${tpl.title}"?`
    );
    if (!ok) return;

    await db.templates.put({
      ...tpl,
      deleted: true,
      updatedAt: new Date().toISOString(),
      deviceId: getLocalDeviceId(),
    });
    onNotify(`Đã xóa mẫu "${tpl.title}".`);
  }

  async function handleMoveOrder(idx: number, delta: -1 | 1) {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= templates.length) return;

    const reordered = [...templates];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);

    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    await db.transaction('rw', [db.templates], async () => {
      const updated = reordered.map((t, i) => ({
        ...t,
        sortOrder: i,
        updatedAt: nowISO,
        deviceId,
      }));
      await db.templates.bulkPut(updated);
    });
  }

  async function handleRestoreDefaults() {
    const ok = window.confirm(
      'Khôi phục 6 mẫu tin nhắn mặc định về nội dung ban đầu? Các mẫu do bạn tự tạo sẽ được GIỮ NGUYÊN (không bị xóa).'
    );
    if (!ok) return;

    setBusy(true);
    try {
      const all = await db.templates.toArray();
      const { toPut, preservedCustomCount } = buildRestoredDefaultTemplates({
        existingTemplates: all,
        deviceId: getLocalDeviceId(),
      });
      await db.templates.bulkPut(toPut);
      onNotify(
        preservedCustomCount > 0
          ? `Đã khôi phục 6 mẫu mặc định (giữ nguyên ${preservedCustomCount} mẫu tự tạo)!`
          : 'Đã khôi phục 6 mẫu tin nhắn mặc định!'
      );
    } finally {
      setBusy(false);
    }
  }

  const previewText = useMemo(() => {
    if (!editing) return '';
    return renderTemplatePreview(editing.body, {
      customerName: realSample?.customerName || 'Trúc',
      unitCode: realSample?.unitCode || 'A2.23.08',
      project: realSample?.project || 'Rivana',
      detailAddress: realSample?.detailAddress || 'A2.23.08',
      coreGroupLabel: 'Lõi thô 1-2-3',
      overdueText: 'quá hạn 10 ngày',
      packagePriceText: '300.000đ',
      refPriceText: '360.000đ',
      scheduledDateVN: '15/12/2026',
      scheduledTime: '09:00',
    });
  }, [editing, realSample]);

  return (
    <div className="space-y-4 pb-8">
      {/* Thanh trên cùng */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <button
          type="button"
          onClick={openNewModal}
          className="flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
        >
          <Plus className="h-4 w-4" />
          Thêm mẫu mới
        </button>
      </div>

      {/* Thanh thông tin & Khôi phục mặc định */}
      <div className="rounded-3xl border border-sky-200 bg-sky-50/70 p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-600 text-white">
            <MessageSquareText className="h-5 w-5" />
          </span>
          <div className="min-w-0 text-xs">
            <div className="font-extrabold text-sky-950">
              {templates.length} mẫu tin nhắn đang dùng
            </div>
            <p className="mt-0.5 text-sky-900 leading-relaxed">
              Sửa hoặc thêm mẫu ở đây sẽ áp dụng ngay vào màn <strong>Nhắn 2 chạm</strong>,{' '}
              <strong>Nhắc hàng loạt</strong> và <strong>Xác nhận lịch hẹn</strong>.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRestoreDefaults()}
          className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-white text-xs font-extrabold text-sky-800 active:bg-sky-100"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Khôi phục mẫu mặc định (giữ nguyên mẫu tự tạo)
        </button>
      </div>

      {/* Danh sách mẫu tin nhắn */}
      <div className="space-y-2.5">
        {templates.map((tpl, idx) => {
          const isDefault = isDefaultTemplateId(tpl.id);
          return (
            <div
              key={tpl.id}
              className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-extrabold text-slate-900">{tpl.title}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isDefault
                          ? 'bg-sky-100 text-sky-800'
                          : 'bg-violet-100 text-violet-800'
                      }`}
                    >
                      {isDefault ? 'Mặc định' : 'Tự tạo'}
                    </span>
                  </div>
                  {tpl.description && (
                    <p className="mt-0.5 text-xs text-slate-500">{tpl.description}</p>
                  )}
                </div>

                {/* Nút sắp xếp lên / xuống */}
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => void handleMoveOrder(idx, -1)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 disabled:opacity-30 active:bg-slate-200"
                    aria-label="Đưa lên trên"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === templates.length - 1}
                    onClick={() => void handleMoveOrder(idx, 1)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 disabled:opacity-30 active:bg-slate-200"
                    aria-label="Đưa xuống dưới"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="rounded-2xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap line-clamp-4">
                {tpl.body}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => openEditModal(tpl, idx)}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Sửa & Xem trước
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(tpl)}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 active:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Xóa mẫu
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal Thêm / Sửa mẫu tin nhắn + chèn biến + xem trước với khách thật */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <form
            onSubmit={handleSave}
            className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-4 pb-6 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">
                {editing.id ? 'Sửa tin nhắn mẫu' : 'Thêm tin nhắn mẫu mới'}
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Tiêu đề mẫu *</label>
              <input
                type="text"
                value={editing.title}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                placeholder="Ví dụ: Chăm sóc sau thay lõi 7 ngày"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Mô tả ngắn</label>
              <input
                type="text"
                value={editing.description}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                placeholder="Dùng trong tình huống nào..."
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
              />
            </div>

            {/* Danh sách biến bấm để chèn vào nội dung */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-600">
                Bấm vào biến để chèn vào nội dung:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATE_VARIABLES.map((v) => (
                  <button
                    key={v.token}
                    type="button"
                    onClick={() => handleInsertVariable(v.token)}
                    className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-bold text-sky-900 active:bg-sky-200"
                    title={`Chèn ${v.token} (vd: ${v.example})`}
                  >
                    + {v.label} <span className="font-mono text-[10px] text-sky-600">{v.token}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Nội dung tin nhắn *</label>
              <textarea
                ref={bodyTextareaRef}
                rows={5}
                value={editing.body}
                onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                placeholder="Nhập nội dung tin nhắn mẫu..."
                className="w-full rounded-2xl border border-slate-300 p-3 text-sm leading-relaxed focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            {/* Khung Xem trước với 1 khách thật đã qua textClean */}
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-emerald-900">
                <Eye className="h-4 w-4 text-emerald-700" />
                Xem trước {realSample ? '(từ 1 khách thật • đã làm sạch textClean)' : '(mẫu ví dụ • đã làm sạch textClean)'}
              </div>
              <div className="rounded-xl bg-white p-2.5 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap border border-emerald-100">
                {previewText}
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
            >
              <CheckCircle2 className="h-5 w-5" />
              {busy ? 'Đang lưu...' : 'Lưu mẫu tin nhắn'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
