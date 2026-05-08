#!/usr/bin/env node
// enrich_websites.js — Find official websites for classified exporters
// Uses DuckDuckGo HTML search (no JS needed, works headless)
// Only assigns a domain when HIGH confidence match

const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const INPUT    = path.join(__dirname, 'output', 'master_classified.csv');
const OUTPUT   = path.join(__dirname, 'output', 'master_with_websites.csv');
const PROGRESS = path.join(__dirname, 'website_progress.json');

// Known company → domain mappings (verified manually or well-known)
const KNOWN = {
  'HUGO BOSS': 'hugoboss.com',
  'MAERSK': 'maersk.com',
  'KUEHNE NAGEL': 'kuehne-nagel.com',
  'KUHNE NAGEL': 'kuehne-nagel.com',
  'GEODIS': 'geodis.com',
  'DSV': 'dsv.com',
  'EXPEDITORS': 'expeditors.com',
  'CEVA': 'cevalogistics.com',
  'BORUSAN': 'borusan.com',
  'ECU WORLDWIDE': 'ecuworldwide.com',
  'SHIPCO TRANSPORT': 'shipco.com',
  'DHL': 'dhl.com',
  'ARKAS': 'arkas.com.tr',
  'DP WORLD': 'dpworld.com',
  'SCHENKER': 'dbschenker.com',
  'SAVINO DEL BENE': 'savinodelbene.com',
  'RHENUS': 'rhenus.group',
  'LEVI STRAUSS': 'levistrauss.com',
};

// Domains that are never company websites
const BLACKLIST = [
  'linkedin.com', 'facebook.com', 'twitter.com', 'instagram.com', 'youtube.com',
  'wikipedia.org', 'bloomberg.com', 'crunchbase.com', 'dnb.com', 'zoominfo.com',
  'google.com', 'bing.com', 'amazon.com', 'alibaba.com', 'indiamart.com',
  'tradeindia.com', 'exportersindia.com', 'made-in-turkey.com', 'kompass.com',
  'opencorporates.com', 'importgenius.com', 'panjiva.com', 'zauba.com',
  'glassdoor.com', 'indeed.com', 'trustpilot.com', 'yelp.com',
  'reddit.com', 'quora.com', 'medium.com', 'pinterest.com',
  'tradeint.com', 'volza.com', 'importyeti.com', 'seair.co.in',
];

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Search DuckDuckGo HTML version (no JS needed)
async function searchDDG(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    },
  });
  const html = await resp.text();

  // Extract result URLs from DuckDuckGo HTML results
  const results = [];
  const regex = /class="result__a"[^>]*href="([^"&]+)"/g;
  let match;
  while ((match = regex.exec(html)) !== null) {
    try {
      // DDG wraps URLs in //duckduckgo.com/l/?uddg=ENCODED_URL
      let href = match[1];
      if (href.includes('uddg=')) {
        href = decodeURIComponent(href.split('uddg=')[1]);
      }
      if (href.startsWith('//')) href = 'https:' + href;
      if (!href.startsWith('http')) continue;
      const parsed = new URL(href);
      const domain = parsed.hostname.replace('www.', '');
      if (!BLACKLIST.some(b => domain.includes(b))) {
        results.push(domain);
      }
    } catch {}
  }
  return results;
}

// Check if a domain likely matches the company
function domainMatchesCompany(domain, companyName) {
  const lower = companyName.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const domLower = domain.toLowerCase();
  const words = lower.split(/\s+/).filter(w => w.length > 2);

  // Skip generic suffixes
  const skip = ['ltd', 'sti', 'san', 'tic', 'dis', 'ith', 'ihr', 've', 'a.s', 'gmbh',
                 'llc', 'inc', 'corp', 'limited', 'sirketi', 'anonim', 'hizmetleri'];

  const meaningful = words.filter(w => !skip.includes(w));
  if (meaningful.length === 0) return false;

  // Check if the first meaningful word(s) appear in the domain
  const first = meaningful[0];
  const firstTwo = meaningful.slice(0, 2).join('');

  if (domLower.includes(first) && first.length >= 4) return true;
  if (firstTwo.length >= 5 && domLower.includes(firstTwo)) return true;

  return false;
}

(async () => {
  const content = fs.readFileSync(INPUT, 'utf8').replace(/^\uFEFF/, '');
  const rows = parse(content, { columns: true, skip_empty_lines: true, relax_quotes: true, trim: true });

  // Load progress
  let progress = {};
  if (fs.existsSync(PROGRESS)) {
    progress = JSON.parse(fs.readFileSync(PROGRESS, 'utf8'));
    console.log(`Resuming — ${Object.keys(progress).length} already done`);
  }

  let found = 0, notFound = 0, skipped = 0;

  for (let i = 0; i < rows.length; i++) {
    const name = rows[i].exporter;

    // Skip unknowns
    if (!name || name === 'UNKNOWN' || name === '-') {
      rows[i].website = 'Not found';
      skipped++;
      continue;
    }

    // Check progress cache
    if (progress[name] !== undefined) {
      rows[i].website = progress[name] || 'Not found';
      if (progress[name]) found++; else notFound++;
      continue;
    }

    // Check known mappings first
    const knownMatch = Object.entries(KNOWN).find(([k]) => name.toUpperCase().includes(k));
    if (knownMatch) {
      rows[i].website = knownMatch[1];
      progress[name] = knownMatch[1];
      found++;
      console.log(`[${i + 1}/646] ${name} → ${knownMatch[1]} (known)`);
      continue;
    }

    // Skip logistics companies (we already know who they are)
    if (rows[i].category === 'LOGISTICS') {
      rows[i].website = 'Not found';
      progress[name] = '';
      skipped++;
      continue;
    }

    // Search DuckDuckGo
    try {
      const query = `"${name}" Turkey official website`;
      const results = await searchDDG(query);

      let matched = null;
      for (const domain of results.slice(0, 5)) {
        if (domainMatchesCompany(domain, name)) {
          matched = domain;
          break;
        }
      }

      if (matched) {
        rows[i].website = matched;
        progress[name] = matched;
        found++;
        console.log(`[${i + 1}/646] ${name} → ${matched}`);
      } else {
        // Try a second search without quotes
        const results2 = await searchDDG(`${name} Turkey textile company`);
        for (const domain of results2.slice(0, 3)) {
          if (domainMatchesCompany(domain, name)) {
            matched = domain;
            break;
          }
        }
        if (matched) {
          rows[i].website = matched;
          progress[name] = matched;
          found++;
          console.log(`[${i + 1}/646] ${name} → ${matched} (2nd search)`);
        } else {
          rows[i].website = 'Not found';
          progress[name] = '';
          notFound++;
          if (i < 100 || i % 50 === 0) console.log(`[${i + 1}/646] ${name} → Not found`);
        }
      }
    } catch (e) {
      rows[i].website = 'Not found';
      progress[name] = '';
      notFound++;
    }

    // Save every 20
    if (i % 20 === 0) {
      fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
      saveCSV(rows);
    }

    await sleep(2000); // 2s between searches
  }

  // Final save
  fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
  saveCSV(rows);

  console.log(`\nDone: ${found} found, ${notFound} not found, ${skipped} skipped`);
  console.log(`Saved to ${OUTPUT}`);

  function saveCSV(data) {
    const columns = [
      'exporter', 'website', 'category', 'confidence', 'reason',
      'hs_codes', 'shipment_count', 'total_value_usd', 'avg_value_usd',
      'top_destinations', 'first_shipment_date', 'last_shipment_date',
    ];
    fs.writeFileSync(OUTPUT, stringify(data, { header: true, columns }));
  }
})();
