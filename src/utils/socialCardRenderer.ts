import type { BusinessProfile, SocialCardTheme } from '../types/models';

export const SOCIAL_CARD_WIDTH = 1080;
export const SOCIAL_CARD_HEIGHT = 1350;

export interface BlurRectNormalized {
  /** Tỉ lệ 0..1 so với chiều rộng/cao ảnh */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SocialCardRenderInput {
  theme: SocialCardTheme;
  cardTitle: string;
  productOrPackageName: string;
  priceText: string;
  promoText?: string;
  businessProfile?: BusinessProfile;
  /** Ảnh sản phẩm/gói (Blob) nếu có trong Kho nội dung */
  heroPhotoBlob?: Blob;
}

interface ThemePalette {
  bgTop: string;
  bgBottom: string;
  accent: string;
  accentDark: string;
  badgeBg: string;
  badgeText: string;
  priceBg: string;
  priceText: string;
}

const PALETTES: Record<SocialCardTheme, ThemePalette> = {
  sky: {
    bgTop: '#0369a1',
    bgBottom: '#0f172a',
    accent: '#38bdf8',
    accentDark: '#0284c7',
    badgeBg: '#e0f2fe',
    badgeText: '#0369a1',
    priceBg: '#facc15',
    priceText: '#0f172a',
  },
  emerald: {
    bgTop: '#047857',
    bgBottom: '#064e3b',
    accent: '#34d399',
    accentDark: '#059669',
    badgeBg: '#d1fae5',
    badgeText: '#065f46',
    priceBg: '#fef08a',
    priceText: '#064e3b',
  },
  amber: {
    bgTop: '#b45309',
    bgBottom: '#451a03',
    accent: '#fbbf24',
    accentDark: '#d97706',
    badgeBg: '#fef3c7',
    badgeText: '#92400e',
    priceBg: '#ffffff',
    priceText: '#b45309',
  },
};

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const next = `${current} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length >= maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        let clipped = rest;
        while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped !== rest ? `${clipped}…` : clipped);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Không đọc được ảnh để vẽ thẻ.'));
    };
    img.src = url;
  });
}

/**
 * Vẽ Thẻ Quảng Cáo 1080×1350 (tỉ lệ 4:5) bằng Canvas ngay trên máy (100% offline, KHÔNG EXIF/GPS).
 * Luôn in rõ: Tiêu đề, Tên máy/gói, GIÁ bán (từ app), Ưu đãi (nếu có), SĐT/Zalo + Tên + Khu vực từ Hồ sơ của tôi.
 */
export async function renderSocialAdCardBlob(input: SocialCardRenderInput): Promise<Blob> {
  const palette = PALETTES[input.theme] ?? PALETTES.sky;
  const W = SOCIAL_CARD_WIDTH;
  const H = SOCIAL_CARD_HEIGHT;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ vẽ Canvas.');

  // 1. Nền gradient
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, palette.bgTop);
  grad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Vòng tròn trang trí nhẹ
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.beginPath();
  ctx.arc(W - 90, 120, 220, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(110, H - 180, 260, 0, Math.PI * 2);
  ctx.fill();

  const pad = 64;
  let y = 74;

  // 2. Nhãn nhỏ phía trên (tên shop / dịch vụ)
  const shopName = input.businessProfile?.displayName?.trim() || 'DỊCH VỤ MÁY LỌC NƯỚC TẠI NHÀ';
  const shopPhone =
    input.businessProfile?.zaloPhone?.trim() ||
    input.businessProfile?.phone?.trim() ||
    'Liên hệ Zalo';
  const shopArea = input.businessProfile?.serviceArea?.trim() || 'Phục vụ tận nơi';

  ctx.font = 'bold 26px sans-serif';
  const badgeText = shopName.toUpperCase().slice(0, 38);
  const badgeW = Math.min(W - pad * 2, ctx.measureText(badgeText).width + 56);
  drawRoundedRect(ctx, pad, y, badgeW, 54, 27);
  ctx.fillStyle = palette.badgeBg;
  ctx.fill();
  ctx.fillStyle = palette.badgeText;
  ctx.fillText(badgeText, pad + 28, y + 36);
  y += 88;

  // 3. Tiêu đề chính của thẻ
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 54px sans-serif';
  const titleLines = wrapCanvasText(ctx, input.cardTitle || 'DỊCH VỤ MÁY LỌC NƯỚC', W - pad * 2, 2);
  for (const line of titleLines) {
    ctx.fillText(line, pad, y + 48);
    y += 66;
  }
  y += 18;

  // 4. Khung ảnh chính (hoặc khung sản phẩm sắc nét)
  const frameX = pad;
  const frameY = y;
  const frameW = W - pad * 2;
  const frameH = 540;

  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 34);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  if (input.heroPhotoBlob) {
    try {
      const img = await loadImageFromBlob(input.heroPhotoBlob);
      ctx.save();
      drawRoundedRect(ctx, frameX + 12, frameY + 12, frameW - 24, frameH - 24, 26);
      ctx.clip();
      const boxW = frameW - 24;
      const boxH = frameH - 24;
      const scale = Math.max(boxW / img.width, boxH / img.height);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const dx = frameX + 12 + (boxW - drawW) / 2;
      const dy = frameY + 12 + (boxH - drawH) / 2;
      ctx.drawImage(img, dx, dy, drawW, drawH);
      ctx.restore();
    } catch {
      // Nếu lỗi load ảnh thì vẽ khung chữ minh họa bên dưới
    }
  } else {
    // Khung minh họa gọn đẹp khi chưa chọn ảnh
    ctx.fillStyle = '#f8fafc';
    drawRoundedRect(ctx, frameX + 14, frameY + 14, frameW - 28, frameH - 28, 26);
    ctx.fill();

    ctx.fillStyle = palette.accentDark;
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('💧 NƯỚC SẠCH TINH KHIẾT TẠI NHÀ', frameX + 54, frameY + 140);

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 48px sans-serif';
    const prodLines = wrapCanvasText(ctx, input.productOrPackageName, frameW - 108, 3);
    let py = frameY + 230;
    for (const pl of prodLines) {
      ctx.fillText(pl, frameX + 54, py);
      py += 62;
    }

    ctx.fillStyle = '#475569';
    ctx.font = '600 28px sans-serif';
    ctx.fillText('✓ Vật tư chính hãng   ✓ Đo TDS kiểm tra tại chỗ', frameX + 54, frameY + frameH - 64);
  }

  y = frameY + frameH + 34;

  // 5. Tên máy / gói + Khung GIÁ nổi bật (BẮT BUỘC NẰM TRONG ẢNH!)
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 34px sans-serif';
  const nameLines = wrapCanvasText(ctx, input.productOrPackageName, W - pad * 2, 2);
  for (const nl of nameLines) {
    ctx.fillText(nl, pad, y + 32);
    y += 44;
  }
  y += 16;

  // Hộp GIÁ to rõ
  const priceBoxH = input.promoText ? 156 : 112;
  drawRoundedRect(ctx, pad, y, W - pad * 2, priceBoxH, 28);
  ctx.fillStyle = palette.priceBg;
  ctx.fill();

  ctx.fillStyle = palette.priceText;
  ctx.font = '900 62px sans-serif';
  ctx.fillText(input.priceText || 'Liên hệ báo giá', pad + 36, y + 78);

  if (input.promoText) {
    ctx.font = 'bold 28px sans-serif';
    const promoLines = wrapCanvasText(ctx, `🎁 ${input.promoText}`, W - pad * 2 - 72, 1);
    ctx.fillText(promoLines[0] || '', pad + 36, y + 128);
  }

  // 6. Chân thẻ: SĐT / Zalo + Khu vực (BẮT BUỘC NẰM TRONG ẢNH!)
  const footerY = H - 156;
  drawRoundedRect(ctx, pad, footerY, W - pad * 2, 108, 24);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 40px sans-serif';
  ctx.fillText(`📞 Zalo / SĐT: ${shopPhone}`, pad + 30, footerY + 50);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 26px sans-serif';
  const areaLine = wrapCanvasText(ctx, `📍 ${shopArea} • ${shopName}`, W - pad * 2 - 60, 1)[0] || '';
  ctx.fillText(areaLine, pad + 30, footerY + 88);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Không thể xuất ảnh thẻ JPEG.'))),
      'image/jpeg',
      0.88
    );
  });
}

/**
 * Chuẩn bị ảnh đăng bài (từ ảnh chụp/chọn mới HOẶC ảnh việc khách có vùng kéo làm mờ):
 * - Thu gọn cạnh dài ~1080px, xuất JPEG qua Canvas -> XÓA 100% EXIF / GPS!
 * - Nếu có `blurRegions`: làm mờ mạnh (pixelate) các vùng chứa số nhà, mặt người, giấy tờ.
 */
export async function prepareSocialImageStripExifAndBlur(params: {
  fileOrBlob: File | Blob;
  blurRegions?: BlurRectNormalized[];
  maxLongEdge?: number;
  quality?: number;
}): Promise<{ blob: Blob; mimeType: string; sizeBytes: number; width: number; height: number }> {
  const maxLongEdge = params.maxLongEdge ?? 1080;
  const quality = params.quality ?? 0.82;
  const img = await loadImageFromBlob(params.fileOrBlob);

  const origW = img.naturalWidth || img.width || 1080;
  const origH = img.naturalHeight || img.height || 1080;
  const longEdge = Math.max(origW, origH);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const width = Math.max(1, Math.round(origW * scale));
  const height = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ Canvas.');

  ctx.drawImage(img, 0, 0, width, height);

  // Áp dụng làm mờ mạnh (pixelate 18px) lên từng vùng người dùng đã kéo chọn
  for (const r of params.blurRegions ?? []) {
    const rx = Math.max(0, Math.round(r.x * width));
    const ry = Math.max(0, Math.round(r.y * height));
    const rw = Math.min(width - rx, Math.max(12, Math.round(r.w * width)));
    const rh = Math.min(height - ry, Math.max(12, Math.round(r.h * height)));
    if (rw <= 0 || rh <= 0) continue;

    const smallW = Math.max(3, Math.round(rw / 18));
    const smallH = Math.max(3, Math.round(rh / 18));
    const tmp = document.createElement('canvas');
    tmp.width = smallW;
    tmp.height = smallH;
    const tctx = tmp.getContext('2d');
    if (tctx) {
      tctx.drawImage(canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, smallW, smallH, rx, ry, rw, rh);
      ctx.restore();
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Không thể xuất ảnh JPEG.'))),
      'image/jpeg',
      quality
    );
  });

  return {
    blob,
    mimeType: 'image/jpeg',
    sizeBytes: blob.size,
    width,
    height,
  };
}

/**
 * Xóa sạch mọi phân đoạn EXIF (APP1 / 0xFFE1) & GPS khỏi buffer JPEG thuần (hàm thuần chạy được cả trong Node test!).
 * Ảnh vẽ từ Canvas đã tự không có EXIF; hàm này đảm bảo kiểm chứng chắc chắn kể cả khi xử lý byte JPEG trực tiếp.
 */
export function stripJpegExifBytes(input: Uint8Array): Uint8Array {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    return input;
  }
  const chunks: Uint8Array[] = [input.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= input.length) {
    if (input[offset] !== 0xff) {
      chunks.push(input.subarray(offset));
      break;
    }
    const marker = input[offset + 1];
    // SOS (0xDA) hoặc EOI (0xD9): chép toàn bộ phần còn lại
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(input.subarray(offset));
      break;
    }
    const segLen = (input[offset + 2] << 8) | input[offset + 3];
    const nextOffset = offset + 2 + segLen;
    if (segLen < 2 || nextOffset > input.length) {
      chunks.push(input.subarray(offset));
      break;
    }
    // Bỏ qua APP1 (EXIF/XMP/GPS: 0xFFE1) và APP2/COM (0xFFFE)
    if (marker !== 0xe1 && marker !== 0xfe) {
      chunks.push(input.subarray(offset, nextOffset));
    }
    offset = nextOffset;
  }
  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
