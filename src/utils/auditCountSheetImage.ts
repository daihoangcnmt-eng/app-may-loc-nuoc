import type { MaterialGroup } from '../types/models';
import { formatDateVN } from './format';
import {
  MATERIAL_GROUP_ORDER,
  type InventorySnapshot,
  type MaterialInventorySummary,
} from './inventoryEngine';
import { MATERIAL_GROUP_LABELS } from './format';

/**
 * Vẽ ảnh PNG "Danh sách đếm kiểm kho" rõ nét (dạng bảng dọc để in hoặc xem khi đếm ở kho).
 */
export async function renderAuditCountSheetImage(params: {
  snapshot: InventorySnapshot;
  auditDate: string;
  includeAppQty?: boolean;
}): Promise<{ blob: Blob; filename: string }> {
  const { snapshot, auditDate, includeAppQty = true } = params;

  const grouped: Array<{ groupLabel: string; items: MaterialInventorySummary[] }> = [];
  const byGroup = new Map<MaterialGroup, MaterialInventorySummary[]>();
  for (const item of snapshot.items) {
    const arr = byGroup.get(item.material.group) ?? [];
    arr.push(item);
    byGroup.set(item.material.group, arr);
  }
  for (const grp of MATERIAL_GROUP_ORDER) {
    const list = byGroup.get(grp);
    if (list && list.length > 0) {
      grouped.push({ groupLabel: MATERIAL_GROUP_LABELS[grp], items: list });
    }
  }

  const width = 920;
  const padX = 36;
  const headerH = 120;
  const groupH = 44;
  const rowH = 44;
  const footerH = 64;

  const totalGroups = grouped.length;
  const totalRows = snapshot.items.length;
  const height = Math.max(400, headerH + totalGroups * (groupH + 10) + totalRows * rowH + footerH);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ vẽ ảnh.');

  // Nền trắng
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Header xanh đậm
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, headerH - 12);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px sans-serif';
  ctx.fillText(`PHIẾU ĐẾM KIỂM KHO`, padX, 48);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 18px sans-serif';
  ctx.fillText(
    `Ngày: ${formatDateVN(auditDate)}   •   Tổng: ${snapshot.items.length} vật tư`,
    padX,
    82
  );

  // Tiêu đề cột
  let y = headerH + 6;
  ctx.fillStyle = '#64748b';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText('STT / TÊN VẬT TƯ', padX, y);
  ctx.fillText('ĐƠN VỊ', 560, y);
  if (includeAppQty) {
    ctx.fillText('SỔ APP', 660, y);
  }
  ctx.fillText('ĐẾM THỰC TẾ', 760, y);
  y += 14;

  let stt = 1;
  for (const grp of grouped) {
    // Tiêu đề nhóm
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(padX - 6, y, width - (padX - 6) * 2, groupH - 8);
    ctx.fillStyle = '#0369a1';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(`${grp.groupLabel.toUpperCase()} (${grp.items.length})`, padX + 6, y + 25);
    y += groupH;

    for (const item of grp.items) {
      // Kẻ ngang mờ
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, y + rowH - 8);
      ctx.lineTo(width - padX, y + rowH - 8);
      ctx.stroke();

      // Tên vật tư (cắt gọn nếu quá dài)
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 17px sans-serif';
      const label = `${stt}. ${item.material.name}`;
      const clipped = label.length > 46 ? `${label.slice(0, 45)}…` : label;
      ctx.fillText(clipped, padX, y + 22);

      // Đơn vị
      ctx.fillStyle = '#475569';
      ctx.font = '600 16px sans-serif';
      ctx.fillText(item.unit, 560, y + 22);

      // Tồn app (mờ)
      if (includeAppQty) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 17px sans-serif';
        ctx.fillText(String(item.stockQty), 670, y + 22);
      }

      // Ô trống viết số đếm thực tế
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(760, y + 2, 118, 28);

      stt++;
      y += rowH;
    }
    y += 10;
  }

  ctx.fillStyle = '#64748b';
  ctx.font = 'italic 14px sans-serif';
  ctx.fillText('Ghi chú: Đếm thực tế điền vào ô trống, sau đó nhập lại vào tab Kiểm kho trên app.', padX, height - 22);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được ảnh PNG.'))), 'image/png');
  });
  return {
    blob,
    filename: `danh-sach-kiem-kho-${auditDate}.png`,
  };
}
