import { chromium } from 'playwright-core';

const CHROME = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const URL = 'http://localhost:3000/';
const OUT = 'C:\\Users\\guemi\\AppData\\Local\\Temp\\opencode\\tornado.png';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text()); });
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
await page.click('#play');
await page.waitForSelector('#hud:not([hidden])', { timeout: 60000 });
await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
console.log('player', await page.evaluate(() => window.__GH_NET__.player));
console.log('spawn', await page.evaluate(() => window.__GH_NET__.debugTornado()));
await page.waitForTimeout(2500);
await page.screenshot({ path: OUT });
console.log('saved', OUT);
await browser.close();
