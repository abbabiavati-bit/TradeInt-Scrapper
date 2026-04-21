#!/usr/bin/env node
// api_scraper.js — Direct API approach
// Phase 1: Login with browser to get cookies + capture one search request
// Phase 2: Replay that request via HTTP for all HS codes (no DOM needed)
//
// Usage:
//   node api_scraper.js --capture           # Login + capture API format (one manual search)
//   node api_scraper.js --category steel    # Run with captured template
//   node api_scraper.js --category all      # All remaining categories
//   node api_scraper.js --status            # Show progress

const fs   = require('fs');
const path = require('path');
const cfg  = require('./config');
const { CATEGORIES, CHAPTER_NAMES, getCategoryChapters } = require('./config_turkey');
const { appendRawRows, sleep, loadCategoryProgress, saveCategoryProgress } = require('./utils');
const bh   = require('./browser_helpers');

const TEMPLATE_FILE = path.join(__dirname, 'api_template.json');
const BATCH_SIZE = 6;

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

const args = process.argv.slice(2);
const captureMode = args.includes('--capture');
const statusOnly  = args.includes('--status');
const catIdx      = args.indexOf('--category');
const catArg      = catIdx !== -1 ? args[catIdx + 1] : null;

// ─── Status ──────────────────────────────────────────────────────────────────

if (statusOnly) {
  const { loadGlobalDailyRows } = require('./utils');
  console.log('\n=== Turkey Export Scraper — Status ===\n');
  for (const [key, cat] of Object.entries(CATEGORIES)) {
    const prog = loadCategoryProgress(key);
    const chapters = getCategoryChapters(key);
    const totalCodes = Object.values(cat.chapters).reduce((s, c) => s + c.length, 0);
    const done = prog.completedChapters.length;
    let status = 'NOT STARTED';
    if (done === chapters.length) status = 'DONE';
    else if (prog.inProgressChapter) status = `ch.${prog.inProgressChapter}`;
    console.log(`  ${key.padEnd(14)} ${done}/${chapters.length} chapters  ${prog.totalRows} rows  [${status}]  (${totalCodes} codes)`);
  }
  console.log(`\n  Template: ${fs.existsSync(TEMPLATE_FILE) ? 'CAPTURED' : 'NOT YET — run --capture first'}`);
  console.log('');
  process.exit(0);
}

// ─── Capture mode ────────────────────────────────────────────────────────────

