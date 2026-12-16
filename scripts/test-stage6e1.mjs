import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import {
  DEFAULT_MATERIALS,
  DEFAULT_PACKAGES,
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
} from '../src/data/defaultCatalog.ts';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import {
  applyInquiryAutoClose,
  applyInquiryConverted,
  applyInquiryCustomerReplied,
  applyInquiryRejected,
  applyInquiryReminded,
  applyInquiryReopen,
  buildConvertInquiryToJobPrefill,
  buildLegacyJobInquiryMigration,
  buildNewInquiry,
  checkInquiryPhoneDuplicate,
  composeInquiryReminderMessage,
  computeInquirySummary,
  evaluateInquiryEffectiveState,
} from '../src/utils/inquiryEngine.ts';
import {
  buildUpdatedDeviceBatchCountRow,
  computeDailyBatchSendStatus,
  getDailyBatchCountRowId,
} from '../src/utils/batchLimitEngine.ts';
import {
  buildDeviceSnapshot,
  CURRENT_SYNC_SCHEMA_VERSION,
  mergeAllRemoteSnapshots,
} from '../src/utils/syncMerge.ts';
import { buildFullExportWorkbook } from '../src/utils/excelExporter.ts';
import { computeTodayDashboard } from '../src/utils/dueEngine.ts';
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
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

const EXCEL_PATH = path.resolve(process.cwd(), 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');
const wbExcel = XLSX.read(fs.readFileSync(EXCEL_PATH), { type: 'buffer' });
const realData = parseExcelWorkbook(wbExcel, DEFAULT_MATERIALS);

console.log('\n=== 1. SCHEMA DEXIE v16, SYNC v7, BẢNG inquiries & SAO LƯU TRƯỚC NÂNG CẤP ===');
{
  const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');
  const runnerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/uuidMigrationRunner.ts'),
    'utf8'
  );
  const backupSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/backup.ts'), 'utf8');

  check(
    `Dexie v${SCHEMA_FIXTURE.dexieVersion}, CURRENT_SYNC_SCHEMA_VERSION=${SCHEMA_FIXTURE.syncSchemaVersion}, bảng đồng bộ có inquiries (${SCHEMA_FIXTURE.syncedTables.length} bảng)`,
    dbSrc.includes('this.version(16).stores({') &&
      dbSrc.includes("'inquiries'") &&
      CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion &&
      SCHEMA_FIXTURE.dexieVersion === 16 &&
      SCHEMA_FIXTURE.syncSchemaVersion >= 7 &&
      SCHEMA_FIXTURE.syncedTables.includes('inquiries')
  );
  check(
    'Có tự sao lưu JSON 1 lần trước khi nâng lên Dexie v16 (stage6e1BackedUpAt) & backup/restore hỗ trợ inquiries',
    runnerSrc.includes('stage6e1BackedUpAt') &&
      runnerSrc.includes('migrateLegacyInquiryJobsInDb') &&
      backupSrc.includes('version: 16') &&
      backupSrc.includes('inquiries:')
  );
}

