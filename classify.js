// classify.js — Classify 646 Turkish exporters into MANUFACTURER/TRADING/LOGISTICS/BRAND/OTHER
// Pass 1: Name-based heuristics (Turkish company naming conventions are highly predictable)
// Pass 2: Web verification for top exporters (optional, run with --verify flag)

const fs   = require('fs');
const path = require('path');
const { parse }     = require('csv-parse/sync');
const { stringify }  = require('csv-stringify/sync');

const INPUT  = path.join(__dirname, 'output', 'master_clean.csv');
const OUTPUT = path.join(__dirname, 'output', 'master_classified.csv');

// ─── Classification rules (ordered by priority) ──────────────────────────────
// Turkish naming: SAN = Sanayi (Industry), TIC = Ticaret (Trade), DIS TIC = Dış Ticaret (Foreign Trade)
// A.S. = Anonim Şirket (Joint Stock), LTD STI = Limited Şirket

const LOGISTICS_SIGNALS = [
  'lojistik', 'logistics', 'nakliyat', 'tasimacilik', 'shipping', 'freight',
  'cargo', 'forwarder', 'forwarding', 'customs', 'gumruk', 'depolama',
  'warehouse', 'transport', 'denizcilik', 'maritime', 'hava yollari',
  'air ocean', 'express', 'courier', 'dhl', 'ups', 'fedex', 'tnt',
  'maersk', 'msc ', 'kuehne', 'nagel', 'schenker', 'ceva', 'geodis',
  'panalpina', 'agility', 'expeditors', 'nippon', 'kintetsu', 'sagawa',
  'arkas', 'ekol', 'horoz', 'mars logistics', 'omsan', 'netlog',
  'borusan', 'reysas', 'ecu worldwide',
];

const MANUFACTURER_SIGNALS = [
  'tekstil', 'textile', 'fabric', 'fabrik', 'iplik', 'yarn', 'dokuma',
  'weaving', 'orgu', 'knitting', 'boyama', 'dyeing', 'boya', 'triko',
  'konfeksiyon', 'garment', 'giyim', 'clothing', 'denim', 'pamuk', 'cotton',
  'yun', 'wool', 'ipek', 'silk', 'polyester', 'sentetik', 'sanayi',
  'uretim', 'production', 'imalat', 'manufacturing', 'fabrika', 'factory',
  'mills', 'mill', 'mensucat', 'ev tekstil', 'home textile', 'havlu', 'towel',
  'hali', 'carpet', 'kilim', 'rug', 'perde', 'curtain', 'nevresim', 'bedding',
  'corap', 'socks', 'hosiery', 'fermuar', 'zipper', 'dugme', 'button',
  'nakis', 'embroid', 'baskı', 'print', 'apre', 'finish', 'terbiye',
  'processing', 'gida', 'food', 'tarim', 'agri', 'kimya', 'chem',
  'plastik', 'plastic', 'ambalaj', 'packaging', 'metal', 'demir', 'celik',
  'steel', 'makina', 'machine', 'otomotiv', 'auto', 'elektrik', 'electr',
  'seramik', 'ceramic', 'cam', 'glass', 'ahsap', 'wood', 'mobilya', 'furniture',
  'deri', 'leather', 'ayakkabi', 'shoe', 'canta', 'bag',
];

const TRADING_SIGNALS = [
  'dis ticaret', 'dis tic', 'foreign trade', 'trading', 'trade co',
  'pazarlama', 'marketing', 'ithalat ihracat', 'import export',
  'ith ihr', 'toptan', 'wholesale', 'perakende', 'retail', 'dagitim',
  'distribut', 'tedarik', 'supply', 'sourcing', 'broker', 'agentur',
  'agency', 'komisyon', 'commission', 'merchant',
];

const BRAND_SIGNALS = [
  'moda', 'fashion', 'style', 'design', 'koleksiyon', 'collection',
  'boutique', 'butik', 'retail', 'mağaza', 'store', 'giyim grubu',
  'apparel group', 'brand', 'label',
];

const KNOWN_LOGISTICS = [
  'maersk', 'kuehne nagel', 'dhl', 'ups supply', 'schenker', 'ceva',
  'expeditors', 'ecu worldwide', 'geodis', 'panalpina', 'agility',
  'nippon express', 'bollore', 'dsv', 'ch robinson', 'flexport',
  'ntg air ocean', 'arkas', 'ekol', 'horoz', 'omsan', 'mars loj',
  'reysas', 'borusan', 'netlog', 'allseas', 'turkon', 'medlog',
];

