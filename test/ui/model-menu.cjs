// The model menu with as many models as Claude Code can offer stays inside the window: the first few
// are listed and the rest sit under "More models". node test/ui/model-menu.cjs
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const check = (n, ok, d = '') => { ok ? passed++ : failed++; console.log((ok ? 'ok    ' : 'FAIL  ') + n + (d && !ok ? '  — ' + d : '')); };
(async () => {
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-models-'));
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir: path.join(tmp, 'data'), configDir: path.join(tmp, 'claude'), env: fx.fakeApiEnv(fake) });
  const names = ['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.1', 'Haiku 4.5', 'Sonnet 5', 'Opus 5', 'Fable 5', 'Opus 4.8', 'Opus 4.7', 'Opus 4.6', 'Sonnet 4.6', 'Haiku 4'];
  const models = names.map((n, i) => ({ value: 'm' + i, displayName: n, description: 'A model for tests' }));
  const b = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
  const page = await b.newPage({ viewport: { width: 1000, height: 650 } });
  await page.addInitScript((t) => { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', t); }, app.token);
  await page.route('**/api/models**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ models, at: Date.now(), from: 'claude-code' }) }));
  await page.goto(app.base + '/#/'); await page.waitForSelector('#model-btn'); await wait(800);
  await page.click('#model-btn'); await wait(300);
  const box = await page.$eval('#modeleffort-menu', (m) => { const r = m.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, rows: m.querySelectorAll('#model-menu > .menu-item').length }; });
  check('the model menu stays inside the window', box.top >= 0 && box.bottom <= 650, JSON.stringify(box));
  check('it lists four models and More models', box.rows === 4 && await page.isVisible('#model-menu .has-sub:has-text("More models")'), JSON.stringify(box));
  await page.click('#model-menu .has-sub:has-text("More models")'); await wait(300);
  const sub = await page.$eval('.more-models-sub', (s) => { const r = s.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, n: s.querySelectorAll('.menu-item').length }; });
  check('More models holds the other ten, inside the window', sub.n === 10 && sub.top >= 0 && sub.bottom <= 650, JSON.stringify(sub));
  await page.screenshot({ path: path.join(__dirname, 'shots', 'model-menu.png') });
  await b.close(); await app.stop(); await fake.stop?.();
  console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
