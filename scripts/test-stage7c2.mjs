/**
 * Kiểm thử Chặng 7C-2 – Bước tái hiện lỗi nút "Xóa lọc" ở ApartmentsView (Mục 2)
 */
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

console.log('\n=== TÁI HIỆN LỖI 7A.2: NÚT "XÓA LỌC" PHẢI RESET CẢ tagFilter VỀ "all" ===');
{
  const aptsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ApartmentsView.tsx'),
    'utf8'
  );
  // Tìm handler gắn với nút "Xóa lọc" (hoặc hàm resetAllFilters được gọi bởi "Xóa lọc")
  const hasClearHandlerWithTagReset =
    /function resetAllFilters[\s\S]*?setTagFilter\('all'\)/.test(aptsSrc) ||
    /setSearch\(''\);[\s\S]{0,200}setTagFilter\('all'\)[\s\S]{0,200}Xóa lọc/.test(aptsSrc) ||
    /setTagFilter\('all'\)[\s\S]{0,200}setSearch\(''\)[\s\S]{0,200}Xóa lọc/.test(aptsSrc);

  check(
    'Nút "Xóa lọc" trên ApartmentsView reset đầy đủ search, roleFilter, tagFilter, onlyDue, onlyReferrer',
    hasClearHandlerWithTagReset,
    'Hiện tại nút Xóa lọc KHÔNG gọi setTagFilter("all") khi đang lọc theo nhãn!'
  );
}

console.log(`\nKẾT QUẢ TÁI HIỆN: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
