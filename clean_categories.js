#!/usr/bin/env node
// clean_categories.js — Category-aware cleaner for Turkey export data
//
// Usage:
//   node clean_categories.js --category agricultural    # one category
//   node clean_categories.js --category all             # all categories

const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');
const cfg = require('./config');
const { CATEGORIES, CHAPTER_NAMES } = require('./config_turkey');

const args   = process.argv.slice(2);
const catIdx = args.indexOf('--category');
const catArg = catIdx !== -1 ? args[catIdx + 1] : null;

if (!catArg) {
  console.error('Usage: node clean_categories.js --category <name|all>');
  console.error('Categories:', Object.keys(CATEGORIES).join(', '));
  process.exit(1);
}

const catKeys = catArg === 'all' ? Object.keys(CATEGORIES) : [catArg];
for (const k of catKeys) {
  if (!CATEGORIES[k]) { console.error(`Unknown category: ${k}`); process.exit(1); }
}

// ─── Output columns ──────────────────────────────────────────────────────────

const MASTER_COLUMNS = [
  'exporter', 'hs_codes', 'shipment_count', 'total_value_usd', 'avg_value_usd',
  'top_destinations', 'ports_of_loading', 'first_shipment_date', 'last_shipment_date',
  'product_sample',
];

// ─── Helpers (from cleaner.js) ───────────────────────────────────────────────

