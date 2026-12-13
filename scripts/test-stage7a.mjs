import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatDriveHttpErrorVN, formatFriendlyErrorVN } from '../src/utils/friendlyError.ts';
import { mapHttpErrorToFriendly } from '../src/ai/provider.ts';
import { CURRENT_SYNC_SCHEMA_VERSION } from '../src/utils/syncMerge.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

console.log('=== MỤC 2: ErrorBoundary chống trắng màn & Việt hóa lỗi thô ===');
{
  const ebSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ErrorBoundary.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf8');

  check(
    'ErrorBoundary có đủ "Có lỗi ở màn này", nút Về Hôm nay, Tải lại và Chép chi tiết lỗi',
    ebSrc.includes('Có lỗi ở màn này') &&
      ebSrc.includes('Về Hôm nay') &&
      ebSrc.includes('Tải lại') &&
      ebSrc.includes('Chép chi tiết lỗi'),
    'Thiếu nội dung hoặc nút bắt buộc trong ErrorBoundary'
  );
  check(
    'App.tsx và main.tsx đều bọc ErrorBoundary chống trắng màn',
    appSrc.includes('<ErrorBoundary') && mainSrc.includes('<ErrorBoundary'),
    'Chưa bọc ErrorBoundary ở App.tsx hoặc main.tsx'
  );

  const errFetch = formatFriendlyErrorVN(new Error('Failed to fetch'));
  const errQuota = formatFriendlyErrorVN(new Error('QuotaExceededError: exceeded the quota'));
  const errChunk = formatFriendlyErrorVN(new Error('Failed to fetch dynamically imported module: x.js'));
  const errDrive401 = formatDriveHttpErrorVN(401);
  const errDrive503 = formatDriveHttpErrorVN(503);
  const errAi429 = mapHttpErrorToFriendly(429, 'rate limit');
  const errAi418 = mapHttpErrorToFriendly(418, 'teapot');

  check(
    'Việt hóa lỗi trình duyệt/mạng/bộ nhớ/Drive/AI không còn tiếng Anh hay mã lỗi thô',
    errFetch.includes('Không có kết nối mạng') &&
      errQuota.includes('Bộ nhớ trên điện thoại đang đầy') &&
      errChunk.includes('Tải lại') &&
      errDrive401.includes('hết hạn') &&
      !errDrive401.includes('401') &&
      errDrive503.includes('Google Drive') &&
      !errDrive503.includes('503') &&
      !errAi429.message.includes('429') &&
      !errAi418.message.includes('418'),
    `fetch="${errFetch}", ai429="${errAi429.message}", ai418="${errAi418.message}"`
  );
}

console.log('\n=== MỤC 3: Siết test bằng fixture schema chuẩn duy nhất ===');
{
  const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');
  const versions = Array.from(dbSrc.matchAll(/this\.version\((\d+)\)\.stores\(/g)).map((m) => Number(m[1]));
  const latestDexieVersion = Math.max(...versions);
  const syncedBlock = dbSrc.match(/export const SYNCED_TABLE_NAMES = \[([\s\S]*?)\] as const;/)?.[1] || '';
  const actualSyncedTables = Array.from(syncedBlock.matchAll(/'([^']+)'/g)).map((m) => m[1]);

  check(
    `Phiên bản Dexie mới nhất khớp chính xác fixture (${SCHEMA_FIXTURE.dexieVersion})`,
    latestDexieVersion === SCHEMA_FIXTURE.dexieVersion,
    `actual=${latestDexieVersion}`
  );
  check(
    `CURRENT_SYNC_SCHEMA_VERSION khớp chính xác fixture (${SCHEMA_FIXTURE.syncSchemaVersion})`,
    CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
    `actual=${CURRENT_SYNC_SCHEMA_VERSION}`
  );
  check(
    `Danh sách SYNCED_TABLE_NAMES (${SCHEMA_FIXTURE.syncedTables.length} bảng) khớp chính xác fixture & không chứa bảng cục bộ`,
    JSON.stringify(actualSyncedTables) === JSON.stringify(SCHEMA_FIXTURE.syncedTables) &&
      SCHEMA_FIXTURE.localOnlyTables.every((t) => !actualSyncedTables.includes(t) && dbSrc.includes(`${t}:`)),
    `actualCount=${actualSyncedTables.length}`
  );

  const emptyWb = buildFullExportWorkbook({
    apartments: [],
    contacts: [],
    machines: [],
    jobs: [],
    referrers: [],
    materials: [],
    packages: [],
    templates: [],
    notebook: [],
  });
  check(
    `Danh sách ${SCHEMA_FIXTURE.excelFullSheets.length} sheet Excel xuất toàn bộ khớp chính xác fixture`,
    JSON.stringify(emptyWb.SheetNames) === JSON.stringify(SCHEMA_FIXTURE.excelFullSheets),
    `actual=${emptyWb.SheetNames.join(', ')}`
  );
}

console.log('\n=== MỤC 4: Giữ nháp Form việc, nút >= 44px & navigator.storage.persist() ===');
{
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const storageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/storage.ts'), 'utf8');
  const aptViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ApartmentsView.tsx'), 'utf8');
  const todaySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TodayView.tsx'), 'utf8');
  const formSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'), 'utf8');

  check(
    'App.tsx giữ nguyên QuickJobForm mounted (jobFormKeepAlive) khi mở Cài đặt từ QR & có nút Quay lại Form việc',
    appSrc.includes('jobFormKeepAlive') &&
      appSrc.includes('returnToNewJobFromSettings') &&
      appSrc.includes('Quay lại Form việc đang nhập'),
    'Thiếu cơ chế giữ nháp Form việc khi sang Cài đặt'
  );
  check(
    'App.tsx gọi requestPersistentStorage() khi mở app và storage.ts gọi navigator.storage.persist()',
    appSrc.includes('requestPersistentStorage()') &&
      storageSrc.includes('navigator.storage.persist()'),
    'Thiếu gọi navigator.storage.persist() khi mở app'
  );
  check(
    'Hôm nay, Form việc, Căn hộ đã nâng các nút chính lên min-h-11 / h-11 (>= 44px)',
    aptViewSrc.includes('min-h-11') &&
      todaySrc.includes('min-h-11') &&
      formSrc.includes('min-h-11'),
    'Chưa thấy min-h-11 ở một trong 3 màn chính'
  );
}

console.log(`\nKẾT QUẢ TEST 7A: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
