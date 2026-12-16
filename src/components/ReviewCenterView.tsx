import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  GitMerge,
  Info,
  Pencil,
  Sparkles,
  Store,
  Wrench,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  CoreGroup,
  Job,
  JobStatus,
  Referrer,
  ReviewFlag,
} from '../types/models';
import {
  dismissJobReviewFlag,
  markGroupNotDuplicate,
} from '../utils/apartmentActions';
import {
  CORE_GROUP_LABELS,
  formatDateVN,
  formatMoney,
  STATUS_LABELS,
  todayISO,
} from '../utils/format';
import { computeInventorySnapshot } from '../utils/inventoryEngine';
import {
  findCancelledJobsWithPaidMoney,
  findJobsWithDuplicatePayments,
} from '../utils/paymentEngine';
import { findJobsWithPaidCommissionNotDone } from '../utils/statsEngine';
import {
  cleanResolvedReviewFlags,
  computeReviewSummary,
  URGENT_REVIEW_CATEGORIES,
  type ActiveMergeGroup,
  type UrgentReviewCategory,
} from '../utils/reviewEngine';
import { newUUID } from '../utils/uuid';
import { MergeApartmentsModal } from './MergeApartmentsModal';
import type { QuickJobPrefill } from './TodayView';

interface ReviewCenterViewProps {
  onBack: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenApartment: (apartmentId: string) => void;
  onOpenApartmentsUnknownRole: () => void;
  onOpenInventory: () => void;
  onOpenMachineCatalog: () => void;
  onNotify: (msg: string) => void;
}

interface InlineFixState {
  jobId: string;
  flag: ReviewFlag;
  // Các giá trị sửa nhanh tùy loại cờ
  stt: string;
  contactDate: string;
  executionDate: string;
  status: JobStatus;
  collectedAmount: string;
  totalCost: string;
  commissionAmount: string;
  quotedPrice: string;
  coreGroups: CoreGroup[];
  referrerId: string;
  newReferrerName: string;
}

