import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Building2,
  ChevronRight,
  Clock,
  Droplets,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Tag,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { ContactRole, CustomerTag, Job, Machine } from '../types/models';
import { getAiAvailability, runCustomerTagBatchAI } from '../ai/aiActions';
import {
  ALL_CUSTOMER_TAGS,
  CUSTOMER_TAG_COLORS,
  CUSTOMER_TAG_LABELS,
  evaluateApartmentTags,
  filterVisibleApartmentTags,
} from '../utils/customerTagEngine';
import {
  apartmentHasReferrer,
  evaluateApartmentCores,
  getApartmentLastDoneSortKey,
  matchesApartmentSearch,
  resolveApartmentContactBundle,
} from '../utils/apartmentActions';
import type { DueBucket } from '../utils/dueEngine';
import { formatDateVN, ROLE_LABELS, todayISO } from '../utils/format';
import { ApartmentFormModal } from './ApartmentFormModal';

interface ApartmentsViewProps {
  initialRoleFilter?: 'all' | ContactRole;
  onSelectApartment: (apartmentId: string) => void;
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

const ROLE_BADGE_STYLES: Record<ContactRole, string> = {
  chu_nha: 'bg-sky-100 text-sky-800',
  khach_thue: 'bg-violet-100 text-violet-800',
  chua_ro: 'bg-amber-100 text-amber-800',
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
  onNotify,
}: ApartmentsViewProps) {
  const apartments = useLiveQuery(() => db.apartments.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const machines = useLiveQuery(() => db.machines.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const reminderCycles = useLiveQuery(() => db.reminderCycles.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const referrers = useLiveQuery(() => db.referrers.toArray().then((l) => l.filter((x) => !x.deleted)), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<'due_priority' | 'recent_done'>('due_priority');
  const [roleFilter, setRoleFilter] = useState<'all' | ContactRole>(initialRoleFilter);
  const [tagFilter, setTagFilter] = useState<'all' | CustomerTag>('all');
  const [taggingBusy, setTaggingBusy] = useState(false);
  const [onlyDue, setOnlyDue] = useState(false);
  const [onlyReferrer, setOnlyReferrer] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(30);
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
  const hasActiveFilter =
    roleFilter !== 'all' || tagFilter !== 'all' || onlyDue || onlyReferrer || search.trim() !== '';
  const tagAiAvail = getAiAvailability(settings, 'customer_tagger');

  async function handleRunAiBatchTagging() {
    if (!tagAiAvail.available || taggingBusy) return;
    setTaggingBusy(true);
    try {
      const res = await runCustomerTagBatchAI({ maxApartments: 25 });
      onNotify(
        `AI đã quét lô ${res.processed} căn (${res.taggedCount} căn gắn nhãn so giá / tiềm năng mua máy). Nhãn bạn sửa tay luôn được giữ nguyên!`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi chạy AI phân loại lô.');
    } finally {
      setTaggingBusy(false);
    }
  }

  return (
    <div className="space-y-3.5 pb-6">
      {/* Thanh tìm kiếm + nút Thêm căn */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleLimit(30);
            }}
            placeholder="Mã căn (A22308), tên, vài số cuối SĐT, Zalo..."
            className="h-12 w-full rounded-2xl border border-slate-300 bg-white pl-10 pr-9 text-sm font-medium text-slate-900 shadow-xs focus:border-sky-500 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 active:bg-slate-100"
              aria-label="Xóa từ khóa"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="flex h-12 shrink-0 items-center gap-1.5 rounded-2xl bg-sky-600 px-3.5 text-sm font-extrabold text-white shadow-xs active:bg-sky-700"
        >
          <Plus className="h-5 w-5" />
          Thêm căn
        </button>
      </div>

      {/* Bộ lọc vai trò, sắp xếp & trạng thái */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => {
              setSortMode('due_priority');
              setVisibleLimit(30);
            }}
            className={`min-h-11 shrink-0 rounded-full px-3.5 py-2 text-xs font-extrabold ${
              sortMode === 'due_priority'
                ? 'bg-slate-900 text-white'
                : 'border border-slate-200 bg-white text-slate-600'
            }`}
          >
            Sắp xếp: Đến hạn trước
          </button>
          <button
            type="button"
            onClick={() => {
              setSortMode('recent_done');
              setVisibleLimit(30);
            }}
            className={`flex min-h-11 shrink-0 items-center gap-1 rounded-full px-3.5 py-2 text-xs font-extrabold ${
              sortMode === 'recent_done'
                ? 'bg-emerald-600 text-white'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            <Clock className="h-3 w-3" />
            Làm gần đây nhất
          </button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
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
              className={`min-h-11 shrink-0 rounded-full px-3.5 py-2 text-xs font-bold transition-colors ${
                roleFilter === item.key
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Bộ lọc theo Nhãn phân loại khách + nút AI gắn nhãn theo lô (Chặng 6C) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button
            type="button"
            disabled={!tagAiAvail.available || taggingBusy}
            onClick={() => void handleRunAiBatchTagging()}
            title={tagAiAvail.reason}
            className="flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-extrabold text-violet-800 active:bg-violet-100 disabled:opacity-45"
          >
            {taggingBusy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            AI gắn nhãn
          </button>
          <button
            type="button"
            onClick={() => setTagFilter('all')}
            className={`flex min-h-11 shrink-0 items-center gap-1 rounded-full px-3 py-2 text-xs font-bold ${
              tagFilter === 'all'
                ? 'bg-slate-800 text-white'
                : 'border border-slate-200 bg-white text-slate-600'
            }`}
          >
            <Tag className="h-3 w-3" />
            Mọi nhãn
          </button>
          {ALL_CUSTOMER_TAGS.map((tag) => {
            const cnt = enrichedList.filter((r) => r.tags.includes(tag)).length;
            if (cnt === 0) return null;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => {
                  setTagFilter((prev) => (prev === tag ? 'all' : tag));
                  setVisibleLimit(30);
                }}
                className={`min-h-11 shrink-0 rounded-full border px-3 py-2 text-xs font-bold ${
                  tagFilter === tag
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : CUSTOMER_TAG_COLORS[tag]
                }`}
              >
                {CUSTOMER_TAG_LABELS[tag]} ({cnt})
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setOnlyDue((v) => !v);
              setVisibleLimit(30);
            }}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold ${
              onlyDue
                ? 'bg-rose-600 text-white shadow-xs'
                : 'border border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            Đến hạn ({counts.due})
          </button>

          <button
            type="button"
            onClick={() => {
              setOnlyReferrer((v) => !v);
              setVisibleLimit(30);
            }}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold ${
              onlyReferrer
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            Có người giới thiệu ({counts.referrer})
          </button>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setRoleFilter('all');
                setOnlyDue(false);
                setOnlyReferrer(false);
              }}
              className="min-h-11 rounded-full px-3 py-2 text-xs font-bold text-slate-500 underline"
            >
              Xóa lọc
            </button>
          )}
        </div>
      </div>

      {/* Dòng tổng số kết quả */}
      <div className="flex items-center justify-between px-1 text-xs font-semibold text-slate-500">
        <span>
          Tìm thấy <strong className="text-slate-800">{filtered.length}</strong> căn hộ
        </span>
        {filtered.length > 0 && <span>Bấm vào căn để xem chi tiết</span>}
      </div>

      {/* Danh sách căn hộ */}
      {displayed.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center space-y-2.5 shadow-xs">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
            <Building2 className="h-6 w-6" />
          </div>
          <div className="text-base font-bold text-slate-800">
            {apartments.length === 0 ? 'Chưa có căn hộ nào' : 'Không tìm thấy căn hộ phù hợp'}
          </div>
          <p className="text-xs text-slate-500">
            {apartments.length === 0
              ? 'Bạn có thể bấm "+ Thêm căn" hoặc nhập từ file Excel trong tab Thêm.'
              : 'Thử gõ mã căn gọn hơn (ví dụ A22308) hoặc tắt bớt bộ lọc.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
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
            const unitLabel =
              apt.normalizedUnitCode || apt.unitCode || apt.detailAddress || apt.project;

            return (
              <button
                key={apt.id}
                type="button"
                onClick={() => onSelectApartment(apt.id)}
                className="w-full rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition-colors active:bg-sky-50"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-base font-extrabold text-slate-900 truncate max-w-[190px]">
                        {unitLabel}
                      </span>
                      {sortMode === 'recent_done' && row.lastDoneSortKey && (
                        <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                          Làm: {formatDateVN(row.lastDoneSortKey.slice(0, 10))}
                        </span>
                      )}
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                        {apt.project}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${ROLE_BADGE_STYLES[effectiveRole]}`}
                      >
                        {ROLE_LABELS[effectiveRole]}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold text-slate-700">
                      <span className="truncate">{primaryContact?.name || 'Chưa có tên khách'}</span>
                      {primaryContact?.phone && (
                        <span className="text-xs font-medium text-slate-500">
                          • {primaryContact.phone}
                        </span>
                      )}
                      {!primaryContact?.phone && primaryContact?.zaloName && (
                        <span className="text-xs font-medium text-sky-700">
                          • Zalo: {primaryContact.zaloName}
                        </span>
                      )}
                    </div>

                    {ownerContact && tenantContact && ownerContact.id !== tenantContact.id && (
                      <div className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                        <Users className="h-3 w-3 shrink-0" />
                        Chủ nhà: {ownerContact.name}
                      </div>
                    )}

                    {/* Nhãn phân loại khách hàng (Chặng 6B.1: mặc định ẩn nhãn riêng tư dưới tên căn, trừ khi bật trong Cài đặt) */}
                    {(() => {
                      const visibleTags = filterVisibleApartmentTags(
                        row.tags,
                        Boolean(settings.showPrivateTagsDefault)
                      );
                      if (visibleTags.length === 0) return null;
                      return (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {visibleTags.slice(0, 4).map((t) => (
                            <span
                              key={t}
                              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${CUSTOMER_TAG_COLORS[t]}`}
                            >
                              {CUSTOMER_TAG_LABELS[t]}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </div>

                  <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-slate-400" />
                </div>

                {/* Dòng dưới: Tình trạng lõi gần nhất (màu) + badge phụ */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${
                      coreSummary.isLongOverdue
                        ? 'bg-slate-100 text-slate-600 border-slate-200'
                        : BUCKET_STYLES[coreSummary.worstBucket]
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        coreSummary.isLongOverdue
                          ? 'bg-slate-400'
                          : BUCKET_DOT[coreSummary.worstBucket]
                      }`}
                    />
                    {coreSummary.isLongOverdue ? 'Lâu không liên lạc' : coreSummary.label}
                  </span>

                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                    {machineCount > 1 && (
                      <span className="inline-flex items-center gap-0.5 rounded-md bg-sky-50 px-1.5 py-0.5 text-sky-700">
                        <Droplets className="h-3 w-3" />
                        {machineCount} máy
                      </span>
                    )}
                    {hasReferrer && (
                      <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                        Có NGT
                      </span>
                    )}
                  </div>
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
