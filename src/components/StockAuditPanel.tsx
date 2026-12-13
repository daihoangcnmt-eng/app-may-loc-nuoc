import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  History,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Share2,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type {
  AppSettings,
  MaterialGroup,
  StockAudit,
  StockAuditDraft,
  StockAuditReason,
  StockMovement,
} from '../types/models';
import { formatDateTimeVN, formatDateVN, formatMoney, MATERIAL_GROUP_LABELS, todayISO } from '../utils/format';
import {
  cancelAuditSessionDraft,
  finalizeStockAuditSession,
  saveAuditDraftLocal,
  startOrResumeAuditSession,
  undoLatestStockAudit,
} from '../utils/inventoryActions';
import {
  buildAuditCountSheetText,
  buildStockAuditSessionPreview,
  canUndoStockAudit,
  isAuditLockedByOtherDevice,
  MATERIAL_GROUP_ORDER,
  STOCK_AUDIT_REASON_LABELS,
  type InventorySnapshot,
  type MaterialInventorySummary,
} from '../utils/inventoryEngine';
import { copyToClipboard } from '../utils/messaging';
import { stripVietnameseAccents } from '../utils/templatesNotebookLogic';
import { getLocalDeviceId } from '../utils/uuid';

interface StockAuditPanelProps {
  snapshot: InventorySnapshot;
  stockMovements: StockMovement[];
  stockAudits: StockAudit[];
  settings: AppSettings;
  initialSubMode?: 'session' | 'history';
  onNotify: (msg: string) => void;
}

const REASON_KEYS: StockAuditReason[] = [
  'dung_chua_ghi',
  'nhap_chua_ghi',
  'hong_bao_hanh',
  'cho_tang',
  'khong_ro',
];

type AuditFilter = 'all' | 'uncounted' | 'counted' | 'discrepant';

