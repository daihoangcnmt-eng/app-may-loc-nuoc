import { db, runWithRemoteSyncContext } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Inquiry, InquiryRejectReason } from '../types/models';
import {
  getTodayBatchSendStatusFromDb,
  trySendWithinLimit,
} from './batchLimitDb';
import { todayISO } from './format';
import {
  applyInquiryAutoClose,
  applyInquiryConverted,
  applyInquiryCustomerReplied,
  applyInquiryRejected,
  applyInquiryReminded,
  applyInquiryReopen,
  buildLegacyJobInquiryMigration,
  canSendInquiryReminder,
  computeInquirySummary,
  getLegacyMigratedInquiryId,
  resolveInquiryCadence,
  type LegacyInquiryMigrationResult,
} from './inquiryEngine';
import { getLocalDeviceId } from './uuid';

export async function saveInquiryToDb(inquiry: Inquiry): Promise<Inquiry> {
  await db.inquiries.put(inquiry);
  return inquiry;
}

/**
 * Ghi nhận đã gửi tin nhắn nhắc khách hỏi giá (sau khi chủ app tự gửi qua Nhắn 2 chạm / Zalo)
 * + tự cộng 1 lượt vào giới hạn tin/ngày (chung 2 máy).
 */
export async function markInquiryRemindedInDb(
  inquiryId: string,
  options?: { recordBatch?: boolean }
): Promise<{
  updated?: Inquiry;
  batchSentToday: number;
  batchLimit: number;
  blockedByLimit?: boolean;
  message?: string;
}> {
  const [existing, settings] = await Promise.all([
    db.inquiries.get(inquiryId),
    db.settings.get('main'),
  ]);
  const effSettings = settings ?? DEFAULT_SETTINGS;

  // Chặng 7B.4 (B5): chặn ghi nhắc cho khách Không tiềm năng / Đã chốt / Từ chối
  if (existing && !existing.deleted) {
    const canSend = canSendInquiryReminder(existing);
    if (!canSend.allowed) {
      const curBatch = await getTodayBatchSendStatusFromDb(effSettings.dailyBatchMessageLimit);
      return {
        updated: existing,
        batchSentToday: curBatch.usedToday,
        batchLimit: curBatch.limit,
        blockedByLimit: false,
        message: canSend.reason,
      };
    }
  }

  // Chặng 7B.4 (B4): kiểm tra giới hạn tin/ngày TRƯỚC khi ghi nhận nếu gọi độc lập (recordBatch !== false)
  let batchStatus = await getTodayBatchSendStatusFromDb(effSettings.dailyBatchMessageLimit);
  if (options?.recordBatch !== false) {
    const gate = await trySendWithinLimit({ limit: effSettings.dailyBatchMessageLimit });
    if (!gate.allowed) {
      return {
        updated: existing,
        batchSentToday: gate.status.usedToday,
        batchLimit: gate.status.limit,
        blockedByLimit: true,
        message: gate.message,
      };
    }
    batchStatus = gate.status;
  }

  const today = todayISO();
  let updated: Inquiry | undefined;
  if (existing && !existing.deleted) {
    updated = applyInquiryReminded(existing, today, effSettings);
    if (updated !== existing) {
      await db.inquiries.put(updated);
    }
  }
  return {
    updated,
    batchSentToday: batchStatus.usedToday,
    batchLimit: batchStatus.limit,
    blockedByLimit: false,
  };
}

/** Nút 1 chạm "Khách đã trả lời": đặt lại lịch nhắc từ hôm nay, số lần nhắc về 0 */
export async function markInquiryRepliedInDb(inquiryId: string): Promise<Inquiry | undefined> {
  const [existing, settings] = await Promise.all([
    db.inquiries.get(inquiryId),
    db.settings.get('main'),
  ]);
  if (!existing || existing.deleted) return undefined;
  const updated = applyInquiryCustomerReplied(existing, todayISO(), settings ?? DEFAULT_SETTINGS);
  await db.inquiries.put(updated);
  return updated;
}

