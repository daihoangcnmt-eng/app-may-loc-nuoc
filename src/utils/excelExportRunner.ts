import { db } from '../db/database';
import { uploadExcelBackupToDrive } from './driveBackup';
import {
  buildExcelBackupFilename,
  buildFullExportWorkbook,
  buildPeriodStatsWorkbook,
  downloadWorkbookAsXlsx,
  workbookToXlsxBytes,
} from './excelExporter';

/** Đọc toàn bộ dữ liệu hoạt động từ Dexie và xuất file Excel (.xlsx) */
export async function exportFullDataToExcel(options?: {
  alsoUploadToDrive?: boolean;
}): Promise<{
  filename: string;
  driveUploaded?: boolean;
  folderUrl?: string;
  message: string;
}> {
  const [
    apartments,
    contacts,
    machines,
    jobs,
    referrers,
    materials,
    packages,
    templates,
    notebook,
  ] = await Promise.all([
    db.apartments.toArray(),
    db.contacts.toArray(),
    db.machines.toArray(),
    db.jobs.toArray(),
    db.referrers.toArray(),
    db.materials.toArray(),
    db.packages.toArray(),
    db.templates.toArray(),
    db.notebook.toArray(),
  ]);

  const wb = buildFullExportWorkbook({
    apartments,
    contacts,
    machines,
    jobs,
    referrers,
    materials,
    packages,
    templates,
    notebook,
  });

  const filename = buildExcelBackupFilename(new Date());
  const bytes = downloadWorkbookAsXlsx(wb, filename);

  if (options?.alsoUploadToDrive) {
    const up = await uploadExcelBackupToDrive({ filename, bytes });
    return {
      filename,
      driveUploaded: up.ok && !up.redirected,
      folderUrl: up.folderUrl,
      message: up.ok
        ? `Đã xuất ${filename} và tải lên Google Drive!`
        : `Đã tải ${filename} về máy. (${up.message})`,
    };
  }

  return {
    filename,
    message: `Đã xuất file Excel: ${filename}`,
  };
}

/** Xuất Excel kỳ thống kê đang xem trong tab Thống kê (Tháng hoặc Cả năm) */
export async function exportPeriodStatsToExcel(params: {
  mode: 'month' | 'year';
  periodKey: string;
  alsoUploadToDrive?: boolean;
}): Promise<{
  filename: string;
  driveUploaded?: boolean;
  folderUrl?: string;
  message: string;
}> {
  const [jobs, apartments, contacts, packages] = await Promise.all([
    db.jobs.toArray(),
    db.apartments.toArray(),
    db.contacts.toArray(),
    db.packages.toArray(),
  ]);

  const wb = buildPeriodStatsWorkbook({
    mode: params.mode,
    periodKey: params.periodKey,
    jobs,
    apartments,
    contacts,
    packages,
  });

  const filename = buildExcelBackupFilename(new Date(), { periodKey: params.periodKey });
  const bytes = workbookToXlsxBytes(wb);
  downloadWorkbookAsXlsx(wb, filename);

  if (params.alsoUploadToDrive) {
    const up = await uploadExcelBackupToDrive({ filename, bytes });
    return {
      filename,
      driveUploaded: up.ok && !up.redirected,
      folderUrl: up.folderUrl,
      message: up.ok
        ? `Đã xuất ${filename} và tải lên Google Drive!`
        : `Đã tải ${filename} về máy. (${up.message})`,
    };
  }

  return {
    filename,
    message: `Đã xuất file Excel thống kê: ${filename}`,
  };
}
