/**
 * Bộ kiểm thử Chặng 7B.3 – Tiền & Hoa hồng (B1, B3, B2, B6, B7)
 * 100% kiểm hành vi thật trên engine + fake-indexeddb + Dexie (KHÔNG tìm chuỗi trong mã nguồn).
 * Chạy: node scripts/test-stage7b3.mjs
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
const { DEFAULT_MATERIALS, DEFAULT_SETTINGS, DEFAULT_TEMPLATES } = await import(
  '../src/data/defaultCatalog.ts'
);
const statsMod = await import('../src/utils/statsEngine.ts');
const { payAllCommissionsForReferrer } = await import('../src/utils/referrerActions.ts');
const { buildReferrerCommissionStatement } = await import('../src/utils/commissionStatement.ts');
const { computeMorningBriefing } = await import('../src/utils/morningBriefingEngine.ts');
const payMod = await import('../src/utils/paymentEngine.ts');
const { evaluateApartmentTags } = await import('../src/utils/customerTagEngine.ts');
const { buildTodaySummaryTiles } = await import('../src/utils/todayQueueEngine.ts');
const { buildConvertInquiryToJobPrefill } = await import('../src/utils/inquiryEngine.ts');
const { saveQuickJobAtomically } = await import('../src/utils/jobPersistence.ts');
const vietqrMod = await import('../src/utils/vietqr.ts');
const invMod = await import('../src/utils/inventoryEngine.ts');
const { CURRENT_SYNC_SCHEMA_VERSION } = await import('../src/utils/syncMerge.ts');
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
// B1 – HOA HỒNG CHỈ TÍNH & TRẢ CHO VIỆC ĐÃ XONG (da_xong)
// =========================================================================
console.log('\n=== B1: Hoa hồng chỉ tính cho việc Đã xong, không tính/trả việc Hẹn / Đợi phản hồi / Hủy ===');
{
  const ref1 = {
    id: 'ref-b1-1',
    name: 'Chị Uyên B1',
    customCommissionType: 'fixed',
    customCommissionValue: 45000,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const apt1 = {
    id: 'apt-b1-1',
    project: 'Rivana',
    unitCode: 'A1.10.01',
    normalizedUnitCode: 'A1.10.01',
    detailAddress: 'A1.10.01',
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const ct1 = {
    id: 'ct-b1-1',
    name: 'Khách B1',
    role: 'chu_nha',
    source: 'nguoi_gioi_thieu',
    referrerId: ref1.id,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  const makeRefJob = (id, status, extra = {}) => ({
    id,
    apartmentId: apt1.id,
    contactId: ct1.id,
    contactDate: '2026-12-10',
    executionDate: status === 'da_xong' ? '2026-12-12' : undefined,
    scheduledDate: status === 'hen' ? '2026-12-20' : undefined,
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 90000,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    referrerId: ref1.id,
    commissionAmount: 45000,
    commissionStatus: 'chua_tra',
    profit: 165000,
    status,
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    ...extra,
  });

  const jobDone = makeRefJob('job-b1-done', 'da_xong');
  const jobHen = makeRefJob('job-b1-hen', 'hen');
  const jobWait = makeRefJob('job-b1-wait', 'doi_phan_hoi');
  const jobCancel = makeRefJob('job-b1-cancel', 'huy');
  const jobPaidWrong = makeRefJob('job-b1-paid-wrong', 'hen', {
    commissionStatus: 'da_tra',
    commissionPaidDate: '2026-12-11',
  });
  const jobPaidValid = makeRefJob('job-b1-paid-valid', 'da_xong', {
    commissionStatus: 'da_tra',
    commissionPaidDate: '2026-12-12',
  });

  const allB1Jobs = [jobDone, jobHen, jobWait, jobCancel, jobPaidWrong, jobPaidValid];

  const refOverview = statsMod.summarizeReferrers({
    referrers: [ref1],
    jobs: allB1Jobs,
    apartments: [apt1],
    contacts: [ct1],
  });
  const briefing = computeMorningBriefing({
    todayISO: '2026-12-16',
    apartments: [apt1],
    machines: [],
    contacts: [ct1],
    jobs: allB1Jobs,
    inquiries: [],
    materials: DEFAULT_MATERIALS,
    packages: [],
    stockMovements: [],
    inventory: [],
    referrers: [ref1],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
  });

  check(
    'B1.1: Tổng hoa hồng còn nợ CHỈ gồm việc da_xong (45.000đ), đã trả chỉ gồm da_xong (45.000đ); không tính hen/doi_phan_hoi/huy',
    refOverview.totalUnpaid === 45000 &&
      refOverview.totalPaid === 45000 &&
      refOverview.totalCommission === 90000 &&
      refOverview.summaries[0].unpaidJobs.length === 1 &&
      refOverview.summaries[0].unpaidJobs[0].id === jobDone.id,
    `unpaid=${refOverview.totalUnpaid}, paid=${refOverview.totalPaid}, unpaidJobs=${refOverview.summaries[0].unpaidJobs.map((j) => j.id).join(',')}`
  );

  check(
    'B1.2: Hoa hồng còn nợ ở Hôm nay (MorningBriefing) BẰNG ĐÚNG màn Người giới thiệu (summarizeReferrers)',
    briefing.unpaidCommissionAmount === refOverview.totalUnpaid &&
      briefing.unpaidCommissionAmount === 45000 &&
      briefing.unpaidCommissionReferrersCount === 1,
    `briefing=${briefing.unpaidCommissionAmount}, overview=${refOverview.totalUnpaid}`
  );

  // Việc Hẹn đổi sang Đã xong -> hoa hồng tự động cộng vào tổng nợ
  const withHenDone = allB1Jobs.map((j) =>
    j.id === jobHen.id ? { ...j, status: 'da_xong', executionDate: '2026-12-16' } : j
  );
  const afterHenDone = statsMod.summarizeReferrers({
    referrers: [ref1],
    jobs: withHenDone,
    apartments: [apt1],
    contacts: [ct1],
  });
  check(
    'B1.3: Khi việc Hẹn chuyển sang Đã xong -> hoa hồng (45.000đ) được cộng ngay vào tổng nợ (90.000đ)',
    afterHenDone.totalUnpaid === 90000 && afterHenDone.summaries[0].unpaidJobs.length === 2,
    `unpaidAfter=${afterHenDone.totalUnpaid}`
  );

  // Bảng đối soát không chứa việc chưa Đã xong
  const stmt = buildReferrerCommissionStatement({
    referrer: ref1,
    jobs: allB1Jobs,
    apartments: [apt1],
    contacts: [ct1],
    monthKey: 'all',
  });
  check(
    'B1.4: Bảng đối soát hoa hồng CHỈ gồm 2 việc Đã xong (tổng 90.000đ, còn nợ 45.000đ), không đưa việc Hẹn/Đợi phản hồi vào',
    stmt.jobCount === 2 &&
      stmt.totalCommission === 90000 &&
      stmt.paidCommission === 45000 &&
      stmt.unpaidCommission === 45000,
    `jobCount=${stmt.jobCount}, total=${stmt.totalCommission}, paid=${stmt.paidCommission}, unpaid=${stmt.unpaidCommission}`
  );

  // "Trả hết" trên Dexie thật CHỈ đánh dấu da_tra cho việc da_xong
  await db.referrers.put(ref1);
  await db.jobs.bulkPut(allB1Jobs);
  const paidCount = await payAllCommissionsForReferrer({
    referrerId: ref1.id,
    paidDate: '2026-12-16',
  });
  const dbJobDone = await db.jobs.get(jobDone.id);
  const dbJobHen = await db.jobs.get(jobHen.id);
  const dbJobWait = await db.jobs.get(jobWait.id);
  check(
    'B1.5: Nút "Trả hết" (payAllCommissionsForReferrer) CHỈ đánh dấu da_tra cho việc da_xong (1 việc), KHÔNG chạm việc hen/doi_phan_hoi',
    paidCount === 1 &&
      dbJobDone?.commissionStatus === 'da_tra' &&
      dbJobHen?.commissionStatus === 'chua_tra' &&
      dbJobWait?.commissionStatus === 'chua_tra',
    `paidCount=${paidCount}, done=${dbJobDone?.commissionStatus}, hen=${dbJobHen?.commissionStatus}, wait=${dbJobWait?.commissionStatus}`
  );

  // Mục kiểm tra chỉ ĐỌC: phát hiện ca đã trả hoa hồng nhưng việc chưa Đã xong
  const paidNotDoneList =
    typeof statsMod.findJobsWithPaidCommissionNotDone === 'function'
      ? statsMod.findJobsWithPaidCommissionNotDone({
          jobs: allB1Jobs,
          apartments: [apt1],
          contacts: [ct1],
          referrers: [ref1],
        })
      : [];
  check(
    'B1.6: Mục kiểm tra chỉ đọc phát hiện đúng 1 việc đã trả hoa hồng nhưng chưa Đã xong (job-b1-paid-wrong) và không báo việc hợp lệ',
    paidNotDoneList.length === 1 && paidNotDoneList[0].job.id === jobPaidWrong.id,
    `count=${paidNotDoneList.length}, ids=${paidNotDoneList.map((x) => x.job.id).join(',')}`
  );
}

// =========================================================================
// B3 – TIỀN CỌC CỦA VIỆC CHƯA LÀM KHÔNG TÍNH LÀ NỢ
// =========================================================================
console.log('\n=== B3: Tiền cọc việc chưa làm = nợ 0đ, hiện Đã cọc, chuyển Đã xong mới tính nợ; thống nhất mọi màn ===');
{
  const aptB3 = {
    id: 'apt-b3-1',
    project: 'Rivana',
    unitCode: 'B1.08.02',
    normalizedUnitCode: 'B1.08.02',
    detailAddress: 'B1.08.02',
    occupancyHistory: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const aptB3HenOnly = {
    ...aptB3,
    id: 'apt-b3-hen-only',
    unitCode: 'B1.08.03',
    normalizedUnitCode: 'B1.08.03',
  };
  const ctB3 = {
    id: 'ct-b3-1',
    name: 'Anh Minh B3',
    role: 'chu_nha',
    source: 'zalo_tu_nhan',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  // 4 loại việc trong cùng bộ dữ liệu:
  // 1) hen + cọc 1tr trên giá 6tr (ngày cũ >= 5 ngày để thử nhãn Chậm thanh toán!)
  const jobHenDeposit = {
    id: 'job-b3-hen-deposit',
    apartmentId: aptB3HenOnly.id,
    contactId: ctB3.id,
    contactDate: '2026-12-05',
    scheduledDate: '2026-12-10',
    serviceTypes: ['lap_dat'],
    items: [],
    totalCost: 4000000,
    totalRefPrice: 6000000,
    collectedAmount: 6000000,
    paymentStatus: 'thu_mot_phan',
    paidAmount: 1000000,
    payments: [
      {
        id: 'pay-b3-dep-1',
        amount: 1000000,
        date: '2026-12-05',
        method: 'chuyen_khoan',
        source: 'manual',
        createdAt: '2026-12-05T08:00:00Z',
        updatedAt: '2026-12-05T08:00:00Z',
        deleted: false,
      },
    ],
    commissionAmount: 0,
    profit: 2000000,
    status: 'hen',
    coreGroupsReplaced: [],
    createdAt: '2026-12-05T08:00:00Z',
    updatedAt: '2026-12-05T08:00:00Z',
  };
  // 2) da_xong chưa thu (300k, quá 5 ngày -> phải tính nợ & gắn Chậm thanh toán)
  const jobDoneUnpaid = {
    id: 'job-b3-done-unpaid',
    apartmentId: aptB3.id,
    contactId: ctB3.id,
    contactDate: '2026-12-10',
    executionDate: '2026-12-10',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 90000,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    paymentStatus: 'chua_thu',
    paidAmount: 0,
    payments: [],
    commissionAmount: 0,
    profit: 210000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
  };
  // 3) huy nhưng đã từng thu 500k (nợ = 0đ, phải hiện trong mục kiểm tra hoàn cọc)
  const jobCancelWithDeposit = {
    id: 'job-b3-cancel-dep',
    apartmentId: aptB3.id,
    contactId: ctB3.id,
    contactDate: '2026-12-08',
    serviceTypes: ['lap_dat'],
    items: [],
    totalCost: 0,
    totalRefPrice: 5000000,
    collectedAmount: 5000000,
    paymentStatus: 'thu_mot_phan',
    paidAmount: 500000,
    payments: [
      {
        id: 'pay-b3-cancel-1',
        amount: 500000,
        date: '2026-12-08',
        method: 'chuyen_khoan',
        source: 'manual',
        createdAt: '2026-12-08T08:00:00Z',
        updatedAt: '2026-12-08T08:00:00Z',
        deleted: false,
      },
    ],
    commissionAmount: 0,
    profit: 0,
    status: 'huy',
    coreGroupsReplaced: [],
    createdAt: '2026-12-08T08:00:00Z',
    updatedAt: '2026-12-08T08:00:00Z',
  };
  // 4) doi_phan_hoi có thu trước 200k trên giá 1tr -> nợ = 0đ
  const jobWaitDeposit = {
    ...jobHenDeposit,
    id: 'job-b3-wait-dep',
    apartmentId: aptB3HenOnly.id,
    status: 'doi_phan_hoi',
    collectedAmount: 1000000,
    paidAmount: 200000,
    payments: [
      {
        id: 'pay-b3-wait-1',
        amount: 200000,
        date: '2026-12-06',
        method: 'tien_mat',
        source: 'manual',
        createdAt: '2026-12-06T08:00:00Z',
        updatedAt: '2026-12-06T08:00:00Z',
        deleted: false,
      },
    ],
  };

  const b3Jobs = [jobHenDeposit, jobDoneUnpaid, jobCancelWithDeposit, jobWaitDeposit];

  const debtHen = payMod.getJobRemainingDebt(jobHenDeposit);
  const debtWait = payMod.getJobRemainingDebt(jobWaitDeposit);
  const debtCancel = payMod.getJobRemainingDebt(jobCancelWithDeposit);
  const debtDone = payMod.getJobRemainingDebt(jobDoneUnpaid);
  const depositAmt =
    typeof payMod.getJobDepositAmount === 'function'
      ? payMod.getJobDepositAmount(jobHenDeposit)
      : payMod.getJobPaidAmount(jobHenDeposit);

  check(
    'B3.1: Việc Hẹn cọc 1tr/6tr -> nợ = 0đ, Đã cọc = 1.000.000đ; Đợi phản hồi & Hủy -> nợ = 0đ; Đã xong chưa thu -> nợ 300.000đ',
    debtHen === 0 &&
      depositAmt === 1000000 &&
      debtWait === 0 &&
      debtCancel === 0 &&
      debtDone === 300000,
    `debtHen=${debtHen}, deposit=${depositAmt}, debtWait=${debtWait}, debtCancel=${debtCancel}, debtDone=${debtDone}`
  );

  // Chuyển việc Hẹn cọc 1tr sang Đã xong -> nợ = 6tr - 1tr = 5tr (tiền cọc được trừ đúng, không mất!)
  const jobHenNowDone = { ...jobHenDeposit, status: 'da_xong', executionDate: '2026-12-16' };
  const debtAfterDone = payMod.getJobRemainingDebt(jobHenNowDone);
  const paidAfterDone = payMod.getJobPaidAmount(jobHenNowDone);
  check(
    'B3.2: Chuyển việc Hẹn (cọc 1tr/giá 6tr) sang Đã xong -> Đã thu 1.000.000đ, Còn nợ 5.000.000đ',
    paidAfterDone === 1000000 && debtAfterDone === 5000000,
    `paid=${paidAfterDone}, debt=${debtAfterDone}`
  );

  // So sánh 4 nơi trên cùng 1 bộ dữ liệu: Chưa thu tiền, huy hiệu tab Thêm, ô lưới Chưa thu Hôm nay, nhãn Chậm thanh toán
  const rec = payMod.computeReceivablesSummary({
    jobs: b3Jobs,
    apartments: [aptB3, aptB3HenOnly],
    contacts: [ctB3],
  });
  const briefingB3 = computeMorningBriefing({
    todayISO: '2026-12-16',
    apartments: [aptB3, aptB3HenOnly],
    machines: [],
    contacts: [ctB3],
    jobs: b3Jobs,
    inquiries: [],
    materials: DEFAULT_MATERIALS,
    packages: [],
    stockMovements: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
  });
  const tilesB3 = buildTodaySummaryTiles({
    briefing: briefingB3,
    socialPendingGroupsCount: 0,
    socialEnabledGroupsCount: 0,
  });
  const unpaidTile = tilesB3.find((t) => t.key === 'unpaid');
  const tagHenApt = evaluateApartmentTags({
    apartment: aptB3HenOnly,
    allApartments: [aptB3, aptB3HenOnly],
    machines: [],
    contacts: [ctB3],
    jobs: b3Jobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-16',
  });
  const tagDoneApt = evaluateApartmentTags({
    apartment: aptB3,
    allApartments: [aptB3, aptB3HenOnly],
    machines: [],
    contacts: [ctB3],
    jobs: b3Jobs,
    referrers: [],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-16',
  });

  check(
    'B3.3: Chưa thu tiền (1 việc/300k), huy hiệu Thêm (1), ô lưới Chưa thu (1) và nhãn Chậm thanh toán KHỚP 100% (căn chỉ có việc Hẹn cọc KHÔNG gắn Chậm thanh toán)',
    rec.totalJobs === 1 &&
      rec.totalUnpaidAmount === 300000 &&
      briefingB3.unpaidCount === 1 &&
      briefingB3.unpaidAmount === 300000 &&
      unpaidTile?.count === 1 &&
      !tagHenApt.effectiveTags.includes('cham_thanh_toan') &&
      tagDoneApt.effectiveTags.includes('cham_thanh_toan'),
    `rec=(${rec.totalJobs},${rec.totalUnpaidAmount}), tile=${unpaidTile?.count}, tagHen=${tagHenApt.effectiveTags.join(',')}, tagDone=${tagDoneApt.effectiveTags.join(',')}`
  );

  // Mục kiểm tra chỉ ĐỌC: Việc Hủy nhưng có tiền đã thu
  const cancelledWithMoney =
    typeof payMod.findCancelledJobsWithPaidMoney === 'function'
      ? payMod.findCancelledJobsWithPaidMoney({
          jobs: b3Jobs,
          apartments: [aptB3, aptB3HenOnly],
          contacts: [ctB3],
        })
      : [];
  check(
    'B3.4: Mục kiểm tra chỉ đọc "Việc Hủy nhưng có tiền đã thu" phát hiện đúng job-b3-cancel-dep (500.000đ)',
    cancelledWithMoney.length === 1 &&
      cancelledWithMoney[0].job.id === jobCancelWithDeposit.id &&
      cancelledWithMoney[0].paidAmount === 500000,
    `count=${cancelledWithMoney.length}, amt=${cancelledWithMoney[0]?.paidAmount}`
  );
}

// =========================================================================
// B2 – CHỐT KHÁCH HỎI GIÁ KHÔNG GẮN NHẦM CĂN KHÁC DỰ ÁN & KHÔNG BỎ TÊN/SĐT NGƯỜI HỎI GIÁ
// =========================================================================
console.log('\n=== B2: Chốt khách hỏi giá — khác dự án tạo căn mới; cùng dự án hỏi xác nhận & giữ nguyên người hỏi giá đúng vai ===');
{
  const existingRivanaApt = {
    id: 'apt-b2-rivana',
    project: 'Rivana',
    unitCode: 'A1.05.02',
    normalizedUnitCode: 'A1.05.02',
    detailAddress: 'A1.05.02 Rivana',
    ownerContactId: 'ct-b2-old-owner',
    occupancyHistory: [{ contactId: 'ct-b2-old-owner', role: 'chu_nha', isCurrent: true }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const oldOwnerCt = {
    id: 'ct-b2-old-owner',
    name: 'Chú Hùng Chủ Cũ',
    phone: '0901111222',
    role: 'chu_nha',
    source: 'zalo_tu_nhan',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const macRivana = {
    id: 'mac-b2-rivana',
    apartmentId: existingRivanaApt.id,
    brand: 'Karofi',
    model: 'U95',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  await db.apartments.put(existingRivanaApt);
  await db.contacts.put(oldOwnerCt);
  await db.machines.put(macRivana);

  // B2.1: Cùng mã căn A1.05.02 nhưng KHÁC dự án ("Bcons Garden" vs "Rivana") -> KHÔNG gắn căn Rivana!
  const inqOtherProject = {
    id: 'inq-b2-other-proj',
    customerName: 'Chị Lan Bcons',
    phone: '0988777666',
    phoneNormalized: '0988777666',
    interestType: 'thay_loi',
    sourceKind: 'khac',
    areaOrBuilding: 'Bcons Garden',
    unitCodeHint: 'A1.05.02',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-15',
    nextFollowUpDate: '2026-12-22',
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
  };
  await db.inquiries.put(inqOtherProject);

  const convOtherProj = buildConvertInquiryToJobPrefill({
    inquiry: inqOtherProject,
    apartments: [existingRivanaApt],
    contacts: [oldOwnerCt],
  });

  // Lưu việc từ form với aptMode = 'new' (khác dự án) -> PHẢI tạo căn mới, việc gắn đúng Chị Lan Bcons, inquiry chuyển da_chot
  const savedOtherProj = await saveQuickJobAtomically({
    aptMode: 'new',
    newApartment: {
      project: 'Bcons Garden',
      unitCode: 'A1.05.02',
      detailAddress: 'A1.05.02 Bcons Garden',
      customerName: 'Chị Lan Bcons',
      zaloName: 'Lan Bcons',
      phone: '0988777666',
      role: 'chu_nha',
      source: 'zalo_tu_nhan',
      brand: 'Karofi',
      model: '',
    },
    recordParams: {
      jobId: 'job-b2-other-proj',
      contactDate: '2026-12-16',
      scheduledDate: '2026-12-17',
      scheduledTime: '09:00',
      effectiveDurationMinutes: 45,
      executionDate: '',
      apartmentId: '',
      machineId: '',
      contactId: '',
      serviceTypes: ['thay_loi'],
      items: [],
      selectedPackageId: '',
      soldMachineProductId: '',
      sourceGroupId: '',
      sourceGroupName: '',
      costTouched: false,
      totalCost: 0,
      itemsRefSum: 0,
      collectedNum: 300000,
      paymentEntries: [],
      tdsLegacyUncertainPoint: false,
      symptoms: [],
      actualCause: '',
      inspectionFindings: [],
      suggestedMaterialIds: [],
      warrantyText: '',
      referrerId: '',
      effectiveCommission: 0,
      profit: 300000,
      status: 'hen',
      coreGroups: ['loi_tho'],
      notes: '',
      nowISO: '2026-12-16T10:00:00Z',
    },
    convertInquiryId: inqOtherProject.id,
  });

  const savedOtherCt = await db.contacts.get(savedOtherProj.contactId);
  const savedOtherInq = await db.inquiries.get(inqOtherProject.id);
  check(
    'B2.1: Cùng mã căn A1.05.02 nhưng khác dự án (Bcons Garden ≠ Rivana) -> tạo CĂN MỚI, việc gắn đúng Chị Lan Bcons (không gắn nhầm căn Rivana) & chốt Inquiry',
    !convOtherProj.existingApartment &&
      savedOtherProj.apartmentId !== existingRivanaApt.id &&
      savedOtherProj.contactId !== oldOwnerCt.id &&
      savedOtherCt?.name === 'Chị Lan Bcons' &&
      savedOtherCt?.phone === '0988777666' &&
      savedOtherInq?.status === 'da_chot',
    `convApt=${convOtherProj.existingApartment?.id}, savedApt=${savedOtherProj.apartmentId}, savedCt=${savedOtherCt?.name}/${savedOtherCt?.phone}, inq=${savedOtherInq?.status}`
  );

  // B2.2: Cùng mã A1.05.02 + CÙNG dự án Rivana -> trả về ứng viên trùng để hỏi xác nhận (KHÔNG âm thầm bỏ tên/SĐT người hỏi giá)
  const inqSameProjTenant = {
    id: 'inq-b2-same-proj-tenant',
    customerName: 'Anh Nam Thuê Mới',
    phone: '0977555444',
    phoneNormalized: '0977555444',
    interestType: 'thay_loi',
    sourceKind: 'khac',
    areaOrBuilding: 'Rivana',
    unitCodeHint: 'a1 05 02',
    status: 'moi_hoi',
    remindCount: 0,
    lastContactDate: '2026-12-15',
    nextFollowUpDate: '2026-12-22',
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
  };
  await db.inquiries.put(inqSameProjTenant);

  const convSameProj = buildConvertInquiryToJobPrefill({
    inquiry: inqSameProjTenant,
    apartments: [existingRivanaApt],
    contacts: [oldOwnerCt],
  });

  // Chọn [Dùng căn này] với vai trò Khách thuê -> gắn vào căn Rivana NHƯNG vẫn lưu Anh Nam Thuê Mới (0977555444) đúng vai khach_thue, giữ nguyên Chủ nhà Chú Hùng!
  const savedReuseApt = await saveQuickJobAtomically({
    aptMode: 'existing',
    attachNewContactToExistingApt: {
      name: 'Anh Nam Thuê Mới',
      phone: '0977555444',
      zaloName: 'Nam Thuê',
      role: 'khach_thue',
      source: 'zalo_tu_nhan',
    },
    recordParams: {
      jobId: 'job-b2-reuse-apt',
      contactDate: '2026-12-16',
      scheduledDate: '2026-12-18',
      scheduledTime: '10:00',
      effectiveDurationMinutes: 45,
      executionDate: '',
      apartmentId: existingRivanaApt.id,
      machineId: macRivana.id,
      contactId: oldOwnerCt.id,
      serviceTypes: ['thay_loi'],
      items: [],
      selectedPackageId: '',
      soldMachineProductId: '',
      sourceGroupId: '',
      sourceGroupName: '',
      costTouched: false,
      totalCost: 0,
      itemsRefSum: 0,
      collectedNum: 300000,
      paymentEntries: [],
      tdsLegacyUncertainPoint: false,
      symptoms: [],
      actualCause: '',
      inspectionFindings: [],
      suggestedMaterialIds: [],
      warrantyText: '',
      referrerId: '',
      effectiveCommission: 0,
      profit: 300000,
      status: 'hen',
      coreGroups: ['loi_tho'],
      notes: '',
      nowISO: '2026-12-16T10:10:00Z',
    },
    convertInquiryId: inqSameProjTenant.id,
  });

  const aptAfterReuse = await db.apartments.get(existingRivanaApt.id);
  const reusedJob = await db.jobs.get('job-b2-reuse-apt');
  const reusedCt = reusedJob ? await db.contacts.get(reusedJob.contactId) : undefined;
  const inqReuseAfter = await db.inquiries.get(inqSameProjTenant.id);

  check(
    'B2.2: Cùng mã & cùng dự án -> báo ứng viên trùng để hỏi xác nhận; chọn [Dùng căn này] với vai Khách thuê -> gắn căn Rivana, giữ Chủ cũ & lưu Anh Nam đúng vai khach_thue, chốt Inquiry',
    Boolean(convSameProj.unitConflictCandidate?.apartment?.id === existingRivanaApt.id) &&
      convSameProj.prefill.newCustomerName === 'Anh Nam Thuê Mới' &&
      convSameProj.prefill.newPhone === '0977555444' &&
      reusedJob?.apartmentId === existingRivanaApt.id &&
      reusedCt?.name === 'Anh Nam Thuê Mới' &&
      reusedCt?.phone === '0977555444' &&
      reusedCt?.role === 'khach_thue' &&
      aptAfterReuse?.ownerContactId === oldOwnerCt.id &&
      aptAfterReuse?.currentTenantContactId === reusedCt?.id &&
      inqReuseAfter?.status === 'da_chot',
    `candidate=${convSameProj.unitConflictCandidate?.apartment?.id}, reusedCt=${reusedCt?.name}/${reusedCt?.role}, owner=${aptAfterReuse?.ownerContactId}, tenant=${aptAfterReuse?.currentTenantContactId}`
  );

  // B2.3: Cùng mã & cùng dự án nhưng chọn [Tạo căn mới] -> tạo căn mới, KHÔNG bị nuốt vào căn cũ!
  const inqForceNew = {
    ...inqSameProjTenant,
    id: 'inq-b2-force-new',
    customerName: 'Chị Hoa Căn Mới',
    phone: '0966444333',
    phoneNormalized: '0966444333',
  };
  await db.inquiries.put(inqForceNew);
  const savedForceNew = await saveQuickJobAtomically({
    aptMode: 'new',
    newApartment: {
      project: 'Rivana',
      unitCode: 'A1.05.02',
      detailAddress: 'A1.05.02 Rivana (tòa mới)',
      customerName: 'Chị Hoa Căn Mới',
      zaloName: '',
      phone: '0966444333',
      role: 'chu_nha',
      source: 'khac',
      brand: 'Karofi',
      model: '',
    },
    recordParams: {
      jobId: 'job-b2-force-new',
      contactDate: '2026-12-16',
      scheduledDate: '2026-12-19',
      scheduledTime: '14:00',
      effectiveDurationMinutes: 45,
      executionDate: '',
      apartmentId: '',
      machineId: '',
      contactId: '',
      serviceTypes: ['thay_loi'],
      items: [],
      selectedPackageId: '',
      soldMachineProductId: '',
      sourceGroupId: '',
      sourceGroupName: '',
      costTouched: false,
      totalCost: 0,
      itemsRefSum: 0,
      collectedNum: 300000,
      paymentEntries: [],
      tdsLegacyUncertainPoint: false,
      symptoms: [],
      actualCause: '',
      inspectionFindings: [],
      suggestedMaterialIds: [],
      warrantyText: '',
      referrerId: '',
      effectiveCommission: 0,
      profit: 300000,
      status: 'hen',
      coreGroups: ['loi_tho'],
      notes: '',
      nowISO: '2026-12-16T10:20:00Z',
    },
    convertInquiryId: inqForceNew.id,
  });
  const forceNewCt = await db.contacts.get(savedForceNew.contactId);
  const forceNewInq = await db.inquiries.get(inqForceNew.id);
  check(
    'B2.3: Cùng mã & cùng dự án nhưng người dùng chọn [Tạo căn mới] -> tạo căn mới, giữ đúng Chị Hoa & chốt Inquiry',
    savedForceNew.apartmentId !== existingRivanaApt.id &&
      forceNewCt?.name === 'Chị Hoa Căn Mới' &&
      forceNewInq?.status === 'da_chot',
    `aptId=${savedForceNew.apartmentId}, ct=${forceNewCt?.name}, inq=${forceNewInq?.status}`
  );
}

// =========================================================================
// B6 – KIỂM TRA TÀI KHOẢN NGÂN HÀNG DÙNG CHUNG isBankAccountConfigured (AN TOÀN KHI THIẾU TRƯỜNG)
// =========================================================================
console.log('\n=== B6: Kiểm tra tài khoản ngân hàng an toàn (không ném lỗi khi thiếu bankBin/accountNumber) & thống nhất QR/tin nhắn ===');
{
  const cases = [
    { label: 'undefined', bank: undefined, expectOk: false },
    { label: 'rỗng {}', bank: {}, expectOk: false },
    { label: 'thiếu accountNumber', bank: { bankBin: '970436', bankName: 'VCB' }, expectOk: false },
    { label: 'thiếu bankBin', bank: { accountNumber: '0123456789', bankName: 'VCB' }, expectOk: false },
    { label: 'BIN ngắn', bank: { bankBin: '970', accountNumber: '0123456789', bankName: 'VCB' }, expectOk: false },
    { label: 'STK ngắn', bank: { bankBin: '970436', accountNumber: '123', bankName: 'VCB' }, expectOk: false },
    {
      label: 'đầy đủ',
      bank: {
        bankBin: '970436',
        bankCode: 'VCB',
        bankName: 'Vietcombank',
        accountNumber: '0123456789',
        accountName: 'NGUYEN HOANG',
      },
      expectOk: true,
    },
  ];

  let anyThrew = false;
  let allMatch = true;
  let badDetail = '';
  for (const c of cases) {
    try {
      const qrOk = vietqrMod.isBankAccountConfigured(c.bank);
      const msg = payMod.composePaymentReminderMessage({
        item: {
          job: {
            id: 'j-b6',
            apartmentId: 'a',
            contactId: 'c',
            serviceTypes: ['thay_loi'],
            items: [],
            totalCost: 0,
            totalRefPrice: 300000,
            collectedAmount: 300000,
            commissionAmount: 0,
            profit: 300000,
            status: 'da_xong',
            coreGroupsReplaced: [],
            createdAt: '2026-12-10T00:00:00Z',
            updatedAt: '2026-12-10T00:00:00Z',
          },
          paymentStatus: 'chua_thu',
          totalAmount: 300000,
          paidAmount: 0,
          remainingAmount: 300000,
          jobDate: '2026-12-10',
        },
        settings: { ...DEFAULT_SETTINGS, bankAccount: c.bank },
        templates: DEFAULT_TEMPLATES,
      });
      const msgHasBank = msg.includes('Thông tin chuyển khoản');
      if (qrOk !== c.expectOk || msgHasBank !== qrOk) {
        allMatch = false;
        badDetail = `${c.label}: qrOk=${qrOk}, msgHasBank=${msgHasBank}, expect=${c.expectOk}`;
      }
    } catch (err) {
      anyThrew = true;
      allMatch = false;
      badDetail = `${c.label} threw: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  check(
    'B6: isBankAccountConfigured và composePaymentReminderMessage không ném lỗi khi thiếu từng trường & luôn cho cùng kết luận',
    !anyThrew && allMatch,
    badDetail
  );
}

// =========================================================================
// B7 – HOÀN KHO TÍNH THEO GIÁ VỐN LÚC XUẤT (KHÔNG THEO GIÁ HIỆN TẠI)
// =========================================================================
console.log('\n=== B7: Hoàn kho dùng unitCost của dòng xuất gốc -> giá trị tồn sau hoàn bằng đúng khi chưa xuất ===');
{
  const mat = {
    id: 'mat-b7-1',
    name: 'Lõi test B7',
    group: 'loi_tho',
    unit: 'bộ',
    importPrice: 100000,
    refPrice: 300000,
    active: true,
  };
  // Tồn đầu kỳ: 2 bộ @ 100.000đ = 200.000đ
  const mInit = {
    id: 'mv-b7-init',
    materialId: mat.id,
    type: 'dau-ky',
    quantity: 2,
    unitCost: 100000,
    date: '2026-12-01',
    createdAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-01T08:00:00Z',
    deleted: false,
  };
  // Ngày 2: Việc B7 xuất 1 bộ (lúc này avgCost = 100.000đ)
  const jobDoneB7 = {
    id: 'job-b7-1',
    apartmentId: 'apt-b7',
    contactId: 'ct-b7',
    executionDate: '2026-12-02',
    serviceTypes: ['thay_loi'],
    items: [
      {
        materialId: mat.id,
        name: mat.name,
        group: 'loi_tho',
        quantity: 1,
        importPrice: 100000,
        refPrice: 300000,
      },
    ],
    totalCost: 100000,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 200000,
    status: 'da_xong',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2026-12-02T08:00:00Z',
    updatedAt: '2026-12-02T08:00:00Z',
  };
  const snapBeforeExport = invMod.computeInventorySnapshot({
    materials: [mat],
    stockMovements: [mInit],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-02',
  });
  const exportDelta = invMod.computeJobStockDeltaMovements({
    job: jobDoneB7,
    existingJobMovements: [],
    packages: [],
    avgCostByMaterial: snapBeforeExport.avgCostByMaterial,
    deviceId: 'dev-b7',
    nowISO: '2026-12-02T09:00:00Z',
    todayISO: '2026-12-02',
  });
  const mExport = exportDelta.movementsToAdd[0];

  // Ngày 5: Nhập thêm 3 bộ với giá mới 200.000đ/bộ (nếu chưa từng xuất: 2@100k + 3@200k = 5 bộ, tổng giá trị 800.000đ, avg=160.000đ)
  const mPurchase = {
    id: 'mv-b7-nhap',
    materialId: mat.id,
    type: 'nhap',
    quantity: 3,
    unitCost: 200000,
    date: '2026-12-05',
    createdAt: '2026-12-05T08:00:00Z',
    updatedAt: '2026-12-05T08:00:00Z',
    deleted: false,
  };
  // Giá trị tồn chuẩn NẾU việc B7 chưa từng xuất:
  const expectedNoExportBal = invMod.computeMaterialBalanceAndAvgCost({
    material: mat,
    movements: [mInit, mPurchase],
  });

  // Ngày 6: Hủy việc B7 -> hoàn kho 1 bộ (lúc này avgCost đang là 175.000đ, nhưng giá lúc xuất là 100.000đ!)
  const snapBeforeRefund = invMod.computeInventorySnapshot({
    materials: [mat],
    stockMovements: [mInit, mExport, mPurchase],
    settings: DEFAULT_SETTINGS,
    todayISO: '2026-12-06',
  });
  const refundDelta = invMod.computeJobStockDeltaMovements({
    job: { ...jobDoneB7, status: 'huy', inventoryTracked: true },
    prevJob: { ...jobDoneB7, inventoryTracked: true },
    existingJobMovements: [mExport],
    packages: [],
    avgCostByMaterial: snapBeforeRefund.avgCostByMaterial,
    deviceId: 'dev-b7',
    nowISO: '2026-12-06T09:00:00Z',
    todayISO: '2026-12-06',
  });
  const mRefund = refundDelta.movementsToAdd[0];
  const balAfterRefund = invMod.computeMaterialBalanceAndAvgCost({
    material: mat,
    movements: [mInit, mExport, mPurchase, mRefund],
  });

  check(
    'B7: Dòng hoàn kho lấy đúng unitCost lúc xuất (100.000đ ≠ giá bình quân hiện tại 175.000đ) -> tổng giá trị tồn sau hoàn = 800.000đ khớp 100% lúc chưa xuất',
    mRefund?.type === 'hoan' &&
      mRefund?.unitCost === 100000 &&
      balAfterRefund.stockQty === expectedNoExportBal.stockQty &&
      balAfterRefund.avgCost === expectedNoExportBal.avgCost &&
      balAfterRefund.stockValue === expectedNoExportBal.stockValue &&
      balAfterRefund.stockValue === 800000,
    `refundUnitCost=${mRefund?.unitCost}, after=(qty=${balAfterRefund.stockQty}, avg=${balAfterRefund.avgCost}, val=${balAfterRefund.stockValue}), expected=(qty=${expectedNoExportBal.stockQty}, avg=${expectedNoExportBal.avgCost}, val=${expectedNoExportBal.stockValue})`
  );
}

console.log(`\nKẾT QUẢ KIỂM THỬ CHẶNG 7B.3: ${passed} ĐẠT / ${failed} LỖI`);
if (failed > 0) process.exit(1);
