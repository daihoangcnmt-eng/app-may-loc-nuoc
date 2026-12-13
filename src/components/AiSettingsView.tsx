import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Brain,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCircle2,
} from 'lucide-react';
import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  AiFeatureKey,
  AiFeatureToggles,
  BusinessProfile,
  DefaultVoiceTone,
} from '../types/models';
import {
  DEFAULT_AI_FEATURES,
  fetchAndCacheAiModels,
  getEffectiveAiFeatures,
  testAiConnection,
} from '../ai/aiActions';
import { AI_FEATURE_LABELS, getCurrentMonthAiUsage } from '../ai/aiLogs';
import { getLocalDeviceId } from '../utils/uuid';

interface AiSettingsViewProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
}

const ALL_FEATURE_KEYS: AiFeatureKey[] = [
  'voice_quick_entry',
  'bill_scanner',
  'machine_label_scanner',
  'message_rewrite',
  'customer_chat_reader',
  'bank_transfer_reader',
  'receipt_comment',
  'tds_reader',
  'troubleshooter',
  'morning_briefing',
  'care_message_composer',
  'customer_tagger',
  'stats_voice_qa',
  'knowledge_qa',
  'report_commentary',
];

const TONE_OPTIONS: Array<{ key: DefaultVoiceTone; label: string; desc: string }> = [
  { key: 'than_thien', label: 'Thân thiện', desc: 'Gần gũi, tự nhiên như người quen' },
  { key: 'lich_su', label: 'Lịch sự', desc: 'Trang trọng, chuyên nghiệp' },
  { key: 'ngan_gon', label: 'Ngắn gọn', desc: 'Đi thẳng vào giá & thời gian' },
];

