import assert from 'node:assert/strict';
import { cleanMessageText, formatPlaceName } from '../src/utils/textClean.ts';
import { buildZaloAutoKeyword, buildZaloUrl, normalizePhoneVN } from '../src/utils/zalo.ts';

console.log('=== KIỂM TRA LÀM SẠCH TIN NHẮN & VIẾT HOA ĐỊA DANH ===');

const placeCases = [
  ['định hòa , TDM', 'Định Hòa, TDM'],
  ['NOXH định hòa , TDM', 'NOXH Định Hòa, TDM'],
  ['A2.23.08', 'A2.23.08'],
  ['HCM', 'HCM'],
  ['quận 7', 'Quận 7'],
  ['q7', 'Quận 7'],
  ['Q7', 'Quận 7'],
  ['q.7', 'Quận 7'],
  ['q tân phú', 'Quận Tân Phú'],
  ['q. tân phú', 'Quận Tân Phú'],
  ['Q Tân Bình', 'Quận Tân Bình'],
  ['p Bình Nhâm', 'Phường Bình Nhâm'],
  ['p. bình chuẩn', 'Phường Bình Chuẩn'],
  ['P12', 'Phường 12'],
  ['tp thủ đức', 'TP. Thủ Đức'],
  ['tp. hcm', 'TP. HCM'],
  ['tx thuận an', 'TX. Thuận An'],
  ['tx. bến cát', 'TX. Bến Cát'],
  ['cc phú hoàng anh nhà bè', 'CC Phú Hoàng Anh Nhà Bè'],
  ['gần đường B, hiệp bình', 'gần đường B, Hiệp Bình'],
  ['56 đường số 5, khu phố 4', '56 đường số 5, khu phố 4'],
  ['dự án lê phong đang xây', 'dự án Lê Phong đang xây'],
  ['lê văn lương  q7', 'Lê Văn Lương Quận 7'],
  ['nhà mình', 'nhà mình'],
  ['khu vực mình', 'khu vực mình'],
  ['MP3 Mizuki', 'MP3 Mizuki'],
];

for (const [input, expected] of placeCases) {
  const actual = formatPlaceName(input);
  console.log(`  "${input}"  =>  "${actual}" ${actual === expected ? '✓' : `✗ (kỳ vọng: "${expected}")`}`);
  assert.equal(actual, expected);
}

console.log('\n=== KIỂM TRA LÀM SẠCH CÂU TIN NHẮN ===');
const msgCases = [
  [
    'Chào  anh/chị Trúc , máy lọc nước căn A2.23.08 ( NOXH Định Hòa , TDM ) đã đến hạn ạ .',
    'Chào anh/chị Trúc, máy lọc nước căn A2.23.08 (NOXH Định Hòa, TDM) đã đến hạn ạ.',
  ],
  [
    'Dòng 1  ,  còn  dư  khoảng trắng .\nDòng 2   :  300.000đ !',
    'Dòng 1, còn dư khoảng trắng.\nDòng 2: 300.000đ!',
  ],
];

for (const [input, expected] of msgCases) {
  const actual = cleanMessageText(input);
  console.log(`  OK: "${actual.replace(/\n/g, ' \\n ')}"`);
  assert.equal(actual, expected);
}

console.log('\n=== KIỂM TRA ZALO UTILS ===');
assert.equal(normalizePhoneVN('+84 983.700-089'), '0983700089');
assert.equal(normalizePhoneVN('096,275,7139'), '0962757139');
assert.equal(
  buildZaloAutoKeyword({
    name: 'Trúc',
    apartment: { unitCode: 'a2 23 08', normalizedUnitCode: 'A2.23.08', detailAddress: '' },
    template: '{ten} {ma_can}',
    unitFormat: 'normalized',
  }),
  'Trúc A2.23.08'
);
assert.equal(
  buildZaloAutoKeyword({
    name: 'Trúc',
    apartment: { unitCode: 'a2 23 08', normalizedUnitCode: 'A2.23.08', detailAddress: '' },
    template: '{ten} {ma_can}',
    unitFormat: 'raw',
  }),
  'Trúc a2 23 08'
);
assert.equal(
  buildZaloUrl('C', '+84 983.700.089'),
  'intent://zalo.me/0983700089#Intent;scheme=https;package=com.zing.zalo;S.browser_fallback_url=https%3A%2F%2Fzalo.me%2F0983700089;end'
);
assert.equal(buildZaloUrl('E'), 'zalo://');
console.log('✓ Tất cả test textClean.ts & zalo.ts ĐẠT 100%!');
