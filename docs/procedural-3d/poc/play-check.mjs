/* does ?mode=play respond to the keyboard? compares two screenshots around holding W */
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright-core');
const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--headless=new', '--enable-gpu', '--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } }); const err = []; p.on('pageerror', (e) => err.push(e.message));
await p.goto('http://localhost:3107/world.html?mode=play'); await p.waitForTimeout(1500); const a = await p.screenshot(), a2 = await p.screenshot(); await p.keyboard.down('w'); await p.waitForTimeout(1500); await p.keyboard.up('w'); const c = await p.screenshot({ path: '../shots/world-play.png' });
console.log({ stillWhenIdle: a.equals(a2), changedAfterW: !a.equals(c), errors: err }); await b.close();
