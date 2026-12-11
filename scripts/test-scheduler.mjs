import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/data/defaultCatalog.ts';
import {
  checkScheduleConflicts,
  findUpcomingAppointmentsWithinHours,
  formatCountdownVN,
  formatMinutesToTime,
  getDefaultDurationForServices,
  getTravelMinutesBetween,
  isSameBuildingOrAddress,
  parseTimeToMinutes,
  suggestAvailableSlots,
} from '../src/utils/scheduler.ts';
import {
  buildAndroidCalendarIntentUrl,
  buildCalendarEventFromJob,
  buildGoogleCalendarUrl,
  buildIcsContent,
} from '../src/utils/calendar.ts';

console.log('--- Chạy unit test cho scheduler.ts & calendar.ts (Chặng 4D) ---');

// 1. Parse/format giờ & thời lượng mặc định
assert.equal(parseTimeToMinutes('09:30'), 570);
assert.equal(formatMinutesToTime(570), '09:30');
assert.equal(getDefaultDurationForServices(['thay_loi'], DEFAULT_SETTINGS), 45);
assert.equal(getDefaultDurationForServices(['sua_chua'], DEFAULT_SETTINGS), 60);
assert.equal(getDefaultDurationForServices(['lap_dat'], DEFAULT_SETTINGS), 90);
assert.equal(getDefaultDurationForServices(['tu_van'], DEFAULT_SETTINGS), 30);

// 2. Cùng tòa (5p) vs Khác tòa / Nhà riêng (30p)
const aptRivana1 = {
  id: 'apt_r1',
  project: 'Rivana',
  unitCode: 'A2.23.08',
  normalizedUnitCode: 'A2.23.08',
  detailAddress: 'A2.23.08',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};
const aptRivana2 = {
  id: 'apt_r2',
  project: 'Rivana',
  unitCode: 'B.05.03',
  normalizedUnitCode: 'B.05.03',
  detailAddress: 'B.05.03',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};
const aptEhome = {
  id: 'apt_e1',
  project: 'E home 4',
  unitCode: 'C1.204',
  normalizedUnitCode: 'C1.204',
  detailAddress: 'C1.204',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};
const aptHouse1 = {
  id: 'apt_h1',
  project: 'Nhà riêng',
  unitCode: '',
  normalizedUnitCode: '',
  detailAddress: '12 Đường 5, Thuận An',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};
const aptHouse2 = {
  id: 'apt_h2',
  project: 'Nhà riêng',
  unitCode: '',
  normalizedUnitCode: '',
  detailAddress: '99 Lê Văn Lương, Quận 7',
  occupancyHistory: [],
  createdAt: '',
  updatedAt: '',
};

assert.equal(isSameBuildingOrAddress(aptRivana1, aptRivana2), true);
assert.equal(getTravelMinutesBetween(aptRivana1, aptRivana2, DEFAULT_SETTINGS), 5);
assert.equal(isSameBuildingOrAddress(aptRivana1, aptEhome), false);
assert.equal(getTravelMinutesBetween(aptRivana1, aptEhome, DEFAULT_SETTINGS), 30);
assert.equal(isSameBuildingOrAddress(aptHouse1, aptHouse2), false, '2 Nhà riêng khác địa chỉ KHÔNG phải cùng tòa');

// 3. Kiểm tra báo trùng (có tính thời lượng + di chuyển)
const apartmentsById = new Map([
  [aptRivana1.id, aptRivana1],
  [aptRivana2.id, aptRivana2],
  [aptEhome.id, aptEhome],
]);
const contactsById = new Map([
  ['ct_1', { id: 'ct_1', name: 'Chị Trúc', phone: '0983700089', source: 'khac', role: 'chu_nha', createdAt: '', updatedAt: '' }],
]);

const existingJobs = [
  {
    id: 'job_1',
    apartmentId: aptRivana1.id,
    contactId: 'ct_1',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'hen',
    coreGroupsReplaced: ['loi_tho'],
    scheduledDate: '2026-12-15',
    scheduledTime: '09:00',
    durationMinutes: 45, // 09:00 -> 09:45
    createdAt: '',
    updatedAt: '',
  },
];

