#!/usr/bin/env node
// scrape_all.js — Login, let user set up ALL filters + HS codes, then paginate & capture
// Usage: node scrape_all.js
//
// Flow:
//   1. Login → navigate to B/L Customs → HS Code tab
//   2. PAUSE — you type all HS codes (semicolon-separated), set Turkey/date/$25k filters
//   3. Press Enter → script clicks Search, then paginates through ALL results
//   4. Saves to raw/all_codes.csv then runs cleaner

require('dotenv').config();
const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
const cfg  = require('./config');
const { appendRawRows, sleep } = require('./utils');

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

const OUT_FILE = path.join(__dirname, 'raw', 'all_codes.csv');
const PAGE_DELAY = 5000; // 5s between pages (faster since it's one session)

(async () => {
  const browser = await chromium.launch({
    headless: false, slowMo: 50,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  // ── Login ──────────────────────────────────────────────────────────
  console.log('[1/4] Logging in...');
  await page.goto(cfg.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  for (let i = 0; i < 5; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  for (let i = 0; i < 3; i++) { await page.locator('.el-dialog__headerbtn').first().click({ force: true }).catch(() => {}); await page.waitForTimeout(200); }
  await page.locator('input[placeholder="Enter your Email"]').fill(cfg.EMAIL);
  await page.locator('input[type="password"]').fill(cfg.PASSWORD);
  await page.locator('button').filter({ hasText: /^login$/i }).first().click({ force: true });

  const redir = await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 20000 }).then(() => true).catch(() => false);
  if (!redir) {
    await page.locator('.el-popover__reference, [aria-describedby*="popover"]').last().click({ force: true, timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    await page.locator('text="Access System"').click({ timeout: 5000 }).catch(() => {});
    await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 15000 }).catch(() => {});
  }
  console.log('[1/4] Logged in:', page.url());

  // ── Navigate to B/L Customs + HS Code tab ────────────────────────
  await page.goto('https://app.tradeint.com/app/#/tradeData-Customs/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.el-tabs__item', { timeout: 15000 });
  await page.waitForTimeout(2000);
  await page.locator('.el-tabs__item').filter({ hasText: 'HS Code' }).first().click();
  await page.waitForTimeout(1000);

  // ── Pause for manual setup ────────────────────────────────────────
  console.log('\n[2/4] BROWSER IS READY');
  console.log('  Set up in the browser:');
  console.log('  1. Paste HS codes (semicolon-separated) in search bar');
  console.log('  2. Country of Origin = Turkey');
  console.log('  3. Date range = last 18 months');
  console.log('  4. Min value = $25,000');
  console.log('  5. Click SEARCH and verify results look right');
  console.log('\n  >>> When results are showing, run this in another terminal: <<<');
  console.log('  touch ~/tradeint-scraper/GO');
  console.log('\n  Waiting for GO signal...');
  const goFile = path.join(__dirname, 'GO');
  fs.existsSync(goFile) && fs.unlinkSync(goFile); // clear old signal
  while (!fs.existsSync(goFile)) { await sleep(1000); }
  fs.unlinkSync(goFile); // clean up

  // ── Scrape all pages ──────────────────────────────────────────────
  console.log('\n[3/4] Scraping all pages...');

  // Increase page size to 50 if not already
  try {
    const pageSizeSelect = page.locator('.el-pagination .el-pagination__sizes .el-select').first();
    if (await pageSizeSelect.isVisible().catch(() => false)) {
      await pageSizeSelect.click();
      await page.waitForTimeout(500);
      const opt50 = page.locator('.el-select-dropdown__item').filter({ hasText: '50' }).first();
      if (await opt50.isVisible().catch(() => false)) {
        const resizePromise = page.waitForResponse(
          resp => resp.url().includes('TradeDataV3') && resp.status() === 200, { timeout: 15000 }
        ).then(async resp => resp.json().catch(() => null)).catch(() => null);
        await opt50.click();
        const resizeData = await resizePromise;
        if (resizeData?.result?.data?.length > 0) {
          const rows = resizeData.result.data;
          const total = resizeData.result.total;
          const mapped = rows.map(mapRow);
          fs.existsSync(OUT_FILE) && fs.unlinkSync(OUT_FILE);
          appendRawRows(OUT_FILE, mapped, COLUMNS, true);
          console.log(`Page 1: ${mapped.length} rows | Total: ${total}`);
          await paginateAll(page, OUT_FILE, mapped.length, total);
        }
      }
    }
  } catch (e) {
    console.log('Page size change failed, scraping at current size:', e.message.slice(0, 50));
    // Scrape current page first
    await scrapeCurrentAndPaginate(page);
  }

  // ── Run cleaner ───────────────────────────────────────────────────
  console.log('\n[4/4] Running cleaner...');
  require('./cleaner');

  await browser.close();
})().catch(e => {
  console.error('Fatal:', e.message);
  process.exit(1);
});

async function paginateAll(page, outFile, rowsSoFar, total) {
  let pageNum = 2;
  let totalRows = rowsSoFar;

  while (totalRows < total) {
    const nextBtn = page.locator('.el-pagination .btn-next:not([disabled])').first();
    if (!await nextBtn.isVisible().catch(() => false)) {
      console.log('No more pages');
      break;
    }

    await sleep(PAGE_DELAY);

    const nextPromise = page.waitForResponse(
      resp => resp.url().includes('TradeDataV3') && resp.status() === 200,
      { timeout: 30000 }
    ).then(async resp => resp.json().catch(() => null)).catch(() => null);

    await nextBtn.click();
    const nextData = await nextPromise;
    if (!nextData) { console.log('No response on page', pageNum); break; }

    const rows = nextData.result?.data || [];
    if (rows.length === 0) break;

    const mapped = rows.map(mapRow);
    appendRawRows(outFile, mapped, COLUMNS, false);
    totalRows += mapped.length;

    const pct = ((totalRows / total) * 100).toFixed(1);
    console.log(`Page ${pageNum}: ${mapped.length} rows | ${totalRows}/${total} (${pct}%)`);
    pageNum++;
  }

  console.log(`\nDone: ${totalRows} rows saved to ${outFile}`);
  return totalRows;
}

async function scrapeCurrentAndPaginate(page) {
  // Scrape current page from DOM as fallback
  const rows = await page.evaluate(() => {
    const trs = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
    return Array.from(trs).map(tr => {
      const cells = Array.from(tr.querySelectorAll('.cell'));
      return cells.map(c => c.textContent.trim());
    });
  });
  console.log(`Current page: ${rows.length} rows (DOM scrape)`);
  // Continue with pagination
  await paginateAll(page, OUT_FILE, rows.length, 99999);
}

function mapRow(r) {
  return {
    date:                    r.date || '-',
    source_country:          r.dataCountryEn || '-',
    importer:                r.importer || '-',
    exporter:                r.exporter || '-',
    hs_code:                 r.hsCode || '-',
    product_description:     (r.goodsDescriptionEn || r.goodsDescription || '-').slice(0, 500),
    quantity:                r.quantity ? `${r.quantity} ${r.quantityUnit || ''}`.trim() : '-',
    weight:                  r.weight ? `${r.weight} ${r.weightUnit || 'KG'}`.trim() : '-',
    value_usd:               r.value != null ? r.value : '-',
    country_of_origin:       r.originCountryStd || r.country || '-',
    country_of_destination:  r.destinationCountryStd || r.dataCountryEn || '-',
    port_of_loading:         r.loadingPort || '-',
    port_of_discharge:       r.unLoadingPort || '-',
    bl_number:               r.billNo || '-',
    data_type:               'B/L',
  };
}
