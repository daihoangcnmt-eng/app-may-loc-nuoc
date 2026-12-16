import type { JobPhoto } from '../types/models.ts';
import { formatDateVN } from './format.ts';
import { TDS_FIELD_LABELS } from './tdsEngine.ts';
import type { CoreAgeColor, CustomerViewModel } from './visualHistoryEngine.ts';

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [''];
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

const CORE_COLOR_HEX: Record<CoreAgeColor, { bar: string; badgeBg: string; badgeText: string }> = {
  green: { bar: '#10b981', badgeBg: '#d1fae5', badgeText: '#065f46' },
  yellow: { bar: '#f59e0b', badgeBg: '#fef3c7', badgeText: '#92400e' },
  red: { bar: '#e11d48', badgeBg: '#ffe4e6', badgeText: '#9f1239' },
  gray: { bar: '#94a3b8', badgeBg: '#f1f5f9', badgeText: '#475569' },
};

/**
 * Vẽ 1 ảnh dọc "Hồ sơ máy lọc nước" để gửi Zalo cho khách (100% offline, CHỈ ĐỌC — không ghi vào DB).
 * Tái sử dụng đúng phong cách vẽ Canvas 2D của `serviceReceiptRenderer.ts`.
 * Đầu vào là `CustomerViewModel` đã được lọc sạch 100% giá tiền, thanh toán, nhãn riêng tư,
 * ghi chú nội bộ, Sổ tay sự cố, mốc liên hệ và SĐT người khác.
 */
