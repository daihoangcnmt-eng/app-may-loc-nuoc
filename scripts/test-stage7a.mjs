import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatDriveHttpErrorVN, formatFriendlyErrorVN } from '../src/utils/friendlyError.ts';
import { mapHttpErrorToFriendly } from '../src/ai/provider.ts';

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

console.log(`\nKẾT QUẢ TEST 7A: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
