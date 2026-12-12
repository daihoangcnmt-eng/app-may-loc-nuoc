import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  CreditCard,
  Loader2,
  MessageCircle,
  QrCode,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runBankTransferReaderAI } from '../ai/aiActions';
import type { BankTransferScanResult } from '../ai/schemas';
import { formatDateVN, formatMoney, todayISO } from '../utils/format';
import { compressImageForAI } from '../utils/photoUtils';
import {
  composePaymentReminderMessage,
  computeReceivablesSummary,
  matchBankTransferToUnpaidJobs,
  PAYMENT_STATUS_LABELS,
  type ReceivableItem,
} from '../utils/paymentEngine';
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
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const summary = useMemo(
    () => computeReceivablesSummary({ jobs, apartments, contacts }),
    [jobs, apartments, contacts]
  );

  const [qrItem, setQrItem] = useState<ReceivableItem | null>(null);
  const [msgItem, setMsgItem] = useState<ReceivableItem | null>(null);

  // AI đọc ảnh chuyển khoản
  const fileRef = useRef<HTMLInputElement>(null);
  const [scanningTransfer, setScanningTransfer] = useState(false);
  const [scanResult, setScanResult] = useState<BankTransferScanResult | null>(null);
  const [manualJobId, setManualJobId] = useState<string>('');

  const aiAvail = getAiAvailability(settings, 'bank_transfer_reader');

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

  async function markJobPaid(
    item: ReceivableItem,
    method: 'da_thu_tien_mat' | 'da_chuyen_khoan',
    paidDateISO = todayISO(),
    paymentNote?: string
  ) {
    await db.jobs.update(item.job.id, {
      paymentStatus: method,
      paidAmount: item.totalAmount,
      paidDate: paidDateISO,
      ...(paymentNote ? { paymentNote } : {}),
    });
    onNotify(
      `Đã cập nhật ${item.apartment?.normalizedUnitCode || item.contact?.name || 'việc'}: ${
        method === 'da_chuyen_khoan' ? 'Đã chuyển khoản' : 'Đã thu tiền mặt'
      } (${formatMoney(item.totalAmount)})!`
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
    setManualJobId('');
    try {
      const compressed = await compressImageForAI(file);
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

  async function handleConfirmTransferMatch(item: ReceivableItem) {
    if (!scanResult) return;
    const paidDate = scanResult.transferDateISO || todayISO();
    const noteParts = [
      scanResult.bankName,
      scanResult.senderName ? `Người gửi: ${scanResult.senderName}` : '',
      scanResult.content ? `ND: ${scanResult.content}` : '',
      scanResult.referenceCode ? `Mã GD: ${scanResult.referenceCode}` : '',
    ].filter(Boolean);

    // Nếu số tiền CK nhỏ hơn tổng nợ -> ghi nhận Thu một phần; đủ hoặc lớn hơn -> Đã chuyển khoản
    const newPaid = Math.min(item.totalAmount, item.paidAmount + scanResult.amount);
    if (newPaid < item.totalAmount) {
      await db.jobs.update(item.job.id, {
        paymentStatus: 'thu_mot_phan',
        paidAmount: newPaid,
        paidDate,
        paymentNote: noteParts.join(' | '),
      });
      onNotify(
        `Đã ghi nhận thu một phần ${formatMoney(scanResult.amount)} (còn nợ ${formatMoney(
          item.totalAmount - newPaid
        )}).`
      );
    } else {
      await markJobPaid(item, 'da_chuyen_khoan', paidDate, noteParts.join(' | '));
    }
    setScanResult(null);
    setManualJobId('');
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
        <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-extrabold uppercase text-emerald-800">
                AI đã đọc ảnh chuyển khoản
              </p>
              <p className="text-xl font-black text-emerald-700">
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
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setScanResult(null)}
              className="rounded-lg bg-white px-2 py-1 text-xs font-bold text-slate-500"
            >
              Đóng
            </button>
          </div>

          {scanMatches.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-700">Khớp với việc chưa thu:</p>
              {scanMatches.slice(0, 3).map((m) => (
                <div
                  key={m.item.job.id}
                  className="rounded-xl border border-emerald-200 bg-white p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-extrabold text-slate-900">
                        {m.item.apartment?.normalizedUnitCode || m.item.apartment?.unitCode || 'Căn hộ'} —{' '}
                        {m.item.contact?.name || 'Khách'}
                      </p>
                      <p className="text-[11px] text-emerald-700 font-semibold">
                        {m.reasons.join(' • ')}
                      </p>
                    </div>
                    <span className="text-sm font-black text-rose-600">
                      {formatMoney(m.item.remainingAmount)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleConfirmTransferMatch(m.item)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-extrabold text-white active:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Xác nhận 1 chạm — Đã chuyển khoản
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
              <p className="text-xs font-bold text-amber-800">
                Không tự khớp được việc nào — anh chọn việc bên dưới để gạch nợ:
              </p>
              <select
                value={manualJobId}
                onChange={(e) => setManualJobId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="">-- Chọn công việc chưa thu --</option>
                {summary.items.map((it) => (
                  <option key={it.job.id} value={it.job.id}>
                    {it.apartment?.normalizedUnitCode || it.apartment?.unitCode || 'Căn'} •{' '}
                    {it.contact?.name || 'Khách'} • Còn {formatMoney(it.remainingAmount)} (
                    {formatDateVN(it.jobDate)})
                  </option>
                ))}
              </select>
              {manualJobId && (
                <button
                  type="button"
                  onClick={() => {
                    const target = summary.items.find((x) => x.job.id === manualJobId);
                    if (target) void handleConfirmTransferMatch(target);
                  }}
                  className="w-full rounded-xl bg-emerald-600 py-2 text-xs font-extrabold text-white"
                >
                  Xác nhận đã chuyển khoản cho việc đã chọn
                </button>
              )}
            </div>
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
          {summary.items.map((item) => (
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
                  onClick={() => void markJobPaid(item, 'da_thu_tien_mat')}
                  className="flex items-center justify-center gap-1 rounded-xl bg-emerald-50 py-2 text-[11px] font-extrabold text-emerald-700 active:bg-emerald-100"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  Tiền mặt
                </button>
                <button
                  type="button"
                  onClick={() => void markJobPaid(item, 'da_chuyen_khoan')}
                  className="flex items-center justify-center gap-1 rounded-xl bg-indigo-50 py-2 text-[11px] font-extrabold text-indigo-700 active:bg-indigo-100"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  Đã CK
                </button>
              </div>
            </div>
          ))}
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
          onMarkTransferred={() => markJobPaid(qrItem, 'da_chuyen_khoan')}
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
