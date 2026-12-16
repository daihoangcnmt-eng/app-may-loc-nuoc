import type {
  Apartment,
  AppSettings,
  BankReceiptFingerprint,
  Contact,
  Job,
  MessageTemplate,
  PaymentEntry,
  PaymentMethod,
  PaymentSource,
  PaymentStatus,
} from '../types/models.ts';
import { formatDateVN, formatMoney } from './format.ts';
import { stripVietnameseAccents } from './templatesNotebookLogic.ts';
import { cleanMessageText, formatPlaceName } from './textClean.ts';
import { isBankAccountConfigured } from './vietqr.ts';
import { newUUID } from './uuid.ts';

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  chua_thu: 'Chưa thu',
  da_thu_tien_mat: 'Đã thu tiền mặt',
  da_chuyen_khoan: 'Đã chuyển khoản',
  thu_mot_phan: 'Thu một phần',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  tien_mat: 'Tiền mặt',
  chuyen_khoan: 'Chuyển khoản',
};

export const PAYMENT_SOURCE_LABELS: Record<PaymentSource, string> = {
  manual: 'Nhập tay',
  ai_receipt: 'AI đọc biên lai',
};

/**
 * Mặc định thanh toán cho việc MỚI (Chặng 6B.1 mục 10):
 * - Tổng tiền > 0 -> mặc định 'chua_thu'
 * - Tổng tiền === 0 (bảo hành / miễn phí) -> không tính công nợ
 */
export function createDefaultNewJobPaymentStatus(collectedAmount: number): PaymentStatus {
  const total = Math.max(0, Math.round(Number(collectedAmount) || 0));
  return total > 0 ? 'chua_thu' : 'da_thu_tien_mat';
}

/** Kiểm tra việc 0đ (bảo hành, miễn phí): không nợ, không tạo QR, không gắn Chậm TT */
export function isZeroAmountJob(job: Pick<Job, 'collectedAmount'>): boolean {
  return Math.max(0, Math.round(Number(job.collectedAmount) || 0)) <= 0;
}

/** Chỉ cho phép tạo QR chuyển khoản khi việc không hủy và còn tiền phải thu > 0 */
export function canCreatePaymentQr(
  job: Pick<Job, 'deleted' | 'status' | 'collectedAmount' | 'paymentStatus' | 'paidAmount' | 'payments'>
): boolean {
  if (job.deleted || job.status === 'huy') return false;
  return getJobRemainingDebt(job) > 0;
}

