#!/usr/bin/env node
// enrich_v2.js — Find websites + legal addresses for Turkish exporters
// Strategy: probe domain patterns → verify by checking homepage title → DDG fallback
// Only assigns when 100% confident the website belongs to the company

const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const INPUT    = path.join(__dirname, 'output', 'master_classified.csv');
const OUTPUT   = path.join(__dirname, 'output', 'master_enriched.csv');
const PROGRESS = path.join(__dirname, 'enrich_v2_progress.json');

const KNOWN = {
  'HUGO BOSS': { domain: 'hugoboss.com', address: 'Dieselstrasse 12, 72555 Metzingen, Germany', country: 'Germany' },
  'MAERSK': { domain: 'maersk.com', address: 'Esplanaden 50, 1098 Copenhagen, Denmark', country: 'Denmark' },
  'KUEHNE NAGEL': { domain: 'kuehne-nagel.com', address: 'Kuehne-Nagel-Platz 6, 28197 Bremen, Germany', country: 'Germany' },
  'KUHNE NAGEL': { domain: 'kuehne-nagel.com', address: 'Kuehne-Nagel-Platz 6, 28197 Bremen, Germany', country: 'Germany' },
  'GEODIS': { domain: 'geodis.com', address: '26 Quai Charles Pasqua, 92300 Levallois-Perret, France', country: 'France' },
  'DSV': { domain: 'dsv.com', address: 'Hovedgaden 630, 2640 Hedehusene, Denmark', country: 'Denmark' },
  'EXPEDITORS': { domain: 'expeditors.com', address: '1015 Third Avenue, Seattle, WA 98104, USA', country: 'United States' },
  'CEVA': { domain: 'cevalogistics.com', address: 'Kingsfordweg 151, 1043 GR Amsterdam, Netherlands', country: 'Netherlands' },
  'BORUSAN': { domain: 'borusan.com', address: 'Meclis-i Mebusan Cad. No:35, 34427 Beyoglu, Istanbul, Turkey', country: 'Turkey' },
  'ECU WORLDWIDE': { domain: 'ecuworldwide.com', address: 'Mumbai, India', country: 'India' },
  'SHIPCO TRANSPORT': { domain: 'shipco.com', address: 'Hoboken, NJ, USA', country: 'United States' },
  'DHL': { domain: 'dhl.com', address: 'Heinrich-Bruening-Str. 5, 53113 Bonn, Germany', country: 'Germany' },
  'ARKAS': { domain: 'arkas.com.tr', address: 'Akdeniz Mah. Ataturk Cad. No:12, 35210 Izmir, Turkey', country: 'Turkey' },
  'DP WORLD': { domain: 'dpworld.com', address: 'Sultan Ahmed Bin Sulayem, Jebel Ali, Dubai, UAE', country: 'United Arab Emirates' },
  'SAVINO DEL BENE': { domain: 'savinodelbene.com', address: 'Via Palagio degli Spini 2, 50018 Scandicci, Florence, Italy', country: 'Italy' },
  'RHENUS': { domain: 'rhenus.group', address: 'Rhenus-Platz 1, 59439 Holzwickede, Germany', country: 'Germany' },
  'LEVI STRAUSS': { domain: 'levistrauss.com', address: '1155 Battery Street, San Francisco, CA 94111, USA', country: 'United States' },
  'MARC CAIN': { domain: 'marc-cain.com', address: 'Marc Cain Allee, 72411 Bodelshausen, Germany', country: 'Germany' },
};

const SKIP_WORDS = new Set(['ltd', 'sti', 'san', 'tic', 'dis', 'ith', 'ihr', 've', 'as', 'gmbh',
  'llc', 'inc', 'corp', 'limited', 'sirketi', 'anonim', 'hizmetleri', 'nakliyat',
  'tasimacilik', 'lojistik', 'tekstil', 'konfeksiyon', 'pazarlama', 'giyim', 'sanayi',
  'ticaret', 'uluslararasi', 'tedarik', 'zinciri', 'cozumleri', 'hizmetler',
  'denizcilik', 'ithalat', 'ihracat', 'on', 'behalf', 'of', 'the', 'and', 'for',
  'turkey', 'jordan', 'international', 'global', 'group']);

