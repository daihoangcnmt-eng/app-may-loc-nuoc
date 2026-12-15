import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  SkipForward,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type {
  SocialCardTheme,
  SocialPostMethod,
  SocialPostProposal,
  SocialProposalGroupItem,
} from '../types/models';
import { copyToClipboard } from '../utils/messaging';
import { maybeRunAutoSocialProposalOnOpen } from '../ai/socialPostAi';
import { useSyncEngineState } from '../utils/syncEngine';
import {
  dismissSocialProposal,
  downloadSocialFilesToDevice,
  generateAndStoreOfflineProposal,
  markProposalGroupPosted,
  openSocialGroupUrl,
  undoProposalGroupPosted,
  updateProposalItemAndRerenderCard,
} from '../utils/socialPostActions';
import {
  executeOneTapGroupPost,
  OFFLINE_POST_TEMPLATES,
  SOCIAL_METHOD_LABELS,
  SOCIAL_PLATFORM_LABELS,
  SOCIAL_THEME_LABELS,
} from '../utils/socialPostEngine';

interface TodaySocialProposalCardProps {
  onOpenSocialGroups: () => void;
  onNotify: (msg: string) => void;
}

interface PendingUndoBanner {
  proposalId: string;
  groupId: string;
  groupName: string;
  historyId: string;
  prevLastPostedAt?: string;
}

