#!/usr/bin/env node
// scrape_all.js — DOM-based TradeInt scraper (all 15 columns)
// Mimics human browsing: random delays, scrolling, mouse movements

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

const COL_MAP = [
  'row_num', 'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

const OUT_FILE = path.join(__dirname, 'raw', 'all_codes.csv');

// ─── Human-like helpers ─────────────────────────────────────────────────────
function randomDelay(min, max) {
  return Math.floor(Math.random() * (max - min) + min);
}

async function humanScroll(page) {
  const scrollAmount = randomDelay(100, 400);
  await page.mouse.wheel(0, scrollAmount);
  await sleep(randomDelay(300, 800));
  // Sometimes scroll back up a bit
  if (Math.random() < 0.3) {
    await page.mouse.wheel(0, -randomDelay(50, 150));
    await sleep(randomDelay(200, 500));
  }
}

async function humanMouseMove(page) {
  const x = randomDelay(200, 1200);
  const y = randomDelay(200, 700);
  await page.mouse.move(x, y, { steps: randomDelay(5, 15) });
  await sleep(randomDelay(100, 400));
}

async function humanPause(label) {
  // Random pause between 8-20 seconds, like someone reading the page
  const delay = randomDelay(8000, 20000);
  console.log(`  [${label}] browsing... ${(delay/1000).toFixed(0)}s`);
  await sleep(delay);
}

async function waitForLoadingClear(page) {
  // Wait up to 30s for loading masks to disappear
  await page.waitForFunction(() => {
    const masks = document.querySelectorAll('.el-loading-mask');
    for (const m of masks) {
      if (m.style.display !== 'none' && m.offsetParent !== null) return false;
    }
    return true;
  }, { timeout: 30000 }).catch(() => {
    // If still blocked, force remove them
    page.evaluate(() => {
      document.querySelectorAll('.el-loading-mask').forEach(el => el.remove());
    }).catch(() => {});
  });
}

async function dismissDialogs(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.el-message-box__wrapper, .el-dialog__wrapper').forEach(el => {
      el.style.display = 'none';
    });
    document.querySelectorAll('.v-modal').forEach(el => el.remove());
  }).catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
}

