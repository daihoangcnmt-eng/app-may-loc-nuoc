import type {
  Apartment,
  AppSettings,
  Contact,
  Job,
  MessageTemplate,
  PaymentStatus,
} from '../types/models.ts';
import { formatDateVN, formatMoney } from './format.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { cleanMessageText, formatPlaceName } from './textClean.ts';
import { isBankAccountConfigured } from './vietqr.ts';

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  chua_thu: 'Chưa thu',
  da_thu_tien_mat: 'Đã thu tiền mặt',
  da_chuyen_khoan: 'Đã chuyển khoản',
  thu_mot_phan: 'Thu một phần',
};

/**
 * Quy tắc Chặng 6B:
 * - Việc cũ nhập từ Excel (không có paymentStatus) khi ở trạng thái `da_xong` mặc định là Đã thu (giữ nguyên 0đ lệch).
 * - Việc mới có paymentStatus thì tôn trọng đúng trường đó.
 */
export function getEffectivePaymentStatus(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount'>
): PaymentStatus {
  if (job.paymentStatus) return job.paymentStatus;
  if (job.status === 'da_xong') return 'da_thu_tien_mat';
  return 'chua_thu';
}

/** Số tiền ĐÃ THU thực tế của 1 công việc */
export function getJobPaidAmount(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount'>
): number {
  if (job.status === 'huy') return 0;
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  const pStatus = getEffectivePaymentStatus(job);
  if (pStatus === 'da_thu_tien_mat' || pStatus === 'da_chuyen_khoan') {
    return total;
  }
  if (pStatus === 'thu_mot_phan') {
    const partial = Math.max(0, Math.round(Number(job.paidAmount) || 0));
    return Math.min(total, partial);
  }
  return 0;
}

/** Số tiền CÒN CHƯA THU (công nợ khách) của 1 công việc */
export function getJobRemainingDebt(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount'>
): number {
  if (job.status === 'huy') return 0;
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  if (total <= 0) return 0;
  // Chỉ tính nợ cho việc Đã xong hoặc việc đã chủ động ghi nhận công nợ / thu một phần
  const hasExplicitDebt =
    job.paymentStatus === 'chua_thu' || job.paymentStatus === 'thu_mot_phan';
  if (job.status !== 'da_xong' && !hasExplicitDebt) return 0;
  return Math.max(0, total - getJobPaidAmount(job));
}

export interface ReceivableItem {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  paymentStatus: PaymentStatus;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  jobDate: string;
}

export interface ReceivablesSummary {
  items: ReceivableItem[];
  totalUnpaidAmount: number;
  totalJobs: number;
}

/** Tổng hợp danh sách công việc Chưa thu tiền / Thu một phần */
export function computeReceivablesSummary(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
}): ReceivablesSummary {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));

  const items: ReceivableItem[] = [];
  let totalUnpaidAmount = 0;

  for (const job of params.jobs) {
    if (job.deleted || job.status === 'huy') continue;
    const remainingAmount = getJobRemainingDebt(job);
    if (remainingAmount <= 0) continue;

    const totalAmount = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
    const paidAmount = getJobPaidAmount(job);
    const jobDate = job.executionDate || job.scheduledDate || job.contactDate || '';

    items.push({
      job,
      apartment: aptMap.get(job.apartmentId),
      contact: ctMap.get(job.contactId),
      paymentStatus: getEffectivePaymentStatus(job),
      totalAmount,
      paidAmount,
      remainingAmount,
      jobDate,
    });
    totalUnpaidAmount += remainingAmount;
  }

  items.sort((a, b) => (b.jobDate || '').localeCompare(a.jobDate || ''));

  return {
    items,
    totalUnpaidAmount,
    totalJobs: items.length,
  };
}

export interface BankTransferMatchCandidate {
  item: ReceivableItem;
  score: number;
  reasons: string[];
  isHighConfidence: boolean;
}

