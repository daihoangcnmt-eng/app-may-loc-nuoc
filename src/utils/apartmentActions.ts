import { db } from '../db/database';
import type {
  ApproxDate,
  Contact,
  CoreGroup,
  CustomerSource,
  MergeCandidate,
  OccupancyRecord,
  ReviewFlag,
} from '../types/models';
import { buildMergedApartmentPlan } from './apartmentLogic';
import { downloadFullBackup } from './backup';
import { todayISO } from './format';
import { reconcileJobStock } from './inventoryActions';
import { getLocalDeviceId, newUUID } from './uuid';
import { normalizePhoneVN } from './zalo';

export {
  apartmentHasReferrer,
  buildApproxDate,
  buildMergedApartmentPlan,
  evaluateApartmentCores,
  formatApproxDateVN,
  getApartmentLastDoneSortKey,
  getRecentlyCompletedJobs,
  matchesApartmentSearch,
  resolveApartmentContactBundle,
  type ApartmentContactBundle,
  type ApartmentCoreSummary,
  type RecentlyCompletedJobItem,
} from './apartmentLogic';

/**
 * Chuyển đổi khách thuê: lưu người thuê cũ vào lịch sử thuê, tạo người thuê mới (nếu có).
 */
export async function transitionApartmentTenant(params: {
  apartmentId: string;
  mode: 'new_tenant' | 'moved_out_only';
  newTenantName?: string;
  newTenantPhone?: string;
  newTenantZaloName?: string;
  newTenantSource?: CustomerSource;
  newTenantNote?: string;
  moveDate?: string;
}): Promise<{ newTenant?: Contact; ownerContact?: Contact }> {
  const nowISO = new Date().toISOString();
  const moveDate = params.moveDate || todayISO();

  const apt = await db.apartments.get(params.apartmentId);
  if (!apt) throw new Error('Không tìm thấy căn hộ.');

  const history: OccupancyRecord[] = (apt.occupancyHistory ?? []).map((h) => ({ ...h }));

  if (apt.currentTenantContactId) {
    let foundOld = false;
    for (const h of history) {
      if (h.contactId === apt.currentTenantContactId && h.isCurrent) {
        h.isCurrent = false;
        h.toDate = moveDate;
        foundOld = true;
      }
    }
    if (!foundOld) {
      history.push({
        contactId: apt.currentTenantContactId,
        role: 'khach_thue',
        toDate: moveDate,
        isCurrent: false,
        note: 'Đã chuyển đi',
      });
    }
  }

  let newTenant: Contact | undefined;
  let nextTenantId: string | undefined = undefined;

  if (params.mode === 'new_tenant') {
    const cleanPhone = normalizePhoneVN(params.newTenantPhone) || undefined;
    const name = (params.newTenantName || '').trim() || 'Người thuê mới';
    newTenant = {
      id: newUUID(),
      name,
      phone: cleanPhone,
      zaloName: params.newTenantZaloName?.trim() || undefined,
      source: params.newTenantSource ?? 'khac',
      role: 'khach_thue',
      notes: params.newTenantNote?.trim() || undefined,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
    nextTenantId = newTenant.id;
    history.push({
      contactId: newTenant.id,
      role: 'khach_thue',
      fromDate: moveDate,
      isCurrent: true,
      note: params.newTenantNote?.trim() || undefined,
    });
  }

  await db.transaction('rw', [db.apartments, db.contacts], async () => {
    if (newTenant) {
      await db.contacts.put(newTenant);
    }
    await db.apartments.update(apt.id, {
      currentTenantContactId: nextTenantId,
      occupancyHistory: history,
      updatedAt: nowISO,
    });
  });

  const ownerContact = apt.ownerContactId
    ? await db.contacts.get(apt.ownerContactId)
    : undefined;

  return { newTenant, ownerContact };
}

/**
 * Xóa căn hộ kèm toàn bộ máy, việc, chu kỳ nhắc thuộc căn đó và cập nhật mergeCandidates.
 */
export async function deleteApartmentCascade(apartmentId: string): Promise<void> {
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const tombstone = { deleted: true as const, updatedAt: nowISO, deviceId };
  let deletedJobs: Array<{ prev: import('../types/models').Job; next: import('../types/models').Job }> = [];

  await db.transaction(
    'rw',
    [db.apartments, db.machines, db.jobs, db.jobPhotos, db.reminderCycles, db.mergeCandidates],
    async () => {
      const aptMachines = await db.machines.where('apartmentId').equals(apartmentId).toArray();
      const aptJobs = await db.jobs.where('apartmentId').equals(apartmentId).toArray();
      const aptPhotos = await db.jobPhotos.where('apartmentId').equals(apartmentId).toArray();
      const aptCycles = await db.reminderCycles.where('apartmentId').equals(apartmentId).toArray();

      deletedJobs = aptJobs
        .filter((j) => !j.deleted)
        .map((j) => ({ prev: j, next: { ...j, ...tombstone } }));

      await db.apartments.update(apartmentId, tombstone);
      for (const m of aptMachines) await db.machines.update(m.id, tombstone);
      for (const j of aptJobs) await db.jobs.update(j.id, tombstone);
      for (const p of aptPhotos) await db.jobPhotos.update(p.id, { ...tombstone, blob: undefined });
      for (const c of aptCycles) await db.reminderCycles.update(c.id, tombstone);

      const candidates = await db.mergeCandidates.toArray();
      for (const mc of candidates) {
        if (mc.deleted || !mc.apartmentIds.includes(apartmentId)) continue;
        const nextIds = mc.apartmentIds.filter((id) => id !== apartmentId);
        if (nextIds.length < 2) {
          await db.mergeCandidates.update(mc.id, { ...tombstone, apartmentIds: nextIds });
        } else {
          await db.mergeCandidates.update(mc.id, { apartmentIds: nextIds, updatedAt: nowISO, deviceId });
        }
      }
    }
  );

  // Tự hoàn kho cho các việc đã trừ kho thuộc căn vừa xóa
  for (const pair of deletedJobs) {
    await reconcileJobStock({ job: pair.next, prevJob: pair.prev });
  }
}

/**
 * Gộp căn trùng vào căn giữ lại.
 * TỰ ĐỘNG tải file sao lưu JSON trước khi gộp!
 */
export async function mergeApartmentsWithBackup(params: {
  keepApartmentId: string;
  removeApartmentIds: string[];
  preferredUnitCode?: string;
  candidateId?: string;
  skipBackup?: boolean;
}): Promise<{ backupExported: boolean; movedJobs: number }> {
  let backupExported = false;
  if (!params.skipBackup) {
    await downloadFullBackup();
    backupExported = true;
  }

  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();
  const tombstone = { deleted: true as const, updatedAt: nowISO, deviceId };
  const [allApts, allMachines, allJobs, allCycles, allCandidates] = await Promise.all([
    db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)),
    db.machines.toArray().then((l) => l.filter((x) => !x.deleted)),
    db.jobs.toArray().then((l) => l.filter((x) => !x.deleted)),
    db.reminderCycles.toArray().then((l) => l.filter((x) => !x.deleted)),
    db.mergeCandidates.toArray().then((l) => l.filter((x) => !x.deleted)),
  ]);

  const keepApt = allApts.find((a) => a.id === params.keepApartmentId);
  if (!keepApt) throw new Error('Không tìm thấy căn giữ lại.');

  const removeSet = new Set(params.removeApartmentIds.filter((id) => id !== keepApt.id));
  const removeApts = allApts.filter((a) => removeSet.has(a.id));
  if (removeApts.length === 0) {
    return { backupExported, movedJobs: 0 };
  }

  const plan = buildMergedApartmentPlan({
    keepApt,
    removeApts,
    allMachines,
    allJobs,
    allReminderCycles: allCycles,
    preferredUnitCode: params.preferredUnitCode,
    nowISO,
  });

  await db.transaction(
    'rw',
    [db.apartments, db.machines, db.jobs, db.jobPhotos, db.reminderCycles, db.mergeCandidates],
    async () => {
      await db.apartments.put({ ...plan.updatedKeepApt, deviceId });
      if (plan.machinesToPut.length) {
        await db.machines.bulkPut(plan.machinesToPut.map((m) => ({ ...m, deviceId })));
      }
      for (const mid of plan.machineIdsToDelete) {
        await db.machines.update(mid, tombstone);
      }
      if (plan.jobsToPut.length) {
        await db.jobs.bulkPut(plan.jobsToPut.map((j) => ({ ...j, deviceId })));
      }
      // Chuyển ảnh hiện trạng thuộc căn bị gộp sang căn giữ lại
      const allPhotos = await db.jobPhotos.toArray();
      const photosToMove = allPhotos
        .filter((p) => !p.deleted && removeSet.has(p.apartmentId))
        .map((p) => ({ ...p, apartmentId: keepApt.id, updatedAt: nowISO, deviceId }));
      if (photosToMove.length) await db.jobPhotos.bulkPut(photosToMove);
      if (plan.cyclesToPut.length) {
        await db.reminderCycles.bulkPut(plan.cyclesToPut.map((c) => ({ ...c, deviceId, deleted: false })));
      }
      for (const cid of plan.cycleIdsToDelete) {
        await db.reminderCycles.update(cid, tombstone);
      }
      for (const aid of plan.apartmentIdsToDelete) {
        await db.apartments.update(aid, tombstone);
      }

      for (const mc of allCandidates) {
        const remainingIds = mc.apartmentIds.filter((id) => !removeSet.has(id));
        if (mc.id === params.candidateId) {
          if (remainingIds.length >= 2) {
            await db.mergeCandidates.update(mc.id, { apartmentIds: remainingIds });
          } else {
            await db.mergeCandidates.update(mc.id, {
              apartmentIds: remainingIds,
              resolved: true,
              resolution: 'merged',
              resolvedAt: nowISO,
            });
          }
        } else if (remainingIds.length !== mc.apartmentIds.length) {
          if (remainingIds.length < 2) {
            await db.mergeCandidates.update(mc.id, {
              apartmentIds: remainingIds,
              resolved: true,
              resolution: 'merged',
              resolvedAt: nowISO,
            });
          } else {
            await db.mergeCandidates.update(mc.id, { apartmentIds: remainingIds });
          }
        }
      }
    }
  );

  return { backupExported, movedJobs: plan.jobsToPut.length };
}

