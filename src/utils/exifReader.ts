/**
 * Đọc ngày giờ chụp EXIF trực tiếp từ file JPEG trên máy (100% offline, không AI, không thư viện ngoài).
 * - Hỗ trợ APP1 "Exif\0\0" với cả TIFF Little-Endian ("II") và Big-Endian ("MM").
 * - Ưu tiên tag DateTimeOriginal (0x9003) > CreateDate (0x9004) > DateTime (0x0132).
 * - Nếu ảnh không có EXIF / bị Zalo-Facebook xóa EXIF -> fallback sang `lastModifiedMs` và gắn `dateUncertain: true`.
 */

export interface ExtractedPhotoTimestamp {
  /** ISO datetime dạng YYYY-MM-DDTHH:mm:ss */
  takenAtISO: string;
  /** Ngày YYYY-MM-DD */
  dateISO: string;
  /** Giờ HH:mm */
  timeHHmm: string;
  /** Timestamp phút kể từ epoch (dùng gom nhóm ảnh chụp cách nhau <= 2 giờ) */
  epochMs: number;
  /** true nếu đọc được trực tiếp từ EXIF; false nếu fallback từ ngày sửa file */
  fromExif: boolean;
  /** true nếu không đọc được EXIF ("ngày không chắc") */
  dateUncertain: boolean;
}

function readAscii(view: DataView, start: number, len: number): string {
  let out = '';
  const end = Math.min(view.byteLength, start + len);
  for (let i = start; i < end; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

/** Parse chuỗi ngày EXIF chuẩn "YYYY:MM:DD HH:mm:ss" */
export function parseExifDateString(raw?: string): ExtractedPhotoTimestamp | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const yyyy = Number(m[1]);
  const mm = Number(m[2]);
  const dd = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6] || '0');
  if (yyyy < 2005 || yyyy > 2040 || mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return null;
  }
  const dateISO = `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  const timeHHmm = `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  const takenAtISO = `${dateISO}T${timeHHmm}:${String(ss).padStart(2, '0')}`;
  // Tính epoch theo giờ VN (+07:00) để gom nhóm nhất quán bất kể timezone máy chạy test
  const epochMs = Date.parse(`${takenAtISO}+07:00`);
  if (Number.isNaN(epochMs)) return null;
  return {
    takenAtISO,
    dateISO,
    timeHHmm,
    epochMs,
    fromExif: true,
    dateUncertain: false,
  };
}

function readIfdDateTags(
  view: DataView,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean
): { exifIfdPointer?: number; dateOriginal?: string; createDate?: string; dateTime?: string } {
  const start = tiffStart + ifdOffset;
  if (start + 2 > view.byteLength) return {};
  const entries = view.getUint16(start, littleEndian);
  const res: {
    exifIfdPointer?: number;
    dateOriginal?: string;
    createDate?: string;
    dateTime?: string;
  } = {};

  for (let i = 0; i < entries; i++) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);

    if (tag === 0x8769) {
      // ExifIFDPointer
      res.exifIfdPointer = view.getUint32(entryOffset + 8, littleEndian);
      continue;
    }

    if (type === 2 && (tag === 0x9003 || tag === 0x9004 || tag === 0x0132) && count >= 10 && count <= 64) {
      const valueOffset =
        count <= 4
          ? entryOffset + 8
          : tiffStart + view.getUint32(entryOffset + 8, littleEndian);
      if (valueOffset >= 0 && valueOffset + count <= view.byteLength) {
        const str = readAscii(view, valueOffset, count);
        if (tag === 0x9003) res.dateOriginal = str;
        else if (tag === 0x9004) res.createDate = str;
        else if (tag === 0x0132) res.dateTime = str;
      }
    }
  }
  return res;
}

/** Đọc ngày chụp EXIF trực tiếp từ buffer JPEG (trả null nếu không có EXIF hoặc không phải JPEG) */
export function extractExifDateFromArrayBuffer(buffer: ArrayBuffer | Uint8Array): ExtractedPhotoTimestamp | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Kiểm tra JPEG SOI (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) return null;

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    // SOS (0xDA) hoặc EOI (0xD9) -> hết phần metadata
    if (marker === 0xda || marker === 0xd9) break;

    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) break;

    if (marker === 0xe1) {
      // APP1 segment: kiểm tra tiền tố "Exif\0\0"
      const headerStart = offset + 4;
      if (headerStart + 14 <= view.byteLength && readAscii(view, headerStart, 6) === 'Exif') {
        const tiffStart = headerStart + 6;
        const endianMark = readAscii(view, tiffStart, 2);
        const littleEndian = endianMark === 'II';
        if (littleEndian || endianMark === 'MM') {
          const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
          const ifd0 = readIfdDateTags(view, tiffStart, firstIfdOffset, littleEndian);
          let exifTags: ReturnType<typeof readIfdDateTags> = {};
          if (ifd0.exifIfdPointer !== undefined) {
            exifTags = readIfdDateTags(view, tiffStart, ifd0.exifIfdPointer, littleEndian);
          }
          const rawDate =
            exifTags.dateOriginal ||
            exifTags.createDate ||
            ifd0.dateOriginal ||
            ifd0.dateTime;
          const parsed = parseExifDateString(rawDate);
          if (parsed) return parsed;
        }
      }
    }

    offset += 2 + segmentLength;
  }

  return null;
}

/** Chuyển mốc `lastModifiedMs` sang giờ Việt Nam (+07:00) làm ngày dự phòng kèm cờ `dateUncertain: true` */
export function buildFallbackTimestampFromLastModified(lastModifiedMs?: number): ExtractedPhotoTimestamp {
  const safeMs =
    typeof lastModifiedMs === 'number' && Number.isFinite(lastModifiedMs) && lastModifiedMs > 0
      ? lastModifiedMs
      : Date.now();
  // Chuyển sang UTC+7 để đồng nhất ngày Việt Nam
  const vnDate = new Date(safeMs + 7 * 3600 * 1000);
  const yyyy = vnDate.getUTCFullYear();
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  const hh = String(vnDate.getUTCHours()).padStart(2, '0');
  const mi = String(vnDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(vnDate.getUTCSeconds()).padStart(2, '0');
  const dateISO = `${yyyy}-${mm}-${dd}`;
  const timeHHmm = `${hh}:${mi}`;
  return {
    takenAtISO: `${dateISO}T${timeHHmm}:${ss}`,
    dateISO,
    timeHHmm,
    epochMs: safeMs,
    fromExif: false,
    dateUncertain: true,
  };
}

/** Đọc ngày giờ chụp từ File / Buffer; ưu tiên EXIF, mất EXIF thì fallback lastModified + gắn cờ dateUncertain */
export async function readPhotoTimestampFromFile(file: {
  arrayBuffer: () => Promise<ArrayBuffer>;
  lastModified?: number;
}): Promise<ExtractedPhotoTimestamp> {
  try {
    const buf = await file.arrayBuffer();
    const exif = extractExifDateFromArrayBuffer(buf);
    if (exif) return exif;
  } catch {
    // Bỏ qua lỗi đọc buffer, dùng fallback lastModified
  }
  return buildFallbackTimestampFromLastModified(file.lastModified);
}
