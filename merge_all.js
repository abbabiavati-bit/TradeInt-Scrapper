#!/usr/bin/env node
// merge_all.js — Merge ALL data sources into one deduplicated dataset
// Priority: DOM-scraped rows first (all 15 fields), then manual export, then API scraper
// For overlapping rows, fills in missing fields from whichever source has them

require('dotenv').config();
const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

const OUT_PATH = path.join(__dirname, 'raw', 'merged.csv');

// ─── Sources to merge (in priority order — first source wins for dupes) ─────
const SOURCES = [
  // DOM scraped — has all 15 fields
  { path: path.join(__dirname, 'raw', 'all_codes.csv'), label: 'DOM scrape (latest)' },
  { path: path.join(__dirname, 'raw', 'backup', 'all_codes_partial.csv'), label: 'DOM scrape (1800 rows)' },
  // Manual export — has product_description + port_of_loading
  { path: path.join(require('os').homedir(), 'Downloads', 'tradeint_bl_turkey_clean.csv'), label: 'Manual export' },
  // API scraper — missing product_description + port_of_loading but has other fields
  { path: path.join(__dirname, 'raw', 'backup', 'all_codes.csv'), label: 'API scraper' },
];

function normaliseCol(header) {
  const MAP = {
    '#': 'row_num', 'date': 'date', 'source country': 'source_country',
    'importer': 'importer', 'exporter': 'exporter', 'hs code': 'hs_code',
    'product description': 'product_description', 'quantity': 'quantity',
    'weight': 'weight', 'value (us$)': 'value_usd', 'value': 'value_usd',
    'value_usd': 'value_usd', 'country of origin': 'country_of_origin',
    'country of destination': 'country_of_destination',
    'port of loading': 'port_of_loading', 'port of discharge': 'port_of_discharge',
    'b/l number': 'bl_number', 'data type': 'data_type',
  };
  return MAP[header.toLowerCase().trim()] || header.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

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

function normaliseRow(row) {
  return {
    date:                   normaliseDate(row.date),
    source_country:         (row.source_country || '-').toUpperCase().trim(),
    importer:               (row.importer || '-').trim(),
    exporter:               (row.exporter || '-').trim(),
    hs_code:                (row.hs_code || '-').trim(),
    product_description:    (row.product_description || '-').trim().slice(0, 500),
    quantity:               (row.quantity || '-').trim(),
    weight:                 (row.weight || '-').trim(),
    value_usd:              normaliseValue(row.value_usd) || '-',
    country_of_origin:      (row.country_of_origin || '-').toUpperCase().trim(),
    country_of_destination: (row.country_of_destination || '-').toUpperCase().trim(),
    port_of_loading:        (row.port_of_loading || '-').toUpperCase().trim(),
    port_of_discharge:      (row.port_of_discharge || '-').toUpperCase().trim(),
    bl_number:              (row.bl_number || '-').trim(),
    data_type:              'B/L',
  };
}

function dedupKey(row) {
  return [
    row.date,
    (row.exporter || '-').toUpperCase().trim(),
    (row.hs_code || '').replace(/[^0-9]/g, ''),
    normaliseValue(row.value_usd),
  ].join('|');
}

function readCSV(filePath) {
  const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return parse(content, {
    columns: header => header.map(normaliseCol),
    skip_empty_lines: true,
    relax_quotes: true,
    trim: true,
  });
}

// ─── Main ───────────────────────────────────────────────────────────────────
console.log('[Merge] Combining all data sources...\n');

const keyToRow = new Map();
let totalInput = 0;

for (const src of SOURCES) {
  if (!fs.existsSync(src.path)) {
    console.log(`  ${src.label}: SKIPPED (file not found)`);
    continue;
  }
  const rows = readCSV(src.path);
  let added = 0, enriched = 0;

  for (const row of rows) {
    const norm = normaliseRow(row);
    const key = dedupKey(norm);
    if (!keyToRow.has(key)) {
      keyToRow.set(key, norm);
      added++;
    } else {
      // Fill in missing fields from this source
      const existing = keyToRow.get(key);
      let patched = false;
      for (const col of COLUMNS) {
        if ((!existing[col] || existing[col] === '-') && norm[col] && norm[col] !== '-') {
          existing[col] = norm[col];
          patched = true;
        }
      }
      if (patched) enriched++;
    }
  }

  totalInput += rows.length;
  console.log(`  ${src.label}: ${rows.length} rows → ${added} new, ${enriched} enriched`);
}

const merged = [...keyToRow.values()];
merged.sort((a, b) => {
  if (a.date !== b.date) return b.date.localeCompare(a.date);
  const va = parseFloat(a.value_usd) || 0;
  const vb = parseFloat(b.value_usd) || 0;
  return vb - va;
});

console.log(`\n[Merge] Results:`);
console.log(`  Total input rows:     ${totalInput}`);
console.log(`  Duplicates removed:   ${totalInput - merged.length}`);
console.log(`  Final merged:         ${merged.length}`);

// Write
const csv = stringify(merged, { header: true, columns: COLUMNS });
fs.writeFileSync(OUT_PATH, csv);
console.log(`  Written to: ${OUT_PATH}`);

// Verify fill rates
console.log(`\n  Fill rates:`);
for (const col of COLUMNS) {
  const filled = merged.filter(r => r[col] && r[col] !== '-').length;
  console.log(`    ${col.padEnd(24)} ${filled}/${merged.length} (${Math.round(filled/merged.length*100)}%)`);
}

// Run cleaner
console.log('\n[Merge] Running cleaner...\n');
require('./cleaner');
