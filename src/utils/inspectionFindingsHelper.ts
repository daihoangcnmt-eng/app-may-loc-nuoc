import type { Job, ServiceType } from '../types/models.ts';
import type { TroubleshootCause } from '../ai/schemas.ts';

export interface SelectedCauseDraft {
  checked: boolean;
  receiptText: string;
}

/**
 * Làm sạch 1 dòng "Kết quả kiểm tra" gửi khách:
 * - Bỏ ký tự đầu dòng thừa (•, -, *, 1., 2)), gộp khoảng trắng/xuống dòng về 1 dòng gọn.
 */
export function sanitizeInspectionFindingLine(raw: string): string {
  return (raw || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^\s*(?:[-•*–—]+|\d+[.)])\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Chuẩn hóa danh sách "Kết quả kiểm tra": bỏ dòng trống, bỏ trùng (không phân biệt hoa/thường), giữ đúng thứ tự.
 */
export function normalizeInspectionFindings(lines?: string[]): string[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of lines) {
    if (typeof raw !== 'string') continue;
    const clean = sanitizeInspectionFindingLine(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

/**
 * Gộp danh sách kết quả kiểm tra hiện có của việc (vd việc Hẹn lịch) với danh sách mới tích chọn.
 */
export function mergeInspectionFindings(
  existing?: string[],
  incoming?: string[]
): string[] {
  return normalizeInspectionFindings([...(existing ?? []), ...(incoming ?? [])]);
}

/**
 * Khởi tạo trạng thái chọn cho danh sách nguyên nhân AI:
 * - Mặc định KHÔNG tích nguyên nhân nào (`checked: false`).
 * - Câu in trên phiếu mặc định = tiêu đề nguyên nhân (`cause.title`), tuyệt đối KHÔNG chứa mức khả năng hay cách kiểm tra.
 */
export function createInitialCauseSelections(
  causes: TroubleshootCause[]
): Record<number, SelectedCauseDraft> {
  const map: Record<number, SelectedCauseDraft> = {};
  causes.forEach((c, idx) => {
    map[idx] = {
      checked: false,
      receiptText: sanitizeInspectionFindingLine(c.title),
    };
  });
  return map;
}

/**
 * Trích xuất ĐÚNG các nguyên nhân đã tích + nguyên nhân gõ tay để đưa vào Phiếu dịch vụ.
 * Tuyệt đối KHÔNG lấy mức khả năng (likelihood), cách kiểm tra (checkSteps), câu cảnh báo AI (disclaimer),
 * tồn kho hay giá vốn.
 */
export function buildInspectionFindingsFromSelection(params: {
  causes: TroubleshootCause[];
  selections: Record<number, SelectedCauseDraft>;
  customFindings?: string[];
}): string[] {
  const lines: string[] = [];
  params.causes.forEach((c, idx) => {
    const sel = params.selections[idx];
    if (!sel?.checked) return;
    const text = sanitizeInspectionFindingLine(sel.receiptText || c.title);
    if (text) lines.push(text);
  });
  for (const custom of params.customFindings ?? []) {
    const clean = sanitizeInspectionFindingLine(custom);
    if (clean) lines.push(clean);
  }
  return normalizeInspectionFindings(lines);
}

/**
 * Tìm việc chưa xong dạng Lịch hẹn (`status === 'hen'`) duy nhất của 1 căn hộ.
 * - Chỉ trả về việc đó khi căn có ĐÚNG 1 việc `hen` chưa xóa để hỏi 1 câu "Gắn vào việc này?".
 * - Có 0 hoặc >= 2 việc `hen` -> trả `null` (mở tạo việc mới).
 */
export function findSingleScheduledJobForApartment(
  jobs: Job[],
  apartmentId?: string
): Job | null {
  if (!apartmentId) return null;
  const scheduled = jobs.filter(
    (j) => !j.deleted && j.apartmentId === apartmentId && j.status === 'hen'
  );
  return scheduled.length === 1 ? scheduled[0] : null;
}

export interface TroubleshooterJobPrefillOutput {
  jobId?: string;
  apartmentId?: string;
  machineId?: string;
  serviceTypes: ServiceType[];
  status?: Job['status'];
  notes?: string;
  symptoms?: string[];
  suggestedMaterialIds?: string[];
  inspectionFindings: string[];
}

/**
 * Dựng dữ liệu điền sẵn sang Form việc (QuickJobForm) khi bấm "Đưa vào phiếu dịch vụ":
 * - Nếu `attachToJob` được chọn: giữ nguyên lịch hẹn, gộp thêm dịch vụ Sửa chữa & Kết quả kiểm tra.
 * - Nếu tạo mới: điền sẵn căn, máy, dịch vụ Sửa chữa, triệu chứng, vật tư gợi ý và Kết quả kiểm tra.
 */
export function buildTroubleshooterToJobPrefill(params: {
  apartmentId?: string;
  machineId?: string;
  selectedSymptoms: string[];
  description?: string;
  chosenMaterialIds: string[];
  inspectionFindings: string[];
  attachToJob?: Job | null;
}): TroubleshooterJobPrefillOutput {
  const cleanFindings = normalizeInspectionFindings(params.inspectionFindings);

  if (params.attachToJob) {
    const existing = params.attachToJob;
    const mergedServices: ServiceType[] = Array.from(
      new Set<ServiceType>([...(existing.serviceTypes ?? []), 'sua_chua'])
    );
    const mergedSymptoms = Array.from(
      new Set([...(existing.symptoms ?? []), ...params.selectedSymptoms].filter(Boolean))
    );
    const mergedMatIds = Array.from(
      new Set([...(existing.suggestedMaterialIds ?? []), ...params.chosenMaterialIds].filter(Boolean))
    );
    return {
      jobId: existing.id,
      apartmentId: existing.apartmentId,
      machineId: existing.machineId || params.machineId,
      serviceTypes: mergedServices,
      symptoms: mergedSymptoms.length > 0 ? mergedSymptoms : undefined,
      suggestedMaterialIds: mergedMatIds.length > 0 ? mergedMatIds : undefined,
      inspectionFindings: mergeInspectionFindings(existing.inspectionFindings, cleanFindings),
    };
  }

  const noteText = [
    params.selectedSymptoms.length > 0 ? `Triệu chứng: ${params.selectedSymptoms.join(', ')}` : '',
    (params.description || '').trim(),
  ]
    .filter(Boolean)
    .join(' — ');

  return {
    apartmentId: params.apartmentId || undefined,
    machineId: params.machineId || undefined,
    serviceTypes: ['sua_chua'],
    status: 'hen',
    notes: noteText || undefined,
    symptoms: params.selectedSymptoms.length > 0 ? params.selectedSymptoms : undefined,
    suggestedMaterialIds:
      params.chosenMaterialIds.length > 0 ? params.chosenMaterialIds : undefined,
    inspectionFindings: cleanFindings,
  };
}