function normaliseColName(header) {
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
  const lower = header.toLowerCase().trim();
  return MAP[lower] || lower.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function normaliseExporterName(name) {
  return name.toUpperCase().replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

function parseDate(str) {
  const parts = str.split(/[\/\-\.]/);
  if (parts.length === 3) {
    const [a, b, c] = parts.map(Number);
    if (a <= 31 && b <= 12 && c > 1000) {
      return `${c}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
    }
    if (a > 12 || a > 31) return str;
    return `${c}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
  }
  return str;
}

// ─── Aggregation (same logic as cleaner.js) ──────────────────────────────────

function aggregateByExporter(rows) {
  const exporterMap = new Map();

  for (const row of rows) {
    const key = normaliseExporterName(row.exporter);
    if (!exporterMap.has(key)) {
      exporterMap.set(key, {
        exporter:       row.exporter.trim(),
        hs_codes:       new Set(),
        shipment_count: 0,
        total_value:    0,
        destinations:   new Map(),
        ports:          new Set(),
        dates:          [],
        product_sample: '',
      });
    }

    const agg = exporterMap.get(key);
    const hsCode = (row.hs_code || '').replace(/[^0-9]/g, '');
    if (hsCode) agg.hs_codes.add(hsCode);
    agg.shipment_count++;

    const val = parseFloat((row.value_usd || '').replace(/[^0-9.]/g, ''));
    if (!isNaN(val)) agg.total_value += val;

    const dest = (row.country_of_destination || '').trim();
    if (dest && dest !== '-') {
      agg.destinations.set(dest, (agg.destinations.get(dest) || 0) + (isNaN(val) ? 0 : val));
    }

    const port = (row.port_of_loading || '').trim();
    if (port && port !== '-') agg.ports.add(port);

    const dateStr = (row.date || '').trim();
    if (dateStr && dateStr !== '-') agg.dates.push(parseDate(dateStr));

    if (!agg.product_sample && row.product_description && row.product_description !== '-') {
      agg.product_sample = row.product_description.trim().slice(0, 200);
    }
  }

  const outputRows = [];
  for (const [, agg] of exporterMap) {
    const sortedDests = [...agg.destinations.entries()]
      .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c);
    const sortedDates = agg.dates.filter(Boolean).sort();
    const totalVal = Math.round(agg.total_value);
    const avgVal = agg.shipment_count > 0 ? Math.round(agg.total_value / agg.shipment_count) : 0;

    outputRows.push({
      exporter:             agg.exporter,
      hs_codes:             [...agg.hs_codes].sort().join(', '),
      shipment_count:       agg.shipment_count,
      total_value_usd:      totalVal,
      avg_value_usd:        avgVal,
      top_destinations:     sortedDests.join(' | '),
      ports_of_loading:     [...agg.ports].join(', '),
      first_shipment_date:  sortedDates[0] || '-',
      last_shipment_date:   sortedDates[sortedDates.length - 1] || '-',
      product_sample:       agg.product_sample || '-',
    });
  }

  return outputRows.sort((a, b) => b.total_value_usd - a.total_value_usd);
}

// ─── Read + filter raw CSVs ──────────────────────────────────────────────────

function readAndFilter(rawDir) {
  const files = fs.readdirSync(rawDir).filter(f => f.endsWith('.csv'));
  if (files.length === 0) return [];

  const allRows = [];
  for (const file of files) {
    let content = fs.readFileSync(path.join(rawDir, file), 'utf8').replace(/^\uFEFF/, '');
    if (!content.trim()) continue;
    try {
      const rows = parse(content, {
        columns: header => header.map(normaliseColName),
        skip_empty_lines: true, relax_quotes: true, trim: true,
      });
      allRows.push(...rows);
      console.log(`    ${file}: ${rows.length} rows`);
    } catch (e) {
      console.warn(`    ${file}: parse error — ${e.message}`);
    }
  }

  // Filter: exporter present, Turkey origin, min value
  return allRows.filter(row => {
    if (!row.exporter || row.exporter.trim() === '-' || row.exporter.trim() === '') return false;
    const origin = (row.country_of_origin || row.source_country || '').toLowerCase();
    if (!origin.includes('turkey') && !origin.includes('türkiye')) return false;
    const val = parseFloat((row.value_usd || '').replace(/[^0-9.]/g, ''));
    if (!isNaN(val) && val < cfg.FILTERS.minValueUSD) return false;
    return true;
  });
}

// ─── Main ────────────────────────────────────────────────────────────────────

console.log('\n=== Turkey Export Cleaner ===\n');

for (const catKey of catKeys) {
  const cat = CATEGORIES[catKey];
  const rawDir = path.join(__dirname, 'raw', cat.dirName);
  const outDir = path.join(__dirname, 'output', cat.dirName);

  console.log(`── ${cat.name} ──`);

  if (!fs.existsSync(rawDir)) {
    console.log('  No raw data directory — skipping\n');
    continue;
  }

  console.log('  Reading raw files:');
  const filtered = readAndFilter(rawDir);
  console.log(`  Total filtered rows: ${filtered.length}`);

  if (filtered.length === 0) {
    console.log('  No data after filtering — skipping\n');
    continue;
  }

  fs.mkdirSync(outDir, { recursive: true });

  // ── Per-HS-code master files ────────────────────────────────────────────
  const byHsCode = new Map();
  for (const row of filtered) {
    const hs = (row.hs_code || '').replace(/[^0-9]/g, '').slice(0, 4);
    if (!hs) continue;
    if (!byHsCode.has(hs)) byHsCode.set(hs, []);
    byHsCode.get(hs).push(row);
  }

  let hsFileCount = 0;
  for (const [hs, rows] of [...byHsCode.entries()].sort()) {
    const agg = aggregateByExporter(rows);
    if (agg.length === 0) continue;

    const fileName = `Turkey_${hs}_Master.csv`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, stringify(agg, { header: true, columns: MASTER_COLUMNS }));
    hsFileCount++;
  }
  console.log(`  Per-HS-code master files: ${hsFileCount}`);

  // ── Combined category file ──────────────────────────────────────────────
  const combined = aggregateByExporter(filtered);
  const combinedFile = path.join(outDir, `${cat.dirName}_Combined.csv`);
  fs.writeFileSync(combinedFile, stringify(combined, { header: true, columns: MASTER_COLUMNS }));
  console.log(`  Combined: ${combined.length} exporters → ${combinedFile}`);

  // Top 5
  console.log('  Top 5 exporters:');
  combined.slice(0, 5).forEach((r, i) => {
    console.log(`    ${i + 1}. ${r.exporter} — $${r.total_value_usd.toLocaleString()} (${r.shipment_count} shipments)`);
  });

  console.log('');
}

console.log('[Done]');
