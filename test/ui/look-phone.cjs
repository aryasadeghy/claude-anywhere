// The phone screens (iPhone, WebKit) with a long list, for checking the drawer and its pages by eye:
// node test/ui/look-phone.cjs [outdir]
const { webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const out = process.argv[2] || path.join(__dirname, 'shots', 'look-phone');
  fs.mkdirSync(out, { recursive: true });
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const arts = await import(pathToFileURL(path.join(__dirname, '..', '..', 'lib', 'artifacts.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-lookph-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats');
  const proj = (n) => { const p = path.join(tmp, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const garden = proj('garden');
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(fake), CLAUDE_ANYWHERE_CHATS_DIR: chats, HOME: proj('home'), USERPROFILE: proj('home') } });
  const mk = (n, title, cwd, ago) => {
    const hex = String(n).padStart(2, '0'); const sid = 'aaaaaaaa-0000-4000-8000-0000000000' + hex;
    const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - ago * 60000).toISOString(); const file = path.join(dir, sid + '.jsonl');
    fs.writeFileSync(file, [
      { type: 'user', uuid: 'bbbbbbbb-0000-4000-8000-0000000000' + hex, timestamp: at, cwd, customTitle: title, message: { role: 'user', content: [{ type: 'text', text: title }] } },
      { type: 'assistant', uuid: 'cccccccc-0000-4000-8000-0000000000' + hex, timestamp: at, cwd, message: { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'Done.' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = new Date(Date.now() - ago * 60000); fs.utimesSync(file, t, t); return sid;
  };
  const s1 = mk(1, 'برنامهٔ باغچه', garden, 5);
  const s2 = mk(2, 'Plan the raised beds', garden, 60 * 30);
  arts.configure(path.join(dataDir, 'artifacts'));
  for (let i = 0; i < 16; i++) arts.create(i % 2 ? s1 : s2, { id: 'a' + i, title: (i % 2 ? 'طرح باغچه — نسخهٔ ' : 'Garden plan v') + (i + 1), type: 'html', content: '<h1>' + i + '</h1>' });
  const call = async (p) => (await fetch(app.base + '/api' + p, { headers: { authorization: 'Bearer ' + app.token } })).json();
  for (let i = 0; i < 80 && (await call('/sessions')).length < 2; i++) await wait(100);
  const b = await webkit.launch();
  const ctx = await b.newContext({ ...devices['iPhone 15 Pro Max'], colorScheme: 'dark' });
  await ctx.addInitScript((t) => { if (window.top !== window) return; localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', t); }, app.token);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (n) => { await wait(400); await page.screenshot({ path: path.join(out, n + '.png') }); console.log('shot', n); };
  await page.goto(app.base + '/#/s/' + s1); await page.waitForSelector('#thread .msg'); await wait(600);
  await shot('01-session');
  await page.click('#sidebar-open'); await wait(500); await shot('02-drawer');
  await page.click('#ph-nav [data-nav="artifacts"]'); await page.waitForSelector('#ph-page .ph-row'); await wait(300); await shot('03-artifacts');
  await page.evaluate(() => { const s = document.querySelector('#sidebar'); s.scrollTop = s.scrollHeight; document.querySelectorAll('#ph-page, .ph-page-body').forEach((n) => { n.scrollTop = n.scrollHeight; }); });
  await shot('04-artifacts-end');
  // The drawer's sort menu, the session's menu and Settings' panes, each from a fresh page.
  const freshPh = async () => { await page.goto(app.base + '/#/s/' + s1); await page.reload(); await page.waitForSelector('#thread .msg'); await wait(600); };
  await freshPh(); await page.click('#sidebar-open'); await wait(400); await page.click('#filter-btn'); await wait(300); await shot('05-filter-menu');
  await freshPh(); await page.click('#session-menu-btn').catch(() => {}); await wait(300); await shot('06-session-menu');
  await freshPh(); await page.click('#sidebar-open'); await wait(400); await page.click('#search-btn'); await wait(300); await shot('07-drawer-search');
  await freshPh(); await page.click('#sidebar-open'); await wait(400); await page.click('#account-btn'); await wait(500); await shot('08-settings');
  for (const row of ['General', 'Notifications', 'Connectors', 'Computers']) { await page.click('#set-home [data-row="' + row + '"]').catch(() => {}); await wait(500); await shot('09-settings-' + row.toLowerCase()); await page.click('#set-ph-left').catch(() => {}); await wait(300); }
  console.log('errors:', errors.join(' | ') || 'none');
  await b.close(); await app.stop(); await fake.stop?.();
})().catch((e) => { console.error(e); process.exit(1); });
