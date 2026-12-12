import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Loader2,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runTroubleshooterAI } from '../ai/aiActions';
import { COMMON_SYMPTOMS, type TroubleshooterResult } from '../ai/schemas';
import { evaluateMachineCoreDue } from '../utils/dueEngine';
import { CORE_GROUP_LABELS, formatDateVN, todayISO } from '../utils/format';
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

  const aptMachines = useMemo(
    () => (apartmentId ? machines.filter((m) => m.apartmentId === apartmentId) : []),
    [apartmentId, machines]
  );

  const selectedMachine = useMemo(
    () => machines.find((m) => m.id === machineId) ?? aptMachines[0],
    [machines, machineId, aptMachines]
  );

  const aiAvail = getAiAvailability(settings, 'troubleshooter');

  function toggleSymptom(s: string) {
    setSelectedSymptoms((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]
    );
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

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2">
          <Wrench className="h-5 w-5 text-amber-600" />
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Chẩn đoán sự cố (AI)</h2>
            <p className="text-[11px] text-slate-500">
              Gợi ý nguyên nhân, cách kiểm tra & vật tư nên mang
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-slate-100 p-2 text-slate-600"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Sub-tab Chẩn đoán / Sổ tay sự cố */}
      <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <button
          type="button"
          onClick={() => setTab('diagnose')}
          className={`rounded-xl py-2 text-xs font-extrabold ${
            tab === 'diagnose' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
          }`}
        >
          Chẩn đoán nhanh
        </button>
        <button
          type="button"
          onClick={() => setTab('history')}
          className={`flex items-center justify-center gap-1 rounded-xl py-2 text-xs font-extrabold ${
            tab === 'history' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          Sổ tay sự cố ({sortedLogs.length})
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {tab === 'history' ? (
          sortedLogs.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              Chưa có ca nào trong Sổ tay sự cố. Khi đóng việc Sửa chữa, điền ô &quot;Nguyên nhân thực tế&quot; để tự động lưu tại đây cho AI học lần sau.
            </div>
          ) : (
            <div className="space-y-2">
              {sortedLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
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
              <p className="text-xs font-extrabold text-slate-800">1. Chọn triệu chứng khách báo:</p>
              <div className="flex flex-wrap gap-1.5">
                {COMMON_SYMPTOMS.map((s) => {
                  const active = selectedSymptoms.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleSymptom(s)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${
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
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              />

              {/* Chọn căn hộ / máy để AI đọc tuổi lõi & lịch sử */}
              <div className="grid grid-cols-1 gap-2 pt-1">
                <select
                  value={apartmentId}
                  onChange={(e) => {
                    setApartmentId(e.target.value);
                    setMachineId('');
                  }}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
                >
                  <option value="">-- Gắn căn hộ (không bắt buộc — giúp AI xem tuổi lõi) --</option>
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
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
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
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 py-3 text-sm font-extrabold text-white active:bg-amber-600 disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    AI đang phân tích sự cố...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    Phân tích nguyên nhân & đồ nên mang
                  </>
                )}
              </button>
              {!aiAvail.available && (
                <p className="text-center text-[11px] font-semibold text-rose-600">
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

                {/* Nguyên nhân khả dĩ */}
                <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                  <p className="text-xs font-extrabold uppercase text-slate-600">
                    Nguyên nhân có thể & cách kiểm tra
                  </p>
                  {result.causes.map((c, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-100 bg-slate-50 p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-extrabold text-slate-900">
                          {idx + 1}. {c.title}
                        </p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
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
                      <p className="text-xs text-slate-700 leading-relaxed">{c.checkSteps}</p>
                    </div>
                  ))}
                </div>

                {/* Vật tư nên mang (CHỈ từ danh mục thật + tồn kho thật) */}
                <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                  <p className="text-xs font-extrabold uppercase text-slate-600">
                    Vật tư nên mang (trong danh mục app & tồn kho thật)
                  </p>
                  {result.recommendedMaterials.length === 0 ? (
                    <p className="text-xs text-slate-500">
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
                            className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left ${
                              checked
                                ? 'border-emerald-400 bg-emerald-50'
                                : 'border-slate-200 bg-slate-50'
                            }`}
                          >
                            <div>
                              <p className="text-xs font-extrabold text-slate-900">
                                {m.materialName}
                              </p>
                              {m.reason && (
                                <p className="text-[11px] text-slate-500">{m.reason}</p>
                              )}
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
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

                  {/* Nút gắn vào việc hoặc tạo việc sửa */}
                  {onApplyMaterialsToCurrentJob ? (
                    <button
                      type="button"
                      onClick={() => {
                        onApplyMaterialsToCurrentJob({
                          symptoms: selectedSymptoms,
                          suggestedMaterialIds: Array.from(chosenMatIds),
                        });
                        onClose();
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-3 text-sm font-extrabold text-white"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Gắn triệu chứng & vật tư vào việc đang mở
                    </button>
                  ) : onCreateRepairJob ? (
                    <button
                      type="button"
                      onClick={() => {
                        onCreateRepairJob({
                          apartmentId: apartmentId || undefined,
                          machineId: selectedMachine?.id,
                          serviceTypes: ['sua_chua'],
                          status: 'hen',
                          notes: [
                            selectedSymptoms.length > 0
                              ? `Triệu chứng: ${selectedSymptoms.join(', ')}`
                              : '',
                            description.trim(),
                          ]
                            .filter(Boolean)
                            .join(' — '),
                          symptoms: selectedSymptoms,
                          suggestedMaterialIds: Array.from(chosenMatIds),
                        });
                        onClose();
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-sky-600 py-3 text-sm font-extrabold text-white"
                    >
                      <Wrench className="h-4 w-4" />
                      Tạo việc Sửa chữa với vật tư gợi ý
                    </button>
                  ) : null}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