console.log('\n=== 2. LỊCH NHẮC 7/7/7, CHỈNH MỐC CÀI ĐẶT, KHÁCH ĐÃ TRẢ LỜI, TỰ CHUYỂN & ĐƯA LẠI ===');
{
  const inq = buildNewInquiry({
    id: 'inq-1',
    customerName: 'Chị Lan',
    zaloName: 'Lan Rivana',
    phone: '0909 123 456',
    interestType: 'may_moi',
    machineProductId: 'mp-karofi-u95',
    interestLabel: 'Karofi KAQ-U95',
    quotedPrice: 5_200_000,
    sourceKind: 'nhom_dang_bai',
    sourceGroupId: 'grp-rivana',
    sourceGroupName: 'Cư dân Rivana',
    areaOrBuilding: 'Rivana',
    unitCodeHint: 'A1-1205',
    lastContactDate: '2026-12-01',
    settings: DEFAULT_SETTINGS,
    nowISO: '2026-12-01T08:00:00Z',
  });

  // Ngày 6 (2026-12-07): chưa tới hạn nhắc 1
  const evDay6 = evaluateInquiryEffectiveState(inq, '2026-12-07', DEFAULT_SETTINGS);
  // Ngày 7 (2026-12-08): đúng hạn nhắc 1
  const evDay7 = evaluateInquiryEffectiveState(inq, '2026-12-08', DEFAULT_SETTINGS);
  check(
    'Nhắc 1 đúng sau 7 ngày kể từ lần liên hệ cuối (ngày 6 chưa đến hạn, ngày 7 đến hạn nhắc 1)',
    !evDay6.isDueToday &&
      evDay6.computedNextDate === '2026-12-08' &&
      evDay7.isDueToday &&
      evDay7.nextRemindStep === 1,
    `d6=${evDay6.isDueToday}, d7=${evDay7.isDueToday}, step=${evDay7.nextRemindStep}`
  );

  // Ghi nhận Đã nhắc 1 vào 2026-12-08 -> hẹn nhắc 2 vào 2026-12-15 (+7 ngày)
  const afterR1 = applyInquiryReminded(inq, '2026-12-08', DEFAULT_SETTINGS, '2026-12-08T09:00:00Z');
  const evR1Day6 = evaluateInquiryEffectiveState(afterR1, '2026-12-14', DEFAULT_SETTINGS);
  const evR1Day7 = evaluateInquiryEffectiveState(afterR1, '2026-12-15', DEFAULT_SETTINGS);
  check(
    'Sau Đã nhắc 1 -> ẩn 6 ngày, đúng +7 ngày (15/12) đến hạn nhắc 2',
    afterR1.status === 'da_nhac_1' &&
      afterR1.remindCount === 1 &&
      !evR1Day6.isDueToday &&
      evR1Day7.isDueToday &&
      evR1Day7.nextRemindStep === 2
  );

  // Ghi nhận Đã nhắc 2 vào 2026-12-15 -> ngày 21/12 vẫn chờ; ngày 22/12 (+7 ngày) tự chuyển Không tiềm năng (KHÔNG xóa!)
  const afterR2 = applyInquiryReminded(afterR1, '2026-12-15', DEFAULT_SETTINGS, '2026-12-15T09:00:00Z');
  const evR2Day6 = evaluateInquiryEffectiveState(afterR2, '2026-12-21', DEFAULT_SETTINGS);
  const evR2Day7 = evaluateInquiryEffectiveState(afterR2, '2026-12-22', DEFAULT_SETTINGS);
  const autoClosed = applyInquiryAutoClose(afterR2, '2026-12-22', '2026-12-22T08:00:00Z');
  check(
    'Sau Đã nhắc 2 thêm 7 ngày không phản hồi -> tự chuyển Không tiềm năng (ẩn khỏi nhắc, KHÔNG xóa)',
    afterR2.status === 'da_nhac_2' &&
      afterR2.remindCount === 2 &&
      !evR2Day6.shouldAutoClose &&
      evR2Day6.effectiveStatus === 'da_nhac_2' &&
      evR2Day7.shouldAutoClose &&
      evR2Day7.effectiveStatus === 'khong_tiem_nang' &&
      !evR2Day7.isDueToday &&
      autoClosed.status === 'khong_tiem_nang' &&
      !autoClosed.deleted
  );

  // Đưa lại vào danh sách từ Không tiềm năng
  const reopened = applyInquiryReopen(autoClosed, '2026-12-25', DEFAULT_SETTINGS, '2026-12-25T10:00:00Z');
  check(
    'Nút "Đưa lại vào danh sách" khôi phục về Mới hỏi, remindCount=0, lịch nhắc mới +7 ngày',
    reopened.status === 'moi_hoi' &&
      reopened.remindCount === 0 &&
      reopened.lastContactDate === '2026-12-25' &&
      reopened.nextFollowUpDate === '2027-01-01'
  );

  // Nút 1 chạm "Khách đã trả lời" khi đang Đã nhắc 2 -> đặt lại từ hôm nay, remindCount về 0
  const replied = applyInquiryCustomerReplied(afterR2, '2026-12-18', DEFAULT_SETTINGS, '2026-12-18T11:00:00Z');
  check(
    'Nút "Khách đã trả lời" đặt lại lịch từ hôm nay, status=moi_hoi, remindCount=0, nextFollowUpDate=+7 ngày',
    replied.status === 'moi_hoi' &&
      replied.remindCount === 0 &&
      replied.lastContactDate === '2026-12-18' &&
      replied.nextFollowUpDate === '2026-12-25' &&
      replied.repliedCount === 1
  );

  // Chỉnh 3 mốc trong Cài đặt (3 / 5 / 4 ngày)
  const customSettings = {
    ...DEFAULT_SETTINGS,
    inquiryFollowUp1Days: 3,
    inquiryFollowUp2Days: 5,
    inquiryAutoCloseDays: 4,
  };
  const evCustom1 = evaluateInquiryEffectiveState(inq, '2026-12-04', customSettings);
  const r1Custom = applyInquiryReminded(inq, '2026-12-04', customSettings);
  const r2Custom = applyInquiryReminded(r1Custom, '2026-12-09', customSettings);
  const evCustomClose = evaluateInquiryEffectiveState(r2Custom, '2026-12-13', customSettings);
  check(
    '3 mốc nhắc (3/5/4 ngày) chỉnh được trong Cài đặt và áp dụng đúng ngay',
    evCustom1.isDueToday &&
      r1Custom.nextFollowUpDate === '2026-12-09' &&
      r2Custom.nextFollowUpDate === '2026-12-13' &&
      evCustomClose.shouldAutoClose
  );
}