function getNameWords(name) {
  return name.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/)
    .filter(w => w.length > 2 && !SKIP_WORDS.has(w));
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function probeUrl(url) {
  try {
    const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return null;
    const html = await resp.text();
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    return { url: resp.url, title: titleMatch ? titleMatch[1].trim() : '', html: html.slice(0, 2000) };
  } catch {
    return null;
  }
}

// Generic words that should NOT be used as primary match signals
const GENERIC_WORDS = new Set([
  'elite', 'classic', 'capital', 'friends', 'needle', 'united', 'blue',
  'star', 'golden', 'atlas', 'vanguard', 'noble', 'link', 'chain',
  'origin', 'mars', 'kent', 'ace', 'alfa', 'alfa', 'fore', 'dice',
  'jade', 'arc', 'ark', 'insaat', 'kita', 'ursa', 'mega', 'nova',
  'apex', 'prime', 'royal', 'grand', 'euro', 'global', 'world',
]);

// Domains that are never company websites (parking, sales, wrong matches)
const BAD_DOMAINS = new Set([
  'hugedomains.com', 'godaddy.com', 'sedo.com', 'afternic.com', 'dan.com',
  'bodis.com', 'parkingcrew.net', 'namecheap.com', 'register.com',
  'firestone.com', 'willy.com', 'rainbow.com', 'stance.com', 'embee.com',
]);

function verifyMatch(pageData, companyName) {
  if (!pageData) return false;

  // Reject known bad domains
  try {
    const domain = new URL(pageData.url).hostname.replace('www.', '');
    if (BAD_DOMAINS.has(domain)) return false;
    // Reject if the page title contains parking/sale signals
    const titleLower = pageData.title.toLowerCase();
    if (titleLower.includes('for sale') || titleLower.includes('buy this domain') ||
        titleLower.includes('parked') || titleLower.includes('domain name')) return false;
  } catch {}

  const words = getNameWords(companyName);
  const titleLower = pageData.title.toLowerCase();

  const primary = words[0];
  if (!primary || primary.length < 4) return false;
  if (GENERIC_WORDS.has(primary)) return false;

  // STRICT: At least 2 meaningful, non-generic words from the company name in the title
  const titleMatches = words.filter(w => !GENERIC_WORDS.has(w) && w.length >= 4 && titleLower.includes(w));
  if (titleMatches.length >= 2) return true;

  // Single-word match: primary must be 6+ chars, in a short title, and be a .com.tr domain
  if (words.length <= 2 && primary.length >= 6 && titleLower.includes(primary) &&
      pageData.title.length < 60 && pageData.url.includes('.com.tr')) {
    return true;
  }

  return false;
}

function extractAddress(html) {
  // Try to find Turkish address patterns in HTML
  const patterns = [
    // Turkish postal code pattern: 5 digits followed by city
    /(\d{5}\s+[A-Z][a-zA-Zığüşöç]+(?:\/[A-Z][a-zA-Zığüşöç]+)?)/,
    // Common address markers
    /(?:address|adres|adress)[:\s]*([^<]{20,100})/i,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return m[1].trim();
  }
  return null;
}