if (captureMode) {
  (async () => {
    const { browser, page } = await bh.launchBrowser();
    await bh.loginToTradeInt(page);
    await bh.navigateToHSCodeTab(page);

    console.log('\n========================================');
    console.log('  API CAPTURE MODE');
    console.log('========================================');
    console.log('  1. Set Country of Origin = Turkey');
    console.log('  2. Set Value Min = 25000');
    console.log('  3. Type any HS code (e.g. 7201)');
    console.log('  4. Click Search');
    console.log('  Waiting for API request...');
    console.log('========================================\n');

    // Intercept the TradeData API request
    let captured = false;
    page.on('request', async req => {
      if (captured) return;
      const url = req.url();
      const method = req.method();
      if (method === 'POST' && (url.includes('TradeData') || url.includes('tradeData') || url.includes('customs'))) {
        const postData = req.postData();
        if (!postData) return;

        let body;
        try { body = JSON.parse(postData); } catch { return; }

        // Only capture if it looks like a search request (has hsCode or similar)
        if (!body.hsCode && !body.hs_code && !body.hsCodes && !body.keyword) return;

        captured = true;
        const template = {
          url: url,
          method: method,
          headers: req.headers(),
          body: body,
          capturedAt: new Date().toISOString(),
        };

        fs.writeFileSync(TEMPLATE_FILE, JSON.stringify(template, null, 2));
        console.log('\n=== CAPTURED! ===');
        console.log('URL:', url);
        console.log('Body:', JSON.stringify(body, null, 2));
        console.log('\nTemplate saved to:', TEMPLATE_FILE);
        console.log('Now run: node api_scraper.js --category all');

        await sleep(3000);
        await browser.close();
        process.exit(0);
      }
    });

    // Also try capturing from route interception (gets request before it's sent)
    await page.route('**/*', async (route, request) => {
      if (captured) { await route.continue(); return; }
      const url = request.url();
      const method = request.method();

      if (method === 'POST' && url.includes('tradeint.com') && !url.includes('cdn-cgi') && !url.includes('facebook') && !url.includes('google')) {
        const postData = request.postData();
        if (postData && postData.length > 50) {
          try {
            const body = JSON.parse(postData);
            // Check if this looks like a data search request
            if (body.pageNum !== undefined || body.pageSize !== undefined || body.hsCode !== undefined || body.keyword !== undefined) {
              captured = true;

              // Save cookies too
              const cookies = await page.context().cookies();

              const template = {
                url: url,
                method: method,
                headers: Object.fromEntries(Object.entries(request.headers()).filter(([k]) => !k.startsWith(':'))),
                body: body,
                cookies: cookies.filter(c => c.domain.includes('tradeint')),
                capturedAt: new Date().toISOString(),
              };

              fs.writeFileSync(TEMPLATE_FILE, JSON.stringify(template, null, 2));
              console.log('\n=== CAPTURED via route! ===');
              console.log('URL:', url);
              console.log('Body keys:', Object.keys(body).join(', '));
              console.log('Body:', JSON.stringify(body, null, 2).slice(0, 2000));
              console.log('\nTemplate saved to:', TEMPLATE_FILE);
              console.log(`Cookies saved: ${template.cookies.length}`);
              console.log('\nNow run: node api_scraper.js --category all');

              await route.continue();
              await sleep(3000);
              await browser.close();
              process.exit(0);
              return;
            }
          } catch {}
        }
      }
      await route.continue();
    });

    // Wait for capture (5 minutes max)
    await sleep(300000);
    console.log('Timeout — no API request captured. Make sure you clicked Search.');
    await browser.close();
    process.exit(1);
  })().catch(e => { console.error('Fatal:', e.message); process.exit(1); });

  return;
}

// ─── Scrape mode (uses captured template) ────────────────────────────────────

if (!catArg) {
  console.error('Usage:');
  console.error('  node api_scraper.js --capture              # First: capture API format');
  console.error('  node api_scraper.js --category <name|all>  # Then: scrape');
  console.error('  node api_scraper.js --status               # Check progress');
  process.exit(1);
}

if (!fs.existsSync(TEMPLATE_FILE)) {
  console.error('No API template found. Run --capture first:');
  console.error('  node api_scraper.js --capture');
  process.exit(1);
}

const template = JSON.parse(fs.readFileSync(TEMPLATE_FILE, 'utf8'));
const catKeys = catArg === 'all' ? Object.keys(CATEGORIES) : [catArg];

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
    value_usd:               r.value != null ? String(r.value) : '-',
    country_of_origin:       r.originCountryStd || r.country || '-',
    country_of_destination:  r.destinationCountryStd || r.dataCountryEn || '-',
    port_of_loading:         r.loadingPort || '-',
    port_of_discharge:       r.unLoadingPort || '-',
    bl_number:               r.billNo || '-',
    data_type:               'B/L',
  };
}

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
  return chunks;
}

