/**
 * Bộ kiểm thử Chặng 7B.4 – Tin nhắn & Khách hỏi giá (M0, B4, B5, C1, C2)
 * 100% kiểm hành vi thật trên engine + fake-indexeddb + Dexie (KHÔNG tìm chuỗi trong mã nguồn).
 * Chạy: node scripts/test-stage7b4.mjs
 */
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Polyfill tối thiểu cho môi trường trình duyệt khi chạy Dexie trong Node
const lsMap = new Map();
const localStorageShim = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
  clear: () => lsMap.clear(),
};
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = localStorageShim;
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    localStorage: localStorageShim,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: 'http://localhost/' },
  };
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        const candidate = path.resolve(parentDir, specifier + ext);
        if (fs.existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { db, ensureInitialized } = await import('../src/db/database.ts');
const { DEFAULT_MATERIALS, DEFAULT_PACKAGES, DEFAULT_SETTINGS } = await import(
  '../src/data/defaultCatalog.ts'
);
const inqEngine = await import('../src/utils/inquiryEngine.ts');
const inqActions = await import('../src/utils/inquiryActions.ts');
const batchDb = await import('../src/utils/batchLimitDb.ts');
const { getTodayDateISOVN, DEFAULT_DAILY_BATCH_MESSAGE_LIMIT } = await import(
  '../src/utils/batchLimitEngine.ts'
);
const { buildDomainDictionarySlice } = await import('../src/ai/domainDictionary.ts');
const { buildCustomerChatPrompt } = await import('../src/ai/prompts.ts');
const { validateAndEnrichCustomerChatJSON } = await import('../src/ai/schemas.ts');
const receiptMod = await import('../src/utils/serviceReceiptRenderer.ts');
const { mergeTableLWW, CURRENT_SYNC_SCHEMA_VERSION } = await import('../src/utils/syncMerge.ts');
const { SCHEMA_FIXTURE } = await import('./fixtures/schemaFixture.mjs');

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

await ensureInitialized();

console.log('\n=== RÀNG BUỘC CHUNG: GIỮ DEXIE v16 & SYNC v8 ===');
check(
  'Dexie giữ nguyên v16 và CURRENT_SYNC_SCHEMA_VERSION giữ nguyên v8',
  db.verno === 16 &&
    SCHEMA_FIXTURE.dexieVersion === 16 &&
    CURRENT_SYNC_SCHEMA_VERSION === 8 &&
    SCHEMA_FIXTURE.syncSchemaVersion === 8,
  `verno=${db.verno}, sync=${CURRENT_SYNC_SCHEMA_VERSION}`
);

// =========================================================================
// M0 – CHUYỂN VIỆC CŨ SANG SỔ KHÁCH HỎI GIÁ CHỈ CHẠY 1 LẦN MỖI THIẾT BỊ
// =========================================================================
console.log('\n=== M0: Chuyển việc cũ chỉ chạy 1 lần/thiết bị; việc mới KHÔNG tự sinh; không hồi sinh bản đã xóa; nút gợi ý không nhân đôi ===');
{
  const aptM0 = {
    id: 'apt-m0-1',
    project: 'Rivana',
    unitCode: 'A1.09.01',
    normalizedUnitCode: 'A1.09.01',
    detailAddress: 'A1.09.01',
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const ctM0 = {
    id: 'ct-m0-1',
    name: 'Khách M0',
    phone: '0911222333',
    role: 'chu_nha',
    source: 'zalo_tu_nhan',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const legacyJob1 = {
    id: 'job-m0-legacy-1',
    apartmentId: aptM0.id,
    contactId: ctM0.id,
    contactDate: '2026-12-10',
    serviceTypes: ['tu_van'],
    items: [],
    totalCost: 0,
    totalRefPrice: 0,
    collectedAmount: 0,
    commissionAmount: 0,
    profit: 0,
    status: 'da_bao_gia',
    coreGroupsReplaced: [],
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };
  const deletedLegacyJob = {
    ...legacyJob1,
    id: 'job-m0-legacy-deleted',
    status: 'moi_lien_he',
  };

  await db.apartments.put(aptM0);
  await db.contacts.put(ctM0);
  await db.jobs.bulkPut([legacyJob1, deletedLegacyJob]);
  // Gieo sẵn 1 bản ghi đã bị chủ app xóa mềm cho deletedLegacyJob
  const deletedInqId = inqEngine.getLegacyMigratedInquiryId(deletedLegacyJob.id);
  await db.inquiries.put({
    id: deletedInqId,
    customerName: 'Khách đã xóa',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-10',
    sourceJobId: deletedLegacyJob.id,
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-12T00:00:00Z',
    deleted: true,
  });
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    id: 'main',
    deviceId: 'dev-m0-A',
    stage6e1InquiriesMigratedAt: undefined,
  });

  // Lần chạy 1: chuyển legacyJob1, KHÔNG hồi sinh deletedInqId, và ghi cờ stage6e1InquiriesMigratedAt
  const run1 = await inqActions.migrateLegacyInquiryJobsInDb();
  const settingsAfterRun1 = await db.settings.get('main');
  const deletedInqAfterRun1 = await db.inquiries.get(deletedInqId);
  check(
    'M0.1: Lần chạy 1 chuyển đúng việc cũ, ghi cờ stage6e1InquiriesMigratedAt, và KHÔNG hồi sinh bản đã xóa mềm',
    run1.created.length === 1 &&
      run1.created[0].id === inqEngine.getLegacyMigratedInquiryId(legacyJob1.id) &&
      Boolean(settingsAfterRun1?.stage6e1InquiriesMigratedAt) &&
      deletedInqAfterRun1?.deleted === true,
    `created=${run1.created.length}, flag=${settingsAfterRun1?.stage6e1InquiriesMigratedAt}, delStatus=${deletedInqAfterRun1?.deleted}`
  );

  // Thêm 1 việc MỚI đặt trạng thái da_bao_gia SAU khi migration đã chạy lần 1
  const newQuoteJob = {
    ...legacyJob1,
    id: 'job-m0-new-quote-after',
    status: 'da_bao_gia',
    contactDate: '2026-12-16',
  };
  await db.jobs.put(newQuoteJob);

  // Lần chạy 2: phải bỏ qua hoàn toàn -> KHÔNG tự sinh khách hỏi giá cho newQuoteJob!
  const run2 = await inqActions.migrateLegacyInquiryJobsInDb();
  const autoCreatedNew = await db.inquiries.get(
    inqEngine.getLegacyMigratedInquiryId(newQuoteJob.id)
  );
  check(
    'M0.2: Chạy migration lần 2 -> không làm gì; việc MỚI đặt da_bao_gia sau lần chạy đầu KHÔNG tự sinh khách hỏi giá',
    run2.created.length === 0 && !autoCreatedNew,
    `run2Created=${run2.created.length}, autoCreatedNew=${Boolean(autoCreatedNew)}`
  );

  // 2 máy giả lập đều chạy 1 lần trên cùng 1 việc cũ -> merge sync lại chỉ còn đúng 1 bản ghi (mã cố định inq_legacy_<jobId>)
  const migDevA = inqEngine.buildLegacyJobInquiryMigration({
    jobs: [legacyJob1],
    apartments: [aptM0],
    contacts: [ctM0],
    existingInquiries: [],
    todayISO: '2026-12-16',
    deviceId: 'dev-A',
    nowISO: '2026-12-16T08:00:00Z',
  });
  const migDevB = inqEngine.buildLegacyJobInquiryMigration({
    jobs: [legacyJob1],
    apartments: [aptM0],
    contacts: [ctM0],
    existingInquiries: [],
    todayISO: '2026-12-16',
    deviceId: 'dev-B',
    nowISO: '2026-12-16T08:05:00Z',
  });
  const mergedAB = mergeTableLWW({
    localRows: migDevA.created,
    remoteRows: migDevB.created,
    localDeviceName: 'May A',
    remoteDeviceName: 'May B',
    localSchemaVersion: 8,
    remoteSchemaVersion: 8,
    tableName: 'inquiries',
  });
  check(
    'M0.3: 2 máy giả lập đều chạy migration 1 lần rồi gộp sync -> còn đúng 1 bản ghi (mã cố định inq_legacy_<jobId>)',
    mergedAB.mergedRows.length === 1 &&
      mergedAB.mergedRows[0].id === inqEngine.getLegacyMigratedInquiryId(legacyJob1.id),
    `mergedCount=${mergedAB.mergedRows.length}`
  );

  // Nút gợi ý trong Form việc: tạo bản ghi từ newQuoteJob bằng mã cố định, bấm 2 lần KHÔNG nhân đôi
  let suggestOk = false;
  let suggestDetail = 'chưa có addJobToInquiryBookInDb';
  if (typeof inqActions.addJobToInquiryBookInDb === 'function') {
    const r1 = await inqActions.addJobToInquiryBookInDb(newQuoteJob.id);
    const r2 = await inqActions.addJobToInquiryBookInDb(newQuoteJob.id);
    const allForJob = await db.inquiries
      .filter((x) => !x.deleted && x.sourceJobId === newQuoteJob.id)
      .toArray();
    suggestOk =
      Boolean(r1.inquiry) &&
      r1.created === true &&
      r2.created === false &&
      r1.inquiry.id === inqEngine.getLegacyMigratedInquiryId(newQuoteJob.id) &&
      allForJob.length === 1;
    suggestDetail = `r1Created=${r1.created}, r2Created=${r2.created}, count=${allForJob.length}`;
  }
  check(
    'M0.4: Nút gợi ý trên Form việc tạo đúng 1 bản ghi khách hỏi giá (mã cố định), bấm 2 lần không nhân đôi',
    suggestOk,
    suggestDetail
  );
}

// =========================================================================
// B4 – GIỚI HẠN TIN/NGÀY DÙNG CHUNG 1 HÀM (trySendWithinLimit) Ở MỌI NÚT NHẮN
// =========================================================================
console.log('\n=== B4: Giới hạn tin/ngày áp dụng đồng nhất (chặn ở ngưỡng 6B.1, tăng đúng 1, không đếm 2 lần) ===');
{
  const todayVN = getTodayDateISOVN();
  await db.dailyBatchSendCounts.clear();
  await db.settings.update('main', { dailyBatchMessageLimit: 2 });

  const hasSharedFn = typeof batchDb.trySendWithinLimit === 'function';

  // Tạo 1 khách hỏi giá đang hoạt động để test gửi qua đường Khách hỏi giá + kiểm tra không đếm 2 lần
  const inqB4 = {
    id: 'inq-b4-1',
    customerName: 'Khách B4',
    phone: '0905111222',
    phoneNormalized: '0905111222',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-01',
    nextFollowUpDate: '2026-12-08',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    deleted: false,
  };
  await db.inquiries.put(inqB4);

  if (!hasSharedFn) {
    // Tái hiện hành vi SAI hiện tại: ở ngưỡng 2/2, markInquiryRemindedInDb vẫn vượt ngưỡng lên 3/2!
    await batchDb.recordBatchMessageSentInDb(2);
    await batchDb.recordBatchMessageSentInDb(2);
    const overRes = await inqActions.markInquiryRemindedInDb(inqB4.id);
    check(
      'B4.1: Ở ngưỡng giới hạn (2/2), mọi đường gửi (kể cả Khách hỏi giá) PHẢI bị chặn như BatchReminderModal, không tăng lên 3/2',
      overRes.batchSentToday <= 2 && overRes.blockedByLimit === true,
      `batchSentToday=${overRes.batchSentToday}, blocked=${overRes.blockedByLimit} (đã vượt ngưỡng!)`
    );
  } else {
    // Gửi lần 1 (vd nút Nhắn Hôm nay / MessageSheet) -> allowed = true, used = 1/2
    const s1 = await batchDb.trySendWithinLimit({ limit: 2, dateISO: todayVN });
    // Gửi lần 2 (vd nút Nhắn Sổ khách hỏi giá, gọi markInquiryRemindedInDb với recordBatch=false sau trySendWithinLimit) -> used = 2/2, không đếm 2 lần!
    const s2 = await batchDb.trySendWithinLimit({ limit: 2, dateISO: todayVN });
    await inqActions.markInquiryRemindedInDb(inqB4.id, { recordBatch: false });
    const after2 = await batchDb.getTodayBatchSendStatusFromDb(2);

    // Gửi lần 3 ở ngưỡng 2/2 -> BỊ CHẶN giống BatchReminderModal (cả trySendWithinLimit lẫn markInquiryRemindedInDb độc lập!)
    const s3 = await batchDb.trySendWithinLimit({ limit: 2, dateISO: todayVN });
    const inqOver = await inqActions.markInquiryRemindedInDb(inqB4.id);
    const after3 = await batchDb.getTodayBatchSendStatusFromDb(2);

    check(
      'B4.1: trySendWithinLimit tăng đúng +1 mỗi lần gửi, không đếm 2 lần khi ghi nhắc Khách hỏi giá, và CHẶN cứng khi đạt ngưỡng (2/2)',
      s1.allowed === true &&
        s1.status.usedToday === 1 &&
        s2.allowed === true &&
        s2.status.usedToday === 2 &&
        after2.usedToday === 2 &&
        s3.allowed === false &&
        Boolean(s3.message) &&
        inqOver.blockedByLimit === true &&
        after3.usedToday === 2,
      `s1=${s1.allowed}/${s1.status.usedToday}, s2=${s2.allowed}/${s2.status.usedToday}, s3=${s3.allowed}, inqOver=${inqOver.blockedByLimit}, after3=${after3.usedToday}`
    );
  }
  await db.settings.update('main', { dailyBatchMessageLimit: DEFAULT_DAILY_BATCH_MESSAGE_LIMIT });
}

// =========================================================================
// B5 – BẤM NHẮN KHÁCH HỎI GIÁ 2 LẦN CÙNG NGÀY KHÔNG NHẢY BẬC & CHẶN KHÔNG TIỀM NĂNG
// =========================================================================
console.log('\n=== B5: Nhắn khách hỏi giá 2 lần cùng ngày vẫn Đã nhắc 1; sang ngày khác mới lên Đã nhắc 2; chặn Không tiềm năng ===');
{
  const baseInq = {
    id: 'inq-b5-1',
    customerName: 'Anh Tuấn B5',
    phone: '0903444555',
    phoneNormalized: '0903444555',
    interestType: 'may_moi',
    sourceKind: 'khac',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-01',
    nextFollowUpDate: '2026-12-08',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  // Nhắn lần 1 ngày 2026-12-10 -> da_nhac_1
  const r1 = inqEngine.applyInquiryReminded(baseInq, '2026-12-10', DEFAULT_SETTINGS);
  // Bấm Nhắn lần nữa CÙNG NGÀY 2026-12-10 -> PHẢI VẪN LÀ da_nhac_1 (remindCount = 1)!
  const r1AgainSameDay = inqEngine.applyInquiryReminded(r1, '2026-12-10', DEFAULT_SETTINGS);
  // Sang ngày khác 2026-12-17 bấm Nhắn -> lên da_nhac_2 (remindCount = 2), hạn tự đóng 2026-12-24
  const r2NextDay = inqEngine.applyInquiryReminded(r1AgainSameDay, '2026-12-17', DEFAULT_SETTINGS);
  // Sau 7 ngày (2026-12-24) -> tự đóng sang khong_tiem_nang như 6E-1
  const evalAutoClose = inqEngine.evaluateInquiryEffectiveState(r2NextDay, '2026-12-24', DEFAULT_SETTINGS);

  check(
    'B5.1: Nhắn 2 lần cùng ngày (2026-12-10) vẫn giữ Đã nhắc 1 (remindCount=1); sang ngày 2026-12-17 mới lên Đã nhắc 2; ngày 2026-12-24 vẫn tự đóng Không tiềm năng (7/7/7)',
    r1.status === 'da_nhac_1' &&
      r1.remindCount === 1 &&
      r1AgainSameDay.status === 'da_nhac_1' &&
      r1AgainSameDay.remindCount === 1 &&
      r2NextDay.status === 'da_nhac_2' &&
      r2NextDay.remindCount === 2 &&
      r2NextDay.nextFollowUpDate === '2026-12-24' &&
      evalAutoClose.effectiveStatus === 'khong_tiem_nang' &&
      evalAutoClose.shouldAutoClose === true,
    `r1=${r1.status}/${r1.remindCount}, sameDay=${r1AgainSameDay.status}/${r1AgainSameDay.remindCount}, nextDay=${r2NextDay.status}/${r2NextDay.remindCount}, autoClose=${evalAutoClose.effectiveStatus}`
  );

  // Khách khong_tiem_nang -> KHÔNG được nhắn (applyInquiryReminded giữ nguyên khong_tiem_nang, canSendInquiryReminder = false)
  const notPot = inqEngine.applyInquiryAutoClose(r2NextDay, '2026-12-24');
  const triedRemindNotPot = inqEngine.applyInquiryReminded(notPot, '2026-12-25', DEFAULT_SETTINGS);
  const canSendNotPot =
    typeof inqEngine.canSendInquiryReminder === 'function'
      ? inqEngine.canSendInquiryReminder(notPot).allowed
      : true;
  // Sau khi bấm "Đưa lại vào danh sách" -> nhắn lại bình thường (thành da_nhac_1)
  const reopened = inqEngine.applyInquiryReopen(notPot, '2026-12-25', DEFAULT_SETTINGS);
  const canSendReopened =
    typeof inqEngine.canSendInquiryReminder === 'function'
      ? inqEngine.canSendInquiryReminder(reopened).allowed
      : false;
  const remindedAfterReopen = inqEngine.applyInquiryReminded(
    reopened,
    '2026-12-25',
    DEFAULT_SETTINGS
  );

  check(
    'B5.2: Khách Không tiềm năng KHÔNG được nhắn (giữ nguyên khong_tiem_nang); bấm Đưa lại vào danh sách xong thì nhắn lại bình thường',
    triedRemindNotPot.status === 'khong_tiem_nang' &&
      canSendNotPot === false &&
      canSendReopened === true &&
      remindedAfterReopen.status === 'da_nhac_1' &&
      remindedAfterReopen.remindCount === 1,
    `tried=${triedRemindNotPot.status}, canSendNotPot=${canSendNotPot}, canSendReopened=${canSendReopened}, afterReopen=${remindedAfterReopen.status}`
  );
}

// =========================================================================
// C1 – ĐỌC TIN KHÁCH: KHÔNG GỬI SĐT DANH BẠ CHO AI & HẬU KIỂM CÂU TRẢ LỜI GỢI Ý
// =========================================================================
console.log('\n=== C1: Đọc tin khách không gửi SĐT khách trong danh bạ cho AI; hậu kiểm lọc SĐT/tên khách khác khỏi câu trả lời ===');
{
  const contactsC1 = [
    {
      id: 'ct-c1-sender',
      name: 'Chị Mai Đang Nhắn',
      phone: '0912345678',
      role: 'chu_nha',
      source: 'zalo_tu_nhan',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'ct-c1-other-1',
      name: 'Anh Hùng Hàng Xóm',
      phone: '0987654321',
      role: 'chu_nha',
      source: 'zalo_tu_nhan',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'ct-c1-other-2',
      name: 'Chị Thảo Khách Khác',
      phone: '0909555666',
      role: 'khach_thue',
      source: 'fb_tu_nhan',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];
  const aptsC1 = [
    {
      id: 'apt-c1-1',
      project: 'Rivana',
      unitCode: 'A2.10.05',
      normalizedUnitCode: 'A2.10.05',
      detailAddress: 'A2.10.05',
      ownerContactId: 'ct-c1-sender',
      occupancyHistory: [],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];

  // C1.1: Prompt customer_chat_reader KHÔNG được chứa SĐT nào của danh bạ khách hàng!
  const dictSlice = buildDomainDictionarySlice('customer_chat_reader', {
    apartments: aptsC1,
    contacts: contactsC1,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    businessProfile: {
      displayName: 'Hoàng Lọc Nước',
      phone: '0999000111',
    },
    todayISO: '2026-12-16',
  });
  const promptC1 = buildCustomerChatPrompt({
    todayISO: '2026-12-16',
    chatText: 'Em ơi chị Mai căn A2.10.05 Rivana muốn thay 3 lõi thô',
    hasScreenshots: false,
    domainContext: dictSlice,
  });

  check(
    'C1.1: Prompt Đọc tin khách KHÔNG chứa SĐT khách nào từ danh bạ (0912345678, 0987654321, 0909555666) và không chứa tên khách khác',
    !promptC1.includes('0912345678') &&
      !promptC1.includes('0987654321') &&
      !promptC1.includes('0909555666') &&
      !promptC1.includes('Anh Hùng Hàng Xóm') &&
      !promptC1.includes('Chị Thảo Khách Khác'),
    `hasSenderPhone=${promptC1.includes('0912345678')}, hasOtherPhone=${promptC1.includes('0987654321')}, hasOtherName=${promptC1.includes('Anh Hùng Hàng Xóm')}`
  );

  // C1.2: Hậu kiểm câu trả lời AI giả có chèn SĐT & tên khách khác -> BỊ LỌC; SĐT & tên chính người đang nhắn -> GIỮ; khớp khách cục bộ vẫn ĐÚNG!
  const fakeAiOutput = {
    summary: 'Chị Mai căn A2.10.05 Rivana hẹn thay 3 lõi thô',
    intent: 'hen_lich',
    customerName: 'Chị Mai Đang Nhắn',
    phone: '0912345678',
    project: 'Rivana',
    unitCode: 'A2.10.05',
    requestedDateISO: '2026-12-17',
    requestedTimeHHmm: '09:00',
    requestedService: 'thay_loi',
    replies: [
      {
        label: 'Xác nhận lịch',
        text: 'Dạ chào Chị Mai Đang Nhắn (0912345678), em hẹn sáng mai nhé. Hôm trước em mới làm cho Anh Hùng Hàng Xóm số 0987654321 cũng dùng gói này ạ!',
      },
    ],
    uncertainFields: [],
  };

  const validated = validateAndEnrichCustomerChatJSON(fakeAiOutput, {
    contacts: contactsC1,
    apartments: aptsC1,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    machineProducts: [],
    shopPhone: '0999000111',
  });
  const replyText = validated.replies[0]?.text || '';
  const removedItems = validated.replies[0]?.removedPrivacyItems ?? [];

  check(
    'C1.2: Hậu kiểm lọc sạch SĐT (0987654321) & tên (Anh Hùng Hàng Xóm) khách khác, giữ nguyên tên/SĐT chính người nhắn (Chị Mai Đang Nhắn / 0912345678), ghi nhận removedPrivacyItems & vẫn khớp đúng khách/căn cục bộ',
    validated.matchedContactId === 'ct-c1-sender' &&
      validated.matchedApartmentId === 'apt-c1-1' &&
      !replyText.includes('0987654321') &&
      !replyText.includes('Anh Hùng Hàng Xóm') &&
      replyText.includes('Chị Mai Đang Nhắn') &&
      replyText.includes('0912345678') &&
      removedItems.length >= 2,
    `matched=${validated.matchedContactId}/${validated.matchedApartmentId}, reply="${replyText}", removed=${JSON.stringify(removedItems)}`
  );
}

// =========================================================================
// C2 – PHIẾU DỊCH VỤ: CĂN CÓ KHÁCH THUÊ BẮT BUỘC CHỌN NGƯỜI NHẬN; CHỌN THUÊ TỰ ẨN GIÁ
// =========================================================================
console.log('\n=== C2: Phiếu dịch vụ — căn có khách thuê chưa chọn người nhận (khóa nút gửi); chọn Khách thuê tự Ẩn giá; căn chỉ chủ mặc định Chủ nhà ===');
{
  const aptOwnerOnly = {
    id: 'apt-c2-owner',
    project: 'Rivana',
    unitCode: 'A1.02.02',
    normalizedUnitCode: 'A1.02.02',
    detailAddress: 'A1.02.02',
    ownerContactId: 'ct-c2-owner',
    occupancyHistory: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const aptWithTenant = {
    ...aptOwnerOnly,
    id: 'apt-c2-tenant',
    currentTenantContactId: 'ct-c2-tenant',
  };
  const ownerCt = {
    id: 'ct-c2-owner',
    name: 'Chủ Nhà C2',
    role: 'chu_nha',
    source: 'khac',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const tenantCt = {
    id: 'ct-c2-tenant',
    name: 'Khách Thuê C2',
    role: 'khach_thue',
    source: 'khac',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const jobC2 = {
    id: 'job-c2-1',
    apartmentId: aptWithTenant.id,
    contactId: tenantCt.id,
    executionDate: '2026-12-16',
    serviceTypes: ['thay_loi'],
    items: [
      {
        materialId: DEFAULT_MATERIALS[0].id,
        name: DEFAULT_MATERIALS[0].name,
        group: 'loi_tho',
        quantity: 1,
        importPrice: 90000,
        refPrice: 300000,
      },
    ],
    totalCost: 90000,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 210000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-16T08:00:00Z',
    updatedAt: '2026-12-16T08:00:00Z',
  };

  const hasResolver = typeof receiptMod.resolveInitialReceiptRecipient === 'function';
  const hasSelectionHelper = typeof receiptMod.computeReceiptRecipientSelectionChange === 'function';

  // Nếu chưa có hàm thuần (trước khi sửa) -> tái hiện hành vi sai: modal luôn mặc định chu_nha kể cả khi có tenant
  const ownerOnlyInit = hasResolver
    ? receiptMod.resolveInitialReceiptRecipient({
        apartment: aptOwnerOnly,
        ownerContact: ownerCt,
        tenantContact: undefined,
      })
    : { initialRecipient: 'chu_nha', requiresRecipientSelection: false, canDispatch: true };

  const withTenantInit = hasResolver
    ? receiptMod.resolveInitialReceiptRecipient({
        apartment: aptWithTenant,
        ownerContact: ownerCt,
        tenantContact: tenantCt,
      })
    : { initialRecipient: 'chu_nha', requiresRecipientSelection: false, canDispatch: true };

  const pickTenant = hasSelectionHelper
    ? receiptMod.computeReceiptRecipientSelectionChange('khach_thue')
    : { recipientMode: 'khach_thue', hidePrice: false };
  const pickOwner = hasSelectionHelper
    ? receiptMod.computeReceiptRecipientSelectionChange('chu_nha')
    : { recipientMode: 'chu_nha', hidePrice: false };

  const modelForTenant = receiptMod.buildServiceReceiptModel({
    job: jobC2,
    apartment: aptWithTenant,
    ownerContact: ownerCt,
    tenantContact: tenantCt,
    allJobs: [jobC2],
    settings: DEFAULT_SETTINGS,
    recipientMode: pickTenant.recipientMode,
    hidePrice: pickTenant.hidePrice,
  });
  const modelForOwner = receiptMod.buildServiceReceiptModel({
    job: jobC2,
    apartment: aptWithTenant,
    ownerContact: ownerCt,
    tenantContact: tenantCt,
    allJobs: [jobC2],
    settings: DEFAULT_SETTINGS,
    recipientMode: pickOwner.recipientMode,
    hidePrice: pickOwner.hidePrice,
  });

  check(
    'C2.1: Căn chỉ có chủ -> mặc định Chủ nhà, gửi được ngay; căn CÓ khách thuê khác chủ -> chưa chọn người nhận (null), khóa nút gửi cho đến khi chọn',
    ownerOnlyInit.initialRecipient === 'chu_nha' &&
      ownerOnlyInit.requiresRecipientSelection === false &&
      withTenantInit.initialRecipient === null &&
      withTenantInit.requiresRecipientSelection === true,
    `ownerOnly=${JSON.stringify(ownerOnlyInit)}, withTenant=${JSON.stringify(withTenantInit)}`
  );

  check(
    'C2.2: Chọn Khách thuê -> tự Ẩn giá (hidePrice=true, phiếu không hiện tiền); chọn Chủ nhà -> hiện giá (hidePrice=false, phiếu có 300.000đ)',
    pickTenant.hidePrice === true &&
      modelForTenant.hidePrice === true &&
      !receiptMod.buildServiceReceiptSummaryText(modelForTenant).includes('300.000đ') &&
      pickOwner.hidePrice === false &&
      modelForOwner.hidePrice === false &&
      receiptMod.buildServiceReceiptSummaryText(modelForOwner).includes('300.000đ'),
    `tenantHide=${pickTenant.hidePrice}, ownerHide=${pickOwner.hidePrice}`
  );

  // Phiếu việc cũ (không có khách thuê, không có trường mới) in y như trước
  const legacyJobC2 = {
    ...jobC2,
    id: 'job-c2-legacy',
    apartmentId: aptOwnerOnly.id,
    contactId: ownerCt.id,
    inspectionFindings: undefined,
  };
  const legacyModel = receiptMod.buildServiceReceiptModel({
    job: legacyJobC2,
    apartment: aptOwnerOnly,
    ownerContact: ownerCt,
    allJobs: [legacyJobC2],
    settings: DEFAULT_SETTINGS,
    recipientMode: ownerOnlyInit.initialRecipient ?? 'chu_nha',
    hidePrice: ownerOnlyInit.defaultHidePrice,
  });
  const legacySummary = receiptMod.buildServiceReceiptSummaryText(legacyModel);
  check(
    'C2.3: Việc cũ của căn chỉ có chủ in phiếu y như trước (đủ tên vật tư, hiện giá 300.000đ, không sinh mục trống)',
    legacyModel.recipientMode === 'chu_nha' &&
      legacyModel.hidePrice === false &&
      !(legacyModel.inspectionFindings?.length) &&
      legacySummary.includes('300.000đ') &&
      !legacySummary.includes('Kết quả kiểm tra'),
    `summary="${legacySummary}"`
  );
}

console.log(`\nKẾT QUẢ KIỂM THỬ CHẶNG 7B.4: ${passed} ĐẠT / ${failed} LỖI`);
if (failed > 0) process.exit(1);
