// browser_helpers.js — Shared browser automation utilities
// Extracted from scrape_all.js for reuse across scrapers

const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
const cfg  = require('./config');
const { sleep } = require('./utils');

// ─── Human-like helpers ─────────────────────────────────────────────────────

function randomDelay(min, max) {
  return Math.floor(Math.random() * (max - min) + min);
}

async function humanScroll(page) {
  const scrollAmount = randomDelay(100, 400);
  await page.mouse.wheel(0, scrollAmount);
  await sleep(randomDelay(300, 800));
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
  const delay = randomDelay(8000, 20000);
  console.log(`  [${label}] browsing... ${(delay / 1000).toFixed(0)}s`);
  await sleep(delay);
}

async function waitForLoadingClear(page) {
  await page.waitForFunction(() => {
    const masks = document.querySelectorAll('.el-loading-mask');
    for (const m of masks) {
      if (m.style.display !== 'none' && m.offsetParent !== null) return false;
    }
    return true;
  }, { timeout: 30000 }).catch(() => {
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

// ─── Browser launch ──────────────────────────────────────────────────────────

async function launchBrowser() {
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
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en-US', 'en'] });
  });
  const page = await context.newPage();
  return { browser, context, page };
}

// ─── Login ───────────────────────────────────────────────────────────────────

async function loginToTradeInt(page) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`[Login] Attempt ${attempt}/3...`);
    try {
      await page.goto(cfg.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await sleep(randomDelay(5000, 8000));

      // Dismiss all popups/dialogs
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Escape');
        await sleep(randomDelay(400, 800));
      }
      await page.locator('.el-dialog__headerbtn').first().click({ force: true }).catch(() => {});
      await sleep(randomDelay(1000, 2000));

      // Fill credentials using .fill() which is more reliable than .type()
      const emailInput = page.locator('input[placeholder="Enter your Email"]');
      await emailInput.waitFor({ state: 'visible', timeout: 20000 });
      await emailInput.fill(cfg.EMAIL);
      await sleep(randomDelay(500, 1000));

      await page.locator('input[type="password"]').fill(cfg.PASSWORD);
      await sleep(randomDelay(500, 1000));

      await page.locator('button').filter({ hasText: /login/i }).first().click({ force: true });

      // Wait longer for redirect — Cloudflare can be slow
      const redir = await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 45000 }).then(() => true).catch(() => false);
      if (!redir) {
        // Try "Access System" button
        await page.locator('.el-popover__reference, [aria-describedby*="popover"]').last().click({ force: true, timeout: 5000 }).catch(() => {});
        await sleep(randomDelay(1000, 2000));
        await page.locator('text="Access System"').click({ timeout: 5000 }).catch(() => {});
        await page.waitForURL(u => u.toString().includes('app.tradeint.com'), { timeout: 30000 }).catch(() => {});
      }

      if (page.url().includes('app.tradeint.com')) {
        console.log('[Login] OK:', page.url());
        await sleep(randomDelay(3000, 5000));
        return;
      }
    } catch (e) {
      console.log(`[Login] Attempt ${attempt} error:`, e.message.slice(0, 80));
    }

    if (attempt < 3) {
      const wait = attempt * 15000;
      console.log(`[Login] Retrying in ${wait / 1000}s...`);
      await sleep(wait);
    }
  }
  throw new Error('Login failed after 3 attempts');
}

// ─── Navigation ──────────────────────────────────────────────────────────────

async function navigateToHSCodeTab(page) {
  console.log('[Nav] Going to B/L Customs...');
  await page.goto('https://app.tradeint.com/app/#/tradeData-Customs/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.el-tabs__item', { timeout: 15000 });
  await sleep(randomDelay(1500, 3000));
  await waitForLoadingClear(page);
  await sleep(randomDelay(1000, 2000));
  await humanMouseMove(page);
  await page.locator('.el-tabs__item').filter({ hasText: 'HS Code' }).first().click({ force: true });
  await sleep(randomDelay(1000, 2000));
  console.log('[Nav] HS Code tab selected.');
}

