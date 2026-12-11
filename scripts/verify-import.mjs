import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import { parseExcelWorkbook } from '../src/utils/excelImporter.ts';
import { DEFAULT_MATERIALS } from '../src/data/defaultCatalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const excelPath = path.join(rootDir, 'QUẢN LÝ CÔNG VIỆC KINH DOANH MÁY LỌC NƯỚC.xlsx');

function fmtMoney(n) {
  const rounded = Math.round(Number(n) || 0);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}${Math.abs(rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`;
}

if (!fs.existsSync(excelPath)) {
  console.error('Không tìm thấy file Excel tại:', excelPath);
  process.exit(1);
}

const buf = fs.readFileSync(excelPath);
const wb = XLSX.read(buf, { type: 'buffer', cellFormula: true, cellDates: false });
const res = parseExcelWorkbook(wb, DEFAULT_MATERIALS);

console.log('====================================================');
console.log('KIỂM THỬ NHẬP FILE EXCEL THẬT (cùng logic với App)');
console.log('====================================================');
console.log(`Số dòng công việc đọc được : ${res.jobs.length} (bỏ qua ${res.skippedEmptyRows} dòng trống)`);
console.log(`Số việc "Đã xong"          : ${res.totalsDone.jobCount}`);
console.log(`Số căn hộ / địa điểm       : ${res.apartments.length}`);
console.log(`Số máy lọc nước            : ${res.machines.length}`);
console.log(`Số khách hàng (liên hệ)    : ${res.contacts.length}`);
console.log(`Số người giới thiệu (chính): ${res.referrers.length}`);
console.log(`Số mục Sổ tay (Sheet 2)    : ${res.notebook.length}`);
console.log(`Số dòng Tồn đầu kỳ (Sheet3): ${res.inventory.length} (tạo mới ${res.newMaterials.length} vật tư lạ)`);

console.log('\n--- 1. ĐỐI CHIẾU TÀI CHÍNH (TOÀN BỘ 128 DÒNG) ---');
const diffAllQ = res.totalsAll.collected - res.excelRawTotals.allRows.sumQ;
const diffAllCost = res.totalsAll.costPlusCommission - res.excelRawTotals.allRows.sumP;
const diffAllComm = res.totalsAll.commission - res.excelRawTotals.allRows.sumX;
const diffAllProfit = res.totalsAll.profit - res.excelRawTotals.allRows.sumR;

console.log(`Tổng giá thu       : App ${fmtMoney(res.totalsAll.collected)} | Excel ${fmtMoney(res.excelRawTotals.allRows.sumQ)} | Lệch: ${fmtMoney(diffAllQ)}`);
console.log(`Vốn vật tư thuần   : App ${fmtMoney(res.totalsAll.materialCost)}`);
console.log(`Hoa hồng giới thiệu: App ${fmtMoney(res.totalsAll.commission)} | Excel ${fmtMoney(res.excelRawTotals.allRows.sumX)} | Lệch: ${fmtMoney(diffAllComm)}`);
console.log(`Tổng Vốn + Hoa hồng: App ${fmtMoney(res.totalsAll.costPlusCommission)} | Excel Cột P ${fmtMoney(res.excelRawTotals.allRows.sumP)} | Lệch: ${fmtMoney(diffAllCost)}`);
console.log(`Tổng lợi nhuận     : App ${fmtMoney(res.totalsAll.profit)} | Excel Cột R ${fmtMoney(res.excelRawTotals.allRows.sumR)} | Lệch: ${fmtMoney(diffAllProfit)}`);

console.log('\n--- 2. ĐỐI CHIẾU TÀI CHÍNH (92 VIỆC "ĐÃ XONG") ---');
const diffDoneQ = res.totalsDone.collected - res.excelRawTotals.doneRows.sumQ;
const diffDoneCost = res.totalsDone.costPlusCommission - res.excelRawTotals.doneRows.sumP;
const diffDoneProfit = res.totalsDone.profit - res.excelRawTotals.doneRows.sumR;

console.log(`Tổng giá thu (xong): App ${fmtMoney(res.totalsDone.collected)} | Excel ${fmtMoney(res.excelRawTotals.doneRows.sumQ)} | Lệch: ${fmtMoney(diffDoneQ)}`);
console.log(`Vốn thuần (xong)   : App ${fmtMoney(res.totalsDone.materialCost)} + Hoa hồng ${fmtMoney(res.totalsDone.commission)} = ${fmtMoney(res.totalsDone.costPlusCommission)} | Excel Cột P ${fmtMoney(res.excelRawTotals.doneRows.sumP)} | Lệch: ${fmtMoney(diffDoneCost)}`);
console.log(`Lợi nhuận (xong)   : App ${fmtMoney(res.totalsDone.profit)} | Excel Cột R ${fmtMoney(res.excelRawTotals.doneRows.sumR)} | Lệch: ${fmtMoney(diffDoneProfit)}`);

// Kiểm tra cụ thể 4 dòng hoa hồng của Uyên
console.log('\n--- 3. KIỂM TRA 4 DÒNG HOA HỒNG (UYÊN) ---');
const refJobs = res.jobs.filter((j) => j.commissionAmount > 0);
let uyenAllOk = refJobs.length === 4;
for (const j of refJobs) {
  const ok = j.totalCost === 90000 && j.commissionAmount === 45000 && j.collectedAmount === 300000 && j.profit === 165000 && j.commissionStatus === 'da_tra';
  if (!ok) uyenAllOk = false;
  console.log(`  Dòng Excel ${j.sourceRowNumber} (STT ${j.stt}): Thu ${fmtMoney(j.collectedAmount)} - Vốn ${fmtMoney(j.totalCost)} - Hoa hồng ${fmtMoney(j.commissionAmount)} = Lãi ${fmtMoney(j.profit)} [${j.commissionStatus}] => ${ok ? 'ĐÚNG' : 'SAI'}`);
}

console.log('\n--- 4. TỒN ĐẦU KỲ (TRANG TÍNH 3 -> StockMovement dau-ky) ---');
const allMaterials = [...DEFAULT_MATERIALS, ...res.newMaterials];
const matMap = new Map(allMaterials.map((m) => [m.id, m]));
for (const sm of res.stockMovements) {
  const m = matMap.get(sm.materialId);
  const isNew = res.newMaterials.some((nm) => nm.id === sm.materialId);
  console.log(`  [${sm.date}] ${sm.note} -> Vật tư: "${m?.name}" (${isNew ? 'TẠO MỚI' : 'KHỚP SẴN'}, giá nhập ${fmtMoney(sm.unitCost)})`);
}

console.log('\n--- 5. NHÓM NGHI TRÙNG MÃ CĂN (CHỜ XÁC NHẬN GỘP) ---');
const aptMap = new Map(res.apartments.map((a) => [a.id, a]));
for (const mc of res.mergeCandidates) {
  const rawCodes = mc.apartmentIds.map((id) => `"${aptMap.get(id)?.unitCode}"`).join(' vs ');
  console.log(`  ${mc.project} -> chuẩn hóa ${mc.normalizedKey}: ${rawCodes}`);
}

console.log('\n--- 6. TỔNG HỢP MỤC "CẦN KIỂM TRA" THEO LOẠI ---');
const labels = {
  thieu_stt: 'Thiếu STT',
  ngay_bat_thuong: 'Ngày thi công < ngày liên hệ hoặc lệch năm',
  xong_thieu_loi: 'Đã xong nhưng thiếu loại lõi',
  thieu_gia_nhap: 'Vật tư thiếu giá nhập (...)',
  bao_gia_dang_chu: 'Báo giá ghi dạng chữ',
  chua_xong_co_tien: 'Chưa "Đã xong" nhưng có ghi tiền',
  true_thieu_hoa_hong: 'Đánh dấu có người giới thiệu (TRUE) nhưng thiếu hoa hồng',
  nghi_nguoi_gioi_thieu: 'Nhắc tên người giới thiệu trong tên/ghi chú (chờ xác nhận)',
  nghi_trung_can: 'Nhóm nghi trùng mã căn (chờ xác nhận gộp)',
  can_chua_ro_vai_tro: 'Căn hộ chưa rõ Chủ nhà / Khách thuê',
  khach_thieu_sdt: 'Khách hàng chưa có SĐT',
  may_thieu_moc_ro_cn: 'Máy chưa có mốc RO / Cụm chức năng',
};
for (const [k, label] of Object.entries(labels)) {
  console.log(`  - ${label}: ${res.reviewBreakdown[k]}`);
}

const allExact =
  diffAllQ === 0 &&
  diffAllCost === 0 &&
  diffAllComm === 0 &&
  diffAllProfit === 0 &&
  diffDoneQ === 0 &&
  diffDoneCost === 0 &&
  diffDoneProfit === 0 &&
  uyenAllOk;

console.log('\n====================================================');
console.log(allExact ? 'KẾT LUẬN: KHỚP 100% VỚI EXCEL (0đ sai lệch)!' : 'KẾT LUẬN: CÓ SAI LỆCH — CẦN KIỂM TRA!');
console.log('====================================================');
if (!allExact) process.exit(1);
