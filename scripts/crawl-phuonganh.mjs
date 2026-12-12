#!/usr/bin/env node
/**
 * Script lấy danh mục máy lọc nước tham khảo từ https://phuonganhwater.com/ (nền Sapo).
 * CHẠY TAY TRÊN MÁY TÍNH — app PWA KHÔNG tự crawl khi chạy.
 *
 * Cách chạy nhanh (1 lệnh):
 *   npm run crawl:phuonganh
 * Hoặc:
 *   node --experimental-strip-types scripts/crawl-phuonganh.mjs
 *
 * Tùy chọn:
 *   --max-pages=15         Giới hạn tối đa số trang tải (mặc định 15)
 *   --delay-min=1200       Nghỉ tối thiểu giữa 2 trang (ms, mặc định 1200)
 *   --delay-max=2000       Nghỉ tối đa giữa 2 trang (ms, mặc định 2000)
 *   --out=phuonganh-gia-web.json   File JSON đầu ra (đã có trong .gitignore)
 *   --details              (Tùy chọn) Vào thêm trang chi tiết từng máy để lấy bảng thông số
 *   --urls=url1,url2       Ghi đè danh sách trang danh mục cần quét
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  extractNextPageUrl,
  parseSapoCategoryHtml,
  parseSapoProductDetailHtml,
} from '../src/utils/phuongAnhParser.ts';

const BASE_URL = 'https://phuonganhwater.com';

const DEFAULT_CATEGORY_URLS = [
  `${BASE_URL}/may-loc-nuoc`,
  `${BASE_URL}/may-loc-nuoc-nong-lanh`,
  `${BASE_URL}/may-loc-nuoc-de-gam`,
  `${BASE_URL}/may-loc-nuoc-ion-kiem`,
  `${BASE_URL}/loc-tong-dau-nguon`,
];

function parseArgs(argv) {
  const opts = {
    maxPages: 15,
    delayMin: 1200,
    delayMax: 2000,
    outFile: 'phuonganh-gia-web.json',
    fetchDetails: false,
    urls: DEFAULT_CATEGORY_URLS,
  };

  for (const arg of argv) {
    if (arg.startsWith('--max-pages=')) {
      opts.maxPages = Math.max(1, Number(arg.slice('--max-pages='.length)) || 15);
    } else if (arg.startsWith('--delay-min=')) {
      opts.delayMin = Math.max(500, Number(arg.slice('--delay-min='.length)) || 1200);
    } else if (arg.startsWith('--delay-max=')) {
      opts.delayMax = Math.max(opts.delayMin, Number(arg.slice('--delay-max='.length)) || 2000);
    } else if (arg.startsWith('--out=')) {
      opts.outFile = arg.slice('--out='.length).trim() || 'phuonganh-gia-web.json';
    } else if (arg === '--details') {
      opts.fetchDetails = true;
    } else if (arg.startsWith('--urls=')) {
      const list = arg
        .slice('--urls='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) opts.urls = list;
    }
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelay(minMs, maxMs) {
  const span = Math.max(0, maxMs - minMs);
  return minMs + Math.floor(Math.random() * (span + 1));
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log('====================================================');
  console.log('CRAWL DANH MỤC MÁY LỌC NƯỚC — PHƯƠNG ANH WATER');
  console.log('====================================================');
  console.log(`Giới hạn trang : tối đa ${opts.maxPages} trang`);
  console.log(`Nghỉ giữa trang: ${opts.delayMin}–${opts.delayMax} ms`);
  console.log(`File đầu ra    : ${opts.outFile}`);
  console.log('');

  const visitedUrls = new Set();
  const dedupByKey = new Map();
  const errors = [];
  let pagesCrawled = 0;

  for (const startUrl of opts.urls) {
    let nextUrl = startUrl;

    while (nextUrl && pagesCrawled < opts.maxPages) {
      if (visitedUrls.has(nextUrl)) break;
      visitedUrls.add(nextUrl);

      if (pagesCrawled > 0) {
        const waitMs = randomDelay(opts.delayMin, opts.delayMax);
        await sleep(waitMs);
      }

      pagesCrawled++;
      console.log(`[Trang ${pagesCrawled}/${opts.maxPages}] Đang tải: ${nextUrl}`);

      try {
        const html = await fetchHtml(nextUrl);
        const found = parseSapoCategoryHtml(html, {
          baseUrl: BASE_URL,
          categoryUrl: nextUrl,
        });
        console.log(`  → Tìm thấy ${found.length} sản phẩm trên trang này.`);

        for (const item of found) {
          const key = (item.model || item.webUrl).toUpperCase().replace(/[\s\-_.]+/g, '');
          const prev = dedupByKey.get(key);
          if (!prev || (item.webPrice > 0 && prev.webPrice === 0)) {
            dedupByKey.set(key, item);
          }
        }

        const candidateNext = extractNextPageUrl(html, nextUrl);
        nextUrl = candidateNext && !visitedUrls.has(candidateNext) ? candidateNext : null;
      } catch (err) {
        const msg = `${nextUrl}: ${err instanceof Error ? err.message : String(err)}`;
        errors.push(msg);
        console.warn(`  ⚠ Bỏ qua trang lỗi (${msg})`);
        nextUrl = null;
      }
    }

    if (pagesCrawled >= opts.maxPages) break;
  }

  const items = Array.from(dedupByKey.values());

  // Tùy chọn tải thêm chi tiết từng sản phẩm (nếu bật --details)
  if (opts.fetchDetails && items.length > 0) {
    console.log(`\nĐang đọc thêm thông số chi tiết cho ${items.length} máy...`);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.webUrl) continue;
      await sleep(randomDelay(opts.delayMin, opts.delayMax));
      try {
        const detailHtml = await fetchHtml(it.webUrl);
        const det = parseSapoProductDetailHtml(detailHtml);
        if (det.coreCount && !it.coreCount) it.coreCount = det.coreCount;
        if (det.capacity && !it.capacity) it.capacity = det.capacity;
        if (det.warranty && !it.warranty) it.warranty = det.warranty;
        if (det.specs) it.specs = det.specs;
        console.log(`  [${i + 1}/${items.length}] OK: ${it.model}`);
      } catch (err) {
        const msg = `Chi tiết ${it.webUrl}: ${err instanceof Error ? err.message : String(err)}`;
        errors.push(msg);
        console.warn(`  ⚠ Bỏ qua chi tiết lỗi (${msg})`);
      }
    }
  }

  const output = {
    source: BASE_URL,
    crawledAt: new Date().toISOString(),
    totalItems: items.length,
    pagesCrawled,
    errors,
    items,
  };

  const outPath = path.resolve(opts.outFile);
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf8');

  console.log('\n====================================================');
  console.log(`HOÀN TẤT! Đã ghi ${items.length} máy vào: ${outPath}`);
  console.log(`Số trang đã tải: ${pagesCrawled} • Số trang lỗi bỏ qua: ${errors.length}`);
  console.log('Mở App → Thêm → Máy bán → Nhập JSON web để xem trước và cập nhật!');
  console.log('====================================================');
}

main().catch((err) => {
  console.error('Lỗi không mong muốn:', err);
  process.exit(1);
});
