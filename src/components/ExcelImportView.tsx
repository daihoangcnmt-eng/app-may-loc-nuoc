import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronDown,
  FileSpreadsheet,
  GitMerge,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_MATERIALS, DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { ParsedExcelResult, ReviewBreakdown } from '../utils/excelImporter';
import { commitExcelImport, getDataCountsByGroup } from '../utils/importPersistence';
import { formatDateVN, formatMoney } from '../utils/format';

interface ExcelImportViewProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
}

const REVIEW_LABELS: Array<{ key: keyof ReviewBreakdown; label: string }> = [
  { key: 'nghi_trung_can', label: 'Nhóm nghi trùng mã căn (chờ xác nhận gộp)' },
  { key: 'nghi_nguoi_gioi_thieu', label: 'Nghi có người giới thiệu trong tên/ghi chú' },
  { key: 'true_thieu_hoa_hong', label: 'Có người giới thiệu (TRUE) nhưng thiếu hoa hồng' },
  { key: 'chua_xong_co_tien', label: 'Chưa "Đã xong" nhưng có ghi tiền' },
  { key: 'ngay_bat_thuong', label: 'Ngày thi công < ngày liên hệ hoặc lệch năm' },
  { key: 'xong_thieu_loi', label: 'Đã xong nhưng thiếu loại lõi' },
  { key: 'thieu_gia_nhap', label: 'Vật tư thiếu giá nhập (...)' },
  { key: 'bao_gia_dang_chu', label: 'Báo giá ghi dạng chữ' },
  { key: 'thieu_stt', label: 'Dòng thiếu STT' },
  { key: 'can_chua_ro_vai_tro', label: 'Căn hộ chưa rõ Chủ nhà / Khách thuê' },
  { key: 'khach_thieu_sdt', label: 'Khách hàng chưa có SĐT' },
  { key: 'may_thieu_moc_ro_cn', label: 'Máy chưa có mốc RO / Cụm chức năng' },
];

