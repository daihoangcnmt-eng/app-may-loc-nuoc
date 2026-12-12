import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, Check, CloudDownload, Image as ImageIcon, Loader2, Share2, Trash2, X } from 'lucide-react';
import { db } from '../db/database';
import type { JobPhoto, JobPhotoCategory } from '../types/models';
import { formatBytesVN, formatDateTimeVN, formatDateVN, JOB_PHOTO_CATEGORY_LABELS } from '../utils/format';
import { sharePhotosWithCustomer } from '../utils/photoUtils';
import { ensurePhotoBlobLoaded } from '../utils/syncEngine';
import { getLocalDeviceId } from '../utils/uuid';
import { PhotoCaptureModal } from './PhotoCaptureModal';

interface PhotoGalleryProps {
  apartmentId: string;
  jobId?: string;
  machineId?: string;
  title?: string;
  shareCaption?: string;
  onNotify: (msg: string) => void;
}

const ALL_CATEGORIES: JobPhotoCategory[] = ['truoc', 'sau', 'loi_cu', 'tem_may', 'phieu_dich_vu', 'khac'];

function LazyPhotoImg({
  photo,
  alt,
  className,
}: {
  photo: JobPhoto;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState('');
  const [loadingRemote, setLoadingRemote] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (photo.blob) {
      const u = URL.createObjectURL(photo.blob);
      setUrl(u);
      return () => URL.revokeObjectURL(u);
    }

    // Chưa có Blob cục bộ (vừa đồng bộ metadata từ máy kia) -> tải lười từ Drive khi mở xem!
    setLoadingRemote(true);
    void ensurePhotoBlobLoaded(photo).finally(() => {
      if (!cancelled) setLoadingRemote(false);
    });
    return () => {
      cancelled = true;
    };
  }, [photo.id, photo.blob]);

  if (url) {
    return <img src={url} alt={alt} className={className} />;
  }

  return (
    <div
      className={`flex flex-col items-center justify-center gap-1 bg-slate-100 text-slate-400 ${className ?? ''}`}
    >
      {loadingRemote ? (
        <Loader2 className="h-5 w-5 animate-spin text-sky-600" />
      ) : (
        <CloudDownload className="h-5 w-5" />
      )}
      <span className="px-1 text-center text-[10px] font-semibold">
        {loadingRemote ? 'Đang tải...' : 'Cần mạng'}
      </span>
    </div>
  );
}

