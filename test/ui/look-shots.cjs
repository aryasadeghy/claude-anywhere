// Screens at the size of the reference screenshots of Claude Desktop (a 1000x650 window at 2x), for a
// side-by-side check of the look: node test/ui/look-shots.cjs [outdir] [light]
// Sessions in three projects and in No folder, artifacts, a routine - all sample data.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const out = process.argv[2] || path.join(__dirname, 'shots', 'look');
  const scheme = process.argv[3] === 'light' ? 'light' : 'dark';
  fs.mkdirSync(out, { recursive: true });
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const arts = await import(pathToFileURL(path.join(__dirname, '..', '..', 'lib', 'artifacts.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-look-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats');
  const proj = (n) => { const p = path.join(tmp, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const garden = proj('garden'), kitchen = proj('kitchen'), studio = proj('studio');
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(fake), CLAUDE_ANYWHERE_CHATS_DIR: chats, HOME: proj('home'), USERPROFILE: proj('home') } });
  let n = 0;
  const mk = (title, cwd, ago, reply = 'Done. The beds are planned and the watering is set for mornings.') => {
    n++; const hex = String(n).padStart(2, '0');
    const sid = 'aaaaaaaa-0000-4000-8000-0000000000' + hex;
    const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - ago * 60000).toISOString();
    const file = path.join(dir, sid + '.jsonl');
    fs.writeFileSync(file, [
      { type: 'user', uuid: 'bbbbbbbb-0000-4000-8000-0000000000' + hex, timestamp: at, cwd, customTitle: title, message: { role: 'user', content: [{ type: 'text', text: title }] } },
      { type: 'assistant', uuid: 'cccccccc-0000-4000-8000-0000000000' + hex, timestamp: at, cwd, message: { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: reply }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = new Date(Date.now() - ago * 60000); fs.utimesSync(file, t, t);
    return sid;
  };
  const chatDir = (k) => { const p = path.join(chats, k); fs.mkdirSync(p, { recursive: true }); return p; };
  const s1 = mk('Plan the raised beds', garden, 5);
  mk('Water the herbs', garden, 50);
  mk('Sourdough timings', kitchen, 30);
  mk('Session interrupted', studio, 90);
  mk('Ideas for a reading nook', chatDir('c1'), 20);
  mk('Translate a recipe', chatDir('c2'), 120);
  arts.configure(path.join(dataDir, 'artifacts'));
  arts.create(s1, { id: 'bed-plan', title: 'Bed plan', type: 'html', content: '<body style="font:14px sans-serif;background:#f3efe6"><h2>Raised beds</h2><p>Four beds, two metres each.</p></body>' });
  arts.create(s1, { id: 'herb-notes', title: 'Herb notes', type: 'markdown', content: '# Herbs\n\n- basil\n- mint\n' });
  const call = async (p, o = {}) => (await fetch(app.base + '/api' + p, { ...o, headers: { authorization: 'Bearer ' + app.token, 'content-type': 'application/json' } })).json();
  for (let i = 0; i < 80 && (await call('/sessions')).length < 6; i++) await wait(100);

  const b = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' });
  const ctx = await b.newContext({ viewport: { width: 1000, height: 650 }, deviceScaleFactor: process.env.LOOK_JPEG ? 1 : 2, colorScheme: scheme });
  await ctx.addInitScript((t) => { if (window.top !== window) return; localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', t); }, app.token);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { await wait(400); await page.screenshot(process.env.LOOK_JPEG ? { path: path.join(out, `${scheme}-${name}.jpg`), type: 'jpeg', quality: 82 } : { path: path.join(out, `${scheme}-${name}.png`) }); console.log('shot', name); };
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await wait(700); };

  // Every screen starts from a page loaded afresh: a menu, pane or window left open by the previous
  // shot once showed up in the next one (Settings over the panes, the Browser under the search).
  const fresh = async (hash, ready) => { await page.goto(app.base + '/#' + hash); await page.reload(); await page.waitForSelector(ready || '#session-list .session-item'); await wait(900); };
  const sess = '/s/' + s1, msg = '#thread .msg';
  await fresh('/'); await shot('01-new');
  await fresh(sess, msg); await shot('02-session');
  await fresh(sess, msg); await page.click('#chat-title-btn'); await shot('03-title-menu');
  await fresh(sess, msg); await page.keyboard.press('Control+k'); await page.waitForSelector('#search-win:not(.hidden)'); await shot('04-search');
  await fresh('/artifacts', '#page-view'); await shot('05-artifacts');
  await fresh('/plugins', '#page-view'); await shot('06-plugins');
  await fresh(sess, msg); await page.click('#mode-btn'); await shot('09-mode-menu');
  await fresh(sess, msg); await page.click('#model-btn'); await shot('10-model-menu'); await page.click('#model-menu .has-sub').catch(() => {}); await shot('10b-effort');
  await fresh(sess, msg); await page.click('#account-btn'); await shot('11-account-menu');
  await fresh(sess, msg); await page.click('#account-btn'); await page.click('#account-menu .menu-item:has-text("Settings")'); await wait(500); await shot('12-settings');
  await fresh(sess, msg); await page.click('#pane-rail-btn'); await wait(800); await shot('13-rail');
  await fresh(sess, msg); await page.click('#look-panel-btn'); await shot('14-panel');
  await page.click('#look-launcher [data-pane="browser"]'); await wait(900); await shot('15-browser');
  await fresh(sess, msg); await page.click('#usage-btn').catch(() => {}); await shot('16-usage');
  console.log('errors:', errors.join(' | ') || 'none');
  await b.close(); await app.stop(); await fake.stop?.();
})().catch((e) => { console.error(e); process.exit(1); });
