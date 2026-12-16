import type { BankAccountConfig } from '../types/models.ts';
import { formatMoney } from './format.ts';

export interface VietnamBankOption {
  bin: string;
  code: string;
  name: string;
}

/** Danh sách ngân hàng phổ biến tại Việt Nam theo mã BIN NAPAS 247 chuẩn VietQR */
export const VIETNAM_BANKS: VietnamBankOption[] = [
  { bin: '970436', code: 'VCB', name: 'Vietcombank' },
  { bin: '970407', code: 'TCB', name: 'Techcombank' },
  { bin: '970422', code: 'MB', name: 'MB Bank (Quân Đội)' },
  { bin: '970418', code: 'BIDV', name: 'BIDV' },
  { bin: '970415', code: 'ICB', name: 'VietinBank' },
  { bin: '970416', code: 'ACB', name: 'ACB (Á Châu)' },
  { bin: '970432', code: 'VPB', name: 'VPBank' },
  { bin: '970423', code: 'TPB', name: 'TPBank' },
  { bin: '970403', code: 'STB', name: 'Sacombank' },
  { bin: '970405', code: 'VBA', name: 'Agribank' },
  { bin: '970441', code: 'VIB', name: 'VIB' },
  { bin: '970437', code: 'HDB', name: 'HDBank' },
  { bin: '970443', code: 'SHB', name: 'SHB' },
  { bin: '970448', code: 'OCB', name: 'OCB (Phương Đông)' },
  { bin: '970426', code: 'MSB', name: 'MSB (Hàng Hải)' },
  { bin: '970440', code: 'SEAB', name: 'SeABank' },
  { bin: '970431', code: 'EIB', name: 'Eximbank' },
  { bin: '970449', code: 'LPB', name: 'LPBank (Lộc Phát)' },
  { bin: '970428', code: 'NAB', name: 'Nam A Bank' },
  { bin: '970425', code: 'ABB', name: 'ABBANK' },
  { bin: '970409', code: 'BAB', name: 'Bac A Bank' },
  { bin: '970412', code: 'PVCB', name: 'PVcomBank' },
  { bin: '970454', code: 'VCCB', name: 'BVBank (Bản Việt)' },
  { bin: '546034', code: 'CAKE', name: 'CAKE by VPBank' },
  { bin: '546035', code: 'UBANK', name: 'Ubank by VPBank' },
  { bin: '963388', code: 'TIMO', name: 'Timo Digital Bank' },
];

export function findBankByBin(bin?: string): VietnamBankOption | undefined {
  if (!bin) return undefined;
  return VIETNAM_BANKS.find((b) => b.bin === bin.trim());
}

