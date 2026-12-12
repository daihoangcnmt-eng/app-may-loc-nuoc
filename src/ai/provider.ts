import type { AiModelOption } from '../types/models.ts';

export type AiErrorCode =
  | 'missing_api_key'
  | 'offline'
  | 'invalid_api_key'
  | 'quota_exceeded'
  | 'timeout'
  | 'network_error'
  | 'server_error'
  | 'invalid_json'
  | 'blurry_or_empty'
  | 'unknown_error';

export class AiFriendlyError extends Error {
  code: AiErrorCode;
  httpStatus?: number;
  rawDetail?: string;

  constructor(code: AiErrorCode, message: string, options?: { httpStatus?: number; rawDetail?: string }) {
    super(message);
    this.name = 'AiFriendlyError';
    this.code = code;
    this.httpStatus = options?.httpStatus;
    this.rawDetail = options?.rawDetail;
  }
}

export interface AiInlineMediaPart {
  mimeType: string;
  base64Data: string;
}

export interface AiGenerateRequest {
  apiKey: string;
  model: string;
  prompt: string;
  media?: AiInlineMediaPart[];
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
}

export interface AiGenerateResult {
  rawText: string;
  json: unknown;
  modelUsed: string;
  durationMs: number;
}

/** Lớp trung gian AIProvider (mục 3.8) để sau này dễ đổi sang khóa trả phí hoặc Claude */
export interface AIProvider {
  readonly id: string;
  listModels(apiKey: string): Promise<AiModelOption[]>;
  generateStructuredJSON(req: AiGenerateRequest): Promise<AiGenerateResult>;
}

export type FetchLike = typeof fetch;

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_DELAY_MS = 2_500;

/** Chọn model nhanh & rẻ làm mặc định từ danh sách API trả về (KHÔNG gắn cứng 1 tên duy nhất) */
export function pickRecommendedFastModel(models: AiModelOption[]): string {
  const ids = models.map((m) => m.id);
  const preferredOrder = [
    (id: string) => /gemini-2\.5-flash-lite/i.test(id),
    (id: string) => /gemini-2\.5-flash(?!-pro)/i.test(id) && !/preview|exp|tts|image/i.test(id),
    (id: string) => /gemini-2\.0-flash-lite/i.test(id),
    (id: string) => /gemini-2\.0-flash(?!-thinking)/i.test(id) && !/exp|image/i.test(id),
    (id: string) => /flash/i.test(id) && !/image|tts|audio/i.test(id),
  ];
  for (const matcher of preferredOrder) {
    const hit = ids.find(matcher);
    if (hit) return hit;
  }
  return ids[0] || 'gemini-2.5-flash';
}

/** Chọn model Pro cho nút "Đọc lại kỹ hơn" (mục 3.8) */
export function pickRecommendedProModel(models: AiModelOption[], fallbackFast?: string): string {
  const ids = models.map((m) => m.id);
  const preferredOrder = [
    (id: string) => /gemini-2\.5-pro/i.test(id) && !/exp/i.test(id),
    (id: string) => /gemini-2\.5-pro/i.test(id),
    (id: string) => /pro/i.test(id) && !/vision-only|embedding/i.test(id),
  ];
  for (const matcher of preferredOrder) {
    const hit = ids.find(matcher);
    if (hit) return hit;
  }
  return fallbackFast || ids[0] || 'gemini-2.5-pro';
}

/** Bóc tách JSON an toàn kể cả khi model bọc thêm ```json ... ``` */
export function parseSafeJSONFromAiText(rawText: string): unknown {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new AiFriendlyError(
      'blurry_or_empty',
      'AI không đọc được nội dung (ảnh có thể bị mờ hoặc âm thanh quá nhỏ). Bạn thử chụp/nói lại rõ hơn nhé!'
    );
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    // Thử cắt từ dấu { đầu đến } cuối phòng trường hợp model kèm câu giải thích ngắn
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        // Rơi xuống báo lỗi chuẩn
      }
    }
    throw new AiFriendlyError(
      'invalid_json',
      'AI trả về dữ liệu chưa đúng cấu trúc JSON. Bạn bấm thử lại giúp mình nhé!',
      { rawDetail: trimmed.slice(0, 240) }
    );
  }
}