// 3a. Khác tòa (E home 4) đặt lúc 10:00 -> TRÙNG vì 09:45 + 30p = 10:15 > 10:00
const conflictDiffBuilding = checkScheduleConflicts({
  date: '2026-12-15',
  startTime: '10:00',
  durationMinutes: 45,
  apartment: aptEhome,
  existingJobs,
  apartmentsById,
  contactsById,
  settings: DEFAULT_SETTINGS,
});
assert.equal(conflictDiffBuilding.length, 1);
assert.equal(conflictDiffBuilding[0].unitLabel, 'A2.23.08');
assert.equal(conflictDiffBuilding[0].contactName, 'Chị Trúc');
assert.equal(conflictDiffBuilding[0].travelMinutes, 30);
assert.equal(conflictDiffBuilding[0].isDirectOverlap, false);

// 3b. Khác tòa (E home 4) đặt lúc 10:15 -> KHÔNG TRÙNG (09:45 + 30p = 10:15)
const okDiffBuilding = checkScheduleConflicts({
  date: '2026-12-15',
  startTime: '10:15',
  durationMinutes: 45,
  apartment: aptEhome,
  existingJobs,
  apartmentsById,
  contactsById,
  settings: DEFAULT_SETTINGS,
});
assert.equal(okDiffBuilding.length, 0);

// 3c. Cùng tòa (Rivana B.05.03) đặt lúc 09:50 -> KHÔNG TRÙNG (09:45 + 5p = 09:50)
const okSameBuilding = checkScheduleConflicts({
  date: '2026-12-15',
  startTime: '09:50',
  durationMinutes: 45,
  apartment: aptRivana2,
  existingJobs,
  apartmentsById,
  contactsById,
  settings: DEFAULT_SETTINGS,
});
assert.equal(okSameBuilding.length, 0);

// 3d. Cùng tòa đặt lúc 09:48 -> TRÙNG (chưa đủ 5p di chuyển)
const conflictSameBuilding = checkScheduleConflicts({
  date: '2026-12-15',
  startTime: '09:48',
  durationMinutes: 45,
  apartment: aptRivana2,
  existingJobs,
  apartmentsById,
  contactsById,
  settings: DEFAULT_SETTINGS,
});
assert.equal(conflictSameBuilding.length, 1);
assert.equal(conflictSameBuilding[0].travelMinutes, 5);

// 4. Gợi ý 3 giờ trống gần nhất — ưu tiên GỘP TUYẾN cùng tòa!
const routeSuggestions = suggestAvailableSlots({
  date: '2026-12-15',
  preferredTime: '09:00',
  durationMinutes: 45,
  apartment: aptRivana2,
  existingJobs,
  apartmentsById,
  contactsById,
  settings: DEFAULT_SETTINGS,
  maxSuggestions: 3,
});
assert.equal(routeSuggestions.length, 3, 'Phải trả về đúng 3 gợi ý giờ trống');
assert.equal(routeSuggestions[0].isRouteGrouped, true, 'Gợi ý đầu tiên phải ưu tiên Gộp tuyến');
assert.equal(routeSuggestions[0].groupedWithUnit, 'A2.23.08');
assert.ok(
  routeSuggestions[0].startTime === '08:10' || routeSuggestions[0].startTime === '09:50',
  'Gộp tuyến phải nằm ngay trước (08:10) hoặc ngay sau (09:50) lịch 09:00–09:45'
);
assert.equal(routeSuggestions[0].reason, 'Gộp tuyến với A2.23.08');

// 5. Khi ngày đầu bị nghỉ (workingHours enabled=false) -> gợi ý nhảy sang ngày kế tiếp
const customSettings = {
  ...DEFAULT_SETTINGS,
  workingHours: {
    ...DEFAULT_SETTINGS.workingHours,
    tue: { enabled: false, start: '08:00', end: '20:00' }, // 2026-12-15 là Thứ 3
  },
};
const nextDaySuggestions = suggestAvailableSlots({
  date: '2026-12-15',
  durationMinutes: 45,
  apartment: aptEhome,
  existingJobs: [],
  apartmentsById,
  contactsById,
  settings: customSettings,
  maxSuggestions: 3,
});
assert.equal(nextDaySuggestions.length, 3);
assert.equal(nextDaySuggestions[0].date, '2026-12-16', 'Phải nhảy sang ngày kế tiếp khi ngày hiện tại nghỉ');
assert.equal(nextDaySuggestions[0].isSameDay, false);

