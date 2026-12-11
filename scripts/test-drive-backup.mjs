import assert from 'node:assert/strict';

import { DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import {
  buildDriveBackupFilename,
  buildDriveFolderUrl,
  computeDriveBackupRetention,
  DRIVE_BACKUP_FOLDER_NAME,
  hasDailyBackupForDate,
  isAppBackupFile,
  isBackupReminderDue,
} from '../src/utils/driveBackupLogic.ts';
import { extractSharedSettings, mergeSharedSettings } from '../src/utils/syncMerge.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

test('1. Đặt tên file sao lưu Drive chuẩn giờ VN: sao-luu-YYYY-MM-DD-HHmm.json & -kem-anh.json', () => {
  // 2026-12-12T02:05:00Z == 09:05 giờ Việt Nam (+07:00)
  const d = new Date('2026-12-12T02:05:00.000Z');
  assert.equal(buildDriveBackupFilename(d), 'sao-luu-2026-12-12-0905.json');
  assert.equal(
    buildDriveBackupFilename(d, { includePhotos: true }),
    'sao-luu-2026-12-12-0905-kem-anh.json'
  );
  assert.equal(DRIVE_BACKUP_FOLDER_NAME, 'May Loc Nuoc - Sao luu');
  assert.equal(
    buildDriveFolderUrl('folder_abc123'),
    'https://drive.google.com/drive/folders/folder_abc123'
  );
});

test('2. Kiểm tra sao lưu 1 lần/ngày: nếu máy kia đã có bản cùng ngày thì bỏ qua', () => {
  const files = [
    { id: 'f1', name: 'sao-luu-2026-12-11-0830.json' },
    { id: 'f2', name: 'sao-luu-2026-12-12-0715.json' },
    { id: 'f3', name: 'tai-lieu-rieng.pdf' },
  ];
  assert.equal(hasDailyBackupForDate(files, '2026-12-12'), true);
  assert.equal(hasDailyBackupForDate(files, '2026-12-11'), true);
  assert.equal(hasDailyBackupForDate(files, '2026-12-13'), false);
});

test('3. Chính sách dọn bản cũ: giữ 30 bản gần nhất + bản cuối mỗi tháng, tuyệt đối không xóa file khác', () => {
  const files = [];

  // Tạo 50 ngày sao lưu liên tiếp:
  // - Tháng 09/2026: 10 ngày (01..10) -> bản cuối tháng 09 là 2026-09-10 (phải GIỮ)
  // - Tháng 10/2026: 15 ngày (01..15) -> bản cuối tháng 10 là 2026-10-15 (phải GIỮ)
  // - Tháng 11/2026: 15 ngày (01..15) -> một phần nằm trong 30 bản gần nhất, bản cuối 2026-11-15 nằm trong top 30
  // - Tháng 12/2026: 10 ngày (01..10) -> toàn bộ nằm trong 30 bản gần nhất
  for (let d = 1; d <= 10; d++) {
    const dd = String(d).padStart(2, '0');
    files.push({ id: `sep-${dd}`, name: `sao-luu-2026-09-${dd}-0800.json` });
  }
  for (let d = 1; d <= 15; d++) {
    const dd = String(d).padStart(2, '0');
    files.push({ id: `oct-${dd}`, name: `sao-luu-2026-10-${dd}-0800.json` });
  }
  for (let d = 1; d <= 15; d++) {
    const dd = String(d).padStart(2, '0');
    files.push({ id: `nov-${dd}`, name: `sao-luu-2026-11-${dd}-0800.json` });
  }
  for (let d = 1; d <= 10; d++) {
    const dd = String(d).padStart(2, '0');
    files.push({ id: `dec-${dd}`, name: `sao-luu-2026-12-${dd}-0800.json` });
  }

  // Thêm 2 file người dùng tự bỏ vào thư mục (KHÔNG có tiền tố sao-luu-)
  files.push({ id: 'user-1', name: 'hop-dong-khach.pdf' });
  files.push({ id: 'user-2', name: 'backup-tay.json' });

  const plan = computeDriveBackupRetention(files, 30);

  // 2 file ngoài tiền tố sao-luu- không bao giờ nằm trong toDelete
  assert.equal(plan.ignoredNonAppFiles.length, 2);
  assert.equal(plan.toDelete.some((f) => f.id.startsWith('user-')), false);

  // Top 30 mới nhất gồm: 10 bản tháng 12 + 15 bản tháng 11 + 5 bản cuối tháng 10 (11..15)
  // Cộng thêm bản cuối tháng 09 (sep-10) -> tổng giữ 31 bản, xóa 19 bản (sep-01..09 = 9 bản + oct-01..10 = 10 bản)
  assert.equal(plan.kept.length, 31);
  assert.equal(plan.toDelete.length, 19);

  const keptIds = new Set(plan.kept.map((f) => f.id));
  assert.ok(keptIds.has('sep-10'), 'Phải giữ bản cuối tháng 09');
  assert.ok(keptIds.has('oct-15'), 'Phải giữ bản cuối tháng 10');
  assert.ok(keptIds.has('nov-15'), 'Phải giữ bản cuối tháng 11');
  assert.ok(keptIds.has('dec-10'), 'Phải giữ bản mới nhất tháng 12');
  assert.equal(keptIds.has('sep-09'), false, 'Bản cũ tháng 09 không phải cuối tháng phải bị xóa');
  assert.equal(keptIds.has('oct-10'), false, 'Bản cũ tháng 10 ngoài top 30 phải bị xóa');

  // Mọi file trong toDelete đều bắt đầu bằng sao-luu-
  assert.ok(plan.toDelete.every((f) => isAppBackupFile(f)));
});

test('4. Đồng bộ driveBackupFolderId & lastDriveBackupAt giữa 2 máy qua sharedSettings', () => {
  const settingsA = {
    ...DEFAULT_SETTINGS,
    deviceId: 'dev-A',
    driveBackupFolderId: 'drive_folder_xyz_999',
    driveBackupFolderName: 'May Loc Nuoc - Sao luu',
    lastDriveBackupAt: '2026-12-12T04:15:00.000Z',
    lastDriveBackupDeviceName: 'Máy anh',
    sharedSettingsUpdatedAt: '2026-12-12T04:15:00.000Z',
    sharedSettingsDeviceId: 'dev-A',
  };
  const shared = extractSharedSettings(settingsA, 'dev-A');
  assert.equal(shared.driveBackupFolderId, 'drive_folder_xyz_999');
  assert.equal(shared.lastDriveBackupAt, '2026-12-12T04:15:00.000Z');

  const settingsB = {
    ...DEFAULT_SETTINGS,
    deviceId: 'dev-B',
    sharedSettingsUpdatedAt: '2020-01-01T00:00:00.000Z',
  };
  const mergedB = mergeSharedSettings(settingsB, shared);
  assert.equal(mergedB.changed, true);
  assert.equal(mergedB.updated.driveBackupFolderId, 'drive_folder_xyz_999');
  assert.equal(mergedB.updated.lastDriveBackupDeviceName, 'Máy anh');
});

test('5. Kiểm tra điều kiện hiện thẻ nhắc Sao lưu trên màn Hôm nay', () => {
  const now = Date.parse('2026-12-12T05:00:00.000Z');
  // Chưa sao lưu lần nào -> hiện nhắc
  assert.equal(isBackupReminderDue({ backupRemindDays: 7, nowMs: now }), true);
  // Mới sao lưu Drive cách đây 2 ngày -> không nhắc
  assert.equal(
    isBackupReminderDue({
      lastDriveBackupAt: '2026-12-10T05:00:00.000Z',
      backupRemindDays: 7,
      nowMs: now,
    }),
    false
  );
  // Sao lưu cách đây 8 ngày -> hiện nhắc
  assert.equal(
    isBackupReminderDue({
      lastDriveBackupAt: '2026-12-04T04:00:00.000Z',
      backupRemindDays: 7,
      nowMs: now,
    }),
    true
  );
});

console.log(`\nTất cả ${passed}/${passed} ca kiểm thử Sao lưu Google Drive ĐẠT 100%!`);
