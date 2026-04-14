#!/usr/bin/env node
// merge.js — Merge manual TradeInt export + scraper data, deduplicate, then run cleaner
//
// Usage: node merge.js
//
// Reads:
//   ~/Downloads/tradeint_bl_turkey_clean.csv  (manual export, DD/MM/YYYY dates)
//   raw/all_codes.csv                         (scraper output, YYYY-MM-DD dates)
//
// Writes:
//   raw/merged.csv                            (deduplicated, normalised)
//
// Then runs cleaner.js → output/master_clean.csv

const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const MANUAL_PATH  = path.join(require('os').homedir(), 'Downloads', 'tradeint_bl_turkey_clean.csv');
const SCRAPER_PATH = path.join(__dirname, 'raw', 'backup', 'all_codes.csv');
const OUT_PATH     = path.join(__dirname, 'raw', 'merged.csv');

const COLUMNS = [
  'date', 'source_country', 'importer', 'exporter', 'hs_code',
  'product_description', 'quantity', 'weight', 'value_usd',
  'country_of_origin', 'country_of_destination',
  'port_of_loading', 'port_of_discharge', 'bl_number', 'data_type',
];

// ─── Normalise column names (same logic as cleaner.js) ──────────────────────
function normaliseCol(header) {
  const MAP = {
    '#':                      'row_num',
    'date':                   'date',
    'source country':         'source_country',
    'importer':               'importer',
    'exporter':               'exporter',
    'hs code':                'hs_code',
    'product description':    'product_description',
    'quantity':               'quantity',
    'weight':                 'weight',
    'value (us$)':            'value_usd',
    'value':                  'value_usd',
    'value_usd':              'value_usd',
    'country of origin':      'country_of_origin',
    'country of destination':  'country_of_destination',
    'port of loading':        'port_of_loading',
    'port of discharge':      'port_of_discharge',
    'b/l number':             'bl_number',
    'data type':              'data_type',
  };
  return MAP[header.toLowerCase().trim()] || header.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

// ─── Parse DD/MM/YYYY → YYYY-MM-DD ─────────────────────────────────────────
function normaliseDate(str) {
  if (!str || str === '-') return '-';
  // Already YYYY-MM-DD?
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  // DD/MM/YYYY
  const parts = str.split('/');
  if (parts.length === 3) {
    const [d, m, y] = parts;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return str;
}

// ─── Normalise value (strip commas, currency symbols) ───────────────────────
function normaliseValue(str) {
  if (!str || str === '-') return '-';
  return str.replace(/[^0-9.]/g, '');
}

// ─── Build dedup key ────────────────────────────────────────────────────────
function dedupKey(row) {
  return [
    row.date,
    (row.exporter || '-').toUpperCase().trim(),
    (row.hs_code || '').replace(/[^0-9]/g, ''),
    normaliseValue(row.value_usd),
  ].join('|');
}

// ─── Read and normalise a CSV file ──────────────────────────────────────────
function readCSV(filePath, label) {
  const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const rows = parse(content, {
    columns: header => header.map(normaliseCol),
    skip_empty_lines: true,
    relax_quotes: true,
    trim: true,
  });
  console.log(`[Merge] ${label}: ${rows.length} rows`);
  return rows;
}

// ─── Main ───────────────────────────────────────────────────────────────────
console.log('[Merge] Merging manual export + scraper data...\n');

const manualRows  = readCSV(MANUAL_PATH, 'Manual export');
const scraperRows = readCSV(SCRAPER_PATH, 'Scraper raw');

// Normalise all rows to same format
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

const keyToRow = new Map();

// Add manual rows first — they have product_description (100%) and port_of_loading (67%)
for (const row of manualRows) {
  const norm = normaliseRow(row);
  const key = dedupKey(norm);
  if (!keyToRow.has(key)) {
    keyToRow.set(key, norm);
  }
}
const manualCount = keyToRow.size;

// Add scraper rows — for duplicates, fill in any fields the manual row is missing
let scraperOnlyCount = 0;
let enrichedCount = 0;
for (const row of scraperRows) {
  const norm = normaliseRow(row);
  const key = dedupKey(norm);
  if (!keyToRow.has(key)) {
    keyToRow.set(key, norm);
    scraperOnlyCount++;
  } else {
    // Merge: for each field, prefer non-empty value
    const existing = keyToRow.get(key);
    let patched = false;
    for (const col of COLUMNS) {
      if ((!existing[col] || existing[col] === '-') && norm[col] && norm[col] !== '-') {
        existing[col] = norm[col];
        patched = true;
      }
    }
    if (patched) enrichedCount++;
  }
}

const merged = [...keyToRow.values()];

// Sort by date desc, then value desc
merged.sort((a, b) => {
  if (a.date !== b.date) return b.date.localeCompare(a.date);
  const va = parseFloat(a.value_usd) || 0;
  const vb = parseFloat(b.value_usd) || 0;
  return vb - va;
});

console.log(`\n[Merge] Results:`);
console.log(`  Manual rows:          ${manualCount}`);
console.log(`  Scraper-only rows:    ${scraperOnlyCount}`);
console.log(`  Overlaps enriched:    ${enrichedCount} (best fields from both sources)`);
console.log(`  Duplicates removed:   ${manualRows.length + scraperRows.length - merged.length}`);
console.log(`  Total merged:         ${merged.length}`);

// Write merged CSV
const csv = stringify(merged, { header: true, columns: COLUMNS });
fs.writeFileSync(OUT_PATH, csv);
console.log(`\n[Merge] Written to: ${OUT_PATH}`);


// Run cleaner on merged data
console.log('\n[Merge] Running cleaner on merged data...\n');
require('./cleaner');