/** TLV chuẩn EMVCo: Tag (2 ký tự) + Length (2 chữ số) + Value */
function tlv(tag: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${tag}${len}${value}`;
}

/**
 * Chuẩn hóa nội dung chuyển khoản theo Chặng 6B.1:
 * Bỏ dấu tiếng Việt, CHỈ giữ A-Z, 0-9 và khoảng trắng, tối đa 25 ký tự (không dùng `/`, `.`, ký tự đặc biệt).
 */
export function sanitizeVietQRDescription(raw: string, maxLen = 25): string {
  const ascii = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii.slice(0, maxLen).trim();
}

/** Tính mã kiểm tra CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) chuẩn EMVCo / VietQR */
export function computeCrc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= (input.charCodeAt(i) & 0xff) << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Kiểm tra chuỗi VietQR có đúng định dạng TLV + CRC-16 chuẩn EMVCo không */
export function verifyVietQRCRC(payload: string): boolean {
  if (!payload || payload.length < 12) return false;
  const tagIdx = payload.length - 8;
  if (payload.slice(tagIdx, tagIdx + 4) !== '6304') return false;
  const bodyWithCrcTag = payload.slice(0, payload.length - 4);
  const embeddedCrc = payload.slice(payload.length - 4).toUpperCase();
  return computeCrc16CcittFalse(bodyWithCrcTag) === embeddedCrc;
}

/** Tạo nội dung chuyển khoản mặc định mẫu mới 6B.1: "<MÃ CĂN> <DDMM>" (vd "A1203 1212"), không dùng "/", tối đa 25 ký tự */
export function buildDefaultTransferNote(params: {
  unitCode?: string;
  project?: string;
  dateISO?: string;
}): string {
  let dateShort = '';
  if (params.dateISO && /^\d{4}-\d{2}-\d{2}/.test(params.dateISO)) {
    const [, m, d] = params.dateISO.slice(0, 10).split('-');
    dateShort = `${d}${m}`;
  }
  const unitMaxLen = dateShort ? 25 - dateShort.length - 1 : 25;
  const rawUnit = (params.unitCode || params.project || 'LOC NUOC').trim();
  const unit = sanitizeVietQRDescription(rawUnit, unitMaxLen);
  return sanitizeVietQRDescription([unit, dateShort].filter(Boolean).join(' '), 25);
}

/**
 * Tạo chuỗi VietQR chuẩn EMVCo / NAPAS 247 (QRIBFTTA - Chuyển nhanh đến Số tài khoản),
 * chạy 100% OFFLINE ngay trên máy, không cần gọi API bên ngoài!
 */
export function buildVietQRPayload(params: {
  bankBin: string;
  accountNumber: string;
  amount?: number;
  description?: string;
}): string {
  const bin = params.bankBin.replace(/\D/g, '').trim();
  const acc = params.accountNumber.replace(/\s+/g, '').trim();
  if (!bin || bin.length < 6) {
    throw new Error('Mã BIN ngân hàng không hợp lệ.');
  }
  if (!acc) {
    throw new Error('Chưa nhập số tài khoản ngân hàng.');
  }

  const amountInt = Math.max(0, Math.round(Number(params.amount) || 0));
  const hasAmount = amountInt > 0;
  const cleanDesc = sanitizeVietQRDescription(params.description || '', 25);

  // Tag 38: Merchant Account Information (NAPAS VietQR)
  //   00 = GUID A000000727
  //   01 = Beneficiary Organization (00 = BIN 6 chữ số, 01 = Số tài khoản)
  //   02 = Service Code QRIBFTTA (Chuyển nhanh NAPAS 247 đến Tài khoản)
  const beneficiary = tlv('00', bin) + tlv('01', acc);
  const merchantInfo = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');

  let payload = '';
  payload += tlv('00', '01'); // Payload Format Indicator
  payload += tlv('01', hasAmount ? '12' : '11'); // 12 = Dynamic (có số tiền), 11 = Static
  payload += tlv('38', merchantInfo);
  payload += tlv('53', '704'); // Currency VND (ISO 4217 = 704)
  if (hasAmount) {
    payload += tlv('54', String(amountInt));
  }
  payload += tlv('58', 'VN'); // Country Code
  if (cleanDesc) {
    payload += tlv('62', tlv('08', cleanDesc)); // Additional Data Field -> Purpose of Transaction
  }

  // Tag 63: CRC-16/CCITT-FALSE
  const toSign = `${payload}6304`;
  const crc = computeCrc16CcittFalse(toSign);
  return `${toSign}${crc}`;
}

export function isBankAccountConfigured(bank?: Partial<BankAccountConfig> | null): boolean {
  const bin = typeof bank?.bankBin === 'string' ? bank.bankBin.trim() : '';
  const acc = typeof bank?.accountNumber === 'string' ? bank.accountNumber.trim() : '';
  return bin.length >= 6 && acc.length >= 4;
}

/** Tạo DataURL hình ảnh mã QR thuần 100% offline */
export async function generateQrDataUrlOffline(payload: string, width = 420): Promise<string> {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

/**
 * Vẽ thẻ ảnh VietQR đầy đủ thông tin (Ngân hàng, STK, Chủ TK, Số tiền, Nội dung, QR)
 * thành Blob PNG để gửi thẳng sang Zalo bằng Web Share API (100% offline).
 */
export async function renderVietQRCardBlob(params: {
  bankAccount: BankAccountConfig;
  amount: number;
  description: string;
  subtitle?: string;
}): Promise<{ blob: Blob; payload: string }> {
  const payload = buildVietQRPayload({
    bankBin: params.bankAccount.bankBin,
    accountNumber: params.bankAccount.accountNumber,
    amount: params.amount,
    description: params.description,
  });

  const { default: QRCode } = await import('qrcode');
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 460,
    color: { dark: '#0f172a', light: '#ffffff' },
  });

  const W = 720;
  const H = 960;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ tạo ảnh QR.');

  // Nền trắng sạch
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, H);

  // Header xanh dương
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(0, 0, W, 132);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.fillText('CHUYỂN KHOẢN VIETQR', W / 2, 62);
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#e0f2fe';
  ctx.fillText(params.subtitle || 'Quét bằng app Ngân hàng bất kỳ (NAPAS 247)', W / 2, 102);

  // Khung thẻ trắng chứa QR
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(70, 160, W - 140, 520, 24);
  ctx.fill();
  ctx.stroke();

  // Mã QR căn giữa
  ctx.drawImage(qrCanvas, (W - 460) / 2, 190, 460, 460);

  // Thông tin chuyển khoản bên dưới
  let y = 735;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${params.bankAccount.bankName} • ${params.bankAccount.accountNumber}`, W / 2, y);

  y += 42;
  ctx.fillStyle = '#334155';
  ctx.font = 'bold 25px system-ui, -apple-system, sans-serif';
  ctx.fillText((params.bankAccount.accountName || '').toUpperCase(), W / 2, y);

  if (params.amount > 0) {
    y += 56;
    ctx.fillStyle = '#dc2626';
    ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
    ctx.fillText(formatMoney(params.amount), W / 2, y);
  }

  y += 48;
  ctx.fillStyle = '#0369a1';
  ctx.font = '600 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(`Nội dung: ${sanitizeVietQRDescription(params.description, 25)}`, W / 2, y);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Không xuất được ảnh QR.'))),
      'image/png',
      0.95
    );
  });

  return { blob, payload };
}
