import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Building2,
  ChevronRight,
  Clock,
  Droplets,
  Plus,
  Search,
  SlidersHorizontal,
  UserCheck,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { ContactRole, CustomerTag, Job, Machine } from '../types/models';
import {
  CUSTOMER_TAG_COLORS,
  CUSTOMER_TAG_LABELS,
  evaluateApartmentTags,
  selectCardDisplayTags,
} from '../utils/customerTagEngine';
import {
  apartmentHasReferrer,
  evaluateApartmentCores,
  getApartmentLastDoneSortKey,
  matchesApartmentSearch,
  resolveApartmentContactBundle,
} from '../utils/apartmentActions';
import {
  countActiveApartmentFilters,
  getFilterableCustomerTags,
  hasAnyApartmentFilter,
  resetApartmentFilters,
  resolveApartmentCardTitle,
  type ApartmentSortMode,
} from '../utils/apartmentListHelper';
import type { DueBucket } from '../utils/dueEngine';
import { formatDateVN, ROLE_LABELS, todayISO } from '../utils/format';
import { ApartmentFormModal } from './ApartmentFormModal';

interface ApartmentsViewProps {
  initialRoleFilter?: 'all' | ContactRole;
  onSelectApartment: (apartmentId: string) => void;
  onQuickAddInquiry?: () => void;
  onNotify: (msg: string) => void;
}

const BUCKET_STYLES: Record<DueBucket, string> = {
  qua_han: 'border-rose-200 bg-rose-50 text-rose-800',
  trong_7_ngay: 'border-amber-200 bg-amber-50 text-amber-900',
  trong_30_ngay: 'border-sky-200 bg-sky-50 text-sky-800',
  chua_den_han: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  thieu_moc: 'border-slate-200 bg-slate-100 text-slate-600',
};

const BUCKET_DOT: Record<DueBucket, string> = {
  qua_han: 'bg-rose-500',
  trong_7_ngay: 'bg-amber-500',
  trong_30_ngay: 'bg-sky-500',
  chua_den_han: 'bg-emerald-500',
  thieu_moc: 'bg-slate-400',
};

const ROLE_BADGE_STYLES: Record<'chu_nha' | 'khach_thue', string> = {
  chu_nha: 'bg-sky-100 text-sky-800',
  khach_thue: 'bg-violet-100 text-violet-800',
};

const BUCKET_SORT_ORDER: Record<DueBucket, number> = {
  qua_han: 0,
  trong_7_ngay: 1,
  trong_30_ngay: 2,
  chua_den_han: 3,
  thieu_moc: 4,
};

