import { db, runWithRemoteSyncContext } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Inquiry, InquiryRejectReason } from '../types/models';
import { recordBatchMessageSentInDb } from './batchLimitDb';
import { todayISO } from './format';
import {
  applyInquiryAutoClose,
  applyInquiryConverted,
  applyInquiryCustomerReplied,
  applyInquiryRejected,
  applyInquiryReminded,
  applyInquiryReopen,
  buildLegacyJobInquiryMigration,
  computeInquirySummary,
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
}> {
  const [existing, settings] = await Promise.all([
    db.inquiries.get(inquiryId),
    db.settings.get('main'),
  ]);
  const effSettings = settings ?? DEFAULT_SETTINGS;
  const today = todayISO();
  let updated: Inquiry | undefined;
  if (existing && !existing.deleted) {
    updated = applyInquiryReminded(existing, today, effSettings);
    await db.inquiries.put(updated);
  }
  if (options?.recordBatch === false) {
    return {
      updated,
      batchSentToday: 0,
      batchLimit: effSettings.dailyBatchMessageLimit ?? 20,
    };
  }
  const batchStatus = await recordBatchMessageSentInDb(effSettings.dailyBatchMessageLimit);
  return {
    updated,
    batchSentToday: batchStatus.usedToday,
    batchLimit: batchStatus.limit,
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
 * Chuyển đổi 1 lần (an toàn & idempotent) các việc hỏi giá cũ (moi_lien_he / da_bao_gia / doi_phan_hoi / khong_phan_hoi)
 * sang bảng `inquiries`. KHÔNG xóa hay sửa bất kỳ bản ghi nào trong bảng `jobs`!
 */
export async function migrateLegacyInquiryJobsInDb(): Promise<LegacyInquiryMigrationResult> {
  const [jobs, apartments, contacts, referrers, existingInquiries, settings] = await Promise.all([
    db.jobs.toArray(),
    db.apartments.toArray(),
    db.contacts.toArray(),
    db.referrers.toArray(),
    db.inquiries.toArray(),
    db.settings.get('main'),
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

  if (settings && !settings.stage6e1InquiriesMigratedAt) {
    await db.settings.update('main', { stage6e1InquiriesMigratedAt: nowISO });
  }

  return result;
}