console.log('\n=== 3. SOẠN TIN OFFLINE THEO GIÁ APP, CHỐNG TRÙNG SĐT, CHỐT / TỪ CHỐI ===');
{
  const prod = {
    id: 'mp-karofi-u95',
    brand: 'Karofi',
    model: 'KAQ-U95',
    machineType: 'ro_de_gam',
    listPrice: 6_500_000,
    dealerPrice: 4_100_000,
    sellingPrice: 5_400_000, // Giá app mới nhất khác quotedPrice cũ -> tin nhắc dùng giá app!
    status: 'dang_ban',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const inq = buildNewInquiry({
    id: 'inq-msg',
    customerName: 'Anh Tuấn',
    phone: '0912345678',
    interestType: 'may_moi',
    machineProductId: prod.id,
    interestLabel: 'Karofi KAQ-U95',
    quotedPrice: 5_200_000,
    sourceKind: 'nhom_dang_bai',
    sourceGroupId: 'grp-1',
    sourceGroupName: 'Cư dân Opal',
    areaOrBuilding: 'Opal Skyline',
    unitCodeHint: 'B.08.12',
    lastContactDate: '2026-12-01',
    settings: DEFAULT_SETTINGS,
  });

  const msg1 = composeInquiryReminderMessage({
    inquiry: inq,
    machineProducts: [prod],
    packages: DEFAULT_PACKAGES,
    step: 1,
  });
  const msg2 = composeInquiryReminderMessage({
    inquiry: { ...inq, status: 'da_nhac_1', remindCount: 1 },
    machineProducts: [prod],
    packages: DEFAULT_PACKAGES,
    step: 2,
  });
  check(
    'Mẫu tin offline lần 1 nhắc tên máy + đúng giá app (5.400.000đ); lần 2 nhẹ nhàng, không ép',
    msg1.includes('Karofi KAQ-U95') &&
      msg1.includes('5.400.000đ') &&
      !msg1.includes('4.100.000đ') &&
      msg2.includes('Karofi KAQ-U95') &&
      msg2.includes('không sao'),
    `msg1="${msg1}" | msg2="${msg2}"`
  );

  // Chống trùng SĐT: (1) đã có trong sổ hỏi giá; (2) đã là khách căn X
  const existingApt = {
    id: 'apt-real-1',
    project: 'Rivana',
    unitCode: 'A2.23.08',
    normalizedUnitCode: 'A2.23.08',
    detailAddress: '',
    ownerContactId: 'ct-real-1',
    occupancyHistory: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const existingCt = {
    id: 'ct-real-1',
    name: 'Chị Trúc',
    phone: '0983700089',
    role: 'chu_nha',
    source: 'zalo_tu_nhan',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const dupInq = checkInquiryPhoneDuplicate({
    phone: '+84 912 345 678',
    inquiries: [inq],
    contacts: [existingCt],
    apartments: [existingApt],
  });
  const dupCust = checkInquiryPhoneDuplicate({
    phone: '0983.700.089',
    inquiries: [inq],
    contacts: [existingCt],
    apartments: [existingApt],
  });
  check(
    'Chống trùng SĐT: SĐT trong sổ trả về bản cũ; SĐT khách thật báo "SĐT này là khách căn A2.23.08"',
    dupInq.kind === 'existing_inquiry' &&
      dupInq.inquiry.id === inq.id &&
      dupCust.kind === 'existing_customer' &&
      dupCust.message.includes('SĐT này là khách căn A2.23.08'),
    `dupInq=${dupInq.kind}, dupCust=${dupCust.kind === 'existing_customer' ? dupCust.message : dupCust.kind}`
  );

  // Chốt (khách mới giữ nguyên nguồn/nhóm 6D/giá app; Chặng 7B.3 B2: khác dự án KHÔNG ghép nhầm, cùng dự án trả ứng viên xác nhận & giữ nguyên tên người hỏi giá)
  const convNew = buildConvertInquiryToJobPrefill({
    inquiry: inq,
    apartments: [existingApt],
    contacts: [existingCt],
    machineProducts: [prod],
  });
  const convDupUnitSameProj = buildConvertInquiryToJobPrefill({
    inquiry: {
      ...inq,
      id: 'inq-dup-unit',
      phone: undefined,
      phoneNormalized: undefined,
      areaOrBuilding: 'Rivana',
      unitCodeHint: 'a2 2308',
    },
    apartments: [existingApt],
    contacts: [existingCt],
    machineProducts: [prod],
  });
  const convDupUnitDiffProj = buildConvertInquiryToJobPrefill({
    inquiry: {
      ...inq,
      id: 'inq-dup-unit-diff-proj',
      phone: undefined,
      phoneNormalized: undefined,
      areaOrBuilding: 'Opal Skyline',
      unitCodeHint: 'a2 2308',
    },
    apartments: [existingApt],
    contacts: [existingCt],
    machineProducts: [prod],
  });
  const convertedRec = applyInquiryConverted(
    inq,
    { apartmentId: 'apt-new-1', contactId: 'ct-new-1', jobId: 'job-new-1' },
    '2026-12-16'
  );
  const rejectedRec = applyInquiryRejected(inq, 'gia_cao', 'Thích dòng rẻ hơn', '2026-12-16');
  check(
    'Chốt giữ đúng nguồn nhóm 6D, máy bán, giá app & kiểm tra trùng mã căn theo dự án; Từ chối lưu đúng lý do',
    !convNew.existingApartment &&
      convNew.prefill.soldMachineProductId === prod.id &&
      convNew.prefill.collectedAmount === 5_400_000 &&
      convNew.prefill.newSourceGroupId === 'grp-1' &&
      convNew.prefill.newSourceGroupName === 'Cư dân Opal' &&
      !convDupUnitDiffProj.existingApartment &&
      !convDupUnitDiffProj.unitConflictCandidate &&
      convDupUnitSameProj.unitConflictCandidate?.apartment.id === existingApt.id &&
      convDupUnitSameProj.prefill.newCustomerName === inq.customerName &&
      Boolean(convDupUnitSameProj.duplicateUnitWarning) &&
      convertedRec.status === 'da_chot' &&
      convertedRec.convertedJobId === 'job-new-1' &&
      rejectedRec.status === 'tu_choi' &&
      rejectedRec.rejectReason === 'gia_cao'
  );
}

console.log('\n=== 4. CHUYỂN DỮ LIỆU CŨ TRÊN EXCEL THẬT (128 VIỆC) — KHÔNG XÓA/SỬA JOBS ===');
{
  const jobsSnapshotBefore = JSON.stringify(realData.jobs);
  const mig = buildLegacyJobInquiryMigration({
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    referrers: realData.referrers,
    existingInquiries: [],
    todayISO: '2026-12-16',
    settings: DEFAULT_SETTINGS,
  });
  const summaryReal = computeInquirySummary({
    inquiries: mig.created,
    todayISO: '2026-12-16',
    settings: DEFAULT_SETTINGS,
  });
  console.log('  [INFO] Chuyển dữ liệu Excel thật theo trạng thái gốc:', mig.countsBySourceStatus);
  console.log('  [INFO] Phân bổ trạng thái sau chuyển (mốc 2026-12-16):', mig.countsByTargetStatus);
  console.log(
    `  [INFO] Số khách hỏi giá đến hạn nhắc hôm nay sau chuyển: ${summaryReal.dueTodayCount} (đang theo dõi: ${summaryReal.activeCount}, Không tiềm năng: ${summaryReal.notPotential.length})`
  );

  // Chạy lại lần 2 -> không nhân đôi!
  const mig2 = buildLegacyJobInquiryMigration({
    jobs: realData.jobs,
    apartments: realData.apartments,
    contacts: realData.contacts,
    referrers: realData.referrers,
    existingInquiries: mig.created,
    todayISO: '2026-12-16',
    settings: DEFAULT_SETTINGS,
  });

  // Kiểm thử hỗn hợp: 1 việc cũ 40 ngày -> Không tiềm năng; 1 việc mới 10 ngày -> Mới hỏi (đến hạn nhắc 1)
  const syntheticJobs = [
    {
      id: 'j-old-40d',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'doi_phan_hoi',
      contactDate: '2026-11-01',
      serviceTypes: ['tu_van'],
      items: [],
      quotedPrice: 5_000_000,
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    },
    {
      id: 'j-fresh-10d',
      apartmentId: 'a2',
      contactId: 'c2',
      status: 'da_bao_gia',
      contactDate: '2026-12-06',
      serviceTypes: ['thay_loi'],
      items: [],
      quotedPrice: 300_000,
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-06T00:00:00Z',
      updatedAt: '2026-12-06T00:00:00Z',
    },
    {
      id: 'j-noreply-5d',
      apartmentId: 'a3',
      contactId: 'c3',
      status: 'khong_phan_hoi',
      contactDate: '2026-12-11',
      serviceTypes: ['thay_loi'],
      items: [],
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    },
  ];
  const migMixed = buildLegacyJobInquiryMigration({
    jobs: syntheticJobs,
    apartments: [],
    contacts: [],
    existingInquiries: [],
    todayISO: '2026-12-16',
    settings: DEFAULT_SETTINGS,
  });
  const byJobId = new Map(migMixed.created.map((i) => [i.sourceJobId, i]));

  check(
    'Chuyển dữ liệu Excel thật (32 việc hỏi giá) giữ nguyên 100% mảng jobs, chạy lại không nhân đôi & khách cũ >30 ngày không đổ vào nhắc hôm nay',
    JSON.stringify(realData.jobs) === jobsSnapshotBefore &&
      mig.created.length === 32 &&
      mig.countsBySourceStatus.moi_lien_he === 8 &&
      mig.countsBySourceStatus.da_bao_gia === 0 &&
      mig.countsBySourceStatus.doi_phan_hoi === 1 &&
      mig.countsBySourceStatus.khong_phan_hoi === 23 &&
      summaryReal.dueTodayCount === 0 &&
      mig.countsByTargetStatus.khong_tiem_nang === 32 &&
      mig2.created.length === 0 &&
      mig2.skippedAlreadyMigrated === 32 &&
      byJobId.get('j-old-40d')?.status === 'khong_tiem_nang' &&
      byJobId.get('j-fresh-10d')?.status === 'moi_hoi' &&
      byJobId.get('j-noreply-5d')?.status === 'khong_tiem_nang',
    `created=${mig.created.length}, dueToday=${summaryReal.dueTodayCount}`
  );
}

console.log('\n=== 5. GIỚI HẠN TIN/NGÀY, ĐỒNG BỘ 2 MÁY CHỐNG TRÙNG, XUẤT EXCEL & RIÊNG TƯ 6D ===');
{
  // Tính vào giới hạn tin/ngày chung 2 máy
  const dateISO = '2026-12-16';
  const rowA1 = buildUpdatedDeviceBatchCountRow({
    dateISO,
    deviceId: 'phone-A',
    delta: 1,
    nowISO: '2026-12-16T08:00:00Z',
  });
  const rowB1 = buildUpdatedDeviceBatchCountRow({
    dateISO,
    deviceId: 'phone-B',
    delta: 1,
    nowISO: '2026-12-16T08:05:00Z',
  });
  const batchStatus = computeDailyBatchSendStatus({
    counts: [rowA1, rowB1],
    dateISO,
    limit: 20,
  });
  check(
    'Gửi tin nhắc hỏi giá ghi đúng vào bộ đếm tin/ngày chung 2 máy (2/20)',
    rowA1.id === getDailyBatchCountRowId(dateISO, 'phone-A') &&
      batchStatus.usedToday === 2 &&
      batchStatus.remainingToday === 18
  );

  // Đồng bộ 2 máy: cả Máy A & Máy B cùng tạo offline 1 khách hỏi giá cùng SĐT -> gộp chống trùng còn 1, hội tụ 0 vòng lặp!
  const emptyTables = {
    apartments: [],
    machines: [],
    contacts: [],
    jobs: [],
    jobPhotos: [],
    materials: [],
    packages: [],
    referrers: [],
    templates: [],
    notebook: [],
    inventory: [],
    stockMovements: [],
    reminderCycles: [],
    mergeCandidates: [],
    inquiries: [],
  };
  const inqA = buildNewInquiry({
    id: 'inq-phone-a',
    customerName: 'Anh Khoa',
    phone: '0908777666',
    interestType: 'may_moi',
    interestLabel: 'Karofi U95',
    quotedPrice: 5_200_000,
    sourceKind: 'nhom_dang_bai',
    lastContactDate: '2026-12-10',
    deviceId: 'phone-A',
    nowISO: '2026-12-10T09:00:00Z',
  });
  const inqB = applyInquiryReminded(
    buildNewInquiry({
      id: 'inq-phone-b',
      customerName: 'Anh Khoa',
      phone: '0908777666',
      interestType: 'may_moi',
      interestLabel: 'Karofi U95',
      quotedPrice: 5_200_000,
      sourceKind: 'nhom_dang_bai',
      lastContactDate: '2026-12-10',
      deviceId: 'phone-B',
      nowISO: '2026-12-10T09:05:00Z',
    }),
    '2026-12-17',
    DEFAULT_SETTINGS,
    '2026-12-17T08:00:00Z'
  );
  const settingsA = {
    ...DEFAULT_SETTINGS,
    deviceId: 'phone-A',
    inquiryFollowUp1Days: 5,
    inquiryFollowUp2Days: 6,
    inquiryAutoCloseDays: 8,
    sharedSettingsUpdatedAt: '2026-12-16T01:00:00Z',
    sharedSettingsDeviceId: 'phone-A',
  };
  const settingsB = {
    ...DEFAULT_SETTINGS,
    deviceId: 'phone-B',
    sharedSettingsUpdatedAt: '2026-12-01T00:00:00Z',
    sharedSettingsDeviceId: 'phone-B',
  };
  const snapA = buildDeviceSnapshot({
    deviceId: 'phone-A',
    deviceName: 'S20 FE',
    dataset: { ...emptyTables, inquiries: [inqA] },
    settings: settingsA,
    exportedAt: '2026-12-17T08:01:00Z',
  });
  const snapB = buildDeviceSnapshot({
    deviceId: 'phone-B',
    deviceName: 'May 2',
    dataset: { ...emptyTables, inquiries: [inqB] },
    settings: settingsB,
    exportedAt: '2026-12-17T08:02:00Z',
  });

  const mergedOnA = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables, inquiries: [inqA] },
    localSettings: settingsA,
    localDeviceName: 'S20 FE',
    remoteSnapshots: [snapB],
  });
  const mergedOnB = mergeAllRemoteSnapshots({
    localDataset: { ...emptyTables, inquiries: [inqB] },
    localSettings: settingsB,
    localDeviceName: 'May 2',
    remoteSnapshots: [snapA],
  });
  const activeOnA = (mergedOnA.mergedDataset.inquiries ?? []).filter((x) => !x.deleted);
  const activeOnB = (mergedOnB.mergedDataset.inquiries ?? []).filter((x) => !x.deleted);

  check(
    'Đồng bộ 2 máy: 2 máy offline nhập trùng SĐT hội tụ còn 1 bản ghi thắng (Đã nhắc 1) & đồng bộ 3 mốc cài đặt 5/6/8',
    activeOnA.length === 1 &&
      activeOnB.length === 1 &&
      activeOnA[0].id === 'inq-phone-b' &&
      activeOnB[0].id === 'inq-phone-b' &&
      mergedOnB.mergedSettings.inquiryFollowUp1Days === 5 &&
      mergedOnB.mergedSettings.inquiryFollowUp2Days === 6 &&
      mergedOnB.mergedSettings.inquiryAutoCloseDays === 8,
    `activeA=${activeOnA.length}, activeB=${activeOnB.length}, daysB=${mergedOnB.mergedSettings.inquiryFollowUp1Days}`
  );

  // Riêng tư với Chặng 6D: socialPostAi / socialPostAiPure / socialCardRenderer tuyệt đối KHÔNG đọc bảng inquiries
  const socialAiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ai/socialPostAi.ts'), 'utf8');
  const socialPureSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/ai/socialPostAiPure.ts'),
    'utf8'
  );
  const socialCardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/socialCardRenderer.ts'),
    'utf8'
  );
  check(
    'SĐT/tên khách hỏi giá TUYỆT ĐỐI không được đưa vào bài đăng nhóm, thẻ quảng cáo hay prompt AI 6D',
    !socialAiSrc.includes('inquiries') &&
      !socialPureSrc.includes('inquiries') &&
      !socialCardSrc.includes('inquiries')
  );

  // Xuất Excel toàn bộ có sheet "Khách hỏi giá" khớp fixture
  const wbFull = buildFullExportWorkbook({
    apartments: [],
    contacts: [],
    machines: [],
    jobs: [],
    referrers: [],
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    templates: DEFAULT_TEMPLATES,
    notebook: [],
    inquiries: [inqB],
    todayISO: '2026-12-16',
  });
  const inqSheet = XLSX.utils.sheet_to_json(wbFull.Sheets['Khách hỏi giá'], { header: 1 });
  check(
    `Xuất Excel toàn bộ đủ ${SCHEMA_FIXTURE.excelFullSheets.length} sheet gồm "Khách hỏi giá" & xuất đúng dữ liệu`,
    JSON.stringify(wbFull.SheetNames) === JSON.stringify(SCHEMA_FIXTURE.excelFullSheets) &&
      inqSheet.length === 2 &&
      String(inqSheet[1][1]).includes('Anh Khoa')
  );
}

