import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  CalendarHeart,
  Camera,
  Check,
  Edit3,
  EyeOff,
  Gift,
  History,
  ImagePlus,
  Megaphone,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { runSocialPostProposalWithAiFallback } from '../ai/socialPostAi';
import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS, DEFAULT_SOCIAL_HOLIDAYS } from '../data/defaultCatalog';
import type {
  JobPhoto,
  SocialAsset,
  SocialAssetTargetKind,
  SocialCardTheme,
  SocialGroup,
  SocialHoliday,
  SocialPlatform,
  SocialPostMethod,
  SocialPostTone,
  SocialPromotion,
} from '../types/models';
import { formatDateVN, formatMoney, todayISO } from '../utils/format';
import {
  detectPlatformFromGroupUrl,
  getEffectiveSocialConfig,
  isGroupEligibleForDate,
  SOCIAL_METHOD_LABELS,
  SOCIAL_PLATFORM_LABELS,
} from '../utils/socialPostEngine';
import {
  saveSocialAssetFromFile,
  saveSocialGroup,
  saveSocialHoliday,
  saveSocialPromotion,
  softDeleteSocialAsset,
  softDeleteSocialGroup,
  softDeleteSocialHoliday,
  softDeleteSocialPromotion,
} from '../utils/socialPostActions';
import { ensurePhotoBlobLoaded, ensureSocialAssetBlobLoaded } from '../utils/syncEngine';
import { getLocalDeviceId } from '../utils/uuid';
import { PrivacyBlurEditorModal } from './PrivacyBlurEditorModal';

interface SocialGroupsViewProps {
  onBack: () => void;
  onGoToTodayProposal: () => void;
  onNotify: (msg: string) => void;
}

type SubTab = 'groups' | 'assets' | 'promos' | 'holidays' | 'history' | 'settings';

const DOW_LABELS = [
  { d: 1, label: 'T2' },
  { d: 2, label: 'T3' },
  { d: 3, label: 'T4' },
  { d: 4, label: 'T5' },
  { d: 5, label: 'T6' },
  { d: 6, label: 'T7' },
  { d: 0, label: 'CN' },
];