// ─── GO signal ───────────────────────────────────────────────────────────────

async function waitForGoSignal() {
  const goFile = path.join(__dirname, 'GO');
  if (fs.existsSync(goFile)) fs.unlinkSync(goFile);

  console.log('\n  SET FILTERS IN THE BROWSER:');
  console.log('    1. Country of Origin = Turkey');
  console.log('    2. Date range = last 18 months');
  console.log('    3. Min value = $25,000');
  console.log('\n  >>> When filters are set, run: <<<');
  console.log('  touch ~/tradeint-scraper/GO\n');

  process.stdout.write('  Waiting for GO signal...');
  while (!fs.existsSync(goFile)) { await sleep(1000); }
  fs.unlinkSync(goFile);
  console.log(' received!');
}

// ─── Automated filter setup ──────────────────────────────────────────────────

async function setupFilters(page) {
  console.log('[Filters] Setting up search filters...');
  await waitForLoadingClear(page);

  // 1. Country of Origin = Turkey (right sidebar dropdown)
  try {
    // Scroll the filter panel to top via DOM
    await page.evaluate(() => {
      const input = document.querySelector('input[placeholder="Country of Origin"]');
      if (input) input.scrollIntoView({ block: 'center' });
    });
    await sleep(randomDelay(500, 800));

    // Use DOM to focus and open the select
    await page.evaluate(() => {
      const input = document.querySelector('input[placeholder="Country of Origin"]');
      if (input) { input.focus(); input.click(); }
    });
    await sleep(randomDelay(800, 1200));

    // Type "Turkey" via keyboard to filter
    await page.keyboard.type('Turkey', { delay: 40 });
    await sleep(randomDelay(1000, 1500));

    // Select Turkey from dropdown
    let selected = false;
    // Try Playwright locator first
    const turkeyOpt = page.locator('.el-select-dropdown__item').filter({ hasText: 'Turkey' }).first();
    if (await turkeyOpt.isVisible({ timeout: 3000 }).catch(() => false)) {
      await turkeyOpt.click();
      selected = true;
    }
    // Fallback: DOM click
    if (!selected) {
      selected = await page.evaluate(() => {
        const items = document.querySelectorAll('.el-select-dropdown__item');
        for (const item of items) {
          if (item.textContent.trim() === 'Turkey' && item.offsetParent !== null) {
            item.click(); return true;
          }
        }
        return false;
      });
    }
    console.log(selected ? '[Filters] Country of Origin = Turkey' : '[Filters] WARNING: Could not select Turkey');
    await sleep(randomDelay(500, 1000));
    await page.keyboard.press('Escape');
    await sleep(randomDelay(300, 500));
  } catch (e) {
    console.log('[Filters] Country of Origin failed:', e.message.slice(0, 80));
  }

  // 2. Date range — last 18 months (top bar date inputs)
  try {
    const now = new Date();
    const start = new Date(now);
    start.setMonth(start.getMonth() - 18);
    const startStr = start.toISOString().slice(0, 10);
    const endStr = now.toISOString().slice(0, 10);

    // Set dates via Vue reactivity — find the visible inputs and force values
    const datesSet = await page.evaluate(({ startStr, endStr }) => {
      function setDate(placeholder, val) {
        const inputs = document.querySelectorAll(`input[placeholder="${placeholder}"]`);
        for (const input of inputs) {
          if (input.offsetParent === null) continue; // skip hidden
          // Get Vue component instance
          const vueEl = input.__vue__ || input.closest('[class*="el-date"]')?.__vue__;
          if (vueEl) {
            // Try setting via Vue component
            vueEl.$emit('input', val);
            vueEl.$emit('change', val);
          }
          // Also set natively
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, val);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('blur', { bubbles: true }));
          return true;
        }
        return false;
      }
      const s = setDate('Start Date', startStr);
      const e = setDate('End Date', endStr);
      return s && e;
    }, { startStr, endStr });

    // Also type via keyboard as backup — click the Start Date, clear, type
    // Focus start date via DOM first
    await page.evaluate(() => {
      const inputs = document.querySelectorAll('input[placeholder="Start Date"]');
      for (const input of inputs) {
        if (input.offsetParent !== null) { input.focus(); input.select(); break; }
      }
    });
    await sleep(500);
    await page.keyboard.press('Meta+a');
    await sleep(100);
    for (let i = 0; i < 15; i++) await page.keyboard.press('Backspace');
    await sleep(200);
    await page.keyboard.type(startStr, { delay: 40 });
    await page.keyboard.press('Enter');
    await sleep(800);
    await page.keyboard.press('Escape');
    await sleep(500);

    console.log(`[Filters] Date range = ${startStr} to ${endStr}`);
  } catch (e) {
    console.log('[Filters] Date range failed:', e.message.slice(0, 80));
  }

  // 3. Minimum value = 25000 (right sidebar, under "Value" label)
  try {
    const set = await page.evaluate(() => {
      // Find all label elements, look for "Value"
      const allEls = document.querySelectorAll('*');
      for (const el of allEls) {
        if (el.children.length === 0 && el.textContent.trim() === 'Value') {
          // Find the nearest Min. input
          let parent = el.parentElement;
          for (let i = 0; i < 5 && parent; i++) {
            const minInput = parent.querySelector('input[placeholder="Min."]');
            if (minInput) {
              minInput.scrollIntoView();
              minInput.focus();
              // Use native setter for Vue reactivity
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(minInput, '25000');
              minInput.dispatchEvent(new Event('input', { bubbles: true }));
              minInput.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }
            parent = parent.parentElement;
          }
        }
      }
      return false;
    });
    console.log(set ? '[Filters] Minimum value = $25,000' : '[Filters] WARNING: Could not set min value');
  } catch (e) {
    console.log('[Filters] Min value failed:', e.message.slice(0, 80));
  }

  await sleep(randomDelay(1000, 2000));
  console.log('[Filters] Done.');
}

