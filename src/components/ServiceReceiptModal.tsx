import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  Copy,
  EyeOff,
  FileImage,
  Image as ImageIcon,
  Save,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runReceiptCommentAI } from '../ai/aiActions';
import type { Job } from '../types/models';
import { trySendWithinLimit } from '../utils/batchLimitDb';
import {
  copyKeywordAndOpenZalo,
  copyToClipboard,
  openZaloChatWithPhone,
} from '../utils/messaging';
import {
  buildServiceReceiptModel,
  buildServiceReceiptSummaryText,
  computeReceiptRecipientSelectionChange,
  renderServiceReceiptImageBlob,
  resolveInitialReceiptRecipient,
  type ReceiptRecipientMode,
} from '../utils/serviceReceiptRenderer';
import { newUUID } from '../utils/uuid';

interface ServiceReceiptModalProps {
  job: Job;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function ServiceReceiptModal({ job, onClose, onNotify }: ServiceReceiptModalProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const apartmentResult = useLiveQuery(
    async () => (await db.apartments.get(job.apartmentId)) ?? null,
    [job.apartmentId]
  );
  const apartmentLoaded = apartmentResult !== undefined;
  const apartment = apartmentResult ?? undefined;
  const machine = useLiveQuery(
    () => (job.machineId ? db.machines.get(job.machineId) : undefined),
    [job.machineId]
  );
  const allJobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials = useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobPhotos =
    useLiveQuery(
      () => db.jobPhotos.where('jobId').equals(job.id).filter((p) => !p.deleted).toArray(),
      [job.id]
    ) ?? [];

  const ownerContact = useMemo(
    () => (apartment?.ownerContactId ? contacts.find((c) => c.id === apartment.ownerContactId) : undefined),
    [apartment, contacts]
  );
  const tenantContact = useMemo(
    () =>
      apartment?.currentTenantContactId
        ? contacts.find((c) => c.id === apartment.currentTenantContactId)
        : undefined,
    [apartment, contacts]
  );
  const fallbackContact = useMemo(
    () => contacts.find((c) => c.id === job.contactId),
    [contacts, job.contactId]
  );

  const initialRecipientInfo = useMemo(
    () =>
      resolveInitialReceiptRecipient({
        apartment,
        ownerContact,
        tenantContact,
      }),
    [apartment, ownerContact, tenantContact]
  );
  const [hasPickedRecipient, setHasPickedRecipient] = useState(false);
  const [pickedRecipientMode, setPickedRecipientMode] = useState<ReceiptRecipientMode | null>(null);
  const recipientMode: ReceiptRecipientMode | null = hasPickedRecipient
    ? pickedRecipientMode
    : apartmentLoaded
      ? initialRecipientInfo.initialRecipient
      : null;
  const canDispatchReceipt = Boolean(apartmentLoaded && recipientMode !== null);
  const [hidePrice, setHidePrice] = useState(false);
  const [includePhotos, setIncludePhotos] = useState(true);
  const [aiComment, setAiComment] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  const [rendered, setRendered] = useState<{
    blob: Blob;
    file: File;
    storageBlob: Blob;
    storageWidth: number;
    storageHeight: number;
    dataUrl: string;
  } | null>(null);
  const [rendering, setRendering] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [savedToHistory, setSavedToHistory] = useState(false);
  const receiptSentCountedRef = useRef(false);

  const beforeAfterPhotos = useMemo(() => {
    const before = jobPhotos.find((p) => p.category === 'truoc' && p.blob);
    const after = jobPhotos.find((p) => p.category === 'sau' && p.blob);
    const arr = [];
    if (before) arr.push(before);
    if (after) arr.push(after);
    if (arr.length === 0) {
      return jobPhotos.filter((p) => p.category !== 'phieu_dich_vu' && p.blob).slice(0, 2);
    }
    return arr;
  }, [jobPhotos]);

  const model = useMemo(
    () =>
      buildServiceReceiptModel({
        job,
        apartment,
        machine,
        ownerContact,
        tenantContact,
        fallbackContact,
        allJobs,
        settings,
        recipientMode: recipientMode ?? 'chu_nha',
        hidePrice,
        aiComment,
        catalogMaterialNames: materials.map((m) => m.name),
      }),
    [job, apartment, machine, ownerContact, tenantContact, fallbackContact, allJobs, settings, recipientMode, hidePrice, aiComment, materials]
  );

  // Chuẩn bị sẵn ảnh + File TRƯỚC KHI bấm Chia sẻ (bắt buộc cho navigator.share trên Android Chrome)
  useEffect(() => {
    let cancelled = false;
    setRendering(true);
    (async () => {
      try {
        const res = await renderServiceReceiptImageBlob({
          model,
          beforeAfterPhotos: includePhotos ? beforeAfterPhotos : [],
        });
        if (!cancelled) {
          setRendered(res);
        }
      } catch (err) {
        if (!cancelled) {
          onNotify(err instanceof Error ? err.message : 'Lỗi tạo ảnh phiếu dịch vụ.');
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [model, includePhotos, beforeAfterPhotos, onNotify]);

  const aiAvail = getAiAvailability(settings, 'receipt_comment');

  async function handleGenerateAiComment() {
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Chưa sẵn sàng AI.');
      return;
    }
    setAiBusy(true);
    try {
      const res = await runReceiptCommentAI({
        machineLabel: model.machineLabel,
        jobItemNames: model.replacedItems.map((i) => i.name),
        tdsAssessmentText: model.tdsAssessmentSummary,
        tdsNeedsRoCheck: model.tdsNeedsRoCheck,
        tdsFunctionalAbnormal: model.tdsFunctionalAbnormal,
      });
      setAiComment(res.comment);
      onNotify(
        res.comment
          ? 'AI đã viết xong nhận xét tình trạng máy!'
          : 'Câu AI viết chưa phù hợp (nhắc giá/vật tư), đã tự lọc bỏ.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không gọi được AI.');
    } finally {
      setAiBusy(false);
    }
  }

  async function saveReceiptToJobHistory(silent = false) {
    if (!rendered) return;
    setSavingPhoto(true);
    try {
      const now = new Date().toISOString();
      await db.jobPhotos.put({
        id: newUUID(),
        jobId: job.id,
        machineId: job.machineId,
        apartmentId: job.apartmentId,
        category: 'phieu_dich_vu',
        // Lưu bản nén <= 300KB (cạnh dài <= 1600px) vào IndexedDB để nhẹ máy & nhanh đồng bộ Drive
        blob: rendered.storageBlob,
        driveUploaded: false,
        mimeType: 'image/jpeg',
        sizeBytes: rendered.storageBlob.size,
        width: rendered.storageWidth,
        height: rendered.storageHeight,
        takenAt: now,
        note: `Phiếu dịch vụ (${recipientMode === 'chu_nha' ? 'Chủ nhà' : recipientMode === 'khach_thue' ? 'Khách thuê' : 'Cả hai'}${hidePrice ? ' • Ẩn giá' : ''})`,
      });
      setSavedToHistory(true);
      if (!silent) onNotify('Đã lưu ảnh phiếu dịch vụ vào lịch sử việc!');
    } finally {
      setSavingPhoto(false);
    }
  }

  async function handleShareReceiptFile() {
    if (!canDispatchReceipt || !recipientMode) {
      onNotify('Vui lòng chọn gửi cho Chủ nhà hay Khách thuê trước khi gửi phiếu.');
      return;
    }
    if (!rendered) {
      onNotify('Đang tạo ảnh phiếu, chờ 1 giây nhé...');
      return;
    }
    const gate = await trySendWithinLimit({
      limit: settings.dailyBatchMessageLimit,
      skipIncrement: receiptSentCountedRef.current,
    });
    if (!gate.allowed) {
      onNotify(gate.message || 'Đã đạt giới hạn gửi tin hôm nay.');
      return;
    }
    receiptSentCountedRef.current = true;
    const summaryText = buildServiceReceiptSummaryText(model);
    const nav = navigator as Navigator & { canShare?: (d?: ShareData) => boolean };
    if (
      typeof nav.share === 'function' &&
      (!nav.canShare || nav.canShare({ files: [rendered.file] }))
    ) {
      try {
        await nav.share({
          title: `Phiếu dịch vụ ${model.apartmentLabel}`,
          text: summaryText,
          files: [rendered.file],
        });
        if (!savedToHistory) void saveReceiptToJobHistory(true);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    // Dự phòng: tải ảnh + chép tóm tắt
    const url = URL.createObjectURL(rendered.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = rendered.file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    await copyToClipboard(summaryText);
    if (!savedToHistory) void saveReceiptToJobHistory(true);
    onNotify('Đã tải ảnh phiếu & chép tóm tắt — mở Zalo gửi cho khách nhé!');
  }

  async function handleCopyAndOpenZalo() {
    if (!canDispatchReceipt || !recipientMode) {
      onNotify('Vui lòng chọn gửi cho Chủ nhà hay Khách thuê trước khi chép/mở Zalo.');
      return;
    }
    const gate = await trySendWithinLimit({
      limit: settings.dailyBatchMessageLimit,
      skipIncrement: receiptSentCountedRef.current,
    });
    if (!gate.allowed) {
      onNotify(gate.message || 'Đã đạt giới hạn gửi tin hôm nay.');
      return;
    }
    receiptSentCountedRef.current = true;
    const targetContact =
      recipientMode === 'khach_thue'
        ? tenantContact ?? fallbackContact
        : ownerContact ?? fallbackContact;
    const summaryText = buildServiceReceiptSummaryText(model);
    await copyToClipboard(summaryText);
    if (!savedToHistory && rendered) {
      void saveReceiptToJobHistory(true);
    }
    if (targetContact?.phone) {
      await openZaloChatWithPhone({
        phone: targetContact.phone,
        message: summaryText,
        settings,
        onNotify,
      });
    } else {
      await copyKeywordAndOpenZalo({
        contact: targetContact,
        apartment,
        settings,
        onNotify,
      });
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileImage className="h-5 w-5 shrink-0 text-sky-600" />
            <div className="min-w-0">
              <h2 className="truncate text-base font-extrabold text-slate-900">Phiếu dịch vụ gửi khách</h2>
              <p className="truncate text-xs text-slate-500">
                {model.apartmentLabel} • {model.jobDateVN}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 active:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto w-full max-w-2xl space-y-3">
        {/* Tùy chọn người nhận & Ẩn giá */}
        <div className="rounded-2xl border border-slate-200 bg-white p-3 space-y-3">
          <div>
            <p className="mb-1.5 text-xs font-bold text-slate-700">Gửi cho ai?</p>
            {apartmentLoaded && recipientMode === null && (
              <p className="mb-2 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900">
                Căn này có Khách thuê — chọn Chủ nhà hoặc Khách thuê trước khi gửi để tránh lộ giá.
              </p>
            )}
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['chu_nha', 'Chủ nhà'],
                  ['khach_thue', 'Khách thuê'],
                  ['ca_hai', 'Cả hai'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    const next = computeReceiptRecipientSelectionChange(mode);
                    setHasPickedRecipient(true);
                    setPickedRecipientMode(next.recipientMode);
                    setHidePrice(next.hidePrice);
                  }}
                  className={`flex min-h-11 items-center justify-center rounded-xl px-2 py-2 text-xs font-extrabold transition ${
                    recipientMode === mode
                      ? 'bg-sky-600 text-white'
                      : recipientMode === null
                        ? 'border border-amber-300 bg-amber-50 text-amber-900'
                        : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setHidePrice((v) => !v)}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold ${
                hidePrice
                  ? 'border-amber-400 bg-amber-50 text-amber-800'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" />
              {hidePrice ? 'Đang ẨN GIÁ (chủ trả tiền)' : 'Ẩn giá tiền'}
            </button>

            <button
              type="button"
              onClick={() => setIncludePhotos((v) => !v)}
              disabled={beforeAfterPhotos.length === 0}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-45 ${
                includePhotos && beforeAfterPhotos.length > 0
                  ? 'border-teal-400 bg-teal-50 text-teal-800'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Kèm ảnh Trước/Sau ({beforeAfterPhotos.length})
            </button>
          </div>

          {/* Nhận xét tình trạng máy (tùy chọn AI hoặc tự gõ) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700">Nhận xét tình trạng máy</label>
              <button
                type="button"
                disabled={!aiAvail.available || aiBusy}
                onClick={handleGenerateAiComment}
                title={aiAvail.reason}
                className="flex items-center gap-1 rounded-lg bg-violet-100 px-2.5 py-1 text-[11px] font-extrabold text-violet-800 disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {aiBusy ? 'AI đang viết...' : 'AI viết 1–2 câu'}
              </button>
            </div>
            <textarea
              rows={2}
              value={aiComment}
              onChange={(e) => setAiComment(e.target.value)}
              placeholder="Ví dụ: Nước sau lọc đạt chuẩn 18 ppm, máy hoạt động êm, không rò rỉ..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
            />
          </div>
        </div>

        {/* Xem trước ảnh phiếu đã vẽ */}
        <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-xs">
          {rendering && !rendered ? (
            <div className="py-16 text-center text-xs font-semibold text-slate-500">
              Đang vẽ ảnh phiếu dịch vụ...
            </div>
          ) : rendered ? (
            <img
              src={rendered.dataUrl}
              alt="Xem trước phiếu dịch vụ"
              className="w-full rounded-xl border border-slate-100"
            />
          ) : null}
        </div>
        </div>
      </div>

      {/* Thanh nút gửi cố định dưới cùng */}
      <div className="border-t border-slate-200 bg-white p-3">
        <div className="mx-auto w-full max-w-2xl space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!rendered || !canDispatchReceipt}
            onClick={handleShareReceiptFile}
            className="flex min-h-12 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-sky-600 px-3 text-sm font-extrabold text-white active:bg-sky-700 disabled:opacity-50"
          >
            <Send className="h-4 w-4 shrink-0" />
            Gửi ảnh phiếu (Zalo)
          </button>
          <button
            type="button"
            disabled={!canDispatchReceipt}
            onClick={handleCopyAndOpenZalo}
            className="flex min-h-12 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-blue-50 px-3 text-sm font-bold text-blue-700 active:bg-blue-100 disabled:opacity-50"
          >
            <Copy className="h-4 w-4 shrink-0" />
            Chép chữ &amp; mở Zalo
          </button>
        </div>

        <button
          type="button"
          disabled={!rendered || savingPhoto || savedToHistory}
          onClick={() => void saveReceiptToJobHistory(false)}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 disabled:opacity-60"
        >
          {savedToHistory ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Đã lưu ảnh phiếu vào lịch sử việc
            </>
          ) : (
            <>
              <Save className="h-4 w-4" />
              {savingPhoto ? 'Đang lưu...' : 'Lưu ảnh phiếu vào lịch sử việc'}
            </>
          )}
        </button>
        </div>
      </div>
    </div>
  );
}