function AssetThumb({ asset, onDelete }: { asset: SocialAsset; onDelete: () => void }) {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!asset.blob) {
      setUrl('');
      return;
    }
    const u = URL.createObjectURL(asset.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [asset.id, asset.blob]);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
      {url ? (
        <img src={url} alt={asset.caption || 'Ảnh đăng bài'} loading="lazy" className="h-28 w-full object-cover" />
      ) : (
        <button
          type="button"
          disabled={loading}
          onClick={async () => {
            setLoading(true);
            try {
              await ensureSocialAssetBlobLoaded(asset);
            } finally {
              setLoading(false);
            }
          }}
          className="flex h-28 w-full flex-col items-center justify-center gap-1 bg-slate-100 text-[11px] font-bold text-slate-500"
        >
          <ImagePlus className="h-5 w-5" />
          {loading ? 'Đang tải...' : 'Tải ảnh từ Drive'}
        </button>
      )}
      <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[10px]">
        <span className="truncate font-bold text-slate-700">
          {asset.caption ||
            (asset.targetKind === 'machine'
              ? 'Ảnh máy bán'
              : asset.targetKind === 'package'
                ? 'Ảnh gói'
                : 'Ảnh chung')}
        </span>
        <button
          type="button"
          onClick={onDelete}
          className="shrink-0 rounded p-1 text-rose-600 active:bg-rose-50"
          aria-label="Xóa ảnh"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function SocialGroupsView({
  onBack,
  onGoToTodayProposal,
  onNotify,
}: SocialGroupsViewProps) {
  const groups =
    useLiveQuery(() => db.socialGroups.filter((g) => !g.deleted).toArray(), []) ?? [];
  const promotions =
    useLiveQuery(() => db.socialPromotions.filter((p) => !p.deleted).toArray(), []) ?? [];
  const assets =
    useLiveQuery(() => db.socialAssets.filter((a) => !a.deleted).toArray(), []) ?? [];
  const holidaysRaw =
    useLiveQuery(() => db.socialHolidays.filter((h) => !h.deleted).toArray(), []) ?? [];
  const postHistory =
    useLiveQuery(
      () => db.socialPostHistory.filter((h) => !h.deleted && !h.undone).toArray(),
      []
    ) ?? [];
  const products =
    useLiveQuery(() => db.machineProducts.filter((p) => !p.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((p) => !p.deleted).toArray(), []) ?? [];
  const jobPhotos =
    useLiveQuery(
      () =>
        db.jobPhotos
          .filter((p) => !p.deleted && (p.category === 'truoc' || p.category === 'sau' || p.category === 'loi_cu'))
          .toArray(),
      []
    ) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const holidays = holidaysRaw.length > 0 ? holidaysRaw : DEFAULT_SOCIAL_HOLIDAYS;
  const socialCfg = useMemo(() => getEffectiveSocialConfig(settings), [settings]);
  const today = todayISO();

  const [subTab, setSubTab] = useState<SubTab>('groups');
  const [busyGen, setBusyGen] = useState(false);

  // Form Nhóm đăng bài
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [gUrl, setGUrl] = useState('');
  const [gName, setGName] = useState('');
  const [gPlatform, setGPlatform] = useState<SocialPlatform>('zalo');
  const [gMethod, setGMethod] = useState<SocialPostMethod>('share_direct');
  const [gTopic, setGTopic] = useState('');
  const [gRulesText, setGRulesText] = useState('');
  const [gNoLinks, setGNoLinks] = useState(false);
  const [gRequirePrice, setGRequirePrice] = useState(false);
  const [gAllowedDays, setGAllowedDays] = useState<number[]>([]);
  const [gMinDays, setGMinDays] = useState('3');
  const [gEnabled, setGEnabled] = useState(true);

  // Kho ảnh
  const [assetKind, setAssetKind] = useState<SocialAssetTargetKind>('general');
  const [assetTargetId, setAssetTargetId] = useState('');
  const [assetCaption, setAssetCaption] = useState('');
  const [showJobPhotoPicker, setShowJobPhotoPicker] = useState(false);
  const [blurTarget, setBlurTarget] = useState<{ photo: JobPhoto; blob: Blob } | null>(null);
  const assetFileInputRef = useRef<HTMLInputElement | null>(null);
  const quickPhotoPostRef = useRef<HTMLInputElement | null>(null);

  // Khuyến mãi
  const [showPromoForm, setShowPromoForm] = useState(false);
  const [editingPromoId, setEditingPromoId] = useState<string | null>(null);
  const [pTitle, setPTitle] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pPrice, setPPrice] = useState('');
  const [pStart, setPStart] = useState(today);
  const [pEnd, setPEnd] = useState(today);
  const [pActive, setPActive] = useState(true);

  // Dịp lễ
  const [showHolidayForm, setShowHolidayForm] = useState(false);
  const [editingHolidayId, setEditingHolidayId] = useState<string | null>(null);
  const [hName, setHName] = useState('');
  const [hKind, setHKind] = useState<'holiday' | 'season'>('holiday');
  const [hStartDate, setHStartDate] = useState('');
  const [hEndDate, setHEndDate] = useState('');
  const [hStartMonth, setHStartMonth] = useState('1');
  const [hEndMonth, setHEndMonth] = useState('3');
  const [hAngleHint, setHAngleHint] = useState('');

  function openNewGroupForm() {
    setEditingGroupId(null);
    setGUrl('');
    setGName('');
    setGPlatform('zalo');
    setGMethod(socialCfg.defaultMethodByPlatform.zalo);
    setGTopic('');
    setGRulesText('');
    setGNoLinks(false);
    setGRequirePrice(false);
    setGAllowedDays([]);
    setGMinDays('3');
    setGEnabled(true);
    setShowGroupForm(true);
  }

  function openEditGroupForm(g: SocialGroup) {
    setEditingGroupId(g.id);
    setGUrl(g.url);
    setGName(g.name);
    setGPlatform(g.platform);
    setGMethod(g.postMethod);
    setGTopic(g.topic || '');
    setGRulesText(g.rulesText || '');
    setGNoLinks(Boolean(g.noLinks));
    setGRequirePrice(Boolean(g.requirePrice));
    setGAllowedDays(g.allowedDaysOfWeek ?? []);
    setGMinDays(String(g.minDaysBetweenPosts || 3));
    setGEnabled(g.enabled);
    setShowGroupForm(true);
  }

  function handleUrlInputChange(val: string) {
    setGUrl(val);
    if (!editingGroupId && val.trim().length >= 8) {
      const detected = detectPlatformFromGroupUrl(val, socialCfg.defaultMethodByPlatform);
      setGPlatform(detected.platform);
      setGMethod(detected.postMethod);
    }
  }

  async function handleSaveGroup() {
    if (!gName.trim()) {
      onNotify('Hãy nhập tên nhóm.');
      return;
    }
    try {
      await saveSocialGroup({
        id: editingGroupId || undefined,
        name: gName,
        platform: gPlatform,
        url: gUrl,
        topic: gTopic.trim() || undefined,
        rulesText: gRulesText.trim() || undefined,
        noLinks: gNoLinks,
        requirePrice: gRequirePrice,
        allowedDaysOfWeek: gAllowedDays.length > 0 ? gAllowedDays : undefined,
        minDaysBetweenPosts: Math.max(1, Number(gMinDays) || 3),
        postMethod: gMethod,
        enabled: gEnabled,
      });
      setShowGroupForm(false);
      onNotify(editingGroupId ? 'Đã cập nhật nhóm đăng bài!' : 'Đã thêm nhóm đăng bài mới!');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể lưu nhóm.');
    }
  }

  async function handleGenerateOfflineNow() {
    if (busyGen) return;
    if (groups.filter((g) => g.enabled).length === 0) {
      onNotify('Hãy thêm và bật ít nhất 1 nhóm đăng bài trước nhé.');
      return;
    }
    setBusyGen(true);
    try {
      const res = await runSocialPostProposalWithAiFallback({ recordPeriodicRun: false });
      if (res.proposal.items.length === 0) {
        onNotify('Hiện chưa có nhóm nào đủ điều kiện hôm nay (đang trong thời gian chờ 3 ngày hoặc khác ngày luật nhóm).');
        return;
      }
      onNotify(
        res.usedAi
          ? `AI đã tạo đề xuất + vẽ sẵn thẻ cho ${res.proposal.items.length} nhóm!`
          : `Đã tạo đề xuất bằng mẫu offline (${res.fallbackReason || 'không dùng AI'}) cho ${res.proposal.items.length} nhóm!`
      );
      onGoToTodayProposal();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tạo đề xuất.');
    } finally {
      setBusyGen(false);
    }
  }

  async function handleQuickPostFromPhoto(file: File | undefined) {
    if (!file || busyGen) return;
    if (groups.filter((g) => g.enabled).length === 0) {
      onNotify('Hãy thêm ít nhất 1 nhóm đăng bài trước khi tạo bài từ ảnh.');
      return;
    }
    setBusyGen(true);
    try {
      const res = await runSocialPostProposalWithAiFallback({
        photoFile: file,
        recordPeriodicRun: false,
      });
      if (res.proposal.items.length === 0) {
        onNotify('Chưa có nhóm nào đủ điều kiện đăng hôm nay.');
        return;
      }
      onNotify(
        res.usedAi
          ? `AI đã viết bài từ ảnh (đã xóa EXIF/GPS) cho ${res.proposal.items.length} nhóm!`
          : `Đã tạo đề xuất từ ảnh bằng mẫu offline cho ${res.proposal.items.length} nhóm!`
      );
      onGoToTodayProposal();
    } catch {
      onNotify('Không đọc được ảnh vừa chọn.');
    } finally {
      setBusyGen(false);
    }
  }

  async function saveSocialSettingsPatch(patch: Partial<typeof socialCfg>) {
    const nextCfg = { ...socialCfg, ...patch };
    const nowISO = new Date().toISOString();
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      socialConfig: nextCfg,
      sharedSettingsUpdatedAt: nowISO,
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
  }

  async function handleToggleExclude(kind: 'product' | 'package', id: string) {
    const nextCfg = {
      ...socialCfg,
      excludedProductIds:
        kind === 'product'
          ? socialCfg.excludedProductIds.includes(id)
            ? socialCfg.excludedProductIds.filter((x) => x !== id)
            : [...socialCfg.excludedProductIds, id]
          : socialCfg.excludedProductIds,
      excludedPackageIds:
        kind === 'package'
          ? socialCfg.excludedPackageIds.includes(id)
            ? socialCfg.excludedPackageIds.filter((x) => x !== id)
            : [...socialCfg.excludedPackageIds, id]
          : socialCfg.excludedPackageIds,
    };
    const nowISO = new Date().toISOString();
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      socialConfig: nextCfg,
      sharedSettingsUpdatedAt: nowISO,
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
  }

  async function handlePickJobPhotoForBlur(photo: JobPhoto) {
    let blob = photo.blob;
    if (!blob) {
      blob = (await ensurePhotoBlobLoaded(photo)) ?? undefined;
    }
    if (!blob) {
      onNotify('Chưa tải được ảnh này (cần mạng nếu ảnh nằm trên Drive).');
      return;
    }
    setShowJobPhotoPicker(false);
    setBlurTarget({ photo, blob });
  }

  return (
    <div className="space-y-4 pb-8">
      {/* Thanh trên cùng */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <div className="flex gap-1.5">
          <input
            ref={quickPhotoPostRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handleQuickPostFromPhoto(f);
            }}
          />
          <button
            type="button"
            disabled={busyGen}
            onClick={() => quickPhotoPostRef.current?.click()}
            className="flex h-10 items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-2.5 text-xs font-extrabold text-sky-800 active:bg-sky-100"
          >
            <Camera className="h-3.5 w-3.5" />
            Từ ảnh
          </button>
          <button
            type="button"
            disabled={busyGen}
            onClick={() => void handleGenerateOfflineNow()}
            className="flex h-10 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {busyGen ? 'Đang tạo...' : 'Tạo đề xuất'}
          </button>
        </div>
      </div>

      {/* 6 Tab con gọn 2 hàng */}
      <div className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-200/80 p-1">
        {(
          [
            { key: 'groups', label: `Nhóm (${groups.length})`, icon: Users },
            { key: 'assets', label: `Kho ảnh (${assets.length})`, icon: ImagePlus },
            { key: 'promos', label: 'Ưu đãi', icon: Gift },
            { key: 'holidays', label: 'Dịp lễ', icon: CalendarHeart },
            { key: 'history', label: `Lịch sử (${postHistory.length})`, icon: History },
            { key: 'settings', label: 'Cài đặt', icon: Settings2 },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key)}
              className={`flex min-h-[42px] items-center justify-center gap-1 rounded-xl px-1.5 text-[11px] font-extrabold ${
                active ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: NHÓM ĐĂNG BÀI                                              */}
      {/* ================================================================= */}
      {subTab === 'groups' && (
        <div className="space-y-3">
          <button
            type="button"
            onClick={openNewGroupForm}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-sky-600 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
          >
            <Plus className="h-4 w-4" />
            Thêm nhóm đăng bài (dán link tự nhận nền tảng)
          </button>

          {showGroupForm && (
            <section className="rounded-3xl border-2 border-sky-300 bg-white p-4 shadow-sm space-y-3">
              <div className="text-sm font-extrabold text-slate-900">
                {editingGroupId ? 'Sửa nhóm đăng bài' : 'Thêm nhóm đăng bài mới'}
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Link nhóm (dán trước để tự nhận Zalo / Facebook)
                </label>
                <input
                  type="url"
                  value={gUrl}
                  onChange={(e) => handleUrlInputChange(e.target.value)}
                  placeholder="https://zalo.me/g/... hoặc https://facebook.com/groups/..."
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Tên nhóm *</label>
                <input
                  type="text"
                  value={gName}
                  onChange={(e) => setGName(e.target.value)}
                  placeholder="Vd: Cư dân Rivana, Hội chủ nhà Gò Vấp..."
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">Nền tảng</label>
                  <select
                    value={gPlatform}
                    onChange={(e) => {
                      const pf = e.target.value as SocialPlatform;
                      setGPlatform(pf);
                      setGMethod(socialCfg.defaultMethodByPlatform[pf]);
                    }}
                    className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                  >
                    <option value="zalo">Zalo</option>
                    <option value="facebook">Facebook</option>
                    <option value="khac">Khác</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">Cách đăng</label>
                  <select
                    value={gMethod}
                    onChange={(e) => setGMethod(e.target.value as SocialPostMethod)}
                    className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                  >
                    <option value="share_direct">Chia sẻ thẳng (Zalo)</option>
                    <option value="open_and_paste">Mở nhóm + Dán (Facebook)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Chủ đề / Thành viên nhóm
                </label>
                <input
                  type="text"
                  value={gTopic}
                  onChange={(e) => setGTopic(e.target.value)}
                  placeholder="Vd: Cư dân chung cư, chủ nhà cho thuê, gia đình có trẻ nhỏ..."
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
              </div>

              <div className="space-y-2 rounded-2xl bg-slate-50 p-3">
                <div className="text-xs font-extrabold text-slate-700">Luật nhóm & Tần suất</div>
                <div className="flex flex-wrap gap-2">
                  <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold">
                    <input
                      type="checkbox"
                      checked={gNoLinks}
                      onChange={(e) => setGNoLinks(e.target.checked)}
                      className="accent-sky-600"
                    />
                    Không gắn link
                  </label>
                  <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold">
                    <input
                      type="checkbox"
                      checked={gRequirePrice}
                      onChange={(e) => setGRequirePrice(e.target.checked)}
                      className="accent-sky-600"
                    />
                    Phải ghi rõ giá
                  </label>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-bold text-slate-500">
                    Ngày được phép đăng (bỏ trống = mọi ngày):
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {DOW_LABELS.map((item) => {
                      const active = gAllowedDays.includes(item.d);
                      return (
                        <button
                          key={item.d}
                          type="button"
                          onClick={() =>
                            setGAllowedDays((prev) =>
                              prev.includes(item.d)
                                ? prev.filter((x) => x !== item.d)
                                : [...prev, item.d]
                            )
                          }
                          className={`h-8 w-9 rounded-lg text-xs font-extrabold ${
                            active
                              ? 'bg-sky-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-500">
                      Cách nhau tối thiểu (ngày)
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={gMinDays}
                      onChange={(e) => setGMinDays(e.target.value)}
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-500">
                      Luật khác (tùy chọn)
                    </label>
                    <input
                      type="text"
                      value={gRulesText}
                      onChange={(e) => setGRulesText(e.target.value)}
                      placeholder="Vd: chỉ đăng T7..."
                      className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setShowGroupForm(false)}
                  className="h-10 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-600"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveGroup()}
                  className="flex h-10 items-center justify-center gap-1 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                >
                  <Check className="h-4 w-4" />
                  Lưu nhóm
                </button>
              </div>
            </section>
          )}

          {groups.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500 space-y-1.5">
              <Megaphone className="mx-auto h-7 w-7 text-sky-400" />
              <div className="font-bold text-slate-700">Chưa có nhóm đăng bài nào</div>
              <p>Thêm 1–3 nhóm Zalo cư dân hoặc nhóm Facebook để app tự chuẩn bị thẻ ảnh & nội dung mỗi 2–3 ngày.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {groups.map((g) => {
                const elig = isGroupEligibleForDate(g, today);
                return (
                  <div
                    key={g.id}
                    className={`rounded-2xl border bg-white p-3.5 shadow-2xs space-y-2 ${
                      g.enabled ? 'border-slate-200' : 'border-slate-200 opacity-60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold ${
                              g.platform === 'zalo'
                                ? 'bg-sky-100 text-sky-800'
                                : g.platform === 'facebook'
                                  ? 'bg-indigo-100 text-indigo-800'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {SOCIAL_PLATFORM_LABELS[g.platform]}
                          </span>
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                            {SOCIAL_METHOD_LABELS[g.postMethod]}
                          </span>
                          {elig.eligible ? (
                            <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                              Sẵn sàng
                            </span>
                          ) : (
                            <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                              {elig.reason}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-sm font-extrabold text-slate-900">{g.name}</div>
                        {g.topic && <div className="text-xs text-slate-500">{g.topic}</div>}
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Đăng gần nhất: {g.lastPostedAt ? formatDateVN(g.lastPostedAt) : 'Chưa đăng'} • Tối thiểu {g.minDaysBetweenPosts} ngày/lần
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            await saveSocialGroup({ ...g, enabled: !g.enabled });
                          }}
                          className={`rounded-lg px-2 py-1 text-[10px] font-extrabold ${
                            g.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {g.enabled ? 'Đang bật' : 'Đang tắt'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditGroupForm(g)}
                          className="rounded-lg bg-slate-100 p-1.5 text-slate-600"
                          aria-label="Sửa nhóm"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (window.confirm(`Xóa nhóm "${g.name}"?`)) {
                              await softDeleteSocialGroup(g.id);
                              onNotify('Đã xóa nhóm đăng bài.');
                            }
                          }}
                          className="rounded-lg bg-rose-50 p-1.5 text-rose-600"
                          aria-label="Xóa nhóm"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: KHO ẢNH ĐĂNG BÀI                                           */}
      {/* ================================================================= */}
      {subTab === 'assets' && (
        <div className="space-y-3">
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="text-sm font-extrabold text-slate-900">Thêm ảnh vào Kho nội dung</div>
            <p className="text-xs text-slate-500">
              Mọi ảnh tự nén JPEG ~1080px, xóa sạch EXIF/GPS và đồng bộ lười giữa 2 máy.
            </p>

            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { k: 'general', label: 'Ảnh chung' },
                  { k: 'machine', label: 'Máy bán' },
                  { k: 'package', label: 'Gói DV' },
                ] as const
              ).map((x) => (
                <button
                  key={x.k}
                  type="button"
                  onClick={() => {
                    setAssetKind(x.k);
                    setAssetTargetId('');
                  }}
                  className={`h-9 rounded-xl text-xs font-extrabold ${
                    assetKind === x.k
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-600'
                  }`}
                >
                  {x.label}
                </button>
              ))}
            </div>

            {assetKind === 'machine' && (
              <select
                value={assetTargetId}
                onChange={(e) => setAssetTargetId(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
              >
                <option value="">-- Chọn mẫu máy bán --</option>
                {products
                  .filter((p) => p.status === 'dang_ban')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName || `${p.brand} ${p.model}`} ({formatMoney(p.sellingPrice)})
                    </option>
                  ))}
              </select>
            )}

            {assetKind === 'package' && (
              <select
                value={assetTargetId}
                onChange={(e) => setAssetTargetId(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
              >
                <option value="">-- Chọn gói dịch vụ --</option>
                {packages
                  .filter((p) => p.active)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatMoney(p.price)})
                    </option>
                  ))}
              </select>
            )}

            <input
              type="text"
              value={assetCaption}
              onChange={(e) => setAssetCaption(e.target.value)}
              placeholder="Mô tả ngắn (vd: Lõi cũ bẩn vs lõi mới, Máy Karofi tủ đứng...)"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
            />

            <input
              ref={assetFileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={async (e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length === 0) return;
                for (const f of files) {
                  await saveSocialAssetFromFile({
                    file: f,
                    targetKind: assetKind,
                    targetId: assetTargetId || undefined,
                    caption: assetCaption || undefined,
                  });
                }
                setAssetCaption('');
                onNotify(`Đã lưu ${files.length} ảnh (đã nén & xóa EXIF/GPS)!`);
              }}
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => assetFileInputRef.current?.click()}
                className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
              >
                <Camera className="h-4 w-4" />
                Chụp / Chọn ảnh
              </button>
              <button
                type="button"
                onClick={() => setShowJobPhotoPicker((v) => !v)}
                className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
              >
                <EyeOff className="h-4 w-4" />
                Ảnh việc (làm mờ)
              </button>
            </div>
          </section>

          {showJobPhotoPicker && (
            <section className="rounded-3xl border border-emerald-200 bg-emerald-50/60 p-3.5 space-y-2">
              <div className="text-xs font-extrabold text-emerald-950">
                Chọn ảnh Trước/Sau từ việc đã làm (sẽ mở khung kéo làm mờ thông tin riêng):
              </div>
              {jobPhotos.length === 0 ? (
                <div className="text-xs text-slate-500">Chưa có ảnh hiện trường nào trong app.</div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {jobPhotos.slice(0, 12).map((jp) => (
                    <JobPhotoPickTile
                      key={jp.id}
                      photo={jp}
                      onPick={() => void handlePickJobPhotoForBlur(jp)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {assets.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              Chưa có ảnh trong kho. App vẫn tự vẽ được Thẻ quảng cáo 1080×1350 sắc nét kể cả khi chưa thêm ảnh!
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {assets.map((a) => (
                <AssetThumb
                  key={a.id}
                  asset={a}
                  onDelete={async () => {
                    if (window.confirm('Xóa ảnh này khỏi Kho nội dung?')) {
                      await softDeleteSocialAsset(a.id);
                      onNotify('Đã xóa ảnh.');
                    }
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: KHUYẾN MÃI & DANH SÁCH KHÔNG QUẢNG BÁ                      */}
      {/* ================================================================= */}
      {subTab === 'promos' && (
        <div className="space-y-4">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-sm font-extrabold text-slate-900">
                Khuyến mãi đang chạy ({promotions.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  setEditingPromoId(null);
                  setPTitle('');
                  setPDesc('');
                  setPPrice('');
                  setPStart(today);
                  setPEnd(today);
                  setPActive(true);
                  setShowPromoForm((v) => !v);
                }}
                className="flex h-8 items-center gap-1 rounded-xl bg-amber-500 px-2.5 text-xs font-extrabold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                Thêm ưu đãi
              </button>
            </div>

            {showPromoForm && (
              <div className="rounded-3xl border border-amber-300 bg-white p-4 space-y-2.5">
                <input
                  type="text"
                  value={pTitle}
                  onChange={(e) => setPTitle(e.target.value)}
                  placeholder="Tên khuyến mãi (vd: Giảm 50k thay trọn bộ lõi)"
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
                />
                <input
                  type="text"
                  value={pDesc}
                  onChange={(e) => setPDesc(e.target.value)}
                  placeholder="Nội dung ưu đãi..."
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
                />
                <input
                  type="number"
                  inputMode="numeric"
                  value={pPrice}
                  onChange={(e) => setPPrice(e.target.value)}
                  placeholder="Giá ưu đãi (đ — để trống nếu dùng giá gốc)"
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
                />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500">Từ ngày</label>
                    <input
                      type="date"
                      value={pStart}
                      onChange={(e) => setPStart(e.target.value)}
                      className="h-9 w-full rounded-xl border border-slate-300 px-2 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500">Đến ngày</label>
                    <input
                      type="date"
                      value={pEnd}
                      onChange={(e) => setPEnd(e.target.value)}
                      className="h-9 w-full rounded-xl border border-slate-300 px-2 text-xs font-bold"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPromoForm(false)}
                    className="h-9 rounded-xl border border-slate-300 text-xs font-bold text-slate-600"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!pTitle.trim()) return;
                      await saveSocialPromotion({
                        id: editingPromoId || undefined,
                        title: pTitle,
                        description: pDesc,
                        promoPrice: pPrice.trim() ? Math.max(0, Number(pPrice) || 0) : undefined,
                        startDate: pStart,
                        endDate: pEnd,
                        active: pActive,
                      });
                      setShowPromoForm(false);
                      onNotify('Đã lưu khuyến mãi!');
                    }}
                    className="h-9 rounded-xl bg-amber-500 text-xs font-extrabold text-white"
                  >
                    Lưu ưu đãi
                  </button>
                </div>
              </div>
            )}

            {promotions.map((pr) => (
              <div
                key={pr.id}
                className="flex items-start justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3"
              >
                <div className="min-w-0 flex-1 text-xs">
                  <div className="font-extrabold text-slate-900">{pr.title}</div>
                  {pr.description && <div className="text-slate-600">{pr.description}</div>}
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {formatDateVN(pr.startDate)} → {formatDateVN(pr.endDate)}
                    {pr.promoPrice ? ` • ${formatMoney(pr.promoPrice)}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    if (window.confirm(`Xóa khuyến mãi "${pr.title}"?`)) {
                      await softDeleteSocialPromotion(pr.id);
                    }
                  }}
                  className="rounded-lg bg-rose-50 p-1.5 text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </section>

          {/* Danh sách máy / gói KHÔNG quảng bá */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 space-y-2.5">
            <h3 className="text-sm font-extrabold text-slate-900">
              Máy & Gói KHÔNG quảng bá
            </h3>
            <p className="text-xs text-slate-500">
              Tích chọn những mục bạn không muốn app tự đưa vào bài đăng nhóm.
            </p>
            <div className="space-y-1.5">
              {packages
                .filter((p) => p.active)
                .map((pkg) => {
                  const excluded = socialCfg.excludedPackageIds.includes(pkg.id);
                  return (
                    <label
                      key={pkg.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs cursor-pointer"
                    >
                      <span className="truncate font-bold text-slate-800">
                        [Gói] {pkg.name} ({formatMoney(pkg.price)})
                      </span>
                      <input
                        type="checkbox"
                        checked={excluded}
                        onChange={() => void handleToggleExclude('package', pkg.id)}
                        className="h-4 w-4 accent-rose-600"
                      />
                    </label>
                  );
                })}
              {products
                .filter((p) => p.status === 'dang_ban')
                .slice(0, 20)
                .map((prod) => {
                  const excluded = socialCfg.excludedProductIds.includes(prod.id);
                  return (
                    <label
                      key={prod.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs cursor-pointer"
                    >
                      <span className="truncate font-bold text-slate-800">
                        [Máy] {prod.fullName || `${prod.brand} ${prod.model}`} (
                        {formatMoney(prod.sellingPrice)})
                      </span>
                      <input
                        type="checkbox"
                        checked={excluded}
                        onChange={() => void handleToggleExclude('product', prod.id)}
                        className="h-4 w-4 accent-rose-600"
                      />
                    </label>
                  );
                })}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: LỊCH DỊP LỄ & MÙA VỤ (CÓ SẴN, SỬA ĐƯỢC)                    */}
      {/* ================================================================= */}
      {subTab === 'holidays' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <div className="text-xs font-bold text-slate-500">
              AI & mẫu offline lấy đúng lịch này, không tự đoán ngày lễ.
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingHolidayId(null);
                setHName('');
                setHKind('holiday');
                setHStartDate('');
                setHEndDate('');
                setHAngleHint('');
                setShowHolidayForm((v) => !v);
              }}
              className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-2.5 text-xs font-extrabold text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm dịp
            </button>
          </div>

          {showHolidayForm && (
            <div className="rounded-3xl border border-sky-300 bg-white p-4 space-y-2.5">
              <input
                type="text"
                value={hName}
                onChange={(e) => setHName(e.target.value)}
                placeholder="Tên dịp lễ / mùa vụ"
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
              />
              <select
                value={hKind}
                onChange={(e) => setHKind(e.target.value as 'holiday' | 'season')}
                className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
              >
                <option value="holiday">Dịp lễ (theo ngày)</option>
                <option value="season">Mùa vụ (theo tháng)</option>
              </select>
              {hKind === 'holiday' ? (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={hStartDate}
                    onChange={(e) => setHStartDate(e.target.value)}
                    placeholder="Bắt đầu (MM-DD hoặc YYYY-MM-DD)"
                    className="h-9 rounded-xl border border-slate-300 px-2.5 text-xs"
                  />
                  <input
                    type="text"
                    value={hEndDate}
                    onChange={(e) => setHEndDate(e.target.value)}
                    placeholder="Kết thúc (MM-DD hoặc YYYY-MM-DD)"
                    className="h-9 rounded-xl border border-slate-300 px-2.5 text-xs"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={hStartMonth}
                    onChange={(e) => setHStartMonth(e.target.value)}
                    placeholder="Từ tháng"
                    className="h-9 rounded-xl border border-slate-300 px-2.5 text-xs"
                  />
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={hEndMonth}
                    onChange={(e) => setHEndMonth(e.target.value)}
                    placeholder="Đến tháng"
                    className="h-9 rounded-xl border border-slate-300 px-2.5 text-xs"
                  />
                </div>
              )}
              <input
                type="text"
                value={hAngleHint}
                onChange={(e) => setHAngleHint(e.target.value)}
                placeholder="Gợi ý góc viết bài..."
                className="h-9 w-full rounded-xl border border-slate-300 px-2.5 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setShowHolidayForm(false)}
                  className="h-9 rounded-xl border border-slate-300 text-xs font-bold text-slate-600"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!hName.trim()) return;
                    await saveSocialHoliday({
                      id: editingHolidayId || undefined,
                      name: hName,
                      kind: hKind,
                      startDate: hKind === 'holiday' ? hStartDate.trim() : undefined,
                      endDate: hKind === 'holiday' ? (hEndDate.trim() || hStartDate.trim()) : undefined,
                      startMonth: hKind === 'season' ? Number(hStartMonth) || 1 : undefined,
                      endMonth: hKind === 'season' ? Number(hEndMonth) || 12 : undefined,
                      angleHint: hAngleHint.trim() || undefined,
                      enabled: true,
                    });
                    setShowHolidayForm(false);
                    onNotify('Đã lưu lịch dịp lễ!');
                  }}
                  className="h-9 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                >
                  Lưu
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {holidays.map((h) => (
              <div
                key={h.id}
                className="flex items-start justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                        h.kind === 'holiday'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-sky-100 text-sky-800'
                      }`}
                    >
                      {h.kind === 'holiday' ? 'Dịp lễ' : 'Mùa vụ'}
                    </span>
                    <span className="font-extrabold text-slate-900">{h.name}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-bold text-slate-500">
                    {h.kind === 'holiday'
                      ? `${h.startDate}${h.endDate && h.endDate !== h.startDate ? ` → ${h.endDate}` : ''}`
                      : `Tháng ${h.startMonth} – Tháng ${h.endMonth}`}
                  </div>
                  {h.angleHint && <div className="mt-0.5 text-[11px] text-slate-600">{h.angleHint}</div>}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      void saveSocialHoliday({
                        ...h,
                        enabled: !h.enabled,
                      })
                    }
                    className={`rounded-lg px-2 py-1 text-[10px] font-extrabold ${
                      h.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-500'
                    }`}
                  >
                    {h.enabled ? 'Bật' : 'Tắt'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (window.confirm(`Xóa "${h.name}" khỏi lịch?`)) {
                        await softDeleteSocialHoliday(h.id);
                      }
                    }}
                    className="rounded-lg bg-rose-50 p-1.5 text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 5: LỊCH SỬ BÀI ĐÃ ĐĂNG                                        */}
      {/* ================================================================= */}
      {subTab === 'history' && (
        <div className="space-y-2.5">
          {postHistory.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              Chưa có bài đăng nào được ghi nhận.
            </div>
          ) : (
            [...postHistory]
              .sort((a, b) => (b.postedAt || b.postedDate).localeCompare(a.postedAt || a.postedDate))
              .slice(0, 30)
              .map((h) => (
                <div
                  key={h.id}
                  className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-extrabold text-sky-800">
                        {SOCIAL_PLATFORM_LABELS[h.platform]}
                      </span>
                      <span className="font-extrabold text-slate-900">{h.groupName}</span>
                    </div>
                    <span className="text-[11px] font-bold text-slate-400">
                      {formatDateVN(h.postedDate)} • {SOCIAL_METHOD_LABELS[h.methodUsed]}
                    </span>
                  </div>
                  <div className="font-bold text-sky-800">{h.cardTitle}</div>
                  <p className="line-clamp-3 text-slate-600 whitespace-pre-line">{h.content}</p>
                </div>
              ))
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 6: CÀI ĐẶT TRỢ LÝ ĐĂNG BÀI NHÓM (Mục 7 — đồng bộ 2 máy)       */}
      {/* ================================================================= */}
      {subTab === 'settings' && (
        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-extrabold text-slate-900">Tự tạo đề xuất theo chu kỳ</div>
              <div className="text-[11px] text-slate-500">
                Chạy 1 lần/kỳ cho cả 2 máy khi mở app (sau khi đồng bộ xong)
              </div>
            </div>
            <input
              type="checkbox"
              checked={socialCfg.enabled}
              onChange={(e) => void saveSocialSettingsPatch({ enabled: e.target.checked })}
              className="h-5 w-5 accent-sky-600"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="mb-1 block font-bold text-slate-600">Chu kỳ (ngày)</label>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={30}
                value={socialCfg.cycleDays}
                onChange={(e) =>
                  void saveSocialSettingsPatch({
                    cycleDays: Math.max(1, Math.min(30, Number(e.target.value) || 3)),
                  })
                }
                className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-center font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-600">Giờ tạo (VN)</label>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={23}
                value={socialCfg.generateHour}
                onChange={(e) =>
                  void saveSocialSettingsPatch({
                    generateHour: Math.max(0, Math.min(23, Number(e.target.value) || 8)),
                  })
                }
                className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-center font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-600">Số nhóm/lần</label>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={6}
                value={socialCfg.groupsPerProposal}
                onChange={(e) =>
                  void saveSocialSettingsPatch({
                    groupsPerProposal: Math.max(1, Math.min(6, Number(e.target.value) || 3)),
                  })
                }
                className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-center font-bold"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block font-bold text-slate-600">Giọng văn mặc định</label>
              <select
                value={socialCfg.tone}
                onChange={(e) =>
                  void saveSocialSettingsPatch({ tone: e.target.value as SocialPostTone })
                }
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 font-bold"
              >
                <option value="than_thien">Thân thiện</option>
                <option value="chuyen_nghiep">Chuyên nghiệp</option>
                <option value="vui_nhon">Vui nhộn</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-600">Mẫu thẻ mặc định</label>
              <select
                value={socialCfg.defaultCardTheme}
                onChange={(e) =>
                  void saveSocialSettingsPatch({ defaultCardTheme: e.target.value as SocialCardTheme })
                }
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 font-bold"
              >
                <option value="sky">Xanh nước sạch</option>
                <option value="emerald">Xanh ngọc tươi</option>
                <option value="amber">Vàng cam ưu đãi</option>
              </select>
            </div>
          </div>

          <div className="space-y-2 rounded-2xl bg-slate-50 p-3">
            <div className="font-extrabold text-slate-700">Cách đăng mặc định theo nền tảng</div>
            {(['zalo', 'facebook', 'khac'] as const).map((pf) => (
              <div key={pf} className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-700">{SOCIAL_PLATFORM_LABELS[pf]}</span>
                <select
                  value={socialCfg.defaultMethodByPlatform[pf]}
                  onChange={(e) =>
                    void saveSocialSettingsPatch({
                      defaultMethodByPlatform: {
                        ...socialCfg.defaultMethodByPlatform,
                        [pf]: e.target.value as SocialPostMethod,
                      },
                    })
                  }
                  className="h-9 rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                >
                  <option value="share_direct">Chia sẻ thẳng</option>
                  <option value="open_and_paste">Mở nhóm + Dán</option>
                </select>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Modal kéo làm mờ ảnh khách */}
      {blurTarget && (
        <PrivacyBlurEditorModal
          blob={blurTarget.blob}
          onCancel={() => setBlurTarget(null)}
          onConfirm={async (blurRegions) => {
            await saveSocialAssetFromFile({
              file: blurTarget.blob,
              targetKind: assetKind,
              targetId: assetTargetId || undefined,
              caption: assetCaption || 'Ảnh hiện trường (đã che thông tin riêng)',
              sourceJobPhotoId: blurTarget.photo.id,
              privacyBlurredConfirmed: true,
              blurRegions,
            });
            setBlurTarget(null);
            setAssetCaption('');
            onNotify('Đã làm mờ, xóa EXIF/GPS và lưu vào Kho ảnh!');
          }}
        />
      )}
    </div>
  );
}

function JobPhotoPickTile({ photo, onPick }: { photo: JobPhoto; onPick: () => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!photo.blob) return;
    const u = URL.createObjectURL(photo.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [photo.id, photo.blob]);

  return (
    <button
      type="button"
      onClick={onPick}
      className="overflow-hidden rounded-xl border border-emerald-300 bg-white text-left"
    >
      {url ? (
        <img src={url} alt="Ảnh việc" loading="lazy" className="h-20 w-full object-cover" />
      ) : (
        <div className="flex h-20 items-center justify-center bg-slate-100 text-[10px] text-slate-400">
          Ảnh trên Drive
        </div>
      )}
      <div className="px-1.5 py-1 text-[10px] font-bold text-slate-600 truncate">
        {formatDateVN(photo.takenAt.slice(0, 10))}
      </div>
    </button>
  );
}
