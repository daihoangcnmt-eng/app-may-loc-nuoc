import { useMemo, useState } from 'react';
import {
  Bell,
  Droplets,
  Heart,
  History,
  MessageSquare,
  PackagePlus,
  Plus,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import type {
  Job,
  JobPhoto,
  Machine,
  PaymentStatus,
  ReminderCycle,
  ServiceType,
  TroubleshootingLog,
} from '../types/models';
import {
  formatDateTimeVN,
  formatMoney,
  JOB_PHOTO_CATEGORY_LABELS,
  STATUS_LABELS,
} from '../utils/format';
import {
  buildApartmentTimeline,
  SERVICE_TYPE_ORDER,
  SERVICE_VISUAL_META,
  type ServiceVisualMeta,
} from '../utils/visualHistoryEngine';
import { ViewportLazyPhoto } from './ViewportLazyPhoto';

interface ApartmentTimelineSectionProps {
  apartmentId: string;
  jobs: Job[];
  photos: JobPhoto[];
  reminderCycles: ReminderCycle[];
  machines: Machine[];
  troubleshootingLogs: TroubleshootingLog[];
  onOpenJob: (jobId: string) => void;
  onCreateJob: () => void;
}

const JOB_STATUS_COLOR: Record<Job['status'], string> = {
  da_xong: 'bg-emerald-100 text-emerald-800',
  hen: 'bg-sky-100 text-sky-800',
  da_bao_gia: 'bg-violet-100 text-violet-800',
  doi_phan_hoi: 'bg-amber-100 text-amber-800',
  moi_lien_he: 'bg-slate-100 text-slate-700',
  khong_phan_hoi: 'bg-slate-200 text-slate-600',
  huy: 'bg-rose-100 text-rose-700',
};

const PAYMENT_BADGE_STYLE: Record<PaymentStatus, string> = {
  da_thu_tien_mat: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  da_chuyen_khoan: 'bg-sky-50 text-sky-700 border-sky-200',
  thu_mot_phan: 'bg-amber-50 text-amber-800 border-amber-200',
  chua_thu: 'bg-rose-50 text-rose-700 border-rose-200',
};

export function ServiceTypeIcon({
  iconKey,
  className = 'h-3.5 w-3.5',
}: {
  iconKey: ServiceVisualMeta['iconKey'];
  className?: string;
}) {
  switch (iconKey) {
    case 'droplets':
      return <Droplets className={className} />;
    case 'wrench':
      return <Wrench className={className} />;
    case 'package_plus':
      return <PackagePlus className={className} />;
    case 'shield_check':
      return <ShieldCheck className={className} />;
    case 'message_square':
    default:
      return <MessageSquare className={className} />;
  }
}

export function ApartmentTimelineSection({
  apartmentId,
  jobs,
  photos,
  reminderCycles,
  machines,
  troubleshootingLogs,
  onOpenJob,
  onCreateJob,
}: ApartmentTimelineSectionProps) {
  const [serviceFilter, setServiceFilter] = useState<'all' | ServiceType>('all');
  const [showContactMilestones, setShowContactMilestones] = useState(true);
  const [viewerPhoto, setViewerPhoto] = useState<JobPhoto | null>(null);

  const timeline = useMemo(
    () =>
      buildApartmentTimeline({
        apartmentId,
        jobs,
        photos,
        reminderCycles,
        machines,
        troubleshootingLogs,
        filterServiceType: serviceFilter,
        includeContactMilestones: showContactMilestones,
      }),
    [
      apartmentId,
      jobs,
      photos,
      reminderCycles,
      machines,
      troubleshootingLogs,
      serviceFilter,
      showContactMilestones,
    ]
  );

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
            <History className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Dòng thời gian thi công ({timeline.totalJobsCount})
            </h3>
            <div className="text-[11px] text-slate-500">
              Mới nhất ở trên • Bấm thẻ để mở chi tiết việc
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCreateJob}
          className="flex h-9 shrink-0 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 active:bg-emerald-100"
        >
          <Plus className="h-3.5 w-3.5" />
          Tạo việc
        </button>
      </div>

      {/* Bộ lọc loại việc + công tắc hiện/ẩn mốc liên hệ */}
      {timeline.totalJobsCount > 0 && (
        <div className="space-y-2">
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setServiceFilter('all')}
              className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                serviceFilter === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              Tất cả ({timeline.totalJobsCount})
            </button>
            {SERVICE_TYPE_ORDER.map((type) => {
              const cnt = timeline.countsByServiceType[type];
              if (cnt === 0) return null;
              const meta = SERVICE_VISUAL_META[type];
              const active = serviceFilter === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setServiceFilter(active ? 'all' : type)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : meta.badgeClass
                  }`}
                >
                  <ServiceTypeIcon iconKey={meta.iconKey} className="h-3 w-3" />
                  {meta.shortLabel} ({cnt})
                </button>
              );
            })}
          </div>

          {timeline.contactMilestoneCount > 0 && (
            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-1.5">
              <span className="text-[11px] font-semibold text-slate-600">
                Mốc liên hệ (đã nhắc, tin cảm ơn): {timeline.contactMilestoneCount}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={showContactMilestones}
                onClick={() => setShowContactMilestones((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  showContactMilestones ? 'bg-sky-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                    showContactMilestones ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Danh sách dòng thời gian */}
      {timeline.entries.length === 0 ? (
        <p className="py-2 text-xs text-slate-500">
          {timeline.totalJobsCount === 0
            ? 'Chưa có công việc nào tại căn này.'
            : 'Không có việc nào khớp bộ lọc đang chọn.'}
        </p>
      ) : (
        <div className="relative space-y-2.5 pl-4 before:absolute before:bottom-3 before:left-[7px] before:top-3 before:w-0.5 before:bg-slate-200">
          {timeline.entries.map((entry) => {
            if (entry.kind === 'contact_milestone') {
              return (
                <div
                  key={entry.id}
                  className="relative flex items-center gap-2 rounded-xl bg-slate-50/90 px-2.5 py-1.5 text-[11px] text-slate-500"
                >
                  <span className="absolute -left-[13px] top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-slate-300 ring-2 ring-white" />
                  {entry.milestoneType === 'thank_you' ? (
                    <Heart className="h-3 w-3 shrink-0 text-rose-400" />
                  ) : (
                    <Bell className="h-3 w-3 shrink-0 text-slate-400" />
                  )}
                  <span className="font-bold text-slate-600">{entry.dateLabel}</span>
                  <span>•</span>
                  <span className="min-w-0 flex-1 truncate">
                    {entry.label}
                    {entry.detail ? ` — ${entry.detail}` : ''}
                  </span>
                </div>
              );
            }

            const primaryMeta = SERVICE_VISUAL_META[entry.primaryServiceType];
            const showPayment =
              entry.job.status !== 'huy' &&
              (entry.totalAmount > 0 || entry.job.status === 'da_xong');

            return (
              <div
                key={entry.id}
                className="relative rounded-2xl border border-slate-200 bg-slate-50/60 p-3 space-y-2"
              >
                {/* Chấm màu theo loại việc trên trục dọc */}
                <span
                  className={`absolute -left-[15px] top-4 h-3 w-3 rounded-full ring-2 ring-white ${primaryMeta.dotBgClass}`}
                />

                {/* Vùng bấm mở chi tiết việc */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenJob(entry.job.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenJob(entry.job.id);
                    }
                  }}
                  className="cursor-pointer space-y-1.5 active:opacity-80"
                >
                  {/* Ngày + trạng thái */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-900">
                      {entry.dateLabel}
                      {entry.job.stt ? ` • #${entry.job.stt}` : ''}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        JOB_STATUS_COLOR[entry.job.status]
                      }`}
                    >
                      {STATUS_LABELS[entry.job.status]}
                    </span>
                  </div>

                  {/* Huy hiệu loại việc (màu + icon riêng) */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.serviceTypes.map((st) => {
                      const meta = SERVICE_VISUAL_META[st];
                      return (
                        <span
                          key={st}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-extrabold ${meta.badgeClass}`}
                        >
                          <ServiceTypeIcon iconKey={meta.iconKey} className="h-3 w-3" />
                          {meta.label}
                        </span>
                      );
                    })}
                    {machines.length > 1 && entry.machineName && (
                      <span className="rounded-lg bg-white border border-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                        {entry.machineName}
                      </span>
                    )}
                  </div>

                  {/* Vật tư / lõi đã thay */}
                  {entry.itemsSummary && (
                    <div className="text-xs font-medium text-slate-700 leading-relaxed">
                      {entry.itemsSummary}
                    </div>
                  )}

                  {/* Nguyên nhân thực tế nếu là sửa chữa */}
                  {entry.actualCause && (
                    <div className="rounded-xl border border-orange-200 bg-orange-50 px-2.5 py-1.5 text-[11px] text-orange-900">
                      <span className="font-extrabold">Nguyên nhân thực tế:</span>{' '}
                      {entry.actualCause}
                    </div>
                  )}

                  {/* Chỉ số TDS 3 số (ô trống tự bỏ) */}
                  {entry.tdsLines.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {entry.tdsLines.map((tl) => (
                        <span
                          key={tl.key}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                            tl.isLegacyUncertain
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : 'border-cyan-200 bg-cyan-50 text-cyan-900'
                          }`}
                        >
                          <Droplets className="h-3 w-3 text-cyan-600" />
                          {tl.label}: {tl.value} ppm{tl.isLegacyUncertain ? '?' : ''}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Tổng tiền + trạng thái thanh toán */}
                  {showPayment && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs font-extrabold text-slate-900">
                        {entry.totalAmount > 0
                          ? formatMoney(entry.totalAmount)
                          : '0đ (Miễn phí / BH)'}
                      </span>
                      {entry.totalAmount > 0 && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            PAYMENT_BADGE_STYLE[entry.paymentStatus]
                          }`}
                        >
                          {entry.paymentStatusLabel}
                          {entry.remainingDebt > 0
                            ? ` • Còn ${formatMoney(entry.remainingDebt)}`
                            : ''}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Ảnh Trước / Sau thu nhỏ (tải lười khi cuộn tới, bấm xem lớn) */}
                {entry.beforeAfterPhotos.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pt-1">
                    {entry.beforeAfterPhotos.map((photo) => (
                      <button
                        key={photo.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setViewerPhoto(photo);
                        }}
                        className="relative h-16 w-20 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                      >
                        <ViewportLazyPhoto
                          photo={photo}
                          alt={JOB_PHOTO_CATEGORY_LABELS[photo.category]}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute bottom-0.5 left-0.5 rounded bg-black/65 px-1 py-0.5 text-[9px] font-bold text-white">
                          {photo.category === 'truoc' ? 'Trước' : 'Sau'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Lightbox xem ảnh lớn */}
      {viewerPhoto && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/92 p-3 text-white"
          onClick={() => setViewerPhoto(null)}
        >
          <div className="flex items-center justify-between gap-2 pb-2">
            <div>
              <div className="text-sm font-extrabold">
                {JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
              </div>
              <div className="text-[11px] text-slate-300">
                {formatDateTimeVN(viewerPhoto.takenAt)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setViewerPhoto(null)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white"
              aria-label="Đóng xem ảnh"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div
            className="flex flex-1 items-center justify-center overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <ViewportLazyPhoto
              photo={viewerPhoto}
              alt={JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
              eager
              className="max-h-full max-w-full rounded-2xl object-contain"
            />
          </div>
        </div>
      )}
    </section>
  );
}