export function StockAuditPanel({
  snapshot,
  stockMovements,
  stockAudits,
  settings,
  initialSubMode = 'session',
  onNotify,
}: StockAuditPanelProps) {
  const activeDraft = useLiveQuery(() => db.stockAuditDrafts.get('active'), []);
  const today = todayISO();
  const localDeviceId = settings.deviceId || getLocalDeviceId();

  const [mode, setMode] = useState<'session' | 'history'>(initialSubMode);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AuditFilter>('all');
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [keepUncounted, setKeepUncounted] = useState(false);
  const [isInitialBaseline, setIsInitialBaseline] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportingSheet, setExportingSheet] = useState(false);
  const [viewingAudit, setViewingAudit] = useState<StockAudit | null>(null);
  const [undoingId, setUndoingId] = useState<string | null>(null);

  const lockStatus = useMemo(
    () =>
      isAuditLockedByOtherDevice({
        lock: settings.activeAuditLock,
        localDeviceId,
      }),
    [settings.activeAuditLock, localDeviceId]
  );

  const sortedAudits = useMemo(
    () =>
      [...stockAudits]
        .filter((a) => !a.deleted)
        .sort((a, b) =>
          (b.completedAt || b.auditDate || '').localeCompare(a.completedAt || a.auditDate || '')
        ),
    [stockAudits]
  );
  const hasPreviousAudit = sortedAudits.length > 0;

  const preview = useMemo(() => {
    if (!activeDraft) return null;
    return buildStockAuditSessionPreview({
      snapshot,
      stockMovements,
      entries: activeDraft.entries || {},
      sessionDeviceId: activeDraft.deviceId || localDeviceId,
      startedAt: activeDraft.startedAt,
      auditDate: activeDraft.auditDate || today,
      keepUncountedAsAppQty: true,
    });
  }, [activeDraft, snapshot, stockMovements, localDeviceId, today]);

  const previewItemByMat = useMemo(
    () => new Map((preview?.items ?? []).map((it) => [it.materialId, it])),
    [preview]
  );

  // Nhóm vật tư theo MaterialGroup + tìm kiếm không dấu + lọc
  const groupedItems = useMemo(() => {
    const q = stripVietnameseAccents(search.trim());
    const entries = activeDraft?.entries ?? {};

    const filtered = snapshot.items.filter((item) => {
      const entry = entries[item.material.id];
      const hasCount =
        entry !== undefined &&
        typeof entry.countedQty === 'number' &&
        Number.isFinite(entry.countedQty);
      const pvItem = previewItemByMat.get(item.material.id);
      const diff = pvItem?.diff ?? 0;

      if (filter === 'uncounted' && hasCount) return false;
      if (filter === 'counted' && !hasCount) return false;
      if (filter === 'discrepant' && diff === 0) return false;
      if (!q) return true;
      return (
        stripVietnameseAccents(item.material.name).includes(q) ||
        stripVietnameseAccents(MATERIAL_GROUP_LABELS[item.material.group]).includes(q)
      );
    });

    const byGroup = new Map<MaterialGroup, MaterialInventorySummary[]>();
    for (const it of filtered) {
      const arr = byGroup.get(it.material.group) ?? [];
      arr.push(it);
      byGroup.set(it.material.group, arr);
    }

    return MATERIAL_GROUP_ORDER.map((grp) => ({
      group: grp,
      label: MATERIAL_GROUP_LABELS[grp],
      items: byGroup.get(grp) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [snapshot.items, search, filter, activeDraft, previewItemByMat]);

  async function handleStartSession(forceTakeover = false) {
    const res = await startOrResumeAuditSession({ auditDate: today, forceTakeover });
    if (!res.ok) {
      onNotify(`Đang có phiên kiểm kho trên máy khác (${res.otherDeviceName}).`);
      return;
    }
    setMode('session');
    onNotify(res.resumed ? 'Đã mở tiếp phiên kiểm kho đang đếm dở.' : 'Đã bắt đầu phiên kiểm kho mới!');
  }

  async function updateDraftEntry(
    materialId: string,
    patch: { countedQty?: number | null; reason?: StockAuditReason | null; note?: string }
  ) {
    if (!activeDraft) return;
    const prevEntry = activeDraft.entries[materialId];
    const nowISO = new Date().toISOString();
    const nextEntries = { ...activeDraft.entries };

    if (patch.countedQty === null) {
      delete nextEntries[materialId];
    } else {
      nextEntries[materialId] = {
        countedQty:
          patch.countedQty !== undefined ? Math.max(0, Math.round(patch.countedQty)) : prevEntry?.countedQty,
        reason:
          patch.reason === null
            ? undefined
            : patch.reason !== undefined
              ? patch.reason
              : prevEntry?.reason,
        note: patch.note !== undefined ? patch.note : prevEntry?.note,
        updatedAt: nowISO,
      };
    }

    const nextDraft: StockAuditDraft = {
      ...activeDraft,
      entries: nextEntries,
      updatedAt: nowISO,
    };
    await saveAuditDraftLocal(nextDraft);
  }

  async function handleUpdateDraftMeta(patch: Partial<Pick<StockAuditDraft, 'auditDate' | 'note'>>) {
    if (!activeDraft) return;
    await saveAuditDraftLocal({
      ...activeDraft,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  }

  async function handleCancelSession() {
    const ok = window.confirm(
      'Hủy phiên kiểm kho đang đếm dở này? Toàn bộ số đếm nháp chưa chốt sẽ bị xóa.'
    );
    if (!ok) return;
    await cancelAuditSessionDraft();
    setShowSummaryModal(false);
    onNotify('Đã hủy phiên kiểm kho nháp.');
  }

  async function handleFinalizeAudit() {
    if (!activeDraft || !preview || saving) return;
    if (!keepUncounted && preview.uncountedCount > 0) {
      onNotify(
        `Còn ${preview.uncountedCount} vật tư chưa đếm. Hãy đếm hết hoặc chọn "Món chưa đếm giữ nguyên số app".`
      );
      return;
    }
    setSaving(true);
    try {
      const res = await finalizeStockAuditSession({
        draft: activeDraft,
        keepUncountedAsAppQty: keepUncounted,
        isInitialBaseline: !hasPreviousAudit ? isInitialBaseline : false,
        note: activeDraft.note,
      });
      setShowSummaryModal(false);
      setKeepUncounted(false);
      setViewingAudit(res.audit);
      setMode('history');
      onNotify(
        `Đã chốt mốc kiểm kho ngày ${formatDateVN(res.audit.auditDate)} (${res.audit.discrepantCount} món lệch)!`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể chốt phiên kiểm kho.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUndoAudit(audit: StockAudit) {
    const check = canUndoStockAudit({ audit, allAudits: stockAudits, todayISO: today });
    if (!check.allowed) {
      onNotify(check.reason || 'Không thể hoàn tác lần kiểm kho này.');
      return;
    }
    const ok = window.confirm(
      `Hoàn tác lần kiểm kho ngày ${formatDateVN(audit.auditDate)}?\n\nTồn kho sẽ tự quay về tính theo mốc trước đó (hoặc sổ nhập/xuất cũ). Các dòng Kiểm kê gắn với lần này cũng được gỡ bỏ.`
    );
    if (!ok) return;

    setUndoingId(audit.id);
    try {
      await undoLatestStockAudit(audit.id);
      setViewingAudit(null);
      onNotify('Đã hoàn tác lần kiểm kho gần nhất!');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể hoàn tác.');
    } finally {
      setUndoingId(null);
    }
  }

  async function handleCopyCountSheetText() {
    const text = buildAuditCountSheetText({
      snapshot,
      auditDate: activeDraft?.auditDate || today,
      includeAppQty: true,
    });
    const ok = await copyToClipboard(text);
    onNotify(ok ? 'Đã chép danh sách đếm kiểm kho (dạng chữ)!' : 'Không thể sao chép.');
  }

  async function handleExportCountSheetImage() {
    if (exportingSheet) return;
    setExportingSheet(true);
    try {
      const { renderAuditCountSheetImage } = await import('../utils/auditCountSheetImage');
      const { blob, filename } = await renderAuditCountSheetImage({
        snapshot,
        auditDate: activeDraft?.auditDate || today,
        includeAppQty: true,
      });
      const file = new File([blob], filename, { type: 'image/png' });
      const nav = navigator as Navigator & {
        canShare?: (data?: ShareData) => boolean;
      };
      if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
        await nav.share({
          files: [file],
          title: 'Phiếu đếm kiểm kho',
        });
        onNotify('Đã mở chia sẻ ảnh danh sách đếm!');
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        onNotify(`Đã tải ảnh danh sách đếm: ${filename}`);
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onNotify('Không thể xuất ảnh danh sách đếm.');
      }
    } finally {
      setExportingSheet(false);
    }
  }

  return (
    <div className="space-y-3.5">
      {/* Thanh chuyển 2 mục: Phiên kiểm kho / Lịch sử kiểm kho */}
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-slate-200 bg-white p-1 shadow-2xs">
        <button
          type="button"
          onClick={() => setMode('session')}
          className={`flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
            mode === 'session' ? 'bg-violet-600 text-white' : 'text-slate-600'
          }`}
        >
          <ClipboardCheck className="h-4 w-4" />
          Phiên kiểm kho
          {activeDraft && (
            <span className="rounded-full bg-amber-300 px-1.5 py-0.5 text-[10px] font-black text-amber-950">
              Đang đếm
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMode('history')}
          className={`flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
            mode === 'history' ? 'bg-violet-600 text-white' : 'text-slate-600'
          }`}
        >
          <History className="h-4 w-4" />
          Lịch sử kiểm kho ({sortedAudits.length})
        </button>
      </div>

      {/* ================================================================= */}
      {/* CHẾ ĐỘ 1: PHIÊN KIỂM KHO                                           */}
      {/* ================================================================= */}
      {mode === 'session' && (
        <div className="space-y-3.5">
          {/* Cảnh báo khóa nếu máy kia đang mở phiên kiểm kho */}
          {lockStatus.locked && !activeDraft && (
            <section className="rounded-3xl border-2 border-amber-300 bg-amber-50 p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div>
                  <h3 className="text-sm font-extrabold text-amber-950">
                    Đang có phiên kiểm kho trên máy khác
                  </h3>
                  <p className="mt-1 text-xs text-amber-900">
                    Thiết bị <strong>{lockStatus.deviceName}</strong> đang đếm kho
                    {lockStatus.startedAt ? ` (bắt đầu ${formatDateTimeVN(lockStatus.startedAt)})` : ''}.
                    Để tránh đếm trùng 2 máy, hãy hoàn tất hoặc hủy trên máy kia trước.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const ok = window.confirm(
                    `Chắc chắn máy "${lockStatus.deviceName}" đã dừng kiểm kho? Bấm OK để mở phiên kiểm kho mới trên máy này.`
                  );
                  if (ok) void handleStartSession(true);
                }}
                className="h-10 w-full rounded-xl border border-amber-400 bg-white text-xs font-extrabold text-amber-900 active:bg-amber-100"
              >
                Máy kia đã dừng — mở khóa kiểm kho trên máy này
              </button>
            </section>
          )}

          {/* Chưa mở phiên: nút Bắt đầu + Xuất danh sách đếm */}
          {!activeDraft && !lockStatus.locked && (
            <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-violet-100 text-violet-700">
                  <ClipboardCheck className="h-6 w-6" />
                </span>
                <div className="space-y-1">
                  <h2 className="text-base font-extrabold text-slate-900">
                    Kiểm kho chốt mốc chuẩn tháng
                  </h2>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Đếm thực tế các vật tư trong kho, app chốt làm <strong>MỐC CHUẨN</strong>. Từ đó về sau:{' '}
                    <em>Tồn hiện tại = Số đếm ở mốc + Nhập sau mốc − Xuất sau mốc</em>. Lịch sử cũ vẫn giữ nguyên.
                  </p>
                </div>
              </div>

              {snapshot.latestAudit ? (
                <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-900">
                  Mốc chuẩn hiện tại: kiểm kho ngày{' '}
                  <strong>{formatDateVN(snapshot.latestAudit.auditDate)}</strong> (
                  {snapshot.latestAudit.discrepantCount} món lệch)
                </div>
              ) : (
                <div className="rounded-2xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900">
                  Chưa có mốc kiểm kho – tồn kho đang theo file Excel cũ.
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleStartSession(false)}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-violet-600 text-sm font-extrabold text-white shadow-sm active:bg-violet-700"
              >
                <ClipboardCheck className="h-5 w-5" />
                Bắt đầu phiên kiểm kho ({snapshot.items.length} vật tư)
              </button>

              <div className="pt-1 border-t border-slate-100 space-y-2">
                <div className="text-[11px] font-bold text-slate-500">
                  Xuất danh sách đếm để in hoặc xem khi đếm ở kho:
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={exportingSheet}
                    onClick={() => void handleExportCountSheetImage()}
                    className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-extrabold text-slate-700 active:bg-slate-100"
                  >
                    <Share2 className="h-3.5 w-3.5 text-sky-600" />
                    {exportingSheet ? 'Đang tạo ảnh...' : 'Xuất ảnh DS đếm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyCountSheetText()}
                    className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-extrabold text-slate-700 active:bg-slate-100"
                  >
                    <Copy className="h-3.5 w-3.5 text-violet-600" />
                    Chép chữ DS đếm
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Đang mở phiên kiểm kho */}
          {activeDraft && preview && (
            <>
              {/* Header phiên đang đếm + tiến độ + xuất danh sách */}
              <section className="rounded-3xl border border-violet-200 bg-white p-3.5 shadow-xs space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-lg bg-violet-100 px-2 py-0.5 text-[11px] font-extrabold text-violet-800">
                        Đang đếm • tự lưu nháp
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {preview.countedCount}/{preview.totalCount} món
                      </span>
                    </div>
                    <h2 className="mt-1 text-base font-extrabold text-slate-900">
                      Phiên kiểm kho {formatDateVN(activeDraft.auditDate)}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCancelSession()}
                    className="rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-extrabold text-rose-700"
                  >
                    Hủy phiên
                  </button>
                </div>

                {/* Thanh tiến độ */}
                <div className="space-y-1">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-violet-600 transition-all"
                      style={{
                        width: `${preview.totalCount > 0 ? Math.round((preview.countedCount / preview.totalCount) * 100) : 0}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
                    <span>Đã đếm: {preview.countedCount}</span>
                    <span>Còn lại: {preview.uncountedCount}</span>
                    <span className={preview.discrepantCount > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                      Lệch: {preview.discrepantCount} món
                    </span>
                  </div>
                </div>

                {/* Cảnh báo nếu máy kia vừa phát sinh nhập/xuất trong lúc đang đếm */}
                {preview.concurrentMovements.length > 0 && (
                  <div className="rounded-2xl border border-sky-300 bg-sky-50 p-2.5 text-xs text-sky-900">
                    <div className="font-extrabold">
                      Máy khác vừa có {preview.concurrentMovements.length} phát sinh trong lúc bạn đếm:
                    </div>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-[11px]">
                      {preview.concurrentSummary.slice(0, 4).map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                    <div className="mt-1 text-[11px] text-sky-700">
                      Khi chốt, app sẽ tự cộng/trừ tiếp các phát sinh này lên số bạn đếm.
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-500">Ngày kiểm</label>
                    <input
                      type="date"
                      value={activeDraft.auditDate}
                      onChange={(e) => void handleUpdateDraftMeta({ auditDate: e.target.value })}
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-500">
                      Xuất danh sách đếm
                    </label>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        disabled={exportingSheet}
                        onClick={() => void handleExportCountSheetImage()}
                        className="flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-700"
                      >
                        <Download className="h-3.5 w-3.5 text-sky-600" />
                        Ảnh
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyCountSheetText()}
                        className="flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-700"
                      >
                        <Copy className="h-3.5 w-3.5 text-violet-600" />
                        Chữ
                      </button>
                    </div>
                  </div>
                </div>

                {/* Tìm kiếm + bộ lọc */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Tìm vật tư không dấu (vd: karofi duo, mang ro)..."
                    className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-8 text-xs font-semibold"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: 'all', label: `Tất cả (${preview.totalCount})` },
                      { key: 'uncounted', label: `Chưa đếm (${preview.uncountedCount})` },
                      { key: 'counted', label: `Đã đếm (${preview.countedCount})` },
                      { key: 'discrepant', label: `Lệch (${preview.discrepantCount})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setFilter(f.key)}
                      className={`rounded-xl px-2.5 py-1 text-[11px] font-extrabold ${
                        filter === f.key
                          ? 'bg-violet-600 text-white'
                          : 'border border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </section>

              {/* Thanh Hoàn tất dính trên cùng */}
              <div className="sticky top-[68px] z-20 flex items-center justify-between gap-2 rounded-2xl border-2 border-violet-500 bg-violet-700 p-3 text-white shadow-lg">
                <div className="text-xs leading-tight">
                  <div className="font-extrabold">
                    Đã đếm {preview.countedCount}/{preview.totalCount} vật tư
                  </div>
                  <div className="text-[11px] text-violet-100">
                    {preview.discrepantCount > 0
                      ? `${preview.discrepantCount} món lệch • Thiếu ${formatMoney(preview.totalShortageValue)}`
                      : 'Chưa có món lệch'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setKeepUncounted(false);
                    setIsInitialBaseline(!hasPreviousAudit);
                    setShowSummaryModal(true);
                  }}
                  className="h-10 shrink-0 rounded-xl bg-white px-3.5 text-xs font-extrabold text-violet-800 active:bg-violet-50"
                >
                  Hoàn tất kiểm kho
                </button>
              </div>

              {/* Danh sách vật tư nhóm theo loại */}
              {groupedItems.length === 0 ? (
                <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                  Không có vật tư nào khớp bộ lọc hiện tại.
                </div>
              ) : (
                <div className="space-y-4">
                  {groupedItems.map((grp) => (
                    <section key={grp.group} className="space-y-2">
                      <h3 className="px-1 text-xs font-extrabold uppercase tracking-wide text-slate-500">
                        {grp.label} ({grp.items.length})
                      </h3>

                      <div className="space-y-2">
                        {grp.items.map((item) => {
                          const entry = activeDraft.entries[item.material.id];
                          const pvItem = previewItemByMat.get(item.material.id);
                          const appQty = pvItem?.appQty ?? item.stockQty;
                          const hasCount =
                            entry !== undefined &&
                            typeof entry.countedQty === 'number' &&
                            Number.isFinite(entry.countedQty);
                          const countedVal = hasCount ? entry!.countedQty! : undefined;
                          const diff = hasCount ? countedVal! - appQty : 0;

                          return (
                            <div
                              key={item.material.id}
                              className={`rounded-2xl border p-3 space-y-2.5 transition-colors ${
                                diff < 0
                                  ? 'border-rose-300 bg-rose-50/50'
                                  : diff > 0
                                    ? 'border-emerald-300 bg-emerald-50/50'
                                    : hasCount
                                      ? 'border-sky-200 bg-sky-50/30'
                                      : 'border-slate-200 bg-white'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    {hasCount && (
                                      <CheckCircle2
                                        className={`h-4 w-4 shrink-0 ${
                                          diff === 0
                                            ? 'text-emerald-600'
                                            : diff < 0
                                              ? 'text-rose-600'
                                              : 'text-sky-600'
                                        }`}
                                      />
                                    )}
                                    <span className="text-sm font-extrabold text-slate-900">
                                      {item.material.name}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                                    <span className="text-slate-400 font-semibold">
                                      App: <strong className="text-slate-500">{appQty} {item.unit}</strong>
                                    </span>
                                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                                      ĐVT: {item.unit}
                                    </span>
                                    {hasCount && diff !== 0 && (
                                      <span
                                        className={`rounded-md px-1.5 py-0.5 text-[11px] font-extrabold ${
                                          diff < 0
                                            ? 'bg-rose-100 text-rose-800'
                                            : 'bg-emerald-100 text-emerald-800'
                                        }`}
                                      >
                                        {diff > 0 ? `+${diff}` : diff} {item.unit} (
                                        {diff > 0 ? '+' : '−'}
                                        {formatMoney(Math.abs(diff * (pvItem?.unitCost ?? item.avgCost)))})
                                      </span>
                                    )}
                                    {hasCount && diff === 0 && (
                                      <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-extrabold text-emerald-800">
                                        Khớp ✓
                                      </span>
                                    )}
                                  </div>
                                </div>

                                {/* Nút 1 chạm "Khớp với app" */}
                                <button
                                  type="button"
                                  onClick={() =>
                                    void updateDraftEntry(item.material.id, {
                                      countedQty: Math.max(0, appQty),
                                      reason: null,
                                    })
                                  }
                                  className={`h-8 shrink-0 rounded-xl px-2.5 text-[11px] font-extrabold ${
                                    hasCount && diff === 0
                                      ? 'bg-emerald-600 text-white'
                                      : 'border border-slate-300 bg-white text-slate-700 active:bg-emerald-50'
                                  }`}
                                >
                                  Khớp với app
                                </button>
                              </div>

                              {/* Ô nhập số thực tế với nút - / + */}
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  aria-label="Giảm 1"
                                  onClick={() => {
                                    const base = hasCount ? countedVal! : Math.max(0, appQty);
                                    void updateDraftEntry(item.material.id, {
                                      countedQty: Math.max(0, base - 1),
                                    });
                                  }}
                                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 active:bg-slate-100"
                                >
                                  <Minus className="h-4 w-4" />
                                </button>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min={0}
                                  value={hasCount ? String(countedVal) : ''}
                                  placeholder={`Nhập số đếm (${item.unit})...`}
                                  onChange={(e) => {
                                    const val = e.target.value.trim();
                                    if (val === '') {
                                      void updateDraftEntry(item.material.id, { countedQty: null });
                                      return;
                                    }
                                    const num = Number(val);
                                    if (Number.isFinite(num)) {
                                      void updateDraftEntry(item.material.id, {
                                        countedQty: Math.max(0, Math.round(num)),
                                      });
                                    }
                                  }}
                                  className="h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-center text-base font-black text-slate-900"
                                />
                                <button
                                  type="button"
                                  aria-label="Tăng 1"
                                  onClick={() => {
                                    const base = hasCount ? countedVal! : Math.max(0, appQty);
                                    void updateDraftEntry(item.material.id, {
                                      countedQty: base + 1,
                                    });
                                  }}
                                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 active:bg-slate-100"
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>

                              {/* Lý do lệch (chip nhanh tùy chọn — chỉ hiện khi có chênh lệch) */}
                              {hasCount && diff !== 0 && (
                                <div className="space-y-1.5 pt-1 border-t border-slate-200/70">
                                  <div className="text-[11px] font-bold text-slate-500">
                                    Lý do lệch (tùy chọn):
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {REASON_KEYS.map((rk) => {
                                      const selected = entry?.reason === rk;
                                      return (
                                        <button
                                          key={rk}
                                          type="button"
                                          onClick={() =>
                                            void updateDraftEntry(item.material.id, {
                                              reason: selected ? null : rk,
                                            })
                                          }
                                          className={`rounded-lg px-2 py-1 text-[11px] font-bold ${
                                            selected
                                              ? 'bg-violet-600 text-white'
                                              : 'border border-slate-200 bg-white text-slate-600'
                                          }`}
                                        >
                                          {STOCK_AUDIT_REASON_LABELS[rk]}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* CHẾ ĐỘ 2: LỊCH SỬ KIỂM KHO                                         */}
      {/* ================================================================= */}
      {mode === 'history' && (
        <div className="space-y-2.5">
          {sortedAudits.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              Chưa có lần kiểm kho chốt mốc nào. Hãy bấm tab <strong>Phiên kiểm kho</strong> để bắt đầu.
            </div>
          ) : (
            sortedAudits.map((audit, idx) => {
              const undoCheck = canUndoStockAudit({
                audit,
                allAudits: stockAudits,
                todayISO: today,
              });
              return (
                <button
                  key={audit.id}
                  type="button"
                  onClick={() => setViewingAudit(audit)}
                  className="w-full rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-2xs active:bg-slate-50 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-lg bg-violet-100 px-2 py-0.5 text-xs font-extrabold text-violet-800">
                          Tháng {Number(audit.monthKey.slice(5, 7))}/{audit.monthKey.slice(0, 4)}
                        </span>
                        <span className="text-xs font-bold text-slate-500">
                          {formatDateVN(audit.auditDate)}
                        </span>
                        {idx === 0 && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                            Mốc chuẩn hiện tại
                          </span>
                        )}
                        {audit.isInitialBaseline && (
                          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-sky-800">
                            Mốc ban đầu
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-slate-600">
                        {audit.discrepantCount > 0 ? (
                          <>
                            <strong className="text-slate-900">{audit.discrepantCount} món lệch</strong>
                            {audit.totalShortageQty > 0 && ` • Thiếu ${audit.totalShortageQty}`}
                            {audit.totalSurplusQty > 0 && ` • Thừa ${audit.totalSurplusQty}`}
                          </>
                        ) : (
                          <span className="font-bold text-emerald-700">Khớp 100% sổ app ✓</span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div
                        className={`text-sm font-black ${
                          audit.netDiffValue < 0
                            ? 'text-rose-700'
                            : audit.netDiffValue > 0
                              ? 'text-emerald-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {audit.netDiffValue > 0 ? '+' : ''}
                        {formatMoney(audit.netDiffValue)}
                      </div>
                      <div className="text-[10px] font-bold text-sky-600">
                        {undoCheck.allowed ? 'Chi tiết / Hoàn tác ›' : 'Chi tiết ›'}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL TÓM TẮT HOÀN TẤT PHIÊN KIỂM KHO                              */}
      {/* ================================================================= */}
      {showSummaryModal && activeDraft && preview && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="rounded-lg bg-violet-100 px-2 py-0.5 text-xs font-extrabold text-violet-800">
                  Tóm tắt chốt kiểm kho
                </span>
                <h3 className="mt-1 text-lg font-extrabold text-slate-900">
                  Ngày {formatDateVN(activeDraft.auditDate)}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowSummaryModal(false)}
                className="rounded-xl bg-slate-100 p-2 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 4 ô số liệu chênh lệch */}
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-2xl bg-slate-50 p-2.5">
                <div className="text-[11px] font-semibold text-slate-500">Số món lệch</div>
                <div className="text-lg font-black text-slate-900">{preview.discrepantCount}</div>
              </div>
              <div className="rounded-2xl bg-slate-50 p-2.5">
                <div className="text-[11px] font-semibold text-slate-500">Đã đếm</div>
                <div className="text-lg font-black text-violet-700">
                  {preview.countedCount}/{preview.totalCount}
                </div>
              </div>
              <div className="rounded-2xl bg-rose-50 p-2.5 text-rose-900">
                <div className="text-[11px] font-semibold text-rose-700">Thiếu (Hao hụt)</div>
                <div className="text-base font-black">
                  −{preview.totalShortageQty} ({formatMoney(preview.totalShortageValue)})
                </div>
              </div>
              <div className="rounded-2xl bg-emerald-50 p-2.5 text-emerald-900">
                <div className="text-[11px] font-semibold text-emerald-700">Thừa</div>
                <div className="text-base font-black">
                  +{preview.totalSurplusQty} ({formatMoney(preview.totalSurplusValue)})
                </div>
              </div>
            </div>

            {/* Công tắc Mốc ban đầu (chỉ hiện khi CHƯA có mốc kiểm kho nào trước đó, mặc định BẬT) */}
            {!hasPreviousAudit && (
              <label className="flex items-start gap-2.5 rounded-2xl border border-sky-300 bg-sky-50 p-3 text-xs text-sky-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isInitialBaseline}
                  onChange={(e) => setIsInitialBaseline(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-sky-600"
                />
                <span>
                  <strong className="block font-extrabold">
                    Đây là mốc ban đầu (sửa số liệu cũ) – không tính hao hụt
                  </strong>
                  <span className="mt-0.5 block text-[11px] text-sky-800">
                    Vẫn chốt làm mốc chuẩn tính tồn kho bình thường, nhưng không cộng vào Hao hụt theo tháng và không đưa vào AI nhận xét kho.
                  </span>
                </span>
              </label>
            )}

            {/* Món chưa đếm */}
            {preview.uncountedCount > 0 && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                <div className="flex items-start gap-2 text-xs text-amber-950">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    Còn <strong>{preview.uncountedCount} vật tư chưa đếm</strong>. Hãy quay lại đếm hết hoặc tích chọn bên dưới:
                  </div>
                </div>
                <label className="flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-xs font-extrabold text-slate-800 border border-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keepUncounted}
                    onChange={(e) => setKeepUncounted(e.target.checked)}
                    className="h-4 w-4 accent-violet-600"
                  />
                  Món chưa đếm giữ nguyên số app
                </label>
              </div>
            )}

            {/* Chuyển động máy kia tạo trong lúc đang đếm */}
            {preview.concurrentMovements.length > 0 && (
              <div className="rounded-2xl border border-sky-300 bg-sky-50 p-3 text-xs text-sky-950 space-y-1">
                <div className="font-extrabold">
                  Đã tự cộng/trừ {preview.concurrentMovements.length} chuyển động từ máy khác trong lúc đếm:
                </div>
                {preview.concurrentSummary.map((s, idx) => (
                  <div key={idx} className="text-[11px]">
                    • {s}
                  </div>
                ))}
              </div>
            )}

            {/* Danh sách món lệch */}
            {preview.discrepantItems.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold text-slate-700">
                  Chi tiết món lệch ({preview.discrepantItems.length}):
                </div>
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {preview.discrepantItems.map((it) => (
                    <div
                      key={it.materialId}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-bold text-slate-900">{it.materialName}</div>
                        <div className="text-[11px] text-slate-500">
                          App {it.appQty} → Đếm {it.countedQty}
                          {it.concurrentDelta
                            ? ` (${it.concurrentDelta > 0 ? `+${it.concurrentDelta}` : it.concurrentDelta} máy kia → Mốc ${it.finalBaselineQty})`
                            : ''}
                          {it.reason ? ` • ${STOCK_AUDIT_REASON_LABELS[it.reason]}` : ''}
                        </div>
                      </div>
                      <div
                        className={`shrink-0 text-right font-extrabold ${
                          it.diff < 0 ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        <div>
                          {it.diff > 0 ? `+${it.diff}` : it.diff} {it.unit}
                        </div>
                        <div className="text-[10px]">{formatMoney(it.diffValue)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">
                Ghi chú kiểm kho (tùy chọn)
              </label>
              <input
                type="text"
                value={activeDraft.note || ''}
                onChange={(e) => void handleUpdateDraftMeta({ note: e.target.value })}
                placeholder="Vd: Kiểm kho đầu tháng, đã kiểm đủ kệ dưới..."
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowSummaryModal(false)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-xs font-extrabold text-slate-700"
              >
                Quay lại đếm
              </button>
              <button
                type="button"
                disabled={saving || (preview.uncountedCount > 0 && !keepUncounted)}
                onClick={() => void handleFinalizeAudit()}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-violet-600 text-xs font-extrabold text-white active:bg-violet-700 disabled:opacity-45"
              >
                <Check className="h-4 w-4" />
                {saving ? 'Đang chốt...' : 'Chốt mốc kiểm kho'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL XEM CHI TIẾT 1 LẦN KIỂM KHO + HOÀN TÁC                       */}
      {/* ================================================================= */}
      {viewingAudit && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-lg bg-violet-100 px-2 py-0.5 text-xs font-extrabold text-violet-800">
                    Kiểm kho • {formatDateVN(viewingAudit.auditDate)}
                  </span>
                  {viewingAudit.isInitialBaseline && (
                    <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-extrabold text-sky-800">
                      Mốc ban đầu
                    </span>
                  )}
                </div>
                <h3 className="mt-1 text-base font-extrabold text-slate-900">
                  Chốt lúc {formatDateTimeVN(viewingAudit.completedAt)}
                </h3>
                {viewingAudit.isInitialBaseline && (
                  <p className="text-[11px] font-semibold text-sky-700">
                    Mốc ban đầu — không tính vào Hao hụt theo tháng
                  </p>
                )}
                {viewingAudit.deviceName && (
                  <p className="text-[11px] text-slate-500">Thiết bị: {viewingAudit.deviceName}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setViewingAudit(null)}
                className="rounded-xl bg-slate-100 p-2 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded-2xl bg-slate-50 p-2">
                <div className="text-[10px] text-slate-500">Món lệch</div>
                <div className="text-base font-black text-slate-900">
                  {viewingAudit.discrepantCount}
                </div>
              </div>
              <div className="rounded-2xl bg-rose-50 p-2 text-rose-800">
                <div className="text-[10px]">Hao hụt (thiếu)</div>
                <div className="text-xs font-black">
                  {formatMoney(viewingAudit.totalShortageValue)}
                </div>
              </div>
              <div className="rounded-2xl bg-emerald-50 p-2 text-emerald-800">
                <div className="text-[10px]">Thừa</div>
                <div className="text-xs font-black">
                  {formatMoney(viewingAudit.totalSurplusValue)}
                </div>
              </div>
            </div>

            {viewingAudit.concurrentSummary && viewingAudit.concurrentSummary.length > 0 && (
              <div className="rounded-2xl border border-sky-200 bg-sky-50 p-2.5 text-[11px] text-sky-900 space-y-0.5">
                <div className="font-extrabold">Phát sinh máy khác trong lúc đếm:</div>
                {viewingAudit.concurrentSummary.map((line, i) => (
                  <div key={i}>• {line}</div>
                ))}
              </div>
            )}

            {viewingAudit.note && (
              <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <strong>Ghi chú:</strong> {viewingAudit.note}
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-xs font-extrabold text-slate-700">
                Chi tiết từng món ({viewingAudit.items.length} vật tư — món lệch lên đầu):
              </div>
              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                {[...viewingAudit.items]
                  .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
                  .map((it) => (
                    <div
                      key={it.materialId}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-xs ${
                        it.diff < 0
                          ? 'border-rose-200 bg-rose-50/50'
                          : it.diff > 0
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-bold text-slate-900">{it.materialName}</div>
                        <div className="text-[11px] text-slate-500">
                          App {it.appQty} → Đếm {it.countedQty}
                          {it.concurrentDelta
                            ? ` (máy kia ${it.concurrentDelta > 0 ? `+${it.concurrentDelta}` : it.concurrentDelta} → Mốc ${it.finalBaselineQty})`
                            : ''}
                          {!it.counted ? ' • Giữ số app' : ''}
                          {it.reason ? ` • ${STOCK_AUDIT_REASON_LABELS[it.reason]}` : ''}
                        </div>
                      </div>
                      <div
                        className={`shrink-0 text-right font-extrabold ${
                          it.diff < 0
                            ? 'text-rose-700'
                            : it.diff > 0
                              ? 'text-emerald-700'
                              : 'text-slate-400'
                        }`}
                      >
                        <div>
                          {it.diff === 0 ? 'Khớp' : `${it.diff > 0 ? `+${it.diff}` : it.diff} ${it.unit}`}
                        </div>
                        {it.diff !== 0 && (
                          <div className="text-[10px]">{formatMoney(it.diffValue)}</div>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            {/* Nút Hoàn tác (chỉ cho lần kiểm kho gần nhất trong vòng 7 ngày) */}
            {(() => {
              const undoCheck = canUndoStockAudit({
                audit: viewingAudit,
                allAudits: stockAudits,
                todayISO: today,
              });
              if (!undoCheck.allowed) {
                return (
                  <div className="rounded-xl bg-slate-100 px-3 py-2 text-center text-[11px] text-slate-500">
                    {undoCheck.reason}
                  </div>
                );
              }
              return (
                <button
                  type="button"
                  disabled={undoingId === viewingAudit.id}
                  onClick={() => void handleUndoAudit(viewingAudit)}
                  className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 text-xs font-extrabold text-rose-700 active:bg-rose-100 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" />
                  {undoingId === viewingAudit.id
                    ? 'Đang hoàn tác...'
                    : 'Hoàn tác lần kiểm kho này (còn trong 7 ngày)'}
                </button>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
