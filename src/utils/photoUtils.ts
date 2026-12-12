import type { JobPhoto } from '../types/models';
import { JOB_PHOTO_CATEGORY_LABELS } from './format';

export interface CompressedPhotoResult {
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
}

/**
 * Nén ảnh chụp hiện trạng trên trình duyệt:
 * - Cạnh dài tối đa ~1280px (giữ tỉ lệ)
 * - JPEG quality ~0.7 (tự giảm nhẹ nếu > 260KB để đạt mục tiêu ~200KB)
 */
export async function compressImageFile(
  file: File | Blob,
  options?: { maxLongEdge?: number; quality?: number; targetBytes?: number }
): Promise<CompressedPhotoResult> {
  const maxLongEdge = options?.maxLongEdge ?? 1280;
  const initialQuality = options?.quality ?? 0.7;
  const targetBytes = options?.targetBytes ?? 230 * 1024;

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể đọc ảnh đã chọn.'));
      el.src = objectUrl;
    });

    const origW = img.naturalWidth || img.width || 1280;
    const origH = img.naturalHeight || img.height || 960;
    const longEdge = Math.max(origW, origH);
    const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
    const width = Math.max(1, Math.round(origW * scale));
    const height = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ nén ảnh Canvas.');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const toBlob = (q: number) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Không thể nén ảnh JPEG.'))),
          'image/jpeg',
          q
        );
      });

    let blob = await toBlob(initialQuality);
    if (blob.size > targetBytes) {
      const smaller = await toBlob(0.56);
      if (smaller.size < blob.size) blob = smaller;
    }

    return {
      blob,
      mimeType: 'image/jpeg',
      sizeBytes: blob.size,
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Nén ảnh RIÊNG cho AI đọc chữ (hóa đơn, tem máy, ảnh chụp chat Zalo):
 * - Cạnh dài ~1600px, JPEG quality 0.82 (đủ sắc nét để OCR model/giá/chữ nhỏ)
 * - KHÔNG dùng chung bản nén ~200KB của ảnh hiện trạng và KHÔNG tự lưu vào IndexedDB.
 */
export async function compressImageForAI(
  file: File | Blob
): Promise<{ base64: string; mimeType: string; sizeBytes: number; width: number; height: number }> {
  const compressed = await compressImageFile(file, {
    maxLongEdge: 1600,
    quality: 0.82,
    targetBytes: 550 * 1024,
  });
  const base64 = await blobToBase64(compressed.blob);
  return {
    base64,
    mimeType: compressed.mimeType,
    sizeBytes: compressed.sizeBytes,
    width: compressed.width,
    height: compressed.height,
  };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Không thể mã hóa ảnh sang base64.'));
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64: string, mimeType = 'image/jpeg'): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/**
 * Gửi 1 hoặc nhiều ảnh cho khách qua Web Share API (files) — mở thẳng danh sách chia sẻ Zalo trên Android/iPhone.
 * Nếu trình duyệt không hỗ trợ share files, trả về { shared: false, fallbackDownloaded: true }.
 */
export async function sharePhotosWithCustomer(
  photos: JobPhoto[],
  caption?: string
): Promise<{ shared: boolean; fallbackDownloaded: boolean }> {
  const readyPhotos = photos.filter((p): p is JobPhoto & { blob: Blob } => Boolean(p.blob));
  if (readyPhotos.length === 0) return { shared: false, fallbackDownloaded: false };

  const files = readyPhotos.map((p, idx) => {
    const catSlug = p.category.replace(/_/g, '-');
    const dateSlug = (p.takenAt || '').slice(0, 10) || 'anh';
    return new File([p.blob], `${catSlug}_${dateSlug}_${idx + 1}.jpg`, {
      type: p.mimeType || 'image/jpeg',
    });
  });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files })
  ) {
    try {
      await navigator.share({
        title: caption || 'Ảnh hiện trạng máy lọc nước',
        text:
          caption ||
          photos
            .map((p) => JOB_PHOTO_CATEGORY_LABELS[p.category])
            .filter((v, i, a) => a.indexOf(v) === i)
            .join(', '),
        files,
      });
      return { shared: true, fallbackDownloaded: false };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { shared: false, fallbackDownloaded: false };
      }
    }
  }

  // Fallback: tải ảnh đầu tiên (hoặc các ảnh) xuống máy để gửi thủ công qua Zalo
  for (const f of files) {
    const url = URL.createObjectURL(f);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return { shared: false, fallbackDownloaded: true };
}
