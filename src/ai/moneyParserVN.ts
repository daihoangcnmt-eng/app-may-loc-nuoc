import { stripVietnameseAccents } from '../utils/templatesNotebookLogic.ts';

const VN_DIGIT_WORDS: Record<string, string> = {
  khong: '0',
  mot: '1',
  hai: '2',
  ba: '3',
  bon: '4',
  tu: '4',
  nam: '5',
  lam: '5',
  sau: '6',
  bay: '7',
  tam: '8',
  chin: '9',
  muoi: '10',
};

function replaceSpokenSmallNumbers(norm: string): string {
  // Đổi số chữ đứng ngay trước đơn vị tiền (vd: "bon tram ruoi" -> "4 tram ruoi", "mot cu hai" -> "1 cu 2")
  let out = norm;
  // "mot trieu hai" / "mot cu hai" / "hai lit" / "bon tram ruoi" / "nam chuc"
  const digitWordPattern = Object.keys(VN_DIGIT_WORDS).join('|');
  const beforeUnit = new RegExp(
    `\\b(${digitWordPattern})\\s+(trieu|cu|tram|lit|xi|nghin|ngan|chuc|k)\\b`,
    'g'
  );
  out = out.replace(beforeUnit, (_m, w, unit) => `${VN_DIGIT_WORDS[w] ?? w} ${unit}`);

  const afterUnit = new RegExp(
    `\\b(trieu|cu|tram|lit|xi)\\s+(${digitWordPattern})\\b`,
    'g'
  );
  out = out.replace(afterUnit, (_m, unit, w) => `${unit} ${VN_DIGIT_WORDS[w] ?? w}`);
  return out;
}

/**
 * Chuyển cách nói tiền kiểu Việt sang số nguyên VNĐ:
 * - "450 nghìn" / "450 ngàn" / "450k" -> 450_000
 * - "4 trăm rưỡi" / "bốn trăm rưỡi" -> 450_000
 * - "1 triệu 2" / "1tr2" / "1 củ 2" / "một củ hai" -> 1_200_000
 * - "1 triệu rưỡi" / "1 củ rưỡi" -> 1_500_000
 * - "2 lít" / "2 xị" / "hai lít" -> 200_000
 * - "2 lít rưỡi" -> 250_000
 * - "5 chục" / "năm chục" -> 50_000
 * - "25 nghìn một cái" -> 25_000
 * - "450.000đ" / "450000" -> 450_000
 */
export function parseVietnameseMoney(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  }
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const norm = replaceSpokenSmallNumbers(
    stripVietnameseAccents(trimmed)
      .replace(/,/g, '.')
      .replace(/\s+/g, ' ')
      .trim()
  );

  // 1. Triệu / củ / tr: "1 trieu 2", "1 cu 2", "1tr2", "1.5 trieu", "1 trieu ruoi", "3 trieu 450"
  const mTrieuRuoi = norm.match(/\b(\d+)\s*(?:trieu|cu|tr)\s*ruoi\b/);
  if (mTrieuRuoi) {
    return Number(mTrieuRuoi[1]) * 1_000_000 + 500_000;
  }

  const mTrieuSub = norm.match(/\b(\d+)\s*(?:trieu|cu|tr)\s*(\d{1,3})\b/);
  if (mTrieuSub) {
    const main = Number(mTrieuSub[1]) * 1_000_000;
    const subStr = mTrieuSub[2];
    const sub =
      subStr.length === 1
        ? Number(subStr) * 100_000
        : subStr.length === 2
          ? Number(subStr) * 10_000
          : Number(subStr) * 1_000;
    return main + sub;
  }

  const mTrieuDec = norm.match(/\b(\d+(?:\.\d+)?)\s*(?:trieu|cu|tr)\b/);
  if (mTrieuDec) {
    return Math.round(Number(mTrieuDec[1]) * 1_000_000);
  }

  // 2. Lít / xị (= 100.000đ): "2 lit", "2 lit ruoi", "2 xi"
  const mLitRuoi = norm.match(/\b(\d+)\s*(?:lit|xi)\s*ruoi\b/);
  if (mLitRuoi) {
    return Number(mLitRuoi[1]) * 100_000 + 50_000;
  }
  const mLitSub = norm.match(/\b(\d+)\s*(?:lit|xi)\s*(\d)\b/);
  if (mLitSub) {
    return Number(mLitSub[1]) * 100_000 + Number(mLitSub[2]) * 10_000;
  }
  const mLit = norm.match(/\b(\d+(?:\.\d+)?)\s*(?:lit|xi)\b/);
  if (mLit) {
    return Math.round(Number(mLit[1]) * 100_000);
  }

  // 3. Trăm nghìn / trăm rưỡi: "4 tram ruoi" -> 450_000, "3 tram 2" -> 320_000, "3 tram" -> 300_000
  const mTramRuoi = norm.match(/\b(\d+)\s*tram\s*ruoi\b/);
  if (mTramRuoi) {
    return Number(mTramRuoi[1]) * 100_000 + 50_000;
  }
  const mTramSub = norm.match(/\b(\d+)\s*tram\s*(\d{1,2})\b/);
  if (mTramSub) {
    const main = Number(mTramSub[1]) * 100_000;
    const subStr = mTramSub[2];
    const sub = subStr.length === 1 ? Number(subStr) * 10_000 : Number(subStr) * 1_000;
    return main + sub;
  }
  const mTram = norm.match(/\b(\d+)\s*tram(?:\s*(?:nghin|ngan|k))?\b/);
  if (mTram) {
    return Number(mTram[1]) * 100_000;
  }

  // 4. Chục nghìn: "5 chuc" -> 50_000, "5 chuc ruoi" -> 55_000
  const mChucRuoi = norm.match(/\b(\d+)\s*chuc\s*ruoi\b/);
  if (mChucRuoi) {
    return Number(mChucRuoi[1]) * 10_000 + 5_000;
  }
  const mChuc = norm.match(/\b(\d+)\s*chuc(?:\s*(?:nghin|ngan|k))?\b/);
  if (mChuc) {
    return Number(mChuc[1]) * 10_000;
  }

  // 5. Nghìn / ngàn / k: "450 nghin", "25 ngan", "450k", "25.5k"
  const mNghin = norm.match(/\b(\d+(?:\.\d+)?)\s*(?:nghin|ngan|k)\b/);
  if (mNghin) {
    return Math.round(Number(mNghin[1]) * 1_000);
  }

  // 6. Số định dạng VNĐ trực tiếp: "450.000đ", "1.200.000", "450000"
  const mFormatted = trimmed.match(/\b(\d{1,3}(?:[.,]\d{3})+)\s*(?:đ|d|vnd|₫)?\b/i);
  if (mFormatted) {
    const num = Number(mFormatted[1].replace(/[.,]/g, ''));
    if (Number.isFinite(num)) return num;
  }

  const mPlain = trimmed.match(/\b(\d{4,10})\b/);
  if (mPlain) {
    const num = Number(mPlain[1]);
    if (Number.isFinite(num)) return num;
  }

  return null;
}

/** Chuẩn hóa khóa bí danh vật tư (không dấu, chữ thường, gọn khoảng trắng) để khớp hóa đơn nhanh */
export function normalizeAliasKey(text: string): string {
  return stripVietnameseAccents(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
