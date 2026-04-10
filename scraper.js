// scraper.js — TradeInt B/L Data scraper
// Hybrid: UI clicks to trigger searches (Vue app handles auth/headers),
// API response interception to capture data directly as JSON.
// No DOM scraping needed — just click and capture.

const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
const cfg  = require('./config');
const { appendRawRows, loadProgress, saveProgress, sleep } = require('./utils');

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

async function runScraper(options = {}) {
  const { inspect = false, singleHs = null } = options;
  const progress = loadProgress();
  const today = new Date().toISOString().slice(0, 10);
  if (progress.date !== today) { progress.date = today; progress.rowsToday = 0; }

  const hsCodes = singleHs ? [parseInt(singleHs, 10)] : cfg.HS_CODES_ALL;
  console.log(`\n[Scraper] ${hsCodes.length} HS codes | ${progress.rowsToday}/${cfg.DAILY_ROW_CAP} rows today`);
  if (progress.rowsToday >= cfg.DAILY_ROW_CAP) {
    console.log('[Scraper] Daily cap reached.'); return { capped: true };
  }

  const browser = await chromium.launch({
    headless: false, slowMo: 50,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  try {
    await login(page);

    // First HS code: navigate, click tab, set country filter
    await setupSearch(page);

    for (const hsCode of hsCodes) {
      if (progress.rowsToday >= cfg.DAILY_ROW_CAP) {
        console.log('[Scraper] Daily cap.'); break;
      }
      if (progress.completed.includes(hsCode)) continue;

      console.log(`\n[HS ${hsCode}] Searching...`);
      const rowsAdded = await scrapeHsCode(page, hsCode, progress, inspect);

      if (progress.rowsToday < cfg.DAILY_ROW_CAP) {
        progress.completed.push(hsCode);
        delete progress.inProgress[hsCode];
      }
      saveProgress(progress);
      console.log(`[HS ${hsCode}] Done — ${rowsAdded} rows (today: ${progress.rowsToday})`);
    }
  } finally {
    await browser.close();
  }

  const remaining = hsCodes.filter(h => !progress.completed.includes(h)).length;
  console.log(`\n[Scraper] Complete. Today: ${progress.rowsToday} rows. Remaining: ${remaining} codes.`);
  return { rowsToday: progress.rowsToday, remaining };
}

// ─── Login ───────────────────────────────────────────────────────────────────
async function login(page) {
  console.log('[Login] Navigating to login...');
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
  if (!page.url().includes('app.tradeint.com')) throw new Error('Login failed');
  await page.waitForTimeout(3000);
  console.log('[Login] OK');
}

// ─── Setup: navigate to B/L Customs, click HS Code tab, set Turkey filter ────
async function setupSearch(page) {
  console.log('[Setup] Navigating to B/L Customs...');
  await page.goto('https://app.tradeint.com/app/#/tradeData-Customs/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.el-tabs__item', { timeout: 15000 });
  await page.waitForTimeout(2000);

  // Click HS Code tab
  await page.locator('.el-tabs__item').filter({ hasText: 'HS Code' }).first().click();
  await page.waitForTimeout(1000);
  console.log('[Setup] HS Code tab selected');

  console.log('[Setup] Dashboard ready.');
  console.log('[Setup] >>> SET FILTERS IN THE BROWSER NOW <<<');
  console.log('[Setup]   1. Country of Origin = Turkey');
  console.log('[Setup]   2. Date range = last 18 months');
  console.log('[Setup]   3. Min value = $25,000');
  console.log('[Setup] Press Enter when filters are set...');
  await new Promise(resolve => process.stdin.once('data', resolve));
  console.log('[Setup] Filters confirmed. Starting scrape...');
}

// ─── Search one HS code: type in UI, click Search, intercept API response ────
async function scrapeHsCode(page, hsCode, progress, inspect) {
  let rowsAdded = 0;

  // Clear and fill the main search input
  const searchInput = page.locator('input[placeholder*="HS Code, use a semicolon"]').first();
  await searchInput.click({ force: true });
  await page.keyboard.press('Meta+a');
  await page.keyboard.type(String(hsCode), { delay: 30 });
  await page.waitForTimeout(300);

  // Set up API response capture (filters set manually by user in browser)
  let capturedData = null;
  const responsePromise = page.waitForResponse(
    resp => resp.url().includes('TradeDataV3') && resp.status() === 200,
    { timeout: 30000 }
  ).then(async resp => {
    const json = await resp.json().catch(() => null);
    capturedData = json;
    return json;
  }).catch(() => null);

  // Click Search
  await page.locator('button:has-text("Search")').first().click({ force: true });
  console.log(`[HS ${hsCode}] Search submitted, waiting for API response...`);

  // Wait for the API response
  await responsePromise;

  if (!capturedData) {
    console.log(`[HS ${hsCode}] No API response captured`);
    return 0;
  }

  const data = capturedData.result || capturedData.data || {};
  const total = data.total || 0;
  const rows = data.data || [];
  console.log(`[HS ${hsCode}] Total: ${total} records`);

  if (rows.length === 0) return 0;

  // Try to increase page size to 50 (first search only)
  if (rows.length <= 15) {
    try {
      // Click the "50/page" option in the pagination bar
      const pageSizeBtn = page.locator('.el-pagination .el-pagination__sizes .el-select').first();
      if (await pageSizeBtn.isVisible().catch(() => false)) {
        await pageSizeBtn.click();
        await page.waitForTimeout(500);
        const opt50 = page.locator('.el-select-dropdown__item').filter({ hasText: '50' }).first();
        if (await opt50.isVisible().catch(() => false)) {
          // Intercept the response from the page-size change
          const resizePromise = page.waitForResponse(
            resp => resp.url().includes('TradeDataV3') && resp.status() === 200, { timeout: 15000 }
          ).then(async resp => resp.json().catch(() => null)).catch(() => null);

          await opt50.click();
          const resizeData = await resizePromise;
          if (resizeData?.result?.data?.length > 0) {
            // Use the resized data instead
            const resizedRows = resizeData.result.data;
            const resizedMapped = resizedRows.map(r => mapRow(r, hsCode));
            const outFile = path.join(__dirname, 'raw', `${hsCode}.csv`);
            appendRawRows(outFile, resizedMapped, COLUMNS, true);
            rowsAdded = resizedMapped.length;
            progress.rowsToday += resizedMapped.length;
            saveProgress(progress);
            console.log(`[HS ${hsCode}] Page 1 (50/page): ${resizedMapped.length} rows`);
            // Skip the regular first-page write below
            return await paginateRemaining(page, hsCode, outFile, rowsAdded, data.total, progress);
          }
        }
      }
    } catch {}
  }

  // Map first page
  const mapped = rows.map(r => mapRow(r, hsCode));
  const outFile = path.join(__dirname, 'raw', `${hsCode}.csv`);
  appendRawRows(outFile, mapped, COLUMNS, true);
  rowsAdded += mapped.length;
  progress.rowsToday += mapped.length;
  saveProgress(progress);
  console.log(`[HS ${hsCode}] Page 1: ${mapped.length} rows`);

  return await paginateRemaining(page, hsCode, outFile, rowsAdded, total, progress);
}

// ─── Paginate through remaining pages ────────────────────────────────────────
async function paginateRemaining(page, hsCode, outFile, rowsAdded, total, progress) {
  let pageNum = 2;

  while (rowsAdded < total && progress.rowsToday < cfg.DAILY_ROW_CAP) {
    const nextBtn = page.locator('.el-pagination .btn-next:not([disabled])').first();
    if (!await nextBtn.isVisible().catch(() => false)) break;

    const delay = cfg.PAGE_DELAY_MS + (Math.random() * 2 - 1) * cfg.PAGE_DELAY_JITTER_MS;
    console.log(`[HS ${hsCode}] Waiting ${(delay / 1000).toFixed(0)}s before page ${pageNum}...`);
    await sleep(delay);

    const nextPromise = page.waitForResponse(
      resp => resp.url().includes('TradeDataV3') && resp.status() === 200,
      { timeout: 30000 }
    ).then(async resp => resp.json().catch(() => null)).catch(() => null);

    await nextBtn.click();
    const nextData = await nextPromise;
    if (!nextData) break;

    const nextRows = nextData.result?.data || [];
    if (nextRows.length === 0) break;

    const nextMapped = nextRows.map(r => mapRow(r, hsCode));
    appendRawRows(outFile, nextMapped, COLUMNS, false);
    rowsAdded += nextMapped.length;
    progress.rowsToday += nextMapped.length;
    saveProgress(progress);
    console.log(`[HS ${hsCode}] Page ${pageNum}: ${nextMapped.length} rows (today: ${progress.rowsToday})`);
    pageNum++;
  }

  return rowsAdded;
}

function mapRow(r, hsCode) {
  return {
    date:                    r.date || '-',
    source_country:          r.dataCountryEn || '-',
    importer:                r.importer || '-',
    exporter:                r.exporter || '-',
    hs_code:                 r.hsCode || String(hsCode),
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

module.exports = { runScraper };
