import type { Apartment, BusinessProfile, Contact, Job, Referrer } from '../types/models.ts';
import { formatDateVN, formatMoney, SERVICE_LABELS } from './format.ts';
import { getJobStatsDate } from './statsEngine.ts';
import { cleanMessageText } from './textClean.ts';

export interface CommissionStatementResult {
  referrerName: string;
  periodLabel: string;
  jobCount: number;
  totalRevenue: number;
  totalCommission: number;
  paidCommission: number;
  unpaidCommission: number;
  includeCollectedAmount: boolean;
  /** Số việc nhập bù (6C.2) nằm trong bảng đối soát -> cảnh báo kiểm tra trước khi gửi */
  backfillJobCount: number;
  hasBackfillWarning: boolean;
  messageText: string;
}

/** Viết tắt tên khách khi căn hộ chưa có mã căn (vd "Nguyễn Văn Hùng" -> "N.V. Hùng") */
export function abbreviateCustomerName(fullName?: string): string {
  const parts = (fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Khách hàng';
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1];
  const initials = parts
    .slice(0, -1)
    .map((p) => `${p.charAt(0).toUpperCase()}.`)
    .join('');
  return `${initials} ${last}`;
}

/**
 * Tạo bảng tin nhắn Đối soát hoa hồng tháng (hoặc tất cả các kỳ) gửi Zalo cho Người giới thiệu.
 * Khớp 100% số liệu với Chặng 4B (`summarizeReferrers`).
 *
 * Quy tắc riêng tư (Chặng 6B.1 mục 8):
 * - Mặc định (`includeCollectedAmount = false`): CHỈ hiện mã căn (hoặc tên viết tắt), ngày,
 *   loại việc, hoa hồng, đã trả, còn nợ. TUYỆT ĐỐI KHÔNG hiện số tiền khách trả!
 * - Chỉ hiện tiền thu từng việc khi người dùng chủ động bật công tắc "Hiện tiền thu từng việc".
 */
export function buildReferrerCommissionStatement(params: {
  referrer: Referrer;
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  /** Dạng YYYY-MM (đối soát theo tháng) hoặc 'all' (tất cả thời gian) */
  monthKey: string | 'all';
  /** Mặc định false: KHÔNG hiện tiền khách trả */
  includeCollectedAmount?: boolean;
  businessProfile?: BusinessProfile;
}): CommissionStatementResult {
  const { referrer, monthKey } = params;
  const includeCollectedAmount = Boolean(params.includeCollectedAmount);
  const aptMap = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const ctMap = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));

  const refJobs = params.jobs
    .filter((j) => {
      // Chặng 7B.3 (B1): Bảng đối soát hoa hồng CHỈ bao gồm việc Đã xong
      if (j.deleted || j.status !== 'da_xong' || j.referrerId !== referrer.id) return false;
      if (monthKey === 'all') return true;
      const d = getJobStatsDate(j);
      return Boolean(d && d.slice(0, 7) === monthKey);
    })
    .sort((a, b) => getJobStatsDate(a).localeCompare(getJobStatsDate(b)));

  let totalRevenue = 0;
  let totalCommission = 0;
  let paidCommission = 0;
  let unpaidCommission = 0;
  let backfillJobCount = 0;

  const lines: string[] = [];
  refJobs.forEach((j, idx) => {
    if (j.isBackfill) backfillJobCount++;
    const apt = aptMap.get(j.apartmentId);
    const ct = ctMap.get(j.contactId);
    const unitCode = (apt?.normalizedUnitCode || apt?.unitCode || '').trim();
    const displayTarget = unitCode || abbreviateCustomerName(ct?.name);
    const serviceLabel =
      (j.serviceTypes ?? []).map((s) => SERVICE_LABELS[s] || s).join(', ') || 'Dịch vụ máy lọc nước';
    const dStr = formatDateVN(getJobStatsDate(j));
    const rev = j.status === 'da_xong' ? j.collectedAmount || 0 : 0;
    const comm = j.commissionAmount || 0;
    const isPaid = j.commissionStatus === 'da_tra';

    totalRevenue += rev;
    totalCommission += comm;
    if (comm > 0) {
      if (isPaid) paidCommission += comm;
      else unpaidCommission += comm;
    }

    if (includeCollectedAmount) {
      lines.push(
        `${idx + 1}. ${dStr} — ${displayTarget} (${serviceLabel}): Thu ${formatMoney(rev)} | HH ${formatMoney(comm)} [${isPaid ? 'Đã trả' : 'Chưa trả'}]`
      );
    } else {
      lines.push(
        `${idx + 1}. ${dStr} — ${displayTarget} (${serviceLabel}): HH ${formatMoney(comm)} [${isPaid ? 'Đã trả' : 'Chưa trả'}]`
      );
    }
  });

  const periodLabel =
    monthKey === 'all'
      ? 'tổng hợp'
      : `tháng ${Number(monthKey.slice(5, 7))}/${monthKey.slice(0, 4)}`;

  const header = `Chào ${referrer.name}, em gửi bảng đối soát hoa hồng ${periodLabel} ạ:`;
  const body =
    lines.length > 0
      ? lines.join('\n')
      : `(Chưa có phát sinh giới thiệu trong ${periodLabel})`;

  const totalLines = [
    `--- TỔNG KẾT ---`,
    `- Tổng số việc: ${refJobs.length}`,
    ...(includeCollectedAmount ? [`- Tổng tiền thu khách: ${formatMoney(totalRevenue)}`] : []),
    `- Tổng hoa hồng: ${formatMoney(totalCommission)}`,
    `- Đã trả: ${formatMoney(paidCommission)}`,
    `- Còn nợ: ${formatMoney(unpaidCommission)}`,
  ];
  const totals = totalLines.join('\n');

  const footer = params.businessProfile?.displayName
    ? `${referrer.name} kiểm tra giúp em nhé, có gì nhắn lại em (${params.businessProfile.displayName}) chuyển khoản ngay ạ. Cảm ơn nhiều ạ!`
    : `Anh/chị kiểm tra giúp em nhé, có gì nhắn lại em chuyển khoản ngay ạ. Em cảm ơn nhiều ạ!`;

  const messageText = cleanMessageText([header, body, totals, footer].join('\n\n'));

  return {
    referrerName: referrer.name,
    periodLabel,
    jobCount: refJobs.length,
    totalRevenue,
    totalCommission,
    paidCommission,
    unpaidCommission,
    includeCollectedAmount,
    backfillJobCount,
    hasBackfillWarning: backfillJobCount > 0,
    messageText,
  };
}
