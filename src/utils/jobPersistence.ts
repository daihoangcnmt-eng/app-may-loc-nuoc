import { db } from '../db/database';
import type {
  Apartment,
  Contact,
  ContactRole,
  CustomerSource,
  Job,
  Machine,
  MachineProduct,
} from '../types/models';
import { clearPotentialBuyTagOnCompletedInstall } from './customerTagEngine';
import { makeReminderCycleId } from './dueEngine';
import { todayISO } from './format';
import { applyInquiryConverted } from './inquiryEngine';
import { reconcileJobStockInTx } from './inventoryActions';
import { buildInstalledMachineFromSale } from './machineCatalogEngine';
import { buildQuickJobRecord, type BuildQuickJobRecordParams } from './quickJobFormHelper';
import { normalizeUnitCode } from './unitCode';
import { getLocalDeviceId, newUUID } from './uuid';
import { normalizePhoneVN } from './zalo';

export interface NewApartmentPayload {
  project: string;
  unitCode: string;
  detailAddress: string;
  customerName: string;
  zaloName: string;
  phone: string;
  role: ContactRole;
  source: CustomerSource;
  sourceGroupId?: string;
  sourceGroupName?: string;
  referrerId?: string;
  brand: string;
  model: string;
}

export interface AttachNewContactToExistingAptPayload {
  name: string;
  phone?: string;
  zaloName?: string;
  role: ContactRole;
  source: CustomerSource;
  sourceGroupId?: string;
  sourceGroupName?: string;
  referrerId?: string;
}

export interface SaveQuickJobAtomicallyParams {
  aptMode: 'existing' | 'new';
  /** Thông tin tạo căn mới (chỉ dùng khi aptMode === 'new') */
  newApartment?: NewApartmentPayload;
  /**
   * Khi chốt khách hỏi giá vào 1 căn có sẵn nhưng người hỏi giá khác chủ/khách hiện tại (Chặng 7B.3 – B2):
   * tạo Contact mới đúng vai (Chủ nhà / Khách thuê) và cập nhật ownerContactId/currentTenantContactId + occupancyHistory của căn.
   */
  attachNewContactToExistingApt?: AttachNewContactToExistingAptPayload;
  /** Thông tin đầu vào chuẩn cho buildQuickJobRecord */
  recordParams: Omit<BuildQuickJobRecordParams, 'existingJob' | 'soldMachineCreatedId'> & {
    existingJob?: Job;
  };
  /** Sản phẩm máy bán (nếu có) để tự thêm/cập nhật máy trong căn khi Đã xong */
  soldProduct?: MachineProduct;
  /** ID khách hỏi giá cần chuyển sang Đã chốt (nếu việc được tạo từ nút [Chốt]) */
  convertInquiryId?: string;
  /** Nhãn căn dùng ghi log biến động kho */
  jobLabelForStock?: string;
  /** Chỉ dùng cho kiểm thử tự động xác nhận rollback transaction */
  _injectFaultAtStepForTest?: 'before_stock_write';
}

export interface SaveQuickJobAtomicallyResult {
  jobRecord: Job;
  apartmentId: string;
  machineId: string;
  contactId: string;
  finalContactName: string;
  finalContactPhone?: string;
  finalRole: ContactRole;
}

/**
 * Lưu toàn bộ 1 lần bấm "Lưu việc" trong DUY NHẤT 1 `db.transaction('rw', ...)`:
 * - Tạo/cập nhật căn hộ, khách hàng, máy mặc định, người giới thiệu mặc định, máy mới lắp bán ra
 * - Ghi bản ghi Job
 * - Chuyển khách hỏi giá (Inquiry) sang Đã chốt (nếu có)
 * - Tự gỡ nhãn "Tiềm năng mua máy" khi hoàn thành lắp máy
 * - Ghi Sổ tay sự cố (troubleshootingLogs) nếu có Nguyên nhân thực tế
 * - Trừ/hoàn kho (stockMovements + inventoryTracked)
 * - Kết thúc đợt nhắc thay lõi (reminderCycles)
 *
 * MỌI thứ hoặc cùng thành công, hoặc cùng ROLLBACK 100% — KHÔNG có trạng thái dở dang.
 * KHÔNG await bất kỳ thao tác ngoài Dexie nào (fetch, AI, chia sẻ, tải file, setTimeout) bên trong transaction.
 */