export async function renderMachineProfileImageBlob(params: {
  model: CustomerViewModel;
  beforeAfterPhotos?: JobPhoto[];
}): Promise<{
  blob: Blob;
  file: File;
  dataUrl: string;
  width: number;
  height: number;
}> {
  const { model } = params;
  const photosWithBlob = (params.beforeAfterPhotos ?? model.featuredBeforeAfterPhotos)
    .filter((p) => Boolean(p.blob) && (p.category === 'truoc' || p.category === 'sau'))
    .slice(0, 2);

  const loadedImgs: Array<{ img: HTMLImageElement; label: string }> = [];
  for (const p of photosWithBlob) {
    if (!p.blob) continue;
    try {
      const img = await loadImageFromBlob(p.blob);
      loadedImgs.push({
        img,
        label: p.category === 'truoc' ? 'Trước khi làm' : 'Sau khi làm',
      });
    } catch {
      // Bỏ qua nếu ảnh lỗi
    }
  }

  const W = 820;
  const PAD = 38;
  const CONTENT_W = W - PAD * 2;
  const MAX_CANVAS_H = 3800;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = W;
  tempCanvas.height = MAX_CANVAS_H;
  const ctx = tempCanvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ tạo ảnh Hồ sơ máy.');

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, MAX_CANVAS_H);

  // Header xanh dương đồng bộ với Phiếu dịch vụ + Hồ sơ của tôi
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(0, 0, W, 160);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.fillText('HỒ SƠ MÁY LỌC NƯỚC', PAD, 56);

  ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#e0f2fe';
  ctx.fillText(
    [model.shopName, model.shopPhone].filter(Boolean).join('  •  '),
    PAD,
    94
  );

  const subShopLine = [model.shopArea, `Cập nhật: ${model.generatedDateLabel}`]
    .filter(Boolean)
    .join('  •  ');
  ctx.font = '500 17px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#bae6fd';
  ctx.fillText(subShopLine, PAD, 124);

  if (model.shopBio) {
    const bioShort = model.shopBio.length > 78 ? `${model.shopBio.slice(0, 75)}...` : model.shopBio;
    ctx.font = 'italic 500 15px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText(bioShort, PAD, 148);
  }

  let y = 186;

  const drawCard = (
    title: string,
    drawContent: (startY: number) => number,
    accentColor = '#0284c7'
  ) => {
    const cardTop = y;
    const startY = cardTop + 48;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(PAD, cardTop, CONTENT_W, 1800);
    ctx.fillStyle = accentColor;
    ctx.fillRect(PAD, cardTop, 6, 42);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 21px system-ui, -apple-system, sans-serif';
    ctx.fillText(title, PAD + 18, cardTop + 30);

    const endY = drawContent(startY) + 18;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(PAD - 2, endY, CONTENT_W + 4, 1800);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(PAD, cardTop, CONTENT_W, endY - cardTop);
    y = endY + 18;
  };

  // 1. Thông tin căn hộ & máy
  drawCard('THÔNG TIN CĂN HỘ & THIẾT BỊ', (sy) => {
    let cy = sy + 8;
    const rows: Array<[string, string]> = [
      ['Căn hộ:', `${model.apartmentLabel}${model.projectLabel ? ` — ${model.projectLabel}` : ''}`],
    ];
    if (model.machines.length === 0) {
      rows.push(['Thiết bị:', 'Chưa cập nhật thông tin máy']);
    } else {
      model.machines.forEach((m, idx) => {
        const prefix = model.machines.length > 1 ? `Máy ${idx + 1}:` : 'Thiết bị:';
        const info = [
          m.displayName,
          m.coreCount ? `${m.coreCount} lõi` : '',
          `Mua/lắp: ${m.purchaseDateLabel}`,
        ]
          .filter(Boolean)
          .join(' • ');
        rows.push([prefix, info]);
      });
    }

    for (const [k, v] of rows) {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(k, PAD + 20, cy);
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
      const wrapped = wrapCanvasLines(ctx, v, CONTENT_W - 175);
      for (const line of wrapped) {
        ctx.fillText(line, PAD + 145, cy);
        cy += 27;
      }
    }
    return cy;
  });

  // 2. Sơ đồ tuổi lõi cho từng máy
  for (let mIdx = 0; mIdx < model.machines.length; mIdx++) {
    const m = model.machines[mIdx];
    const cardTitle =
      model.machines.length > 1
        ? `SƠ ĐỒ TUỔI LÕI — MÁY ${mIdx + 1} (${m.displayName})`
        : 'SƠ ĐỒ TUỔI LÕI HIỆN TẠI';

    drawCard(
      cardTitle,
      (sy) => {
        let cy = sy + 8;
        const barX = PAD + 20;
        const barW = CONTENT_W - 40;

        for (const bar of m.coreDiagram) {
          const palette = CORE_COLOR_HEX[bar.statusColor];

          // Dòng tiêu đề lõi + trạng thái bên phải
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 19px system-ui, -apple-system, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(`${bar.label} (chu kỳ ${bar.cycleMonths} tháng)`, barX, cy);

          // Badge trạng thái
          ctx.font = 'bold 16px system-ui, -apple-system, sans-serif';
          const badgeW = ctx.measureText(bar.statusText).width + 22;
          const badgeX = barX + barW - badgeW;
          ctx.fillStyle = palette.badgeBg;
          ctx.fillRect(badgeX, cy - 19, badgeW, 26);
          ctx.fillStyle = palette.badgeText;
          ctx.textAlign = 'center';
          ctx.fillText(bar.statusText, badgeX + badgeW / 2, cy - 1);
          ctx.textAlign = 'left';

          cy += 12;

          // Thanh tiến độ ngang
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(barX, cy, barW, 14);
          if (bar.progressPercent > 0) {
            ctx.fillStyle = palette.bar;
            ctx.fillRect(barX, cy, Math.max(10, Math.round((barW * bar.progressPercent) / 100)), 14);
          }

          // Vẽ các chấm lịch sử đã thay ngay trên thanh
          for (const dot of bar.historyDots) {
            const dx = barX + Math.round((barW * dot.positionPercent) / 100);
            const dy = cy + 7;
            ctx.beginPath();
            ctx.arc(dx, dy, 6, 0, Math.PI * 2);
            ctx.fillStyle = dot.source === 'job' ? '#0f172a' : '#ffffff';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#0f172a';
            ctx.stroke();
          }

          cy += 32;

          // Dòng chi tiết mốc gần nhất & hạn tiếp theo
          ctx.fillStyle = '#475569';
          ctx.font = '500 16px system-ui, -apple-system, sans-serif';
          const histCount = bar.historyDots.length;
          const subLeft = `Gần nhất: ${bar.baseDateLabel}${histCount > 1 ? ` (${histCount} mốc)` : ''}`;
          ctx.fillText(subLeft, barX, cy);
          ctx.textAlign = 'right';
          ctx.fillStyle = '#0f172a';
          ctx.font = '600 16px system-ui, -apple-system, sans-serif';
          ctx.fillText(`Hạn dự kiến: ${bar.dueDateLabel}`, barX + barW, cy);
          ctx.textAlign = 'left';

          cy += 28;
        }

        // Chỉ số TDS gần nhất của máy này (nếu có)
        if (m.tdsHealth.readings.length > 0) {
          const latest = m.tdsHealth.readings[m.tdsHealth.readings.length - 1];
          const tdsItems: string[] = [];
          if (latest.tdsFeed !== undefined) {
            tdsItems.push(`${TDS_FIELD_LABELS.tdsFeed}: ${latest.tdsFeed} ppm`);
          }
          if (latest.tdsAfterRo !== undefined) {
            tdsItems.push(
              `${TDS_FIELD_LABELS.tdsAfterRo}: ${latest.tdsAfterRo} ppm${
                latest.tdsLegacyUncertainPoint ? ' (dữ liệu cũ)' : ''
              }`
            );
          }
          if (latest.tdsAfterFunctional !== undefined) {
            tdsItems.push(
              `${TDS_FIELD_LABELS.tdsAfterFunctional}: ${latest.tdsAfterFunctional} ppm`
            );
          }
          if (tdsItems.length > 0) {
            const warnLines: string[] = [];
            if (m.tdsHealth.needsRoCheck && m.tdsHealth.warningLabel) {
              warnLines.push(`Lưu ý: ${m.tdsHealth.warningLabel}`);
            }
            if (m.tdsHealth.functionalAbnormal) {
              const cNote = m.tdsHealth.functionalCustomerNote || m.tdsHealth.functionalNote;
              if (cNote) warnLines.push(`Lưu ý: ${cNote}`);
            }
            const boxH = 30 + tdsItems.length * 24 + warnLines.length * 24;
            ctx.fillStyle = m.tdsHealth.needsRoCheck
              ? '#fff1f2'
              : m.tdsHealth.functionalAbnormal
                ? '#fffbeb'
                : '#ecfeff';
            ctx.fillRect(barX, cy - 8, barW, boxH);
            ctx.fillStyle = m.tdsHealth.needsRoCheck
              ? '#be123c'
              : m.tdsHealth.functionalAbnormal
                ? '#b45309'
                : '#0e7490';
            ctx.font = 'bold 17px system-ui, -apple-system, sans-serif';
            ctx.fillText(
              `Chỉ số nước TDS gần nhất (${formatDateVN(latest.date)}):`,
              barX + 14,
              cy + 16
            );
            let ty = cy + 40;
            ctx.font = '600 16px system-ui, -apple-system, sans-serif';
            for (const line of tdsItems) {
              ctx.fillText(`• ${line}`, barX + 20, ty);
              ty += 24;
            }
            for (const wl of warnLines) {
              ctx.fillStyle = m.tdsHealth.needsRoCheck ? '#be123c' : '#92400e';
              ctx.font = 'bold 16px system-ui, -apple-system, sans-serif';
              ctx.fillText(wl, barX + 20, ty);
              ty += 24;
            }
            cy += boxH + 8;
          }
        }

        return cy;
      },
      '#0d9488'
    );
  }

  // 3. Lịch sử bảo trì rút gọn (tối đa 8 lần gần nhất, hoàn toàn không có giá/nội bộ)
  if (model.timeline.length > 0) {
    drawCard(
      `LỊCH SỬ BẢO TRÌ (${model.timeline.length} lần)`,
      (sy) => {
        let cy = sy + 8;
        const shown = model.timeline.slice(0, 8);
        for (const item of shown) {
          ctx.fillStyle = '#0284c7';
          ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
          ctx.fillText(`${item.dateLabel}  •  ${item.serviceLabels.join(', ')}`, PAD + 20, cy);
          cy += 25;

          if (item.inspectionFindings && item.inspectionFindings.length > 0) {
            ctx.fillStyle = '#92400e';
            ctx.font = 'bold 16px system-ui, -apple-system, sans-serif';
            ctx.fillText('Kết quả kiểm tra:', PAD + 26, cy);
            cy += 22;
            ctx.fillStyle = '#334155';
            ctx.font = '500 16px system-ui, -apple-system, sans-serif';
            for (const finding of item.inspectionFindings) {
              const fLines = wrapCanvasLines(ctx, `• ${finding}`, CONTENT_W - 56);
              for (const fl of fLines) {
                ctx.fillText(fl, PAD + 34, cy);
                cy += 22;
              }
            }
          }

          if (item.itemsSummary) {
            ctx.fillStyle = '#334155';
            ctx.font = '500 17px system-ui, -apple-system, sans-serif';
            const lines = wrapCanvasLines(ctx, `Vật tư/lõi: ${item.itemsSummary}`, CONTENT_W - 44);
            for (const l of lines) {
              ctx.fillText(l, PAD + 26, cy);
              cy += 24;
            }
          }

          if (item.tdsLines.length > 0) {
            ctx.fillStyle = '#0e7490';
            ctx.font = '600 16px system-ui, -apple-system, sans-serif';
            const tdsStr = item.tdsLines.map((t) => `${t.label}: ${t.value} ppm`).join('  |  ');
            const lines = wrapCanvasLines(ctx, `TDS: ${tdsStr}`, CONTENT_W - 44);
            for (const l of lines) {
              ctx.fillText(l, PAD + 26, cy);
              cy += 23;
            }
          }

          cy += 8;
        }
        if (model.timeline.length > shown.length) {
          ctx.fillStyle = '#64748b';
          ctx.font = 'italic 500 16px system-ui, -apple-system, sans-serif';
          ctx.fillText(
            `... và ${model.timeline.length - shown.length} lần bảo trì trước đó.`,
            PAD + 20,
            cy
          );
          cy += 22;
        }
        return cy;
      },
      '#2563eb'
    );
  }

  // 4. Ảnh Trước / Sau thực tế (tối đa 2 ảnh)
  if (loadedImgs.length > 0) {
    drawCard(
      'ẢNH HIỆN TRẠNG TRƯỚC / SAU',
      (sy) => {
        const gap = 16;
        const boxW = Math.floor(
          (CONTENT_W - 40 - gap * (loadedImgs.length - 1)) / loadedImgs.length
        );
        const boxH = 220;
        loadedImgs.forEach((item, idx) => {
          const x = PAD + 20 + idx * (boxW + gap);
          ctx.drawImage(item.img, x, sy, boxW, boxH);
          ctx.fillStyle = 'rgba(15,23,42,0.72)';
          ctx.fillRect(x, sy + boxH - 30, boxW, 30);
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
          ctx.fillText(item.label, x + 10, sy + boxH - 9);
        });
        return sy + boxH + 10;
      },
      '#475569'
    );
  }

  // Footer
  ctx.fillStyle = '#475569';
  ctx.textAlign = 'center';
  ctx.font = 'bold 17px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    model.shopPhone
      ? `${model.shopName} • Hotline/Zalo: ${model.shopPhone}`
      : model.shopName,
    W / 2,
    y + 18
  );
  ctx.fillStyle = '#64748b';
  ctx.font = '500 15px system-ui, -apple-system, sans-serif';
  ctx.fillText('Cảm ơn anh/chị đã tin tưởng đồng hành chăm sóc nguồn nước sạch!', W / 2, y + 42);

  const finalH = Math.min(MAX_CANVAS_H, y + 66);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = finalH;
  const outCtx = outCanvas.getContext('2d')!;
  outCtx.drawImage(tempCanvas, 0, 0, W, finalH, 0, 0, W, finalH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Không xuất được ảnh Hồ sơ máy.'))),
      'image/jpeg',
      0.9
    );
  });

  const safeUnit = model.apartmentLabel.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const file = new File(
    [blob],
    `ho-so-may-${safeUnit}-${model.generatedDateISO || 'hom-nay'}.jpg`,
    { type: 'image/jpeg' }
  );
  const dataUrl = outCanvas.toDataURL('image/jpeg', 0.88);

  return {
    blob,
    file,
    dataUrl,
    width: W,
    height: finalH,
  };
}