export function AiSettingsView({ onBack, onNotify }: AiSettingsViewProps) {
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const learningCount =
    useLiveQuery(() => db.aiLearningExamples.filter((x) => !x.deleted).count(), []) ?? 0;

  // Khối 1: Cài đặt AI Gemini
  const [apiKeyInput, setApiKeyInput] = useState(settings.apiKey || '');
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState(settings.aiModel || '');
  const [selectedProModel, setSelectedProModel] = useState(settings.aiProModel || '');
  const [syncApiKey, setSyncApiKey] = useState(Boolean(settings.syncApiKeyEnabled));
  const [toggles, setToggles] = useState<AiFeatureToggles>(() => getEffectiveAiFeatures(settings));
  const [testingKey, setTestingKey] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [showGuide, setShowGuide] = useState(!settings.apiKey);

  // Khối 2: Hồ sơ của tôi
  const [displayName, setDisplayName] = useState(settings.businessProfile?.displayName || '');
  const [phone, setPhone] = useState(settings.businessProfile?.phone || '');
  const [zaloPhone, setZaloPhone] = useState(settings.businessProfile?.zaloPhone || '');
  const [serviceArea, setServiceArea] = useState(settings.businessProfile?.serviceArea || '');
  const [shortBio, setShortBio] = useState(settings.businessProfile?.shortBio || '');
  const [defaultTone, setDefaultTone] = useState<DefaultVoiceTone>(
    settings.businessProfile?.defaultTone || 'than_thien'
  );

  useEffect(() => {
    setApiKeyInput(settings.apiKey || '');
    setSelectedModel(settings.aiModel || '');
    setSelectedProModel(settings.aiProModel || '');
    setSyncApiKey(Boolean(settings.syncApiKeyEnabled));
    setToggles(getEffectiveAiFeatures(settings));
    setDisplayName(settings.businessProfile?.displayName || '');
    setPhone(settings.businessProfile?.phone || '');
    setZaloPhone(settings.businessProfile?.zaloPhone || '');
    setServiceArea(settings.businessProfile?.serviceArea || '');
    setShortBio(settings.businessProfile?.shortBio || '');
    setDefaultTone(settings.businessProfile?.defaultTone || 'than_thien');
  }, [settings.id, settings.sharedSettingsUpdatedAt, settings.apiKey]);

  const availableModels = settings.aiAvailableModels ?? [];
  const monthUsage = getCurrentMonthAiUsage();

  async function handleSaveAiConfig() {
    const cleanKey = apiKeyInput.trim();
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      apiKey: cleanKey || undefined,
      aiModel: selectedModel || settings.aiModel,
      aiProModel: selectedProModel || settings.aiProModel,
      aiFeatures: toggles,
      syncApiKeyEnabled: syncApiKey,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    onNotify('Đã lưu cài đặt AI Gemini!');
  }

  async function handleDeleteKey() {
    const ok = window.confirm('Xóa khóa API Gemini khỏi máy này?');
    if (!ok) return;
    setApiKeyInput('');
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      apiKey: undefined,
      syncApiKeyEnabled: false,
    });
    setSyncApiKey(false);
    setTestBanner(null);
    onNotify('Đã xóa khóa API Gemini khỏi máy.');
  }

  async function handleCheckAndLoadModels() {
    const key = apiKeyInput.trim();
    if (!key) {
      onNotify('Hãy dán khóa API Gemini trước khi bấm Kiểm tra.');
      return;
    }
    setTestingKey(true);
    setTestBanner(null);
    try {
      const res = await fetchAndCacheAiModels(key);
      setSelectedModel(res.recommendedFast);
      setSelectedProModel(res.recommendedPro);
      setTestBanner({
        ok: true,
        text: `Khóa hợp lệ! Đã tải ${res.models.length} model • Đang chọn: ${res.recommendedFast}`,
      });
      onNotify(`Đã tải ${res.models.length} model Gemini!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không kết nối được Gemini API.';
      setTestBanner({ ok: false, text: msg });
      onNotify(msg);
    } finally {
      setTestingKey(false);
    }
  }

  async function handleTestAiConnection() {
    const key = apiKeyInput.trim();
    if (!key) {
      onNotify('Hãy dán khóa API Gemini trước khi bấm Kiểm tra kết nối AI.');
      return;
    }
    setTestingConnection(true);
    setTestBanner(null);
    try {
      const res = await testAiConnection({
        apiKeyOverride: key,
        modelOverride: selectedModel || undefined,
      });
      setSelectedModel(res.modelUsed);
      const text = res.recoveredFrom
        ? `OK ✓ Kết nối AI thành công! Đã tự đổi từ model cũ (${res.recoveredFrom}) sang: ${res.modelUsed} (${res.durationMs}ms)`
        : `OK ✓ Kết nối AI thành công! Model đang dùng: ${res.modelUsed} (${res.durationMs}ms)`;
      setTestBanner({ ok: true, text });
      onNotify(`Kết nối AI OK • Model: ${res.modelUsed}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không kết nối được AI Gemini.';
      setTestBanner({ ok: false, text: `Lỗi kết nối AI: ${msg}` });
      onNotify(msg);
    } finally {
      setTestingConnection(false);
    }
  }

  async function handleToggleFeature(key: AiFeatureKey) {
    const next: AiFeatureToggles = {
      ...DEFAULT_AI_FEATURES,
      ...toggles,
      [key]: !toggles[key],
    };
    setToggles(next);
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      aiFeatures: next,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
  }

  async function handleSaveBusinessProfile(e: React.FormEvent) {
    e.preventDefault();
    const profile: BusinessProfile = {
      displayName: displayName.trim(),
      phone: phone.trim(),
      zaloPhone: zaloPhone.trim() || undefined,
      serviceArea: serviceArea.trim(),
      shortBio: shortBio.trim(),
      defaultTone,
    };
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      businessProfile: profile,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    onNotify('Đã lưu Hồ sơ của tôi (tự đồng bộ giữa 2 máy)!');
  }

  async function handleClearLearning() {
    if (learningCount === 0) return;
    const ok = window.confirm(`Xóa toàn bộ ${learningCount} ví dụ AI đã học từ các lần sửa trước?`);
    if (!ok) return;
    const all = await db.aiLearningExamples.filter((x) => !x.deleted).toArray();
    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    await db.aiLearningExamples.bulkPut(
      all.map((x) => ({ ...x, deleted: true, updatedAt: nowISO, deviceId }))
    );
    onNotify('Đã đặt lại bộ nhớ học của AI.');
  }

  return (
    <div className="space-y-4 pb-10">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <span
          className={`rounded-full px-3 py-1 text-xs font-extrabold ${
            settings.apiKey
              ? 'bg-emerald-100 text-emerald-800'
              : 'bg-amber-100 text-amber-900'
          }`}
        >
          {settings.apiKey ? 'AI sẵn sàng ✓' : 'Chưa nhập khóa AI'}
        </span>
      </div>

      {/* Mức dùng AI tháng này */}
      <section className="rounded-3xl bg-gradient-to-br from-violet-600 to-sky-600 p-4 text-white shadow-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5" />
            <h2 className="text-base font-extrabold">Trợ lý AI Gemini (Trực tiếp, 0đ phí server)</h2>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-2xl bg-white/15 p-2">
            <div className="text-lg font-black">{monthUsage.total}</div>
            <div className="text-[10px] font-semibold text-white/90">Lần gọi tháng này</div>
          </div>
          <div className="rounded-2xl bg-white/15 p-2">
            <div className="text-lg font-black">{monthUsage.success}</div>
            <div className="text-[10px] font-semibold text-white/90">Thành công</div>
          </div>
          <div className="rounded-2xl bg-white/15 p-2">
            <div className="text-lg font-black">{learningCount}</div>
            <div className="text-[10px] font-semibold text-white/90">Ví dụ AI đã học</div>
          </div>
        </div>
      </section>

      {/* KHỐI 1: KHÓA API GEMINI & CHỌN MODEL */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <KeyRound className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Khóa API Google Gemini</h3>
              <p className="text-[11px] text-slate-500">
                Lưu trên máy • Không vào GitHub • Không vào Xuất Excel
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="text-xs font-extrabold text-sky-700 underline"
          >
            {showGuide ? 'Ẩn hướng dẫn' : 'Cách lấy khóa'}
          </button>
        </div>

        {showGuide && (
          <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 text-xs text-sky-950 space-y-1.5">
            <div className="font-extrabold">Lấy khóa Gemini MIỄN PHÍ trong 1 phút:</div>
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                Mở{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-extrabold text-sky-700 underline"
                >
                  Google AI Studio (aistudio.google.com/apikey)
                  <ExternalLink className="h-3 w-3" />
                </a>
              </li>
              <li>Đăng nhập bằng tài khoản Google → bấm <strong>Create API key</strong>.</li>
              <li>Chép chuỗi bắt đầu bằng <code>AIza...</code> dán vào ô dưới đây rồi bấm <strong>Kiểm tra khóa & Tải model</strong>.</li>
            </ol>
          </div>
        )}

        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-600">Khóa API Gemini</label>
          <div className="flex gap-1.5">
            <div className="relative flex-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Dán khóa AIza... vào đây"
                autoComplete="off"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-xs font-mono font-bold text-slate-900"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500"
                aria-label="Hiện hoặc ẩn khóa"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {settings.apiKey && (
              <button
                type="button"
                onClick={() => void handleDeleteKey()}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700"
                title="Xóa khóa API"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={testingConnection}
              onClick={() => void handleTestAiConnection()}
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-violet-600 px-2 text-xs font-extrabold text-white active:bg-violet-700 disabled:opacity-60"
            >
              <Sparkles className={`h-4 w-4 ${testingConnection ? 'animate-pulse' : ''}`} />
              {testingConnection ? 'Đang thử AI...' : 'Kiểm tra kết nối AI'}
            </button>
            <button
              type="button"
              disabled={testingKey}
              onClick={() => void handleCheckAndLoadModels()}
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-2 text-xs font-extrabold text-white active:bg-sky-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${testingKey ? 'animate-spin' : ''}`} />
              {testingKey ? 'Đang tải...' : 'Tải danh sách model'}
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleSaveAiConfig()}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 text-xs font-extrabold text-emerald-900 active:bg-emerald-100"
          >
            <CheckCircle2 className="h-4 w-4 text-emerald-700" />
            Lưu cài đặt AI
          </button>
        </div>

        {testBanner && (
          <div
            className={`rounded-2xl border p-3 text-xs font-bold ${
              testBanner.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {testBanner.text}
          </div>
        )}

        {/* Chọn Model mặc định (nhanh/rẻ) & Model Pro (Đọc lại kỹ hơn) */}
        <div className="space-y-2.5 border-t border-slate-100 pt-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">
              Model mặc định (nhanh & tiết kiệm)
            </label>
            {availableModels.length > 0 ? (
              <select
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-900"
              >
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                placeholder="Bấm 'Kiểm tra & Tải model' để lấy danh sách mới nhất"
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">
              Model kỹ hơn (dùng khi bấm "Đọc lại kỹ hơn" cho hóa đơn chữ khó)
            </label>
            {availableModels.length > 0 ? (
              <select
                value={selectedProModel}
                onChange={(e) => setSelectedProModel(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-900"
              >
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedProModel}
                onChange={(e) => setSelectedProModel(e.target.value)}
                placeholder="Tự chọn khi tải danh sách model"
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
              />
            )}
          </div>

          <label className="flex items-start gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={syncApiKey}
              onChange={(e) => setSyncApiKey(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-sky-600"
            />
            <span>
              <strong>Tùy chọn đồng bộ khóa API sang điện thoại 2</strong> qua vùng riêng tư Drive (mặc định TẮT; không bao giờ đưa vào file sao lưu hay Xuất Excel).
            </span>
          </label>
        </div>

        {/* Bật / Tắt từng tính năng AI */}
        <div className="space-y-2 border-t border-slate-100 pt-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
              Bật / tắt từng tính năng AI
            </span>
            {learningCount > 0 && (
              <button
                type="button"
                onClick={() => void handleClearLearning()}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 underline"
              >
                <Brain className="h-3.5 w-3.5" />
                Xóa {learningCount} ví dụ học
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-slate-50/50">
            {ALL_FEATURE_KEYS.map((fk) => (
              <label
                key={fk}
                className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs font-bold text-slate-800"
              >
                <span>{AI_FEATURE_LABELS[fk]}</span>
                <input
                  type="checkbox"
                  checked={toggles[fk]}
                  onChange={() => void handleToggleFeature(fk)}
                  className="h-5 w-5 rounded accent-sky-600"
                />
              </label>
            ))}
          </div>
        </div>
      </section>

      {/* KHỐI 2: HỒ SƠ CỦA TÔI (dùng chung cho tin nhắn, phiếu dịch vụ, bài đăng) */}
      <form
        onSubmit={handleSaveBusinessProfile}
        className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5"
      >
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <UserCircle2 className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-base font-extrabold text-slate-900">Hồ sơ của tôi</h3>
            <p className="text-[11px] text-slate-500">
              Dùng chung cho tin nhắn AI, phiếu dịch vụ và bài đăng (tự đồng bộ 2 máy)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Tên hiển thị</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Vd: Hoàng — Lọc nước Bình Dương"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">SĐT liên hệ</label>
            <input
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="09..."
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Zalo (nếu khác SĐT)</label>
            <input
              type="text"
              value={zaloPhone}
              onChange={(e) => setZaloPhone(e.target.value)}
              placeholder="SĐT / Tên Zalo"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Khu vực phục vụ</label>
            <input
              type="text"
              value={serviceArea}
              onChange={(e) => setServiceArea(e.target.value)}
              placeholder="Thuận An, Dĩ An, TDM, Thủ Đức..."
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">Câu giới thiệu ngắn</label>
          <textarea
            rows={2}
            value={shortBio}
            onChange={(e) => setShortBio(e.target.value)}
            placeholder="Vd: Chuyên thay lõi chính hãng, sửa chữa & lắp máy lọc nước tận nhà, bảo hành rõ ràng."
            className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-bold text-slate-600">Giọng văn mặc định của AI</label>
          <div className="grid grid-cols-3 gap-1.5">
            {TONE_OPTIONS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setDefaultTone(t.key)}
                className={`rounded-xl p-2 text-center text-xs font-extrabold ${
                  defaultTone === t.key
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                <div>{t.label}</div>
              </button>
            ))}
          </div>
        </div>

        <button
          type="submit"
          className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white active:bg-emerald-700"
        >
          <ShieldCheck className="h-4 w-4" />
          Lưu Hồ sơ của tôi
        </button>
      </form>
    </div>
  );
}
