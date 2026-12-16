import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Droplets,
  FileImage,
  History,
  Loader2,
  Lock,
  Phone,
  Share2,
  X,
} from 'lucide-react';
import type {
  Apartment,
  AppSettings,
  Job,
  JobPhoto,
  Machine,
} from '../types/models';
import { formatDateVN, JOB_PHOTO_CATEGORY_LABELS } from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import { ensurePhotoBlobLoaded } from '../utils/syncEngine';
import { TDS_FIELD_LABELS } from '../utils/tdsEngine';
import {
  buildCustomerViewModel,
  buildCustomerViewPlainText,
  SERVICE_VISUAL_META,
} from '../utils/visualHistoryEngine';
import { CoreAgeDiagram } from './CoreAgeDiagram';
import { ServiceTypeIcon } from './ApartmentTimelineSection';
import { ViewportLazyPhoto } from './ViewportLazyPhoto';

interface CustomerViewModalProps {
  apartment: Apartment;
  machines: Machine[];
  jobs: Job[];
  photos: JobPhoto[];
  settings: AppSettings;
  today: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const HOLD_EXIT_MS = 2000;
const BACK_BLOCKED_HINT = 'Bấm giữ 2 giây để thoát';

type BackGuardWindowLike = {
  location: { href: string };
  history: {
    state: unknown;
    pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
    back: () => void;
  };
  addEventListener: (type: 'popstate', listener: () => void) => void;
  removeEventListener: (type: 'popstate', listener: () => void) => void;
};

/**
 * Chặn nút / cử chỉ Quay lại của Android khi đang ở Chế độ Cho khách xem:
 * - Đẩy 1 state chốt vào history khi mở.
 * - Khi popstate bắn (khách bấm Back / vuốt cạnh), đẩy lại state chốt ngay & báo nhắc, KHÔNG thoát.
 * - Chỉ khi gọi `releaseForHoldExit()` (bấm giữ đủ 2 giây) mới gỡ chặn và lùi sạch state chốt.
 */
export function setupCustomerViewBackGuard(
  win: BackGuardWindowLike,
  onBlockedBack: () => void
): { releaseForHoldExit: () => void; cleanup: () => void } {
  const lockState = { customerViewLock: true };
  let released = false;

  const isLockedState = (st: unknown): boolean =>
    Boolean(st && typeof st === 'object' && (st as { customerViewLock?: boolean }).customerViewLock);

  const handlePopState = () => {
    if (released) return;
    win.history.pushState(lockState, '', win.location.href);
    onBlockedBack();
  };

  if (!isLockedState(win.history.state)) {
    win.history.pushState(lockState, '', win.location.href);
  }
  win.addEventListener('popstate', handlePopState);

  const releaseForHoldExit = () => {
    if (released) return;
    released = true;
    win.removeEventListener('popstate', handlePopState);
    if (isLockedState(win.history.state)) {
      win.history.back();
    }
  };

  const cleanup = () => {
    if (released) return;
    released = true;
    win.removeEventListener('popstate', handlePopState);
  };

  return { releaseForHoldExit, cleanup };
}

/**
 * CHẾ ĐỘ "CHO KHÁCH XEM" — Toàn màn hình, chữ lớn, CHỈ ĐỌC.
 * Tự động ẩn 100% giá tiền, thanh toán, vốn, hoa hồng, nhãn riêng tư, ghi chú nội bộ,
 * Sổ tay sự cố, mốc liên hệ và SĐT của chủ nhà / khách thuê.
 * Thoát chế độ bắt buộc bấm giữ đủ 2 giây.
 */
export function CustomerViewModal({
  apartment,
  machines,
  jobs,
  photos,
  settings,
  today,
  onClose,
  onNotify,
}: CustomerViewModalProps) {
  const [holdProgress, setHoldProgress] = useState(0);
  const [holdHint, setHoldHint] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);
  const holdStartRef = useRef<number>(0);
  const backGuardRef = useRef<{ releaseForHoldExit: () => void; cleanup: () => void } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportedPreview, setExportedPreview] = useState<{
    blob: Blob;
    file: File;
    dataUrl: string;
  } | null>(null);
  const [viewerPhoto, setViewerPhoto] = useState<JobPhoto | null>(null);

  const model = useMemo(
    () =>
      buildCustomerViewModel({
        apartment,
        machines,
        jobs,
        photos,
        settings,
        today,
      }),
    [apartment, machines, jobs, photos, settings, today]
  );

  function triggerHoldExitHint() {
    setHoldHint(true);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setHoldHint(false);
      hintTimerRef.current = null;
    }, 2500);
  }

  // Chặn nút / cử chỉ Quay lại Android khi đang ở Chế độ Cho khách xem & dọn timer khi unmount
  useEffect(() => {
    const guard = setupCustomerViewBackGuard(window, () => {
      triggerHoldExitHint();
    });
    backGuardRef.current = guard;

    return () => {
      guard.cleanup();
      backGuardRef.current = null;
      if (holdTimerRef.current !== null) {
        window.clearInterval(holdTimerRef.current);
      }
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
      }
    };
  }, []);

  function startHoldToExit() {
    if (holdTimerRef.current !== null) {
      window.clearInterval(holdTimerRef.current);
    }
    setHoldHint(false);
    holdStartRef.current = Date.now();
    setHoldProgress(4);

    holdTimerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - holdStartRef.current;
      const pct = Math.min(100, Math.round((elapsed / HOLD_EXIT_MS) * 100));
      setHoldProgress(pct);
      if (elapsed >= HOLD_EXIT_MS) {
        if (holdTimerRef.current !== null) {
          window.clearInterval(holdTimerRef.current);
          holdTimerRef.current = null;
        }
        backGuardRef.current?.releaseForHoldExit();
        onClose();
      }
    }, 40);
  }

  function cancelHoldToExit() {
    const wasHolding = holdTimerRef.current !== null;
    if (holdTimerRef.current !== null) {
      window.clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (wasHolding && holdProgress < 100) {
      triggerHoldExitHint();
    }
    setHoldProgress(0);
  }

  async function handlePrepareAndExportProfile() {
    if (exporting) return;
    setExporting(true);
    try {
      // Nạp blob cho tối đa 2 ảnh Trước/Sau nếu cần
      const hydratedPhotos: JobPhoto[] = [];
      for (const p of model.featuredBeforeAfterPhotos.slice(0, 2)) {
        if (p.blob) {
          hydratedPhotos.push(p);
        } else {
          const loaded = await ensurePhotoBlobLoaded(p).catch(() => undefined);
          if (loaded) hydratedPhotos.push({ ...p, blob: loaded });
        }
      }

      const { renderMachineProfileImageBlob } = await import('../utils/machineProfileRenderer');
      const rendered = await renderMachineProfileImageBlob({
        model,
        beforeAfterPhotos: hydratedPhotos,
      });
      setExportedPreview({
        blob: rendered.blob,
        file: rendered.file,
        dataUrl: rendered.dataUrl,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không xuất được ảnh Hồ sơ máy.');
    } finally {
      setExporting(false);
    }
  }

  async function handleShareProfileImage() {
    if (!exportedPreview) return;
    const summaryText = buildCustomerViewPlainText(model);
    const nav = navigator as Navigator & { canShare?: (d?: ShareData) => boolean };
    if (
      typeof nav.share === 'function' &&
      (!nav.canShare || nav.canShare({ files: [exportedPreview.file] }))
    ) {
      try {
        await nav.share({
          title: `Hồ sơ máy lọc nước — ${model.apartmentLabel}`,
          text: summaryText,
          files: [exportedPreview.file],
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    // Dự phòng: tải ảnh xuống máy + chép tóm tắt
    const url = URL.createObjectURL(exportedPreview.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportedPreview.file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    await copyToClipboard(summaryText);
    onNotify('Đã tải ảnh Hồ sơ máy & chép tóm tắt — mở Zalo gửi cho khách nhé!');
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50">
      {/* Thanh trên cùng: Tiêu đề + Nút Giữ 2 giây để thoát */}
      <header className="border-b border-sky-700/20 bg-sky-600 px-4 pb-3 pt-3 text-white shadow-sm safe-top">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-sky-100">
              Hồ sơ máy lọc nước
            </div>
            <h2 className="truncate text-2xl font-black leading-tight">
              {model.apartmentLabel}
            </h2>
            {model.projectLabel && (
              <div className="truncate text-sm font-semibold text-sky-100">
                {model.projectLabel}
              </div>
            )}
          </div>

          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              startHoldToExit();
            }}
            onPointerUp={cancelHoldToExit}
            onPointerLeave={cancelHoldToExit}
            onPointerCancel={cancelHoldToExit}
            onContextMenu={(e) => e.preventDefault()}
            style={{ touchAction: 'none' }}
            className="relative flex h-12 shrink-0 select-none items-center gap-1.5 overflow-hidden rounded-2xl border border-white/35 bg-white/15 px-3.5 text-xs font-extrabold text-white active:bg-white/25"
          >
            {/* Thanh tiến trình giữ 2 giây */}
            <span
              style={{ width: `${holdProgress}%` }}
              className="pointer-events-none absolute inset-y-0 left-0 bg-emerald-400/55 transition-none"
            />
            <Lock className="relative h-4 w-4 shrink-0" />
            <span className="relative">
              {holdProgress > 0
                ? `Giữ... ${Math.max(0.1, ((100 - holdProgress) / 100) * 2).toFixed(1)}s`
                : 'Giữ 2s thoát'}
            </span>
          </button>
        </div>

        {holdHint && (
          <div className="mx-auto mt-2 max-w-lg rounded-xl bg-amber-400 px-3 py-1.5 text-center text-xs font-extrabold text-amber-950">
            {BACK_BLOCKED_HINT}
          </div>
        )}
      </header>

      {/* Nội dung chữ lớn cho khách xem */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-lg space-y-5 pb-6">
          {/* Thông tin thiết bị + Sơ đồ tuổi lõi + TDS */}
          {model.machines.length === 0 ? (
            <section className="rounded-3xl border border-slate-200 bg-white p-5 text-center text-base text-slate-500">
              Chưa có thông tin máy lọc nước cho căn hộ này.
            </section>
          ) : (
            model.machines.map((m, idx) => (
              <section
                key={m.machineId}
                className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {model.machines.length > 1 && (
                      <span className="rounded-lg bg-slate-900 px-2.5 py-0.5 text-xs font-extrabold text-white">
                        Máy {idx + 1}
                      </span>
                    )}
                    <h3 className="text-xl font-black text-slate-900">{m.displayName}</h3>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-slate-600">
                    {m.coreCount && <span>Số lõi: {m.coreCount} lõi</span>}
                    <span>Ngày mua/lắp: {m.purchaseDateLabel}</span>
                  </div>
                </div>

                {/* Sơ đồ tuổi lõi chữ lớn */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-base font-extrabold text-sky-900">
                    <Droplets className="h-5 w-5 text-sky-600" />
                    Tình trạng tuổi lõi hiện tại
                  </div>
                  <CoreAgeDiagram bars={m.coreDiagram} largeMode />
                </div>

                {/* Chỉ số TDS gần nhất */}
                {m.tdsHealth.readings.length > 0 && (
                  <div className="rounded-2xl border border-cyan-200 bg-cyan-50/70 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-base font-extrabold text-cyan-950">
                        Chỉ số chất lượng nước (TDS)
                      </span>
                      {m.tdsHealth.needsRoCheck ? (
                        <span className="rounded-full bg-rose-600 px-3 py-1 text-xs font-extrabold text-white">
                          {m.tdsHealth.warningLabel}
                        </span>
                      ) : m.tdsHealth.functionalAbnormal ? (
                        <span className="rounded-full bg-amber-500 px-3 py-1 text-xs font-extrabold text-white">
                          {m.tdsHealth.functionalCustomerNote || m.tdsHealth.functionalNote}
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-extrabold text-emerald-800">
                          Ổn định
                        </span>
                      )}
                    </div>

                    {(() => {
                      const latest = m.tdsHealth.readings[m.tdsHealth.readings.length - 1];
                      return (
                        <div className="space-y-1.5">
                          <div className="text-xs font-semibold text-slate-500">
                            Đo gần nhất ngày {formatDateVN(latest.date)}:
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            {latest.tdsFeed !== undefined && (
                              <div className="rounded-xl bg-white p-3 border border-cyan-100">
                                <div className="text-xs font-semibold text-slate-500">
                                  {TDS_FIELD_LABELS.tdsFeed}
                                </div>
                                <div className="text-xl font-black text-slate-800">
                                  {latest.tdsFeed} ppm
                                </div>
                              </div>
                            )}
                            {latest.tdsAfterRo !== undefined && (
                              <div className="rounded-xl bg-white p-3 border border-cyan-100">
                                <div className="text-xs font-semibold text-slate-500">
                                  {TDS_FIELD_LABELS.tdsAfterRo}
                                </div>
                                <div
                                  className={`text-xl font-black ${
                                    m.tdsHealth.needsRoCheck ? 'text-rose-600' : 'text-cyan-700'
                                  }`}
                                >
                                  {latest.tdsAfterRo} ppm
                                  {latest.tdsLegacyUncertainPoint ? '?' : ''}
                                </div>
                              </div>
                            )}
                            {latest.tdsAfterFunctional !== undefined && (
                              <div className="rounded-xl bg-white p-3 border border-cyan-100">
                                <div className="text-xs font-semibold text-slate-500">
                                  {TDS_FIELD_LABELS.tdsAfterFunctional}
                                </div>
                                <div className="text-xl font-black text-teal-700">
                                  {latest.tdsAfterFunctional} ppm
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </section>
            ))
          )}

          {/* Dòng thời gian bảo trì rút gọn (KHÔNG giá, KHÔNG thanh toán, KHÔNG nội bộ) */}
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs space-y-3.5">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-sky-600" />
              <h3 className="text-lg font-extrabold text-slate-900">
                Lịch sử bảo trì ({model.timeline.length} lần)
              </h3>
            </div>

            {model.timeline.length === 0 ? (
              <p className="text-sm text-slate-500">Chưa có lịch sử bảo trì hoàn thành.</p>
            ) : (
              <div className="space-y-3">
                {model.timeline.map((item) => {
                  const meta = SERVICE_VISUAL_META[item.primaryServiceType];
                  return (
                    <div
                      key={item.jobId}
                      className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-base font-black text-slate-900">
                          {item.dateLabel}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-extrabold ${meta.badgeClass}`}
                        >
                          <ServiceTypeIcon iconKey={meta.iconKey} className="h-3.5 w-3.5" />
                          {item.serviceLabels.join(', ')}
                        </span>
                      </div>

                      {item.inspectionFindings && item.inspectionFindings.length > 0 && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 space-y-1">
                          <div className="text-xs font-extrabold uppercase tracking-wide text-amber-900">
                            Kết quả kiểm tra
                          </div>
                          <ul className="space-y-0.5 text-sm font-semibold text-slate-800">
                            {item.inspectionFindings.map((finding, fIdx) => (
                              <li key={fIdx}>• {finding}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {item.itemsSummary && (
                        <div className="text-base font-semibold text-slate-800 leading-snug">
                          {item.itemsSummary}
                        </div>
                      )}

                      {item.tdsLines.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {item.tdsLines.map((tl) => (
                            <span
                              key={tl.key}
                              className="rounded-xl border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-xs font-bold text-cyan-900"
                            >
                              {tl.label}: {tl.value} ppm{tl.isLegacyUncertain ? '?' : ''}
                            </span>
                          ))}
                        </div>
                      )}

                      {item.beforeAfterPhotos.length > 0 && (
                        <div className="flex gap-2.5 overflow-x-auto pt-1">
                          {item.beforeAfterPhotos.map((photo) => (
                            <button
                              key={photo.id}
                              type="button"
                              onClick={() => setViewerPhoto(photo)}
                              className="relative h-24 w-28 shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-slate-100"
                            >
                              <ViewportLazyPhoto
                                photo={photo}
                                alt={JOB_PHOTO_CATEGORY_LABELS[photo.category]}
                                className="h-full w-full object-cover"
                              />
                              <span className="absolute bottom-1 left-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-bold text-white">
                                {photo.category === 'truoc' ? 'Trước' : 'Sau'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Thông tin Hồ sơ của tôi (chỉ SĐT của chủ app để khách liên hệ) */}
          <section className="rounded-3xl border border-sky-200 bg-sky-50/70 p-4 text-center space-y-1">
            <div className="text-base font-extrabold text-sky-950">{model.shopName}</div>
            {model.shopArea && (
              <div className="text-xs font-semibold text-sky-800">{model.shopArea}</div>
            )}
            {model.shopPhone && (
              <div className="inline-flex items-center justify-center gap-1.5 pt-1 text-sm font-black text-sky-700">
                <Phone className="h-4 w-4" />
                Hotline / Zalo: {model.shopPhone}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Thanh đáy: Xuất ảnh Hồ sơ máy gửi Zalo */}
      <div className="border-t border-slate-200 bg-white p-3 shadow-md">
        <div className="mx-auto max-w-lg">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handlePrepareAndExportProfile()}
            className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-xs active:bg-sky-700 disabled:opacity-60"
          >
            {exporting ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                Đang tạo ảnh Hồ sơ máy...
              </>
            ) : (
              <>
                <FileImage className="h-5 w-5" />
                Xuất ảnh Hồ sơ máy (gửi Zalo)
              </>
            )}
          </button>
        </div>
      </div>

      {/* Xem trước & Chia sẻ ảnh Hồ sơ máy */}
      {exportedPreview && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/90 p-3">
          <div className="mx-auto flex w-full max-w-lg items-center justify-between pb-2 text-white">
            <div className="text-sm font-extrabold">Xem trước ảnh Hồ sơ máy</div>
            <button
              type="button"
              onClick={() => setExportedPreview(null)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white"
              aria-label="Đóng xem trước"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="mx-auto flex-1 w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-2">
            <img
              src={exportedPreview.dataUrl}
              alt="Ảnh Hồ sơ máy lọc nước"
              className="w-full rounded-xl"
            />
          </div>
          <div className="mx-auto mt-3 flex w-full max-w-lg gap-2">
            <button
              type="button"
              onClick={() => setExportedPreview(null)}
              className="h-12 rounded-2xl bg-white/15 px-4 text-sm font-bold text-white"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={() => void handleShareProfileImage()}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-500 text-base font-extrabold text-white active:bg-emerald-600"
            >
              <Share2 className="h-5 w-5" />
              Gửi qua Zalo
            </button>
          </div>
        </div>
      )}

      {/* Lightbox xem ảnh lớn */}
      {viewerPhoto && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/92 p-3 text-white"
          onClick={() => setViewerPhoto(null)}
        >
          <div className="flex items-center justify-between pb-2">
            <div className="text-base font-extrabold">
              {JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
            </div>
            <button
              type="button"
              onClick={() => setViewerPhoto(null)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white"
              aria-label="Đóng xem ảnh"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div
            className="flex flex-1 items-center justify-center overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <ViewportLazyPhoto
              photo={viewerPhoto}
              alt={JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
              eager
              className="max-h-full max-w-full rounded-2xl object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