/** Nút "Đưa lại vào danh sách" từ Không tiềm năng hoặc Từ chối */
export async function reopenInquiryInDb(inquiryId: string): Promise<Inquiry | undefined> {
  const [existing, settings] = await Promise.all([
    db.inquiries.get(inquiryId),
    db.settings.get('main'),
  ]);
  if (!existing || existing.deleted) return undefined;
  const updated = applyInquiryReopen(existing, todayISO(), settings ?? DEFAULT_SETTINGS);
  await db.inquiries.put(updated);
  return updated;
}

/** Đánh dấu Từ chối kèm lý do */
export async function rejectInquiryInDb(params: {
  inquiryId: string;
  reason: InquiryRejectReason;
  rejectNote?: string;
}): Promise<Inquiry | undefined> {
  const existing = await db.inquiries.get(params.inquiryId);
  if (!existing || existing.deleted) return undefined;
  const updated = applyInquiryRejected(existing, params.reason, params.rejectNote, todayISO());
  await db.inquiries.put(updated);
  return updated;
}

/** Đánh dấu Đã chốt sau khi lưu việc mới / căn mới */
export async function markInquiryConvertedInDb(params: {
  inquiryId: string;
  apartmentId?: string;
  contactId?: string;
  jobId?: string;
}): Promise<Inquiry | undefined> {
  const existing = await db.inquiries.get(params.inquiryId);
  if (!existing || existing.deleted) return undefined;
  const updated = applyInquiryConverted(
    existing,
    {
      apartmentId: params.apartmentId,
      contactId: params.contactId,
      jobId: params.jobId,
    },
    todayISO()
  );
  await db.inquiries.put(updated);
  return updated;
}

/**
 * Tự chuyển các bản ghi `da_nhac_2` đã quá `autoCloseDays` (mặc định 7 ngày) sang `khong_tiem_nang`.
 * KHÔNG xóa bản ghi — luôn giữ lại và có thể đưa lại vào danh sách.
 */
export async function autoCloseExpiredInquiriesInDb(): Promise<number> {
  const [inquiries, settings] = await Promise.all([
    db.inquiries.filter((x) => !x.deleted).toArray(),
    db.settings.get('main'),
  ]);
  const today = todayISO();
  const summary = computeInquirySummary({
    inquiries,
    todayISO: today,
    settings: settings ?? DEFAULT_SETTINGS,
  });
  if (summary.pendingAutoClose.length === 0) return 0;

  const nowISO = new Date().toISOString();
  const toSave = summary.pendingAutoClose.map((ev) =>
    applyInquiryAutoClose(ev.inquiry, today, nowISO)
  );
  await db.inquiries.bulkPut(toSave);
  return toSave.length;
}

/**
 * Chuyển đổi ĐÚNG 1 LẦN MỖI THIẾT BỊ (an toàn & idempotent) các việc hỏi giá cũ
 * (`moi_lien_he` / `da_bao_gia` / `doi_phan_hoi` / `khong_phan_hoi`) sang bảng `inquiries`.
 * Chặng 7B.4 (M0):
 * - Kiểm tra cờ riêng thiết bị `settings.stage6e1InquiriesMigratedAt`: đã có cờ thì bỏ qua ngay,
 *   KHÔNG tự sinh khách hỏi giá cho các việc mới đặt 4 trạng thái này về sau.
 * - Chỉ ghi cờ SAU KHI chuyển xong thành công.
 * - KHÔNG xóa hay sửa bất kỳ bản ghi nào trong bảng `jobs` và KHÔNG hồi sinh bản ghi đã xóa mềm.
 */
