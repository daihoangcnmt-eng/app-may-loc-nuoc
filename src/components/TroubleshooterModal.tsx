import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runTroubleshooterAI } from '../ai/aiActions';
import { COMMON_SYMPTOMS, type TroubleshooterResult } from '../ai/schemas';
import type { Job } from '../types/models';
import { evaluateMachineCoreDue } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, formatDateVN, todayISO } from '../utils/format';
import {
  buildInspectionFindingsFromSelection,
  buildTroubleshooterToJobPrefill,
  createInitialCauseSelections,
  findSingleScheduledJobForApartment,
  sanitizeInspectionFindingLine,
  type SelectedCauseDraft,
} from '../utils/inspectionFindingsHelper';
import { resolveJobTdsValues } from '../utils/tdsEngine';
import type { QuickJobPrefill } from './TodayView';

interface TroubleshooterModalProps {
  initialApartmentId?: string;
  initialMachineId?: string;
  initialDescription?: string;
  onCreateRepairJob?: (prefill: QuickJobPrefill) => void;
  onApplyMaterialsToCurrentJob?: (payload: {
    symptoms: string[];
    suggestedMaterialIds: string[];
    inspectionFindings?: string[];
  }) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function TroubleshooterModal({
  initialApartmentId,
  initialMachineId,
  initialDescription,
  onCreateRepairJob,
  onApplyMaterialsToCurrentJob,
  onClose,
  onNotify,
}: TroubleshooterModalProps) {
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines = useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const troubleLogs =
    useLiveQuery(() => db.troubleshootingLogs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const [tab, setTab] = useState<'diagnose' | 'history'>('diagnose');
  const [selectedSymptoms, setSelectedSymptoms] = useState<string[]>([]);
  const [description, setDescription] = useState(initialDescription || '');
  const [apartmentId, setApartmentId] = useState(initialApartmentId || '');
  const [machineId, setMachineId] = useState(initialMachineId || '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TroubleshooterResult | null>(null);
  const [chosenMatIds, setChosenMatIds] = useState<Set<string>>(new Set());

  // Chặng 6F: tích chọn nguyên nhân xác nhận tại máy -> đưa sang Phiếu dịch vụ (mặc định KHÔNG tích cái nào)
  const [causeSelections, setCauseSelections] = useState<Record<number, SelectedCauseDraft>>({});
  const [customFindings, setCustomFindings] = useState<string[]>([]);
  const [customFindingInput, setCustomFindingInput] = useState('');
  const [attachConfirmJob, setAttachConfirmJob] = useState<Job | null>(null);

  const aptMachines = useMemo(
    () => (apartmentId ? machines.filter((m) => m.apartmentId === apartmentId) : []),
    [apartmentId, machines]
  );

  const selectedMachine = useMemo(
    () => machines.find((m) => m.id === machineId) ?? aptMachines[0],
    [machines, machineId, aptMachines]
  );

  const selectedFindings = useMemo(
    () =>
      buildInspectionFindingsFromSelection({
        causes: result?.causes ?? [],
        selections: causeSelections,
        customFindings,
      }),
    [result, causeSelections, customFindings]
  );

  const aiAvail = getAiAvailability(settings, 'troubleshooter');

  function toggleSymptom(s: string) {
    setSelectedSymptoms((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]
    );
  }

  function toggleCauseChecked(idx: number, defaultTitle: string) {
    setCauseSelections((prev) => {
      const current = prev[idx] ?? {
        checked: false,
        receiptText: sanitizeInspectionFindingLine(defaultTitle),
      };
      return {
        ...prev,
        [idx]: {
          ...current,
          checked: !current.checked,
          receiptText: current.receiptText || sanitizeInspectionFindingLine(defaultTitle),
        },
      };
    });
  }

  function updateCauseReceiptText(idx: number, text: string) {
    setCauseSelections((prev) => {
      const current = prev[idx] ?? { checked: true, receiptText: '' };
      return {
        ...prev,
        [idx]: { ...current, receiptText: text },
      };
    });
  }

  function handleAddCustomFinding() {
    const clean = sanitizeInspectionFindingLine(customFindingInput);
    if (!clean) return;
    setCustomFindings((prev) => {
      if (prev.some((x) => x.toLowerCase() === clean.toLowerCase())) return prev;
      return [...prev, clean];
    });
    setCustomFindingInput('');
  }

  function dispatchFindingsToJob(attachToJob: Job | null) {
    if (onApplyMaterialsToCurrentJob) {
      onApplyMaterialsToCurrentJob({
        symptoms: selectedSymptoms,
        suggestedMaterialIds: Array.from(chosenMatIds),
        inspectionFindings: selectedFindings,
      });
      onClose();
      return;
    }
    if (!onCreateRepairJob) return;
    const prefill = buildTroubleshooterToJobPrefill({
      apartmentId: apartmentId || undefined,
      machineId: selectedMachine?.id,
      selectedSymptoms,
      description,
      chosenMaterialIds: Array.from(chosenMatIds),
      inspectionFindings: selectedFindings,
      attachToJob,
    });
    onCreateRepairJob(prefill);
    onClose();
  }

  function handleSendToServiceReceipt() {
    if (selectedFindings.length === 0) return;
    if (onApplyMaterialsToCurrentJob) {
      dispatchFindingsToJob(null);
      return;
    }
    const singleScheduled = findSingleScheduledJobForApartment(jobs, apartmentId || undefined);
    if (singleScheduled) {
      setAttachConfirmJob(singleScheduled);
      return;
    }
    dispatchFindingsToJob(null);
  }

  async function handleRunDiagnose() {
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Chưa cấu hình AI.');
      return;
    }
    if (selectedSymptoms.length === 0 && !description.trim()) {
      onNotify('Hãy chọn ít nhất 1 triệu chứng hoặc mô tả ngắn sự cố.');
      return;
    }

    setBusy(true);
    setResult(null);
    setCauseSelections({});
    try {
      const today = todayISO();
      let machineInfo = '';
      let coreAgesInfo = '';
      let machineHistory = '';

      if (selectedMachine) {
        machineInfo = [selectedMachine.brand, selectedMachine.model, selectedMachine.machineType]
          .filter(Boolean)
          .join(' — ');
        const mJobs = jobs.filter((j) => j.machineId === selectedMachine.id);
        const groups: Array<'loi_tho' | 'cum_chuc_nang' | 'loi_ro'> = [
          'loi_tho',
          'cum_chuc_nang',
          'loi_ro',
        ];
        coreAgesInfo = groups
          .map((cg) => {
            const ev = evaluateMachineCoreDue({
              machine: selectedMachine,
              coreGroup: cg,
              machineJobs: mJobs,
              settings,
              today,
            });
            return `${CORE_GROUP_LABELS[cg]}: mốc gần nhất ${ev.baseDate ? formatDateVN(ev.baseDate) : 'chưa rõ'}, hạn ${ev.dueDate ? formatDateVN(ev.dueDate) : 'chưa rõ'}`;
          })
          .join('; ');
        machineHistory = mJobs
          .sort((a, b) => (b.executionDate || b.contactDate || '').localeCompare(a.executionDate || a.contactDate || ''))
          .slice(0, 5)
          .map((j) => {
            const tds = resolveJobTdsValues(j);
            const tdsParts = [
              tds.tdsFeed !== undefined ? `Nước cấp ${tds.tdsFeed}` : '',
              tds.tdsAfterRo !== undefined ? `Sau RO ${tds.tdsAfterRo}` : '',
              tds.tdsAfterFunctional !== undefined ? `Sau chức năng ${tds.tdsAfterFunctional}` : '',
            ].filter(Boolean);
            return `[${formatDateVN(j.executionDate || j.contactDate)}] ${(j.items ?? []).map((i) => i.name).join(', ') || j.notes || ''}${tdsParts.length > 0 ? ` (TDS: ${tdsParts.join(' / ')} ppm)` : ''}`;
          })
          .join(' | ');
      }

      const res = await runTroubleshooterAI({
        symptoms: selectedSymptoms,
        description: description.trim() || undefined,
        machineInfo: machineInfo || undefined,
        coreAgesInfo: coreAgesInfo || undefined,
        machineHistory: machineHistory || undefined,
      });
      setResult(res);
      setCauseSelections(createInitialCauseSelections(res.causes));
      setChosenMatIds(new Set(res.recommendedMaterials.map((m) => m.materialId)));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi chẩn đoán sự cố.');
    } finally {
      setBusy(false);
    }
  }

  const sortedLogs = useMemo(
    () => [...troubleLogs].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [troubleLogs]
  );

  const selectedAptForConfirm = useMemo(
    () => (attachConfirmJob ? apartments.find((a) => a.id === attachConfirmJob.apartmentId) : undefined),
    [attachConfirmJob, apartments]
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Wrench className="h-5 w-5 shrink-0 text-amber-600" />
            <div className="min-w-0">
              <h2 className="truncate text-base font-extrabold text-slate-900">Chẩn đoán sự cố (AI)</h2>
              <p className="truncate text-xs text-slate-500">
                Gợi ý nguyên nhân, tích chọn đưa vào phiếu &amp; vật tư nên mang
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 active:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Sub-tab Chẩn đoán / Sổ tay sự cố */}
      <div className="border-b border-slate-200 bg-white px-4 py-2">
        <div className="mx-auto grid w-full max-w-2xl grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setTab('diagnose')}
            className={`min-h-11 whitespace-nowrap rounded-xl px-3 text-xs font-extrabold ${
              tab === 'diagnose' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            Chẩn đoán nhanh
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-xl px-3 text-xs font-extrabold ${
              tab === 'history' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0" />
            Sổ tay sự cố ({sortedLogs.length})
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto w-full max-w-2xl space-y-3 pb-4">
          {tab === 'history' ? (
            sortedLogs.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                Chưa có ca nào trong Sổ tay sự cố. Khi đóng việc Sửa chữa, điền ô &quot;Nguyên nhân thực tế&quot; để tự động lưu tại đây cho AI học lần sau.
              </div>
            ) : (
              <div className="space-y-2">
                {sortedLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-1"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="font-bold text-slate-700">
                        {[log.brand, log.model].filter(Boolean).join(' ') || 'Máy lọc nước'}
                      </span>
                      <span>{formatDateVN(log.date)}</span>
                    </div>
                    {log.symptoms?.length > 0 && (
                      <p className="text-xs font-semibold text-amber-700">
                        Triệu chứng: {log.symptoms.join(', ')}
                      </p>
                    )}
                    <p className="text-sm font-extrabold text-slate-900">
                      Nguyên nhân: {log.actualCause}
                    </p>
                    {log.materialsUsed && log.materialsUsed.length > 0 && (
                      <p className="text-xs text-slate-600">
                        Vật tư đã dùng: {log.materialsUsed.join(', ')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : (
            <>
              {/* Chọn nhanh triệu chứng */}
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                <p className="text-sm font-extrabold text-slate-800">1. Chọn triệu chứng khách báo:</p>
                <div className="flex flex-wrap gap-1.5">
                  {COMMON_SYMPTOMS.map((s) => {
                    const active = selectedSymptoms.includes(s);
                    return (
                      <button
                        key={s}
                        type="button"
                        onClick={() => toggleSymptom(s)}
                        className={`min-h-11 rounded-full px-3.5 py-2 text-xs font-bold transition ${
                          active
                            ? 'bg-amber-500 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-700 active:bg-slate-200'
                        }`}
                      >
                        {s}
                      </button>
                    );
                  })}
                </div>

                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Mô tả thêm (nếu có): ví dụ máy kêu cạch cạch, nước thải chảy suốt đêm..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800"
                />

                {/* Chọn căn hộ / máy để AI đọc tuổi lõi & lịch sử */}
                <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                  <select
                    value={apartmentId}
                    onChange={(e) => {
                      setApartmentId(e.target.value);
                      setMachineId('');
                    }}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700"
                  >
                    <option value="">-- Gắn căn hộ (không bắt buộc) --</option>
                    {apartments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.normalizedUnitCode || a.unitCode || a.detailAddress} • {a.project}
                      </option>
                    ))}
                  </select>
                  {aptMachines.length > 1 && (
                    <select
                      value={machineId || aptMachines[0]?.id || ''}
                      onChange={(e) => setMachineId(e.target.value)}
                      className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-700"
                    >
                      {aptMachines.map((m) => (
                        <option key={m.id} value={m.id}>
                          {[m.brand, m.model].filter(Boolean).join(' ') || 'Máy lọc nước'}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!aiAvail.available || busy}
                  onClick={handleRunDiagnose}
                  title={aiAvail.reason}
                  className="flex min-h-12 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-amber-500 px-4 text-sm font-extrabold text-white active:bg-amber-600 disabled:opacity-50"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      AI đang phân tích sự cố...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Phân tích nguyên nhân &amp; đồ nên mang
                    </>
                  )}
                </button>
                {!aiAvail.available && (
                  <p className="text-center text-xs font-semibold text-rose-600">
                    {aiAvail.reason}
                  </p>
                )}
              </div>

              {/* Kết quả AI chẩn đoán */}
              {result && (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>{result.disclaimer}</span>
                  </div>

                  {/* Nguyên nhân khả dĩ — có ô tích chọn để đưa vào Phiếu dịch vụ */}
                  <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                    <div>
                      <p className="text-xs font-extrabold uppercase text-slate-600">
                        Nguyên nhân có thể &amp; cách kiểm tra
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Tích chọn nguyên nhân đã xác nhận đúng tại máy để đưa vào Phiếu dịch vụ gửi khách.
                      </p>
                    </div>

                    {result.causes.map((c, idx) => {
                      const sel = causeSelections[idx];
                      const isChecked = Boolean(sel?.checked);
                      return (
                        <div
                          key={idx}
                          className={`rounded-xl border p-3 space-y-2 transition ${
                            isChecked
                              ? 'border-sky-400 bg-sky-50/70'
                              : 'border-slate-200 bg-slate-50'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={isChecked}
                              aria-label={`Chọn nguyên nhân: ${c.title}`}
                              onClick={() => toggleCauseChecked(idx, c.title)}
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl focus:outline-none"
                            >
                              <span
                                className={`flex h-6 w-6 items-center justify-center rounded-lg border-2 transition ${
                                  isChecked
                                    ? 'border-sky-600 bg-sky-600 text-white'
                                    : 'border-slate-300 bg-white text-transparent'
                                }`}
                              >
                                <Check className="h-4 w-4" />
                              </span>
                            </button>

                            <div
                              onClick={() => toggleCauseChecked(idx, c.title)}
                              className="min-w-0 flex-1 cursor-pointer space-y-1 pt-1"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-extrabold text-slate-900">
                                  {idx + 1}. {c.title}
                                </p>
                                <span
                                  className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                                    c.likelihood === 'cao'
                                      ? 'bg-rose-100 text-rose-700'
                                      : c.likelihood === 'trung_binh'
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-slate-200 text-slate-700'
                                  }`}
                                >
                                  {c.likelihood === 'cao'
                                    ? 'Khả năng cao'
                                    : c.likelihood === 'trung_binh'
                                      ? 'Trung bình'
                                      : 'Ít gặp'}
                                </span>
                              </div>
                              <p className="text-sm leading-relaxed text-slate-700">{c.checkSteps}</p>
                            </div>
                          </div>

                          {/* Câu in trên phiếu (chỉ hiện khi thợ đã tích chọn) */}
                          {isChecked && (
                            <div className="rounded-xl border border-sky-200 bg-white p-2.5 space-y-1">
                              <label className="block text-xs font-bold text-sky-900">
                                Câu in trên phiếu gửi khách (sửa gọn được):
                              </label>
                              <input
                                type="text"
                                value={sel?.receiptText ?? c.title}
                                onChange={(e) => updateCauseReceiptText(idx, e.target.value)}
                                placeholder="Nhập ngắn gọn để gửi khách..."
                                className="h-11 w-full rounded-xl border border-sky-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-sky-500 focus:outline-none"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Vật tư nên mang (CHỈ từ danh mục thật + tồn kho thật) */}
                  <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                    <p className="text-xs font-extrabold uppercase text-slate-600">
                      Vật tư nên mang (trong danh mục app &amp; tồn kho thật)
                    </p>
                    {result.recommendedMaterials.length === 0 ? (
                      <p className="text-sm text-slate-500">
                        Không có vật tư cụ thể nào cần chuẩn bị trước trong danh mục.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {result.recommendedMaterials.map((m) => {
                          const checked = chosenMatIds.has(m.materialId);
                          return (
                            <button
                              key={m.materialId}
                              type="button"
                              onClick={() =>
                                setChosenMatIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(m.materialId)) next.delete(m.materialId);
                                  else next.add(m.materialId);
                                  return next;
                                })
                              }
                              className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left ${
                                checked
                                  ? 'border-emerald-400 bg-emerald-50'
                                  : 'border-slate-200 bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-extrabold text-slate-900">
                                  {m.materialName}
                                </p>
                                {m.reason && (
                                  <p className="text-xs text-slate-500">{m.reason}</p>
                                )}
                              </div>
                              <span
                                className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                                  m.onHandQty <= 0
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                Kho: {m.onHandQty}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Nút gắn vào việc hoặc tạo việc sửa (khi chưa tích chọn nguyên nhân) */}
                    {onApplyMaterialsToCurrentJob ? (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyMaterialsToCurrentJob({
                            symptoms: selectedSymptoms,
                            suggestedMaterialIds: Array.from(chosenMatIds),
                            inspectionFindings:
                              selectedFindings.length > 0 ? selectedFindings : undefined,
                          });
                          onClose();
                        }}
                        className="flex min-h-12 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-emerald-600 px-3 text-sm font-extrabold text-white"
                      >
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        Gắn triệu chứng &amp; vật tư vào việc đang mở
                      </button>
                    ) : onCreateRepairJob ? (
                      <button
                        type="button"
                        onClick={() => dispatchFindingsToJob(null)}
                        className="flex min-h-12 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-sky-600 px-3 text-sm font-extrabold text-white"
                      >
                        <Wrench className="h-4 w-4 shrink-0" />
                        Tạo việc Sửa chữa với vật tư gợi ý
                      </button>
                    ) : null}
                  </div>
                </div>
              )}

              {/* Ô "+ Nguyên nhân khác" để thợ gõ tay 1 dòng (dùng được cả khi không cần AI) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                <p className="text-xs font-extrabold uppercase text-slate-600">
                  + Nguyên nhân khác (gõ tay đưa vào phiếu)
                </p>

                {customFindings.length > 0 && (
                  <div className="space-y-1.5">
                    {customFindings.map((line, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={line}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomFindings((prev) =>
                              prev.map((item, i) => (i === idx ? val : item))
                            );
                          }}
                          className="h-11 flex-1 rounded-xl border border-sky-300 bg-sky-50/40 px-3 text-sm font-semibold text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCustomFindings((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label="Xóa nguyên nhân khác"
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={customFindingInput}
                    onChange={(e) => setCustomFindingInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomFinding();
                      }
                    }}
                    placeholder="Gõ 1 dòng ngắn, vd: Rò nước khớp nối cút góc..."
                    className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomFinding}
                    className="flex h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3.5 text-xs font-extrabold text-white active:bg-sky-700"
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    Thêm
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Thanh đáy "Đã chọn N · Đưa vào phiếu dịch vụ" — CHỈ hiện khi N > 0 */}
      {tab === 'diagnose' && selectedFindings.length > 0 && (
        <div className="border-t border-sky-200 bg-white px-4 py-3 shadow-lg">
          <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                <ClipboardCheck className="h-5 w-5" />
              </span>
              <span className="truncate text-sm font-extrabold text-slate-900">
                Đã chọn {selectedFindings.length}
              </span>
            </div>
            <button
              type="button"
              onClick={handleSendToServiceReceipt}
              className="flex min-h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-600 px-4 text-sm font-extrabold text-white shadow-xs active:bg-sky-700"
            >
              Đưa vào phiếu dịch vụ
            </button>
          </div>
        </div>
      )}

      {/* Hỏi 1 câu khi căn đang chọn có đúng 1 lịch hẹn chưa xong */}
      {attachConfirmJob && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 sm:items-center"
          onClick={() => setAttachConfirmJob(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-extrabold text-slate-900">Gắn vào việc này?</h3>
              <p className="text-sm leading-relaxed text-slate-700">
                Căn{' '}
                <strong>
                  {selectedAptForConfirm?.normalizedUnitCode ||
                    selectedAptForConfirm?.unitCode ||
                    selectedAptForConfirm?.detailAddress ||
                    'đang chọn'}
                </strong>{' '}
                đang có lịch hẹn ngày{' '}
                <strong>{formatDateVN(attachConfirmJob.scheduledDate || attachConfirmJob.contactDate)}</strong>
                {attachConfirmJob.scheduledTime ? ` lúc ${attachConfirmJob.scheduledTime}` : ''}. Bạn muốn gắn{' '}
                <strong>{selectedFindings.length} kết quả kiểm tra</strong> vào lịch hẹn này hay tạo việc mới?
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setAttachConfirmJob(null);
                  dispatchFindingsToJob(null);
                }}
                className="min-h-11 whitespace-nowrap rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Tạo việc mới
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = attachConfirmJob;
                  setAttachConfirmJob(null);
                  dispatchFindingsToJob(target);
                }}
                className="min-h-11 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-sm font-extrabold text-white active:bg-sky-700"
              >
                Gắn vào việc này
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