export function ApartmentsView({
  initialRoleFilter = 'all',
  onSelectApartment,
  onQuickAddInquiry,
  onNotify,
}: ApartmentsViewProps) {
  const apartments =
    useLiveQuery(() => db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machines =
    useLiveQuery(() => db.machines.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const jobs =
    useLiveQuery(() => db.jobs.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const reminderCycles =
    useLiveQuery(() => db.reminderCycles.toArray().then((l) => l.filter((x) => !x.deleted)), []) ??
    [];
  const referrers =
    useLiveQuery(() => db.referrers.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<ApartmentSortMode>('due_priority');
  const [roleFilter, setRoleFilter] = useState<'all' | ContactRole>(initialRoleFilter);
  const [tagFilter, setTagFilter] = useState<'all' | CustomerTag>('all');
  const [onlyDue, setOnlyDue] = useState(false);
  const [onlyReferrer, setOnlyReferrer] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(30);
  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);

  const today = todayISO();

  const enrichedList = useMemo(() => {
    const contactById = new Map(contacts.map((c) => [c.id, c]));
    const cycleById = new Map(reminderCycles.map((rc) => [rc.id, rc]));
    const machinesByApt = new Map<string, Machine[]>();
    const jobsByMachine = new Map<string, Job[]>();
    const jobsByApt = new Map<string, Job[]>();

    for (const m of machines) {
      const list = machinesByApt.get(m.apartmentId) ?? [];
      list.push(m);
      machinesByApt.set(m.apartmentId, list);
    }
    for (const j of jobs) {
      if (j.machineId) {
        const ml = jobsByMachine.get(j.machineId) ?? [];
        ml.push(j);
        jobsByMachine.set(j.machineId, ml);
      }
      const al = jobsByApt.get(j.apartmentId) ?? [];
      al.push(j);
      jobsByApt.set(j.apartmentId, al);
    }

    return apartments
      .map((apt) => {
        const aptMachines = machinesByApt.get(apt.id) ?? [];
        const aptJobs = jobsByApt.get(apt.id) ?? [];
        const contactBundle = resolveApartmentContactBundle(apt, contactById, aptJobs);
        const coreSummary = evaluateApartmentCores({
          machines: aptMachines,
          jobsByMachine,
          cycleById,
          settings,
          today,
        });
        const hasRef = apartmentHasReferrer(apt, contactBundle.allRelatedContacts, aptJobs);
        const tagEval = evaluateApartmentTags({
          apartment: apt,
          allApartments: apartments,
          machines,
          contacts,
          jobs,
          referrers,
          settings,
          todayISO: today,
        });

        const lastDoneSortKey = getApartmentLastDoneSortKey(aptJobs);

        return {
          apartment: apt,
          machineCount: aptMachines.length,
          jobCount: aptJobs.length,
          ...contactBundle,
          coreSummary,
          hasReferrer: hasRef,
          tags: tagEval.effectiveTags,
          lastDoneSortKey,
        };
      })
      .sort((a, b) => {
        if (sortMode === 'recent_done') {
          if (a.lastDoneSortKey !== b.lastDoneSortKey) {
            return b.lastDoneSortKey.localeCompare(a.lastDoneSortKey);
          }
          return (a.apartment.normalizedUnitCode || a.apartment.detailAddress || '').localeCompare(
            b.apartment.normalizedUnitCode || b.apartment.detailAddress || ''
          );
        }
        const bo =
          BUCKET_SORT_ORDER[a.coreSummary.worstBucket] -
          BUCKET_SORT_ORDER[b.coreSummary.worstBucket];
        if (bo !== 0) return bo;
        const da = a.coreSummary.mostUrgentEval?.daysUntilDue ?? 99999;
        const dbDays = b.coreSummary.mostUrgentEval?.daysUntilDue ?? 99999;
        if (da !== dbDays) return da - dbDays;
        return (a.apartment.normalizedUnitCode || a.apartment.detailAddress || '').localeCompare(
          b.apartment.normalizedUnitCode || b.apartment.detailAddress || ''
        );
      });
  }, [apartments, machines, contacts, jobs, reminderCycles, referrers, settings, today, sortMode]);

  const counts = useMemo(() => {
    let due = 0;
    let owner = 0;
    let tenant = 0;
    let unknown = 0;
    let referrer = 0;
    for (const row of enrichedList) {
      if (row.coreSummary.isDue) due++;
      if (row.effectiveRole === 'chu_nha') owner++;
      else if (row.effectiveRole === 'khach_thue') tenant++;
      else unknown++;
      if (row.hasReferrer) referrer++;
    }
    return { total: enrichedList.length, due, owner, tenant, unknown, referrer };
  }, [enrichedList]);

  const filterableTags = useMemo(
    () =>
      getFilterableCustomerTags({
        allRowTags: enrichedList.map((r) => r.tags),
        showPrivateTags: Boolean(settings.showPrivateTagsDefault),
      }),
    [enrichedList, settings.showPrivateTagsDefault]
  );

  const filtered = useMemo(() => {
    return enrichedList.filter((row) => {
      if (roleFilter !== 'all' && row.effectiveRole !== roleFilter) return false;
      if (tagFilter !== 'all' && !row.tags.includes(tagFilter)) return false;
      if (onlyDue && !row.coreSummary.isDue) return false;
      if (onlyReferrer && !row.hasReferrer) return false;
      if (
        search.trim() &&
        !matchesApartmentSearch({
          apartment: row.apartment,
          contacts: row.allRelatedContacts,
          query: search,
        })
      ) {
        return false;
      }
      return true;
    });
  }, [enrichedList, roleFilter, tagFilter, onlyDue, onlyReferrer, search]);

  const displayed = filtered.slice(0, visibleLimit);
  const filterState = { search, sortMode, roleFilter, tagFilter, onlyDue, onlyReferrer };
  const activeFilterCount = countActiveApartmentFilters(filterState);
  const hasActiveFilter = hasAnyApartmentFilter(filterState);

  function resetAllFilters() {
    const next = resetApartmentFilters();
    setSearch(next.search);
    setSortMode(next.sortMode);
    setRoleFilter(next.roleFilter);
    setTagFilter('all');
    setOnlyDue(next.onlyDue);
    setOnlyReferrer(next.onlyReferrer);
    setVisibleLimit(30);
  }

  return (
    <div className="space-y-3 pb-6">
      {/* Bộ lọc 1 hàng: Ô tìm + nút "Lọc" + nút "+ Hỏi giá" + nút "+ Căn" */}
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleLimit(30);
            }}
            placeholder="Mã căn, tên, SĐT, Zalo..."
            className="h-11 w-full rounded-2xl border border-slate-300 bg-white pl-9 pr-8 text-sm font-medium text-slate-900 shadow-xs focus:border-sky-500 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 active:bg-slate-100"
              aria-label="Xóa từ khóa"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowFilterSheet(true)}
          className={`relative flex h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-2xl border px-3 text-xs font-extrabold shadow-xs ${
            activeFilterCount > 0
              ? 'border-sky-600 bg-sky-600 text-white'
              : 'border-slate-300 bg-white text-slate-700 active:bg-slate-50'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          Lọc
          {activeFilterCount > 0 && (
            <span className="rounded-full bg-white/25 px-1.5 text-[11px] font-black">
              {activeFilterCount}
            </span>
          )}
        </button>

        {onQuickAddInquiry && (
          <button
            type="button"
            onClick={onQuickAddInquiry}
            className="flex h-11 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-2xl bg-amber-500 px-2.5 text-xs font-extrabold text-white shadow-xs active:bg-amber-600"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            Hỏi giá
          </button>
        )}

        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="flex h-11 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-2xl bg-sky-600 px-2.5 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
          title="Thêm căn hộ mới"
        >
          <Plus className="h-4 w-4 shrink-0" />
          Căn
        </button>
      </div>

      {/* Chỉ hiện chip của các bộ lọc đang bật + nút Xóa lọc */}
      {hasActiveFilter && (
        <div className="flex flex-wrap items-center gap-1.5">
          {sortMode === 'recent_done' && (
            <button
              type="button"
              onClick={() => setSortMode('due_priority')}
              className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-100 px-2.5 text-xs font-bold text-emerald-900"
            >
              Làm gần đây nhất
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {roleFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setRoleFilter('all')}
              className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full bg-sky-100 px-2.5 text-xs font-bold text-sky-900"
            >
              {ROLE_LABELS[roleFilter]}
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {tagFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setTagFilter('all')}
              className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full bg-violet-100 px-2.5 text-xs font-bold text-violet-900"
            >
              {CUSTOMER_TAG_LABELS[tagFilter]}
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {onlyDue && (
            <button
              type="button"
              onClick={() => setOnlyDue(false)}
              className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full bg-rose-100 px-2.5 text-xs font-bold text-rose-800"
            >
              Đến hạn
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {onlyReferrer && (
            <button
              type="button"
              onClick={() => setOnlyReferrer(false)}
              className="inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-100 px-2.5 text-xs font-bold text-emerald-800"
            >
              Có NGT
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={resetAllFilters}
            className="min-h-9 whitespace-nowrap rounded-full px-2.5 text-xs font-extrabold text-slate-600 underline"
          >
            Xóa lọc
          </button>
        </div>
      )}

      {/* Dòng tổng số kết quả */}
      <div className="flex items-center justify-between px-1 text-xs font-semibold text-slate-500">
        <span>
          <strong className="text-slate-800">{filtered.length}</strong> / {counts.total} căn hộ
        </span>
        {filtered.length > 0 && <span>Chạm căn để xem chi tiết</span>}
      </div>

      {/* Danh sách căn hộ — Thẻ 3 dòng gọn gàng */}
      {displayed.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2.5 shadow-xs">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
            <Building2 className="h-6 w-6" />
          </div>
          <div className="text-base font-bold text-slate-800">
            {apartments.length === 0 ? 'Chưa có căn hộ nào' : 'Không tìm thấy căn hộ phù hợp'}
          </div>
          <p className="text-sm text-slate-500">
            {apartments.length === 0
              ? 'Bấm "+ Căn" ở góc trên hoặc nhập từ Excel trong tab Thêm.'
              : 'Thử gõ mã căn gọn hơn (ví dụ A22308) hoặc xóa bớt bộ lọc.'}
          </p>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex min-h-11 items-center rounded-xl bg-sky-600 px-4 text-sm font-extrabold text-white"
            >
              Xóa tất cả bộ lọc
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {displayed.map((row) => {
            const {
              apartment: apt,
              primaryContact,
              ownerContact,
              tenantContact,
              effectiveRole,
              coreSummary,
              machineCount,
              hasReferrer,
            } = row;
            const titleInfo = resolveApartmentCardTitle(apt, primaryContact);
            const cardTags = selectCardDisplayTags(
              row.tags,
              Boolean(settings.showPrivateTagsDefault)
            );
            const contactText = titleInfo.missingUnitCode
              ? apt.detailAddress &&
                apt.detailAddress.trim().toLowerCase() !== apt.project.trim().toLowerCase() &&
                apt.detailAddress.trim() !== titleInfo.title
                ? apt.detailAddress.trim()
                : ''
              : primaryContact?.name || 'Chưa có tên khách';
            const phoneOrZalo = primaryContact?.phone
              ? primaryContact.phone
              : primaryContact?.zaloName
                ? `Zalo: ${primaryContact.zaloName}`
                : '';
            const ownerNote =
              ownerContact && tenantContact && ownerContact.id !== tenantContact.id
                ? `Chủ: ${ownerContact.name}`
                : '';
            const line2Parts = [contactText, phoneOrZalo, ownerNote].filter(Boolean);

            return (
              <button
                key={apt.id}
                type="button"
                onClick={() => onSelectApartment(apt.id)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-3.5 py-3 text-left shadow-xs transition-colors active:bg-sky-50 space-y-1.5"
              >
                {/* DÒNG 1: [mã căn (hoặc tên + "Chưa có mã căn") · dự án · chủ/thuê] + huy hiệu nhỏ (không chip "Chưa rõ") */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                    <span className="truncate text-sm font-extrabold text-slate-900">
                      {titleInfo.title}
                    </span>
                    {titleInfo.missingUnitCode && (
                      <span className="shrink-0 whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                        Chưa có mã căn
                      </span>
                    )}
                    {apt.project && (
                      <span className="truncate text-xs font-semibold text-slate-500">
                        · {apt.project}
                      </span>
                    )}
                    {effectiveRole !== 'chua_ro' && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-bold ${ROLE_BADGE_STYLES[effectiveRole]}`}
                      >
                        {ROLE_LABELS[effectiveRole]}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {sortMode === 'recent_done' && row.lastDoneSortKey && (
                      <span className="whitespace-nowrap rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        Làm: {formatDateVN(row.lastDoneSortKey.slice(0, 10)).slice(0, 5)}
                      </span>
                    )}
                    {machineCount > 1 && (
                      <span className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">
                        <Droplets className="h-2.5 w-2.5" />
                        {machineCount} máy
                      </span>
                    )}
                    {hasReferrer && (
                      <span className="whitespace-nowrap rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                        Có NGT
                      </span>
                    )}
                    <ChevronRight className="h-4 w-4 text-slate-400" />
                  </div>
                </div>

                {/* DÒNG 2: tên khách + SĐT/Zalo (+ chủ nhà nếu thuê) */}
                <div className="truncate text-sm text-slate-600">
                  {line2Parts.length > 0 ? line2Parts.join(' · ') : 'Chưa lưu SĐT / Zalo'}
                </div>

                {/* DÒNG 3: hạn lõi gần nhất có màu (trái) + tối đa 2 nhãn 7A.2 (phải, không thêm dòng thứ 4) */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span
                    className={`inline-flex min-w-0 items-center gap-1.5 truncate rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      coreSummary.isLongOverdue
                        ? 'border-slate-200 bg-slate-100 text-slate-600'
                        : BUCKET_STYLES[coreSummary.worstBucket]
                    }`}
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        coreSummary.isLongOverdue
                          ? 'bg-slate-400'
                          : BUCKET_DOT[coreSummary.worstBucket]
                      }`}
                    />
                    <span className="truncate">
                      {coreSummary.isLongOverdue ? 'Lâu không liên lạc' : coreSummary.label}
                    </span>
                  </span>

                  {cardTags.length > 0 && (
                    <div className="flex shrink-0 items-center gap-1">
                      {cardTags.map((t) => (
                        <span
                          key={t}
                          className={`whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${CUSTOMER_TAG_COLORS[t]}`}
                        >
                          {CUSTOMER_TAG_LABELS[t]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>
            );
          })}

          {filtered.length > visibleLimit && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 30)}
              className="flex h-12 w-full items-center justify-center rounded-2xl border border-slate-200 bg-white text-sm font-bold text-sky-700 active:bg-slate-50"
            >
              Xem thêm ({filtered.length - visibleLimit} căn còn lại)
            </button>
          )}
        </div>
      )}

      {/* Bảng chọn "Lọc" (Bottom sheet): Sắp xếp, Chủ/Thuê, Nhãn, Hạn lõi, Người giới thiệu */}
      {showFilterSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3"
          onClick={() => setShowFilterSheet(false)}
        >
          <div
            className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-base font-extrabold text-slate-900">Lọc &amp; Sắp xếp căn hộ</h3>
              <button
                type="button"
                onClick={() => setShowFilterSheet(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* 1. Sắp xếp */}
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                Sắp xếp
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSortMode('due_priority');
                    setVisibleLimit(30);
                  }}
                  className={`min-h-11 whitespace-nowrap rounded-xl border px-3 text-xs font-extrabold ${
                    sortMode === 'due_priority'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Đến hạn trước
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSortMode('recent_done');
                    setVisibleLimit(30);
                  }}
                  className={`flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-3 text-xs font-extrabold ${
                    sortMode === 'recent_done'
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" />
                  Làm gần đây nhất
                </button>
              </div>
            </div>

            {/* 2. Chủ nhà / Khách thuê */}
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                Chủ nhà / Khách thuê
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { key: 'all', label: `Tất cả (${counts.total})` },
                    { key: 'chu_nha', label: `Chủ nhà (${counts.owner})` },
                    { key: 'khach_thue', label: `Khách thuê (${counts.tenant})` },
                    { key: 'chua_ro', label: `Chưa rõ (${counts.unknown})` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setRoleFilter(item.key);
                      setVisibleLimit(30);
                    }}
                    className={`min-h-11 whitespace-nowrap rounded-xl border px-3 text-xs font-bold ${
                      roleFilter === item.key
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 3. Nhãn (chỉ liệt kê nhãn có căn khớp; nhãn riêng tư theo Cài đặt) */}
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                Nhãn khách hàng
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setTagFilter('all');
                    setVisibleLimit(30);
                  }}
                  className={`min-h-11 whitespace-nowrap rounded-xl border px-3 text-xs font-bold ${
                    tagFilter === 'all'
                      ? 'border-slate-800 bg-slate-800 text-white'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Mọi nhãn
                </button>
                {filterableTags.map(({ tag, count }) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      setTagFilter((prev) => (prev === tag ? 'all' : tag));
                      setVisibleLimit(30);
                    }}
                    className={`min-h-11 whitespace-nowrap rounded-xl border px-3 text-xs font-bold ${
                      tagFilter === tag
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : CUSTOMER_TAG_COLORS[tag]
                    }`}
                  >
                    {CUSTOMER_TAG_LABELS[tag]} ({count})
                  </button>
                ))}
              </div>
            </div>

            {/* 4. Hạn lõi & 5. Người giới thiệu */}
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                Điều kiện thêm
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOnlyDue((v) => !v);
                    setVisibleLimit(30);
                  }}
                  className={`flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-bold ${
                    onlyDue
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  Đến hạn ({counts.due})
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlyReferrer((v) => !v);
                    setVisibleLimit(30);
                  }}
                  className={`flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-bold ${
                    onlyReferrer
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  Có NGT ({counts.referrer})
                </button>
              </div>
            </div>

            {/* Chân bảng lọc: Xóa lọc + Xem kết quả */}
            <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={resetAllFilters}
                className="min-h-11 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Xóa lọc
              </button>
              <button
                type="button"
                onClick={() => setShowFilterSheet(false)}
                className="min-h-11 rounded-xl bg-sky-600 text-sm font-extrabold text-white active:bg-sky-700"
              >
                Xem {filtered.length} căn
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddModal && (
        <ApartmentFormModal
          onClose={() => setShowAddModal(false)}
          onSaved={(newId) => {
            setShowAddModal(false);
            onSelectApartment(newId);
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
