import type { AiFeatureKey, AiLearningExample, AiPeriodicRun } from '../types/models.ts';
import { newUUID } from '../utils/uuid.ts';

const AI_LOGS_LS_KEY = 'mln_ai_logs_v1';
const AI_MONTHLY_USAGE_LS_KEY = 'mln_ai_monthly_usage_v1';
export const MAX_AI_LOGS = 50;
export const MAX_LEARNING_EXAMPLES_PER_FEATURE = 20;

export const AI_FEATURE_LABELS: Record<AiFeatureKey, string> = {
  voice_quick_entry: 'Nói / Gõ nhập liệu nhanh',
  bill_scanner: 'Chụp hóa đơn nhập hàng',
  machine_label_scanner: 'Chụp tem máy / lõi lọc',
  message_rewrite: 'Viết lại tin nhắn Zalo',
  customer_chat_reader: 'Đọc tin khách & gợi ý trả lời',
  bank_transfer_reader: 'Đọc ảnh chuyển khoản ngân hàng',
  receipt_comment: 'Nhận xét tình trạng máy trên phiếu',
  tds_reader: 'Đọc chỉ số bút đo TDS từ ảnh',
  troubleshooter: 'Chẩn đoán sự cố & vật tư nên mang',
  morning_briefing: 'Bản tin buổi sáng (ưu tiên hôm nay)',
  care_message_composer: 'Soạn tin chăm sóc riêng từng khách',
  customer_tagger: 'Phân loại nhãn khách hàng theo lô',
  stats_voice_qa: 'Hỏi số liệu kinh doanh bằng lời',
  knowledge_qa: 'Hỏi đáp Sổ tay & Kỹ thuật',
  report_commentary: 'Nhận xét báo cáo thống kê & kho',
  social_post_proposal: 'Đề xuất đăng bài nhóm',
};

export interface AiCallLogEntry {
  id: string;
  timestamp: string;
  feature: AiFeatureKey | 'test_key';
  model: string;
  ok: boolean;
  durationMs: number;
  summary: string;
  errorCode?: string;
}

export interface AiMonthlyUsageMap {
  [monthKey: string]: {
    total: number;
    success: number;
    errors: number;
    byFeature: Record<string, number>;
  };
}

function safeReadLS<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteLS(key: string, value: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota error
  }
}

export function loadAiLogs(): AiCallLogEntry[] {
  return safeReadLS<AiCallLogEntry[]>(AI_LOGS_LS_KEY, []);
}

export function loadAiMonthlyUsage(): AiMonthlyUsageMap {
  return safeReadLS<AiMonthlyUsageMap>(AI_MONTHLY_USAGE_LS_KEY, {});
}

export function clearAiLogs(): void {
  safeWriteLS(AI_LOGS_LS_KEY, []);
}

export function appendAiCallLog(entry: Omit<AiCallLogEntry, 'id' | 'timestamp'>): AiCallLogEntry {
  const nowISO = new Date().toISOString();
  const full: AiCallLogEntry = {
    id: newUUID(),
    timestamp: nowISO,
    ...entry,
  };

  const prevLogs = loadAiLogs();
  const nextLogs = [full, ...prevLogs].slice(0, MAX_AI_LOGS);
  safeWriteLS(AI_LOGS_LS_KEY, nextLogs);

  const monthKey = nowISO.slice(0, 7);
  const usage = loadAiMonthlyUsage();
  const cur = usage[monthKey] ?? { total: 0, success: 0, errors: 0, byFeature: {} };
  cur.total += 1;
  if (entry.ok) cur.success += 1;
  else cur.errors += 1;
  cur.byFeature[entry.feature] = (cur.byFeature[entry.feature] ?? 0) + 1;
  usage[monthKey] = cur;
  safeWriteLS(AI_MONTHLY_USAGE_LS_KEY, usage);

  return full;
}

export function getCurrentMonthAiUsage(monthKey = new Date().toISOString().slice(0, 7)): {
  total: number;
  success: number;
  errors: number;
  byFeature: Record<string, number>;
} {
  const map = loadAiMonthlyUsage();
  return map[monthKey] ?? { total: 0, success: 0, errors: 0, byFeature: {} };
}

/**
 * Nguyên tắc #7 (hàm thuần để test):
 * Thêm 1 cặp ví dụ học mới cho `feature` và giữ tối đa 20 ví dụ gần nhất (các ví dụ cũ hơn đánh dấu tombstone để đồng bộ).
 */
export function buildPrunedLearningExamples(params: {
  existing: AiLearningExample[];
  feature: AiFeatureKey;
  inputSummary: string;
  correctedOutput: string;
  deviceId: string;
  nowISO: string;
  maxPerFeature?: number;
}): {
  newExample: AiLearningExample;
  toSoftDelete: AiLearningExample[];
  keptActiveForFeature: AiLearningExample[];
} {
  const limit = params.maxPerFeature ?? MAX_LEARNING_EXAMPLES_PER_FEATURE;
  const newExample: AiLearningExample = {
    id: newUUID(),
    feature: params.feature,
    inputSummary: params.inputSummary.trim().slice(0, 220),
    correctedOutput: params.correctedOutput.trim().slice(0, 320),
    createdAt: params.nowISO,
    updatedAt: params.nowISO,
    deviceId: params.deviceId,
    deleted: false,
  };

  const activeSameFeature = [
    newExample,
    ...params.existing.filter((e) => !e.deleted && e.feature === params.feature),
  ].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  const keptActiveForFeature = activeSameFeature.slice(0, limit);
  const toSoftDelete = activeSameFeature.slice(limit).map((old) => ({
    ...old,
    deleted: true,
    updatedAt: params.nowISO,
    deviceId: params.deviceId,
  }));

  return { newExample, toSoftDelete, keptActiveForFeature };
}

/**
 * Nguyên tắc #12 (chống tạo trùng giữa 2 máy cho việc AI định kỳ 6C/6D):
 * Chỉ được chạy sau khi đồng bộ xong và máy kia chưa tạo bản ghi kỳ `${feature}__${periodKey}`.
 */
export function shouldRunPeriodicAiTask(params: {
  feature: string;
  periodKey: string;
  syncEnabled: boolean;
  syncCompletedAfterOpen: boolean;
  existingRuns: AiPeriodicRun[];
}): { allowed: boolean; reason: string; runId: string } {
  const runId = `${params.feature}__${params.periodKey}`;
  if (params.syncEnabled && !params.syncCompletedAfterOpen) {
    return { allowed: false, reason: 'Đang chờ đồng bộ Google Drive hoàn tất', runId };
  }
  const alreadyDone = params.existingRuns.some(
    (r) => !r.deleted && (r.id === runId || (r.feature === params.feature && r.periodKey === params.periodKey))
  );
  if (alreadyDone) {
    return { allowed: false, reason: 'Kỳ này đã được tạo trước đó (có thể từ máy kia)', runId };
  }
  return { allowed: true, reason: 'Hợp lệ để chạy', runId };
}