(async () => {
  // Login with browser to get fresh cookies
  console.log('=== TradeInt API Scraper ===\n');
  console.log('Logging in to get fresh cookies...');

  const { browser, page } = await bh.launchBrowser();
  await bh.loginToTradeInt(page);

  // Extract fresh cookies
  const cookies = await page.context().cookies();
  const cookieHeader = cookies
    .filter(c => c.domain.includes('tradeint'))
    .map(c => `${c.name}=${c.value}`)
    .join('; ');

  console.log(`Got ${cookies.length} cookies`);
  await browser.close();

  // Build request headers from template
  const headers = { ...template.headers };
  headers['cookie'] = cookieHeader;
  if (!headers['content-type']) headers['content-type'] = 'application/json';

  console.log(`API URL: ${template.url}`);
  console.log(`Categories: ${catKeys.join(', ')}\n`);

  for (const catKey of catKeys) {
    const cat = CATEGORIES[catKey];
    const progress = loadCategoryProgress(catKey);
    const today = new Date().toISOString().slice(0, 10);
    if (progress.date !== today) { progress.date = today; progress.rowsToday = 0; }

    const rawDir = path.join(__dirname, 'raw', cat.dirName);
    fs.mkdirSync(rawDir, { recursive: true });

    const chapters = getCategoryChapters(catKey);
    console.log(`── ${cat.name} (${chapters.length} chapters) ──`);

    for (const chNum of chapters) {
      if (progress.completedChapters.includes(chNum)) {
        console.log(`  [Ch.${chNum}] Already done — skipping`);
        continue;
      }

      const codes = cat.chapters[chNum];
      const chName = CHAPTER_NAMES[chNum] || `Chapter_${chNum}`;
      const outFile = path.join(rawDir, `chapter_${String(chNum).padStart(2, '0')}.csv`);
      const batches = chunkArray(codes, BATCH_SIZE);

      console.log(`\n  [Ch.${chNum}] ${chName} — ${codes.length} codes in ${batches.length} batches`);

      let chapterRows = 0;
      let headerWritten = fs.existsSync(outFile);

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const batch = batches[bIdx];
        const hsCodeStr = batch.map(c => String(c).padStart(4, '0')).join(';');

        console.log(`    Batch ${bIdx + 1}/${batches.length}: ${hsCodeStr}`);

        // Build the API request body from template, replacing HS code
        const body = { ...template.body };
        // Try common field names for HS code
        if ('hsCode' in body) body.hsCode = hsCodeStr;
        if ('hsCodes' in body) body.hsCodes = hsCodeStr;
        if ('keyword' in body) body.keyword = hsCodeStr;
        body.pageNum = 1;
        if (body.pageSize) body.pageSize = Math.max(body.pageSize, 50);

        let pageNum = 1;
        let batchRows = 0;

        while (true) {
          body.pageNum = pageNum;

          try {
            const resp = await fetch(template.url, {
              method: 'POST',
              headers: headers,
              body: JSON.stringify(body),
            });

            if (!resp.ok) {
              console.log(`      HTTP ${resp.status} — stopping batch`);
              break;
            }

            const json = await resp.json();
            const data = json.result || json.data || {};
            const total = data.total || 0;
            const rows = data.data || [];

            if (rows.length === 0) {
              if (pageNum === 1) console.log(`      No results`);
              break;
            }

            const mapped = rows.map(mapRow);
            appendRawRows(outFile, mapped, COLUMNS, !headerWritten);
            headerWritten = true;
            batchRows += mapped.length;
            chapterRows += mapped.length;
            progress.rowsToday += mapped.length;
            progress.totalRows += mapped.length;
            saveCategoryProgress(catKey, progress);

            const pct = total > 0 ? ((batchRows / total) * 100).toFixed(1) : '?';
            console.log(`      Page ${pageNum}: ${mapped.length} rows | ${batchRows}/${total} (${pct}%)`);

            if (batchRows >= total) break;

            // Rate limit — 20-60s between pages
            const delay = 20000 + Math.random() * 40000;
            console.log(`      Waiting ${(delay / 1000).toFixed(0)}s...`);
            await sleep(delay);
            pageNum++;

          } catch (err) {
            console.log(`      Error: ${err.message.slice(0, 100)}`);
            break;
          }
        }

        if (batchRows > 0) console.log(`      Batch done: ${batchRows} rows`);

        // Brief pause between batches
        if (bIdx < batches.length - 1) await sleep(bh.randomDelay(3000, 8000));
      }

      progress.completedChapters.push(chNum);
      progress.inProgressChapter = null;
      saveCategoryProgress(catKey, progress);
      console.log(`  [Ch.${chNum}] Done — ${chapterRows} rows`);
    }

    const finalProg = loadCategoryProgress(catKey);
    console.log(`\n── ${cat.name}: ${finalProg.totalRows} total rows ──\n`);
  }

  console.log('[Done]');
})().catch(e => { console.error('Fatal:', e.message); process.exit(1); });