export function ExcelImportView({ onBack, onNotify }: ExcelImportViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingCounts = useLiveQuery(async () => {
    const [apartments, jobs, contacts, wipeSummary] = await Promise.all([
      db.apartments.filter((x) => !x.deleted).count(),
      db.jobs.filter((x) => !x.deleted).count(),
      db.contacts.filter((x) => !x.deleted).count(),
      getDataCountsByGroup(),
    ]);
    return { apartments, jobs, contacts, wipeSummary };
  }, []);

  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const syncEnabled = Boolean(settings.syncEnabled);

  const [fileName, setFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedExcelResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneInfo, setDoneInfo] = useState<{
    apartments: number;
    jobs: number;
    contacts: number;
    inventory: number;
    backupExported: boolean;
  } | null>(null);
  const [showMergeDetail, setShowMergeDetail] = useState(false);
  const [showInvDetail, setShowInvDetail] = useState(false);
  const [showNotebookDetail, setShowNotebookDetail] = useState(false);
  // Cảnh báo đỏ 2 bước khi đã bật đồng bộ HOẶC máy đã có dữ liệu (bước 2 phải gõ NHAP LAI)
  const [dangerStep, setDangerStep] = useState<0 | 1 | 2>(0);
  const [reimportConfirmText, setReimportConfirmText] = useState('');

  const hasExistingData =
    (existingCounts?.jobs ?? 0) > 0 ||
    (existingCounts?.apartments ?? 0) > 0 ||
    (existingCounts?.contacts ?? 0) > 0;
  const requiresTwoStepDangerGuard = syncEnabled || hasExistingData;
  const isConfirmCodeValid = reimportConfirmText.trim().toUpperCase() === 'NHAP LAI';

  async function handleSelectFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setErrorMsg(null);
    setDoneInfo(null);
    try {
      const [XLSX, { parseExcelWorkbook }] = await Promise.all([
        import('xlsx'),
        import('../utils/excelImporter'),
      ]);
      const arrayBuffer = await file.arrayBuffer();
      const wb = XLSX.read(arrayBuffer, { type: 'array', cellFormula: true, cellDates: false });
      const result = parseExcelWorkbook(wb, hasExistingData ? DEFAULT_MATERIALS : materials);
      setFileName(file.name);
      setParsed(result);
      setDangerStep(requiresTwoStepDangerGuard ? 1 : 0);
      setReimportConfirmText('');
    } catch (err) {
      setParsed(null);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Không đọc được file Excel. Hãy kiểm tra đúng định dạng .xlsx.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmImport(replaceAll: boolean) {
    if (!parsed) return;
    if (requiresTwoStepDangerGuard && !isConfirmCodeValid) {
      onNotify('Hãy gõ chính xác NHAP LAI ở bước 2 để xác nhận.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const { backupExported } = await commitExcelImport(parsed, { replaceAll });
      setDoneInfo({
        apartments: parsed.apartments.length,
        jobs: parsed.jobs.length,
        contacts: parsed.contacts.length,
        inventory: parsed.inventory.length,
        backupExported,
      });
      setParsed(null);
      onNotify(
        backupExported
          ? 'Đã tự sao lưu JSON và nhập mới dữ liệu Excel thành công!'
          : 'Đã nhập toàn bộ dữ liệu Excel vào điện thoại!'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi khi lưu dữ liệu vào máy.');
    } finally {
      setBusy(false);
    }
  }

  const allMaterialsMap = new Map<string, string>([
    ...materials.map((m): [string, string] => [m.id, m.name]),
    ...(parsed?.newMaterials.map((m): [string, string] => [m.id, m.name]) ?? []),
  ]);

  const isFinancialExact =
    parsed !== null &&
    parsed.totalsAll.collected === parsed.excelRawTotals.allRows.sumQ &&
    parsed.totalsAll.costPlusCommission === parsed.excelRawTotals.allRows.sumP &&
    parsed.totalsAll.profit === parsed.excelRawTotals.allRows.sumR;

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 active:bg-slate-100"
          aria-label="Quay lại"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <h2 className="text-lg font-bold text-slate-900">Nhập dữ liệu từ Excel</h2>
          <p className="text-xs text-slate-500">Đọc offline ngay trên máy • Luôn xem trước khi lưu</p>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
        onChange={handleSelectFile}
        className="hidden"
      />

      {errorMsg && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div>{errorMsg}</div>
        </div>
      )}

      {/* Trạng thái sau khi nhập thành công */}
      {doneInfo && (
        <div className="space-y-4 rounded-3xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-950">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-600 text-white">
              <CheckCircle2 className="h-7 w-7" />
            </span>
            <div>
              <h3 className="text-lg font-extrabold">Nhập Excel thành công!</h3>
              <p className="text-xs text-emerald-800">
                Dữ liệu đã lưu offline an toàn trong điện thoại.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 rounded-2xl bg-white p-3.5 text-sm">
            <div>
              <span className="text-slate-500">Công việc:</span>{' '}
              <strong className="text-slate-900">{doneInfo.jobs}</strong>
            </div>
            <div>
              <span className="text-slate-500">Căn hộ:</span>{' '}
              <strong className="text-slate-900">{doneInfo.apartments}</strong>
            </div>
            <div>
              <span className="text-slate-500">Khách hàng:</span>{' '}
              <strong className="text-slate-900">{doneInfo.contacts}</strong>
            </div>
            <div>
              <span className="text-slate-500">Tồn đầu kỳ:</span>{' '}
              <strong className="text-slate-900">{doneInfo.inventory} món</strong>
            </div>
          </div>

          {doneInfo.backupExported && (
            <p className="rounded-xl bg-white/80 px-3 py-2 text-xs font-medium text-emerald-900">
              App đã tự động tải về 1 file sao lưu JSON của dữ liệu cũ trước khi thay thế.
            </p>
          )}

          <button
            type="button"
            onClick={onBack}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-emerald-600 text-base font-bold text-white active:bg-emerald-700"
          >
            Quay lại màn hình Quản lý
          </button>
        </div>
      )}

      {/* Bước 1: Chưa chọn file */}
      {!parsed && !doneInfo && (
        <div className="space-y-4">
          {requiresTwoStepDangerGuard && (
            <div className="rounded-2xl border-2 border-rose-400 bg-rose-50 p-4 text-sm text-rose-950 space-y-1.5">
              <div className="flex items-start gap-2 font-extrabold text-rose-800">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                <span>Nhập Excel lần nữa sẽ tạo bản trùng trên TẤT CẢ các máy!</span>
              </div>
              <p className="text-xs leading-relaxed text-rose-900">
                {syncEnabled
                  ? 'App đang bật Đồng bộ Google Drive. '
                  : ''}
                {hasExistingData
                  ? `Máy hiện đang có ${existingCounts?.apartments ?? 0} căn hộ và ${existingCounts?.jobs ?? 0} việc. `
                  : ''}
                Chức năng Nhập từ Excel <strong>chỉ nên dùng 1 lần duy nhất</strong> lúc khởi tạo ban đầu. Nếu máy khác đã có dữ liệu, hãy dùng <strong>Đồng bộ Google Drive</strong> thay vì nhập Excel lại!
              </p>
            </div>
          )}

          <div className="rounded-3xl border-2 border-dashed border-sky-300 bg-white p-6 text-center shadow-xs">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-sky-50 text-sky-600">
              <FileSpreadsheet className="h-9 w-9" />
            </div>
            <h3 className="mt-3 text-lg font-extrabold text-slate-900">
              Chọn file Excel công việc của bạn
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
              Hỗ trợ file <strong>.xlsx</strong> gồm Trang tính 1 (nhật ký việc), Trang tính 2 (Sổ tay) và Trang tính 3 (tồn đầu kỳ). Toàn bộ xử lý diễn ra ngay trên điện thoại.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="mt-5 flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-bold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
            >
              <Upload className="h-5 w-5" />
              {busy ? 'Đang đọc file Excel...' : 'Chọn file Excel (.xlsx)'}
            </button>
          </div>
        </div>
      )}

      {/* Bước 2: Màn hình XEM TRƯỚC chi tiết trước khi ghi */}
      {parsed && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm">
            <div className="font-bold text-sky-950">Đang xem trước: {fileName}</div>
            <div className="mt-0.5 text-xs text-sky-800">
              Chưa lưu vào app. Hãy kiểm tra các con số bên dưới rồi bấm xác nhận ở cuối trang.
            </div>
          </div>

          {/* Tổng quan số lượng */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5">
              <div className="text-xs text-slate-500">Công việc đọc được</div>
              <div className="mt-0.5 text-2xl font-extrabold text-slate-900">{parsed.jobs.length}</div>
              <div className="text-[11px] text-slate-500">
                Đã xong: <strong>{parsed.totalsDone.jobCount}</strong> • Bỏ trống: {parsed.skippedEmptyRows}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5">
              <div className="text-xs text-slate-500">Căn hộ / Máy lọc</div>
              <div className="mt-0.5 text-2xl font-extrabold text-sky-700">
                {parsed.apartments.length} / {parsed.machines.length}
              </div>
              <div className="text-[11px] text-slate-500">
                Khách hàng: <strong>{parsed.contacts.length}</strong>
              </div>
            </div>
          </div>

          {/* Đối chiếu Tài chính */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">Đối chiếu tài chính</h3>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                  isFinancialExact
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {isFinancialExact ? 'Khớp 100% Excel' : 'Có chênh lệch'}
              </span>
            </div>

            <div className="rounded-2xl bg-slate-50 p-3 text-sm space-y-1.5">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Việc "Đã xong" ({parsed.totalsDone.jobCount} việc)
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Doanh thu (giá thu):</span>
                <strong className="text-slate-900">{formatMoney(parsed.totalsDone.collected)}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Vốn vật tư thuần:</span>
                <strong className="text-slate-900">{formatMoney(parsed.totalsDone.materialCost)}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Hoa hồng giới thiệu:</span>
                <strong className="text-amber-700">{formatMoney(parsed.totalsDone.commission)}</strong>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-1.5">
                <span className="font-bold text-slate-800">Lợi nhuận (Đã xong):</span>
                <strong className="text-base text-emerald-700">
                  {formatMoney(parsed.totalsDone.profit)}
                </strong>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-100 p-3 text-xs space-y-1 text-slate-600">
              <div className="font-bold text-slate-700">
                Toàn bộ {parsed.totalsAll.jobCount} dòng (đối chiếu tổng file Excel):
              </div>
              <div className="flex justify-between">
                <span>Tổng thu:</span>
                <strong>{formatMoney(parsed.totalsAll.collected)}</strong>
              </div>
              <div className="flex justify-between">
                <span>Vốn thuần + Hoa hồng:</span>
                <strong>
                  {formatMoney(parsed.totalsAll.materialCost)} + {formatMoney(parsed.totalsAll.commission)} ={' '}
                  {formatMoney(parsed.totalsAll.costPlusCommission)}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Tổng lợi nhuận toàn file:</span>
                <strong className="text-slate-900">{formatMoney(parsed.totalsAll.profit)}</strong>
              </div>
            </div>
          </section>

          {/* Tồn đầu kỳ (Trang tính 3) & Sổ tay (Trang tính 2) */}
          <section className="rounded-3xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden shadow-xs">
            <div className="p-4">
              <button
                type="button"
                onClick={() => setShowInvDetail((v) => !v)}
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700">
                    <Boxes className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="font-bold text-slate-900">
                      Tồn kho đầu kỳ: {parsed.inventory.length} mặt hàng
                    </div>
                    <div className="text-xs text-slate-500">
                      Ghi vào lịch sử kho (đầu kỳ) • Tạo mới {parsed.newMaterials.length} vật tư lạ
                    </div>
                  </div>
                </div>
                <ChevronDown
                  className={`h-5 w-5 text-slate-400 transition-transform ${showInvDetail ? 'rotate-180' : ''}`}
                />
              </button>

              {showInvDetail && (
                <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-xs">
                  {parsed.inventory.map((inv) => {
                    const isNew = parsed.newMaterials.some((m) => m.id === inv.materialId);
                    return (
                      <div
                        key={inv.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800">
                            {inv.name} ({inv.quantity} {inv.unit})
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Ánh xạ: {allMaterialsMap.get(inv.materialId ?? '') ?? inv.name}
                            {inv.recordedDate ? ` • Ngày ${formatDateVN(inv.recordedDate)}` : ''}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isNew ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {isNew ? 'Tạo mới' : 'Khớp sẵn'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-4">
              <button
                type="button"
                onClick={() => setShowNotebookDetail((v) => !v)}
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                    <BookOpen className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="font-bold text-slate-900">
                      Sổ tay (Trang tính 2): {parsed.notebook.length} mục ghi chú
                    </div>
                    <div className="text-xs text-slate-500">
                      Lịch thay lõi khuyến nghị & ghi chú báo giá tham khảo
                    </div>
                  </div>
                </div>
                <ChevronDown
                  className={`h-5 w-5 text-slate-400 transition-transform ${showNotebookDetail ? 'rotate-180' : ''}`}
                />
              </button>

              {showNotebookDetail && (
                <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-xs text-slate-700">
                  {parsed.notebook.map((n) => (
                    <div key={n.id} className="rounded-xl bg-slate-50 p-3">
                      <div className="font-bold text-slate-900">{n.title}</div>
                      <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-600">
                        {n.content}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Danh sách Mục Cần kiểm tra theo loại */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              <h3 className="text-base font-bold text-slate-900">Mục "Cần kiểm tra" theo loại</h3>
            </div>
            <div className="divide-y divide-slate-100 text-sm">
              {REVIEW_LABELS.map(({ key, label }) => {
                const count = parsed.reviewBreakdown[key];
                return (
                  <div key={key} className="flex items-center justify-between gap-2 py-2">
                    <span className="text-slate-700">{label}</span>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        count > 0 ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-400'
                      }`}
                    >
                      {count}
                    </span>
                  </div>
                );
              })}
            </div>

            {parsed.mergeCandidates.length > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowMergeDetail((v) => !v)}
                  className="flex w-full items-center justify-between rounded-xl bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-900 border border-amber-200"
                >
                  <span className="flex items-center gap-1.5">
                    <GitMerge className="h-4 w-4" />
                    Xem {parsed.mergeCandidates.length} nhóm nghi trùng mã căn (chưa tự gộp)
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showMergeDetail ? 'rotate-180' : ''}`}
                  />
                </button>
                {showMergeDetail && (
                  <div className="mt-2 space-y-1.5 text-xs">
                    {parsed.mergeCandidates.map((mc) => {
                      const codes = mc.apartmentIds
                        .map((id) => parsed.apartments.find((a) => a.id === id)?.unitCode ?? id)
                        .join('  ↔  ');
                      return (
                        <div key={mc.id} className="rounded-xl bg-slate-50 px-3 py-2 text-slate-700">
                          <strong>
                            {mc.project} ({mc.normalizedKey}):
                          </strong>{' '}
                          {codes}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Nút xác nhận (cảnh báo đỏ 2 bước + gõ NHAP LAI khi đã đồng bộ hoặc đã có dữ liệu) */}
          {requiresTwoStepDangerGuard ? (
            <section className="rounded-3xl border-2 border-rose-500 bg-rose-50 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-rose-950">
                <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-rose-600" />
                <div className="space-y-1">
                  <div className="text-sm font-black text-rose-800">
                    {syncEnabled && hasExistingData
                      ? 'Đang bật đồng bộ — đã khóa "Xóa hết rồi nhập lại"'
                      : 'Nhập Excel lần nữa sẽ xóa sạch dữ liệu cũ trên máy'}
                  </div>
                  <p className="text-xs leading-relaxed text-rose-900">
                    {syncEnabled && hasExistingData
                      ? 'Hãy tắt đồng bộ Google Drive trước hoặc dùng Khôi phục từ file sao lưu. Xóa hết khi đang bật đồng bộ sẽ làm dữ liệu cũ từ máy kia hồi sinh hoặc lệch giữa 2 máy.'
                      : hasExistingData
                        ? 'Xóa hết sẽ dọn toàn bộ dữ liệu làm việc (giữ nguyên cấu hình, VietQR, khóa AI) và tự tải file sao lưu JSON trước khi nhập. Nên sao lưu lên Drive trước nếu cần.'
                        : 'Khi đang bật đồng bộ Google Drive, dữ liệu nhập sẽ tự đồng bộ lên máy còn lại.'}
                  </p>
                </div>
              </div>

              {hasExistingData && existingCounts?.wipeSummary && (
                <div className="rounded-2xl border border-rose-200 bg-white p-3 text-xs text-slate-700 space-y-1">
                  <div className="font-extrabold text-rose-800">
                    Số bản ghi sẽ bị xóa ({existingCounts.wipeSummary.total} bản ghi — giữ nguyên Cài đặt & VietQR):
                  </div>
                  {existingCounts.wipeSummary.groups.map((g) => (
                    <div key={g.key} className="flex items-center justify-between gap-2">
                      <span>{g.label}</span>
                      <span className="font-bold text-slate-900">{g.count}</span>
                    </div>
                  ))}
                </div>
              )}

              {syncEnabled && hasExistingData ? (
                <div className="rounded-2xl border border-rose-300 bg-white px-3.5 py-3 text-xs font-bold text-rose-800">
                  Không thể bấm "Xóa hết rồi nhập lại" khi đồng bộ đang bật. Hãy vào Thêm → Đồng bộ và sao lưu để tắt đồng bộ hoặc Khôi phục từ bản sao lưu.
                </div>
              ) : dangerStep <= 1 ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDangerStep(2)}
                  className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-rose-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-sm active:bg-rose-700"
                >
                  Bước 1/2: Tôi hiểu rủi ro, mở bước xác nhận cuối
                </button>
              ) : (
                <div className="space-y-2.5 rounded-2xl border border-rose-300 bg-white p-3">
                  <label className="block text-xs font-extrabold text-rose-800">
                    Bước 2/2: Gõ chính xác <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono">NHAP LAI</span> để mở khóa nút nhập:
                  </label>
                  <input
                    type="text"
                    value={reimportConfirmText}
                    onChange={(e) => setReimportConfirmText(e.target.value)}
                    placeholder="Gõ NHAP LAI"
                    autoCapitalize="characters"
                    className="h-12 w-full rounded-xl border-2 border-rose-300 px-3.5 text-center font-mono text-base font-black tracking-widest text-rose-900 focus:border-rose-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy || !isConfirmCodeValid}
                    onClick={() => handleConfirmImport(hasExistingData)}
                    className="flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-rose-600 px-4 py-3 text-sm font-extrabold text-white shadow-sm active:bg-rose-700 disabled:bg-slate-300 disabled:text-slate-500"
                  >
                    {busy
                      ? 'Đang sao lưu & nhập lại...'
                      : hasExistingData
                        ? 'Xóa hết rồi nhập lại (tự tải sao lưu JSON trước)'
                        : 'Xác nhận nhập Excel lên máy & đồng bộ'}
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setParsed(null);
                  setDangerStep(0);
                  setReimportConfirmText('');
                }}
                className="flex h-12 w-full items-center justify-center rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Hủy (giữ nguyên dữ liệu hiện tại)
              </button>
            </section>
          ) : (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleConfirmImport(false)}
                className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-base font-extrabold text-white shadow-md active:bg-emerald-700 disabled:opacity-60"
              >
                <CheckCircle2 className="h-5 w-5" />
                {busy ? 'Đang lưu vào điện thoại...' : 'Xác nhận nhập vào app'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setParsed(null)}
                className="flex h-12 w-full items-center justify-center rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Hủy / Chọn file khác
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
