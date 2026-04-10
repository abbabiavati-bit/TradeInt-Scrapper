#!/usr/bin/env node
// run.js — entry point for TradeInt scraper
//
// Usage:
//   node run.js                  → scrape all HS codes, then run cleaner
//   node run.js --inspect        → headful mode, pauses for selector verification
//   node run.js --hs 6109        → scrape one HS code only (testing)
//   node run.js --clean          → run cleaner only (no scraping)
//   node run.js --status         → show progress without running anything

const path = require('path');
const fs   = require('fs');
const { loadProgress } = require('./utils');

const args    = process.argv.slice(2);
const inspect = args.includes('--inspect');
const cleanOnly = args.includes('--clean');
const statusOnly = args.includes('--status');
const hsIdx  = args.indexOf('--hs');
const singleHs = hsIdx !== -1 ? args[hsIdx + 1] : null;

// ─── Status report ────────────────────────────────────────────────────────────
if (statusOnly) {
  const cfg = require('./config');
  const progress = loadProgress();
  console.log('\n=== TradeInt Scraper Status ===');
  console.log(`Date:          ${progress.date}`);
  console.log(`Rows today:    ${progress.rowsToday} / ${cfg.DAILY_ROW_CAP}`);
  console.log(`Completed:     ${progress.completed.length} HS codes`);
  console.log(`In progress:   ${Object.keys(progress.inProgress).length} HS codes`);
  const total = cfg.HS_CODES_ALL.length;
  const done  = progress.completed.length;
  console.log(`Remaining:     ${total - done} / ${total} HS codes`);
  if (Object.keys(progress.inProgress).length > 0) {
    console.log('In-progress HS codes:');
    for (const [hs, pg] of Object.entries(progress.inProgress)) {
      console.log(`  HS ${hs} → resume at page ${pg}`);
    }
  }
  // Show raw file stats
  const rawDir = path.join(__dirname, 'raw');
  if (fs.existsSync(rawDir)) {
    const rawFiles = fs.readdirSync(rawDir).filter(f => f.endsWith('.csv'));
    let totalRawRows = 0;
    for (const f of rawFiles) {
      const lines = fs.readFileSync(path.join(rawDir, f), 'utf8').split('\n').filter(Boolean);
      totalRawRows += Math.max(0, lines.length - 1); // subtract header
    }
    console.log(`\nRaw files:     ${rawFiles.length} files, ~${totalRawRows} rows`);
  }
  process.exit(0);
}

// ─── Clean only ───────────────────────────────────────────────────────────────
if (cleanOnly) {
  console.log('[run.js] Running cleaner only...\n');
  require('./cleaner');
  return;
}

// ─── Full run ─────────────────────────────────────────────────────────────────
(async () => {
  const { runScraper } = require('./scraper');

  console.log('=================================================');
  console.log('  TradeInt Scraper — Bill of Lading Data');
  console.log('=================================================');
  if (inspect)  console.log('  Mode: INSPECT (headful, pauses for verification)');
  if (singleHs) console.log(`  Mode: Single HS code ${singleHs}`);
  console.log('');

  try {
    const result = await runScraper({ inspect, singleHs });

    if (!result.capped) {
      // Auto-run cleaner after successful scrape session
      console.log('\n[run.js] Scraping done — running cleaner...\n');
      // Require dynamically so cleaner runs after scraper completes
      require('./cleaner');
    }
  } catch (err) {
    console.error('\n[run.js] Fatal error:', err.message);
    if (inspect) {
      console.error(err.stack);
    }
    console.error('\nTroubleshooting:');
    console.error('  1. Run with --inspect flag to see the browser and identify selector issues');
    console.error('  2. Check your .env credentials are correct');
    console.error('  3. Verify TradeInt is accessible and your account is active');
    process.exit(1);
  }
})();