// ─── Main ───────────────────────────────────────────────────────────────────
(async () => {
  const browser = await chromium.launch({
    headless: false,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-features=AutomationControlled',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
  });

  // Hide webdriver flag
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    // Override plugins to look real
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en-US', 'en'] });
  });

  const page = await context.newPage();

  // ── 1. Login ──────────────────────────────────────────────────────
  console.log('[1/4] Logging in...');
  await page.goto(cfg.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(randomDelay(3000, 6000));

  // Dismiss popups naturally
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape');
    await sleep(randomDelay(400, 800));
  }
  await page.locator('.el-dialog__headerbtn').first().click({ force: true }).catch(() => {});
  await sleep(randomDelay(500, 1500));

  // Type credentials like a human (with delays between keystrokes)
  const emailInput = page.locator('input[placeholder="Enter your Email"]');
  await emailInput.click();
  await sleep(randomDelay(300, 700));
  await emailInput.type(cfg.EMAIL, { delay: randomDelay(50, 120) });
  await sleep(randomDelay(500, 1200));

  const passInput = page.locator('input[type="password"]');
  await passInput.click();
  await sleep(randomDelay(200, 500));
  await passInput.type(cfg.PASSWORD, { delay: randomDelay(40, 100) });
  await sleep(randomDelay(800, 1500));

  await page.locator('button').filter({ hasText: /^login$/i }).first().click();

  const redir = await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 20000 }).then(() => true).catch(() => false);
  if (!redir) {
    await page.locator('.el-popover__reference, [aria-describedby*="popover"]').last().click({ force: true, timeout: 5000 }).catch(() => {});
    await sleep(randomDelay(500, 1000));
    await page.locator('text="Access System"').click({ timeout: 5000 }).catch(() => {});
    await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 15000 }).catch(() => {});
  }
  console.log('[1/4] Logged in:', page.url());
  await sleep(randomDelay(2000, 4000));

  // ── 2. Navigate to B/L Customs + HS Code tab ─────────────────────
  await page.goto('https://app.tradeint.com/app/#/tradeData-Customs/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.el-tabs__item', { timeout: 15000 });
  await sleep(randomDelay(1500, 3000));

  // Wait for loading overlay to disappear
  await waitForLoadingClear(page);
  await sleep(randomDelay(1000, 2000));

  await humanMouseMove(page);
  await page.locator('.el-tabs__item').filter({ hasText: 'HS Code' }).first().click({ force: true });
  await sleep(randomDelay(1000, 2000));

  // ── 3. Wait for user to set filters + search ─────────────────────
  console.log('\n[2/4] BROWSER IS READY');
  console.log('  Set up in the browser:');
  console.log('  1. Paste HS codes (semicolon-separated) in search bar');
  console.log('  2. Country of Origin = Turkey');
  console.log('  3. Date range = last 18 months');
  console.log('  4. Min value = $25,000');
  console.log('  5. Click SEARCH and wait for results to load');
  console.log('\n  >>> When results are showing, run: <<<');
  console.log('  touch ~/tradeint-scraper/GO\n');

  const goFile = path.join(__dirname, 'GO');
  fs.existsSync(goFile) && fs.unlinkSync(goFile);
  process.stdout.write('  Waiting for GO signal...');
  while (!fs.existsSync(goFile)) { await sleep(1000); }
  fs.unlinkSync(goFile);
  console.log(' received!');

  // ── 4. Wait for table rows to appear ──────────────────────────────
  console.log('\n[3/4] Waiting for table data...');
  const hasRows = await page.waitForFunction(() => {
    const rows = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
    for (const r of rows) {
      if (!r.closest('.el-table__fixed')) return true;
    }
    return false;
  }, { timeout: 60000 }).then(() => true).catch(() => false);

  if (!hasRows) {
    console.error('  ERROR: No table rows found after 60s. Did you click Search?');
    await browser.close();
    process.exit(1);
  }

  // Browse around a bit before starting — look natural
  await humanMouseMove(page);
  await humanScroll(page);
  await sleep(randomDelay(2000, 4000));

  // Read headers
  const headers = await page.evaluate(() => {
    const allTh = document.querySelectorAll('.el-table__header-wrapper th .cell');
    const seen = new Set();
    const result = [];
    for (const th of allTh) {
      const txt = th.textContent.trim();
      if (txt && !seen.has(txt)) { seen.add(txt); result.push(txt); }
    }
    return result;
  });
  console.log('  Headers:', headers.join(' | '));

  // Set page size to 50
  try {
    await waitForLoadingClear(page);
    await humanMouseMove(page);
    const sel = page.locator('.el-pagination .el-pagination__sizes .el-select').first();
    if (await sel.isVisible({ timeout: 3000 }).catch(() => false)) {
      await sel.click();
      await sleep(randomDelay(500, 1000));
      const opt = page.locator('.el-select-dropdown__item').filter({ hasText: '50' }).first();
      if (await opt.isVisible().catch(() => false)) {
        await opt.click();
        await sleep(randomDelay(2000, 4000));
        console.log('  Page size: 50');
      }
    }
  } catch {}

  // Get total
  const total = await page.evaluate(() => {
    const el = document.querySelector('.el-pagination .el-pagination__total');
    if (!el) return 0;
    const m = el.textContent.match(/(\d[\d,]*)/);
    return m ? parseInt(m[1].replace(/,/g, ''), 10) : 0;
  });
  console.log('  Total records:', total || '(unknown)');

  // ── 5. Scrape all pages (with resume support) ─────────────────────
  const existingRows = fs.existsSync(OUT_FILE)
    ? fs.readFileSync(OUT_FILE, 'utf8').split('\n').filter(Boolean).length - 1
    : 0;
  let totalRows = existingRows;
  let pageNum = 1;

  if (existingRows > 0) {
    const skipPages = Math.floor(existingRows / 50);
    console.log(`\n[3/4] Resuming — ${existingRows} rows already saved, skipping ${skipPages} pages...`);
    for (let i = 0; i < skipPages; i++) {
      await waitForLoadingClear(page);
      const hasNext = await page.evaluate(() => {
        const btn = document.querySelector('.el-pagination .btn-next');
        return btn && !btn.disabled;
      });
      if (!hasNext) break;
      await page.locator('.el-pagination .btn-next').first().click({ force: true });
      await sleep(randomDelay(2000, 4000));
      await waitForLoadingClear(page);
      if ((i + 1) % 5 === 0) console.log(`  Skipped ${i + 1}/${skipPages} pages...`);
    }
    pageNum = skipPages + 1;
    console.log(`  Resuming from page ${pageNum}...`);
  } else {
    console.log('\n[3/4] Scraping pages...');
  }

  while (true) {
    // Wait for rows
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
      for (const r of rows) {
        if (!r.closest('.el-table__fixed')) return true;
      }
      return false;
    }, { timeout: 20000 }).catch(() => null);
    await sleep(randomDelay(800, 1500));

    // Extract rows
    const rows = await page.evaluate(() => {
      const allRows = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
      const result = [];
      for (const tr of allRows) {
        if (tr.closest('.el-table__fixed')) continue;
        const tds = tr.querySelectorAll('td');
        const cells = Array.from(tds).map(td => {
          const cell = td.querySelector('.cell');
          return cell ? cell.innerText.trim() : '';
        });
        result.push(cells);
      }
      return result;
    });

    if (rows.length === 0) {
      console.log('  No rows found, stopping.');
      break;
    }

    if (pageNum === 1) {
      console.log(`  Cells per row: ${rows[0].length} (expected ${COL_MAP.length})`);
    }

    // Map cells to columns
    const mapped = rows.map(cells => {
      const row = {};
      for (let i = 0; i < COL_MAP.length && i < cells.length; i++) {
        row[COL_MAP[i]] = cells[i] || '-';
      }
      return {
        date:                   normaliseDate(row.date),
        source_country:         (row.source_country || '-').trim(),
        importer:               (row.importer || '-').trim(),
        exporter:               (row.exporter || '-').trim(),
        hs_code:                (row.hs_code || '-').trim(),
        product_description:    (row.product_description || '-').trim().slice(0, 500),
        quantity:               (row.quantity || '-').trim(),
        weight:                 (row.weight || '-').trim(),
        value_usd:              normaliseValue(row.value_usd),
        country_of_origin:      (row.country_of_origin || '-').trim(),
        country_of_destination: (row.country_of_destination || '-').trim(),
        port_of_loading:        (row.port_of_loading || '-').trim(),
        port_of_discharge:      (row.port_of_discharge || '-').trim(),
        bl_number:              (row.bl_number || '-').trim(),
        data_type:              (row.data_type || 'B/L').trim(),
      };
    });

    appendRawRows(OUT_FILE, mapped, COLUMNS, pageNum === 1 && existingRows === 0);
    totalRows += mapped.length;

    const pct = total > 0 ? ((totalRows / total) * 100).toFixed(1) : '?';
    console.log(`  Page ${pageNum}: ${mapped.length} rows | ${totalRows}/${total || '?'} (${pct}%)`);

    // Next page?
    const hasNext = await page.evaluate(() => {
      const btn = document.querySelector('.el-pagination .btn-next');
      return btn && !btn.disabled;
    });
    if (!hasNext) {
      console.log('  Last page reached.');
      break;
    }

    // ── Human-like behaviour between pages ──────────────────────────
    await humanScroll(page);
    await humanMouseMove(page);

    // Variable delay: 12-30s, occasionally longer
    const baseDelay = randomDelay(12000, 30000);
    const extraPause = Math.random() < 0.2 ? randomDelay(15000, 40000) : 0;
    await sleep(baseDelay + extraPause);

    // Wait for any loading mask to clear before clicking
    await waitForLoadingClear(page);
    await dismissDialogs(page);

    // Scroll to pagination area naturally
    await page.evaluate(() => {
      const pagination = document.querySelector('.el-pagination');
      if (pagination) pagination.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    await sleep(randomDelay(800, 1500));
    await humanMouseMove(page);

    // Click next with retry — use force:true to bypass any remaining overlays
    let clicked = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await waitForLoadingClear(page);
        await dismissDialogs(page);
        await sleep(randomDelay(300, 800));
        await page.locator('.el-pagination .btn-next').first().click({ force: true, timeout: 10000 });
        clicked = true;
        break;
      } catch (err) {
        console.log(`  Retry ${attempt + 1}/5 — clearing overlays, waiting ${15 + attempt * 10}s...`);
        // Force-remove all overlays via DOM
        await page.evaluate(() => {
          document.querySelectorAll('.el-loading-mask, .el-message-box__wrapper, .el-dialog__wrapper, .v-modal').forEach(el => {
            el.remove();
          });
        }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await sleep(randomDelay(15000 + attempt * 10000, 25000 + attempt * 10000));
      }
    }
    if (!clicked) {
      console.log('  Failed to click next after 5 retries. Stopping.');
      break;
    }

    // Wait for loading mask to appear then disappear (page is loading new data)
    await sleep(randomDelay(1000, 2000));
    await waitForLoadingClear(page);
    await sleep(randomDelay(1500, 3000));
    pageNum++;
  }

  console.log(`\n  Done: ${totalRows} rows → ${OUT_FILE}`);

  // ── Verify ────────────────────────────────────────────────────────
  if (fs.existsSync(OUT_FILE)) {
    const { parse } = require('csv-parse/sync');
    const data = parse(fs.readFileSync(OUT_FILE, 'utf8'), { columns: true, skip_empty_lines: true, relax_quotes: true });
    console.log(`\n  Verification (${data.length} rows):`);
    for (const col of Object.keys(data[0] || {})) {
      const filled = data.filter(r => r[col] && r[col] !== '-').length;
      console.log(`    ${col}: ${filled}/${data.length} (${Math.round(filled/data.length*100)}%)`);
    }
  }

  // ── Run cleaner ───────────────────────────────────────────────────
  console.log('\n[4/4] Running cleaner...');
  require('./cleaner');

  await browser.close();
})().catch(e => {
  console.error('Fatal:', e.message);
  process.exit(1);
});

function normaliseDate(str) {
  if (!str || str === '-') return '-';
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parts = str.split('/');
  if (parts.length === 3) {
    const [d, m, y] = parts;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return str;
}

function normaliseValue(str) {
  if (!str || str === '-') return '-';
  return str.replace(/[^0-9.]/g, '');
}
