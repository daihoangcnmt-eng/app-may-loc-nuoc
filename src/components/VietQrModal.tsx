import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  QrCode,
  Send,
  Settings,
  X,
} from 'lucide-react';
import type { BankAccountConfig } from '../types/models';
import { formatMoney } from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import {
  buildVietQRPayload,
  generateQrDataUrlOffline,
  isBankAccountConfigured,
  renderVietQRCardBlob,
  sanitizeVietQRDescription,
} from '../utils/vietqr';

interface VietQrModalProps {
  bankAccount?: BankAccountConfig;
  initialAmount: number;
  initialDescription: string;
  subtitle?: string;
  onMarkTransferred?: () => Promise<void> | void;
  onOpenBankSettings?: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function VietQrModal({
  bankAccount,
  initialAmount,
  initialDescription,
  subtitle,
  onMarkTransferred,
  onOpenBankSettings,
  onClose,
  onNotify,
}: VietQrModalProps) {
  const [amount, setAmount] = useState<number>(Math.max(0, Math.round(initialAmount || 0)));
  const [description, setDescription] = useState<string>(initialDescription || '');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [shareFile, setShareFile] = useState<File | null>(null);
  const [error, setError] = useState<string>('');
  const [marking, setMarking] = useState(false);

  const configured = isBankAccountConfigured(bankAccount);

  // Tạo mã QR & chuẩn bị sẵn ảnh PNG 100% offline trước khi bấm Chia sẻ
  useEffect(() => {
    let cancelled = false;
    if (!configured || !bankAccount) return;

    (async () => {
      try {
        const cleanDesc = sanitizeVietQRDescription(description, 50);
        const payload = buildVietQRPayload({
          bankBin: bankAccount.bankBin,
          accountNumber: bankAccount.accountNumber,
          amount,
          description: cleanDesc,
        });
        const url = await generateQrDataUrlOffline(payload, 520);
        if (!cancelled) {
          setQrDataUrl(url);
          setError('');
        }
        const { blob } = await renderVietQRCardBlob({
          bankAccount,
          amount,
          description: cleanDesc,
          subtitle,
        });
        if (!cancelled) {
          setShareFile(
            new File([blob], `vietqr-${bankAccount.bankCode || 'ck'}-${amount}.png`, {
              type: 'image/png',
            })
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Không tạo được mã QR.');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [configured, bankAccount, amount, description, subtitle]);

  async function handleShareQR() {
    if (!shareFile) {
      onNotify('Đang chuẩn bị ảnh QR, đợi 1 giây rồi bấm lại nhé.');
      return;
    }
    const nav = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
    };
    if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [shareFile] }))) {
      try {
        await nav.share({
          title: 'Mã QR chuyển khoản VietQR',
          text: `Chuyển khoản ${amount > 0 ? formatMoney(amount) : ''} — ND: ${sanitizeVietQRDescription(description, 50)}`,
          files: [shareFile],
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    // Dự phòng tải ảnh QR về máy
    const url = URL.createObjectURL(shareFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = shareFile.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify('Đã tải ảnh QR về máy — mở Zalo chọn ảnh vừa tải để gửi khách.');
  }

  async function handleCopyBankText() {
    if (!bankAccount) return;
    const text = [
      `Ngân hàng: ${bankAccount.bankName}`,
      `Số TK: ${bankAccount.accountNumber}`,
      `Chủ TK: ${(bankAccount.accountName || '').toUpperCase()}`,
      amount > 0 ? `Số tiền: ${formatMoney(amount)}` : '',
      description.trim() ? `Nội dung: ${sanitizeVietQRDescription(description, 50)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    await copyToClipboard(text);
    onNotify('Đã chép thông tin chuyển khoản!');
  }

  async function handleConfirmTransferred() {
    if (!onMarkTransferred) return;
    setMarking(true);
    try {
      await onMarkTransferred();
      onClose();
    } finally {
      setMarking(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/95 text-white">
      <div className="flex items-center justify-between border-b border-slate-700 px-4 py-3">
        <div className="flex items-center gap-2">
          <QrCode className="h-5 w-5 text-sky-400" />
          <div>
            <h2 className="text-base font-extrabold">QR chuyển khoản VietQR</h2>
            <p className="text-[11px] text-slate-300">Tạo ngay trên máy • Chạy tốt khi mất mạng</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-slate-800 p-2 text-slate-200 active:bg-slate-700"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-md space-y-4">
          {!configured ? (
            <div className="rounded-2xl bg-slate-800 p-5 text-center space-y-3">
              <p className="text-sm font-bold text-amber-300">
                Chưa cài đặt tài khoản ngân hàng nhận tiền
              </p>
              <p className="text-xs text-slate-300">
                Vào Cài đặt → Tài khoản nhận tiền VietQR để nhập Ngân hàng, Số tài khoản và Tên chủ tài khoản.
              </p>
              {onOpenBankSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenBankSettings();
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-white"
                >
                  <Settings className="h-4 w-4 shrink-0" />
                  Mở Cài đặt → Tài khoản nhận tiền (VietQR)
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Thẻ QR lớn rõ nét cho khách quét ngay */}
              <div className="rounded-3xl bg-white p-4 text-center text-slate-900 shadow-lg">
                {subtitle && (
                  <p className="mb-2 text-xs font-bold uppercase tracking-wide text-sky-700">
                    {subtitle}
                  </p>
                )}

                {error ? (
                  <p className="py-10 text-sm font-semibold text-rose-600">{error}</p>
                ) : qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt="Mã VietQR"
                    className="mx-auto h-64 w-64 rounded-2xl border border-slate-200 object-contain"
                  />
                ) : (
                  <div className="mx-auto flex h-64 w-64 items-center justify-center rounded-2xl bg-slate-100 text-xs text-slate-500">
                    Đang tạo mã QR...
                  </div>
                )}

                <div className="mt-3 space-y-0.5">
                  <p className="text-base font-extrabold text-slate-900">
                    {bankAccount!.bankName} • {bankAccount!.accountNumber}
                  </p>
                  <p className="text-sm font-bold uppercase text-slate-600">
                    {bankAccount!.accountName}
                  </p>
                  {amount > 0 && (
                    <p className="pt-1 text-2xl font-black text-rose-600">
                      {formatMoney(amount)}
                    </p>
                  )}
                  {description.trim() && (
                    <p className="text-xs font-semibold text-sky-700">
                      Nội dung: {sanitizeVietQRDescription(description, 50)}
                    </p>
                  )}
                </div>
              </div>

              {/* Chỉnh nhanh số tiền / nội dung nếu cần */}
              <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-800/80 p-3">
                <div>
                  <label className="text-[11px] font-semibold text-slate-300">Số tiền (đ)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={amount || ''}
                    onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full rounded-xl border border-slate-600 bg-slate-900 px-3 py-2 text-sm font-bold text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-300">Nội dung CK</label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-600 bg-slate-900 px-3 py-2 text-sm font-semibold text-white"
                  />
                </div>
              </div>

              {/* Hành động gửi & xác nhận */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleShareQR}
                  className="flex items-center justify-center gap-2 rounded-2xl bg-sky-500 px-4 py-3 text-sm font-extrabold text-white active:bg-sky-600"
                >
                  <Send className="h-4 w-4" />
                  Gửi ảnh QR Zalo
                </button>
                <button
                  type="button"
                  onClick={handleCopyBankText}
                  className="flex items-center justify-center gap-2 rounded-2xl bg-slate-700 px-4 py-3 text-sm font-bold text-white active:bg-slate-600"
                >
                  <Copy className="h-4 w-4" />
                  Chép số TK
                </button>
              </div>

              {shareFile && (
                <button
                  type="button"
                  onClick={() => {
                    const url = URL.createObjectURL(shareFile);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = shareFile.name;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    onNotify('Đã lưu ảnh QR về máy!');
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-600 bg-slate-800 px-4 py-2.5 text-xs font-bold text-slate-200 active:bg-slate-700"
                >
                  <Download className="h-4 w-4" />
                  Tải ảnh QR về máy
                </button>
              )}

              {onMarkTransferred && (
                <button
                  type="button"
                  disabled={marking}
                  onClick={handleConfirmTransferred}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3.5 text-sm font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-5 w-5" />
                  {marking ? 'Đang cập nhật...' : 'Khách đã chuyển khoản — Xác nhận ngay'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
