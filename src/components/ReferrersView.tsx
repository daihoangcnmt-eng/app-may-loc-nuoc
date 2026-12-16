import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Coins,
  Copy,
  FileText,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
  Undo2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Job, Referrer } from '../types/models';
import {
  formatDateVN,
  formatMoney,
  STATUS_LABELS,
  todayISO,
} from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import {
  payAllCommissionsForReferrer,
  saveReferrerRecord,
  setJobCommissionStatus,
  softDeleteReferrer,
} from '../utils/referrerActions';
import { getJobStatsDate, summarizeReferrers } from '../utils/statsEngine';
import { buildReferrerCommissionStatement } from '../utils/commissionStatement';
import {
  getEffectiveNoPhoneMethod,
  getEffectiveWithPhoneMethod,
  launchZaloUrl,
  normalizePhoneVN,
} from '../utils/zalo';
import type { QuickJobPrefill } from './TodayView';

interface ReferrersViewProps {
  onBack: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onNotify: (msg: string) => void;
}

type RefFilter = 'all' | 'unpaid' | 'paid';

export function ReferrersView({
  onBack,
  onOpenQuickJob,
  onNotify,
}: ReferrersViewProps) {
  const referrers =
    useLiveQuery(() => db.referrers.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs =
    useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const [selectedRefId, setSelectedRefId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RefFilter>('all');

  // Modal thêm / sửa người giới thiệu
  const [editingRef, setEditingRef] = useState<{
    id?: string;
    name: string;
    phone: string;
    zaloName: string;
    customCommissionType: 'default' | 'fixed' | 'percent';
    customCommissionValue: string;
    notes: string;
  } | null>(null);

  // Modal đánh dấu đã trả (1 việc hoặc Trả hết) có chọn ngày trả
  const [payModal, setPayModal] = useState<{
    mode: 'single' | 'all';
    jobId?: string;
    referrerId: string;
    referrerName: string;
    amount: number;
    jobCount: number;
    paidDate: string;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [statementModal, setStatementModal] = useState<{
    referrer: Referrer;
    monthKey: string; // 'YYYY-MM' hoặc 'all'
    includeCollectedAmount: boolean;
  } | null>(null);

  const overview = useMemo(
    () => summarizeReferrers({ referrers, jobs, apartments, contacts }),
    [referrers, jobs, apartments, contacts]
  );

  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);

  const filteredSummaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digitsQ = q.replace(/\D/g, '');
    return overview.summaries.filter((s) => {
      if (filter === 'unpaid' && s.unpaidCommission <= 0) return false;
      if (filter === 'paid' && s.unpaidCommission > 0) return false;
      if (!q) return true;
      return (
        s.referrer.name.toLowerCase().includes(q) ||
        (s.referrer.zaloName?.toLowerCase().includes(q) ?? false) ||
        (digitsQ && (s.referrer.phone?.includes(digitsQ) ?? false)) ||
        (s.referrer.notes?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [overview.summaries, search, filter]);

  const selectedSummary = useMemo(
    () => overview.summaries.find((s) => s.referrer.id === selectedRefId) ?? null,
    [overview.summaries, selectedRefId]
  );

  function formatCommissionRateLabel(ref: Referrer): string {
    if (ref.customCommissionType === 'fixed' && ref.customCommissionValue != null) {
      return `Riêng: ${formatMoney(ref.customCommissionValue)}/việc`;
    }
    if (ref.customCommissionType === 'percent' && ref.customCommissionValue != null) {
      return `Riêng: ${ref.customCommissionValue}% giá thu`;
    }
    return settings.commissionMode === 'percent'
      ? `Mặc định: ${settings.commissionPercentDefault}% giá thu`
      : `Mặc định: ${formatMoney(settings.commissionFixedDefault)}/việc`;
  }

  function openNewModal() {
    setEditingRef({
      name: '',
      phone: '',
      zaloName: '',
      customCommissionType: 'default',
      customCommissionValue: '',
      notes: '',
    });
  }

  function openEditModal(ref: Referrer) {
    setEditingRef({
      id: ref.id,
      name: ref.name,
      phone: ref.phone ?? '',
      zaloName: ref.zaloName ?? '',
      customCommissionType: ref.customCommissionType ?? 'default',
      customCommissionValue:
        ref.customCommissionValue != null ? String(ref.customCommissionValue) : '',
      notes: ref.notes ?? '',
    });
  }

  async function handleSaveReferrer(e: React.FormEvent) {
    e.preventDefault();
    if (!editingRef || busy) return;
    if (!editingRef.name.trim()) {
      onNotify('Hãy nhập tên người giới thiệu.');
      return;
    }

    const customVal = Number(editingRef.customCommissionValue.replace(/[^\d.]/g, ''));
    const effectiveType =
      editingRef.customCommissionType !== 'default' &&
      (!editingRef.customCommissionValue.trim() || !Number.isFinite(customVal))
        ? 'default'
        : editingRef.customCommissionType;

    setBusy(true);
    try {
      const saved = await saveReferrerRecord({
        id: editingRef.id,
        name: editingRef.name,
        phone: editingRef.phone,
        zaloName: editingRef.zaloName,
        customCommissionType: effectiveType,
        customCommissionValue: effectiveType === 'default' ? undefined : customVal,
        notes: editingRef.notes,
      });
      setEditingRef(null);
      if (!selectedRefId && !editingRef.id) {
        setSelectedRefId(saved.id);
      }
      onNotify(editingRef.id ? 'Đã cập nhật người giới thiệu!' : 'Đã thêm người giới thiệu mới!');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteReferrer(ref: Referrer, jobCount: number) {
    const step1 = window.confirm(
      `Bước 1/2: Xóa "${ref.name}" khỏi danh bạ người giới thiệu?${jobCount > 0 ? ` (${jobCount} việc cũ vẫn giữ nguyên số liệu lịch sử).` : ''}`
    );
    if (!step1) return;
    const step2 = window.confirm(`Bước 2/2: Xác nhận xóa "${ref.name}"?`);
    if (!step2) return;

    await softDeleteReferrer(ref.id);
    setSelectedRefId(null);
    onNotify(`Đã xóa "${ref.name}" khỏi danh bạ.`);
  }

  async function handleOpenZalo(ref: Referrer) {
    const phone = normalizePhoneVN(ref.phone);
    if (phone) {
      const method = getEffectiveWithPhoneMethod(settings);
      launchZaloUrl(method, phone, { fallbackToD: method === 'C' });
      onNotify(`Đang mở chat Zalo (${phone})...`);
      return;
    }
    const kw = (ref.zaloName || ref.name || '').trim();
    if (kw) {
      await copyToClipboard(kw);
      onNotify(`Đã chép "${kw}" — dán vào ô tìm kiếm Zalo`);
    }
    const method = getEffectiveNoPhoneMethod(settings);
    launchZaloUrl(method);
  }

  async function handleConfirmPayModal() {
    if (!payModal || busy) return;
    setBusy(true);
    try {
      if (payModal.mode === 'all') {
        const count = await payAllCommissionsForReferrer({
          referrerId: payModal.referrerId,
          paidDate: payModal.paidDate,
        });
        onNotify(`Đã đánh dấu trả hết ${count} việc cho ${payModal.referrerName}!`);
      } else if (payModal.jobId) {
        await setJobCommissionStatus({
          jobId: payModal.jobId,
          status: 'da_tra',
          paidDate: payModal.paidDate,
        });
        onNotify(`Đã đánh dấu Đã trả hoa hồng (${formatDateVN(payModal.paidDate)}).`);
      }
      setPayModal(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkUnpaid(job: Job) {
    const ok = window.confirm('Chuyển hoa hồng việc này về trạng thái "Chưa trả"?');
    if (!ok) return;
    await setJobCommissionStatus({ jobId: job.id, status: 'chua_tra' });
    onNotify('Đã chuyển hoa hồng về "Chưa trả".');
  }

  const defaultRateText =
    settings.commissionMode === 'percent'
      ? `${settings.commissionPercentDefault}% giá thu`
      : `${formatMoney(settings.commissionFixedDefault)}/việc`;

  // =========================================================================
  // GIAO DIỆN CHI TIẾT 1 NGƯỜI GIỚI THIỆU
  // =========================================================================
  if (selectedSummary) {
    const { referrer } = selectedSummary;
    const cleanPhone = normalizePhoneVN(referrer.phone);

    return (
      <div className="space-y-4 pb-8">
        {/* Thanh trên cùng */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSelectedRefId(null)}
            className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            Danh bạ
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => openEditModal(referrer)}
              className="flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 active:bg-slate-50"
            >
              <Pencil className="h-3.5 w-3.5" />
              Sửa
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteReferrer(referrer, selectedSummary.jobs.length)}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 active:bg-rose-100"
              aria-label="Xóa người giới thiệu"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Thẻ hồ sơ & Nút Gọi / Mở Zalo */}
        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
          <div>
            <h2 className="text-xl font-extrabold text-slate-900">{referrer.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
              <span className="rounded-lg bg-sky-50 px-2 py-0.5 font-bold text-sky-800">
                {formatCommissionRateLabel(referrer)}
              </span>
              {cleanPhone && <span className="font-semibold text-slate-700">SĐT: {cleanPhone}</span>}
              {referrer.zaloName && (
                <span className="text-slate-500">• Zalo: {referrer.zaloName}</span>
              )}
            </div>
            {referrer.notes && (
              <p className="mt-2 rounded-xl bg-slate-50 p-2.5 text-xs text-slate-600">
                {referrer.notes}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleOpenZalo(referrer)}
              className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-xs active:bg-sky-700"
            >
              <MessageCircle className="h-4 w-4" />
              Mở Zalo
            </button>
            {cleanPhone ? (
              <a
                href={`tel:${cleanPhone}`}
                className="flex h-12 items-center justify-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 text-sm font-extrabold text-emerald-800 active:bg-emerald-100"
              >
                <Phone className="h-4 w-4" />
                Gọi điện
              </a>
            ) : (
              <button
                type="button"
                onClick={() => openEditModal(referrer)}
                className="flex h-12 items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-500"
              >
                <Phone className="h-4 w-4" />
                Thêm SĐT
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              setStatementModal({
                referrer,
                monthKey: todayISO().slice(0, 7),
                includeCollectedAmount: false,
              })
            }
            className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl border border-indigo-200 bg-indigo-50 text-xs font-extrabold text-indigo-800 active:bg-indigo-100"
          >
            <FileText className="h-4 w-4" />
            Gửi đối soát hoa hồng tháng qua Zalo
          </button>

          {statementModal && statementModal.referrer.id === referrer.id && (() => {
            const st = buildReferrerCommissionStatement({
              referrer: statementModal.referrer,
              jobs,
              apartments,
              contacts,
              monthKey: statementModal.monthKey,
              includeCollectedAmount: statementModal.includeCollectedAmount,
              businessProfile: settings.businessProfile,
            });
            return (
              <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center">
                <div className="w-full max-w-md rounded-3xl bg-white p-4 shadow-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-extrabold text-slate-900">
                      Đối soát hoa hồng — {referrer.name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setStatementModal(null)}
                      className="rounded-xl bg-slate-100 p-1.5 text-slate-500"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setStatementModal({ ...statementModal, monthKey: 'all' })
                      }
                      className={`rounded-xl px-3 py-1.5 text-xs font-extrabold ${
                        statementModal.monthKey === 'all'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      Tất cả các kỳ
                    </button>
                    <input
                      type="month"
                      value={
                        statementModal.monthKey === 'all'
                          ? todayISO().slice(0, 7)
                          : statementModal.monthKey
                      }
                      onChange={(e) =>
                        setStatementModal({
                          ...statementModal,
                          monthKey: e.target.value || 'all',
                        })
                      }
                      className="h-9 flex-1 rounded-xl border border-slate-300 px-2.5 text-xs font-bold"
                    />
                  </div>
                  <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
                    <div>
                      <div>Hiện tiền thu từng việc</div>
                      <div className="text-[10px] font-normal text-slate-500">
                        Mặc định TẮT để không lộ số tiền khách trả
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={statementModal.includeCollectedAmount}
                      onChange={(e) =>
                        setStatementModal({
                          ...statementModal,
                          includeCollectedAmount: e.target.checked,
                        })
                      }
                      className="h-5 w-5 accent-indigo-600"
                    />
                  </label>
                  {st.hasBackfillWarning && (
                    <div className="rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900">
                      Lưu ý: Có {st.backfillJobCount} việc Nhập bù cũ trong kỳ này — hãy kiểm tra xem đã trả hoa hồng trước đó chưa rồi mới gửi đối soát!
                    </div>
                  )}
                  <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-800">
                    {st.messageText}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(st.messageText);
                        onNotify('Đã chép bảng đối soát hoa hồng!');
                      }}
                      className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white text-xs font-extrabold text-slate-700"
                    >
                      <Copy className="h-4 w-4" />
                      Chép tin
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(st.messageText);
                        setStatementModal(null);
                        await handleOpenZalo(referrer);
                      }}
                      className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                    >
                      <MessageCircle className="h-4 w-4" />
                      Chép & Mở Zalo
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </section>

        {/* Bảng tổng hợp số liệu */}
        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-2xl bg-slate-50 p-3">
              <div className="text-[11px] font-semibold text-slate-500">Tổng khách giới thiệu</div>
              <div className="mt-0.5 text-xl font-black text-slate-900">
                {selectedSummary.customerCount}{' '}
                <span className="text-xs font-semibold text-slate-500">
                  ({selectedSummary.doneJobs.length} việc xong)
                </span>
              </div>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3">
              <div className="text-[11px] font-semibold text-slate-500">Doanh thu mang lại</div>
              <div className="mt-0.5 text-xl font-black text-sky-700">
                {formatMoney(selectedSummary.revenueBrought)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl border border-slate-200 bg-white p-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-500">Tổng hoa hồng</div>
              <div className="mt-0.5 text-sm font-extrabold text-slate-900">
                {formatMoney(selectedSummary.totalCommission)}
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-2.5">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Đã trả</div>
              <div className="mt-0.5 text-sm font-extrabold text-emerald-800">
                {formatMoney(selectedSummary.paidCommission)}
              </div>
            </div>
            <div
              className={`rounded-2xl border p-2.5 ${
                selectedSummary.unpaidCommission > 0
                  ? 'border-rose-300 bg-rose-50'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div
                className={`text-[10px] font-bold uppercase ${
                  selectedSummary.unpaidCommission > 0 ? 'text-rose-700' : 'text-slate-500'
                }`}
              >
                Còn nợ
              </div>
              <div
                className={`mt-0.5 text-sm font-extrabold ${
                  selectedSummary.unpaidCommission > 0 ? 'text-rose-700' : 'text-slate-600'
                }`}
              >
                {formatMoney(selectedSummary.unpaidCommission)}
              </div>
            </div>
          </div>

          {selectedSummary.unpaidCommission > 0 && (
            <button
              type="button"
              onClick={() =>
                setPayModal({
                  mode: 'all',
                  referrerId: referrer.id,
                  referrerName: referrer.name,
                  amount: selectedSummary.unpaidCommission,
                  jobCount: selectedSummary.unpaidJobs.length,
                  paidDate: todayISO(),
                })
              }
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white shadow-sm active:bg-emerald-700"
            >
              <CheckCircle2 className="h-5 w-5" />
              Trả hết {formatMoney(selectedSummary.unpaidCommission)} ({selectedSummary.unpaidJobs.length} việc)
            </button>
          )}
        </section>

        {/* Danh sách việc đã giới thiệu */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-sm font-extrabold uppercase tracking-wide text-slate-700">
              Danh sách việc đã giới thiệu ({selectedSummary.jobs.length})
            </h3>
          </div>

          {selectedSummary.jobs.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              Chưa có công việc nào gắn với {referrer.name}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {selectedSummary.jobs.map((job) => {
                const apt = aptById.get(job.apartmentId);
                const ct = contactById.get(job.contactId);
                const aptLabel =
                  apt?.normalizedUnitCode ||
                  apt?.unitCode ||
                  apt?.detailAddress ||
                  apt?.project ||
                  'Căn hộ';
                const hasComm = (job.commissionAmount || 0) > 0 && job.status !== 'huy';
                const isDoneJob = job.status === 'da_xong';
                const isPaid = job.commissionStatus === 'da_tra';

                return (
                  <div
                    key={job.id}
                    className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenQuickJob({ jobId: job.id })}
                      className="w-full text-left"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900">
                              {aptLabel}
                            </span>
                            {apt?.project && aptLabel !== apt.project && (
                              <span className="text-xs text-slate-500">{apt.project}</span>
                            )}
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                              {STATUS_LABELS[job.status]}
                            </span>
                          </div>
                          <div className="mt-1 text-sm font-bold text-slate-900">
                            {ct?.name || 'Khách hàng'}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            Ngày: {formatDateVN(getJobStatsDate(job))} • Thu:{' '}
                            <strong className="text-slate-800">
                              {formatMoney(job.collectedAmount)}
                            </strong>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          <div className="text-xs text-slate-500">
                            {isDoneJob ? 'Hoa hồng' : 'HH dự kiến'}
                          </div>
                          <div className="text-base font-black text-amber-700">
                            {formatMoney(job.commissionAmount)}
                          </div>
                        </div>
                      </div>
                    </button>

                    {hasComm && (
                      <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                        {isPaid ? (
                          <>
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-extrabold text-emerald-800">
                              <Check className="h-3.5 w-3.5" />
                              Đã trả
                              {job.commissionPaidDate
                                ? ` (${formatDateVN(job.commissionPaidDate)})`
                                : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleMarkUnpaid(job)}
                              className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold text-slate-600 active:bg-slate-100"
                            >
                              <Undo2 className="h-3.5 w-3.5" />
                              Đổi Chưa trả
                            </button>
                          </>
                        ) : !isDoneJob ? (
                          <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-extrabold text-amber-900">
                            Dự kiến — chỉ tính nợ khi Đã xong
                          </span>
                        ) : (
                          <>
                            <span className="inline-flex items-center rounded-full bg-rose-100 px-2.5 py-1 text-xs font-extrabold text-rose-800">
                              Chưa trả
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setPayModal({
                                  mode: 'single',
                                  jobId: job.id,
                                  referrerId: referrer.id,
                                  referrerName: referrer.name,
                                  amount: job.commissionAmount,
                                  jobCount: 1,
                                  paidDate: todayISO(),
                                })
                              }
                              className="inline-flex h-9 items-center gap-1 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white active:bg-emerald-700"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Đánh dấu Đã trả
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Modal xác nhận ngày trả hoa hồng */}
        {payModal && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center">
            <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900">
                  {payModal.mode === 'all'
                    ? `Xác nhận trả hết hoa hồng`
                    : 'Đánh dấu Đã trả hoa hồng'}
                </h3>
                <button
                  type="button"
                  onClick={() => setPayModal(null)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="rounded-2xl bg-emerald-50 p-3.5 text-sm text-emerald-950 space-y-1">
                <div>
                  Người giới thiệu: <strong>{payModal.referrerName}</strong>
                </div>
                <div>
                  Số tiền trả:{' '}
                  <strong className="text-base text-emerald-800">
                    {formatMoney(payModal.amount)}
                  </strong>{' '}
                  ({payModal.jobCount} việc)
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Ngày trả hoa hồng</label>
                <input
                  type="date"
                  value={payModal.paidDate}
                  onChange={(e) => setPayModal({ ...payModal, paidDate: e.target.value })}
                  className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-sm font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPayModal(null)}
                  className="h-12 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmPayModal()}
                  className="h-12 rounded-xl bg-emerald-600 text-sm font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
                >
                  {busy ? 'Đang lưu...' : 'Xác nhận Đã trả'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Sửa người giới thiệu */}
        {editingRef && renderEditModal()}
      </div>
    );
  }

  function renderEditModal() {
    if (!editingRef) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center">
        <form
          onSubmit={handleSaveReferrer}
          className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-extrabold text-slate-900">
              {editingRef.id ? 'Sửa người giới thiệu' : 'Thêm người giới thiệu'}
            </h3>
            <button
              type="button"
              onClick={() => setEditingRef(null)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Tên người giới thiệu *</label>
            <input
              type="text"
              value={editingRef.name}
              onChange={(e) => setEditingRef({ ...editingRef, name: e.target.value })}
              placeholder="Ví dụ: Chị Uyên môi giới"
              className="h-12 w-full rounded-xl border border-slate-300 px-3.5 text-base font-bold"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Số điện thoại</label>
              <input
                type="tel"
                inputMode="tel"
                value={editingRef.phone}
                onChange={(e) => setEditingRef({ ...editingRef, phone: e.target.value })}
                placeholder="09..."
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Tên Zalo</label>
              <input
                type="text"
                value={editingRef.zaloName}
                onChange={(e) => setEditingRef({ ...editingRef, zaloName: e.target.value })}
                placeholder="Giống tên trên Zalo"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <label className="block text-xs font-extrabold text-slate-700">
              Mức hoa hồng riêng (để mặc định sẽ dùng {defaultRateText})
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { k: 'default', label: 'Mặc định' },
                  { k: 'fixed', label: 'Số tiền (đ)' },
                  { k: 'percent', label: 'Theo %' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.k}
                  type="button"
                  onClick={() =>
                    setEditingRef({ ...editingRef, customCommissionType: opt.k })
                  }
                  className={`h-10 rounded-xl text-xs font-bold ${
                    editingRef.customCommissionType === opt.k
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {editingRef.customCommissionType !== 'default' && (
              <input
                type="number"
                inputMode="numeric"
                value={editingRef.customCommissionValue}
                onChange={(e) =>
                  setEditingRef({ ...editingRef, customCommissionValue: e.target.value })
                }
                placeholder={
                  editingRef.customCommissionType === 'fixed'
                    ? 'Ví dụ: 50000 (để trống = dùng mặc định)'
                    : 'Ví dụ: 15 (% giá thu)'
                }
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-bold"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Ghi chú</label>
            <input
              type="text"
              value={editingRef.notes}
              onChange={(e) => setEditingRef({ ...editingRef, notes: e.target.value })}
              placeholder="Ví dụ: Sale tòa A2 Rivana, chuyển khoản cuối tháng..."
              className="h-11 w-full rounded-xl border border-slate-300 px-3.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
          >
            <CheckCircle2 className="h-5 w-5" />
            {busy ? 'Đang lưu...' : editingRef.id ? 'Lưu thay đổi' : 'Thêm vào danh bạ'}
          </button>
        </form>
      </div>
    );
  }

  // =========================================================================
  // DANH BẠ NGƯỜI GIỚI THIỆU & HOA HỒNG
  // =========================================================================
  return (
    <div className="space-y-4 pb-8">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <button
          type="button"
          onClick={openNewModal}
          className="flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
        >
          <UserPlus className="h-4 w-4" />
          Thêm người GT
        </button>
      </div>

      {/* Tổng quan Hoa hồng */}
      <section className="rounded-3xl bg-gradient-to-br from-amber-500 to-orange-600 p-4 text-white shadow-md space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Coins className="h-5 w-5" />
            <h2 className="text-base font-extrabold">Tổng hợp Hoa hồng</h2>
          </div>
          <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-xs font-bold">
            {overview.totalReferrers} người
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-2xl bg-white/15 p-2.5">
            <div className="text-[10px] font-semibold text-amber-100">Tổng hoa hồng</div>
            <div className="mt-0.5 text-sm font-black">{formatMoney(overview.totalCommission)}</div>
          </div>
          <div className="rounded-2xl bg-white/15 p-2.5">
            <div className="text-[10px] font-semibold text-amber-100">Đã trả</div>
            <div className="mt-0.5 text-sm font-black">{formatMoney(overview.totalPaid)}</div>
          </div>
          <div className="rounded-2xl bg-white p-2.5 text-rose-700">
            <div className="text-[10px] font-bold text-rose-600">Còn nợ</div>
            <div className="mt-0.5 text-sm font-black">{formatMoney(overview.totalUnpaid)}</div>
          </div>
        </div>

        <div className="text-[11px] text-amber-100">
          Mức mặc định (Cài đặt): <strong className="text-white">{defaultRateText}</strong> • Doanh thu mang lại:{' '}
          <strong className="text-white">{formatMoney(overview.totalRevenueBrought)}</strong>
        </div>
      </section>

      {/* Tìm kiếm & Lọc */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm tên, SĐT, tên Zalo người giới thiệu..."
            className="h-11 w-full rounded-2xl border border-slate-200 bg-white pl-10 pr-3 text-sm focus:border-sky-500 focus:outline-none"
          />
        </div>

        <div className="flex gap-1.5">
          {(
            [
              { k: 'all', label: `Tất cả (${overview.summaries.length})` },
              {
                k: 'unpaid',
                label: `Còn nợ (${overview.summaries.filter((s) => s.unpaidCommission > 0).length})`,
              },
              {
                k: 'paid',
                label: `Đã trả đủ (${overview.summaries.filter((s) => s.unpaidCommission === 0).length})`,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.k}
              type="button"
              onClick={() => setFilter(f.k)}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${
                filter === f.k
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Danh sách Người giới thiệu */}
      {filteredSummaries.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2">
          <Users className="mx-auto h-8 w-8 text-slate-300" />
          <div className="text-sm font-bold text-slate-700">Chưa có người giới thiệu nào</div>
          <p className="text-xs text-slate-500">
            Bấm "+ Thêm người GT" hoặc gắn người giới thiệu trực tiếp khi tạo công việc.
          </p>
          <button
            type="button"
            onClick={openNewModal}
            className="mt-1 inline-flex h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white"
          >
            <Plus className="h-4 w-4" />
            Thêm người giới thiệu
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredSummaries.map((item) => (
            <button
              key={item.referrer.id}
              type="button"
              onClick={() => setSelectedRefId(item.referrer.id)}
              className="w-full rounded-3xl border border-slate-200 bg-white p-4 text-left shadow-xs active:bg-slate-50 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-base font-extrabold text-slate-900">
                      {item.referrer.name}
                    </span>
                    {item.unpaidCommission > 0 ? (
                      <span className="shrink-0 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-extrabold text-rose-700">
                        Nợ {formatMoney(item.unpaidCommission)}
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                        Đã trả đủ ✓
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {formatCommissionRateLabel(item.referrer)}
                    {item.referrer.phone ? ` • ${item.referrer.phone}` : ''}
                  </div>
                </div>
                <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-slate-400" />
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-2xl bg-slate-50 p-2.5 text-center text-xs">
                <div>
                  <div className="text-[10px] text-slate-500">Khách / Việc</div>
                  <div className="font-extrabold text-slate-900">
                    {item.customerCount} / {item.doneJobs.length}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Doanh thu</div>
                  <div className="font-extrabold text-sky-700">
                    {formatMoney(item.revenueBrought)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tổng HH</div>
                  <div className="font-extrabold text-amber-700">
                    {formatMoney(item.totalCommission)}
                  </div>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {editingRef && renderEditModal()}
    </div>
  );
}
