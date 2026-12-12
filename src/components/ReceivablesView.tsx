import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  CreditCard,
  Loader2,
  MessageCircle,
  QrCode,
  ShieldAlert,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runBankTransferReaderAI } from '../ai/aiActions';
import type { BankTransferScanResult } from '../ai/schemas';
import type { Job } from '../types/models';
import { formatDateVN, formatMoney, todayISO } from '../utils/format';
import { compressImageForAI } from '../utils/photoUtils';
import {
  addPaymentEntryToJob,
  composePaymentReminderMessage,
  computeImageSha256Hex,
  computeReceivablesSummary,
  findDuplicateBankReceipt,
  getActivePaymentEntries,
  matchBankTransferToUnpaidJobs,
  PAYMENT_STATUS_LABELS,
  suggestMultiJobAllocationForOverpay,
  type ReceivableItem,
} from '../utils/paymentEngine';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { buildDefaultTransferNote } from '../utils/vietqr';
import { MessageSheet } from './MessageSheet';
import { VietQrModal } from './VietQrModal';
import type { QuickJobPrefill } from './TodayView';

interface ReceivablesViewProps {
  onBack: () => void;
  onOpenQuickJob: (prefill: QuickJobPrefill) => void;
  onOpenBankSettings: () => void;
  onNotify: (msg: string) => void;
}