// ─── Page size ───────────────────────────────────────────────────────────────

async function setPageSize(page, size) {
  try {
    await waitForLoadingClear(page);
    await humanMouseMove(page);
    const sel = page.locator('.el-pagination .el-pagination__sizes .el-select').first();
    if (await sel.isVisible({ timeout: 3000 }).catch(() => false)) {
      await sel.click();
      await sleep(randomDelay(500, 1000));
      const opt = page.locator('.el-select-dropdown__item').filter({ hasText: String(size) }).first();
      if (await opt.isVisible().catch(() => false)) {
        await opt.click();
        await sleep(randomDelay(2000, 4000));
        console.log(`[PageSize] Set to ${size}`);
        return true;
      }
    }
  } catch {}
  console.log(`[PageSize] Could not set to ${size} — using default`);
  return false;
}

// ─── DOM row extraction ──────────────────────────────────────────────────────

const COL_MAP = [
  'row_num', 'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

async function extractTableRows(page) {
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
    for (const r of rows) {
      if (!r.closest('.el-table__fixed')) return true;
    }
    return false;
  }, { timeout: 20000 }).catch(() => null);
  await sleep(randomDelay(800, 1500));

  const rawRows = await page.evaluate(() => {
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

  return rawRows.map(cells => {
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
}

// ─── Read total from pagination ──────────────────────────────────────────────

async function readTotalCount(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('.el-pagination .el-pagination__total');
    if (!el) return 0;
    const m = el.textContent.match(/(\d[\d,]*)/);
    return m ? parseInt(m[1].replace(/,/g, ''), 10) : 0;
  });
}

// ─── Next page click with retry ──────────────────────────────────────────────

async function clickNextPage(page) {
  const hasNext = await page.evaluate(() => {
    const btn = document.querySelector('.el-pagination .btn-next');
    return btn && !btn.disabled;
  });
  if (!hasNext) return false;

  await humanScroll(page);
  await humanMouseMove(page);

  // Scroll to pagination
  await page.evaluate(() => {
    const pagination = document.querySelector('.el-pagination');
    if (pagination) pagination.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await sleep(randomDelay(800, 1500));
  await humanMouseMove(page);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await waitForLoadingClear(page);
      await dismissDialogs(page);
      await sleep(randomDelay(300, 800));
      await page.locator('.el-pagination .btn-next').first().click({ force: true, timeout: 10000 });
      await sleep(randomDelay(1000, 2000));
      await waitForLoadingClear(page);
      await sleep(randomDelay(1500, 3000));
      return true;
    } catch (err) {
      console.log(`  Retry ${attempt + 1}/5 — clearing overlays...`);
      await page.evaluate(() => {
        document.querySelectorAll('.el-loading-mask, .el-message-box__wrapper, .el-dialog__wrapper, .v-modal').forEach(el => el.remove());
      }).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(randomDelay(15000 + attempt * 10000, 25000 + attempt * 10000));
    }
  }
  return false;
}

// ─── Search input ────────────────────────────────────────────────────────────

async function typeSearchAndSubmit(page, searchText) {
  // Scroll to top of page — after heavy pagination the search bar is off-screen
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(randomDelay(500, 1000));

  // Clear any loading overlays and dialogs
  await waitForLoadingClear(page);
  await dismissDialogs(page);
  await sleep(randomDelay(300, 600));

  // DO NOT re-click HS Code tab — it resets sidebar filters (Turkey, value, etc.)

  // Focus the HS Code search input via DOM — use the top-bar input specifically
  // (the one with "semicolon" in placeholder, not the sidebar "HS Code" filter)
  const focused = await page.evaluate(() => {
    const inputs = document.querySelectorAll('input[placeholder*="HS Code"]');
    for (const input of inputs) {
      if (input.placeholder.includes('semicolon') && input.offsetParent !== null) {
        input.scrollIntoView();
        input.focus();
        input.click();
        return true;
      }
    }
    // Fallback: any visible HS Code input
    for (const input of inputs) {
      if (input.offsetParent !== null) {
        input.scrollIntoView();
        input.focus();
        input.click();
        return true;
      }
    }
    return false;
  });

  if (!focused) {
    throw new Error('Could not find HS Code search input');
  }
  await sleep(randomDelay(300, 600));

  // Clear existing text
  await page.keyboard.press('Meta+a');
  await sleep(randomDelay(100, 300));
  await page.keyboard.press('Backspace');
  await sleep(randomDelay(300, 600));

  // Type the codes
  await page.keyboard.type(searchText, { delay: randomDelay(20, 50) });
  await sleep(randomDelay(500, 1000));

  // Click Search via DOM — target the visible Search button specifically
  await page.evaluate(() => {
    const btns = document.querySelectorAll('button');
    for (const b of btns) {
      if (b.textContent.trim() === 'Search' && b.offsetParent !== null) { b.click(); return; }
    }
  });
  console.log(`  Search submitted: ${searchText.length > 60 ? searchText.slice(0, 60) + '...' : searchText}`);

  // Wait for loading
  await sleep(randomDelay(2000, 4000));
  await waitForLoadingClear(page);
  await sleep(randomDelay(1500, 3000));
}

// ─── Normalisation helpers ───────────────────────────────────────────────────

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

module.exports = {
  randomDelay,
  humanScroll,
  humanMouseMove,
  humanPause,
  waitForLoadingClear,
  dismissDialogs,
  launchBrowser,
  loginToTradeInt,
  navigateToHSCodeTab,
  waitForGoSignal,
  setupFilters,
  setPageSize,
  extractTableRows,
  readTotalCount,
  clickNextPage,
  typeSearchAndSubmit,
  normaliseDate,
  normaliseValue,
  COLUMNS,
  COL_MAP,
};
