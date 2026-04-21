#!/usr/bin/env node
// scrape_category.js — TradeInt Turkey export scraper
//
// Simple approach that WORKS:
// 1. Login, navigate to HS Code tab
// 2. User sets filters manually (Turkey, dates, $25K), hits GO
// 3. Scraper types HS codes + clicks Search for each batch
// 4. Paginates through results, saves to CSV
// 5. Filters persist across batches within the same session
//
// Usage:
//   node scrape_category.js --category steel
//   node scrape_category.js --category all
//   node scrape_category.js --status

const fs   = require('fs');
const path = require('path');
const cfg  = require('./config');
const { CATEGORIES, CHAPTER_NAMES, getCategoryChapters } = require('./config_turkey');
const { appendRawRows, sleep, loadCategoryProgress, saveCategoryProgress, loadGlobalDailyRows } = require('./utils');
const bh = require('./browser_helpers');

const BATCH_SIZE = 6;

const args = process.argv.slice(2);
const statusOnly  = args.includes('--status');
const catIdx      = args.indexOf('--category');
const catArg      = catIdx !== -1 ? args[catIdx + 1] : null;
const chIdx       = args.indexOf('--ch');
const singleCh    = chIdx !== -1 ? parseInt(args[chIdx + 1], 10) : null;

if (statusOnly) {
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
  console.log('');
  process.exit(0);
}

if (!catArg) {
  console.error('Usage: node scrape_category.js --category <name|all> [--ch <chapter>]');
  process.exit(1);
}

const catKeys = catArg === 'all' ? Object.keys(CATEGORIES) : [catArg];

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
  return chunks;
}

(async () => {
  console.log('=== TradeInt Turkey Export Scraper ===');
  console.log(`Categories: ${catKeys.join(', ')}\n`);

  const { browser, page } = await bh.launchBrowser();

  try {
    await bh.loginToTradeInt(page);
    await bh.navigateToHSCodeTab(page);
    await bh.waitForGoSignal();

    let isFirstSearch = true;

    for (const catKey of catKeys) {
      const cat = CATEGORIES[catKey];
      const progress = loadCategoryProgress(catKey);
      const today = new Date().toISOString().slice(0, 10);
      if (progress.date !== today) { progress.date = today; progress.rowsToday = 0; }

      const rawDir = path.join(__dirname, 'raw', cat.dirName);
      fs.mkdirSync(rawDir, { recursive: true });

      const chapters = getCategoryChapters(catKey);
      const chaptersToRun = singleCh ? chapters.filter(c => c === singleCh) : chapters;

      console.log(`\n── ${cat.name} (${chaptersToRun.length} chapters) ──`);

      for (const chNum of chaptersToRun) {
        if (progress.completedChapters.includes(chNum)) {
          console.log(`  [Ch.${chNum}] Already done — skipping`);
          continue;
        }

        const codes = cat.chapters[chNum];
        const chName = CHAPTER_NAMES[chNum] || `Chapter_${chNum}`;
        const outFile = path.join(rawDir, `chapter_${String(chNum).padStart(2, '0')}.csv`);
        const batches = chunkArray(codes, BATCH_SIZE);

        console.log(`\n  [Ch.${chNum}] ${chName} — ${codes.length} codes in ${batches.length} batches`);

        const startBatch = (progress.inProgressChapter === chNum && progress.inProgressBatch > 0)
          ? progress.inProgressBatch : 0;

        let chapterRows = 0;
        let headerWritten = fs.existsSync(outFile);
        progress.inProgressChapter = chNum;

        for (let bIdx = startBatch; bIdx < batches.length; bIdx++) {
          const batch = batches[bIdx];
          const searchStr = batch.map(c => String(c).padStart(4, '0')).join(';');

          if (!isFirstSearch) {
            const pause = bh.randomDelay(10000, 20000);
            console.log(`    Pause ${(pause / 1000).toFixed(0)}s...`);
            await sleep(pause);
          }
          isFirstSearch = false;

          console.log(`    Batch ${bIdx + 1}/${batches.length}: ${searchStr}`);
          await bh.typeSearchAndSubmit(page, searchStr);

          const hasRows = await page.waitForFunction(() => {
            const rows = document.querySelectorAll('.el-table__body-wrapper .el-table__row');
            for (const r of rows) { if (!r.closest('.el-table__fixed')) return true; }
            return false;
          }, { timeout: 30000 }).then(() => true).catch(() => false);

          if (!hasRows) {
            console.log(`      No results for batch`);
            progress.inProgressBatch = bIdx + 1;
            progress.inProgressPage = 0;
            saveCategoryProgress(catKey, progress);
            continue;
          }

          await bh.setPageSize(page, 100);
          const total = await bh.readTotalCount(page);
          console.log(`      Total: ${total || '?'} records`);

          let pageNum = 1;
          let batchRows = 0;

          while (true) {
            const rows = await bh.extractTableRows(page);
            if (rows.length === 0) break;

            appendRawRows(outFile, rows, bh.COLUMNS, !headerWritten);
            headerWritten = true;
            batchRows += rows.length;
            chapterRows += rows.length;
            progress.rowsToday += rows.length;
            progress.totalRows += rows.length;
            progress.inProgressBatch = bIdx;
            progress.inProgressPage = pageNum + 1;
            saveCategoryProgress(catKey, progress);

            const pct = total > 0 ? ((batchRows / total) * 100).toFixed(1) : '?';
            console.log(`      Page ${pageNum}: ${rows.length} rows | ${batchRows}/${total || '?'} (${pct}%)`);

            const hasNext = await page.evaluate(() => {
              const btn = document.querySelector('.el-pagination .btn-next');
              return btn && !btn.disabled;
            });
            if (!hasNext) break;

            const delay = 20000 + Math.random() * 40000;
            console.log(`      Waiting ${(delay / 1000).toFixed(0)}s...`);
            await sleep(delay);

            const clicked = await bh.clickNextPage(page);
            if (!clicked) {
              console.log('      Failed to click next — stopping batch');
              break;
            }
            pageNum++;
          }

          console.log(`      Batch done: ${batchRows} rows`);
          progress.inProgressBatch = bIdx + 1;
          progress.inProgressPage = 0;
          saveCategoryProgress(catKey, progress);
        }

        progress.completedChapters.push(chNum);
        progress.inProgressChapter = null;
        progress.inProgressBatch = 0;
        progress.inProgressPage = 0;
        saveCategoryProgress(catKey, progress);
        console.log(`  [Ch.${chNum}] Done — ${chapterRows} rows total`);
      }

      const finalProg = loadCategoryProgress(catKey);
      console.log(`\n── ${cat.name}: ${finalProg.totalRows} total rows ──`);
    }
  } catch (err) {
    console.error('\n[Fatal]', err.message);
    console.error(err.stack);
  } finally {
    await browser.close();
  }

  console.log('\n[Done]');
})();