/** Đánh dấu 1 nhóm nghi trùng là "Không phải trùng" để không hỏi lại */
export async function markGroupNotDuplicate(params: {
  candidateId?: string;
  project: string;
  normalizedKey: string;
  apartmentIds: string[];
}): Promise<void> {
  const nowISO = new Date().toISOString();
  const existing = params.candidateId ? await db.mergeCandidates.get(params.candidateId) : undefined;
  if (existing) {
    await db.mergeCandidates.update(existing.id, {
      resolved: true,
      resolution: 'not_duplicate',
      resolvedAt: nowISO,
    });
  } else {
    const rec: MergeCandidate = {
      id: params.candidateId || newUUID(),
      normalizedKey: params.normalizedKey,
      project: params.project,
      apartmentIds: params.apartmentIds,
      resolved: true,
      resolution: 'not_duplicate',
      resolvedAt: nowISO,
      updatedAt: nowISO,
      deviceId: getLocalDeviceId(),
    };
    await db.mergeCandidates.put(rec);
  }
}

/** Bỏ qua ("Đã kiểm tra – bỏ qua") 1 cờ lỗi trên công việc */
export async function dismissJobReviewFlag(jobId: string, flag: ReviewFlag): Promise<void> {
  const job = await db.jobs.get(jobId);
  if (!job) return;
  const nextFlags = (job.reviewFlags ?? []).filter((f) => f !== flag);
  const dismissed = new Set(job.dismissedReviewFlags ?? []);
  dismissed.add(flag);

  await db.jobs.update(jobId, {
    reviewFlags: nextFlags.length > 0 ? nextFlags : undefined,
    dismissedReviewFlags: Array.from(dismissed),
    updatedAt: new Date().toISOString(),
  });
}

/** Lưu mốc thay lõi ước tính cho máy (từ người khác hoặc ngày mua máy) */
export async function updateMachineMilestone(params: {
  machineId: string;
  target: CoreGroup | 'purchase';
  approxDate?: ApproxDate;
}): Promise<void> {
  const machine = await db.machines.get(params.machineId);
  if (!machine) return;
  const nowISO = new Date().toISOString();

  if (params.target === 'purchase') {
    await db.machines.update(params.machineId, {
      purchaseDate: params.approxDate,
      updatedAt: nowISO,
    });
  } else {
    const nextExt = { ...(machine.externalLastReplaced ?? {}) };
    if (params.approxDate) {
      nextExt[params.target] = params.approxDate;
    } else {
      delete nextExt[params.target];
    }
    await db.machines.update(params.machineId, {
      externalLastReplaced: Object.keys(nextExt).length > 0 ? nextExt : undefined,
      updatedAt: nowISO,
    });
  }
}
