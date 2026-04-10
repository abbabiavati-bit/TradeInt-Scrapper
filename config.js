// config.js — TradeInt scraper configuration
require('dotenv').config();

// ─── Credentials (from .env) ──────────────────────────────────────────────────
const EMAIL    = process.env.TRADEINT_EMAIL;
const PASSWORD = process.env.TRADEINT_PASSWORD;
if (!EMAIL || !PASSWORD) {
  console.error('ERROR: TRADEINT_EMAIL and TRADEINT_PASSWORD must be set in .env');
  process.exit(1);
}

// ─── URLs ─────────────────────────────────────────────────────────────────────
const BASE_URL      = 'https://www.tradeint.com';
const LOGIN_URL     = `${BASE_URL}/login/`;
const APP_URL       = 'https://app.tradeint.com/app/#/tradeData-Customs/';
const SEARCH_URL    = APP_URL;  // alias for backward compat

// ─── Search filters ───────────────────────────────────────────────────────────
const FILTERS = {
  countryOfOrigin: 'Turkey',
  monthsBack:      18,
  minValueUSD:     25000,
  rowsPerPage:     100,
  dataType:        'B/L',   // Bill of Lading tab only
};

// ─── Rate limiting ────────────────────────────────────────────────────────────
const DAILY_ROW_CAP  = 5000;
const PAGE_DELAY_MS  = 62000;   // 62s between page fetches (60s + buffer)
const PAGE_DELAY_JITTER_MS = 5000;  // ±5s random jitter

// ─── HS Codes ─────────────────────────────────────────────────────────────────
// Priority tier (from original email — run these first)
const HS_CODES_PRIORITY = [
  6109, 6110, 6105, 6106, 6103, 6104, 6112,
  6203, 6204, 6205, 6206, 6201, 6202, 6211,
  6302, 6301, 6303, 6304,
];

// Full list
const HS_CODES_ALL = [
  6109, 6110, 6105, 6106, 6103, 6104, 6112,
  6203, 6204, 6205, 6206, 6201, 6202, 6211,
  6302, 6301, 6303, 6304,
  6101, 6102, 6107, 6108, 6111, 6113, 6114, 6115, 6116, 6117,
  6207, 6208, 6209, 6210, 6212, 6213, 6214, 6215, 6216, 6217,
  6305, 6306, 6307, 6309, 6310,
  5001, 5002, 5003, 5004, 5005, 5006, 5007,
  5101, 5102, 5103, 5104, 5105, 5106, 5107, 5108, 5109, 5110, 5111, 5112,
  5201, 5202, 5203, 5204, 5205, 5206, 5207, 5208, 5209, 5210, 5211, 5212,
  5301, 5302, 5303, 5305, 5306, 5307, 5308, 5309, 5310, 5311,
  5401, 5402, 5403, 5404, 5405, 5406, 5407, 5408,
  5501, 5502, 5503, 5504, 5505, 5506, 5507, 5508, 5509, 5510, 5511, 5512,
  5513, 5514, 5515, 5516,
  5601, 5602, 5603, 5604, 5605, 5606, 5607, 5608, 5609,
  5701, 5702, 5703, 5704, 5705,
  5801, 5802, 5803, 5804, 5805, 5806, 5807, 5808, 5809, 5810, 5811,
  5901, 5902, 5903, 5904, 5905, 5906, 5907, 5908, 5909, 5910, 5911,
  6001, 6002, 6003, 6004, 6005, 6006,
];

// ─── Turkish address keywords (for cleaner.js address filter) ─────────────────
const TURKEY_KEYWORDS = [
  'turkey', 'türkiye', 'turkiye', 'istanbul', 'ankara', 'izmir',
  'bursa', 'antalya', 'adana', 'gaziantep', 'konya', 'mersin',
  'kayseri', 'eskisehir', 'denizli', 'samsun', 'tekirdag',
  ' tr ', 'tr-', '/tr',
];

module.exports = {
  EMAIL,
  PASSWORD,
  BASE_URL,
  LOGIN_URL,
  APP_URL,
  SEARCH_URL,
  FILTERS,
  DAILY_ROW_CAP,
  PAGE_DELAY_MS,
  PAGE_DELAY_JITTER_MS,
  HS_CODES_PRIORITY,
  HS_CODES_ALL,
  TURKEY_KEYWORDS,
};