export async function saveQuickJobAtomically(
  params: SaveQuickJobAtomicallyParams
): Promise<SaveQuickJobAtomicallyResult> {
  const {
    aptMode,
    newApartment,
    attachNewContactToExistingApt,
    recordParams,
    soldProduct,
    convertInquiryId,
    jobLabelForStock,
    _injectFaultAtStepForTest,
  } = params;

  const nowISO = recordParams.nowISO || new Date().toISOString();
  const today = todayISO();
  const deviceId = getLocalDeviceId();

  return db.transaction(
    'rw',
    [
      db.apartments,
      db.machines,
      db.contacts,
      db.jobs,
      db.inquiries,
      db.troubleshootingLogs,
      db.stockMovements,
      db.reminderCycles,
      db.packages,
      db.materials,
      db.stockAudits,
      db.settings,
    ],
    async () => {
      let aptId = recordParams.apartmentId;
      let machineId = recordParams.machineId;
      let contactId = recordParams.contactId;
      let finalContactName = '';
      let finalContactPhone: string | undefined;
      let finalRole: ContactRole = 'chu_nha';

      if (aptMode === 'new' && newApartment) {
        // Chặng 7B.3 (B2): Khi aptMode === 'new' (khác dự án hoặc người dùng chọn [Tạo căn mới]),
        // LUÔN tạo căn mới + giữ nguyên tên/SĐT người hỏi giá, KHÔNG âm thầm nuốt vào căn cũ!
        const cleanPhone = normalizePhoneVN(newApartment.phone) || undefined;
        const cleanUnit = newApartment.unitCode.trim();
        const normUnit = normalizeUnitCode(cleanUnit);

        contactId = newUUID();
        finalContactName =
          newApartment.customerName.trim() || newApartment.zaloName.trim() || 'Khách mới';
        finalContactPhone = cleanPhone;
        finalRole = newApartment.role;

        const newCt: Contact = {
          id: contactId,
          name: finalContactName,
          phone: cleanPhone,
          zaloName:
            newApartment.zaloName.trim() ||
            (newApartment.source.includes('zalo') ? finalContactName : undefined),
          source: newApartment.source,
          sourceGroupId: newApartment.sourceGroupId || undefined,
          sourceGroupName: newApartment.sourceGroupName || undefined,
          role: newApartment.role,
          referrerId: newApartment.referrerId || undefined,
          createdAt: nowISO,
          updatedAt: nowISO,
        };

        aptId = newUUID();
        const newApt: Apartment = {
          id: aptId,
          project: newApartment.project.trim() || 'Nhà riêng',
          unitCode: cleanUnit,
          normalizedUnitCode: normUnit,
          detailAddress: newApartment.detailAddress.trim() || cleanUnit,
          ownerContactId: newApartment.role === 'chu_nha' ? contactId : undefined,
          currentTenantContactId: newApartment.role === 'khach_thue' ? contactId : undefined,
          occupancyHistory: [
            {
              contactId,
              role: newApartment.role,
              fromDate: recordParams.contactDate,
              isCurrent: true,
            },
          ],
          defaultReferrerId: newApartment.referrerId || undefined,
          createdAt: nowISO,
          updatedAt: nowISO,
        };

        machineId = newUUID();
        const newMac: Machine = {
          id: machineId,
          apartmentId: aptId,
          brand: newApartment.brand.trim() || 'Chưa rõ hãng',
          model: newApartment.model.trim(),
          purchaseDate: recordParams.serviceTypes.includes('lap_dat')
            ? {
                isoDate:
                  recordParams.status === 'da_xong'
                    ? recordParams.executionDate
                    : recordParams.contactDate,
                precision: 'exact',
              }
            : undefined,
          createdAt: nowISO,
          updatedAt: nowISO,
        };

        await db.contacts.put(newCt);
        await db.apartments.put(newApt);
        await db.machines.put(newMac);
      } else {
        // Căn có sẵn: đảm bảo có máy mặc định, gắn người hỏi giá mới nếu chọn [Dùng căn này] với khách khác, & lưu NGT mặc định
        const [selectedApt, activeContact] = await Promise.all([
          aptId ? db.apartments.get(aptId) : Promise.resolve(undefined),
          contactId ? db.contacts.get(contactId) : Promise.resolve(undefined),
        ]);
        finalContactName = activeContact?.name || '';
        finalContactPhone = activeContact?.phone;
        finalRole = activeContact?.role || 'chu_nha';

        if (attachNewContactToExistingApt && aptId && selectedApt) {
          const cleanPhone = normalizePhoneVN(attachNewContactToExistingApt.phone) || undefined;
          const newCtId = newUUID();
          const newCtName =
            attachNewContactToExistingApt.name.trim() ||
            attachNewContactToExistingApt.zaloName?.trim() ||
            'Khách mới';
          const chosenRole: ContactRole = attachNewContactToExistingApt.role;
          const newCt: Contact = {
            id: newCtId,
            name: newCtName,
            phone: cleanPhone,
            zaloName:
              attachNewContactToExistingApt.zaloName?.trim() ||
              (attachNewContactToExistingApt.source.includes('zalo') ? newCtName : undefined),
            source: attachNewContactToExistingApt.source,
            sourceGroupId: attachNewContactToExistingApt.sourceGroupId || undefined,
            sourceGroupName: attachNewContactToExistingApt.sourceGroupName || undefined,
            role: chosenRole,
            referrerId: attachNewContactToExistingApt.referrerId || recordParams.referrerId || undefined,
            createdAt: nowISO,
            updatedAt: nowISO,
          };
          await db.contacts.put(newCt);

          const history = (selectedApt.occupancyHistory ?? []).map((h) =>
            h.isCurrent && h.role === chosenRole
              ? { ...h, isCurrent: false, toDate: recordParams.contactDate || today }
              : { ...h }
          );
          history.push({
            contactId: newCtId,
            role: chosenRole,
            fromDate: recordParams.contactDate || today,
            isCurrent: true,
          });

          const aptPatch: Partial<Apartment> = {
            occupancyHistory: history,
            updatedAt: nowISO,
          };
          if (chosenRole === 'chu_nha') {
            aptPatch.ownerContactId = newCtId;
          } else if (chosenRole === 'khach_thue') {
            aptPatch.currentTenantContactId = newCtId;
          }
          await db.apartments.update(aptId, aptPatch);

          contactId = newCtId;
          finalContactName = newCtName;
          finalContactPhone = cleanPhone;
          finalRole = chosenRole;
        }

        if (!machineId && aptId) {
          machineId = newUUID();
          await db.machines.put({
            id: machineId,
            apartmentId: aptId,
            brand: 'Chưa rõ hãng',
            model: '',
            createdAt: nowISO,
            updatedAt: nowISO,
          });
        }
        if (recordParams.referrerId) {
          if (contactId && (!activeContact || !activeContact.referrerId)) {
            await db.contacts.update(contactId, {
              referrerId: recordParams.referrerId,
              updatedAt: nowISO,
            });
          }
          if (aptId && selectedApt && !selectedApt.defaultReferrerId) {
            await db.apartments.update(aptId, {
              defaultReferrerId: recordParams.referrerId,
              updatedAt: nowISO,
            });
          }
        }
      }

      const existingJob =
        recordParams.existingJob ??
        (recordParams.jobId ? await db.jobs.get(recordParams.jobId) : undefined);

      // Chặng 5b: Khi hoàn thành việc Bán / Lắp máy mới -> tự thêm/cập nhật máy vào căn hộ
      let soldMachineCreatedId = existingJob?.soldMachineCreatedId;
      if (soldProduct && recordParams.status === 'da_xong') {
        const installDate = recordParams.executionDate || today;
        if (!soldMachineCreatedId) {
          const reuseNewAptMachine = aptMode === 'new' && Boolean(machineId);
          const installedMachine = buildInstalledMachineFromSale({
            product: soldProduct,
            apartmentId: aptId,
            installDate,
            deviceId,
            nowISO,
            existingMachineId: reuseNewAptMachine ? machineId : undefined,
          });
          await db.machines.put(installedMachine);
          machineId = installedMachine.id;
          soldMachineCreatedId = installedMachine.id;
        } else {
          const prevMac = await db.machines.get(soldMachineCreatedId);
          if (prevMac && !prevMac.deleted) {
            await db.machines.update(soldMachineCreatedId, {
              purchaseDate: {
                isoDate: installDate,
                precision: 'exact',
                label: `Lắp máy mới (${installDate})`,
              },
              updatedAt: nowISO,
            });
            machineId = soldMachineCreatedId;
          }
        }
      }

      const jobRecord = buildQuickJobRecord({
        ...recordParams,
        existingJob,
        apartmentId: aptId,
        machineId,
        contactId,
        soldMachineCreatedId,
        nowISO,
      });

      await db.jobs.put(jobRecord);

      // Chặng 6E-1: Chuyển khách hỏi giá sang Đã chốt trong cùng transaction
      if (convertInquiryId) {
        const existingInq = await db.inquiries.get(convertInquiryId);
        if (existingInq && !existingInq.deleted) {
          const converted = applyInquiryConverted(
            existingInq,
            { apartmentId: aptId, contactId, jobId: jobRecord.id },
            today,
            nowISO
          );
          await db.inquiries.put(converted);
        }
      }

      // Chặng 7A.2: Tự gỡ nhãn thủ công "Tiềm năng mua máy" khi hoàn thành lắp đặt máy mới
      if (
        recordParams.status === 'da_xong' &&
        (recordParams.serviceTypes.includes('lap_dat') || Boolean(soldProduct))
      ) {
        const currentApt = await db.apartments.get(aptId);
        if (currentApt?.manualTags?.includes('tiem_nang_mua_may')) {
          await db.apartments.update(aptId, {
            manualTags: clearPotentialBuyTagOnCompletedInstall(currentApt.manualTags),
            updatedAt: nowISO,
          });
        }
      }

      // Chặng 6B: Lưu vào Sổ tay sự cố (troubleshootingLogs) nếu có Nguyên nhân thực tế
      if (
        recordParams.actualCause.trim() &&
        (recordParams.status === 'da_xong' || recordParams.serviceTypes.includes('sua_chua'))
      ) {
        const targetMachine = machineId ? await db.machines.get(machineId) : undefined;
        const existingLog = await db.troubleshootingLogs
          .where('jobId')
          .equals(jobRecord.id)
          .first();
        await db.troubleshootingLogs.put({
          id: existingLog?.id ?? newUUID(),
          jobId: jobRecord.id,
          machineId,
          apartmentId: aptId,
          brand: targetMachine?.brand,
          model: targetMachine?.model,
          symptoms:
            recordParams.symptoms.length > 0
              ? recordParams.symptoms
              : ['Sửa chữa máy lọc nước'],
          actualCause: recordParams.actualCause.trim(),
          resolution: recordParams.notes.trim() || undefined,
          materialsUsed: recordParams.items.map((it) => it.name),
          tdsFeed: recordParams.tdsFeed,
          tdsAfterRo: recordParams.tdsAfterRo,
          tdsAfterFunctional: recordParams.tdsAfterFunctional,
          date: recordParams.executionDate || today,
          createdAt: existingLog?.createdAt ?? nowISO,
          deleted: false,
        });
      }

      // Trừ / hoàn kho trong cùng transaction
      await reconcileJobStockInTx({
        job: jobRecord,
        prevJob: existingJob,
        jobLabel: jobLabelForStock,
        nowISO,
        deviceId,
        today,
        _injectFaultAtStepForTest,
      });

      // Kết thúc đợt nhắc lõi trong cùng transaction
      if (
        machineId &&
        recordParams.coreGroups.length > 0 &&
        (recordParams.status === 'da_xong' || recordParams.status === 'hen')
      ) {
        for (const cg of recordParams.coreGroups) {
          const cycleId = makeReminderCycleId(machineId, cg);
          const existingCycle = await db.reminderCycles.get(cycleId);
          if (recordParams.status === 'da_xong') {
            if (existingCycle && !existingCycle.deleted) {
              await db.reminderCycles.update(cycleId, {
                deleted: true,
                stoppedReason: 'da_xong',
                stoppedAt: today,
                updatedAt: nowISO,
                deviceId,
              });
            }
          } else if (existingCycle && !existingCycle.deleted) {
            await db.reminderCycles.put({
              ...existingCycle,
              stoppedReason: 'da_hen',
              stoppedAt: today,
              updatedAt: nowISO,
              deviceId,
            });
          }
        }
      }

      const finalJob = (await db.jobs.get(jobRecord.id)) ?? jobRecord;
      return {
        jobRecord: finalJob,
        apartmentId: aptId,
        machineId,
        contactId,
        finalContactName,
        finalContactPhone,
        finalRole,
      };
    }
  );
}
