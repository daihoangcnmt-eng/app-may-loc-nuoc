import type { DeviceSyncSnapshot } from './syncMerge';
import { evaluateClockSkew, type ClockSkewEvaluation } from './syncMerge';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export interface DriveAppDataFile {
  id: string;
  name: string;
  modifiedTime?: string;
  size?: string;
  mimeType?: string;
}

export interface DriveUserInfo {
  emailAddress?: string;
  displayName?: string;
}

export class DriveApiError extends Error {
  status: number;
  rawBody: string;

  constructor(status: number, message: string, rawBody = '') {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.rawBody = rawBody;
  }
}

let serverClockSkewListener: ((evalResult: ClockSkewEvaluation) => void) | null = null;

export function setServerClockSkewListener(
  listener: ((evalResult: ClockSkewEvaluation) => void) | null
): void {
  serverClockSkewListener = listener;
}

function inspectServerDateHeader(resp: Response): void {
  const dateHeader = resp.headers.get('Date');
  if (!dateHeader) return;
  const evaluation = evaluateClockSkew(dateHeader, Date.now());
  serverClockSkewListener?.(evaluation);
}

async function driveFetch(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const resp = await fetch(url, { ...init, headers });
  inspectServerDateHeader(resp);

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new DriveApiError(
      resp.status,
      resp.status === 401
        ? 'Phiên đăng nhập Google đã hết hạn (401).'
        : `Lỗi Google Drive API (${resp.status}): ${bodyText.slice(0, 180)}`,
      bodyText
    );
  }
  return resp;
}

/** Lấy email tài khoản Google đang dùng (hoạt động ngay với scope drive.appdata!) */
export async function fetchDriveUserInfo(accessToken: string): Promise<DriveUserInfo> {
  const resp = await driveFetch(
    `${DRIVE_API_BASE}/about?fields=user(emailAddress,displayName)`,
    accessToken
  );
  const data = (await resp.json()) as { user?: DriveUserInfo };
  return data.user ?? {};
}

/** Liệt kê toàn bộ file trong thư mục ẩn appDataFolder */
export async function listAppDataFiles(accessToken: string): Promise<DriveAppDataFile[]> {
  const files: DriveAppDataFile[] = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      fields: 'nextPageToken,files(id,name,modifiedTime,size,mimeType)',
      pageSize: '200',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`, accessToken);
    const data = (await resp.json()) as {
      files?: DriveAppDataFile[];
      nextPageToken?: string;
    };
    if (data.files?.length) files.push(...data.files);
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return files;
}

async function maybeCompressGzip(text: string): Promise<{ body: Blob; isGzip: boolean }> {
  const rawBlob = new Blob([text], { type: 'application/json' });
  if (typeof CompressionStream === 'undefined' || text.length < 2048) {
    return { body: rawBlob, isGzip: false };
  }
  try {
    const stream = rawBlob.stream().pipeThrough(new CompressionStream('gzip'));
    const compressedBlob = await new Response(stream).blob();
    if (compressedBlob.size < rawBlob.size * 0.85) {
      return {
        body: new Blob([compressedBlob], { type: 'application/gzip' }),
        isGzip: true,
      };
    }
  } catch {
    // Fallback to plain JSON
  }
  return { body: rawBlob, isGzip: false };
}

async function decodeJsonOrGzipBlob(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/** Ghi (tạo mới hoặc cập nhật) file `device-<deviceId>.json` trong appDataFolder */
export async function uploadDeviceSnapshotToDrive(params: {
  accessToken: string;
  deviceId: string;
  snapshot: DeviceSyncSnapshot;
  existingFileId?: string;
}): Promise<DriveAppDataFile> {
  const { accessToken, deviceId, snapshot, existingFileId } = params;
  const fileName = `device-${deviceId}.json`;
  const jsonText = JSON.stringify(snapshot);
  const { body, isGzip } = await maybeCompressGzip(jsonText);
  const mimeType = isGzip ? 'application/gzip' : 'application/json';

  const metadata = existingFileId
    ? { name: fileName, mimeType }
    : { name: fileName, parents: ['appDataFolder'], mimeType };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', body, fileName);

  const url = existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,modifiedTime,size,mimeType`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,modifiedTime,size,mimeType`;

  const resp = await driveFetch(url, accessToken, {
    method: existingFileId ? 'PATCH' : 'POST',
    body: form,
  });

  return (await resp.json()) as DriveAppDataFile;
}

/** Tải & giải mã file `device-<id>.json` (tự hỗ trợ cả gzip lẫn JSON thường) */
export async function downloadDeviceSnapshotFromDrive(
  accessToken: string,
  fileId: string
): Promise<DeviceSyncSnapshot> {
  const resp = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken
  );
  const blob = await resp.blob();
  const text = await decodeJsonOrGzipBlob(blob);
  return JSON.parse(text) as DeviceSyncSnapshot;
}

/** Đẩy 1 file ảnh hiện trạng riêng `photo-<photoId>.jpg` lên appDataFolder */
export async function uploadPhotoBlobToDrive(params: {
  accessToken: string;
  photoId: string;
  blob: Blob;
  existingFileId?: string;
}): Promise<DriveAppDataFile> {
  const { accessToken, photoId, blob, existingFileId } = params;
  const fileName = `photo-${photoId}.jpg`;
  const mimeType = blob.type || 'image/jpeg';

  const metadata = existingFileId
    ? { name: fileName, mimeType }
    : { name: fileName, parents: ['appDataFolder'], mimeType };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob, fileName);

  const url = existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,modifiedTime,size,mimeType`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,modifiedTime,size,mimeType`;

  const resp = await driveFetch(url, accessToken, {
    method: existingFileId ? 'PATCH' : 'POST',
    body: form,
  });

  return (await resp.json()) as DriveAppDataFile;
}

/** Tải 1 file ảnh `photo-<id>.jpg` từ Drive về dạng Blob (chỉ tải khi người dùng mở xem) */
export async function downloadPhotoBlobFromDrive(
  accessToken: string,
  fileId: string
): Promise<Blob> {
  const resp = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken
  );
  return resp.blob();
}

/** Xóa 1 file trên Drive (ví dụ ảnh đã bị xóa mềm) */
export async function deleteDriveFile(accessToken: string, fileId: string): Promise<void> {
  await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'DELETE',
  });
}