/** Lấy danh sách các lần thu ĐANG HIỆU LỰC (chưa bị xóa mềm) theo thứ tự ngày tăng dần */
export function getActivePaymentEntries(
  job: Pick<Job, 'payments'>
): PaymentEntry[] {
  if (!Array.isArray(job.payments)) return [];
  return job.payments
    .filter((p) => p && !p.deleted && Math.round(Number(p.amount) || 0) > 0)
    .sort((a, b) => {
      const cmpDate = (a.date || '').localeCompare(b.date || '');
      if (cmpDate !== 0) return cmpDate;
      const cmpCreated = (a.createdAt || a.updatedAt || '').localeCompare(b.createdAt || b.updatedAt || '');
      if (cmpCreated !== 0) return cmpCreated;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Tạo mã cố định cho lần thu sinh từ dữ liệu cũ (Chặng 7B.1 - A2)
 * để 2 máy cùng chuyển đổi cùng 1 việc cho ra CÙNG 1 ID, không bị nhân đôi khi gộp đồng bộ.
 */
export function makeLegacyPaymentEntryId(jobId: string, index = 0): string {
  return index <= 0 ? `legacy-pay-${jobId}` : `legacy-pay-${jobId}-${index}`;
}

/**
 * Chuyển đổi dữ liệu cũ "Thu một phần" (chỉ có `paidAmount > 0` mà chưa có mảng `payments`)
 * thành 1 mục PaymentEntry chuẩn để dùng thống nhất & đồng bộ 2 máy.
 */
export function migrateLegacyPartialPaymentJob(
  job: Job,
  options?: { deviceId?: string; nowISO?: string; idGenerator?: () => string }
): { job: Job; migrated: boolean } {
  if (Array.isArray(job.payments)) {
    return { job, migrated: false };
  }
  const partialAmt = Math.max(0, Math.round(Number(job.paidAmount) || 0));
  if (job.paymentStatus !== 'thu_mot_phan' || partialAmt <= 0) {
    return { job, migrated: false };
  }

  const nowISO = options?.nowISO ?? job.updatedAt ?? new Date().toISOString();
  const deviceId = options?.deviceId ?? job.deviceId ?? 'local';
  const entryId = options?.idGenerator ? options.idGenerator() : makeLegacyPaymentEntryId(job.id);
  const noteLower = stripVietnameseAccents(job.paymentNote || '').toLowerCase();
  const inferredMethod: PaymentMethod =
    noteLower.includes('ck') || noteLower.includes('chuyen khoan') || noteLower.includes('bank')
      ? 'chuyen_khoan'
      : 'tien_mat';

  const legacyEntry: PaymentEntry = {
    id: entryId,
    amount: partialAmt,
    date: job.paidDate || job.executionDate || job.scheduledDate || job.contactDate || nowISO.slice(0, 10),
    method: inferredMethod,
    source: 'manual',
    note: job.paymentNote || 'Thu một phần (chuyển đổi từ dữ liệu cũ)',
    createdAt: job.paidDate ? `${job.paidDate}T00:00:00.000Z` : nowISO,
    updatedAt: nowISO,
    deviceId,
    deleted: false,
  };

  const derived = derivePaymentFieldsFromHistory(job.collectedAmount, [legacyEntry], job.paymentStatus);
  return {
    migrated: true,
    job: {
      ...job,
      ...derived,
    },
  };
}

/**
 * Khởi tạo mảng `payments` hiện có của 1 công việc khi người dùng bắt đầu thêm/sửa lần thu.
 * - Nếu đã có `job.payments` -> giữ nguyên (kể cả tombstone).
 * - Nếu là dữ liệu cũ `thu_mot_phan` -> tự quy đổi thành 1 lần thu.
 * - Nếu là dữ liệu cũ `da_thu_tien_mat` / `da_chuyen_khoan` và đã thu đủ -> quy đổi thành 1 lần thu để sửa được.
 */
export function materializeJobPayments(
  job: Pick<
    Job,
    'id' | 'status' | 'collectedAmount' | 'paymentStatus' | 'paidAmount' | 'paidDate' | 'paymentNote' | 'payments' | 'executionDate' | 'scheduledDate' | 'contactDate' | 'updatedAt' | 'deviceId'
  >,
  options?: { deviceId?: string; nowISO?: string; idGenerator?: () => string }
): PaymentEntry[] {
  if (Array.isArray(job.payments)) {
    return job.payments.map((p) => ({ ...p }));
  }

  const nowISO = options?.nowISO ?? job.updatedAt ?? new Date().toISOString();
  const deviceId = options?.deviceId ?? job.deviceId ?? 'local';
  const entryId = options?.idGenerator ? options.idGenerator() : makeLegacyPaymentEntryId(job.id);
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  const effStatus = getEffectivePaymentStatus(job);
  const baseDate =
    job.paidDate || job.executionDate || job.scheduledDate || job.contactDate || nowISO.slice(0, 10);

  if (effStatus === 'thu_mot_phan') {
    const partial = Math.max(0, Math.round(Number(job.paidAmount) || 0));
    if (partial > 0) {
      const noteLower = stripVietnameseAccents(job.paymentNote || '').toLowerCase();
      const method: PaymentMethod =
        noteLower.includes('ck') || noteLower.includes('chuyen khoan') ? 'chuyen_khoan' : 'tien_mat';
      return [
        {
          id: entryId,
          amount: partial,
          date: baseDate,
          method,
          source: 'manual',
          note: job.paymentNote || undefined,
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
          deleted: false,
        },
      ];
    }
    return [];
  }

  if ((effStatus === 'da_thu_tien_mat' || effStatus === 'da_chuyen_khoan') && total > 0) {
    return [
      {
        id: entryId,
        amount: total,
        date: baseDate,
        method: effStatus === 'da_chuyen_khoan' ? 'chuyen_khoan' : 'tien_mat',
        source: 'manual',
        note: job.paymentNote || undefined,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      },
    ];
  }

  return [];
}

/**
 * Suy ra toàn bộ trường thanh toán (`payments`, `paidAmount`, `paidDate`, `paymentStatus`)
 * từ danh sách lịch sử các lần thu — NGUỒN TÍNH DUY NHẤT!
 */
export function derivePaymentFieldsFromHistory(
  collectedAmount: number,
  payments: PaymentEntry[],
  fallbackStatus?: PaymentStatus
): {
  payments: PaymentEntry[];
  paidAmount: number;
  paidDate?: string;
  paymentStatus: PaymentStatus;
} {
  const total = Math.max(0, Math.round(Number(collectedAmount) || 0));
  const active = getActivePaymentEntries({ payments });
  const rawPaid = active.reduce((sum, p) => sum + Math.max(0, Math.round(Number(p.amount) || 0)), 0);
  const latest = active.length > 0 ? active[active.length - 1] : undefined;
  const paidDate = latest?.date;

  if (total <= 0) {
    return {
      payments,
      paidAmount: 0,
      paidDate,
      paymentStatus: fallbackStatus === 'da_chuyen_khoan' ? 'da_chuyen_khoan' : 'da_thu_tien_mat',
    };
  }

  if (rawPaid <= 0) {
    return {
      payments,
      paidAmount: 0,
      paidDate: undefined,
      paymentStatus: 'chua_thu',
    };
  }

  if (rawPaid < total) {
    return {
      payments,
      paidAmount: rawPaid,
      paidDate,
      paymentStatus: 'thu_mot_phan',
    };
  }

  // Đã thu đủ (>= total): lấy hình thức của lần thu cuối cùng (hoặc chuyển khoản nếu toàn bộ là CK)
  const settledMethod: PaymentMethod = latest?.method ?? 'tien_mat';
  return {
    payments,
    paidAmount: Math.min(total, rawPaid),
    paidDate,
    paymentStatus: settledMethod === 'chuyen_khoan' ? 'da_chuyen_khoan' : 'da_thu_tien_mat',
  };
}

/**
 * Quy tắc NGUỒN DUY NHẤT (Chặng 6B.1):
 * - Việc có mảng `payments` -> luôn suy trạng thái từ tổng các lần thu đang hiệu lực.
 * - Việc 0đ -> không nợ (mặc định da_thu_tien_mat).
 * - Việc cũ nhập từ Excel (không có paymentStatus và không có payments) khi ở trạng thái `da_xong` -> Đã thu (lệch 0đ).
 */
export function getEffectivePaymentStatus(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount' | 'payments'>
): PaymentStatus {
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  if (Array.isArray(job.payments)) {
    return derivePaymentFieldsFromHistory(total, job.payments, job.paymentStatus).paymentStatus;
  }
  if (total <= 0) {
    return job.paymentStatus === 'da_chuyen_khoan' ? 'da_chuyen_khoan' : 'da_thu_tien_mat';
  }
  if (job.paymentStatus) return job.paymentStatus;
  if (job.status === 'da_xong') return 'da_thu_tien_mat';
  return 'chua_thu';
}

/** Tổng số tiền thực tế đã ghi nhận trong lịch sử thu (chưa cắt trần theo tổng tiền việc) */
export function getJobRawPaidTotal(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount' | 'payments'>
): number {
  if (job.status === 'huy') return 0;
  if (Array.isArray(job.payments)) {
    return getActivePaymentEntries(job).reduce(
      (sum, p) => sum + Math.max(0, Math.round(Number(p.amount) || 0)),
      0
    );
  }
  return getJobPaidAmount(job);
}

/** Số tiền ĐÃ THU thực tế của 1 công việc (NGUỒN TÍNH DUY NHẤT cho toàn bộ app) */
export function getJobPaidAmount(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount' | 'payments'>
): number {
  if (job.status === 'huy') return 0;
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  if (total <= 0) return 0;

  if (Array.isArray(job.payments)) {
    const rawPaid = getActivePaymentEntries(job).reduce(
      (sum, p) => sum + Math.max(0, Math.round(Number(p.amount) || 0)),
      0
    );
    return Math.min(total, rawPaid);
  }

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

/**
 * Số tiền khách đã đặt cọc / trả trước cho việc CHƯA hoàn thành (không bao gồm Đã xong & Hủy).
 * Chặng 7B.3 (B3): dùng để hiển thị "Đã cọc X đ", KHÔNG tính là công nợ.
 */
export function getJobDepositAmount(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount' | 'payments'>
): number {
  if (job.status === 'da_xong' || job.status === 'huy') return 0;
  return getJobPaidAmount(job);
}

/** Số tiền CÒN CHƯA THU (công nợ khách) của 1 công việc (NGUỒN TÍNH DUY NHẤT) */
export function getJobRemainingDebt(
  job: Pick<Job, 'paymentStatus' | 'status' | 'collectedAmount' | 'paidAmount' | 'payments'>
): number {
  // Chặng 7B.3 (B3): CHỈ việc Đã xong mới có công nợ. Tiền cọc của việc Hẹn/Đợi phản hồi... KHÔNG tính là nợ!
  if (job.status !== 'da_xong') return 0;
  const total = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
  if (total <= 0) return 0; // Việc 0đ (bảo hành, miễn phí) KHÔNG BAO GIỜ tính công nợ

  return Math.max(0, total - getJobPaidAmount(job));
}

/** Ngày nhận tiền gần nhất của công việc (dùng chung cho gắn nhãn Chậm thanh toán, báo cáo, phiếu) */
export function getLatestPaymentDate(
  job: Pick<Job, 'paidDate' | 'payments'>
): string | undefined {
  if (Array.isArray(job.payments)) {
    const active = getActivePaymentEntries(job);
    if (active.length > 0) {
      return active[active.length - 1].date;
    }
    return undefined;
  }
  return job.paidDate;
}

/** Thêm 1 lần thu vào công việc -> tự cập nhật paidAmount, paidDate, paymentStatus */
export function addPaymentEntryToJob(params: {
  job: Job;
  amount: number;
  date: string;
  method: PaymentMethod;
  source: PaymentSource;
  note?: string;
  receiptFingerprintId?: string;
  deviceId: string;
  nowISO?: string;
  idGenerator?: () => string;
}): { job: Job; entry: PaymentEntry } {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const genId = params.idGenerator ?? newUUID;
  const existing = materializeJobPayments(params.job, {
    deviceId: params.deviceId,
    nowISO,
    idGenerator: genId,
  });

  const entry: PaymentEntry = {
    id: genId(),
    amount: Math.max(0, Math.round(Number(params.amount) || 0)),
    date: params.date,
    method: params.method,
    source: params.source,
    note: params.note?.trim() || undefined,
    receiptFingerprintId: params.receiptFingerprintId,
    createdAt: nowISO,
    updatedAt: nowISO,
    deviceId: params.deviceId,
    deleted: false,
  };

  const nextPayments = [...existing, entry];
  const derived = derivePaymentFieldsFromHistory(params.job.collectedAmount, nextPayments);

  return {
    entry,
    job: {
      ...params.job,
      ...derived,
      paymentNote: entry.note || params.job.paymentNote,
      updatedAt: nowISO,
      deviceId: params.deviceId,
    },
  };
}

/** Sửa 1 lần thu trong lịch sử -> tự suy lại trạng thái & tổng đã thu */
export function updatePaymentEntryInJob(params: {
  job: Job;
  entryId: string;
  patch: Partial<Pick<PaymentEntry, 'amount' | 'date' | 'method' | 'note'>>;
  deviceId: string;
  nowISO?: string;
}): Job {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const existing = materializeJobPayments(params.job, { deviceId: params.deviceId, nowISO });
  const nextPayments = existing.map((p) =>
    p.id === params.entryId
      ? {
          ...p,
          ...(params.patch.amount !== undefined
            ? { amount: Math.max(0, Math.round(Number(params.patch.amount) || 0)) }
            : {}),
          ...(params.patch.date !== undefined ? { date: params.patch.date } : {}),
          ...(params.patch.method !== undefined ? { method: params.patch.method } : {}),
          ...(params.patch.note !== undefined ? { note: params.patch.note.trim() || undefined } : {}),
          updatedAt: nowISO,
          deviceId: params.deviceId,
        }
      : p
  );
  const derived = derivePaymentFieldsFromHistory(params.job.collectedAmount, nextPayments);
  return {
    ...params.job,
    ...derived,
    updatedAt: nowISO,
    deviceId: params.deviceId,
  };
}

/** Xóa mềm (tombstone) 1 lần thu để lan sang máy 2 an toàn -> tự suy lại trạng thái & tổng đã thu */
export function deletePaymentEntryInJob(params: {
  job: Job;
  entryId: string;
  deviceId: string;
  nowISO?: string;
}): Job {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const existing = materializeJobPayments(params.job, { deviceId: params.deviceId, nowISO });
  const nextPayments = existing.map((p) =>
    p.id === params.entryId
      ? {
          ...p,
          deleted: true,
          updatedAt: nowISO,
          deviceId: params.deviceId,
        }
      : p
  );
  const derived = derivePaymentFieldsFromHistory(params.job.collectedAmount, nextPayments);
  return {
    ...params.job,
    ...derived,
    updatedAt: nowISO,
    deviceId: params.deviceId,
  };
}

/**
 * Gộp mảng lịch sử thu `payments` của 1 công việc giữa 2 máy theo `id` từng lần thu (LWW).
 * KHÔNG BAO GIỜ ghi đè cả mảng — nếu máy A thêm lần thu 1 và máy B thêm lần thu 2, kết quả giữ CẢ 2!
 */
export function mergeJobPaymentsById(
  localPayments?: PaymentEntry[],
  remotePayments?: PaymentEntry[]
): PaymentEntry[] | undefined {
  if (!Array.isArray(localPayments) && !Array.isArray(remotePayments)) {
    return undefined;
  }
  const byId = new Map<string, PaymentEntry>();
  for (const p of localPayments ?? []) {
    if (p?.id) byId.set(p.id, { ...p });
  }
  for (const remote of remotePayments ?? []) {
    if (!remote?.id) continue;
    const local = byId.get(remote.id);
    if (!local) {
      byId.set(remote.id, { ...remote });
      continue;
    }
    const localMs = Date.parse(local.updatedAt || local.createdAt || '') || 0;
    const remoteMs = Date.parse(remote.updatedAt || remote.createdAt || '') || 0;
    const remoteWins =
      remoteMs > localMs ||
      (remoteMs === localMs && (remote.deviceId || '') > (local.deviceId || ''));
    if (remoteWins) {
      // Gộp không phá hủy trường bị thiếu
      const merged: PaymentEntry = { ...local, ...remote };
      const remoteRec = remote as unknown as Record<string, unknown>;
      const mergedRec = merged as unknown as Record<string, unknown>;
      for (const k of Object.keys(local) as Array<keyof PaymentEntry>) {
        if (remoteRec[k] === undefined && local[k] !== undefined) {
          mergedRec[k] = local[k];
        }
      }
      byId.set(remote.id, merged);
    } else {
      const merged: PaymentEntry = { ...remote, ...local };
      const localRec = local as unknown as Record<string, unknown>;
      const mergedRec = merged as unknown as Record<string, unknown>;
      for (const k of Object.keys(remote) as Array<keyof PaymentEntry>) {
        if (localRec[k] === undefined && remote[k] !== undefined) {
          mergedRec[k] = remote[k];
        }
      }
      byId.set(remote.id, merged);
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const cmpDate = (a.date || '').localeCompare(b.date || '');
    if (cmpDate !== 0) return cmpDate;
    return a.id.localeCompare(b.id);
  });
}

export interface DuplicatePaymentGroup {
  date: string;
  amount: number;
  count: number;
}

export interface DuplicatePaymentJobItem {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  duplicateGroups: DuplicatePaymentGroup[];
  activePaymentCount: number;
  rawPaidTotal: number;
}

/**
 * Quét CHỈ ĐỌC các công việc có >= 2 lần thu tiền cùng số tiền và cùng ngày (Chặng 7B.1 - A2).
 * Không tự xóa/gộp dữ liệu; chỉ liệt kê để chủ app mở việc và tự kiểm tra.
 */
export function findJobsWithDuplicatePayments(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
}): DuplicatePaymentJobItem[] {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const results: DuplicatePaymentJobItem[] = [];

  for (const job of params.jobs) {
    if (job.deleted || job.status === 'huy') continue;
    const active = getActivePaymentEntries(job);
    if (active.length < 2) continue;

    const buckets = new Map<string, DuplicatePaymentGroup>();
    for (const entry of active) {
      const amt = Math.max(0, Math.round(Number(entry.amount) || 0));
      const dt = (entry.date || '').slice(0, 10);
      const key = `${dt}__${amt}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        buckets.set(key, { date: dt, amount: amt, count: 1 });
      }
    }

    const duplicateGroups = Array.from(buckets.values()).filter((g) => g.count >= 2);
    if (duplicateGroups.length === 0) continue;

    results.push({
      job,
      apartment: aptMap.get(job.apartmentId),
      contact: ctMap.get(job.contactId),
      duplicateGroups,
      activePaymentCount: active.length,
      rawPaidTotal: getJobRawPaidTotal(job),
    });
  }

  results.sort((a, b) =>
    (b.job.executionDate || b.job.scheduledDate || b.job.contactDate || '').localeCompare(
      a.job.executionDate || a.job.scheduledDate || a.job.contactDate || ''
    )
  );
  return results;
}

export interface CancelledJobWithPaidMoneyItem {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  paidAmount: number;
}

/**
 * Quét CHỈ ĐỌC các việc đã Hủy (`status === 'huy'`) nhưng có ghi nhận tiền đã thu/cọc (Chặng 7B.3 – B3).
 * Có thể cần hoàn cọc cho khách — không tự sửa dữ liệu, chỉ liệt kê để chủ app mở việc xử lý.
 */
export function findCancelledJobsWithPaidMoney(params: {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
}): CancelledJobWithPaidMoneyItem[] {
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const results: CancelledJobWithPaidMoneyItem[] = [];

  for (const job of params.jobs) {
    if (job.deleted || job.status !== 'huy') continue;
    let recordedPaid = 0;
    if (Array.isArray(job.payments)) {
      recordedPaid = getActivePaymentEntries(job).reduce(
        (sum, p) => sum + Math.max(0, Math.round(Number(p.amount) || 0)),
        0
      );
    } else if (job.paymentStatus === 'thu_mot_phan') {
      recordedPaid = Math.max(0, Math.round(Number(job.paidAmount) || 0));
    } else if (
      job.paymentStatus === 'da_thu_tien_mat' ||
      job.paymentStatus === 'da_chuyen_khoan'
    ) {
      recordedPaid = Math.max(0, Math.round(Number(job.collectedAmount) || 0));
    } else if ((job.paidAmount || 0) > 0) {
      recordedPaid = Math.max(0, Math.round(Number(job.paidAmount) || 0));
    }

    if (recordedPaid <= 0) continue;
    results.push({
      job,
      apartment: aptMap.get(job.apartmentId),
      contact: ctMap.get(job.contactId),
      paidAmount: recordedPaid,
    });
  }

  results.sort((a, b) =>
    (b.job.executionDate || b.job.scheduledDate || b.job.contactDate || '').localeCompare(
      a.job.executionDate || a.job.scheduledDate || a.job.contactDate || ''
    )
  );
  return results;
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

/** Tổng hợp danh sách công việc Chưa thu tiền / Thu một phần (NGUỒN TÍNH DUY NHẤT cho 5 màn hình) */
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

/** Tính hàm băm SHA-256 hex cho dữ liệu ảnh biên lai chuyển khoản (dùng chống khớp trùng) */
export async function computeImageSha256Hex(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function normalizeRefCode(code?: string): string {
  return (code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export interface DuplicateBankReceiptCheckResult {
  isDuplicate: boolean;
  matchedFingerprint?: BankReceiptFingerprint;
  reason?: 'reference_code' | 'image_hash' | 'amount_datetime';
  warningMessage?: string;
}

/**
 * Kiểm tra biên lai chuyển khoản AI đọc được đã từng được dùng để ghi nhận thanh toán chưa.
 * Khớp theo: (1) mã giao dịch, (2) SHA-256 ảnh biên lai, hoặc (3) số tiền + ngày + giờ CK.
 */
export function findDuplicateBankReceipt(params: {
  referenceCode?: string;
  imageHash?: string;
  amount: number;
  transferDateISO?: string;
  transferTimeHHmm?: string;
  existingFingerprints: BankReceiptFingerprint[];
}): DuplicateBankReceiptCheckResult {
  const active = params.existingFingerprints.filter((f) => !f.deleted);
  const refNorm = normalizeRefCode(params.referenceCode);
  const imgHash = (params.imageHash || '').trim().toLowerCase();
  const amountInt = Math.max(0, Math.round(Number(params.amount) || 0));
  const dateISO = (params.transferDateISO || '').slice(0, 10);
  const timeHHmm = (params.transferTimeHHmm || '').trim();

  for (const fp of active) {
    if (refNorm.length >= 4 && normalizeRefCode(fp.referenceCode) === refNorm) {
      return {
        isDuplicate: true,
        matchedFingerprint: fp,
        reason: 'reference_code',
        warningMessage: `Biên lai này đã ghi cho việc ${fp.jobSummary} (trùng mã giao dịch ${params.referenceCode}).`,
      };
    }
    if (imgHash.length >= 16 && (fp.imageHash || '').trim().toLowerCase() === imgHash) {
      return {
        isDuplicate: true,
        matchedFingerprint: fp,
        reason: 'image_hash',
        warningMessage: `Biên lai này đã ghi cho việc ${fp.jobSummary} (trùng ảnh biên lai đã dùng trước đó).`,
      };
    }
    if (
      amountInt > 0 &&
      Math.round(Number(fp.amount) || 0) === amountInt &&
      dateISO.length === 10 &&
      (fp.transferDateISO || '').slice(0, 10) === dateISO &&
      timeHHmm.length >= 4 &&
      (fp.transferTimeHHmm || '').trim() === timeHHmm
    ) {
      return {
        isDuplicate: true,
        matchedFingerprint: fp,
        reason: 'amount_datetime',
        warningMessage: `Biên lai này đã ghi cho việc ${fp.jobSummary} (trùng số tiền ${formatMoney(amountInt)} lúc ${timeHHmm} ngày ${formatDateVN(dateISO)}).`,
      };
    }
  }

  return { isDuplicate: false };
}

export type BankTransferAmountRelation = 'exact' | 'partial' | 'overpay';

export interface BankTransferMatchCandidate {
  item: ReceivableItem;
  score: number;
  reasons: string[];
  isHighConfidence: boolean;
  /** So sánh số tiền CK với số còn nợ của việc này: đủ / thiếu (gợi ý thu 1 phần) / thừa (cảnh báo chọn tay) */
  amountRelation: BankTransferAmountRelation;
  /** transferAmount - item.remainingAmount (< 0: thiếu, = 0: vừa đủ, > 0: thừa) */
  diffAmount: number;
}

function compactAlnum(str?: string): string {
  return stripVietnameseAccents(str || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function extractNoteDateDDMMTokens(content?: string): Set<string> {
  const tokens = new Set<string>();
  const raw = (content || '').toUpperCase();
  // Mẫu cũ có dấu "/": vd "12/12", "5/9", "05/09"
  for (const m of raw.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
    const d = m[1].padStart(2, '0');
    const mo = m[2].padStart(2, '0');
    tokens.add(`${d}${mo}`);
  }
  // Mẫu mới 4 chữ số DDMM đứng riêng: vd "A1203 1212"
  for (const m of raw.matchAll(/(?:^|\s)(\d{4})(?:\s|$)/g)) {
    tokens.add(m[1]);
  }
  return tokens;
}

/**
 * Khớp dữ liệu đọc từ ảnh chuyển khoản (số tiền, nội dung, ngày, người chuyển)
 * với danh sách các việc Chưa thu / Thu một phần.
 * Hỗ trợ CẢ mẫu nội dung mới "<MÃ CĂN> <DDMM>" (không "/") lẫn mẫu cũ có "/".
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
  const noteDateTokens = extractNoteDateDDMMTokens(params.content);

  const scored: BankTransferMatchCandidate[] = [];

  for (const item of params.unpaidItems) {
    let score = 0;
    const reasons: string[] = [];

    const diffAmount = targetAmount - item.remainingAmount;
    const amountRelation: BankTransferAmountRelation =
      diffAmount === 0 ? 'exact' : diffAmount < 0 ? 'partial' : 'overpay';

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

    // 2. Khớp mã căn trong nội dung chuyển khoản (nhận cả "A1203 1212", "A2 23 08 1212", "A2.23.08 12/12")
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

    // 2b. Khớp ngày DDMM trong nội dung CK (mẫu mới 1212 hoặc mẫu cũ 12/12)
    if (item.jobDate && /^\d{4}-\d{2}-\d{2}/.test(item.jobDate)) {
      const [, mo, d] = item.jobDate.slice(0, 10).split('-');
      if (noteDateTokens.has(`${d}${mo}`)) {
        score += 12;
        reasons.push(`Nội dung CK khớp ngày ${d}/${mo}`);
      }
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
      const hitInSender =
        senderClean && (senderClean.includes(ctName) || nameParts.some((p) => senderClean.includes(p)));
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
        // Chỉ độ tin cậy cao 1 chạm khi khớp vừa đủ số nợ (nếu thừa/thiếu thì để người dùng chủ động xác nhận!)
        isHighConfidence: score >= 75 && amountRelation === 'exact',
        amountRelation,
        diffAmount,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score);
}

/**
 * Khi số tiền CK lớn hơn số nợ của 1 việc, gợi ý phân bổ cho các việc chưa thu khác cùng căn hộ.
 */
export function suggestMultiJobAllocationForOverpay(params: {
  amount: number;
  apartmentId: string;
  unpaidItems: ReceivableItem[];
}): {
  sameApartmentItems: ReceivableItem[];
  totalSameApartmentDebt: number;
  matchesExactSum: boolean;
} {
  const sameApartmentItems = params.unpaidItems
    .filter((i) => i.job.apartmentId === params.apartmentId)
    .sort((a, b) => (a.jobDate || '').localeCompare(b.jobDate || ''));
  const totalSameApartmentDebt = sameApartmentItems.reduce((s, i) => s + i.remainingAmount, 0);
  const amt = Math.max(0, Math.round(Number(params.amount) || 0));
  return {
    sameApartmentItems,
    totalSameApartmentDebt,
    matchesExactSum: sameApartmentItems.length >= 2 && amt === totalSameApartmentDebt,
  };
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
    ? `Thông tin chuyển khoản:\n- Ngân hàng: ${bank!.bankName || ''}\n- Số TK: ${bank!.accountNumber}\n- Chủ TK: ${(bank!.accountName || '').toUpperCase()}`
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