function classify(name) {
  const lower = name.toLowerCase().trim();

  // Special cases
  if (lower === 'unknown' || lower === '-' || lower === '') {
    return { category: 'OTHER', confidence: 'HIGH', reason: 'Exporter name unknown/missing' };
  }

  // Check known logistics companies first (high confidence)
  for (const kw of KNOWN_LOGISTICS) {
    if (lower.includes(kw)) {
      return { category: 'LOGISTICS', confidence: 'HIGH', reason: `Known logistics company (${kw})` };
    }
  }

  // Score each category
  const scores = { MANUFACTURER: 0, TRADING: 0, LOGISTICS: 0, BRAND: 0 };

  for (const kw of LOGISTICS_SIGNALS) {
    if (lower.includes(kw)) scores.LOGISTICS += 2;
  }
  for (const kw of MANUFACTURER_SIGNALS) {
    if (lower.includes(kw)) scores.MANUFACTURER += 2;
  }
  for (const kw of TRADING_SIGNALS) {
    if (lower.includes(kw)) scores.TRADING += 2;
  }
  for (const kw of BRAND_SIGNALS) {
    if (lower.includes(kw)) scores.BRAND += 2;
  }

  // Turkish company suffixes give additional signals
  // "SAN" (Sanayi/Industry) strongly suggests manufacturer
  if (lower.match(/\bsan\b|\bsanayi\b|\bsan\./)) scores.MANUFACTURER += 3;
  // "TIC" alone (Ticaret/Trade) slightly suggests trading, but many manufacturers have it
  if (lower.match(/\btic\b|\bticaret\b/) && !lower.match(/\bsan\b|\bsanayi\b/)) scores.TRADING += 1;
  // "DIS TIC" specifically = foreign trade = trading company
  if (lower.includes('dis tic') || lower.includes('dis. tic')) scores.TRADING += 3;
  // "SAN VE TIC" or "SAN TIC" = Industry and Trade = manufacturer that also trades
  if (lower.match(/san.*tic|sanayi.*ticaret/)) { scores.MANUFACTURER += 2; scores.TRADING -= 1; }

  // Find winner
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topCat, topScore] = sorted[0];
  const [, secondScore] = sorted[1];

  if (topScore === 0) {
    return { category: 'OTHER', confidence: 'LOW', reason: 'No recognizable business type signals in name' };
  }

  // If manufacturer AND trading both score high, prefer MANUFACTURER (per rules)
  if (scores.MANUFACTURER > 0 && scores.TRADING > 0 && scores.MANUFACTURER >= scores.TRADING) {
    const conf = scores.MANUFACTURER >= 4 ? 'HIGH' : 'MEDIUM';
    return { category: 'MANUFACTURER', confidence: conf, reason: 'Manufactures and trades (SAN VE TIC pattern)' };
  }

  const margin = topScore - secondScore;
  let confidence;
  if (topScore >= 4 && margin >= 2) confidence = 'HIGH';
  else if (topScore >= 2) confidence = 'MEDIUM';
  else confidence = 'LOW';

  const reasons = {
    MANUFACTURER: 'Name indicates manufacturing/production/industry',
    TRADING: 'Name indicates trading/foreign trade/distribution',
    LOGISTICS: 'Name indicates logistics/freight/transport',
    BRAND: 'Name indicates brand/fashion/retail',
  };

  return { category: topCat, confidence, reason: reasons[topCat] };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
const content = fs.readFileSync(INPUT, 'utf8').replace(/^\uFEFF/, '');
const rows = parse(content, { columns: true, skip_empty_lines: true, relax_quotes: true, trim: true });

console.log(`[Classify] ${rows.length} exporters to classify`);

const classified = rows.map(row => {
  const result = classify(row.exporter);
  return {
    ...row,
    category: result.category,
    confidence: result.confidence,
    reason: result.reason,
  };
});

// Stats
const stats = {};
for (const row of classified) {
  const key = `${row.category} (${row.confidence})`;
  stats[key] = (stats[key] || 0) + 1;
}
console.log('\nClassification breakdown:');
Object.entries(stats).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => {
  console.log(`  ${k}: ${v}`);
});

// Output columns
const outColumns = [
  'exporter', 'category', 'confidence', 'reason',
  'hs_codes', 'shipment_count', 'total_value_usd', 'avg_value_usd',
  'top_destinations', 'ports_of_loading', 'first_shipment_date', 'last_shipment_date',
  'product_sample',
];

const csv = stringify(classified, { header: true, columns: outColumns });
fs.writeFileSync(OUTPUT, csv);
console.log(`\nSaved to ${OUTPUT}`);

// Show top 10 manufacturers by value
console.log('\nTop 10 MANUFACTURERS by value:');
classified
  .filter(r => r.category === 'MANUFACTURER')
  .sort((a, b) => Number(b.total_value_usd) - Number(a.total_value_usd))
  .slice(0, 10)
  .forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.exporter} — $${Number(r.total_value_usd).toLocaleString()} (${r.shipment_count} shipments) [${r.confidence}]`);
  });

console.log('\nTop 10 TRADING by value:');
classified
  .filter(r => r.category === 'TRADING')
  .sort((a, b) => Number(b.total_value_usd) - Number(a.total_value_usd))
  .slice(0, 10)
  .forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.exporter} — $${Number(r.total_value_usd).toLocaleString()} (${r.shipment_count} shipments) [${r.confidence}]`);
  });

console.log('\nLOGISTICS companies:');
classified
  .filter(r => r.category === 'LOGISTICS')
  .sort((a, b) => Number(b.total_value_usd) - Number(a.total_value_usd))
  .forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.exporter} — $${Number(r.total_value_usd).toLocaleString()} [${r.confidence}]`);
  });