function compactAlnum(str?: string): string {
  return stripVietnameseAccents(str || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Khớp dữ liệu đọc từ ảnh chuyển khoản (số tiền, nội dung, ngày, người chuyển)
 * với danh sách các việc Chưa thu / Thu một phần.
 */
export function matchBankTransferToUnpaidJobs(params: {
  amount: number;
  content?: string;
  transferDateISO?: string;
  senderName?: string;
  unpaidItems: ReceivableItem[];
}): BankTransferMatchCandidate[] {
  const targetAmount = Math.max(0, Math.round(Number(params.amount) || 0));
  const contentCompact = compactAlnum(params.content);
  const contentClean = stripVietnameseAccents(params.content || '').toLowerCase();
  const senderClean = stripVietnameseAccents(params.senderName || '').toLowerCase();

  const scored: BankTransferMatchCandidate[] = [];

  for (const item of params.unpaidItems) {
    let score = 0;
    const reasons: string[] = [];

    // 1. Khớp số tiền (ưu tiên khớp đúng số còn nợ hoặc tổng tiền việc)
    if (targetAmount > 0) {
      if (targetAmount === item.remainingAmount) {
        score += 55;
        reasons.push(`Khớp đúng số tiền còn nợ (${formatMoney(targetAmount)})`);
      } else if (targetAmount === item.totalAmount) {
        score += 48;
        reasons.push(`Khớp tổng tiền việc (${formatMoney(targetAmount)})`);
      } else if (Math.abs(targetAmount - item.remainingAmount) <= 10_000) {
        score += 20;
        reasons.push('Số tiền gần sát');
      }
    }

    // 2. Khớp mã căn trong nội dung chuyển khoản
    const unitCodes = [
      item.apartment?.normalizedUnitCode,
      item.apartment?.unitCode,
    ]
      .map((u) => compactAlnum(u))
      .filter((u) => u.length >= 2);

    const matchedUnit = unitCodes.find((u) => contentCompact.includes(u));
    if (matchedUnit) {
      score += 40;
      reasons.push(`Nội dung CK có mã căn ${item.apartment?.normalizedUnitCode || item.apartment?.unitCode}`);
    }

    // 3. Khớp tên dự án trong nội dung
    const projCompact = compactAlnum(item.apartment?.project);
    if (projCompact.length >= 4 && contentCompact.includes(projCompact)) {
      score += 10;
      reasons.push(`Có tên khu ${item.apartment?.project}`);
    }

    // 4. Khớp tên khách / người chuyển
    const ctName = stripVietnameseAccents(item.contact?.name || '').toLowerCase().trim();
    if (ctName.length >= 2) {
      const nameParts = ctName.split(/\s+/).filter((p) => p.length >= 2);
      const hitInSender = senderClean && (senderClean.includes(ctName) || nameParts.some((p) => senderClean.includes(p)));
      const hitInContent = contentClean && contentClean.includes(ctName);
      if (hitInSender || hitInContent) {
        score += 15;
        reasons.push(`Khớp tên khách ${item.contact?.name}`);
      }
    }

    // 5. Gần ngày thực hiện việc (trong vòng 14 ngày)
    if (params.transferDateISO && item.jobDate) {
      const t1 = Date.parse(`${params.transferDateISO.slice(0, 10)}T00:00:00Z`);
      const t2 = Date.parse(`${item.jobDate.slice(0, 10)}T00:00:00Z`);
      if (!Number.isNaN(t1) && !Number.isNaN(t2)) {
        const diffDays = Math.abs(Math.round((t1 - t2) / 86400000));
        if (diffDays <= 3) {
          score += 12;
          reasons.push('Ngày chuyển trùng/sát ngày làm');
        } else if (diffDays <= 14) {
          score += 6;
        }
      }
    }

    if (score > 0) {
      scored.push({
        item,
        score,
        reasons,
        isHighConfidence: score >= 75,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score);
}

/** Soạn tin nhắn Nhắc thanh toán từ mẫu `nhac_thanh_toan` */
export function composePaymentReminderMessage(params: {
  item: ReceivableItem;
  settings: AppSettings;
  templates: MessageTemplate[];
}): string {
  const tpl =
    params.templates.find((t) => !t.deleted && t.key === 'nhac_thanh_toan') ?? {
      body: 'Chào anh/chị {ten}, em cảm ơn anh/chị đã tin tưởng sử dụng dịch vụ máy lọc nước căn {ma_can} ({du_an}) ngày {ngay} ạ.\nEm xin phép gửi lại số tiền còn cần thanh toán là {so_tien_con_no}.\n{thong_tin_ck}\nKhi nào tiện anh/chị chuyển giúp em và nhắn lại để em xác nhận nhé. Em cảm ơn anh/chị nhiều ạ!',
    };

  const bank = params.settings.bankAccount;
  const bankInfo = isBankAccountConfigured(bank)
    ? `Thông tin chuyển khoản:\n- Ngân hàng: ${bank!.bankName}\n- Số TK: ${bank!.accountNumber}\n- Chủ TK: ${(bank!.accountName || '').toUpperCase()}`
    : '';

  const maCan = params.item.apartment?.normalizedUnitCode || params.item.apartment?.unitCode || 'nhà mình';
  const duAn = formatPlaceName(params.item.apartment?.project || '');
  const ten = params.item.contact?.name?.trim() || 'anh/chị';
  const ngay = formatDateVN(params.item.jobDate) || 'gần đây';

  const text = tpl.body
    .replace(/\{ten\}/g, ten)
    .replace(/\{ma_can\}/g, maCan)
    .replace(/\{du_an\}/g, duAn || 'nhà mình')
    .replace(/\{ngay\}/g, ngay)
    .replace(/\{so_tien_con_no\}/g, formatMoney(params.item.remainingAmount))
    .replace(/\{thong_tin_ck\}/g, bankInfo)
    .replace(/\n{3,}/g, '\n\n');

  return cleanMessageText(text);
}