export function mapHttpErrorToFriendly(status: number, bodyText: string): AiFriendlyError {
  const lower = (bodyText || '').toLowerCase();
  if (
    status === 400 &&
    (lower.includes('api key') || lower.includes('api_key_invalid') || lower.includes('invalid argument'))
  ) {
    return new AiFriendlyError(
      'invalid_api_key',
      'Khóa API Gemini chưa đúng. Hãy kiểm tra lại khóa trong Cài đặt → Trợ lý AI.',
      { httpStatus: status, rawDetail: bodyText.slice(0, 300) }
    );
  }
  if (status === 401 || status === 403) {
    return new AiFriendlyError(
      'invalid_api_key',
      'Khóa API Gemini bị từ chối hoặc chưa bật quyền. Hãy kiểm tra lại khóa ở Google AI Studio.',
      { httpStatus: status, rawDetail: bodyText.slice(0, 300) }
    );
  }
  if (status === 429) {
    return new AiFriendlyError(
      'quota_exceeded',
      'Khóa Gemini miễn phí đang hết hạn mức tạm thời (429). Đợi 1 phút rồi thử lại hoặc đổi model nhẹ hơn nhé!',
      { httpStatus: status, rawDetail: bodyText.slice(0, 300) }
    );
  }
  if (status >= 500) {
    return new AiFriendlyError(
      'server_error',
      'Máy chủ Google Gemini đang quá tải tạm thời (5xx). Bạn thử lại sau vài giây nhé!',
      { httpStatus: status, rawDetail: bodyText.slice(0, 300) }
    );
  }
  return new AiFriendlyError(
    'unknown_error',
    `Không gọi được AI (mã lỗi ${status}). Bạn thử lại sau nhé!`,
    { httpStatus: status, rawDetail: bodyText.slice(0, 300) }
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GeminiProvider implements AIProvider {
  readonly id = 'gemini';
  private fetchImpl: FetchLike;
  private retryDelayMs: number;
  private queueTail: Promise<unknown> = Promise.resolve();

  constructor(options?: { fetchImpl?: FetchLike; retryDelayMs?: number }) {
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args));
    this.retryDelayMs = options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  /** Hàng đợi tuần tự: mỗi thời điểm chỉ chạy 1 yêu cầu AI (Nguyên tắc #3) */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queueTail.then(task, task);
    this.queueTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new AiFriendlyError(
          'timeout',
          'AI phản hồi quá lâu (quá 30 giây). Bạn kiểm tra mạng và thử lại nhé!'
        );
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AiFriendlyError(
          'timeout',
          'AI phản hồi quá lâu (quá 30 giây). Bạn kiểm tra mạng và thử lại nhé!'
        );
      }
      throw new AiFriendlyError(
        'network_error',
        'Lỗi kết nối mạng khi gọi Google Gemini. Kiểm tra Wi-Fi/4G rồi thử lại nhé!',
        { rawDetail: err instanceof Error ? err.message : String(err) }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async listModels(apiKey: string): Promise<AiModelOption[]> {
    const key = apiKey.trim();
    if (!key) {
      throw new AiFriendlyError('missing_api_key', 'Bạn chưa nhập khóa API Gemini trong Cài đặt.');
    }
    const url = `${GEMINI_API_BASE}/models?key=${encodeURIComponent(key)}`;
    const res = await this.fetchWithTimeout(url, { method: 'GET' }, 15_000);
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw mapHttpErrorToFriendly(res.status, txt);
    }
    const data = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const filtered = (data.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => ({
        id: (m.name || '').replace(/^models\//, ''),
        displayName: m.displayName || (m.name || '').replace(/^models\//, ''),
        description: m.description,
      }))
      .filter((m) => Boolean(m.id) && /gemini/i.test(m.id));

    return filtered;
  }

  async generateStructuredJSON(req: AiGenerateRequest): Promise<AiGenerateResult> {
    const key = req.apiKey.trim();
    if (!key) {
      throw new AiFriendlyError('missing_api_key', 'Chưa nhập khóa API Gemini. Vào Thêm → Trợ lý AI để nhập khóa miễn phí.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new AiFriendlyError('offline', 'Đang mất mạng — tính năng AI cần có kết nối Internet.');
    }

    return this.enqueue(async () => {
      const startedAt = Date.now();
      const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const modelId = req.model.replace(/^models\//, '') || 'gemini-2.5-flash';
      const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`;

      const parts: Array<Record<string, unknown>> = [{ text: req.prompt }];
      for (const m of req.media ?? []) {
        parts.push({
          inline_data: {
            mime_type: m.mimeType,
            data: m.base64Data,
          },
        });
      }

      const body = JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: req.temperature ?? 0.2,
          responseMimeType: 'application/json',
          ...(req.responseSchema ? { responseSchema: req.responseSchema } : {}),
        },
      });

      let lastErr: AiFriendlyError | null = null;

      // Thử tối đa 2 lần: lần 1 + thử lại 1 lần sau vài giây nếu lỗi mạng / 429 / 5xx (Nguyên tắc #3)
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          await sleep(this.retryDelayMs);
        }

        try {
          const res = await this.fetchWithTimeout(
            url,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body,
            },
            timeoutMs
          );

          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            const friendly = mapHttpErrorToFriendly(res.status, errBody);
            const retryable = friendly.code === 'quota_exceeded' || friendly.code === 'server_error';
            if (retryable && attempt === 0) {
              lastErr = friendly;
              continue;
            }
            throw friendly;
          }

          const payload = (await res.json()) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string }> };
              finishReason?: string;
            }>;
          };

          const rawText =
            payload.candidates?.[0]?.content?.parts
              ?.map((p) => p.text || '')
              .join('')
              .trim() ?? '';

          const json = parseSafeJSONFromAiText(rawText);
          return {
            rawText,
            json,
            modelUsed: modelId,
            durationMs: Date.now() - startedAt,
          };
        } catch (err) {
          const friendly =
            err instanceof AiFriendlyError
              ? err
              : new AiFriendlyError(
                  'unknown_error',
                  err instanceof Error ? err.message : 'Lỗi không xác định khi gọi AI.'
                );
          if (friendly.code === 'network_error' && attempt === 0) {
            lastErr = friendly;
            continue;
          }
          throw friendly;
        }
      }

      throw (
        lastErr ??
        new AiFriendlyError('unknown_error', 'Không nhận được phản hồi từ Google Gemini.')
      );
    });
  }
}

export const defaultAiProvider = new GeminiProvider();