export function PhotoGallery({
  apartmentId,
  jobId,
  machineId,
  title = 'Ảnh hiện trạng',
  shareCaption,
  onNotify,
}: PhotoGalleryProps) {
  const rawPhotos =
    useLiveQuery(async () => {
      const list = jobId
        ? await db.jobPhotos.where('jobId').equals(jobId).toArray()
        : await db.jobPhotos.where('apartmentId').equals(apartmentId).toArray();
      return list
        .filter((p) => !p.deleted)
        .sort((a, b) => (b.takenAt || '').localeCompare(a.takenAt || ''));
    }, [apartmentId, jobId]) ?? [];

  const [categoryFilter, setCategoryFilter] = useState<'all' | JobPhotoCategory>('all');
  const [showCapture, setShowCapture] = useState(false);
  const [viewerPhotoId, setViewerPhotoId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [noteDraft, setNoteDraft] = useState('');

  const viewerPhoto = useMemo(
    () => (viewerPhotoId ? rawPhotos.find((p) => p.id === viewerPhotoId) ?? null : null),
    [viewerPhotoId, rawPhotos]
  );

  const filteredPhotos = useMemo(() => {
    if (categoryFilter === 'all') return rawPhotos;
    return rawPhotos.filter((p) => p.category === categoryFilter);
  }, [rawPhotos, categoryFilter]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleSharePhotos(photosToSend: JobPhoto[]) {
    if (photosToSend.length === 0) {
      onNotify('Chưa có ảnh nào để gửi.');
      return;
    }
    const hydrated: JobPhoto[] = [];
    for (const p of photosToSend) {
      if (p.blob) {
        hydrated.push(p);
      } else {
        const blob = await ensurePhotoBlobLoaded(p);
        if (blob) hydrated.push({ ...p, blob });
      }
    }
    if (hydrated.length === 0) {
      onNotify('Chưa tải được ảnh từ Drive (hãy kết nối mạng rồi thử lại).');
      return;
    }

    const res = await sharePhotosWithCustomer(hydrated, shareCaption);
    if (res.shared) {
      onNotify(`Đã mở chia sẻ ${hydrated.length} ảnh qua Zalo!`);
      setSelectMode(false);
      setSelectedIds([]);
    } else if (res.fallbackDownloaded) {
      onNotify('Trình duyệt không hỗ trợ chia sẻ file trực tiếp — đã tải ảnh xuống máy để gửi qua Zalo.');
    }
  }

  async function handleDeletePhoto(photo: JobPhoto) {
    const ok = window.confirm(`Xóa ảnh "${JOB_PHOTO_CATEGORY_LABELS[photo.category]}" này?`);
    if (!ok) return;
    await db.jobPhotos.update(photo.id, {
      deleted: true,
      blob: undefined,
      updatedAt: new Date().toISOString(),
      deviceId: getLocalDeviceId(),
    });
    if (viewerPhotoId === photo.id) setViewerPhotoId(null);
    setSelectedIds((prev) => prev.filter((id) => id !== photo.id));
    onNotify('Đã xóa ảnh hiện trạng.');
  }

  async function handleSaveNote() {
    if (!viewerPhoto) return;
    await db.jobPhotos.update(viewerPhoto.id, { note: noteDraft.trim() || undefined });
    onNotify('Đã lưu ghi chú ảnh.');
  }

  const totalBytes = rawPhotos.reduce((s, p) => s + (p.sizeBytes || p.blob?.size || 0), 0);

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
            <ImageIcon className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              {title} ({rawPhotos.length})
            </h3>
            {rawPhotos.length > 0 && (
              <div className="text-[11px] text-slate-500">
                Dung lượng: {formatBytesVN(totalBytes)}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowCapture(true)}
          className="flex h-9 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
        >
          <Camera className="h-3.5 w-3.5" />
          Chụp / Thêm
        </button>
      </div>

      {rawPhotos.length === 0 ? (
        <p className="text-xs text-slate-500">
          Chưa có ảnh hiện trạng. Bấm "Chụp / Thêm" để lưu ảnh trước/sau, lõi cũ hoặc tem máy.
        </p>
      ) : (
        <>
          {/* Lọc theo loại ảnh */}
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                categoryFilter === 'all'
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              Tất cả ({rawPhotos.length})
            </button>
            {ALL_CATEGORIES.map((cat) => {
              const cnt = rawPhotos.filter((p) => p.category === cat).length;
              if (cnt === 0) return null;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    categoryFilter === cat
                      ? 'bg-sky-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-600'
                  }`}
                >
                  {JOB_PHOTO_CATEGORY_LABELS[cat]} ({cnt})
                </button>
              );
            })}
          </div>

          {/* Thanh Gửi ảnh cho khách */}
          <div className="flex items-center gap-2">
            {!selectMode ? (
              <>
                <button
                  type="button"
                  onClick={() => handleSharePhotos(filteredPhotos.slice(0, 10))}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white active:bg-emerald-700"
                >
                  <Share2 className="h-4 w-4" />
                  Gửi ảnh cho khách ({Math.min(filteredPhotos.length, 10)})
                </button>
                {filteredPhotos.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectMode(true);
                      setSelectedIds([]);
                    }}
                    className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
                  >
                    Chọn ảnh
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={selectedIds.length === 0}
                  onClick={() =>
                    handleSharePhotos(rawPhotos.filter((p) => selectedIds.includes(p.id)))
                  }
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-extrabold text-white disabled:opacity-50"
                >
                  <Share2 className="h-4 w-4" />
                  Gửi {selectedIds.length} ảnh đã chọn
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedIds([]);
                  }}
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600"
                >
                  Hủy
                </button>
              </>
            )}
          </div>

          {/* Lưới ảnh theo thời gian */}
          <div className="grid grid-cols-3 gap-2">
            {filteredPhotos.map((photo) => {
              const isSelected = selectedIds.includes(photo.id);
              return (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => {
                    if (selectMode) {
                      toggleSelect(photo.id);
                    } else {
                      setViewerPhotoId(photo.id);
                      setNoteDraft(photo.note || '');
                    }
                  }}
                  className={`relative aspect-square overflow-hidden rounded-2xl border-2 bg-slate-100 text-left ${
                    isSelected ? 'border-emerald-600 ring-2 ring-emerald-200' : 'border-slate-200'
                  }`}
                >
                  <LazyPhotoImg
                    photo={photo}
                    alt={JOB_PHOTO_CATEGORY_LABELS[photo.category]}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute left-1 top-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white">
                    {JOB_PHOTO_CATEGORY_LABELS[photo.category]}
                  </span>
                  <span className="absolute bottom-1 right-1 rounded bg-black/55 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                    {formatDateVN(photo.takenAt.slice(0, 10)).slice(0, 5)}
                  </span>
                  {selectMode && (
                    <span
                      className={`absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full border ${
                        isSelected
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-white bg-black/35 text-transparent'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Modal chụp / thêm ảnh */}
      {showCapture && (
        <PhotoCaptureModal
          apartmentId={apartmentId}
          jobId={jobId}
          machineId={machineId}
          showSkip={false}
          onClose={() => setShowCapture(false)}
          onNotify={onNotify}
        />
      )}

      {/* Lightbox xem ảnh to */}
      {viewerPhoto && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/92 p-3 text-white">
          <div className="flex items-center justify-between gap-2 pb-2">
            <div className="min-w-0">
              <div className="text-sm font-extrabold">
                {JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
              </div>
              <div className="text-[11px] text-slate-300">
                {formatDateTimeVN(viewerPhoto.takenAt)} • {formatBytesVN(viewerPhoto.sizeBytes)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setViewerPhotoId(null)}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white"
              aria-label="Đóng xem ảnh"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex flex-1 items-center justify-center overflow-hidden">
            <LazyPhotoImg
              photo={viewerPhoto}
              alt={JOB_PHOTO_CATEGORY_LABELS[viewerPhoto.category]}
              className="max-h-full max-w-full rounded-2xl object-contain"
            />
          </div>

          <div className="mt-3 space-y-2 pb-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Thêm ghi chú cho ảnh này..."
                className="h-10 flex-1 rounded-xl border border-white/20 bg-white/10 px-3 text-xs text-white placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={handleSaveNote}
                className="h-10 rounded-xl bg-sky-600 px-3 text-xs font-bold text-white"
              >
                Lưu chú thích
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSharePhotos([viewerPhoto])}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-sm font-extrabold text-white"
              >
                <Share2 className="h-4 w-4" />
                Gửi ảnh cho khách
              </button>
              <button
                type="button"
                onClick={() => handleDeletePhoto(viewerPhoto)}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-rose-600 text-sm font-extrabold text-white"
              >
                <Trash2 className="h-4 w-4" />
                Xóa ảnh
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
