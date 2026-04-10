// cleaner.js — merge raw CSVs, deduplicate, aggregate into master sheet
//
// Usage:
//   node cleaner.js              → reads raw/, outputs output/master_clean.csv
//   node cleaner.js --input /path/to/dir --output /path/to/out.csv

const fs   = require('fs');
const path = require('path');
const { parse }      = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');
const cfg = require('./config');

// ─── Parse args ───────────────────────────────────────────────────────────────
const args       = process.argv.slice(2);
const inputIdx   = args.indexOf('--input');
const outputIdx  = args.indexOf('--output');
const inputDir   = inputIdx !== -1 ? args[inputIdx + 1] : path.join(__dirname, 'raw');
const outputFile = outputIdx !== -1 ? args[outputIdx + 1] : path.join(__dirname, 'output', 'master_clean.csv');

// ─── Master output columns ────────────────────────────────────────────────────
const MASTER_COLUMNS = [
  'exporter',
  'hs_codes',
  'shipment_count',
  'total_value_usd',
  'avg_value_usd',
  'top_destinations',
  'ports_of_loading',
  'first_shipment_date',
  'last_shipment_date',
  'product_sample',
];

async function runCleaner() {
  console.log('[Cleaner] Reading raw CSV files from', inputDir);

  // ── 1. Read all raw CSVs ──────────────────────────────────────────────────
  const files = fs.readdirSync(inputDir).filter(f => f.endsWith('.csv'));
  if (files.length === 0) {
    console.error('[Cleaner] No CSV files found in', inputDir);
    process.exit(1);
  }
  console.log(`[Cleaner] Found ${files.length} files`);

  const allRows = [];
  for (const file of files) {
    const filePath = path.join(inputDir, file);
    // Strip BOM if present
    let content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!content.trim()) continue;
    try {
      const rows = parse(content, {
        columns: header => header.map(normaliseColName),
        skip_empty_lines: true,
        relax_quotes: true,
        trim: true,
      });
      allRows.push(...rows);
      console.log(`[Cleaner]   ${file}: ${rows.length} rows`);
    } catch (e) {
      console.warn(`[Cleaner]   ${file}: parse error — ${e.message}`);
    }
  }

  console.log(`[Cleaner] Total raw rows: ${allRows.length}`);

  // ── 2. Basic filters ──────────────────────────────────────────────────────
  let filtered = allRows.filter(row => {
    // Must have an exporter name
    if (!row.exporter || row.exporter.trim() === '-' || row.exporter.trim() === '') return false;

    // Country of origin must be Turkey (catch stray rows)
    const origin = (row.country_of_origin || row.source_country || '').toLowerCase();
    if (!origin.includes('turkey') && !origin.includes('türkiye')) return false;

    // Minimum shipment value
    const val = parseFloat((row.value_usd || '').replace(/[^0-9.]/g, ''));
    if (!isNaN(val) && val < cfg.FILTERS.minValueUSD) return false;

    return true;
  });

  console.log(`[Cleaner] After basic filters: ${filtered.length} rows`);

  // ── 3. Address filter — remove exporters whose address doesn't look Turkish ──
  // Note: the raw data from TradeInt often doesn't include an explicit "address"
  // column. This filter is applied if there's an address-like field; otherwise
  // it's skipped (enrichment in Clay will validate addresses later).
  const addressKeys = ['exporter_address', 'address', 'shipper_address'];
  const hasAddressCol = addressKeys.some(k => allRows[0] && k in allRows[0]);

  if (hasAddressCol) {
    const addrKey = addressKeys.find(k => allRows[0] && k in allRows[0]);
    const before = filtered.length;
    filtered = filtered.filter(row => {
      const addr = (row[addrKey] || '').toLowerCase();
      if (!addr || addr === '-') return true;  // keep if no address (filter in Clay)
      return cfg.TURKEY_KEYWORDS.some(kw => addr.includes(kw));
    });
    console.log(`[Cleaner] Address filter: removed ${before - filtered.length} non-Turkish rows`);
  } else {
    console.log('[Cleaner] No address column found — skipping address filter (apply in Clay)');
  }

  // ── 4. Deduplicate and aggregate by exporter ──────────────────────────────
  const exporterMap = new Map(); // normalised_name → aggregated data

  for (const row of filtered) {
    const key = normaliseExporterName(row.exporter);
    if (!exporterMap.has(key)) {
      exporterMap.set(key, {
        exporter:       row.exporter.trim(),
        hs_codes:       new Set(),
        shipment_count: 0,
        total_value:    0,
        destinations:   new Map(),   // country → total value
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
      const destVal = isNaN(val) ? 0 : val;
      agg.destinations.set(dest, (agg.destinations.get(dest) || 0) + destVal);
    }

    const port = (row.port_of_loading || '').trim();
    if (port && port !== '-') agg.ports.add(port);

    const dateStr = (row.date || '').trim();
    if (dateStr && dateStr !== '-') agg.dates.push(parseDate(dateStr));

    if (!agg.product_sample && row.product_description && row.product_description !== '-') {
      // Truncate product description to 200 chars
      agg.product_sample = row.product_description.trim().slice(0, 200);
    }
  }

  console.log(`[Cleaner] Unique exporters after deduplication: ${exporterMap.size}`);

  // ── 5. Build output rows ──────────────────────────────────────────────────
  const outputRows = [];
  for (const [, agg] of exporterMap) {
    // Top 3 destinations by total shipment value
    const sortedDests = [...agg.destinations.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([country]) => country);

    const sortedDates = agg.dates.filter(Boolean).sort();
    const totalVal    = Math.round(agg.total_value);
    const avgVal      = agg.shipment_count > 0
      ? Math.round(agg.total_value / agg.shipment_count)
      : 0;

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

  // Sort by total value descending (highest-value exporters first)
  outputRows.sort((a, b) => b.total_value_usd - a.total_value_usd);

  // ── 6. Write output CSV ───────────────────────────────────────────────────
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  const csvOutput = stringify(outputRows, { header: true, columns: MASTER_COLUMNS });
  fs.writeFileSync(outputFile, csvOutput);

  console.log(`\n[Cleaner] Master sheet written to: ${outputFile}`);
  console.log(`[Cleaner] Rows: ${outputRows.length} unique exporters from ${allRows.length} raw records`);
  console.log(`[Cleaner] Top 5 exporters by total value:`);
  outputRows.slice(0, 5).forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.exporter} — $${r.total_value_usd.toLocaleString()} (${r.shipment_count} shipments)`);
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
// Map TradeInt's original CSV column names to snake_case keys
// Handles both manually-downloaded CSVs ("Value (US$)") and
// scraper-generated CSVs ("value_usd")
function normaliseColName(header) {
  const MAP = {
    '#':                    'row_num',
    'date':                 'date',
    'source country':       'source_country',
    'importer':             'importer',
    'exporter':             'exporter',
    'hs code':              'hs_code',
    'product description':  'product_description',
    'quantity':             'quantity',
    'weight':               'weight',
    'value (us$)':          'value_usd',
    'value':                'value_usd',
    'value_usd':            'value_usd',
    'country of origin':    'country_of_origin',
    'country of destination': 'country_of_destination',
    'port of loading':      'port_of_loading',
    'port of discharge':    'port_of_discharge',
    'b/l number':           'bl_number',
    'data type':            'data_type',
  };
  const lower = header.toLowerCase().trim();
  return MAP[lower] || lower.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function normaliseExporterName(name) {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(str) {
  // Handle DD/MM/YYYY and MM/DD/YYYY — TradeInt seems to use DD/MM/YYYY
  const parts = str.split(/[\/\-\.]/);
  if (parts.length === 3) {
    // Assume DD/MM/YYYY if first part <= 31 and second <= 12
    const [a, b, c] = parts.map(Number);
    if (a <= 31 && b <= 12 && c > 1000) {
      // DD/MM/YYYY → YYYY-MM-DD for sorting
      return `${c}-${String(b).padStart(2,'0')}-${String(a).padStart(2,'0')}`;
    }
    if (a > 12 || a > 31) return str; // fallback
    return `${c}-${String(a).padStart(2,'0')}-${String(b).padStart(2,'0')}`;
  }
  return str;
}

runCleaner().catch(err => {
  console.error('[Cleaner] Fatal error:', err.message);
  process.exit(1);
});
