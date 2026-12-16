/**
 * Kiểm thử Chặng 7C-1 – Sắp xếp lại giao diện: Hôm nay & Thêm
 * Chạy: node scripts/test-stage7c1.mjs
 */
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
import { computeTodayDashboard, groupDueItemsByApartment } from '../src/utils/dueEngine.ts';
import { computeMorningBriefing } from '../src/utils/morningBriefingEngine.ts';
import { buildCareList } from '../src/utils/careListEngine.ts';
import {
  buildLegacyJobInquiryMigration,
  computeInquirySummary,
} from '../src/utils/inquiryEngine.ts';
import {
  getMachinesNeedingFunctionalCheck,
  getMachinesNeedingRoCheck,
} from '../src/utils/tdsEngine.ts';
import {
  buildTodaySummaryTiles,
  buildTodayWorkQueue,
} from '../src/utils/todayQueueEngine.ts';
import { CURRENT_SYNC_SCHEMA_VERSION } from '../src/utils/syncMerge.ts';
import { SCHEMA_FIXTURE } from './fixtures/schemaFixture.mjs';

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

const today = '2026-12-16';
const settings = { ...DEFAULT_SETTINGS };

console.log('\n=== 1. HÀNG ĐỢI "VIỆC CẦN LÀM HÔM NAY": 1 THẺ/CĂN, 1 THẺ/KHÁCH, TỐI ĐA 10 ===');
{
  const apartments = [];
  const machines = [];
  const contacts = [];
  const jobs = [];

  // Tạo 12 căn hộ quá hạn / đến hạn để kiểm giới hạn hiển thị tối đa 10
  for (let i = 1; i <= 12; i += 1) {
    const aptId = `apt-${i}`;
    const mId = `m-${i}`;
    const cId = `c-${i}`;
    apartments.push({
      id: aptId,
      project: 'Rivana',
      unitCode: `A1.0${i}.01`,
      normalizedUnitCode: `A1.${String(i).padStart(2, '0')}.01`,
      currentTenantContactId: i === 1 ? cId : undefined,
      ownerContactId: i === 1 ? 'owner-1' : cId,
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
    machines.push({
      id: mId,
      apartmentId: aptId,
      brand: 'Karofi',
      model: 'E8RO',
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
    contacts.push({
      id: cId,
      name: `Khách ${i}`,
      phone: `09010000${String(i).padStart(2, '0')}`,
      role: i === 1 ? 'khach_thue' : 'chu_nha',
      source: 'khac',
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
    // Việc cũ ~10 tháng trước -> lõi thô quá hạn (~1 tháng), riêng căn 1 vừa quá hạn cả RO + CN + có TDS RO lỗi + TDS khoáng lỗi
    jobs.push({
      id: `job-${i}`,
      apartmentId: aptId,
      machineId: mId,
      contactId: cId,
      serviceTypes: ['thay_loi'],
      items: [],
      totalCost: 0,
      totalRefPrice: 300000,
      collectedAmount: 300000,
      commissionAmount: 0,
      profit: 300000,
      status: 'da_xong',
      executionDate: i === 1 ? '2024-06-01' : '2026-02-01',
      contactDate: i === 1 ? '2024-06-01' : '2026-02-01',
      coreGroupsReplaced: i === 1 ? ['loi_tho', 'cum_chuc_nang', 'loi_ro'] : ['loi_tho'],
      tdsFeed: i === 1 ? 180 : undefined,
      tdsAfterRo: i === 1 ? 75 : undefined,
      tdsAfterFunctional: i === 1 ? 4 : undefined,
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
  }
  // Thêm chủ nhà cho căn 1
  contacts.push({
    id: 'owner-1',
    name: 'Chủ căn 1',
    phone: '0988888801',
    role: 'chu_nha',
    source: 'khac',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  });
  // Thêm 1 căn quá hạn > 12 tháng (phải vào Lâu không liên lạc, KHÔNG lọt vào hàng đợi)
  apartments.push({
    id: 'apt-long',
    project: 'Rivana',
    unitCode: 'B2.01.01',
    normalizedUnitCode: 'B2.01.01',
    ownerContactId: 'c-long',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
  });
  machines.push({
    id: 'm-long',
    apartmentId: 'apt-long',
    brand: 'Karofi',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
  });
  contacts.push({
    id: 'c-long',
    name: 'Khách lâu năm',
    phone: '0909999999',
    role: 'chu_nha',
    source: 'khac',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2023-01-01T00:00:00Z',
  });
  jobs.push({
    id: 'job-long',
    apartmentId: 'apt-long',
    machineId: 'm-long',
    contactId: 'c-long',
    serviceTypes: ['thay_loi'],
    items: [],
    totalCost: 0,
    totalRefPrice: 300000,
    collectedAmount: 300000,
    commissionAmount: 0,
    profit: 300000,
    status: 'da_xong',
    executionDate: '2024-01-01',
    contactDate: '2024-01-01',
    coreGroupsReplaced: ['loi_tho'],
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  });

  // Thêm 2 khách hỏi giá đến hạn hôm nay
  const inquiries = [
    {
      id: 'inq-1',
      customerName: 'Anh Minh Hỏi Giá',
      phone: '0911111111',
      interestType: 'may_moi',
      interestLabel: 'Karofi KAQ-U95',
      quotedPrice: 5400000,
      sourceKind: 'nhom_dang_bai',
      status: 'moi_hoi',
      remindCount: 0,
      lastContactDate: '2026-12-09',
      nextFollowUpDate: '2026-12-16',
      createdAt: '2026-12-09T08:00:00Z',
      updatedAt: '2026-12-09T08:00:00Z',
    },
    {
      id: 'inq-2',
      customerName: 'Chị Lan Hỏi Lõi',
      phone: '0922222222',
      interestType: 'thay_loi',
      interestLabel: 'Thay 3 lõi thô',
      quotedPrice: 300000,
      sourceKind: 'khac',
      status: 'da_nhac_1',
      remindCount: 1,
      lastContactDate: '2026-12-01',
      lastRemindedAt: '2026-12-08',
      nextFollowUpDate: '2026-12-15',
      createdAt: '2026-12-01T08:00:00Z',
      updatedAt: '2026-12-08T08:00:00Z',
    },
  ];

  const dashboard = computeTodayDashboard({
    apartments,
    machines,
    contacts,
    jobs,
    inquiries,
    reminderCycles: [],
    settings,
    today,
  });
  const roAlerts = getMachinesNeedingRoCheck({ machines, apartments, contacts, jobs, settings });
  const functionalLowAlerts = getMachinesNeedingFunctionalCheck({
    machines,
    apartments,
    contacts,
    jobs,
    settings,
  });

  const queue = buildTodayWorkQueue({
    dashboard,
    roAlerts,
    functionalLowAlerts,
    limit: 10,
  });

  const aptIdsInQueue = queue.allItems
    .filter((i) => i.kind === 'apartment')
    .map((i) => i.apartmentId);
  const uniqueAptIds = new Set(aptIdsInQueue);
  const apt1Card = queue.allItems.find((i) => i.kind === 'apartment' && i.apartmentId === 'apt-1');
  const aptLongInQueue = queue.allItems.some(
    (i) => i.kind === 'apartment' && i.apartmentId === 'apt-long'
  );

  check(
    'Hàng đợi gộp đúng 1 thẻ/căn (không lặp căn 1 dù có lõi quá hạn + LH chủ nhà + TDS RO + TDS khoáng)',
    aptIdsInQueue.length === uniqueAptIds.size &&
      Boolean(apt1Card) &&
      Boolean(apt1Card?.tdsRoAlert) &&
      Boolean(apt1Card?.tdsFunctionalAlert),
    `aptIds=${aptIdsInQueue.length}, unique=${uniqueAptIds.size}`
  );
  check(
    'Căn quá hạn > 12 tháng (Lâu không liên lạc) KHÔNG lọt vào hàng đợi Việc cần làm hôm nay',
    !aptLongInQueue && dashboard.longOverdueItems.some((d) => d.apartmentId === 'apt-long'),
    `aptLongInQueue=${aptLongInQueue}, longOverdue=${dashboard.longOverdueItems.length}`
  );
  check(
    'Hiển thị tối đa 10 mục trong visibleItems + đếm đúng totalCount và remainingCount',
    queue.visibleItems.length === 10 &&
      queue.totalCount === 14 &&
      queue.remainingCount === 4 &&
      queue.inquiryCount === 2,
    `visible=${queue.visibleItems.length}, total=${queue.totalCount}, rem=${queue.remainingCount}`
  );

  // Kiểm 6 ô lưới khớp 100% với Bản tin sáng / Nhắc chăm sóc / Sổ khách hỏi giá
  const briefing = computeMorningBriefing({
    todayISO: today,
    apartments,
    machines,
    contacts,
    jobs,
    inquiries,
    materials: [],
    packages: DEFAULT_PACKAGES,
    stockMovements: [],
    stockAudits: [],
    inventory: [],
    referrers: [],
    reminderCycles: [],
    aiPeriodicRuns: [],
    settings,
  });
  const careList = buildCareList({
    todayISO: today,
    apartments,
    machines,
    contacts,
    jobs,
    inquiries,
    machineProducts: [],
    reminderCycles: [],
    templates: DEFAULT_TEMPLATES,
    packages: DEFAULT_PACKAGES,
    materials: [],
    settings,
  });
  const inqSummary = computeInquirySummary({ inquiries, todayISO: today, settings });
  const tiles = buildTodaySummaryTiles({
    briefing,
    socialPendingGroupsCount: 3,
    socialEnabledGroupsCount: 5,
  });
  const tileMap = Object.fromEntries(tiles.map((t) => [t.key, t]));
  const careInqCount = careList.filter((c) => c.category === 'hoi_gia_chua_mua').length;

  check(
    'Lưới có đúng 6 ô (Đến hạn, Chưa thu, Kho thiếu, Cảnh báo máy, Khách hỏi giá, Đăng bài)',
    tiles.length === 6 &&
      tileMap.due.label === 'Đến hạn' &&
      tileMap.unpaid.label === 'Chưa thu' &&
      tileMap.inventory.label === 'Kho thiếu' &&
      tileMap.machine_alert.label === 'Cảnh báo máy' &&
      tileMap.inquiries.label === 'Khách hỏi giá' &&
      tileMap.social.label === 'Đăng bài'
  );
  check(
    'Số liệu 6 ô lưới khớp 100% Bản tin sáng, Nhắc chăm sóc & Sổ khách hỏi giá (không đếm lệch)',
    tileMap.due.count === briefing.dueCoreMachinesCount &&
      tileMap.unpaid.count === briefing.unpaidCount &&
      tileMap.inventory.count === briefing.lowStockCount &&
      tileMap.machine_alert.count === briefing.roCheckCount + briefing.functionalLowCount &&
      tileMap.inquiries.count === briefing.needCallbackCount &&
      tileMap.inquiries.count === inqSummary.dueTodayCount &&
      tileMap.inquiries.count === careInqCount &&
      tileMap.inquiries.count === dashboard.dueInquiries.length &&
      tileMap.social.count === 3,
    `due=${tileMap.due.count}/${briefing.dueCoreMachinesCount}, inq=${tileMap.inquiries.count}/${inqSummary.dueTodayCount}/${careInqCount}`
  );
}

console.log('\n=== 2. SỐ LIỆU TRƯỚC / SAU TRÊN DỮ LIỆU EXCEL THẬT (128 VIỆC / 122 CĂN) ===');
{
  const xlsxPath = path.resolve(
    process.cwd(),
    'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx'
  );
  if (fs.existsSync(xlsxPath)) {
    const wbExcel = XLSX.read(fs.readFileSync(xlsxPath), { type: 'buffer' });
    const parsed = parseExcelWorkbook(wbExcel, DEFAULT_MATERIALS);
    const migration = buildLegacyJobInquiryMigration({
      jobs: parsed.jobs,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      referrers: parsed.referrers,
      existingInquiries: [],
      todayISO: today,
      settings,
    });
    const dashboard = computeTodayDashboard({
      apartments: parsed.apartments,
      machines: parsed.machines,
      contacts: parsed.contacts,
      jobs: parsed.jobs,
      inquiries: migration.created,
      reminderCycles: [],
      settings,
      today,
    });
    const roAlerts = getMachinesNeedingRoCheck({
      machines: parsed.machines,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      jobs: parsed.jobs,
      settings,
    });
    const functionalLowAlerts = getMachinesNeedingFunctionalCheck({
      machines: parsed.machines,
      apartments: parsed.apartments,
      contacts: parsed.contacts,
      jobs: parsed.jobs,
      settings,
    });
    const briefing = computeMorningBriefing({
      todayISO: today,
      apartments: parsed.apartments,
      machines: parsed.machines,
      contacts: parsed.contacts,
      jobs: parsed.jobs,
      inquiries: migration.created,
      materials: [...DEFAULT_MATERIALS, ...(parsed.newMaterials ?? [])],
      packages: DEFAULT_PACKAGES,
      stockMovements: [],
      stockAudits: [],
      inventory: [],
      referrers: parsed.referrers,
      reminderCycles: [],
      aiPeriodicRuns: [],
      settings,
    });
    const queue = buildTodayWorkQueue({
      dashboard,
      roAlerts,
      functionalLowAlerts,
      limit: 10,
    });
    const tiles = buildTodaySummaryTiles({
      briefing,
      socialPendingGroupsCount: 0,
      socialEnabledGroupsCount: 0,
    });

    const beforeGroupedOverdue = groupDueItemsByApartment(dashboard.overdueItems).length;
    const beforeGroupedDue7 = groupDueItemsByApartment(dashboard.due7Items).length;
    const beforeGroupedDue30 = groupDueItemsByApartment(dashboard.due30Items).length;
    const beforeGroupedOwner = groupDueItemsByApartment(dashboard.needOwnerContactItems).length;
    const beforeSeparateCardsTotal =
      beforeGroupedOverdue +
      beforeGroupedDue7 +
      beforeGroupedDue30 +
      beforeGroupedOwner +
      dashboard.dueInquiries.length +
      roAlerts.length +
      functionalLowAlerts.length;

    console.log(
      `  [INFO] Excel thật (${parsed.jobs.length} việc / ${parsed.apartments.length} căn, mốc ${today}):`
    );
    console.log(
      `  [INFO]   TRƯỚC (các danh sách tách rời): Quá hạn=${beforeGroupedOverdue}, 7 ngày=${beforeGroupedDue7}, 30 ngày=${beforeGroupedDue30}, LH Chủ nhà=${beforeGroupedOwner}, Hỏi giá=${dashboard.dueInquiries.length}, TDS RO=${roAlerts.length}, TDS khoáng=${functionalLowAlerts.length} (tổng thẻ tách rời=${beforeSeparateCardsTotal})`
    );
    console.log(
      `  [INFO]   SAU (1 hàng đợi gộp 1 thẻ/căn): Tổng hàng đợi=${queue.totalCount} (${queue.apartmentCount} căn + ${queue.inquiryCount} hỏi giá), Hiển thị trên Hôm nay=${queue.visibleItems.length} (tối đa 10), Lâu không liên lạc=${groupDueItemsByApartment(dashboard.longOverdueItems).length}`
    );
    console.log(
      `  [INFO]   6 ô lưới: ${tiles.map((t) => `${t.label}=${t.count}`).join(' | ')}`
    );

    const aptIds = queue.allItems
      .filter((i) => i.kind === 'apartment')
      .map((i) => i.apartmentId);
    check(
      'Dữ liệu Excel thật: hàng đợi không trùng apartmentId và hiển thị <= 10 mục',
      aptIds.length === new Set(aptIds).size && queue.visibleItems.length <= 10
    );
  } else {
    console.log('  [INFO] Không có file Excel thật trong thư mục — bỏ qua mục thống kê Excel.');
  }
}

console.log('\n=== 3. KIỂM TRA ĐƯỜNG VÀO CHO MỌI TÍNH NĂNG / MÀN CŨ & NGUYÊN TẮC 7C-1 ===');
{
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const todaySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TodayView.tsx'), 'utf8');
  const briefingSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/MorningBriefingCard.tsx'),
    'utf8'
  );
  const settingsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
    'utf8'
  );
  const formSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/QuickJobForm.tsx'),
    'utf8'
  );
  const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/db/database.ts'), 'utf8');

  // Liệt kê tường minh TẤT CẢ màn / route / tính năng cũ phải còn >= 1 đường vào từ Hôm nay hoặc Thêm
  const requiredEntries = [
    { name: 'Lịch hẹn (ScheduleView)', ok: todaySrc.includes('onOpenSchedule') && appSrc.includes('<ScheduleView') },
    { name: 'Đồ cần mang (DailyPackingModal)', ok: todaySrc.includes('onOpenPackingList') && appSrc.includes('<DailyPackingModal') },
    { name: 'Chẩn đoán sự cố (TroubleshooterModal)', ok: todaySrc.includes('onOpenTroubleshooter') && appSrc.includes('<TroubleshooterModal') },
    { name: 'Hỏi Sổ tay AI (KnowledgeQaModal)', ok: todaySrc.includes('onOpenKnowledgeQa') && appSrc.includes('<KnowledgeQaModal') },
    { name: 'Trợ lý AI Nói/Chụp/Dán (AiQuickHubModal)', ok: todaySrc.includes("onOpenAiHub('voice')") && formSrc.includes("onOpenAiHub('voice')") && formSrc.includes("onOpenAiHub('label')") && formSrc.includes("onOpenAiHub('chat')") },
    { name: 'Nhắc chăm sóc lại (CareCenterModal)', ok: todaySrc.includes('onOpenCareList') && briefingSrc.includes('onOpenCareList') && appSrc.includes('<CareCenterModal') },
    { name: 'Nhắc hàng loạt (BatchReminderModal)', ok: todaySrc.includes('setShowBatchModal(true)') && todaySrc.includes('<BatchReminderModal') },
    { name: 'Đã dừng nhắc (StoppedModal)', ok: todaySrc.includes('setShowStoppedModal(true)') },
    { name: 'Lâu không liên lạc (7A.1)', ok: todaySrc.includes('Lâu không liên lạc') && todaySrc.includes('groupedLongOverdueItems') },
    { name: '+ Khách hỏi giá nhanh (InquiryQuickFormModal)', ok: todaySrc.includes('+ Khách hỏi giá') && appSrc.includes('<InquiryQuickFormModal') },
    { name: 'Chưa thu tiền (ReceivablesView)', ok: briefingSrc.includes('onOpenReceivables') && settingsSrc.includes('onOpenReceivables') && appSrc.includes('<ReceivablesView') },
    { name: 'Sổ khách hỏi giá (InquiriesView)', ok: briefingSrc.includes('onOpenInquiries') && settingsSrc.includes('onOpenInquiries') && appSrc.includes('<InquiriesView') },
    { name: 'Dữ liệu cần kiểm tra (ReviewCenterView)', ok: settingsSrc.includes('onOpenReview') && appSrc.includes('<ReviewCenterView') },
    { name: 'Nhập bù việc cũ (BackfillQueueView)', ok: settingsSrc.includes('onOpenBackfill') && appSrc.includes('<BackfillQueueView') },
    { name: 'Kho vật tư & Kiểm kho (InventoryView)', ok: briefingSrc.includes('onOpenInventory') && settingsSrc.includes('onOpenInventory') && appSrc.includes('<InventoryView') },
    { name: 'Bảng giá vật tư (CatalogManager materials)', ok: settingsSrc.includes("onOpenCatalog('materials')") && appSrc.includes('<CatalogManager') },
    { name: 'Gói giá mẫu (CatalogManager packages)', ok: settingsSrc.includes("onOpenCatalog('packages')") },
    { name: 'Máy bán và tư vấn (MachineCatalogView)', ok: settingsSrc.includes('onOpenMachineCatalog') && appSrc.includes('<MachineCatalogView') },
    { name: 'Người giới thiệu và hoa hồng (ReferrersView)', ok: settingsSrc.includes('onOpenReferrers') && appSrc.includes('<ReferrersView') },
    { name: 'Nhóm đăng bài (SocialGroupsView)', ok: briefingSrc.includes('onOpenSocialGroups') && settingsSrc.includes('onOpenSocialGroups') && appSrc.includes('<SocialGroupsView') },
    { name: 'Tin nhắn mẫu (TemplatesManagerView)', ok: settingsSrc.includes('onOpenTemplates') && appSrc.includes('<TemplatesManagerView') },
    { name: 'Sổ tay (NotebookView)', ok: settingsSrc.includes('onOpenNotebook') && appSrc.includes('<NotebookView') },
    { name: 'Trợ lý AI (AiSettingsView)', ok: settingsSrc.includes('onOpenAiSettings') && appSrc.includes('<AiSettingsView') },
    { name: 'Trang con Cài đặt (app_settings: Quy tắc, 7/7/7, VietQR, Zalo, Nâng cao)', ok: settingsSrc.includes("mode === 'hub'") && settingsSrc.includes('onOpenAppSettings') && settingsSrc.includes('Quy tắc &amp; Chu kỳ') && settingsSrc.includes('inquiryFollowUp1Days') && settingsSrc.includes('id="settings-bank-vietqr"') && settingsSrc.includes('id="settings-default-cores"') && appSrc.includes("moreSubView === 'app_settings'") },
    { name: 'Trang con Đồng bộ và sao lưu (sync_backup)', ok: settingsSrc.includes("mode === 'sync_backup'") && settingsSrc.includes('onOpenSyncBackup') && settingsSrc.includes('<GoogleSyncSection') && appSrc.includes("moreSubView === 'sync_backup'") && appSrc.includes("openMoreSubView('sync_backup')") },
    { name: 'Nhập từ Excel 1 lần (ExcelImportView)', ok: settingsSrc.includes('onOpenExcelImport') && todaySrc.includes('onOpenExcelImport') && appSrc.includes('<ExcelImportView') },
  ];

  const missingEntries = requiredEntries.filter((e) => !e.ok).map((e) => e.name);
  check(
    `MỌI tính năng/màn cũ (${requiredEntries.length}/${requiredEntries.length}) đều còn ít nhất 1 đường vào từ Hôm nay hoặc Thêm`,
    missingEntries.length === 0,
    `Thiếu: ${missingEntries.join(', ')}`
  );

  // Kiểm bỏ nút nổi Nói/Chụp/Dán trên TodayView
  const hasFloatingFab =
    todaySrc.includes('fixed bottom-20') || todaySrc.includes('Nói / Chụp / Dán</span>');
  check(
    'Nút nổi "Nói / Chụp / Dán" đã bỏ khỏi Hôm nay, thay bằng hàng công cụ nhanh & 3 nút Nói/Chụp/Dán ở đầu Form Tạo việc',
    !hasFloatingFab &&
      todaySrc.includes('Nói·Chụp·Dán') &&
      formSrc.includes("onOpenAiHub('voice')") &&
      formSrc.includes("onOpenAiHub('label')") &&
      formSrc.includes("onOpenAiHub('chat')")
  );

  // Kiểm header 1 dòng & 1 biểu tượng trạng thái duy nhất
  check(
    'Thanh tiêu đề 1 dòng (bỏ dòng phụ), gộp Đám mây + Đã bảo vệ thành 1 nút bấm mở Đồng bộ và sao lưu',
    !appSrc.includes('Quản lý dịch vụ máy lọc nước') &&
      appSrc.includes("openMoreSubView('sync_backup')")
  );

  // Kiểm huy hiệu tab Thêm chỉ đếm Chưa thu tiền (bảo toàn 7A.1)
  check(
    'Huy hiệu tab Thêm vẫn chỉ đếm Chưa thu tiền (reviewBadge={unpaidJobsCount})',
    appSrc.includes('reviewBadge={unpaidJobsCount}') &&
      !appSrc.includes('urgentReviewCount + unpaidJobsCount')
  );

  // Kiểm Tab Thêm chia đúng 4 nhóm + 1 thẻ trạng thái trên cùng + dòng phiên bản chỉ xuất hiện 1 lần
  const versionLabelCount = (settingsSrc.match(/\{APP_VERSION_LABEL\}/g) || []).length;
  check(
    'Tab Thêm có thẻ "Đồng bộ ... · Sao lưu ..." + nút [Đồng bộ], đúng 4 nhóm và dòng phiên bản chỉ xuất hiện 1 lần',
    settingsSrc.includes('Công việc') &&
      settingsSrc.includes('Kho và danh mục') &&
      settingsSrc.includes('Khách và tiếp thị') &&
      settingsSrc.includes('Hệ thống') &&
      settingsSrc.includes('{syncTimeText} · {backupTimeText}') &&
      versionLabelCount === 1,
    `APP_VERSION_LABEL count = ${versionLabelCount}`
  );

  // Kiểm không đổi schema Dexie (v16) và Sync (v7)
  const dexieVersions = [...dbSrc.matchAll(/this\.version\((\d+)\)/g)].map((m) => Number(m[1]));
  const maxDexie = Math.max(...dexieVersions);
  check(
    `Schema khớp fixture: Dexie v${SCHEMA_FIXTURE.dexieVersion}, Sync v${SCHEMA_FIXTURE.syncSchemaVersion}`,
    maxDexie === SCHEMA_FIXTURE.dexieVersion &&
      CURRENT_SYNC_SCHEMA_VERSION === SCHEMA_FIXTURE.syncSchemaVersion,
    `dexie=${maxDexie}, sync=${CURRENT_SYNC_SCHEMA_VERSION}`
  );
}

console.log(`\nKẾT QUẢ TEST 7C-1: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
