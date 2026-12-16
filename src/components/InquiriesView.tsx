import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Contact, Inquiry, InquiryRejectReason, InquiryStatus } from '../types/models';
import { formatDateVN, formatMoney, todayISO } from '../utils/format';
import {
  autoCloseExpiredInquiriesInDb,
  markInquiryRemindedInDb,
  markInquiryRepliedInDb,
  rejectInquiryInDb,
  reopenInquiryInDb,
} from '../utils/inquiryActions';
import {
  buildConvertInquiryToJobPrefill,
  canSendInquiryReminder,
  composeInquiryReminderMessage,
  computeInquirySummary,
  INQUIRY_INTEREST_LABELS,
  INQUIRY_REJECT_REASON_LABELS,
  INQUIRY_SOURCE_LABELS,
  INQUIRY_STATUS_LABELS,
  type EvaluatedInquiry,
} from '../utils/inquiryEngine';
import { stripVietnameseAccents } from '../utils/templatesNotebookLogic';
import { MessageSheet } from './MessageSheet';
import { InquiryQuickFormModal, type InquiryQuickSeed } from './InquiryQuickFormModal';
import type { QuickJobPrefill } from './TodayView';

type InquiryFilterTab =
  | 'all_active'
  | 'due_today'
  | InquiryStatus;

interface InquiriesViewProps {
  onBack: () => void;
  onOpenQuickJob: (prefill: QuickJobPrefill) => void;
  onOpenApartment: (apartmentId: string) => void;
  onNotify: (msg: string) => void;
}

const STATUS_BADGE_STYLES: Record<InquiryStatus, string> = {
  moi_hoi: 'bg-sky-100 text-sky-800 border-sky-200',
  da_nhac_1: 'bg-amber-100 text-amber-900 border-amber-200',
  da_nhac_2: 'bg-orange-100 text-orange-900 border-orange-200',
  khong_tiem_nang: 'bg-slate-100 text-slate-600 border-slate-200',
  da_chot: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  tu_choi: 'bg-rose-100 text-rose-800 border-rose-200',
};

const REJECT_REASONS: InquiryRejectReason[] = ['gia_cao', 'mua_cho_khac', 'chua_can', 'khac'];