export function TodaySocialProposalCard({
  onOpenSocialGroups,
  onNotify,
}: TodaySocialProposalCardProps) {
  const pendingProposals =
    useLiveQuery(
      () =>
        db.socialProposals
          .where('status')
          .equals('pending')
          .toArray(),
      []
    ) ?? [];
  const assets =
    useLiveQuery(() => db.socialAssets.filter((a) => !a.deleted).toArray(), []) ?? [];
  const groups =
    useLiveQuery(() => db.socialGroups.filter((g) => !g.deleted && g.enabled).toArray(), []) ?? [];
  const syncState = useSyncEngineState();

  // Tự tạo đề xuất 1 lần khi mở app (SAU khi đồng bộ xong) nếu đủ chu kỳ + qua giờ cài đặt
  useEffect(() => {
    if (groups.length === 0) return;
    const syncDone = !syncState.enabled || (syncState.status === 'synced' && Boolean(syncState.lastSyncedAt));
    if (!syncDone) return;
    void maybeRunAutoSocialProposalOnOpen({
      syncEnabled: syncState.enabled,
      syncCompletedAfterOpen: syncDone,
    });
  }, [groups.length, syncState.enabled, syncState.status, syncState.lastSyncedAt]);

  const proposal: SocialPostProposal | undefined = useMemo(() => {
    if (pendingProposals.length === 0) return undefined;
    return [...pendingProposals].sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || '')
    )[0];
  }, [pendingProposals]);

  // (a) Dựng SẴN File[] cho từng nhóm để bấm [Đăng] gọi navigator.share() ngay KHÔNG await nặng!
  const preparedFilesByGroup = useMemo(() => {
    const map = new Map<string, File[]>();
    if (!proposal) return map;
    const assetById = new Map(assets.map((a) => [a.id, a]));
    const dateSlug = proposal.periodKey || 'hom-nay';

    proposal.items.forEach((item, idx) => {
      const files: File[] = [];
      if (item.cardBlob) {
        files.push(
          new File([item.cardBlob], `the-quang-cao-${dateSlug}-${idx + 1}.jpg`, {
            type: 'image/jpeg',
          })
        );
      }
      const extras = (item.extraAssetIds ?? [])
        .map((id) => assetById.get(id))
        .filter((a): a is NonNullable<typeof a> => Boolean(a?.blob))
        .slice(0, 3);
      extras.forEach((a, eIdx) => {
        if (a.blob) {
          files.push(
            new File([a.blob], `anh-kem-${dateSlug}-${idx + 1}-${eIdx + 1}.jpg`, {
              type: a.mimeType || 'image/jpeg',
            })
          );
        }
      });
      map.set(item.groupId, files);
    });
    return map;
  }, [proposal, assets]);

  // ObjectURL thu nhỏ cho từng thẻ ảnh
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const next: Record<string, string> = {};
    if (proposal) {
      for (const item of proposal.items) {
        if (item.cardBlob) {
          next[item.groupId] = URL.createObjectURL(item.cardBlob);
        }
      }
    }
    setThumbUrls(next);
    return () => {
      Object.values(next).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [proposal]);

  const [expanded, setExpanded] = useState(false);
  const [sequentialMode, setSequentialMode] = useState(false);
  const [highlightedGroupId, setHighlightedGroupId] = useState<string | null>(null);
  const [undoBanner, setUndoBanner] = useState<PendingUndoBanner | null>(null);
  const [swapping, setSwapping] = useState(false);
  const [tplCounter, setTplCounter] = useState(1);

  // Modal sửa nhanh 1 nhóm
  const [editingItem, setEditingItem] = useState<SocialProposalGroupItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editTheme, setEditTheme] = useState<SocialCardTheme>('sky');
  const [editContent, setEditContent] = useState('');
  const [editMethod, setEditMethod] = useState<SocialPostMethod>('share_direct');
  const [savingEdit, setSavingEdit] = useState(false);

  const awaitingReturnRef = useRef<{
    proposalId: string;
    groupId: string;
    groupName: string;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  function showUndoFor10s(banner: PendingUndoBanner) {
    setUndoBanner(banner);
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoBanner(null);
      undoTimerRef.current = null;
    }, 10_000);
  }

  function focusNextPendingGroup(currentProp: SocialPostProposal, justPostedGroupId?: string) {
    const nextPending = currentProp.items.find(
      (i) => i.status === 'pending' && i.groupId !== justPostedGroupId
    );
    if (nextPending) {
      setHighlightedGroupId(nextPending.groupId);
      window.setTimeout(() => {
        rowRefs.current[nextPending.groupId]?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      }, 180);
    } else {
      setSequentialMode(false);
      setHighlightedGroupId(null);
    }
  }

  // (5) Khi người dùng quay lại app sau khi bấm "Mở nhóm + Dán" -> tự đánh dấu đã đăng + Hoàn tác 10s
  useEffect(() => {
    const onVisChange = async () => {
      if (document.visibilityState !== 'visible') return;
      const pending = awaitingReturnRef.current;
      if (!pending) return;
      awaitingReturnRef.current = null;

      try {
        const res = await markProposalGroupPosted({
          proposalId: pending.proposalId,
          groupId: pending.groupId,
          methodUsed: 'open_and_paste',
        });
        showUndoFor10s({
          proposalId: pending.proposalId,
          groupId: pending.groupId,
          groupName: pending.groupName,
          historyId: res.historyId,
          prevLastPostedAt: res.prevLastPostedAt,
        });
        if (sequentialMode && proposal) {
          focusNextPendingGroup(proposal, pending.groupId);
        }
      } catch {
        // bỏ qua nếu đề xuất đã đóng
      }
    };

    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [sequentialMode, proposal]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  if (!proposal || proposal.items.length === 0) {
    if (groups.length === 0) return null;
    return (
      <section className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
            <Megaphone className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-sm font-extrabold text-slate-900">Đề xuất đăng bài</div>
            <div className="truncate text-xs text-slate-500">
              {groups.length} nhóm đang bật · Chưa đến chu kỳ đăng mới
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenSocialGroups}
          className="flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-extrabold text-sky-800 active:bg-sky-100"
        >
          Mở nhóm
        </button>
      </section>
    );
  }

  async function handleOneTapPost(item: SocialProposalGroupItem) {
    if (!proposal) return;
    const files = preparedFilesByGroup.get(item.groupId) ?? [];

    const result = await executeOneTapGroupPost({
      item,
      preparedFiles: files,
      deps: {
        copyText: (text) => copyToClipboard(text),
        canShareFiles: (f) =>
          typeof navigator !== 'undefined' &&
          typeof navigator.share === 'function' &&
          typeof navigator.canShare === 'function' &&
          navigator.canShare({ files: f }),
        shareFiles: (data) => navigator.share(data),
        downloadFiles: (f) => downloadSocialFilesToDevice(f),
        openGroupUrl: (url, pf) => openSocialGroupUrl(url, pf),
      },
    });

    if (result.outcome === 'posted_direct') {
      await markProposalGroupPosted({
        proposalId: proposal.id,
        groupId: item.groupId,
        methodUsed: 'share_direct',
      });
      onNotify(result.toastMessage);
      if (sequentialMode) {
        focusNextPendingGroup(proposal, item.groupId);
      }
    } else if (result.outcome === 'aborted') {
      // (e) Người dùng hủy giữa chừng -> im lặng, không báo lỗi, không đánh dấu đã đăng
      return;
    } else if (result.outcome === 'opened_group_awaiting_return') {
      awaitingReturnRef.current = {
        proposalId: proposal.id,
        groupId: item.groupId,
        groupName: item.groupName,
      };
      onNotify(result.toastMessage);
    }
  }

  function openQuickEdit(item: SocialProposalGroupItem) {
    setEditingItem(item);
    setEditTitle(item.cardTitle);
    setEditPrice(item.priceText);
    setEditTheme(item.theme);
    setEditContent(item.content);
    setEditMethod(item.postMethod);
  }

  async function handleSaveQuickEdit() {
    if (!proposal || !editingItem || savingEdit) return;
    setSavingEdit(true);
    try {
      await updateProposalItemAndRerenderCard({
        proposalId: proposal.id,
        groupId: editingItem.groupId,
        patch: {
          cardTitle: editTitle.trim() || editingItem.cardTitle,
          priceText: editPrice.trim() || editingItem.priceText,
          theme: editTheme,
          content: editContent.trim() || editingItem.content,
          postMethod: editMethod,
        },
      });
      setEditingItem(null);
      onNotify('Đã cập nhật nội dung và vẽ lại thẻ quảng cáo!');
    } finally {
      setSavingEdit(false);
    }
  }

  const pendingCount = proposal.items.filter((i) => i.status === 'pending').length;

  return (
    <section className="rounded-3xl border border-sky-200 bg-gradient-to-br from-sky-50 via-white to-indigo-50/40 p-3.5 shadow-xs space-y-3">
      {/* Header thẻ đề xuất gọn 1 thẻ nhỏ */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-600 text-white shadow-xs">
            <Megaphone className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-extrabold text-slate-900">
              Đề xuất đăng bài hôm nay
            </h2>
            <p className="truncate text-xs text-slate-600">
              {pendingCount}/{proposal.items.length} nhóm chờ đăng
              {proposal.holidayName ? ` · ${proposal.holidayName}` : ''}
            </p>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-h-11 items-center whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
          >
            {expanded ? 'Thu gọn' : 'Đăng ngay'}
          </button>
          <button
            type="button"
            onClick={onOpenSocialGroups}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 active:bg-slate-50"
            title="Quản lý nhóm đăng bài"
            aria-label="Quản lý nhóm đăng bài"
          >
            <Settings2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Thanh Hoàn tác 10 giây sau khi quay lại từ "Mở nhóm + Dán" */}
      {undoBanner && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-300 bg-emerald-600 px-3 py-2 text-xs text-white shadow-xs">
          <span className="font-bold truncate">
            Đã đánh dấu đã đăng: {undoBanner.groupName}
          </span>
          <button
            type="button"
            onClick={async () => {
              if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
              await undoProposalGroupPosted(undoBanner);
              setUndoBanner(null);
              onNotify(`Đã hoàn tác trạng thái đăng cho "${undoBanner.groupName}".`);
            }}
            className="flex h-7 shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 text-[11px] font-extrabold text-emerald-800"
          >
            <RotateCcw className="h-3 w-3" />
            Hoàn tác
          </button>
        </div>
      )}

      {expanded && (
        <div className="space-y-3">
      {/* Nút "Đăng tất cả lần lượt" khi còn >= 2 nhóm chờ đăng */}
      {pendingCount >= 2 && (
        <button
          type="button"
          onClick={() => {
            setSequentialMode(true);
            focusNextPendingGroup(proposal);
            onNotify('Bấm nút [Đăng] đang sáng xanh ở từng nhóm lần lượt nhé!');
          }}
          className={`flex h-9 w-full items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
            sequentialMode
              ? 'bg-emerald-600 text-white'
              : 'border border-sky-300 bg-sky-100/80 text-sky-900 active:bg-sky-200'
          }`}
        >
          <SkipForward className="h-3.5 w-3.5" />
          {sequentialMode
            ? `Đang chế độ đăng lần lượt (còn ${pendingCount} nhóm)`
            : `Đăng tất cả lần lượt (${pendingCount} nhóm)`}
        </button>
      )}

      {/* Danh sách từng nhóm: ảnh thẻ thu nhỏ + 2 dòng đầu nội dung + nút lớn [Đăng] */}
      <div className="space-y-2.5">
        {proposal.items.map((item) => {
          const isPosted = item.status === 'posted';
          const isHighlighted = sequentialMode && highlightedGroupId === item.groupId && !isPosted;
          const thumbUrl = thumbUrls[item.groupId];

          return (
            <div
              key={item.groupId}
              ref={(el) => {
                rowRefs.current[item.groupId] = el;
              }}
              className={`rounded-2xl border bg-white p-3 shadow-2xs transition-all space-y-2.5 ${
                isHighlighted
                  ? 'border-2 border-emerald-500 ring-2 ring-emerald-200'
                  : isPosted
                    ? 'border-emerald-200 bg-emerald-50/30'
                    : 'border-slate-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {/* Ảnh thẻ thu nhỏ — chạm để sửa nhanh */}
                <button
                  type="button"
                  onClick={() => openQuickEdit(item)}
                  className="relative h-20 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                  title="Chạm để xem & sửa nhanh"
                >
                  {thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={item.cardTitle}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-slate-400">
                      Thẻ QC
                    </div>
                  )}
                  <span className="absolute bottom-0.5 right-0.5 rounded bg-black/60 p-0.5 text-white">
                    <Edit3 className="h-2.5 w-2.5" />
                  </span>
                </button>

                {/* Tên nhóm + nền tảng + 2 dòng đầu nội dung */}
                <button
                  type="button"
                  onClick={() => openQuickEdit(item)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex flex-wrap items-center gap-1">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                        item.platform === 'zalo'
                          ? 'bg-sky-100 text-sky-800'
                          : item.platform === 'facebook'
                            ? 'bg-indigo-100 text-indigo-800'
                            : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {SOCIAL_PLATFORM_LABELS[item.platform]}
                    </span>
                    <span className="truncate text-xs font-extrabold text-slate-900">
                      {item.groupName}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-600">
                    {item.content}
                  </p>
                  <div className="mt-1 text-[10px] font-semibold text-slate-400">
                    {SOCIAL_METHOD_LABELS[item.postMethod]} • {item.priceText}
                  </div>
                </button>
              </div>

              {/* Nút lớn [Đăng] 1 chạm */}
              {isPosted ? (
                <div className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-100 text-xs font-extrabold text-emerald-800">
                  <CheckCircle2 className="h-4 w-4" />
                  Đã đăng xong
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleOneTapPost(item)}
                  className={`flex h-11 w-full items-center justify-center gap-1.5 rounded-xl text-sm font-extrabold text-white shadow-xs transition-all ${
                    isHighlighted
                      ? 'bg-emerald-600 animate-pulse active:bg-emerald-700'
                      : item.platform === 'facebook'
                        ? 'bg-indigo-600 active:bg-indigo-700'
                        : 'bg-sky-600 active:bg-sky-700'
                  }`}
                >
                  {item.postMethod === 'share_direct' ? (
                    <Send className="h-4 w-4" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  Đăng ({SOCIAL_METHOD_LABELS[item.postMethod]})
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* 2 nút phụ nhỏ: Đổi nội dung khác / Bỏ qua lần này */}
      <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
        <button
          type="button"
          disabled={swapping}
          onClick={async () => {
            setSwapping(true);
            try {
              const nextIdx = tplCounter % OFFLINE_POST_TEMPLATES.length;
              setTplCounter((c) => c + 1);
              await generateAndStoreOfflineProposal({ preferredTemplateIndex: nextIdx });
              onNotify('Đã đổi sang nội dung & mẫu thẻ khác!');
            } finally {
              setSwapping(false);
            }
          }}
          className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 font-bold text-slate-700 active:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${swapping ? 'animate-spin' : ''}`} />
          Đổi nội dung khác
        </button>

        <button
          type="button"
          onClick={async () => {
            await dismissSocialProposal(proposal.id);
            onNotify('Đã bỏ qua đề xuất lần này.');
          }}
          className="rounded-xl px-2.5 py-1.5 font-bold text-slate-500 active:bg-slate-100"
        >
          Bỏ qua lần này
        </button>
      </div>
        </div>
      )}

      {/* Modal xem trước & sửa nhanh 1 nhóm (sửa chữ tự vẽ lại thẻ) */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-3">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Xem & sửa nhanh — {editingItem.groupName}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Sửa tiêu đề / giá / màu thẻ sẽ tự vẽ lại ảnh thẻ 1080×1350 ngay.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded-xl bg-slate-100 p-2 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {thumbUrls[editingItem.groupId] && (
              <img
                src={thumbUrls[editingItem.groupId]}
                alt="Xem trước thẻ quảng cáo"
                className="mx-auto max-h-60 rounded-2xl border border-slate-200 object-contain"
              />
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Tiêu đề trên thẻ</label>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Màu mẫu thẻ</label>
                <select
                  value={editTheme}
                  onChange={(e) => setEditTheme(e.target.value as SocialCardTheme)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                >
                  {(['sky', 'emerald', 'amber'] as const).map((t) => (
                    <option key={t} value={t}>
                      {SOCIAL_THEME_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">Cách đăng nhóm này</label>
                <select
                  value={editMethod}
                  onChange={(e) => setEditMethod(e.target.value as SocialPostMethod)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                >
                  <option value="share_direct">Chia sẻ thẳng</option>
                  <option value="open_and_paste">Mở nhóm + Dán</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Nội dung bài đăng</label>
              <textarea
                rows={5}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                className="w-full rounded-xl border border-slate-300 p-3 text-xs leading-relaxed"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="h-11 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-600"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void handleSaveQuickEdit()}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
              >
                <Check className="h-4 w-4" />
                {savingEdit ? 'Đang vẽ lại thẻ...' : 'Lưu & Vẽ lại thẻ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
