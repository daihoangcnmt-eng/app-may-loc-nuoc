import type {
  Apartment,
  AppSettings,
  Contact,
  ContactRole,
  Inquiry,
  Job,
  Machine,
  MachineProduct,
  Material,
  MessageTemplate,
  ReminderCycle,
  ServicePackage,
} from '../types/models.ts';
import {
  computeTodayDashboard,
  diffDaysISO,
  type EnrichedDueItem,
} from './dueEngine.ts';
import { CORE_GROUP_LABELS, formatDateVN, formatMoney } from './format.ts';
import {
  cleanMessageText,
  composeAppointmentConfirmMessage,
  composeMessageForDueItem,
  formatPlaceName,
} from './messaging.ts';
import {
  composeInquiryReminderMessage,
  computeInquirySummary,
  INQUIRY_INTEREST_LABELS,
  INQUIRY_STATUS_LABELS,
  type EvaluatedInquiry,
} from './inquiryEngine.ts';
import {
  composePaymentReminderMessage,
  computeReceivablesSummary,
} from './paymentEngine.ts';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from './tdsEngine.ts';

export type CareItemCategory =
  | 'cam_on_sau_lam'
  | 'hoi_gia_chua_mua'
  | 'qua_han_lau'
  | 'sap_den_han_hen'
  | 'kiem_tra_mang_ro'
  | 'kiem_tra_loi_khoang'
  | 'chua_thanh_toan';

export const CARE_CATEGORY_LABELS: Record<CareItemCategory, string> = {
  cam_on_sau_lam: 'Cảm ơn sau làm (1–2 ngày)',
  hoi_gia_chua_mua: 'Hỏi giá / Hỏi máy chưa chốt',
  qua_han_lau: 'Quá hạn thay lõi',
  sap_den_han_hen: 'Sắp đến hạn / Sắp đến hẹn',
  kiem_tra_mang_ro: 'Cần kiểm tra màng RO (TDS)',
  kiem_tra_loi_khoang: 'Lõi chức năng hết khoáng (TDS)',
  chua_thanh_toan: 'Chưa thanh toán',
};

export interface CareQueueItem {
  id: string;
  category: CareItemCategory;
  priority: number; // Nhỏ lên trước
  title: string;
  subtitle: string;
  apartment?: Apartment;
  contact?: Contact;
  machine?: Machine;
  job?: Job;
  dueItem?: EnrichedDueItem;
  inquiry?: Inquiry;
  evaluatedInquiry?: EvaluatedInquiry;
  effectiveRole: ContactRole;
  /** Tin nhắn mặc định (offline, sẵn sàng gửi ngay hoặc nhờ AI viết riêng) */
  defaultMessage: string;
  /** Ngữ cảnh gọn để AI soạn tin cá nhân hóa */
  aiContextSummary: string;
}

/**
 * Tự lập danh sách "Nhắc chăm sóc lại" 100% OFFLINE tuân thủ đúng mọi quy tắc nghiệp vụ:
 * 1. Tin cảm ơn sau làm 1–2 ngày (chỉ bật khi `settings.thankYouFollowUpEnabled !== false`, chưa gửi `thankYouSentAt`).
 * 2. Khách hỏi giá / hỏi máy chưa mua (đã báo giá / mới liên hệ / đợi phản hồi cách 2–30 ngày).
 * 3. Khách quá hạn lâu chưa quay lại — TÔN TRỌNG quy tắc nhắc tối đa 2 lần/đợt (lấy trực tiếp từ `dueEngine`).
 * 4. Khách sắp đến hạn 7 ngày (từ `dueEngine`) + sắp đến hẹn ngày mai.
 * 5. Máy cần kiểm tra màng RO (TDS vượt ngưỡng / tăng nhanh).
 * 6. Khách chưa thanh toán.
 */