console.log('\n=== 6. MỘT NƠI TÍNH: KHÔNG ĐẾM LỆCH GIỮA BẢN TIN SÁNG / NHẮC CHĂM SÓC / HÔM NAY ===');
{
  const today = '2026-12-16';
  const mixedInquiries = [
    // 1. Mới hỏi ngày 08/12 (8 ngày >= 7) -> ĐẾN HẠN nhắc 1
    buildNewInquiry({
      id: 'inq-due-1',
      customerName: 'Khách A',
      interestType: 'may_moi',
      interestLabel: 'Karofi U95',
      quotedPrice: 5_200_000,
      sourceKind: 'khac',
      lastContactDate: '2026-12-08',
      settings: DEFAULT_SETTINGS,
    }),
    // 2. Đã nhắc 1 ngày 09/12 (7 ngày >= 7) -> ĐẾN HẠN nhắc 2
    applyInquiryReminded(
      buildNewInquiry({
        id: 'inq-due-2',
        customerName: 'Khách B',
        interestType: 'thay_loi',
        interestLabel: 'Bộ 3 lõi thô',
        quotedPrice: 300_000,
        sourceKind: 'khac',
        lastContactDate: '2026-12-01',
        settings: DEFAULT_SETTINGS,
      }),
      '2026-12-09',
      DEFAULT_SETTINGS
    ),
    // 3. Mới hỏi hôm qua (15/12) -> CHƯA đến hạn
    buildNewInquiry({
      id: 'inq-wait',
      customerName: 'Khách C',
      interestType: 'sua_chua',
      sourceKind: 'khac',
      lastContactDate: '2026-12-15',
      settings: DEFAULT_SETTINGS,
    }),
    // 4. Đã nhắc 2 ngày 08/12 (+8 ngày >= 7) -> tự chuyển Không tiềm năng (KHÔNG đến hạn)
    applyInquiryReminded(
      applyInquiryReminded(
        buildNewInquiry({
          id: 'inq-autoclose',
          customerName: 'Khách D',
          interestType: 'khac',
          sourceKind: 'khac',
          lastContactDate: '2026-11-20',
          settings: DEFAULT_SETTINGS,
        }),
        '2026-12-01',
        DEFAULT_SETTINGS
      ),
      '2026-12-08',
      DEFAULT_SETTINGS
    ),
  ];

  // Có thêm các việc legacy moi_lien_he / da_bao_gia / doi_phan_hoi trong bảng jobs -> KHÔNG được đếm trùng!
  const legacyJobs = [
    {
      id: 'j-leg-1',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'moi_lien_he',
      contactDate: '2026-12-10',
      serviceTypes: ['tu_van'],
      items: [],
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
    {
      id: 'j-leg-2',
      apartmentId: 'a1',
      contactId: 'c1',
      status: 'doi_phan_hoi',
      contactDate: '2025-11-10',
      serviceTypes: ['thay_loi'],
      items: [],
      collectedAmount: 0,
      totalCost: 0,
      totalRefPrice: 0,
      commissionAmount: 0,
      profit: 0,
      createdAt: '2025-11-10T00:00:00Z',
      updatedAt: '2025-11-10T00:00:00Z',
    },
  ];

  const dash = computeTodayDashboard({
    apartments: [],
    machines: [],
    contacts: [],
    jobs: legacyJobs,
    inquiries: mixedInquiries,
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
    today,
  });
  const briefing = computeMorningBriefing({
    todayISO: today,
    apartments: [],
    machines: [],
    contacts: [],
    jobs: legacyJobs,
    inquiries: mixedInquiries,
    materials: DEFAULT_MATERIALS,
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    settings: DEFAULT_SETTINGS,
  });
  const careItems = buildCareList({
    todayISO: today,
    apartments: [],
    machines: [],
    contacts: [],
    jobs: legacyJobs,
    inquiries: mixedInquiries,
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: DEFAULT_MATERIALS,
    settings: DEFAULT_SETTINGS,
  });
  const careQuoteItems = careItems.filter((c) => c.category === 'hoi_gia_chua_mua');

  check(
    'Bản tin sáng (2), Nhắc chăm sóc nhóm Hỏi giá chưa chốt (2) và Hôm nay dueInquiries (2) KHỚP 100% — không đếm trùng việc cũ',
    dash.dueInquiries.length === 2 &&
      dash.waitingFeedbackJobs.length === 0 &&
      briefing.needCallbackCount === 2 &&
      careQuoteItems.length === 2 &&
      careQuoteItems.every((c) => Boolean(c.inquiry)) &&
      JSON.stringify(dash.dueInquiries.map((x) => x.inquiry.id)) ===
        JSON.stringify(careQuoteItems.map((c) => c.inquiry.id)),
    `dash=${dash.dueInquiries.length}, waitingJobs=${dash.waitingFeedbackJobs.length}, briefing=${briefing.needCallbackCount}, care=${careQuoteItems.length}`
  );
}

console.log('\n=== 7. TÍCH HỢP GIAO DIỆN: NHẬP NHANH ≤15s, QUAY LẠI TỪ ZALO, AI 6A, TƯ VẤN MÁY, CHỐT ===');
{
  const todaySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TodayView.tsx'), 'utf8');
  const aptsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ApartmentsView.tsx'), 'utf8');
  const aiHubSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AiQuickHubModal.tsx'), 'utf8');
  const mcSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/MachineCatalogView.tsx'), 'utf8');
  const inqViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InquiriesView.tsx'), 'utf8');
  const inqFormSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InquiryQuickFormModal.tsx'), 'utf8');
  const qjfSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'), 'utf8');
  const jobPersistSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/jobPersistence.ts'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SettingsView.tsx'), 'utf8');

  check(
    'Có nút "+ Khách hỏi giá" ở Hôm nay & tab Căn hộ, AI 6A lưu Sổ hỏi giá & Tư vấn bán máy lưu báo giá vào sổ',
    todaySrc.includes('+ Khách hỏi giá') &&
      aptsSrc.includes('onQuickAddInquiry') &&
      aiHubSrc.includes('Lưu vào Sổ khách hỏi giá') &&
      mcSrc.includes('onQuickAddInquiry')
  );
  check(
    'Màn Khách hỏi giá & Hôm nay có nút 1 chạm "Khách đã trả lời" (kể cả khi quay lại từ Zalo), "Đưa lại vào danh sách", Chốt & Từ chối',
    inqViewSrc.includes('Khách đã trả lời') &&
      inqViewSrc.includes('visibilitychange') &&
      inqViewSrc.includes('Đưa lại vào danh sách') &&
      inqViewSrc.includes('Xác nhận Từ chối') &&
      todaySrc.includes('visibilitychange') &&
      todaySrc.includes('markInquiryRemindedInDb') &&
      inqFormSrc.includes('checkInquiryPhoneDuplicate') &&
      qjfSrc.includes('saveQuickJobAtomically') &&
      jobPersistSrc.includes('applyInquiryConverted') &&
      settingsSrc.includes('inquiryFollowUp1Days') &&
      settingsSrc.includes('inquiryAutoCloseDays')
  );
}

console.log(`\nKẾT QUẢ TEST 6E-1: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
