// auth.js — Login via Playwright, save cookies for HTTP API calls
// Run: node auth.js
// Saves cookies to cookies.json for use by scraper.js
const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
require('dotenv').config();
const cfg = require('./config');

const COOKIE_FILE = path.join(__dirname, 'cookies.json');

async function authenticate() {
  console.log('[Auth] Launching browser for login...');
  const browser = await chromium.launch({
    headless: false, slowMo: 80,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  try {
    // Navigate to login
    await page.goto(cfg.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(5000);

    // Dismiss dialogs
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }
    for (let i = 0; i < 3; i++) {
      await page.locator('.el-dialog__headerbtn').first().click({ force: true }).catch(() => {});
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(500);

    // Fill credentials and login
    await page.locator('input[placeholder="Enter your Email"]').fill(cfg.EMAIL);
    await page.locator('input[type="password"]').fill(cfg.PASSWORD);
    await page.locator('button').filter({ hasText: /^login$/i }).first().click({ force: true });

    // Wait for redirect to app.tradeint.com
    console.log('[Auth] Waiting for SSO redirect to app.tradeint.com...');
    await page.waitForURL(url => url.toString().includes('app.tradeint.com'), { timeout: 30000 });
    console.log('[Auth] Redirected to:', page.url());

    // Wait for app to fully load (sets all cookies)
    await page.waitForTimeout(5000);

    // Extract all cookies
    const cookies = await context.cookies();
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(cookies, null, 2));
    console.log(`[Auth] Saved ${cookies.length} cookies to cookies.json`);

    // Log the important ones
    cookies.forEach(c => {
      if (c.domain.includes('tradeint')) {
        console.log(`  ${c.name} (${c.domain}) = ${c.value.slice(0, 30)}...`);
      }
    });

    console.log('[Auth] Done — cookies are ready for scraper.js');

  } finally {
    await browser.close();
  }
}

// Also export for use as module
module.exports = { authenticate, COOKIE_FILE };

// Run directly
if (require.main === module) {
  authenticate().catch(e => {
    console.error('[Auth] Failed:', e.message);
    process.exit(1);
  });
}