export function buildCareList(params: {
  todayISO: string;
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  inquiries?: Inquiry[];
  machineProducts?: MachineProduct[];
  reminderCycles: ReminderCycle[];
  templates: MessageTemplate[];
  packages: ServicePackage[];
  materials: Material[];
  settings: AppSettings;
}): CareQueueItem[] {
  const { todayISO, settings } = params;
  const activeApts = params.apartments.filter((a) => !a.deleted);
  const activeMachines = params.machines.filter((m) => !m.deleted);
  const activeContacts = params.contacts.filter((c) => !c.deleted);
  const activeJobs = params.jobs.filter((j) => !j.deleted);

  const aptById = new Map(activeApts.map((a) => [a.id, a]));
  const machineById = new Map(activeMachines.map((m) => [m.id, m]));
  const contactById = new Map(activeContacts.map((c) => [c.id, c]));

  const items: CareQueueItem[] = [];

  const resolveRole = (apt?: Apartment, ct?: Contact): ContactRole => {
    if (apt?.ownerContactId && ct?.id === apt.ownerContactId) return 'chu_nha';
    if (apt?.currentTenantContactId && ct?.id === apt.currentTenantContactId) return 'khach_thue';
    return ct?.role ?? 'chua_ro';
  };

  // 1. Tin cảm ơn sau khi làm xong 1–2 ngày (bật/tắt được)
  if (settings.thankYouFollowUpEnabled !== false) {
    const thankYouCandidates = activeJobs.filter((j) => {
      if (j.status !== 'da_xong' || j.thankYouSentAt || j.isBackfill) return false;
      const doneDate = (j.executionDate || j.contactDate || '').slice(0, 10);
      if (!doneDate) return false;
      const diff = diffDaysISO(doneDate, todayISO);
      return diff >= 1 && diff <= 2;
    });

    for (const job of thankYouCandidates) {
      const apt = aptById.get(job.apartmentId);
      const ct = contactById.get(job.contactId);
      const mac = job.machineId ? machineById.get(job.machineId) : undefined;
      const role = resolveRole(apt, ct);
      const unitLabel = apt?.normalizedUnitCode || apt?.unitCode || apt?.project || 'nhà mình';
      const ten = ct?.name?.trim() || 'anh/chị';
      const refBonus =
        settings.commissionMode === 'percent'
          ? `${settings.commissionPercentDefault}%`
          : formatMoney(settings.commissionFixedDefault);

      const defaultMessage = cleanMessageText(
        `Chào anh/chị ${ten}, hôm ${formatDateVN(job.executionDate || job.contactDate)} em có qua làm máy lọc nước căn ${unitLabel}${apt?.project ? ` (${formatPlaceName(apt.project)})` : ''}. Không biết mấy hôm nay máy chạy êm và nước uống ngon không ạ?\nNếu cần hỗ trợ gì anh/chị cứ nhắn em nhé. Ngoài ra bên em đang có ưu đãi tri ân ${refBonus} khi anh/chị giới thiệu hàng xóm hoặc bạn bè cần thay lõi/sửa máy ạ!`
      );

      items.push({
        id: `thankyou__${job.id}`,
        category: 'cam_on_sau_lam',
        priority: 1,
        title: `${unitLabel} — ${ten}`,
        subtitle: `Vừa làm xong ngày ${formatDateVN(job.executionDate || job.contactDate)} • Hỏi thăm & nhờ giới thiệu`,
        apartment: apt,
        contact: ct,
        machine: mac,
        job,
        effectiveRole: role,
        defaultMessage,
        aiContextSummary: `Khách ${ten} (${role === 'chu_nha' ? 'Chủ nhà' : role === 'khach_thue' ? 'Khách thuê' : 'Khách'}), căn ${unitLabel}, máy ${mac?.brand || ''} ${mac?.model || ''}, vừa làm xong ngày ${formatDateVN(job.executionDate || job.contactDate)} (hạng mục: ${(job.items ?? []).map((i) => i.name).join(', ') || 'bảo trì'}). Hãy viết tin cảm ơn hỏi máy chạy ổn chưa và khéo léo nhờ giới thiệu hàng xóm (ưu đãi tri ân ${refBonus}).`,
      });
    }
  }

  // 2. Khách hỏi giá / hỏi máy chưa chốt — đọc từ NGUỒN DUY NHẤT `computeInquirySummary` (Chặng 6E-1)
  const inquirySummary = computeInquirySummary({
    inquiries: params.inquiries ?? [],
    todayISO,
    settings,
  });

  for (const evInq of inquirySummary.dueToday) {
    const inq = evInq.inquiry;
    const step = evInq.nextRemindStep ?? 1;
    const defaultMessage = composeInquiryReminderMessage({
      inquiry: inq,
      machineProducts: params.machineProducts,
      packages: params.packages,
      step,
      businessName: settings.businessProfile?.brandName || settings.businessProfile?.ownerName,
    });
    const locLabel = [inq.unitCodeHint, inq.areaOrBuilding].filter(Boolean).join(' • ');
    const interestDesc = inq.interestLabel || INQUIRY_INTEREST_LABELS[inq.interestType];
    const priceDesc = inq.quotedPrice ? ` • Báo giá ${formatMoney(inq.quotedPrice)}` : '';
    const syntheticContact: Contact = {
      id: inq.sourceContactId || '',
      name: inq.customerName,
      phone: inq.phone,
      zaloName: inq.zaloName,
      source: inq.customerSource || 'khac',
      role: 'chua_ro',
      createdAt: inq.createdAt,
      updatedAt: inq.updatedAt,
    };

    items.push({
      id: `inquiry__${inq.id}`,
      category: 'hoi_gia_chua_mua',
      priority: 2,
      title: locLabel ? `${inq.customerName} — ${locLabel}` : inq.customerName,
      subtitle: `${INQUIRY_STATUS_LABELS[inq.status]} • Nhắc lần ${step}/2 • ${interestDesc}${priceDesc}`,
      contact: syntheticContact,
      inquiry: inq,
      evaluatedInquiry: evInq,
      effectiveRole: 'chua_ro',
      defaultMessage,
      aiContextSummary: `Khách hỏi giá ${inq.customerName}${locLabel ? ` (${locLabel})` : ''}, quan tâm ${interestDesc}${priceDesc}, lần liên hệ cuối ${formatDateVN(inq.lastContactDate)}, chuẩn bị nhắc lần ${step}/2.`,
    });
  }

  // 3 & 4. Quá hạn lâu & Sắp đến hạn / Sắp đến hẹn (dùng trực tiếp dueEngine -> đảm bảo tối đa 2 lần/đợt!)
  const dashboard = computeTodayDashboard({
    apartments: activeApts,
    machines: activeMachines,
    contacts: activeContacts,
    jobs: activeJobs,
    reminderCycles: params.reminderCycles,
    settings,
    today: todayISO,
  });

  for (const due of dashboard.overdueItems) {
    // dueEngine đã lọc bỏ da_dung / hoan / da_nhac_1 chưa đủ 3 ngày / remindCount >= 2!
    if (due.remindCount >= 2) continue;
    const composed = composeMessageForDueItem({
      item: due,
      templates: params.templates,
      packages: params.packages,
      materials: params.materials,
    });
    const unitLabel =
      due.apartment.normalizedUnitCode || due.apartment.unitCode || due.apartment.project;
    items.push({
      id: `overdue__${due.cycleId}`,
      category: 'qua_han_lau',
      priority: 3,
      title: `${unitLabel} — ${due.contact?.name || 'Khách'}`,
      subtitle: `${CORE_GROUP_LABELS[due.coreGroup]} quá hạn ${due.overdueDays} ngày (đã nhắc ${due.remindCount}/2 lần)`,
      apartment: due.apartment,
      contact: due.contact,
      machine: due.machine,
      dueItem: due,
      effectiveRole: due.effectiveRole,
      defaultMessage: composed.message,
      aiContextSummary: `Khách ${due.contact?.name || 'anh/chị'} (${due.effectiveRole === 'chu_nha' ? 'Chủ nhà' : 'Khách thuê'}), căn ${unitLabel}, máy ${due.machine.brand} ${due.machine.model}, nhóm ${CORE_GROUP_LABELS[due.coreGroup]} quá hạn ${due.overdueDays} ngày (lần nhắc thứ ${due.remindCount + 1}/2).`,
    });
  }

  for (const due of dashboard.due7Items) {
    if (due.remindCount >= 2) continue;
    const composed = composeMessageForDueItem({
      item: due,
      templates: params.templates,
      packages: params.packages,
      materials: params.materials,
    });
    const unitLabel =
      due.apartment.normalizedUnitCode || due.apartment.unitCode || due.apartment.project;
    items.push({
      id: `due7__${due.cycleId}`,
      category: 'sap_den_han_hen',
      priority: 4,
      title: `${unitLabel} — ${due.contact?.name || 'Khách'}`,
      subtitle: `${CORE_GROUP_LABELS[due.coreGroup]} sắp đến hạn (${formatDateVN(due.dueDate)})`,
      apartment: due.apartment,
      contact: due.contact,
      machine: due.machine,
      dueItem: due,
      effectiveRole: due.effectiveRole,
      defaultMessage: composed.message,
      aiContextSummary: `Khách ${due.contact?.name || 'anh/chị'} (${due.effectiveRole === 'chu_nha' ? 'Chủ nhà' : 'Khách thuê'}), căn ${unitLabel}, máy ${due.machine.brand} ${due.machine.model}, sắp đến hạn thay ${CORE_GROUP_LABELS[due.coreGroup]} ngày ${formatDateVN(due.dueDate)}.`,
    });
  }

  for (const schedJob of dashboard.scheduledTomorrow) {
    const apt = aptById.get(schedJob.apartmentId);
    const ct = contactById.get(schedJob.contactId);
    const unitLabel = apt?.normalizedUnitCode || apt?.unitCode || apt?.project || 'nhà mình';
    items.push({
      id: `sched__${schedJob.id}`,
      category: 'sap_den_han_hen',
      priority: 4,
      title: `${unitLabel} — ${ct?.name || 'Khách'}`,
      subtitle: `Lịch hẹn ngày mai ${schedJob.scheduledTime || ''} — Nhắn xác nhận`,
      apartment: apt,
      contact: ct,
      job: schedJob,
      effectiveRole: resolveRole(apt, ct),
      defaultMessage: composeAppointmentConfirmMessage({
        contact: ct,
        apartment: apt,
        scheduledDate: schedJob.scheduledDate,
        scheduledTime: schedJob.scheduledTime,
        templates: params.templates,
      }),
      aiContextSummary: `Nhắc xác nhận lịch hẹn ngày mai ${formatDateVN(schedJob.scheduledDate)} lúc ${schedJob.scheduledTime || 'đã hẹn'} cho căn ${unitLabel}.`,
    });
  }

  // 5. Máy cần kiểm tra màng RO (TDS vượt ngưỡng / tăng đột biến)
  const roAlerts = getMachinesNeedingRoCheck({
    machines: activeMachines,
    apartments: activeApts,
    contacts: activeContacts,
    jobs: activeJobs,
    settings,
  });
  for (const al of roAlerts) {
    const unitLabel =
      al.apartment?.normalizedUnitCode || al.apartment?.unitCode || al.apartment?.project || 'nhà mình';
    const ten = al.contact?.name?.trim() || 'anh/chị';
    items.push({
      id: `ro__${al.machine.id}`,
      category: 'kiem_tra_mang_ro',
      priority: 5,
      title: `${unitLabel} — ${ten}`,
      subtitle: `Nước sau lõi RO ${al.health.latestRo?.tdsAfterRo ?? '?'} ppm • Nên kiểm tra màng RO`,
      apartment: al.apartment,
      contact: al.contact,
      machine: al.machine,
      effectiveRole: resolveRole(al.apartment, al.contact),
      defaultMessage: cleanMessageText(
        `Chào anh/chị ${ten}, đợt kiểm tra gần nhất chỉ số TDS nước sau lõi RO máy căn ${unitLabel} là ${al.health.latestRo?.tdsAfterRo ?? ''} ppm (cao hơn mức chuẩn). Em nhắn để anh/chị lưu ý sắp xếp kiểm tra lại màng lọc RO giúp nước luôn sạch ngọt và đảm bảo sức khỏe nhé!`
      ),
      aiContextSummary: `Máy ${al.machine.brand} ${al.machine.model} căn ${unitLabel} có cảnh báo TDS (${al.health.warningDetail}). Nhắn khách nhẹ nhàng tư vấn kiểm tra màng RO.`,
    });
  }

  // 5b. Máy có Nước sau cụm lõi chức năng quá thấp (< ngưỡng khoáng) -> cảnh báo kiểm tra/thay lõi chức năng
  const funcLowAlerts = getMachinesNeedingFunctionalCheck({
    machines: activeMachines,
    apartments: activeApts,
    contacts: activeContacts,
    jobs: activeJobs,
    settings,
  });
  for (const al of funcLowAlerts) {
    const unitLabel =
      al.apartment?.normalizedUnitCode || al.apartment?.unitCode || al.apartment?.project || 'nhà mình';
    const ten = al.contact?.name?.trim() || 'anh/chị';
    items.push({
      id: `func_low__${al.machine.id}`,
      category: 'kiem_tra_loi_khoang',
      priority: 5,
      title: `${unitLabel} — ${ten}`,
      subtitle: `Nước sau cụm chức năng ${al.health.latestFunctional?.tdsAfterFunctional ?? '?'} ppm • ${al.health.functionalNote}`,
      apartment: al.apartment,
      contact: al.contact,
      machine: al.machine,
      effectiveRole: resolveRole(al.apartment, al.contact),
      defaultMessage: cleanMessageText(
        `Chào anh/chị ${ten}, đợt kiểm tra gần nhất chỉ số TDS nước sau cụm lõi chức năng căn ${unitLabel} chỉ còn ${al.health.latestFunctional?.tdsAfterFunctional ?? ''} ppm. Lõi bổ sung khoáng cần thay để nước uống ngon và đủ khoáng hơn, anh/chị cần em sắp lịch qua kiểm tra/thay lõi nhắn em nhé!`
      ),
      aiContextSummary: `Máy ${al.machine.brand} ${al.machine.model} căn ${unitLabel} có chỉ số sau cụm lõi chức năng rất thấp (${al.health.latestFunctional?.tdsAfterFunctional ?? '?'} ppm). Nhắn khách nhẹ nhàng: lõi bổ sung khoáng cần thay.`,
    });
  }

  // 6. Khách chưa thanh toán
  const receivables = computeReceivablesSummary({
    jobs: activeJobs,
    apartments: activeApts,
    contacts: activeContacts,
  });
  for (const rec of receivables.items) {
    const unitLabel =
      rec.apartment?.normalizedUnitCode || rec.apartment?.unitCode || rec.apartment?.project || 'nhà mình';
    items.push({
      id: `unpaid__${rec.job.id}`,
      category: 'chua_thanh_toan',
      priority: 6,
      title: `${unitLabel} — ${rec.contact?.name || 'Khách'}`,
      subtitle: `Chưa thanh toán ${formatMoney(rec.remainingAmount)} (làm ngày ${formatDateVN(rec.jobDate)})`,
      apartment: rec.apartment,
      contact: rec.contact,
      job: rec.job,
      effectiveRole: resolveRole(rec.apartment, rec.contact),
      defaultMessage: composePaymentReminderMessage({
        item: rec,
        settings,
        templates: params.templates,
      }),
      aiContextSummary: `Nhắc thanh toán lịch sự khoản còn nợ ${formatMoney(rec.remainingAmount)} cho dịch vụ ngày ${formatDateVN(rec.jobDate)} căn ${unitLabel}.`,
    });
  }

  return items.sort((a, b) => a.priority - b.priority);
}
