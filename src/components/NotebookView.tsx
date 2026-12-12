import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Copy,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type { NotebookEntry } from '../types/models';
import { formatDateTimeVN } from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import { filterAndSortNotebook } from '../utils/templatesNotebookLogic';
import { getLocalDeviceId, newUUID } from '../utils/uuid';

interface NotebookViewProps {
  onBack: () => void;
  onOpenKnowledgeQa?: () => void;
  onNotify: (msg: string) => void;
}

interface EditingNoteState {
  id?: string;
  title: string;
  content: string;
  pinned: boolean;
}

export function NotebookView({ onBack, onOpenKnowledgeQa, onNotify }: NotebookViewProps) {
  const entries =
    useLiveQuery(() => db.notebook.filter((x) => !x.deleted).toArray(), []) ?? [];

  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingNoteState | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(
    () => filterAndSortNotebook(entries, search),
    [entries, search]
  );

  function openNewModal() {
    setEditing({ title: '', content: '', pinned: false });
  }

  function openEditModal(entry: NotebookEntry) {
    setEditing({
      id: entry.id,
      title: entry.title,
      content: entry.content,
      pinned: Boolean(entry.pinned),
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || busy) return;
    if (!editing.title.trim() && !editing.content.trim()) {
      onNotify('Hãy nhập Tiêu đề hoặc Nội dung ghi chú.');
      return;
    }

    setBusy(true);
    try {
      const nowISO = new Date().toISOString();
      const deviceId = getLocalDeviceId();
      const existing = editing.id ? await db.notebook.get(editing.id) : undefined;
      const record: NotebookEntry = {
        ...(existing ?? {}),
        id: existing?.id ?? newUUID(),
        title: editing.title.trim() || 'Ghi chú không tiêu đề',
        content: editing.content.trim(),
        pinned: editing.pinned,
        createdAt: existing?.createdAt ?? nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      };
      await db.notebook.put(record);
      setEditing(null);
      setExpandedId(record.id);
      onNotify(editing.id ? 'Đã cập nhật mục Sổ tay!' : 'Đã thêm mục Sổ tay mới!');
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePin(entry: NotebookEntry) {
    const nextPinned = !entry.pinned;
    await db.notebook.put({
      ...entry,
      pinned: nextPinned,
      updatedAt: new Date().toISOString(),
      deviceId: getLocalDeviceId(),
    });
    onNotify(nextPinned ? `Đã ghim "${entry.title}" lên đầu.` : `Đã bỏ ghim "${entry.title}".`);
  }

  async function handleDelete(entry: NotebookEntry) {
    const ok = window.confirm(`Bạn chắc chắn muốn xóa mục sổ tay "${entry.title}"?`);
    if (!ok) return;
    await db.notebook.put({
      ...entry,
      deleted: true,
      updatedAt: new Date().toISOString(),
      deviceId: getLocalDeviceId(),
    });
    if (expandedId === entry.id) setExpandedId(null);
    onNotify(`Đã xóa "${entry.title}".`);
  }

  async function handleCopyNote(entry: NotebookEntry) {
    const text = `${entry.title}\n${entry.content}`.trim();
    const ok = await copyToClipboard(text);
    onNotify(ok ? 'Đã sao chép nội dung ghi chú!' : 'Không thể sao chép.');
  }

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
          Thêm ghi chú
        </button>
      </div>

      {/* Tìm kiếm không dấu + Hỏi đáp Sổ tay AI (Chặng 6C) */}
      {onOpenKnowledgeQa && (
        <button
          type="button"
          onClick={onOpenKnowledgeQa}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-sky-600 text-xs font-extrabold text-white shadow-xs active:opacity-90"
        >
          <Sparkles className="h-4 w-4" />
          Hỏi đáp Sổ tay & Kỹ thuật bằng AI (trích dẫn đúng nguồn)
        </button>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Tìm trong Sổ tay (gõ không dấu cũng ra, vd: lich thay loi)..."
          className="h-12 w-full rounded-2xl border border-slate-200 bg-white pl-10 pr-3 text-sm focus:border-sky-500 focus:outline-none"
        />
      </div>

      {/* Danh sách mục Sổ tay */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2.5">
          <BookOpen className="mx-auto h-9 w-9 text-slate-300" />
          <div className="text-sm font-extrabold text-slate-700">
            {search.trim() ? 'Không tìm thấy ghi chú khớp từ khóa' : 'Sổ tay chưa có ghi chú nào'}
          </div>
          <p className="text-xs text-slate-500">
            Lưu bảng lịch thay lõi khuyến nghị, mẹo xử lý lỗi máy, giá báo nhanh hoặc ghi chú kỹ thuật dùng offline.
          </p>
          {!search.trim() && (
            <button
              type="button"
              onClick={openNewModal}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white"
            >
              <Plus className="h-4 w-4" />
              Tạo ghi chú đầu tiên
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((entry) => {
            const isExpanded = expandedId === entry.id;
            return (
              <article
                key={entry.id}
                className={`rounded-3xl border bg-white p-4 shadow-xs space-y-2.5 ${
                  entry.pinned ? 'border-amber-300 ring-1 ring-amber-100' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.pinned && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                          <Pin className="h-2.5 w-2.5" />
                          Đã ghim
                        </span>
                      )}
                      <h3 className="text-base font-extrabold text-slate-900">{entry.title}</h3>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Cập nhật: {formatDateTimeVN(entry.updatedAt)}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTogglePin(entry)}
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                      entry.pinned
                        ? 'border-amber-300 bg-amber-50 text-amber-700'
                        : 'border-slate-200 bg-slate-50 text-slate-500'
                    }`}
                    title={entry.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}
                    aria-label={entry.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}
                  >
                    {entry.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                  className="w-full text-left"
                >
                  <pre
                    className={`rounded-2xl bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-700 whitespace-pre-wrap break-words ${
                      isExpanded ? '' : 'line-clamp-5'
                    }`}
                  >
                    {entry.content}
                  </pre>
                  {!isExpanded && entry.content.length > 180 && (
                    <div className="mt-1 text-right text-[11px] font-bold text-sky-700">
                      Chạm để xem toàn bộ
                    </div>
                  )}
                </button>

                <div className="grid grid-cols-3 gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyNote(entry)}
                    className="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 active:bg-slate-100"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Chép
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(entry)}
                    className="flex h-10 items-center justify-center gap-1 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Sửa
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(entry)}
                    className="flex h-10 items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 active:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Xóa
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal Thêm / Sửa mục Sổ tay */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <form
            onSubmit={handleSave}
            className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">
                {editing.id ? 'Sửa mục Sổ tay' : 'Thêm ghi chú Sổ tay'}
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Tiêu đề *</label>
              <input
                type="text"
                value={editing.title}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                placeholder="Ví dụ: Lịch thay lõi khuyến nghị / Mẹo xử lý máy kêu..."
                className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-sm font-bold"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Nội dung *</label>
              <textarea
                rows={7}
                value={editing.content}
                onChange={(e) => setEditing({ ...editing, content: e.target.value })}
                placeholder="Nhập nội dung ghi chú..."
                className="w-full rounded-2xl border border-slate-300 p-3 text-sm leading-relaxed focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            <label className="flex min-h-[44px] items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5">
              <input
                type="checkbox"
                checked={editing.pinned}
                onChange={(e) => setEditing({ ...editing, pinned: e.target.checked })}
                className="h-5 w-5 accent-amber-600"
              />
              <span className="text-sm font-bold text-amber-950">
                Ghim mục quan trọng này lên đầu Sổ tay
              </span>
            </label>

            <button
              type="submit"
              disabled={busy}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
            >
              <CheckCircle2 className="h-5 w-5" />
              {busy ? 'Đang lưu...' : 'Lưu ghi chú'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
