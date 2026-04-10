# TradeInt Scraper

Automated scraper for [TradeInt](https://www.tradeint.com) Bill of Lading (B/L) customs data. Logs in, lets you set search filters (HS codes, country, date range, value), then paginates through all results and saves to CSV.

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env   # then fill in your credentials
```

## Usage

### 1. Scrape all data (main workflow)

```bash
node scrape_all.js
```

1. Opens a browser, logs into TradeInt, navigates to B/L Customs > HS Code tab
2. **Pauses** — set your filters in the browser:
   - Paste HS codes (semicolon-separated) in the search bar
   - Set Country of Origin (e.g. Turkey)
   - Set date range
   - Set minimum value (e.g. $25,000)
   - Click **Search** and verify results
3. Run `touch ~/tradeint-scraper/GO` in another terminal to start scraping
4. Script paginates through all results (50 rows/page, ~5s between pages)
5. Saves raw data to `raw/all_codes.csv`
6. Automatically runs the cleaner to produce `output/master_clean.csv`

### 2. Scrape a single HS code

```bash
node run.js --hs 6109
```

### 3. Clean/deduplicate existing data

```bash
node run.js --clean
```

### 4. Classify exporters

```bash
node classify.js
```

Classifies all exporters in `output/master_clean.csv` into:
- **MANUFACTURER** — factories, mills, producers
- **TRADING** — intermediaries, wholesalers, distributors
- **LOGISTICS** — freight, shipping, transport
- **BRAND** — consumer-facing brands, retailers
- **OTHER** — unclear

Outputs `output/master_classified.csv`.

### 5. Enrich with websites

```bash
node enrich.js
```

Searches Bing for each company's official website. Saves progressively to `output/master_enriched.csv`. Resumable — rerun to continue from where it stopped.

### 6. Check progress

```bash
node run.js --status
```

## Output Files

| File | Description |
|---|---|
| `raw/all_codes.csv` | Raw B/L records (one row per shipment) |
| `output/master_clean.csv` | Deduplicated (one row per exporter, aggregated stats) |
| `output/master_classified.csv` | + category classification |
| `output/master_enriched.csv` | + website domains |

## How It Works

1. **Login**: Playwright opens TradeInt, fills credentials, handles SSO redirect to `app.tradeint.com`
2. **Search**: You set filters manually in the browser (HS codes, country, date, value)
3. **Capture**: Script intercepts the `TradeDataV3` API responses as you paginate — no DOM scraping
4. **Clean**: Deduplicates exporters, aggregates shipment values, ranks by total value
5. **Classify**: Name-based heuristics using Turkish company naming conventions (SAN=Industry, TIC=Trade, etc.)

## Filters

Edit `config.js` to change:
- `FILTERS.countryOfOrigin` — default: Turkey
- `FILTERS.monthsBack` — default: 18
- `FILTERS.minValueUSD` — default: 25000
- `HS_CODES_ALL` — full list of 150 HS codes

## Credentials

Store in `.env` (never committed):
```
TRADEINT_EMAIL=your@email.com
TRADEINT_PASSWORD=yourpassword
```