export function ReviewCenterView({
  onBack,
  onOpenQuickJob,
  onOpenApartment,
  onOpenApartmentsUnknownRole,
  onOpenInventory,
  onOpenMachineCatalog,
  onNotify,
}: ReviewCenterViewProps) {
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const referrers =
    useLiveQuery(() => db.referrers.filter((x) => !x.deleted).toArray(), []) ?? [];
  const mergeCandidates =
    useLiveQuery(() => db.mergeCandidates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockAudits =
    useLiveQuery(() => db.stockAudits.filter((x) => !x.deleted).toArray(), []) ?? [];
  const inventory =
    useLiveQuery(() => db.inventory.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const summary = useMemo(
    () =>
      computeReviewSummary({
        apartments,
        machines,
        contacts,
        jobs,
        mergeCandidates,
      }),
    [apartments, machines, contacts, jobs, mergeCandidates]
  );

  const negativeStockItems = useMemo(
    () =>
      computeInventorySnapshot({
        materials,
        stockMovements,
        stockAudits,
        inventory,
        settings,
        todayISO: todayISO(),
      }).negativeItems,
    [materials, stockMovements, stockAudits, inventory, settings]
  );

  const missingDealerMachineProducts = useMemo(
    () =>
      machineProducts.filter(
        (p) => p.status === 'dang_ban' && (p.dealerPrice <= 0 || p.missingDealerPrice)
      ),
    [machineProducts]
  );

  const duplicatePaymentJobs = useMemo(
    () => findJobsWithDuplicatePayments({ jobs, apartments, contacts }),
    [jobs, apartments, contacts]
  );

  const paidCommissionNotDoneJobs = useMemo(
    () => findJobsWithPaidCommissionNotDone({ jobs, apartments, contacts, referrers }),
    [jobs, apartments, contacts, referrers]
  );

  const cancelledPaidJobs = useMemo(
    () => findCancelledJobsWithPaidMoney({ jobs, apartments, contacts }),
    [jobs, apartments, contacts]
  );

  const totalUrgentWithStock =
    summary.urgentTotalCount +
    negativeStockItems.length +
    missingDealerMachineProducts.length +
    duplicatePaymentJobs.length +
    paidCommissionNotDoneJobs.length +
    cancelledPaidJobs.length;

  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const referrerById = useMemo(() => new Map(referrers.map((r) => [r.id, r])), [referrers]);

  // Mở sẵn nhóm Nghi trùng mã căn nếu có
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>({
    nghi_trung_can: true,
    ton_kho_am: true,
  });
  const [activeMergeGroup, setActiveMergeGroup] = useState<ActiveMergeGroup | null>(null);
  const [inlineFix, setInlineFix] = useState<InlineFixState | null>(null);

  function toggleCategory(key: UrgentReviewCategory) {
    setOpenCategories((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function getCategoryCount(key: UrgentReviewCategory): number {
    if (key === 'nghi_trung_can') return summary.mergeGroups.length;
    return summary.flaggedJobsByCategory[key]?.length ?? 0;
  }

  function startInlineFix(job: Job, flag: ReviewFlag) {
    setInlineFix({
      jobId: job.id,
      flag,
      stt: job.stt ? String(job.stt) : '',
      contactDate: job.contactDate || '',
      executionDate: job.executionDate || '',
      status: job.status,
      collectedAmount: String(job.collectedAmount || 0),
      totalCost: String(job.totalCost || 0),
      commissionAmount: String(
        job.commissionAmount ||
          (settings.commissionMode === 'percent'
            ? Math.round((job.collectedAmount * settings.commissionPercentDefault) / 100)
            : settings.commissionFixedDefault)
      ),
      quotedPrice: job.quotedPrice ? String(job.quotedPrice) : '',
      coreGroups: job.coreGroupsReplaced?.length ? [...job.coreGroupsReplaced] : ['loi_tho'],
      referrerId: job.referrerId || '',
      newReferrerName: job.suggestedReferrerName || '',
    });
  }

  async function saveInlineFix() {
    if (!inlineFix) return;
    const job = await db.jobs.get(inlineFix.jobId);
    if (!job) return;

    const nowISO = new Date().toISOString();
    const updated: Job = { ...job, updatedAt: nowISO };

    switch (inlineFix.flag) {
      case 'thieu_stt': {
        const num = Number(inlineFix.stt);
        if (!num || num <= 0) {
          onNotify('Hãy nhập số STT hợp lệ (> 0).');
          return;
        }
        updated.stt = num;
        break;
      }
      case 'ngay_bat_thuong': {
        updated.contactDate = inlineFix.contactDate || undefined;
        updated.executionDate = inlineFix.executionDate || undefined;
        break;
      }
      case 'chua_xong_co_tien': {
        const col = Number(inlineFix.collectedAmount.replace(/[^\d]/g, '')) || 0;
        const cost = Number(inlineFix.totalCost.replace(/[^\d]/g, '')) || 0;
        updated.status = inlineFix.status;
        updated.collectedAmount = col;
        updated.totalCost = cost;
        updated.profit = col - cost - (updated.commissionAmount || 0);
        break;
      }
      case 'true_thieu_hoa_hong': {
        const comm = Number(inlineFix.commissionAmount.replace(/[^\d]/g, '')) || 0;
        updated.commissionAmount = comm;
        updated.commissionStatus = comm > 0 ? updated.commissionStatus ?? 'chua_tra' : undefined;
        updated.profit = updated.collectedAmount - updated.totalCost - comm;
        break;
      }
      case 'thieu_gia_nhap': {
        const cost = Number(inlineFix.totalCost.replace(/[^\d]/g, '')) || 0;
        updated.totalCost = cost;
        updated.useCostOverride = true;
        updated.items = (updated.items ?? []).map((it) => ({
          ...it,
          missingImportPrice: false,
        }));
        updated.profit = updated.collectedAmount - cost - (updated.commissionAmount || 0);
        break;
      }
      case 'bao_gia_dang_chu': {
        const qp = Number(inlineFix.quotedPrice.replace(/[^\d]/g, '')) || 0;
        if (qp <= 0) {
          onNotify('Hãy nhập số tiền báo giá (> 0) hoặc bấm "Đã kiểm tra – bỏ qua".');
          return;
        }
        updated.quotedPrice = qp;
        updated.quotedNote = undefined;
        break;
      }
      case 'xong_thieu_loi': {
        if (inlineFix.coreGroups.length === 0) {
          onNotify('Hãy chọn ít nhất 1 nhóm lõi đã thay.');
          return;
        }
        updated.coreGroupsReplaced = inlineFix.coreGroups;
        break;
      }
      case 'nghi_nguoi_gioi_thieu': {
        let refId = inlineFix.referrerId;
        if (!refId && inlineFix.newReferrerName.trim()) {
          const newRef: Referrer = {
            id: newUUID(),
            name: inlineFix.newReferrerName.trim(),
            customCommissionType: 'default',
            createdAt: nowISO,
          };
          await db.referrers.put(newRef);
          refId = newRef.id;
        }
        if (!refId) {
          onNotify('Hãy chọn hoặc nhập tên người giới thiệu.');
          return;
        }
        updated.referrerId = refId;
        // Lưu vĩnh viễn người giới thiệu lên hồ sơ căn & khách
        if (updated.apartmentId) {
          await db.apartments.update(updated.apartmentId, {
            defaultReferrerId: refId,
            updatedAt: nowISO,
          });
        }
        if (updated.contactId) {
          await db.contacts.update(updated.contactId, {
            referrerId: refId,
            updatedAt: nowISO,
          });
        }
        break;
      }
    }

    // Tự động gỡ cờ vừa sửa xong (hoặc bất kỳ cờ nào đã hết lỗi)
    const remaining = cleanResolvedReviewFlags(updated);
    updated.reviewFlags = remaining?.filter((f) => f !== inlineFix.flag);
    if (updated.reviewFlags && updated.reviewFlags.length === 0) {
      updated.reviewFlags = undefined;
    }

    await db.jobs.put(updated);
    setInlineFix(null);
    onNotify('Đã sửa & cập nhật công việc!');
  }

  async function handleDismissFlag(jobId: string, flag: ReviewFlag) {
    await dismissJobReviewFlag(jobId, flag);
    if (inlineFix?.jobId === jobId && inlineFix.flag === flag) {
      setInlineFix(null);
    }
    onNotify('Đã đánh dấu "Đã kiểm tra – bỏ qua".');
  }

  async function handleDismissMergeGroup(group: ActiveMergeGroup) {
    await markGroupNotDuplicate({
      candidateId: group.sourceCandidate?.id,
      project: group.project,
      normalizedKey: group.normalizedKey,
      apartmentIds: group.apartments.map((a) => a.id),
    });
    onNotify(`Đã đánh dấu "${group.normalizedKey}" không phải trùng.`);
  }

  function renderJobDetailSummary(job: Job, flag: ReviewFlag): string {
    switch (flag) {
      case 'ngay_bat_thuong':
        return `Liên hệ: ${formatDateVN(job.contactDate)} • Thi công: ${formatDateVN(job.executionDate)}`;
      case 'chua_xong_co_tien':
        return `Trạng thái: ${STATUS_LABELS[job.status]} • Thu ${formatMoney(job.collectedAmount)} • Vốn ${formatMoney(job.totalCost)}`;
      case 'true_thieu_hoa_hong': {
        const rName = job.referrerId ? referrerById.get(job.referrerId)?.name : undefined;
        return `Thu ${formatMoney(job.collectedAmount)} • Hoa hồng: ${formatMoney(job.commissionAmount)}${rName ? ` • NGT: ${rName}` : ''}`;
      }
      case 'thieu_gia_nhap': {
        const missingItems = job.items
          .filter((it) => it.missingImportPrice || it.importPrice <= 0)
          .map((it) => it.name)
          .join(', ');
        return `Vật tư thiếu giá nhập: ${missingItems || 'Cần kiểm tra'} • Vốn đang ghi: ${formatMoney(job.totalCost)}`;
      }
      case 'bao_gia_dang_chu':
        return `Báo giá ghi chữ: "${job.quotedNote || job.notes || '—'}"`;
      case 'thieu_stt':
        return `Ngày: ${formatDateVN(job.executionDate || job.contactDate)} • ${STATUS_LABELS[job.status]} • Thu ${formatMoney(job.collectedAmount)}`;
      case 'xong_thieu_loi':
        return `Đã xong ngày ${formatDateVN(job.executionDate || job.contactDate)} • Thu ${formatMoney(job.collectedAmount)} (chưa ghi lõi)`;
      case 'nghi_nguoi_gioi_thieu':
        return `Tên gợi ý: "${job.suggestedReferrerName || 'Cần xem ghi chú'}"`;
    }
  }

  return (
    <div className="space-y-4 pb-8">
      {/* Thanh quay lại + tóm tắt */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <span
          className={`rounded-full px-3 py-1 text-xs font-extrabold ${
            totalUrgentWithStock > 0
              ? 'bg-amber-100 text-amber-900'
              : 'bg-emerald-100 text-emerald-800'
          }`}
        >
          {totalUrgentWithStock > 0
            ? `Cần sửa ngay: ${totalUrgentWithStock} mục`
            : 'Đã sạch lỗi ✓'}
        </span>
      </div>

      {/* NHÓM 1: CẦN SỬA NGAY (từng loại thành mục gập) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-extrabold uppercase tracking-wide text-slate-800">
              Cần sửa ngay ({totalUrgentWithStock})
            </h2>
          </div>
          <span className="text-[11px] text-slate-500">Bấm từng loại để mở</span>
        </div>

        {totalUrgentWithStock === 0 && (
          <div className="rounded-3xl border border-emerald-200 bg-emerald-50 p-5 text-center space-y-1.5">
            <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-600" />
            <div className="text-base font-extrabold text-emerald-950">
              Tuyệt vời! Không còn lỗi nào cần sửa ngay.
            </div>
            <p className="text-xs text-emerald-800">
              Mọi nhóm căn trùng và cờ lỗi dữ liệu đã được xử lý gọn gàng.
            </p>
          </div>
        )}

        <div className="space-y-2">
          {URGENT_REVIEW_CATEGORIES.map((cat) => {
            const count = getCategoryCount(cat.key);
            const isOpen = Boolean(openCategories[cat.key]);

            return (
              <div
                key={cat.key}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
              >
                <button
                  type="button"
                  onClick={() => toggleCategory(cat.key)}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-extrabold text-slate-900">{cat.title}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                          count === 0
                            ? 'bg-emerald-100 text-emerald-800'
                            : cat.severity === 'high'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                      {cat.shortDesc}
                    </p>
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isOpen && (
                  <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2.5">
                    {count === 0 ? (
                      <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                        Không có mục nào cần sửa ở nhóm này ✓
                      </div>
                    ) : cat.key === 'nghi_trung_can' ? (
                      summary.mergeGroups.map((grp) => {
                        const rawLabels = grp.apartments
                          .map((a) => `"${a.unitCode || a.normalizedUnitCode}"`)
                          .join(' vs ');
                        const totalGroupJobs = jobs.filter((j) =>
                          grp.apartments.some((a) => a.id === j.apartmentId)
                        ).length;

                        return (
                          <div
                            key={grp.id}
                            className="rounded-2xl border border-amber-200 bg-white p-3 space-y-2 shadow-2xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-extrabold text-slate-900">
                                  {grp.project} •{' '}
                                  <span className="text-sky-700">{grp.normalizedKey}</span>
                                </div>
                                <div className="mt-0.5 text-xs text-slate-600">
                                  {rawLabels} ({grp.apartments.length} căn • {totalGroupJobs} việc)
                                </div>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setActiveMergeGroup(grp)}
                                className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                              >
                                <GitMerge className="h-3.5 w-3.5" />
                                So sánh & Gộp
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDismissMergeGroup(grp)}
                                className="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 active:bg-slate-100"
                              >
                                <Check className="h-3.5 w-3.5" />
                                Không phải trùng
                              </button>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      summary.flaggedJobsByCategory[cat.key].map((job) => {
                        const apt = aptById.get(job.apartmentId);
                        const ct = contactById.get(job.contactId);
                        const unitName =
                          apt?.normalizedUnitCode ||
                          apt?.unitCode ||
                          apt?.detailAddress ||
                          apt?.project ||
                          'Căn hộ';
                        const isFixingHere =
                          inlineFix?.jobId === job.id && inlineFix?.flag === cat.key;

                        return (
                          <div
                            key={`${cat.key}-${job.id}`}
                            className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2 shadow-2xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => apt && onOpenApartment(apt.id)}
                                    className="text-sm font-extrabold text-sky-800 underline decoration-sky-300"
                                  >
                                    {unitName}
                                  </button>
                                  <span className="text-xs text-slate-500">
                                    • {ct?.name || 'Khách'}
                                  </span>
                                  {job.sourceRowNumber && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">
                                      Dòng {job.sourceRowNumber}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 text-xs text-slate-700">
                                  {renderJobDetailSummary(job, cat.key as ReviewFlag)}
                                </div>
                              </div>
                            </div>

                            {/* Form sửa trực tiếp ngay tại chỗ */}
                            {isFixingHere && inlineFix && (
                              <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-2.5 space-y-2">
                                {inlineFix.flag === 'thieu_stt' && (
                                  <input
                                    type="number"
                                    inputMode="numeric"
                                    value={inlineFix.stt}
                                    onChange={(e) =>
                                      setInlineFix({ ...inlineFix, stt: e.target.value })
                                    }
                                    placeholder="Nhập số STT (vd: 129)"
                                    className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                                  />
                                )}

                                {inlineFix.flag === 'ngay_bat_thuong' && (
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                                        Ngày liên hệ
                                      </label>
                                      <input
                                        type="date"
                                        value={inlineFix.contactDate}
                                        onChange={(e) =>
                                          setInlineFix({
                                            ...inlineFix,
                                            contactDate: e.target.value,
                                          })
                                        }
                                        className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                                        Ngày thi công
                                      </label>
                                      <input
                                        type="date"
                                        value={inlineFix.executionDate}
                                        onChange={(e) =>
                                          setInlineFix({
                                            ...inlineFix,
                                            executionDate: e.target.value,
                                          })
                                        }
                                        className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                                      />
                                    </div>
                                  </div>
                                )}

                                {inlineFix.flag === 'chua_xong_co_tien' && (
                                  <div className="space-y-2">
                                    <select
                                      value={inlineFix.status}
                                      onChange={(e) =>
                                        setInlineFix({
                                          ...inlineFix,
                                          status: e.target.value as JobStatus,
                                        })
                                      }
                                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                                    >
                                      {(Object.keys(STATUS_LABELS) as JobStatus[]).map((st) => (
                                        <option key={st} value={st}>
                                          Trạng thái: {STATUS_LABELS[st]}
                                        </option>
                                      ))}
                                    </select>
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <label className="mb-0.5 block text-[11px] text-slate-600">
                                          Giá thu (đ)
                                        </label>
                                        <input
                                          type="number"
                                          inputMode="numeric"
                                          value={inlineFix.collectedAmount}
                                          onChange={(e) =>
                                            setInlineFix({
                                              ...inlineFix,
                                              collectedAmount: e.target.value,
                                            })
                                          }
                                          className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm font-bold"
                                        />
                                      </div>
                                      <div>
                                        <label className="mb-0.5 block text-[11px] text-slate-600">
                                          Giá vốn (đ)
                                        </label>
                                        <input
                                          type="number"
                                          inputMode="numeric"
                                          value={inlineFix.totalCost}
                                          onChange={(e) =>
                                            setInlineFix({
                                              ...inlineFix,
                                              totalCost: e.target.value,
                                            })
                                          }
                                          className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-sm font-bold"
                                        />
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {inlineFix.flag === 'true_thieu_hoa_hong' && (
                                  <div>
                                    <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                                      Số tiền hoa hồng (đ)
                                    </label>
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      value={inlineFix.commissionAmount}
                                      onChange={(e) =>
                                        setInlineFix({
                                          ...inlineFix,
                                          commissionAmount: e.target.value,
                                        })
                                      }
                                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                                    />
                                  </div>
                                )}

                                {inlineFix.flag === 'thieu_gia_nhap' && (
                                  <div>
                                    <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                                      Tổng giá nhập vật tư (đ)
                                    </label>
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      value={inlineFix.totalCost}
                                      onChange={(e) =>
                                        setInlineFix({
                                          ...inlineFix,
                                          totalCost: e.target.value,
                                        })
                                      }
                                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                                    />
                                  </div>
                                )}

                                {inlineFix.flag === 'bao_gia_dang_chu' && (
                                  <div>
                                    <label className="mb-0.5 block text-[11px] font-bold text-slate-600">
                                      Báo giá chuẩn (số tiền đ)
                                    </label>
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      value={inlineFix.quotedPrice}
                                      onChange={(e) =>
                                        setInlineFix({
                                          ...inlineFix,
                                          quotedPrice: e.target.value,
                                        })
                                      }
                                      placeholder="Ví dụ: 300000"
                                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                                    />
                                  </div>
                                )}

                                {inlineFix.flag === 'xong_thieu_loi' && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {(['loi_tho', 'cum_chuc_nang', 'loi_ro'] as CoreGroup[]).map(
                                      (cg) => {
                                        const active = inlineFix.coreGroups.includes(cg);
                                        return (
                                          <button
                                            key={cg}
                                            type="button"
                                            onClick={() =>
                                              setInlineFix({
                                                ...inlineFix,
                                                coreGroups: active
                                                  ? inlineFix.coreGroups.filter((x) => x !== cg)
                                                  : [...inlineFix.coreGroups, cg],
                                              })
                                            }
                                            className={`rounded-xl px-2.5 py-1.5 text-xs font-bold ${
                                              active
                                                ? 'bg-sky-600 text-white'
                                                : 'border border-slate-300 bg-white text-slate-600'
                                            }`}
                                          >
                                            {CORE_GROUP_LABELS[cg]}
                                          </button>
                                        );
                                      }
                                    )}
                                  </div>
                                )}

                                {inlineFix.flag === 'nghi_nguoi_gioi_thieu' && (
                                  <div className="space-y-2">
                                    {referrers.length > 0 && (
                                      <select
                                        value={inlineFix.referrerId}
                                        onChange={(e) =>
                                          setInlineFix({
                                            ...inlineFix,
                                            referrerId: e.target.value,
                                          })
                                        }
                                        className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                                      >
                                        <option value="">-- Tạo người giới thiệu mới bên dưới --</option>
                                        {referrers.map((r) => (
                                          <option key={r.id} value={r.id}>
                                            Gắn vào: {r.name}
                                          </option>
                                        ))}
                                      </select>
                                    )}
                                    {!inlineFix.referrerId && (
                                      <input
                                        type="text"
                                        value={inlineFix.newReferrerName}
                                        onChange={(e) =>
                                          setInlineFix({
                                            ...inlineFix,
                                            newReferrerName: e.target.value,
                                          })
                                        }
                                        placeholder="Tên người giới thiệu mới"
                                        className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                                      />
                                    )}
                                  </div>
                                )}

                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    onClick={saveInlineFix}
                                    className="flex h-9 flex-1 items-center justify-center gap-1 rounded-xl bg-emerald-600 text-xs font-extrabold text-white"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                    Lưu sửa
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onOpenQuickJob({ jobId: job.id })}
                                    className="flex h-9 items-center justify-center gap-1 rounded-xl border border-sky-300 bg-white px-2.5 text-xs font-bold text-sky-800"
                                  >
                                    <Wrench className="h-3.5 w-3.5" />
                                    Sửa đầy đủ
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInlineFix(null)}
                                    className="h-9 rounded-xl bg-slate-200 px-2.5 text-xs font-bold text-slate-600"
                                  >
                                    Hủy
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* 2 nút chính: Sửa trực tiếp & Đã kiểm tra – bỏ qua */}
                            {!isFixingHere && (
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  onClick={() => startInlineFix(job, cat.key as ReviewFlag)}
                                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  Sửa trực tiếp
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDismissFlag(job.id, cat.key as ReviewFlag)}
                                  className="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-bold text-slate-700 active:bg-slate-100"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  Đã kiểm tra – bỏ qua
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Mục gập: Kho vật tư tồn âm (Chặng 5) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <button
              type="button"
              onClick={() =>
                setOpenCategories((prev) => ({ ...prev, ton_kho_am: !prev.ton_kho_am }))
              }
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900">Kho vật tư tồn âm</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                      negativeStockItems.length === 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {negativeStockItems.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                  Vật tư xuất dùng nhiều hơn số đã nhập — cần nhập bổ sung hoặc kiểm kho
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                  openCategories.ton_kho_am ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openCategories.ton_kho_am && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2">
                {negativeStockItems.length === 0 ? (
                  <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                    Không có vật tư nào bị tồn âm ✓
                  </div>
                ) : (
                  <>
                    {negativeStockItems.map((it) => (
                      <div
                        key={it.material.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-white p-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-slate-900">
                            {it.material.name}
                          </div>
                          <div className="text-xs font-bold text-rose-700">
                            Tồn hiện tại: {it.stockQty} {it.unit}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={onOpenInventory}
                          className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-rose-600 px-3 text-xs font-extrabold text-white active:bg-rose-700"
                        >
                          <Boxes className="h-3.5 w-3.5" />
                          Mở Kho
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          {/* Mục gập: Máy bán thiếu giá nhập / đại lý (Chặng 5b) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <button
              type="button"
              onClick={() =>
                setOpenCategories((prev) => ({
                  ...prev,
                  may_ban_thieu_gia: !prev.may_ban_thieu_gia,
                }))
              }
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900">
                    Máy bán thiếu giá nhập
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                      missingDealerMachineProducts.length === 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {missingDealerMachineProducts.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                  Mẫu máy đang bán chưa có giá đại lý — cần bổ sung để tính đúng tiền lãi
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                  openCategories.may_ban_thieu_gia ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openCategories.may_ban_thieu_gia && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2">
                {missingDealerMachineProducts.length === 0 ? (
                  <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                    Tất cả mẫu máy đang bán đều đã có giá nhập ✓
                  </div>
                ) : (
                  <>
                    {missingDealerMachineProducts.slice(0, 8).map((mp) => (
                      <div
                        key={mp.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-white p-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-slate-900">
                            {mp.brand} {mp.model}
                          </div>
                          <div className="text-xs text-slate-500 truncate">
                            {mp.fullName}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={onOpenMachineCatalog}
                          className="flex h-9 shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                        >
                          <Store className="h-3.5 w-3.5" />
                          Mở Máy bán
                        </button>
                      </div>
                    ))}
                    {missingDealerMachineProducts.length > 8 && (
                      <button
                        type="button"
                        onClick={onOpenMachineCatalog}
                        className="w-full rounded-xl bg-amber-100 py-2 text-xs font-extrabold text-amber-900"
                      >
                        Xem tất cả {missingDealerMachineProducts.length} mẫu trong Máy bán →
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Mục gập CHỈ ĐỌC: Việc có >= 2 lần thu cùng số tiền & cùng ngày (Chặng 7B.1 - A2) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <button
              type="button"
              onClick={() =>
                setOpenCategories((prev) => ({
                  ...prev,
                  nghi_trung_lan_thu: !prev.nghi_trung_lan_thu,
                }))
              }
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900">
                    Nghi trùng lần thu tiền
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                      duplicatePaymentJobs.length === 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {duplicatePaymentJobs.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                  Việc có ≥ 2 lần thu cùng số tiền và cùng ngày — mở việc để tự kiểm tra &amp; xóa lần thu thừa
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                  openCategories.nghi_trung_lan_thu ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openCategories.nghi_trung_lan_thu && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2">
                {duplicatePaymentJobs.length === 0 ? (
                  <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                    Không có việc nào có lần thu trùng lặp ✓
                  </div>
                ) : (
                  duplicatePaymentJobs.map((item) => {
                    const unitLabel =
                      item.apartment?.normalizedUnitCode ||
                      item.apartment?.unitCode ||
                      item.apartment?.detailAddress ||
                      'Chưa có mã căn';
                    const dupSummary = item.duplicateGroups
                      .map(
                        (g) =>
                          `${g.count} lần × ${formatMoney(g.amount)}${g.date ? ` (${formatDateVN(g.date)})` : ''}`
                      )
                      .join(', ');
                    return (
                      <div
                        key={item.job.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-white p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-extrabold text-slate-900">
                            {unitLabel}
                            {item.contact?.name ? ` • ${item.contact.name}` : ''}
                          </div>
                          <div className="mt-0.5 text-xs font-semibold text-rose-700">
                            {dupSummary}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {item.activePaymentCount} lần thu • Tổng đã thu:{' '}
                            <strong>{formatMoney(item.rawPaidTotal)}</strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                          className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Mở việc
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Mục kiểm tra chỉ đọc: Hoa hồng đã đánh dấu trả nhưng việc chưa Đã xong (Chặng 7B.3 – B1) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <button
              type="button"
              onClick={() =>
                setOpenCategories((prev) => ({
                  ...prev,
                  hoa_hong_tra_chua_xong: !prev.hoa_hong_tra_chua_xong,
                }))
              }
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900">
                    Hoa hồng đã đánh dấu trả nhưng việc chưa Đã xong
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                      paidCommissionNotDoneJobs.length === 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {paidCommissionNotDoneJobs.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                  Chỉ đọc — mở việc kiểm tra trạng thái hoặc đổi lại chưa trả hoa hồng
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                  openCategories.hoa_hong_tra_chua_xong ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openCategories.hoa_hong_tra_chua_xong && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2">
                {paidCommissionNotDoneJobs.length === 0 ? (
                  <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                    Không có việc nào đã trả hoa hồng khi chưa Đã xong ✓
                  </div>
                ) : (
                  paidCommissionNotDoneJobs.map((item) => {
                    const unitLabel =
                      item.apartment?.normalizedUnitCode ||
                      item.apartment?.unitCode ||
                      item.apartment?.detailAddress ||
                      'Chưa có mã căn';
                    return (
                      <div
                        key={item.job.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-white p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-extrabold text-slate-900">
                            {unitLabel}
                            {item.contact?.name ? ` • ${item.contact.name}` : ''}
                          </div>
                          <div className="mt-0.5 text-xs font-semibold text-amber-800">
                            NGT: {item.referrer?.name || 'Không rõ'} • HH:{' '}
                            {formatMoney(item.commissionAmount)}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            Trạng thái việc: <strong>{STATUS_LABELS[item.job.status]}</strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                          className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Mở việc
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Mục kiểm tra chỉ đọc: Việc Hủy nhưng có tiền đã thu (Chặng 7B.3 – B3) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
            <button
              type="button"
              onClick={() =>
                setOpenCategories((prev) => ({
                  ...prev,
                  viec_huy_co_tien: !prev.viec_huy_co_tien,
                }))
              }
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left active:bg-slate-50"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-slate-900">
                    Việc Hủy nhưng có tiền đã thu
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                      cancelledPaidJobs.length === 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {cancelledPaidJobs.length}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-1">
                  Chỉ đọc — có thể cần hoàn cọc cho khách, mở việc để kiểm tra
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                  openCategories.viec_huy_co_tien ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openCategories.viec_huy_co_tien && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2">
                {cancelledPaidJobs.length === 0 ? (
                  <div className="py-2 text-center text-xs font-semibold text-emerald-700">
                    Không có việc Hủy nào đang còn tiền đã thu ✓
                  </div>
                ) : (
                  cancelledPaidJobs.map((item) => {
                    const unitLabel =
                      item.apartment?.normalizedUnitCode ||
                      item.apartment?.unitCode ||
                      item.apartment?.detailAddress ||
                      'Chưa có mã căn';
                    return (
                      <div
                        key={item.job.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-white p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-extrabold text-slate-900">
                            {unitLabel}
                            {item.contact?.name ? ` • ${item.contact.name}` : ''}
                          </div>
                          <div className="mt-0.5 text-xs font-semibold text-rose-700">
                            Đã thu / cọc: {formatMoney(item.paidAmount)} (có thể cần hoàn cọc)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                          className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Mở việc
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* NHÓM 2: BỔ SUNG DẦN (KHÔNG hiện danh sách dài — CHỈ hiện con số tổng & giải thích hỏi đúng lúc) */}
      <section className="rounded-3xl border border-sky-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Sparkles className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">Bổ sung dần</h2>
              <p className="text-xs text-slate-500">Không cần sửa hết một lúc — app hỏi đúng lúc dùng</p>
            </div>
          </div>
          <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-black text-sky-800">
            {summary.gradualCounts.total}
          </span>
        </div>

        {/* 4 con số tóm tắt gọn gàng (KHÔNG liệt kê danh sách dài) */}
        <div className="grid grid-cols-2 gap-2 text-center">
          <div className="rounded-2xl bg-slate-50 p-2.5 border border-slate-100">
            <div className="text-lg font-black text-slate-900">
              {summary.gradualCounts.canChuaRoVaiTro}
            </div>
            <div className="mt-0.5 text-[11px] font-semibold text-slate-600 leading-tight">
              Căn chưa rõ Chủ/Thuê
            </div>
          </div>
          <div className="rounded-2xl bg-slate-50 p-2.5 border border-slate-100">
            <div className="text-lg font-black text-slate-900">
              {summary.gradualCounts.khachThieuSdt}
            </div>
            <div className="mt-0.5 text-[11px] font-semibold text-slate-600 leading-tight">
              Khách chưa có SĐT
            </div>
          </div>
          <div className="rounded-2xl bg-slate-50 p-2.5 border border-slate-100">
            <div className="text-lg font-black text-slate-900">
              {summary.gradualCounts.mayThieuMocRoCn}
            </div>
            <div className="mt-0.5 text-[11px] font-semibold text-slate-600 leading-tight">
              Máy thiếu mốc RO/CN
            </div>
          </div>
          <div className="rounded-2xl bg-slate-50 p-2.5 border border-slate-100">
            <div className="text-lg font-black text-slate-900">
              {summary.gradualCounts.mayThieuHangLoai}
            </div>
            <div className="mt-0.5 text-[11px] font-semibold text-slate-600 leading-tight">
              Máy thiếu hãng / loại
            </div>
          </div>
        </div>

        <div className="rounded-2xl bg-sky-50/70 p-3 text-xs text-sky-950 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold">
            <Info className="h-4 w-4 shrink-0 text-sky-600" />
            App tự nhắc đúng thời điểm:
          </div>
          <ul className="list-disc pl-5 space-y-1 text-slate-700">
            <li>
              Mở căn chưa rõ Chủ/Thuê → hiện nút chọn nhanh <strong>1 chạm</strong> ngay đầu trang căn.
            </li>
            <li>
              Mở căn/việc có máy thiếu hãng/loại → hiện khung vàng <strong>Bổ sung thông tin máy</strong>.
            </li>
            <li>
              Mở máy thiếu mốc → hiện câu gợi ý hỏi khách & nút <strong>Nhập mốc ngay</strong>.
            </li>
            <li>
              Nhắn khách chưa có SĐT → hiện gợi ý <strong>Nhập SĐT ngay</strong> trong khung Nhắn 2 chạm.
            </li>
          </ul>
        </div>

        {summary.gradualCounts.canChuaRoVaiTro > 0 && (
          <button
            type="button"
            onClick={onOpenApartmentsUnknownRole}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 active:bg-slate-100"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Mở Tab Căn hộ (lọc "Chưa rõ")
          </button>
        )}
      </section>

      {/* Ghi chú nhỏ nếu có lỗi nặng */}
      {totalUrgentWithStock > 0 && (
        <div className="flex items-center gap-2 px-1 text-[11px] text-slate-500">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          Huy hiệu số trên tab Thêm chỉ đếm nhóm "Cần sửa ngay" ({totalUrgentWithStock}).
        </div>
      )}

      {/* Modal so sánh & gộp 2 căn cạnh nhau */}
      {activeMergeGroup && (
        <MergeApartmentsModal
          group={activeMergeGroup}
          contacts={contacts}
          machines={machines}
          jobs={jobs}
          onClose={() => setActiveMergeGroup(null)}
          onMerged={() => setActiveMergeGroup(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
