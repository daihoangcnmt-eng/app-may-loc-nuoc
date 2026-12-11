import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, CheckCircle2, ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { db } from '../db/database';
import type { JobPhoto, JobPhotoCategory } from '../types/models';
import { formatBytesVN, JOB_PHOTO_CATEGORY_LABELS } from '../utils/format';
import { compressImageFile } from '../utils/photoUtils';
import { getLocalDeviceId, newUUID } from '../utils/uuid';

interface PhotoCaptureModalProps {
  apartmentId: string;
  jobId?: string;
  machineId?: string;
  title?: string;
  subtitle?: string;
  showSkip?: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const PRIMARY_CATEGORIES: Array<{ key: JobPhotoCategory; hint: string }> = [
  { key: 'truoc', hint: 'Hiện trạng máy trước khi tháo' },
  { key: 'sau', hint: 'Máy gọn sạch sau khi hoàn thành' },
  { key: 'loi_cu', hint: 'Lõi bẩn đã tháo để gửi khách xem' },
  { key: 'tem_may', hint: 'Tem hãng / model / ngày sản xuất' },
];

function BlobThumbnail({ blob, alt }: { blob?: Blob; alt: string }) {
  const [url, setUrl] = useState<string>('');
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);

  if (!url) return <div className="h-full w-full animate-pulse bg-slate-200" />;
  return <img src={url} alt={alt} className="h-full w-full object-cover" />;
}

export function PhotoCaptureModal({
  apartmentId,
  jobId,
  machineId,
  title = 'Chụp ảnh hiện trạng',
  subtitle = 'Ảnh tự nén ~200KB, lưu offline trên máy để gửi khách hoặc xem lại sau.',
  showSkip = true,
  onClose,
  onNotify,
}: PhotoCaptureModalProps) {
  const existingPhotos =
    useLiveQuery(async () => {
      const list = jobId
        ? await db.jobPhotos.where('jobId').equals(jobId).toArray()
        : await db.jobPhotos.where('apartmentId').equals(apartmentId).toArray();
      return list.filter((p) => !p.deleted);
    }, [jobId, apartmentId]) ?? [];

  const [busyCategory, setBusyCategory] = useState<JobPhotoCategory | null>(null);
  const [showOtherSlot, setShowOtherSlot] = useState(false);

  async function handleFilesSelected(category: JobPhotoCategory, fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setBusyCategory(category);
    let added = 0;
    try {
      const files = Array.from(fileList);
      for (const file of files) {
        const compressed = await compressImageFile(file);
        const record: JobPhoto = {
          id: newUUID(),
          jobId,
          machineId,
          apartmentId,
          category,
          blob: compressed.blob,
          mimeType: compressed.mimeType,
          sizeBytes: compressed.sizeBytes,
          width: compressed.width,
          height: compressed.height,
          takenAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          deviceId: getLocalDeviceId(),
        };
        await db.jobPhotos.put(record);
        added++;
      }
      if (added > 0) {
        onNotify(`Đã lưu ${added} ảnh (${JOB_PHOTO_CATEGORY_LABELS[category]})!`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể xử lý ảnh. Vui lòng thử lại.');
    } finally {
      setBusyCategory(null);
    }
  }

  async function handleDeletePhoto(photoId: string) {
    await db.jobPhotos.update(photoId, {
      deleted: true,
      blob: undefined,
      updatedAt: new Date().toISOString(),
      deviceId: getLocalDeviceId(),
    });
    onNotify('Đã xóa ảnh.');
  }

  const allSlots = showOtherSlot
    ? [...PRIMARY_CATEGORIES, { key: 'khac' as JobPhotoCategory, hint: 'Ảnh khác (vị trí cút, nguồn nước...)' }]
    : PRIMARY_CATEGORIES;

  const totalCount = existingPhotos.length;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-3">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">{title}</h3>
            <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 4 ô chụp ảnh theo loại (mỗi ô chụp được nhiều ảnh: camera + thư viện) */}
        <div className="space-y-2.5">
          {allSlots.map((slot) => {
            const catPhotos = existingPhotos.filter((p) => p.category === slot.key);
            const isBusy = busyCategory === slot.key;

            return (
              <div
                key={slot.key}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                      <span>{JOB_PHOTO_CATEGORY_LABELS[slot.key]}</span>
                      {catPhotos.length > 0 && (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-800">
                          {catPhotos.length} ảnh
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">{slot.hint}</div>
                  </div>
                  {isBusy && <Loader2 className="h-4 w-4 animate-spin text-sky-600" />}
                </div>

                {/* Nút Chụp Camera + Chọn từ Thư viện */}
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700">
                    <Camera className="h-4 w-4" />
                    Chụp ảnh
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        handleFilesSelected(slot.key, e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>

                  <label className="flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 active:bg-slate-50">
                    <ImagePlus className="h-4 w-4" />
                    Thư viện
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        handleFilesSelected(slot.key, e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {/* Danh sách thumbnail đã chụp trong ô này */}
                {catPhotos.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 pt-0.5">
                    {catPhotos.map((p) => (
                      <div
                        key={p.id}
                        className="relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                      >
                        <BlobThumbnail blob={p.blob} alt={JOB_PHOTO_CATEGORY_LABELS[p.category]} />
                        <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {formatBytesVN(p.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeletePhoto(p.id)}
                          className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-rose-600/90 text-white shadow-xs"
                          aria-label="Xóa ảnh"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {!showOtherSlot && (
          <button
            type="button"
            onClick={() => setShowOtherSlot(true)}
            className="w-full text-center text-xs font-bold text-sky-700 underline"
          >
            + Thêm ô ảnh "Khác"
          </button>
        )}

        <div className="grid grid-cols-2 gap-2 pt-1">
          {showSkip ? (
            <button
              type="button"
              onClick={onClose}
              className="h-12 rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
            >
              Bỏ qua
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="h-12 rounded-2xl border border-slate-300 bg-white text-sm font-bold text-slate-700 active:bg-slate-50"
            >
              Đóng
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-12 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white active:bg-emerald-700"
          >
            <CheckCircle2 className="h-4 w-4" />
            Hoàn tất {totalCount > 0 ? `(${totalCount})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