export async function migrateLegacyInquiryJobsInDb(options?: {
  force?: boolean;
}): Promise<LegacyInquiryMigrationResult & { skippedByFlag?: boolean }> {
  const settings = await db.settings.get('main');
  if (!options?.force && settings?.stage6e1InquiriesMigratedAt) {
    return {
      created: [],
      skippedAlreadyMigrated: 0,
      skippedByFlag: true,
      countsBySourceStatus: {
        moi_lien_he: 0,
        da_bao_gia: 0,
        doi_phan_hoi: 0,
        khong_phan_hoi: 0,
      },
      countsByTargetStatus: {
        moi_hoi: 0,
        da_nhac_1: 0,
        da_nhac_2: 0,
        khong_tiem_nang: 0,
        da_chot: 0,
        tu_choi: 0,
      },
    };
  }

  const [jobs, apartments, contacts, referrers, existingInquiries] = await Promise.all([
    db.jobs.toArray(),
    db.apartments.toArray(),
    db.contacts.toArray(),
    db.referrers.toArray(),
    db.inquiries.toArray(),
  ]);

  const nowISO = new Date().toISOString();
  const result = buildLegacyJobInquiryMigration({
    jobs,
    apartments,
    contacts,
    referrers,
    existingInquiries,
    todayISO: todayISO(),
    settings: settings ?? DEFAULT_SETTINGS,
    deviceId: settings?.deviceId || getLocalDeviceId(),
    nowISO,
  });

  if (result.created.length > 0) {
    // Dùng runWithRemoteSyncContext để giữ nguyên timestamp gốc (chống vòng lặp đẩy sync khi 2 máy cùng nâng cấp)
    await runWithRemoteSyncContext(async () => {
      await db.inquiries.bulkPut(result.created);
    });
  }

  // CHỈ ghi cờ sau khi bước chuyển đã hoàn tất thành công
  if (settings && !settings.stage6e1InquiriesMigratedAt) {
    await db.settings.update('main', { stage6e1InquiriesMigratedAt: nowISO });
  }

  return result;
}

/**
 * Thêm thủ công 1 công việc (ở 1 trong 4 trạng thái hỏi giá) vào Sổ khách hỏi giá
 * bằng mã cố định `inq_legacy_<jobId>` — bấm 2 lần KHÔNG bao giờ nhân đôi (Chặng 7B.4 – M0).
 */
export async function addJobToInquiryBookInDb(jobId: string): Promise<{
  inquiry?: Inquiry;
  created: boolean;
}> {
  const job = await db.jobs.get(jobId);
  if (!job || job.deleted) return { created: false };

  const stableId = getLegacyMigratedInquiryId(job.id);
  const existingById = await db.inquiries.get(stableId);
  if (existingById && !existingById.deleted) {
    return { inquiry: existingById, created: false };
  }
  const existingBySource = await db.inquiries
    .filter((i) => !i.deleted && i.sourceJobId === job.id)
    .first();
  if (existingBySource) {
    return { inquiry: existingBySource, created: false };
  }

  const [apartments, contacts, referrers, settings] = await Promise.all([
    db.apartments.toArray(),
    db.contacts.toArray(),
    db.referrers.toArray(),
    db.settings.get('main'),
  ]);
  const today = todayISO();
  const nowISO = new Date().toISOString();
  const effSettings = settings ?? DEFAULT_SETTINGS;
  const built = buildLegacyJobInquiryMigration({
    jobs: [job],
    apartments,
    contacts,
    referrers,
    existingInquiries: [],
    todayISO: today,
    settings: effSettings,
    deviceId: settings?.deviceId || getLocalDeviceId(),
    nowISO,
  });
  const base = built.created[0];
  if (!base) return { created: false };

  // Vì chủ app chủ động bấm "Thêm vào Sổ khách hỏi giá" để được nhắc lại -> đặt trạng thái đang theo dõi từ hôm nay
  const cadence = resolveInquiryCadence(effSettings);
  const nextDate = (() => {
    const [y, m, d] = today.split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    dt.setUTCDate(dt.getUTCDate() + cadence.followUp1Days);
    return dt.toISOString().slice(0, 10);
  })();
  const inquiry: Inquiry = {
    ...base,
    id: stableId,
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: today,
    nextFollowUpDate: nextDate,
    closedAt: undefined,
    deleted: false,
    updatedAt: nowISO,
  };
  await db.inquiries.put(inquiry);
  return { inquiry, created: true };
}