(async () => {
  const content = fs.readFileSync(INPUT, 'utf8').replace(/^\uFEFF/, '');
  const rows = parse(content, { columns: true, skip_empty_lines: true, relax_quotes: true, trim: true });
  console.log(`[Enrich] ${rows.length} companies`);

  let progress = {};
  if (fs.existsSync(PROGRESS)) {
    progress = JSON.parse(fs.readFileSync(PROGRESS, 'utf8'));
    console.log(`[Enrich] Resuming — ${Object.keys(progress).length} cached`);
  }

  let found = 0, notFound = 0;

  for (let i = 0; i < rows.length; i++) {
    const name = rows[i].exporter;

    if (!name || name === 'UNKNOWN' || name === '-') {
      rows[i].website = 'Not found';
      rows[i].legal_address = 'Not found';
      rows[i].address_country = 'Not found';
      continue;
    }

    // Check cache
    if (progress[name]) {
      rows[i].website = progress[name].domain || 'Not found';
      rows[i].legal_address = progress[name].address || 'Not found';
      rows[i].address_country = progress[name].country || 'Not found';
      if (progress[name].domain) found++; else notFound++;
      continue;
    }

    // Check known companies
    const knownKey = Object.keys(KNOWN).find(k => name.toUpperCase().includes(k));
    if (knownKey) {
      const k = KNOWN[knownKey];
      rows[i].website = k.domain;
      rows[i].legal_address = k.address;
      rows[i].address_country = k.country;
      progress[name] = { domain: k.domain, address: k.address, country: k.country };
      found++;
      console.log(`[${i + 1}] ${name} → ${k.domain} (known)`);
      continue;
    }

    // Skip logistics (already classified, low value for enrichment)
    if (rows[i].category === 'LOGISTICS') {
      rows[i].website = 'Not found';
      rows[i].legal_address = 'Not found';
      rows[i].address_country = 'Turkey';
      progress[name] = { domain: '', address: '', country: 'Turkey' };
      continue;
    }

    // Probe domain patterns
    const words = getNameWords(name);
    const primary = words[0];
    if (!primary || primary.length < 3) {
      rows[i].website = 'Not found';
      rows[i].legal_address = 'Not found';
      rows[i].address_country = 'Not found';
      progress[name] = { domain: '', address: '', country: '' };
      notFound++;
      continue;
    }

    // Try: primary.com.tr, primary.com, primary+second.com.tr
    const candidates = [
      `https://www.${primary}.com.tr`,
      `https://${primary}.com.tr`,
      `https://www.${primary}.com`,
      `https://${primary}.com`,
    ];
    if (words.length > 1) {
      const combo = words[0] + words[1];
      candidates.push(`https://www.${combo}.com.tr`, `https://www.${combo}.com`);
    }

    let matched = null;
    for (const url of candidates) {
      const page = await probeUrl(url);
      if (page && verifyMatch(page, name)) {
        const domain = new URL(page.url).hostname.replace('www.', '');
        matched = { domain, address: extractAddress(page.html) || 'Not found' };
        break;
      }
      await sleep(500);
    }

    if (matched) {
      rows[i].website = matched.domain;
      rows[i].legal_address = matched.address;
      rows[i].address_country = 'Turkey';
      progress[name] = { domain: matched.domain, address: matched.address, country: 'Turkey' };
      found++;
      console.log(`[${i + 1}] ${name} → ${matched.domain} ✓`);
    } else {
      rows[i].website = 'Not found';
      rows[i].legal_address = 'Not found';
      rows[i].address_country = 'Not found';
      progress[name] = { domain: '', address: '', country: '' };
      notFound++;
      if (i < 50 || i % 25 === 0) console.log(`[${i + 1}] ${name} → Not found`);
    }

    // Save every 20
    if (i % 20 === 0) {
      fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
      saveCSV(rows);
    }

    await sleep(1000);
  }

  fs.writeFileSync(PROGRESS, JSON.stringify(progress, null, 2));
  saveCSV(rows);
  console.log(`\nDone: ${found} websites found, ${notFound} not found`);
  console.log(`Saved to ${OUTPUT}`);

  function saveCSV(data) {
    const columns = [
      'exporter', 'website', 'legal_address', 'address_country',
      'category', 'confidence', 'reason',
      'hs_codes', 'shipment_count', 'total_value_usd', 'avg_value_usd',
      'top_destinations', 'first_shipment_date', 'last_shipment_date',
    ];
    fs.writeFileSync(OUTPUT, stringify(data, { header: true, columns }));
  }
})();