// 6. Sắp đến hẹn trong vòng 6 tiếng
const nowTest = new Date(2026, 11, 15, 6, 30, 0); // 15/12/2026 06:30
const upcoming = findUpcomingAppointmentsWithinHours({
  jobs: existingJobs,
  now: nowTest,
  withinHours: 6,
});
assert.equal(upcoming.length, 1);
assert.equal(upcoming[0].minutesUntilStart, 150);
assert.equal(formatCountdownVN(150), 'Còn 2 tiếng 30 phút');

const tooEarly = findUpcomingAppointmentsWithinHours({
  jobs: existingJobs,
  now: new Date(2026, 11, 15, 2, 0, 0), // 7 tiếng trước
  withinHours: 6,
});
assert.equal(tooEarly.length, 0);

// 7. Lịch điện thoại: chốt K3 mặc định (giờ địa phương YYYYMMDDTHHmmss KHÔNG Z + ctz=Asia/Ho_Chi_Minh)
const job12Dec = {
  ...existingJobs[0],
  scheduledDate: '2026-12-12',
  scheduledTime: '09:00',
  durationMinutes: 45,
};
const calEv = buildCalendarEventFromJob({
  job: job12Dec,
  apartment: aptRivana1,
  contact: contactsById.get('ct_1'),
  packageName: 'Thay 3 lõi thô máy thường',
  settings: DEFAULT_SETTINGS,
});
assert.equal(calEv.title, 'Hẹn Thay lõi lọc – A2.23.08 Chị Trúc');
assert.ok(calEv.description.includes('Mã căn: A2.23.08'));
assert.ok(calEv.description.includes('SĐT: 0983700089'));
assert.ok(calEv.description.includes('Gói: Thay 3 lõi thô máy thường'));
assert.ok(calEv.description.includes('Giá: 300.000đ'));

const k3Url = buildGoogleCalendarUrl(calEv);
assert.ok(k3Url.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE'));
assert.ok(
  k3Url.includes('dates=20261212T090000/20261212T094500'),
  `K3 dates phải là giờ địa phương 20261212T090000/20261212T094500 (không Z), nhận được: ${k3Url}`
);
assert.ok(!k3Url.includes('20261212T090000Z'), 'K3 dates KHÔNG được có chữ Z');
const parsedK3 = new URL(k3Url);
assert.equal(parsedK3.searchParams.get('ctz'), 'Asia/Ho_Chi_Minh');
assert.equal(parsedK3.searchParams.get('text'), 'Hẹn Thay lõi lọc – A2.23.08 Chị Trúc');
assert.equal(parsedK3.searchParams.get('location'), 'A2.23.08, Rivana');
assert.ok(parsedK3.searchParams.get('details')?.includes('SĐT: 0983700089'));
assert.ok(parsedK3.searchParams.get('details')?.includes('Gói: Thay 3 lõi thô máy thường'));
assert.ok(parsedK3.searchParams.get('details')?.includes('Giá: 300.000đ'));
assert.ok(parsedK3.searchParams.get('details')?.includes('Mã căn: A2.23.08'));

const k1Url = buildAndroidCalendarIntentUrl(calEv);
assert.ok(k1Url.startsWith('intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.item/event;'));
assert.ok(k1Url.includes('l.beginTime='));
assert.ok(k1Url.includes('l.endTime='));
assert.ok(k1Url.includes('S.title='));
assert.ok(k1Url.endsWith(';end'));

const ics = buildIcsContent(calEv);
assert.ok(ics.includes('BEGIN:VCALENDAR'));
assert.ok(ics.includes('BEGIN:VEVENT'));
assert.ok(ics.includes('TRIGGER:-PT6H'), 'File .ics phải có VALARM -PT6H');
assert.ok(ics.includes('TRIGGER:-PT1H'), 'File .ics phải có VALARM mốc 2 -PT1H');
assert.ok(ics.includes('END:VCALENDAR'));

console.log('✓ Tất cả kiểm thử scheduler.ts & calendar.ts (Chặng 4D — K3 chốt S20 FE) ĐẠT 100%!');