export function InquiriesView({
  onBack,
  onOpenQuickJob,
  onOpenApartment,
  onNotify,
}: InquiriesViewProps) {
  const inquiries = useLiveQuery(() => db.inquiries.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages = useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials = useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const templates = useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const today = todayISO();

  useEffect(() => {
    void autoCloseExpiredInquiriesInDb();
  }, []);

  const summary = useMemo(
    () => computeInquirySummary({ inquiries, todayISO: today, settings }),
    [inquiries, today, settings]
  );

  const [filterTab, setFilterTab] = useState<InquiryFilterTab>('all_active');
  const [search, setSearch] = useState('');
  const [modalState, setModalState] = useState<{
    mode: 'new' | 'edit';
    initial?: Inquiry;
    seed?: InquiryQuickSeed;
  } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Inquiry | null>(null);
  const [rejectReason, setRejectReason] = useState<InquiryRejectReason>('gia_cao');
  const [rejectNote, setRejectNote] = useState('');
  const [messageTarget, setMessageTarget] = useState<{
    ev: EvaluatedInquiry;
    message: string;
  } | null>(null);
  const [returnedFromZaloInquiry, setReturnedFromZaloInquiry] = useState<Inquiry | null>(null);
  const [waitingReturnFromZalo, setWaitingReturnFromZalo] = useState<Inquiry | null>(null);

  // Khi quay lại app từ Zalo -> hiện thanh 1 chạm "Khách đã trả lời?"
  useEffect(() => {
    if (!waitingReturnFromZalo) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setReturnedFromZaloInquiry(waitingReturnFromZalo);
        setWaitingReturnFromZalo(null);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [waitingReturnFromZalo]);

  const filteredList = useMemo(() => {
    let base: EvaluatedInquiry[];
    if (filterTab === 'all_active') base = summary.allActive;
    else if (filterTab === 'due_today') base = summary.dueToday;
    else if (filterTab === 'khong_tiem_nang') base = summary.notPotential;
    else if (filterTab === 'da_chot') base = summary.converted;
    else if (filterTab === 'tu_choi') base = summary.rejected;
    else base = summary.allEvaluated.filter((e) => e.effectiveStatus === filterTab);

    const q = stripVietnameseAccents(search.trim()).toLowerCase();
    if (!q) return base;
    return base.filter((e) => {
      const i = e.inquiry;
      const hay = stripVietnameseAccents(
        [
          i.customerName,
          i.zaloName,
          i.phone,
          i.interestLabel,
          i.areaOrBuilding,
          i.unitCodeHint,
          i.sourceGroupName,
          i.referrerName,
          i.notes,
        ]
          .filter(Boolean)
          .join(' ')
      ).toLowerCase();
      return hay.includes(q);
    });
  }, [summary, filterTab, search]);

  function handleOpenRemindMessage(ev: EvaluatedInquiry) {
    const canSend = canSendInquiryReminder({ status: ev.effectiveStatus });
    if (!canSend.allowed) {
      onNotify(
        canSend.reason ||
          'Khách đang ở Không tiềm năng — hãy bấm "Đưa lại vào danh sách" trước khi nhắn.'
      );
      return;
    }
    const step = ev.nextRemindStep ?? (ev.inquiry.remindCount >= 1 ? 2 : 1);
    const msg = composeInquiryReminderMessage({
      inquiry: ev.inquiry,
      machineProducts,
      packages,
      step,
      businessName: settings.businessProfile?.displayName,
    });
    setMessageTarget({ ev, message: msg });
  }

  function handleConvertInquiry(inquiry: Inquiry) {
    const conv = buildConvertInquiryToJobPrefill({
      inquiry,
      apartments,
      contacts,
      machineProducts,
      packages,
    });
    if (conv.duplicateUnitWarning) {
      onNotify(conv.duplicateUnitWarning);
    }
    onOpenQuickJob(conv.prefill);
  }

  async function handleConfirmReject() {
    if (!rejectTarget) return;
    await rejectInquiryInDb({
      inquiryId: rejectTarget.id,
      reason: rejectReason,
      rejectNote,
    });
    onNotify(`Đã chuyển ${rejectTarget.customerName} sang Từ chối (${INQUIRY_REJECT_REASON_LABELS[rejectReason]}).`);
    setRejectTarget(null);
    setRejectNote('');
  }

  const filterChips: Array<{ key: InquiryFilterTab; label: string; count: number; highlight?: boolean }> = [
    { key: 'all_active', label: 'Đang theo', count: summary.activeCount },
    {
      key: 'due_today',
      label: 'Đến hạn hôm nay',
      count: summary.dueTodayCount,
      highlight: summary.dueTodayCount > 0,
    },
    {
      key: 'moi_hoi',
      label: 'Mới hỏi',
      count: summary.allActive.filter((e) => e.effectiveStatus === 'moi_hoi').length,
    },
    {
      key: 'da_nhac_1',
      label: 'Đã nhắc 1',
      count: summary.allActive.filter((e) => e.effectiveStatus === 'da_nhac_1').length,
    },
    {
      key: 'da_nhac_2',
      label: 'Đã nhắc 2',
      count: summary.allActive.filter((e) => e.effectiveStatus === 'da_nhac_2').length,
    },
    { key: 'khong_tiem_nang', label: 'Không tiềm năng', count: summary.notPotential.length },
    { key: 'da_chot', label: 'Đã chốt', count: summary.converted.length },
    { key: 'tu_choi', label: 'Từ chối', count: summary.rejected.length },
  ];

  return (
    <div className="space-y-3.5 pb-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-700 active:bg-slate-100"
            aria-label="Quay lại"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-extrabold text-slate-900">Sổ khách hỏi giá</h1>
            <p className="text-xs text-slate-500">
              {summary.dueTodayCount} đến hạn hôm nay • {summary.activeCount} đang theo dõi
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setModalState({ mode: 'new' })}
          className="flex h-11 shrink-0 items-center gap-1 rounded-2xl bg-sky-600 px-3.5 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
        >
          <Plus className="h-4 w-4" />
          Khách hỏi giá
        </button>
      </div>

      {/* Thanh hỏi nhanh khi quay lại app từ Zalo */}
      {returnedFromZaloInquiry && (
        <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-3 shadow-sm space-y-2">
          <div className="text-xs font-extrabold text-emerald-950">
            Vừa nhắn Zalo cho <strong>{returnedFromZaloInquiry.customerName}</strong> — khách đã trả lời chưa?
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={async () => {
                await markInquiryRepliedInDb(returnedFromZaloInquiry.id);
                onNotify(`Đã đặt lại lịch nhắc cho ${returnedFromZaloInquiry.customerName} từ hôm nay!`);
                setReturnedFromZaloInquiry(null);
              }}
              className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
            >
              <CheckCircle2 className="h-4 w-4" />
              Khách đã trả lời
            </button>
            <button
              type="button"
              onClick={() => setReturnedFromZaloInquiry(null)}
              className="flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700"
            >
              Chưa trả lời
            </button>
          </div>
        </div>
      )}

      {/* Thanh tìm kiếm + nút Dán tin nhắn AI */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm tên, SĐT, Zalo, tòa nhà, máy..."
            className="h-11 w-full rounded-2xl border border-slate-300 bg-white pl-9 pr-8 text-sm text-slate-900"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center text-slate-400"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setModalState({ mode: 'new', seed: { openAiPaste: true } })}
          className="flex h-11 shrink-0 items-center gap-1 rounded-2xl border border-violet-200 bg-violet-50 px-3 text-xs font-extrabold text-violet-800 active:bg-violet-100"
        >
          <Sparkles className="h-4 w-4" />
          Dán tin
        </button>
      </div>

      {/* Bộ lọc trạng thái */}
      <div className="flex gap-1.5 overflow-x-auto pb-0.5">
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            onClick={() => setFilterTab(chip.key)}
            className={`min-h-11 shrink-0 rounded-full border px-3 text-xs font-extrabold ${
              filterTab === chip.key
                ? 'border-slate-900 bg-slate-900 text-white'
                : chip.highlight
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-600'
            }`}
          >
            {chip.label} ({chip.count})
          </button>
        ))}
      </div>

      {/* Danh sách thẻ khách hỏi giá */}
      {filteredList.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2 shadow-xs">
          <p className="text-sm font-bold text-slate-700">Không có khách hỏi giá nào trong mục này.</p>
          <p className="text-xs text-slate-500">
            Bấm "+ Khách hỏi giá" để ghi nhanh trong 15 giây mà không tạo rác danh sách Căn hộ.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredList.map((ev) => {
            const i = ev.inquiry;
            const locText = [i.unitCodeHint, i.areaOrBuilding].filter(Boolean).join(' • ');
            const sourceText = i.sourceGroupName
              ? `${INQUIRY_SOURCE_LABELS[i.sourceKind]}: ${i.sourceGroupName}`
              : i.referrerName
                ? `${INQUIRY_SOURCE_LABELS[i.sourceKind]}: ${i.referrerName}`
                : INQUIRY_SOURCE_LABELS[i.sourceKind];

            return (
              <div
                key={i.id}
                className={`rounded-3xl border bg-white p-4 shadow-xs space-y-2.5 ${
                  ev.isDueToday ? 'border-amber-300 ring-1 ring-amber-200' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-lg border px-2 py-0.5 text-[11px] font-extrabold ${
                          STATUS_BADGE_STYLES[ev.effectiveStatus]
                        }`}
                      >
                        {INQUIRY_STATUS_LABELS[ev.effectiveStatus]}
                      </span>
                      {ev.isDueToday && ev.nextRemindStep && (
                        <span className="inline-flex items-center gap-0.5 rounded-lg bg-rose-100 px-2 py-0.5 text-[11px] font-extrabold text-rose-800">
                          <Clock className="h-3 w-3" />
                          Đến hạn nhắc {ev.nextRemindStep}/2
                        </span>
                      )}
                      <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                        {INQUIRY_INTEREST_LABELS[i.interestType]}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-base font-extrabold text-slate-900">
                        {i.customerName}
                      </span>
                      {i.phone && (
                        <a
                          href={`tel:${i.phone}`}
                          className="inline-flex items-center gap-0.5 text-xs font-bold text-emerald-700"
                        >
                          <Phone className="h-3 w-3" />
                          {i.phone}
                        </a>
                      )}
                      {!i.phone && i.zaloName && (
                        <span className="text-xs font-semibold text-sky-700">
                          Zalo: {i.zaloName}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 text-xs font-semibold text-slate-700">
                      {i.interestLabel || INQUIRY_INTEREST_LABELS[i.interestType]}
                      {i.quotedPrice ? (
                        <span className="font-extrabold text-sky-700">
                          {' '}
                          • Báo giá {formatMoney(i.quotedPrice)}
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-slate-500">
                      <span>Liên hệ: {formatDateVN(i.lastContactDate)}</span>
                      {ev.computedNextDate && (
                        <span>
                          • {ev.effectiveStatus === 'da_nhac_2' ? 'Tự đóng' : 'Nhắc kế'}:{' '}
                          {formatDateVN(ev.computedNextDate)}
                        </span>
                      )}
                      {locText && <span>• {locText}</span>}
                      <span>• {sourceText}</span>
                    </div>

                    {i.notes && (
                      <p className="mt-1 rounded-xl bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                        {i.notes}
                      </p>
                    )}

                    {ev.effectiveStatus === 'tu_choi' && i.rejectReason && (
                      <p className="mt-1 text-xs font-bold text-rose-700">
                        Lý do: {INQUIRY_REJECT_REASON_LABELS[i.rejectReason]}
                        {i.rejectNote ? ` — ${i.rejectNote}` : ''}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setModalState({ mode: 'edit', initial: i })}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 active:bg-slate-100"
                    aria-label="Sửa"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                </div>

                {/* Hành động theo trạng thái */}
                {ev.isActive ? (
                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => handleOpenRemindMessage(ev)}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-2 text-xs font-extrabold text-white active:bg-sky-700"
                    >
                      <MessageCircle className="h-4 w-4" />
                      {ev.nextRemindStep ? `Nhắn nhắc ${ev.nextRemindStep}/2` : 'Nhắn Zalo'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await markInquiryRepliedInDb(i.id);
                        onNotify(`Đã ghi nhận ${i.customerName} trả lời — đặt lại lịch nhắc từ hôm nay!`);
                      }}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
                    >
                      <UserCheck className="h-4 w-4" />
                      Khách đã trả lời
                    </button>
                    <button
                      type="button"
                      onClick={() => handleConvertInquiry(i)}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 text-xs font-extrabold text-white active:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Chốt → Tạo việc
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRejectTarget(i);
                        setRejectReason('gia_cao');
                        setRejectNote('');
                      }}
                      className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2 text-xs font-extrabold text-rose-700 active:bg-rose-100"
                    >
                      <XCircle className="h-4 w-4" />
                      Từ chối
                    </button>
                  </div>
                ) : ev.effectiveStatus === 'khong_tiem_nang' || ev.effectiveStatus === 'tu_choi' ? (
                  <div className="space-y-1.5 pt-0.5">
                    {ev.effectiveStatus === 'khong_tiem_nang' && (
                      <p className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600">
                        Đang ở Không tiềm năng (đã khóa nút Nhắn) — bấm "Đưa lại vào danh sách" để nhắn lại.
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await reopenInquiryInDb(i.id);
                          onNotify(`Đã đưa ${i.customerName} trở lại danh sách theo dõi!`);
                        }}
                        className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2 text-xs font-extrabold text-sky-800 active:bg-sky-100"
                      >
                        <RotateCcw className="h-4 w-4" />
                        Đưa lại vào danh sách
                      </button>
                      <button
                        type="button"
                        onClick={() => handleConvertInquiry(i)}
                        className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 text-xs font-extrabold text-white active:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Chốt → Tạo việc
                      </button>
                    </div>
                  </div>
                ) : i.convertedApartmentId ? (
                  <button
                    type="button"
                    onClick={() => onOpenApartment(i.convertedApartmentId!)}
                    className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-extrabold text-emerald-800"
                  >
                    Mở căn hộ đã chốt
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Modal nhập nhanh / sửa khách hỏi giá */}
      {modalState && (
        <InquiryQuickFormModal
          initial={modalState.initial}
          seed={modalState.seed}
          onClose={() => setModalState(null)}
          onSaved={(saved) => {
            setModalState(null);
            onNotify(
              modalState.mode === 'edit'
                ? `Đã cập nhật khách hỏi giá ${saved.customerName}.`
                : `Đã thêm ${saved.customerName} vào Sổ khách hỏi giá (nhắc kế ${formatDateVN(saved.nextFollowUpDate)}).`
            );
          }}
          onOpenExistingInquiry={(existing) => {
            setModalState({ mode: 'edit', initial: existing });
          }}
          onOpenApartment={onOpenApartment}
          onNotify={onNotify}
        />
      )}

      {/* Modal chọn lý do Từ chối */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="w-full max-w-md rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">
                Lý do từ chối • {rejectTarget.customerName}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {REJECT_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRejectReason(r)}
                  className={`min-h-11 rounded-xl border px-3 text-xs font-extrabold ${
                    rejectReason === r
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  {INQUIRY_REJECT_REASON_LABELS[r]}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Ghi chú thêm (không bắt buộc)..."
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
            <button
              type="button"
              onClick={() => void handleConfirmReject()}
              className="flex h-12 w-full items-center justify-center rounded-2xl bg-rose-600 text-sm font-extrabold text-white active:bg-rose-700"
            >
              Xác nhận Từ chối
            </button>
          </div>
        </div>
      )}

      {/* Nhắn 2 chạm: gửi qua Zalo tự ghi Đã nhắc lần N + cộng giới hạn tin/ngày + hỏi "Khách đã trả lời" khi quay lại */}
      {messageTarget && (() => {
        const inq = messageTarget.ev.inquiry;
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
        return (
          <MessageSheet
            contact={syntheticContact}
            titleSubtitle={`Khách hỏi giá • ${INQUIRY_STATUS_LABELS[inq.status]}`}
            initialMessage={messageTarget.message}
            templates={templates}
            packages={packages}
            materials={materials}
            onMessageDispatched={async () => {
              const res = await markInquiryRemindedInDb(inq.id, { recordBatch: false });
              setWaitingReturnFromZalo(res.updated ?? inq);
              onNotify(
                `Đã ghi nhận nhắc lần ${res.updated?.remindCount ?? inq.remindCount}/2 (hôm nay ${res.batchSentToday}/${res.batchLimit} tin).`
              );
            }}
            onClose={() => setMessageTarget(null)}
            onNotify={onNotify}
          />
        );
      })()}
    </div>
  );
}
