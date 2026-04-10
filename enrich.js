#!/usr/bin/env node
// enrich.js — Find websites + addresses for all classified exporters
// Uses Bing search via Playwright to find official company websites
// Saves progressively to output/master_enriched.csv

const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const INPUT      = path.join(__dirname, 'output', 'master_classified.csv');
const OUTPUT     = path.join(__dirname, 'output', 'master_enriched.csv');
const PROGRESS   = path.join(__dirname, 'enrich_progress.json');
const DELAY_MS   = 3000; // 3s between searches to avoid rate limiting

(async () => {
  // Load data
  const content = fs.readFileSync(INPUT, 'utf8').replace(/^\uFEFF/, '');
  const rows = parse(content, { columns: true, skip_empty_lines: true, relax_quotes: true, trim: true });
  console.log(`[Enrich] ${rows.length} companies to enrich`);

  // Load progress
  let progress = {};
  if (fs.existsSync(PROGRESS)) {
    progress = JSON.parse(fs.readFileSync(PROGRESS, 'utf8'));
    console.log(`[Enrich] Resuming — ${Object.keys(progress).length} already done`);
  }

  // Launch browser
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  let enriched = 0;
  let notFound = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const name = row.exporter;

    // Skip if already done
    if (progress[name]) {
      row.website = progress[name].website || 'Not found';
      row.legal_address = progress[name].address || 'Not found';
      row.address_country = progress[name].country || 'Not found';
      continue;
    }

    // Skip UNKNOWN
    if (name === 'UNKNOWN' || name === '-' || !name) {
      row.website = 'Not found';
      row.legal_address = 'Not found';
      row.address_country = 'Turkey';
      progress[name] = { website: 'Not found', address: 'Not found', country: 'Turkey' };
      notFound++;
      continue;
    }

    // Search Bing for company website
    try {
      const query = `"${name}" Turkey company official website`;
      await page.goto(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
        waitUntil: 'domcontentloaded', timeout: 15000,
      });
      await page.waitForTimeout(1500);

      // Extract first organic result URL
      const result = await page.evaluate((companyName) => {
        const links = document.querySelectorAll('#b_results .b_algo h2 a, .b_algo .b_caption cite');
        const lower = companyName.toLowerCase().replace(/[^a-z0-9]/g, '');

        // Look through search results for a likely company website
        const candidates = [];
        for (const link of links) {
          const href = link.href || link.textContent || '';
          try {
            const url = new URL(href.startsWith('http') ? href : `https://${href}`);
            const domain = url.hostname.replace('www.', '');
            // Skip known non-company domains
            if (['linkedin.com', 'facebook.com', 'twitter.com', 'instagram.com',
                 'youtube.com', 'wikipedia.org', 'bloomberg.com', 'crunchbase.com',
                 'dnb.com', 'zoominfo.com', 'bing.com', 'google.com', 'amazon.com',
                 'alibaba.com', 'made-in-turkey.com', 'exportersindia.com',
                 'indiamart.com', 'tradeindia.com', 'kompass.com'].some(d => domain.includes(d))) {
              continue;
            }
            candidates.push(domain);
          } catch {}
        }
        return candidates[0] || 'Not found';
      }, name);

      row.website = result;
      row.legal_address = 'Not found'; // Would need website visit for this
      row.address_country = 'Turkey';  // We know they're Turkish exporters

      progress[name] = { website: result, address: 'Not found', country: 'Turkey' };
      enriched++;

      if (result !== 'Not found') {
        console.log(`[${i + 1}/${rows.length}] ${name} → ${result}`);
      } else {
        console.log(`[${i + 1}/${rows.length}] ${name} → Not found`);
        notFound++;
      }
    } catch (e) {
      row.website = 'Not found';
      row.legal_address = 'Not found';
      row.address_country = 'Turkey';
      progress[name] = { website: 'Not found', address: 'Not found', country: 'Turkey' };
      notFound++;
      console.log(`[${i + 1}/${rows.length}] ${name} → ERROR: ${e.message.slice(0, 50)}`);
    }

    // Save progress every 10 companies
    if (i % 10 === 0) {
      fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
      // Also save partial CSV
      saveOutput(rows.slice(0, i + 1));
    }

    await page.waitForTimeout(DELAY_MS);
  }

  // Final save
  fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
  saveOutput(rows);

  console.log(`\n[Enrich] Done: ${enriched} enriched, ${notFound} not found`);
  console.log(`[Enrich] Saved to ${OUTPUT}`);

  await browser.close();
})().catch(e => {
  console.error('Fatal:', e.message);
  process.exit(1);
});

function saveOutput(rows) {
  const columns = [
    'exporter', 'website', 'legal_address', 'address_country',
    'category', 'confidence', 'reason',
    'hs_codes', 'shipment_count', 'total_value_usd', 'avg_value_usd',
    'top_destinations', 'first_shipment_date', 'last_shipment_date',
  ];
  const csv = stringify(rows, { header: true, columns });
  fs.writeFileSync(OUTPUT, csv);
}