export function ReceivablesView({
  onBack,
  onOpenQuickJob,
  onOpenBankSettings,
  onNotify,
}: ReceivablesViewProps) {
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const templates = useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages = useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials = useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const fingerprints =
    useLiveQuery(() => db.bankReceiptFingerprints.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const summary = useMemo(
    () => computeReceivablesSummary({ jobs, apartments, contacts }),
    [jobs, apartments, contacts]
  );

  const [qrItem, setQrItem] = useState<ReceivableItem | null>(null);
  const [msgItem, setMsgItem] = useState<ReceivableItem | null>(null);

  // AI đọc ảnh chuyển khoản + chống khớp trùng biên lai
  const fileRef = useRef<HTMLInputElement>(null);
  const [scanningTransfer, setScanningTransfer] = useState(false);
  const [scanResult, setScanResult] = useState<BankTransferScanResult | null>(null);
  const [scanImageHash, setScanImageHash] = useState<string>('');
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);

  const aiAvail = getAiAvailability(settings, 'bank_transfer_reader');

  const duplicateCheck = useMemo(() => {
    if (!scanResult) return { isDuplicate: false as const };
    return findDuplicateBankReceipt({
      referenceCode: scanResult.referenceCode,
      imageHash: scanImageHash,
      amount: scanResult.amount,
      transferDateISO: scanResult.transferDateISO,
      transferTimeHHmm: scanResult.transferTimeHHmm,
      existingFingerprints: fingerprints,
    });
  }, [scanResult, scanImageHash, fingerprints]);

  const scanMatches = useMemo(() => {
    if (!scanResult) return [];
    return matchBankTransferToUnpaidJobs({
      amount: scanResult.amount,
      content: scanResult.content,
      transferDateISO: scanResult.transferDateISO,
      senderName: scanResult.senderName,
      unpaidItems: summary.items,
    });
  }, [scanResult, summary.items]);

  async function recordQuickFullPayment(
    item: ReceivableItem,
    method: 'tien_mat' | 'chuyen_khoan',
    paidDateISO = todayISO(),
    note?: string
  ) {
    const deviceId = settings.deviceId || getLocalDeviceId();
    const { job: nextJob } = addPaymentEntryToJob({
      job: item.job,
      amount: item.remainingAmount,
      date: paidDateISO,
      method,
      source: 'manual',
      note,
      deviceId,
    });
    await db.jobs.put(nextJob);
    onNotify(
      `Đã ghi nhận ${item.apartment?.normalizedUnitCode || item.contact?.name || 'việc'}: ${
        method === 'chuyen_khoan' ? 'Đã chuyển khoản' : 'Đã thu tiền mặt'
      } (${formatMoney(item.remainingAmount)})!`
    );
  }

  async function handleTransferPhotoPicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Chưa cấu hình AI Gemini.');
      return;
    }
    setScanningTransfer(true);
    setScanResult(null);
    setScanImageHash('');
    setSelectedJobIds([]);
    try {
      const [rawBuf, compressed] = await Promise.all([
        file.arrayBuffer(),
        compressImageForAI(file),
      ]);
      const imgHash = await computeImageSha256Hex(rawBuf);
      setScanImageHash(imgHash);
      const res = await runBankTransferReaderAI({
        image: { mimeType: compressed.mimeType, base64Data: compressed.base64 },
      });
      setScanResult(res);
      onNotify(`AI đọc xong ảnh CK: ${formatMoney(res.amount)}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được ảnh chuyển khoản.');
    } finally {
      setScanningTransfer(false);
    }
  }

  /**
   * Ghi nhận biên lai AI cho 1 hoặc nhiều công việc (chống ghi trùng biên lai, phân bổ chính xác, đồng bộ 2 máy).
   */
  async function handleConfirmReceiptForItems(targetItems: ReceivableItem[]) {
    if (!scanResult || targetItems.length === 0) return;
    if (duplicateCheck.isDuplicate) {
      onNotify(duplicateCheck.warningMessage || 'Biên lai này đã được sử dụng trước đó!');
      return;
    }

    const deviceId = settings.deviceId || getLocalDeviceId();
    const nowISO = new Date().toISOString();
    const paidDate = scanResult.transferDateISO || todayISO();
    const fingerprintId = newUUID();

    const noteParts = [
      scanResult.bankName,
      scanResult.senderName ? `Người gửi: ${scanResult.senderName}` : '',
      scanResult.content ? `ND: ${scanResult.content}` : '',
      scanResult.referenceCode ? `Mã GD: ${scanResult.referenceCode}` : '',
    ].filter(Boolean);
    const noteText = noteParts.join(' | ');

    let remainingTransfer = Math.max(0, Math.round(scanResult.amount));
    const updatedJobs: Job[] = [];
    const summaryLabels: string[] = [];

    // Phân bổ theo thứ tự các việc được chọn
    for (let i = 0; i < targetItems.length; i++) {
      const item = targetItems[i];
      if (remainingTransfer <= 0) break;
      const isLast = i === targetItems.length - 1;
      const alloc = isLast
        ? Math.min(item.remainingAmount, remainingTransfer)
        : Math.min(item.remainingAmount, remainingTransfer);
      if (alloc <= 0) continue;

      const { job: nextJob } = addPaymentEntryToJob({
        job: item.job,
        amount: alloc,
        date: paidDate,
        method: 'chuyen_khoan',
        source: 'ai_receipt',
        note: noteText,
        receiptFingerprintId: fingerprintId,
        deviceId,
        nowISO,
      });
      updatedJobs.push(nextJob);
      remainingTransfer -= alloc;
      summaryLabels.push(
        `${item.apartment?.normalizedUnitCode || item.apartment?.unitCode || 'Căn'} – ${item.contact?.name || 'Khách'} (${formatDateVN(item.jobDate)})`
      );
    }

    if (updatedJobs.length === 0) return;

    await db.transaction('rw', [db.jobs, db.bankReceiptFingerprints], async () => {
      await db.jobs.bulkPut(updatedJobs);
      await db.bankReceiptFingerprints.put({
        id: fingerprintId,
        referenceCode: scanResult.referenceCode?.trim() || undefined,
        imageHash: scanImageHash || undefined,
        amount: Math.max(0, Math.round(scanResult.amount)),
        transferDateISO: scanResult.transferDateISO || paidDate,
        transferTimeHHmm: scanResult.transferTimeHHmm?.trim() || undefined,
        senderName: scanResult.senderName?.trim() || undefined,
        content: scanResult.content?.trim() || undefined,
        jobIds: updatedJobs.map((j) => j.id),
        jobSummary: summaryLabels.join('; '),
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    });

    if (updatedJobs.length === 1) {
      const single = targetItems[0];
      const remAfter = Math.max(0, single.remainingAmount - Math.min(single.remainingAmount, scanResult.amount));
      onNotify(
        remAfter > 0
          ? `Đã ghi thu một phần ${formatMoney(scanResult.amount)} (còn nợ ${formatMoney(remAfter)}) & lưu dấu vết biên lai!`
          : `Đã xác nhận chuyển khoản ${formatMoney(scanResult.amount)} & lưu dấu vết chống trùng!`
      );
    } else {
      onNotify(
        `Đã phân bổ biên lai ${formatMoney(scanResult.amount)} cho ${updatedJobs.length} công việc & lưu dấu vết chống trùng!`
      );
    }

    setScanResult(null);
    setScanImageHash('');
    setSelectedJobIds([]);
  }

  function toggleManualJobSelect(jobId: string) {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId]
    );
  }

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-bold text-slate-700 shadow-xs ring-1 ring-slate-200"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>
        <h2 className="text-base font-extrabold text-slate-900">Chưa thu tiền</h2>
      </div>

      {/* Thẻ tổng công nợ */}
      <div className="rounded-3xl bg-gradient-to-br from-rose-600 to-orange-500 p-4 text-white shadow-md">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-rose-100">Tổng tiền khách chưa thanh toán</p>
            <p className="mt-1 text-3xl font-black">{formatMoney(summary.totalUnpaidAmount)}</p>
            <p className="mt-0.5 text-xs font-semibold text-rose-100">
              {summary.totalJobs} công việc đang chờ thu
            </p>
          </div>
          <Wallet className="h-10 w-10 text-white/80" />
        </div>

        {/* Nút đọc ảnh chuyển khoản AI */}
        <div className="mt-3 pt-3 border-t border-white/20">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleTransferPhotoPicked}
            className="hidden"
          />
          <button
            type="button"
            disabled={!aiAvail.available || scanningTransfer}
            onClick={() => fileRef.current?.click()}
            title={aiAvail.reason}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white px-4 py-2.5 text-sm font-extrabold text-rose-700 shadow-xs active:bg-rose-50 disabled:opacity-60"
          >
            {scanningTransfer ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                AI đang đọc ảnh chuyển khoản...
              </>
            ) : (
              <>
                <Camera className="h-4 w-4" />
                <Sparkles className="h-4 w-4 text-amber-500" />
                Đọc ảnh chuyển khoản (AI khớp việc)
              </>
            )}
          </button>
          {!aiAvail.available && (
            <p className="mt-1 text-center text-[11px] text-rose-100">{aiAvail.reason}</p>
          )}
        </div>
      </div>

      {/* Kết quả AI đọc ảnh chuyển khoản */}
      {scanResult && (
        <div
          className={`rounded-2xl border-2 p-3.5 space-y-3 ${
            duplicateCheck.isDuplicate
              ? 'border-rose-500 bg-rose-50'
              : 'border-emerald-400 bg-emerald-50'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p
                className={`text-xs font-extrabold uppercase ${
                  duplicateCheck.isDuplicate ? 'text-rose-800' : 'text-emerald-800'
                }`}
              >
                {duplicateCheck.isDuplicate
                  ? 'Cảnh báo: Biên lai đã dùng trước đó'
                  : 'AI đã đọc ảnh chuyển khoản'}
              </p>
              <p
                className={`text-xl font-black ${
                  duplicateCheck.isDuplicate ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {formatMoney(scanResult.amount)}
              </p>
              {scanResult.content && (
                <p className="text-xs font-semibold text-slate-700">
                  Nội dung: <span className="font-bold">{scanResult.content}</span>
                </p>
              )}
              <p className="text-[11px] text-slate-600">
                {[
                  scanResult.senderName ? `Người gửi: ${scanResult.senderName}` : '',
                  scanResult.transferDateISO ? `Ngày: ${formatDateVN(scanResult.transferDateISO)}` : '',
                  scanResult.transferTimeHHmm ? `Lúc ${scanResult.transferTimeHHmm}` : '',
                  scanResult.referenceCode ? `Mã GD: ${scanResult.referenceCode}` : '',
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setScanResult(null);
                setScanImageHash('');
                setSelectedJobIds([]);
              }}
              className="rounded-lg bg-white px-2 py-1 text-xs font-bold text-slate-500"
            >
              Đóng
            </button>
          </div>

          {duplicateCheck.isDuplicate ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-300 bg-white p-3 text-xs font-bold text-rose-800">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              <div>
                <div>{duplicateCheck.warningMessage}</div>
                <div className="mt-1 font-normal text-rose-700">
                  Hệ thống chặn xác nhận lại để tránh gạch nợ 2 lần trên 2 máy.
                </div>
              </div>
            </div>
          ) : (
            <>
              {scanMatches.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700">Khớp với việc chưa thu:</p>
                  {scanMatches.slice(0, 3).map((m) => {
                    const overpayInfo =
                      m.amountRelation === 'overpay'
                        ? suggestMultiJobAllocationForOverpay({
                            amount: scanResult.amount,
                            apartmentId: m.item.job.apartmentId,
                            unpaidItems: summary.items,
                          })
                        : null;

                    return (
                      <div
                        key={m.item.job.id}
                        className="rounded-xl border border-emerald-200 bg-white p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-extrabold text-slate-900">
                              {m.item.apartment?.normalizedUnitCode ||
                                m.item.apartment?.unitCode ||
                                'Căn hộ'}{' '}
                              — {m.item.contact?.name || 'Khách'}
                            </p>
                            <p className="text-[11px] font-semibold text-emerald-700">
                              {m.reasons.join(' • ')}
                            </p>
                          </div>
                          <span className="shrink-0 text-sm font-black text-rose-600">
                            Nợ {formatMoney(m.item.remainingAmount)}
                          </span>
                        </div>

                        {m.amountRelation === 'exact' && (
                          <button
                            type="button"
                            onClick={() => void handleConfirmReceiptForItems([m.item])}
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-extrabold text-white active:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            Xác nhận 1 chạm — Đã chuyển khoản đủ
                          </button>
                        )}

                        {m.amountRelation === 'partial' && (
                          <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-2.5">
                            <p className="text-[11px] font-bold text-amber-900">
                              CK {formatMoney(scanResult.amount)} nhỏ hơn số nợ{' '}
                              {formatMoney(m.item.remainingAmount)} (còn thiếu{' '}
                              {formatMoney(Math.abs(m.diffAmount))}) — đề xuất ghi thu một phần:
                            </p>
                            <button
                              type="button"
                              onClick={() => void handleConfirmReceiptForItems([m.item])}
                              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-600 py-2 text-xs font-extrabold text-white active:bg-amber-700"
                            >
                              <CheckCircle2 className="h-4 w-4" />
                              Ghi thu một phần {formatMoney(scanResult.amount)}
                            </button>
                          </div>
                        )}

                        {m.amountRelation === 'overpay' && (
                          <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5">
                            <div className="flex items-start gap-1.5 text-[11px] font-bold text-rose-900">
                              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                              <span>
                                Số tiền CK ({formatMoney(scanResult.amount)}) LỚN HƠN nợ việc này (
                                {formatMoney(m.item.remainingAmount)}, dư{' '}
                                {formatMoney(m.diffAmount)}). Hãy kiểm tra kỹ hoặc chọn nhiều việc cùng căn bên dưới!
                              </span>
                            </div>
                            {overpayInfo && overpayInfo.sameApartmentItems.length >= 2 && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleConfirmReceiptForItems(overpayInfo.sameApartmentItems)
                                }
                                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-xs font-extrabold text-white active:bg-indigo-700"
                              >
                                <CheckCircle2 className="h-4 w-4" />
                                Trả gộp {overpayInfo.sameApartmentItems.length} việc cùng căn (Tổng nợ{' '}
                                {formatMoney(overpayInfo.totalSameApartmentDebt)})
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Chọn tay 1 hoặc nhiều việc chưa thu */}
              <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
                <p className="text-xs font-bold text-amber-900">
                  {scanMatches.length === 0
                    ? 'Không tự khớp được — chọn 1 hoặc nhiều việc bên dưới để gạch nợ:'
                    : 'Hoặc chọn tay 1 / nhiều việc cần phân bổ biên lai này:'}
                </p>
                <div className="max-h-44 overflow-y-auto space-y-1.5">
                  {summary.items.map((it) => {
                    const checked = selectedJobIds.includes(it.job.id);
                    return (
                      <label
                        key={it.job.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-xs ${
                          checked
                            ? 'border-emerald-400 bg-emerald-50 font-bold text-emerald-950'
                            : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleManualJobSelect(it.job.id)}
                            className="h-4 w-4 accent-emerald-600"
                          />
                          <span className="truncate">
                            {it.apartment?.normalizedUnitCode || it.apartment?.unitCode || 'Căn'} •{' '}
                            {it.contact?.name || 'Khách'} ({formatDateVN(it.jobDate)})
                          </span>
                        </div>
                        <span className="shrink-0 font-extrabold text-rose-600">
                          {formatMoney(it.remainingAmount)}
                        </span>
                      </label>
                    );
                  })}
                </div>
                {selectedJobIds.length > 0 && (() => {
                  const chosen = summary.items.filter((x) => selectedJobIds.includes(x.job.id));
                  const sumDebt = chosen.reduce((s, x) => s + x.remainingAmount, 0);
                  return (
                    <button
                      type="button"
                      onClick={() => void handleConfirmReceiptForItems(chosen)}
                      className="w-full rounded-xl bg-emerald-600 py-2.5 text-xs font-extrabold text-white active:bg-emerald-700"
                    >
                      Xác nhận ghi biên lai cho {chosen.length} việc đã chọn (Tổng nợ{' '}
                      {formatMoney(sumDebt)})
                    </button>
                  );
                })()}
              </div>
            </>
          )}
        </div>
      )}

      {/* Danh sách việc chưa thu tiền */}
      {summary.items.length === 0 ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
          <p className="mt-2 text-sm font-extrabold text-emerald-800">
            Tuyệt vời! Hiện không có công việc nào chưa thu tiền.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {summary.items.map((item) => {
            const entriesCount = getActivePaymentEntries(item.job).length;
            return (
              <div
                key={item.job.id}
                className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2.5"
              >
                <div
                  onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                  className="cursor-pointer flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-extrabold text-slate-900">
                        {item.apartment?.normalizedUnitCode ||
                          item.apartment?.unitCode ||
                          item.apartment?.detailAddress ||
                          'Căn hộ'}
                      </span>
                      {item.apartment?.project && (
                        <span className="text-xs font-semibold text-slate-500">
                          ({item.apartment.project})
                        </span>
                      )}
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                          item.paymentStatus === 'thu_mot_phan'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {PAYMENT_STATUS_LABELS[item.paymentStatus]}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {item.contact?.name || 'Khách'} • Ngày {formatDateVN(item.jobDate)}
                    </p>
                    {item.paidAmount > 0 && (
                      <p className="text-[11px] font-semibold text-amber-700">
                        Đã thu {formatMoney(item.paidAmount)} / Tổng {formatMoney(item.totalAmount)}
                        {entriesCount > 0 ? ` (${entriesCount} lần thu)` : ''}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-base font-black text-rose-600">
                      {formatMoney(item.remainingAmount)}
                    </p>
                    <p className="text-[10px] text-slate-400">Bấm mở việc</p>
                  </div>
                </div>

                {/* Nút thao tác nhanh */}
                <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setQrItem(item)}
                    className="flex items-center justify-center gap-1 rounded-xl bg-sky-50 py-2 text-[11px] font-extrabold text-sky-700 active:bg-sky-100"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    QR CK
                  </button>
                  <button
                    type="button"
                    onClick={() => setMsgItem(item)}
                    className="flex items-center justify-center gap-1 rounded-xl bg-amber-50 py-2 text-[11px] font-extrabold text-amber-800 active:bg-amber-100"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Nhắc TT
                  </button>
                  <button
                    type="button"
                    onClick={() => void recordQuickFullPayment(item, 'tien_mat')}
                    className="flex items-center justify-center gap-1 rounded-xl bg-emerald-50 py-2 text-[11px] font-extrabold text-emerald-700 active:bg-emerald-100"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    Tiền mặt
                  </button>
                  <button
                    type="button"
                    onClick={() => void recordQuickFullPayment(item, 'chuyen_khoan')}
                    className="flex items-center justify-center gap-1 rounded-xl bg-indigo-50 py-2 text-[11px] font-extrabold text-indigo-700 active:bg-indigo-100"
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    Đã CK
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal QR chuyển khoản */}
      {qrItem && (
        <VietQrModal
          bankAccount={settings.bankAccount}
          initialAmount={qrItem.remainingAmount}
          initialDescription={buildDefaultTransferNote({
            unitCode: qrItem.apartment?.normalizedUnitCode || qrItem.apartment?.unitCode,
            project: qrItem.apartment?.project,
            dateISO: qrItem.jobDate,
          })}
          subtitle={`${qrItem.apartment?.normalizedUnitCode || qrItem.apartment?.unitCode || ''} — ${qrItem.contact?.name || ''}`}
          onMarkTransferred={() => recordQuickFullPayment(qrItem, 'chuyen_khoan')}
          onOpenBankSettings={onOpenBankSettings}
          onClose={() => setQrItem(null)}
          onNotify={onNotify}
        />
      )}

      {/* Nhắn 2 chạm với mẫu Nhắc thanh toán */}
      {msgItem && (
        <MessageSheet
          contact={msgItem.contact}
          apartment={msgItem.apartment}
          titleSubtitle={`Nhắc thanh toán • Còn nợ ${formatMoney(msgItem.remainingAmount)}`}
          initialMessage={composePaymentReminderMessage({
            item: msgItem,
            settings,
            templates,
          })}
          templates={templates}
          packages={packages}
          materials={materials}
          onClose={() => setMsgItem(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
