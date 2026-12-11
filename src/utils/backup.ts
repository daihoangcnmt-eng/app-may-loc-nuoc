import { db } from '../db/database';
import type { AppSettings } from '../types/models';

export interface FullBackupPayload {
  app: 'app-may-loc-nuoc';
  version: 1 | 2 | 3;
  exportedAt: string;
  tables: {
    apartments: unknown[];
    machines: unknown[];
    contacts: unknown[];
    jobs: unknown[];
    materials: unknown[];
    packages: unknown[];
    referrers: unknown[];
    templates: unknown[];
    notebook: unknown[];
    inventory: unknown[];
    stockMovements?: unknown[];
    reminderCycles?: unknown[];
    mergeCandidates: unknown[];
    settings: unknown[];
  };
}

function sanitizeSettingsForExport(rows: AppSettings[]): Omit<AppSettings, 'apiKey'>[] {
  return rows.map((row) => {
    const clone = { ...row } as Record<string, unknown>;
    delete clone.apiKey;
    delete clone.geminiApiKey;
    return clone as Omit<AppSettings, 'apiKey'>;
  });
}

export async function createFullBackupJSON(): Promise<{ filename: string; json: string; exportedAt: string }> {
  const exportedAt = new Date().toISOString();
  const rawSettings = await db.settings.toArray();
  const payload: FullBackupPayload = {
    app: 'app-may-loc-nuoc',
    version: 3,
    exportedAt,
    tables: {
      apartments: await db.apartments.toArray(),
      machines: await db.machines.toArray(),
      contacts: await db.contacts.toArray(),
      jobs: await db.jobs.toArray(),
      materials: await db.materials.toArray(),
      packages: await db.packages.toArray(),
      referrers: await db.referrers.toArray(),
      templates: await db.templates.toArray(),
      notebook: await db.notebook.toArray(),
      inventory: await db.inventory.toArray(),
      stockMovements: await db.stockMovements.toArray(),
      reminderCycles: await db.reminderCycles.toArray(),
      mergeCandidates: await db.mergeCandidates.toArray(),
      settings: sanitizeSettingsForExport(rawSettings),
    },
  };

  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const filename = `sao-luu-may-loc-nuoc_${stamp}.json`;
  return { filename, json: JSON.stringify(payload, null, 2), exportedAt };
}

export function triggerFileDownload(filename: string, content: BlobPart, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadFullBackup(): Promise<string> {
  const { filename, json, exportedAt } = await createFullBackupJSON();
  triggerFileDownload(filename, json, 'application/json;charset=utf-8');
  await db.settings.update('main', { lastBackupAt: exportedAt });
  return exportedAt;
}

export async function restoreFromBackupJSON(text: string): Promise<{ jobsCount: number; apartmentsCount: number }> {
  const parsed = JSON.parse(text) as FullBackupPayload;
  if (!parsed || parsed.app !== 'app-may-loc-nuoc' || !parsed.tables) {
    throw new Error('File này không phải file sao lưu hợp lệ của app Quản Lý Máy Lọc Nước.');
  }

  // Giữ lại khóa API cục bộ hiện đang lưu trên thiết bị (nếu có)
  const existingMainSettings = await db.settings.get('main');
  const existingApiKey = existingMainSettings?.apiKey;

  await db.transaction(
    'rw',
    [
      db.apartments,
      db.machines,
      db.contacts,
      db.jobs,
      db.materials,
      db.packages,
      db.referrers,
      db.templates,
      db.notebook,
      db.inventory,
      db.stockMovements,
      db.reminderCycles,
      db.mergeCandidates,
      db.settings,
    ],
    async () => {
      await Promise.all([
        db.apartments.clear(),
        db.machines.clear(),
        db.contacts.clear(),
        db.jobs.clear(),
        db.materials.clear(),
        db.packages.clear(),
        db.referrers.clear(),
        db.templates.clear(),
        db.notebook.clear(),
        db.inventory.clear(),
        db.stockMovements.clear(),
        db.reminderCycles.clear(),
        db.mergeCandidates.clear(),
        db.settings.clear(),
      ]);

      const t = parsed.tables;
      if (t.apartments?.length) await db.apartments.bulkPut(t.apartments as never[]);
      if (t.machines?.length) await db.machines.bulkPut(t.machines as never[]);
      if (t.contacts?.length) await db.contacts.bulkPut(t.contacts as never[]);
      if (t.jobs?.length) await db.jobs.bulkPut(t.jobs as never[]);
      if (t.materials?.length) await db.materials.bulkPut(t.materials as never[]);
      if (t.packages?.length) await db.packages.bulkPut(t.packages as never[]);
      if (t.referrers?.length) await db.referrers.bulkPut(t.referrers as never[]);
      if (t.templates?.length) await db.templates.bulkPut(t.templates as never[]);
      if (t.notebook?.length) await db.notebook.bulkPut(t.notebook as never[]);
      if (t.inventory?.length) await db.inventory.bulkPut(t.inventory as never[]);
      // File sao lưu v1/v2 cũ không có stockMovements / reminderCycles -> vẫn khôi phục bình thường
      if (t.stockMovements?.length) await db.stockMovements.bulkPut(t.stockMovements as never[]);
      if (t.reminderCycles?.length) await db.reminderCycles.bulkPut(t.reminderCycles as never[]);
      if (t.mergeCandidates?.length) await db.mergeCandidates.bulkPut(t.mergeCandidates as never[]);
      if (t.settings?.length) {
        const restoredSettings = (t.settings as AppSettings[]).map((s) => {
          const clean = { ...s };
          delete clean.apiKey;
          if (clean.id === 'main' && existingApiKey) {
            clean.apiKey = existingApiKey;
          }
          return clean;
        });
        await db.settings.bulkPut(restoredSettings);
      }
    }
  );

  return {
    jobsCount: parsed.tables.jobs?.length ?? 0,
    apartmentsCount: parsed.tables.apartments?.length ?? 0,
  };
}
