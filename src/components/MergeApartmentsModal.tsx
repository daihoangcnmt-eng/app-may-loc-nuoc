import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Droplets,
  GitMerge,
  ShieldCheck,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type { Apartment, Contact, Job, Machine } from '../types/models';
import {
  markGroupNotDuplicate,
  mergeApartmentsWithBackup,
  resolveApartmentContactBundle,
} from '../utils/apartmentActions';
import { formatDateVN, ROLE_LABELS } from '../utils/format';
import type { ActiveMergeGroup } from '../utils/reviewEngine';

interface MergeApartmentsModalProps {
  group: ActiveMergeGroup;
  contacts: Contact[];
  machines: Machine[];
  jobs: Job[];
  onClose: () => void;
  onMerged: (keptApartmentId: string) => void;
  onNotify: (msg: string) => void;
}

export function MergeApartmentsModal({
  group,
  contacts,
  machines,
  jobs,
  onClose,
  onMerged,
  onNotify,
}: MergeApartmentsModalProps) {
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);

  // Nếu nhóm có >2 căn, cho phép so sánh 2 căn đầu tiên (hoặc chọn căn giữ từ toàn bộ nhóm)
  const pairApts = group.apartments.slice(0, 2);
  const extraApts = group.apartments.slice(2);

  const aptStats = useMemo(() => {
    const map = new Map<
      string,
      {
        apt: Apartment;
        machines: Machine[];
        jobs: Job[];
        latestJobDate?: string;
        owner?: Contact;
        tenant?: Contact;
        primary?: Contact;
        role: ReturnType<typeof resolveApartmentContactBundle>['effectiveRole'];
      }
    >();

    for (const apt of group.apartments) {
      const aMachines = machines.filter((m) => m.apartmentId === apt.id);
      const aJobs = jobs
        .filter((j) => j.apartmentId === apt.id)
        .sort((a, b) =>
          (b.executionDate || b.contactDate || '').localeCompare(
            a.executionDate || a.contactDate || ''
          )
        );
      const bundle = resolveApartmentContactBundle(apt, contactById, aJobs);
      map.set(apt.id, {
        apt,
        machines: aMachines,
        jobs: aJobs,
        latestJobDate: aJobs[0]?.executionDate || aJobs[0]?.contactDate,
        owner: bundle.ownerContact,
        tenant: bundle.tenantContact,
        primary: bundle.primaryContact,
        role: bundle.effectiveRole,
      });
    }
    return map;
  }, [group.apartments, machines, jobs, contactById]);

  // Mặc định chọn căn có nhiều việc hơn hoặc mã trùng khớp chuẩn hóa
  const defaultKeepId = useMemo(() => {
    const sorted = [...pairApts].sort((a, b) => {
      const ja = aptStats.get(a.id)?.jobs.length ?? 0;
      const jb = aptStats.get(b.id)?.jobs.length ?? 0;
      if (jb !== ja) return jb - ja;
      const aExact = a.unitCode === group.normalizedKey ? 0 : 1;
      const bExact = b.unitCode === group.normalizedKey ? 0 : 1;
      return aExact - bExact;
    });
    return sorted[0]?.id ?? pairApts[0]?.id ?? '';
  }, [pairApts, aptStats, group.normalizedKey]);

  const [keepId, setKeepId] = useState<string>(defaultKeepId);
  const [finalUnitCode, setFinalUnitCode] = useState<string>(group.normalizedKey);
  const [busy, setBusy] = useState(false);

  async function handleMerge() {
    if (!keepId || busy) return;
    const removeIds = pairApts.filter((a) => a.id !== keepId).map((a) => a.id);
    if (removeIds.length === 0) return;

    setBusy(true);
    try {
      const res = await mergeApartmentsWithBackup({
        keepApartmentId: keepId,
        removeApartmentIds: removeIds,
        preferredUnitCode: finalUnitCode.trim() || group.normalizedKey,
        candidateId: group.sourceCandidate?.id,
      });
      onNotify(
        `Đã tự sao lưu JSON & gộp căn thành công (chuyển ${res.movedJobs} việc sang ${finalUnitCode || group.normalizedKey})!`
      );
      onMerged(keepId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể gộp căn. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleNotDuplicate() {
    if (busy) return;
    setBusy(true);
    try {
      await markGroupNotDuplicate({
        candidateId: group.sourceCandidate?.id,
        project: group.project,
        normalizedKey: group.normalizedKey,
        apartmentIds: group.apartments.map((a) => a.id),
      });
      onNotify(`Đã đánh dấu "${group.normalizedKey}" không phải trùng — sẽ không hỏi lại.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-3">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-900">
              <GitMerge className="h-3.5 w-3.5" />
              So sánh & Gộp căn trùng
            </div>
            <h3 className="mt-1 text-lg font-extrabold text-slate-900">
              {group.project} • {group.normalizedKey}
            </h3>
            <p className="text-xs text-slate-500">
              Chạm vào 1 trong 2 căn bên dưới để chọn căn <strong>giữ lại</strong>:
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* So sánh 2 căn cạnh nhau */}
        <div className="grid grid-cols-2 gap-2.5">
          {pairApts.map((apt, idx) => {
            const st = aptStats.get(apt.id);
            const isKeep = keepId === apt.id;
            return (
              <button
                key={apt.id}
                type="button"
                onClick={() => setKeepId(apt.id)}
                className={`flex flex-col rounded-2xl border-2 p-3 text-left transition-all ${
                  isKeep
                    ? 'border-emerald-600 bg-emerald-50/70 shadow-sm'
                    : 'border-slate-200 bg-slate-50/70 opacity-85'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-bold uppercase text-slate-500">
                    Căn {idx === 0 ? 'A' : 'B'}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      isKeep
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {isKeep ? 'Giữ lại ✓' : 'Sẽ gộp'}
                  </span>
                </div>

                <div className="mt-1.5 text-base font-black text-slate-900 break-words">
                  {apt.unitCode || apt.normalizedUnitCode || '(Trống)'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">{apt.project}</div>

                {/* Khách hàng */}
                <div className="mt-2.5 space-y-1 border-t border-slate-200/80 pt-2 text-xs">
                  <div className="flex items-center gap-1 font-bold text-slate-700">
                    <User className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                    <span className="truncate">{st?.primary?.name || 'Chưa rõ tên'}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {ROLE_LABELS[st?.role ?? 'chua_ro']}
                    {st?.primary?.phone ? ` • ${st.primary.phone}` : ''}
                  </div>
                </div>

                {/* Máy */}
                <div className="mt-2 space-y-0.5 border-t border-slate-200/80 pt-2 text-xs">
                  <div className="flex items-center gap-1 font-bold text-slate-700">
                    <Droplets className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                    <span>{st?.machines.length ?? 0} máy</span>
                  </div>
                  <div className="text-[11px] text-slate-500 line-clamp-2">
                    {st?.machines.map((m) => `${m.brand}${m.model ? ` ${m.model}` : ''}`).join(', ') ||
                      'Chưa có máy'}
                  </div>
                </div>

                {/* Số việc */}
                <div className="mt-2 space-y-0.5 border-t border-slate-200/80 pt-2 text-xs">
                  <div className="flex items-center gap-1 font-bold text-slate-800">
                    <Wrench className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>{st?.jobs.length ?? 0} công việc</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Gần nhất: {st?.latestJobDate ? formatDateVN(st.latestJobDate) : '—'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {extraApts.length > 0 && (
          <div className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900">
            Nhóm này còn thêm <strong>{extraApts.length}</strong> căn trùng khác — sau khi gộp cặp trên bạn có thể tiếp tục gộp căn còn lại.
          </div>
        )}

        {/* Mã căn giữ lại sau khi gộp */}
        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">
            Mã căn chuẩn hóa sẽ giữ lại sau khi gộp
          </label>
          <input
            type="text"
            value={finalUnitCode}
            onChange={(e) => setFinalUnitCode(e.target.value)}
            className="h-11 w-full rounded-xl border border-slate-300 px-3 text-base font-extrabold text-slate-900"
          />
        </div>

        {/* Cam kết tự sao lưu JSON trước khi gộp */}
        <div className="flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs text-emerald-950">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            Khi bấm gộp, app sẽ <strong>tự động tải file sao lưu JSON</strong> trước rồi mới chuyển toàn bộ việc, máy và khách sang căn giữ lại.
          </span>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={busy || !keepId}
            onClick={handleMerge}
            className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-base font-extrabold text-white shadow-sm active:bg-emerald-700 disabled:opacity-60"
          >
            <Download className="h-5 w-5" />
            {busy ? 'Đang sao lưu & gộp...' : 'Sao lưu JSON & Gộp 2 căn'}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleNotDuplicate}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
          >
            <CheckCircle2 className="h-4 w-4 text-slate-500" />
            Không phải trùng (không hỏi lại)
          </button>
        </div>
      </div>
    </div>
  );
}
